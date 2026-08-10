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

export interface CaptureDimensions {
  width: number;
  height: number;
}

/**
 * Fits a camera frame inside the inference budget without changing its aspect
 * ratio. The same ratio is later used by CameraStage's `object-fit: contain`
 * video and normalized-landmark canvas transform, so overlays stay aligned for
 * 4:3 and portrait cameras as well as 16:9 cameras.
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
  const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight);
  return {
    width: Math.max(1, Math.min(maxWidth, Math.round(sourceWidth * scale))),
    height: Math.max(1, Math.min(maxHeight, Math.round(sourceHeight * scale)))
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
  private lastCaptureAt = -Infinity;
  private lastVideoTime = -1;
  private consecutiveCaptureFailures = 0;
  private runGeneration = 0;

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
    this.schedule(this.runGeneration);
  }

  stop(): void {
    this.running = false;
    this.runGeneration += 1;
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
    if (now - this.lastCaptureAt < 1000 / selected.fps) return;
    this.lastCaptureAt = now;
    this.capturePending = true;
    const generation = this.runGeneration;
    void this.capture(selected.width, selected.height, now, generation)
      .then(() => {
        this.consecutiveCaptureFailures = 0;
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
        this.capturePending = false;
      });
  }

  private async capture(maxWidth: number, maxHeight: number, atMs: number, generation: number): Promise<void> {
    let bitmap: ImageBitmap;
    try {
      const dimensions = fitCaptureDimensions(
        this.video.videoWidth,
        this.video.videoHeight,
        maxWidth,
        maxHeight
      );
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
      bitmap = await createImageBitmap(this.video);
    }
    if (!this.running || generation !== this.runGeneration) {
      bitmap.close();
      return;
    }
    this.client.process(bitmap, atMs);
  }
}
