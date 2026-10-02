import type { QualityLevel } from "../domain/types";
import { VisionWorkerClient } from "./VisionWorkerClient";

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: VideoFrameCallbackMetadata) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const profile = {
  // FFFH scheduling in the Worker needs 30 input frames/s to leave practical
  // headroom above the 6 Hz Hand acceptance target.
  preferred: { fps: 30, width: 640, height: 360 },
  face_only: { fps: 18, width: 640, height: 360 },
  conserve: { fps: 12, width: 480, height: 270 },
  static: { fps: 0, width: 0, height: 0 }
} as const;

const FRAME_TIMESTAMP_TOLERANCE_MS = 0.5;

export interface CaptureDimensions {
  width: number;
  height: number;
}

/**
 * Fits a camera frame inside an orientation-aware inference pixel budget
 * without changing its aspect ratio. The same ratio is later used by
 * CameraStage's `object-fit: contain` video and normalized-landmark canvas
 * transform, so overlays stay aligned for 4:3 and portrait cameras as well as
 * 16:9 cameras.
 */
export function fitCaptureDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number
): CaptureDimensions {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    !Number.isFinite(maxWidth) ||
    !Number.isFinite(maxHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0 ||
    maxWidth <= 0 ||
    maxHeight <= 0
  ) {
    throw new RangeError("Capture dimensions must be positive finite numbers");
  }
  // The profiles describe a landscape pixel budget (for example 640x360),
  // not a fixed screen orientation. Rotate that budget for a portrait camera
  // so an iPhone does not throw away most of the horizontal face detail while
  // still keeping the exact same worst-case pixel count.
  const rotateBudget = sourceHeight > sourceWidth && maxWidth > maxHeight;
  const budgetWidth = rotateBudget ? maxHeight : maxWidth;
  const budgetHeight = rotateBudget ? maxWidth : maxHeight;
  const scale = Math.min(budgetWidth / sourceWidth, budgetHeight / sourceHeight);
  return {
    width: Math.max(1, Math.min(budgetWidth, Math.round(sourceWidth * scale))),
    height: Math.max(1, Math.min(budgetHeight, Math.round(sourceHeight * scale)))
  };
}

export class FramePump {
  private video: VideoWithFrameCallback;
  private client: VisionWorkerClient;
  private quality: QualityLevel;
  private onPersistentCaptureFailure?: (error: unknown) => void;
  private running = false;
  private callbackHandle?: number;
  private rafHandle?: number;
  private capturePending = false;
  private nextCaptureAt?: number;
  private lastVideoTime = -1;
  private consecutiveCaptureFailures = 0;
  private runGeneration = 0;
  // WebKit builds differ in which createImageBitmap overloads they expose.
  // Remember the first successful/failing path so a device that rejects the
  // crop overload does not pay for an exception on every captured frame.
  private captureStrategy: "crop-resize" | "resize-only" | "canvas-resize" | "full" = "crop-resize";
  private resizeCanvas?: HTMLCanvasElement;
  private resizeContext?: CanvasRenderingContext2D;

  constructor(
    video: HTMLVideoElement,
    client: VisionWorkerClient,
    quality: QualityLevel,
    onPersistentCaptureFailure?: (error: unknown) => void
  ) {
    this.video = video as VideoWithFrameCallback;
    this.client = client;
    this.quality = quality;
    this.onPersistentCaptureFailure = onPersistentCaptureFailure;
  }

  start(): void {
    if (this.running || this.quality === "static") return;
    this.running = true;
    this.runGeneration += 1;
    // A retry is a fresh capture session.  Do not inherit a stale cadence
    // timestamp or failure streak from the previous session, especially on
    // RAF-only browsers where the video time can remain unchanged for a few
    // frames after resume.
    this.nextCaptureAt = undefined;
    this.lastVideoTime = -1;
    this.consecutiveCaptureFailures = 0;
    this.client.resetMetricsWindow();
    this.schedule(this.runGeneration);
  }

  stop(): void {
    if (this.running) this.client.resetMetricsWindow();
    this.running = false;
    this.runGeneration += 1;
    // `createImageBitmap(video, …)` may remain pending while Safari is
    // waiting for a camera frame or a permission transition.  Clear the
    // back-pressure flag so a later start can capture again.  The completion
    // handler below is generation-aware and therefore cannot clear a newer
    // run's flag when that stale promise settles.
    this.capturePending = false;
    this.nextCaptureAt = undefined;
    this.lastVideoTime = -1;
    if (this.callbackHandle !== undefined) this.video.cancelVideoFrameCallback?.(this.callbackHandle);
    if (this.rafHandle !== undefined) cancelAnimationFrame(this.rafHandle);
    this.callbackHandle = undefined;
    this.rafHandle = undefined;
  }

  setQuality(quality: QualityLevel): void {
    this.quality = quality;
    if (quality === "static") this.stop();
    // Preserve an intentional pause (user pause, hidden tab, exit dialog).
    // The owner explicitly calls start() when the session should resume.
  }

  private schedule(generation: number): void {
    if (!this.running || generation !== this.runGeneration) return;
    if (this.video.requestVideoFrameCallback) {
      this.callbackHandle = this.video.requestVideoFrameCallback((now) => {
        if (!this.running || generation !== this.runGeneration) return;
        this.handleFrame(now);
        this.schedule(generation);
      });
    } else {
      this.rafHandle = requestAnimationFrame((now) => {
        if (!this.running || generation !== this.runGeneration) return;
        if (this.video.currentTime !== this.lastVideoTime) {
          this.lastVideoTime = this.video.currentTime;
          this.handleFrame(now);
        }
        this.schedule(generation);
      });
    }
  }

  private handleFrame(now: number): void {
    if (!this.running) return;
    const selected = profile[this.quality];
    if (!selected.fps || this.capturePending || this.client.busy || this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    // WebKit can briefly report HAVE_CURRENT_DATA before metadata dimensions
    // become non-zero. Waiting for the next video callback avoids counting
    // that normal startup state as three capture failures and degrading the
    // whole session to the static tutorial.
    if (this.video.videoWidth < 1 || this.video.videoHeight < 1) return;
    const period = 1000 / selected.fps;
    const deadline = this.nextCaptureAt ?? now;
    // Video callback timestamps can be rounded or jitter by a fraction of a
    // millisecond. Preserve the schedule's phase instead of discarding that
    // remainder on every capture, which otherwise turns 30 fps into 15–20.
    if (now + FRAME_TIMESTAMP_TOLERANCE_MS < deadline) return;
    // Skip deadlines lost to backpressure. Never catch up with a burst of
    // captures after a busy Worker, while retaining the target average rate.
    this.nextCaptureAt = now + FRAME_TIMESTAMP_TOLERANCE_MS >= deadline + period
      ? now + period
      : deadline + period;
    this.capturePending = true;
    const generation = this.runGeneration;
    void this.capture(selected.width, selected.height, now, generation)
      .then(() => {
        if (generation === this.runGeneration) this.consecutiveCaptureFailures = 0;
      })
      .catch((error: unknown) => {
        if (!this.running || generation !== this.runGeneration) return;
        this.consecutiveCaptureFailures += 1;
        if (this.consecutiveCaptureFailures >= 3) {
          this.stop();
          this.onPersistentCaptureFailure?.(error);
        }
      })
      .finally(() => {
        // A stopped generation must not race with a newly-started generation.
        // `stop()` already released the old flag; only the current run may
        // release its own in-flight capture.
        if (generation === this.runGeneration) this.capturePending = false;
      });
  }

  private async capture(maxWidth: number, maxHeight: number, atMs: number, generation: number): Promise<void> {
    let bitmap: ImageBitmap;
    const dimensions = fitCaptureDimensions(
      this.video.videoWidth,
      this.video.videoHeight,
      maxWidth,
      maxHeight
    );
    if (this.captureStrategy === "crop-resize") {
      try {
        bitmap = await createImageBitmap(
          this.video,
          0,
          0,
          this.video.videoWidth,
          this.video.videoHeight,
          {
            resizeWidth: dimensions.width,
            resizeHeight: dimensions.height,
            resizeQuality: "low"
          }
        );
      } catch {
        // A few Safari builds reject the crop overload but still support the
        // resize-only overload. Downgrade once; do not repeat the exception on
        // every frame of a long tutorial.
        this.captureStrategy = "resize-only";
        bitmap = await this.captureWithResizeFallback(dimensions);
      }
    } else if (this.captureStrategy === "resize-only") {
      bitmap = await this.captureWithResizeFallback(dimensions);
    } else if (this.captureStrategy === "canvas-resize") {
      try {
        bitmap = await this.captureWithCanvasFallback(dimensions);
      } catch {
        // Keep one last compatibility path for older browsers whose canvas
        // ImageBitmap overload is unavailable. It is intentionally selected
        // only after all bounded resize paths fail.
        this.captureStrategy = "full";
        bitmap = await createImageBitmap(this.video);
      }
    } else {
      bitmap = await createImageBitmap(this.video);
    }
    if (!this.running || generation !== this.runGeneration) {
      bitmap.close();
      return;
    }
    this.client.process(bitmap, atMs);
  }

  private async captureWithResizeFallback(dimensions: CaptureDimensions): Promise<ImageBitmap> {
    try {
      return await createImageBitmap(this.video, {
        resizeWidth: dimensions.width,
        resizeHeight: dimensions.height,
        resizeQuality: "low"
      });
    } catch {
      // Prefer a bounded canvas copy over sending a full-resolution phone
      // frame to the Worker. Some Safari versions reject both video overloads
      // but can still create an ImageBitmap from a regular canvas.
      this.captureStrategy = "canvas-resize";
      try {
        return await this.captureWithCanvasFallback(dimensions);
      } catch {
        // Keep the final fallback for older implementations that reject the
        // canvas path as well. It is selected once and then reused; callers
        // still get the existing persistent-failure downgrade if this path
        // itself cannot capture a frame.
        this.captureStrategy = "full";
        return createImageBitmap(this.video);
      }
    }
  }

  private async captureWithCanvasFallback(dimensions: CaptureDimensions): Promise<ImageBitmap> {
    if (typeof document === "undefined") throw new Error("Canvas capture is unavailable");
    if (!this.resizeCanvas) {
      this.resizeCanvas = document.createElement("canvas");
      this.resizeCanvas.setAttribute("aria-hidden", "true");
      this.resizeContext = this.resizeCanvas.getContext("2d", { alpha: false }) ?? undefined;
    }
    const canvas = this.resizeCanvas;
    const context = this.resizeContext;
    if (!context) throw new Error("Canvas 2D context is unavailable");
    if (canvas.width !== dimensions.width) canvas.width = dimensions.width;
    if (canvas.height !== dimensions.height) canvas.height = dimensions.height;
    context.drawImage(this.video, 0, 0, dimensions.width, dimensions.height);
    return createImageBitmap(canvas);
  }
}
