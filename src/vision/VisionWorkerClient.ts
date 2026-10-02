import type {
  MainToVisionWorker,
  PerfMetrics,
  QualityLevel,
  VisionFrameResult,
  VisionLoadProgress,
  VisionWorkerToMain,
  WorkerErrorCode
} from "../domain/types";
import { VisionWatchdog } from "./watchdog";

// Hand is loaded lazily after Face is already usable. This is an idle timeout:
// every Hand download/initialization progress event renews it. A timeout must
// only disable the optional Hand path, never restart the working Face path.
export const HAND_INIT_IDLE_TIMEOUT_MS = 45_000;
// MediaPipe may JIT/compile additional kernels on the first real video frame,
// especially on iOS after a cold WASM load. Give only that warm-up frame a
// wider allowance; every subsequent frame keeps the strict stuck-worker
// timeout so a live session still fails fast.
export const FIRST_FRAME_TIMEOUT_MS = 6_000;
export const FRAME_TIMEOUT_MS = 2_000;

export interface VisionClientCallbacks {
  onReady(component: "face" | "hand", delegate: "GPU" | "CPU"): void;
  onResult(result: VisionFrameResult): void;
  onMetrics(metrics: PerfMetrics): void;
  onLoadProgress?(progress: VisionLoadProgress): void;
  onError(code: WorkerErrorCode, recoverable: boolean, message: string): void;
}

export interface VisionAssetUrls {
  worker: string;
  wasmRoot: string;
  faceModel: string;
  handModel: string;
}

export function applicationAssetUrls(): VisionAssetUrls {
  const base = new URL(import.meta.env.BASE_URL, window.location.href);
  return {
    // Keep the message contract paired with this client, including older
    // deployments that may have cached the unversioned Worker URL.
    worker: new URL("workers/cv.worker.js?protocol=2", base).href,
    wasmRoot: new URL("assets/mediapipe", base).href,
    faceModel: new URL("assets/models/face_landmarker.task", base).href,
    handModel: new URL("assets/models/hand_landmarker.task", base).href
  };
}

export class VisionWorkerClient {
  private worker?: Worker;
  private sessionId = "";
  private seq = 0;
  private inFlight = false;
  private faceReady = false;
  private handInitializationPending = false;
  private handReady = false;
  private handsRequested = false;
  private receivedFirstResult = false;
  private handInitializationTimeoutId?: number;
  private disposed = true;
  private callbacks: VisionClientCallbacks;
  private assets: VisionAssetUrls;
  private skipped = 0;
  private samplingEpoch = 0;
  private metricsAfterSeq = 0;
  private faceRoundTrips: number[] = [];
  private handRoundTrips: number[] = [];
  private watchdog: VisionWatchdog;

  constructor(callbacks: VisionClientCallbacks, assets = applicationAssetUrls()) {
    this.callbacks = callbacks;
    this.assets = assets;
    this.watchdog = new VisionWatchdog((kind) => {
      if (this.disposed) return;
      this.inFlight = false;
      this.clearHandInitializationTimeout();
      this.handInitializationPending = false;
      this.handReady = false;
      this.handsRequested = false;
      this.callbacks.onError(
        kind === "init" ? "FACE_MODEL_INIT_TIMEOUT" : "INTERNAL_STATE_ERROR",
        false,
        kind === "init"
          ? "本地分析连续 75 秒没有进展"
          : this.receivedFirstResult
            ? "单帧视觉分析超过 2 秒"
            : "首次视觉分析预热超过 6 秒"
      );
    });
  }

  init(sessionId: string, quality: QualityLevel, preferGpu = true): void {
    this.dispose();
    this.sessionId = sessionId;
    this.seq = 0;
    this.skipped = 0;
    this.samplingEpoch = 0;
    this.metricsAfterSeq = 0;
    this.faceRoundTrips = [];
    this.handRoundTrips = [];
    this.inFlight = false;
    this.faceReady = false;
    this.handInitializationPending = false;
    this.handReady = false;
    this.handsRequested = false;
    this.receivedFirstResult = false;
    this.disposed = false;
    this.watchdog.armInit();
    const worker = new Worker(this.assets.worker);
    this.worker = worker;
    worker.onmessage = this.handleMessage;
    worker.onerror = (event) => {
      // A terminated/replaced Worker can still deliver one queued error event
      // in some browsers. Ignore it once this client has moved to another
      // session so an old failure cannot downgrade a fresh camera session.
      if (this.disposed || this.worker !== worker || this.sessionId !== sessionId) return;
      this.watchdog.markReady();
      this.watchdog.markResult();
      this.inFlight = false;
      this.faceReady = false;
      this.clearHandInitializationTimeout();
      this.handInitializationPending = false;
      this.handReady = false;
      this.handsRequested = false;
      this.callbacks.onError("INTERNAL_STATE_ERROR", false, event.message || "视觉 Worker 异常退出");
    };
    this.post({
      type: "INIT",
      sessionId,
      wasmRootUrl: this.assets.wasmRoot,
      faceModelUrl: this.assets.faceModel,
      handModelUrl: this.assets.handModel,
      quality,
      preferGpu
    });
  }

  process(frame: ImageBitmap, capturedAtMs: number): boolean {
    if (this.disposed || !this.worker || this.inFlight || this.handInitializationPending) {
      this.skipped += 1;
      frame.close();
      return false;
    }
    this.inFlight = true;
    this.seq += 1;
    const message: MainToVisionWorker = {
      type: "PROCESS_FRAME",
      sessionId: this.sessionId,
      seq: this.seq,
      capturedAtMs,
      frame
    };
    try {
      this.worker.postMessage(message, [frame]);
      this.watchdog.armFrame(this.receivedFirstResult ? FRAME_TIMEOUT_MS : FIRST_FRAME_TIMEOUT_MS);
      return true;
    } catch (error) {
      this.inFlight = false;
      frame.close();
      this.callbacks.onError(
        "FRAME_INVALID",
        true,
        error instanceof Error ? error.message : "摄像头帧无法发送到视觉 Worker"
      );
      return false;
    }
  }

  enableHands(enabled: boolean): void {
    if (!this.worker || this.disposed) return;
    if (enabled === this.handsRequested) return;
    this.handsRequested = enabled;
    if (enabled && !this.handReady && !this.handInitializationPending) {
      this.handInitializationPending = true;
      this.armHandInitializationTimeout();
    }
    this.post({ type: "ENABLE_HANDS", sessionId: this.sessionId, enabled });
  }

  setQuality(quality: QualityLevel): void {
    if (!this.worker || this.disposed) return;
    this.post({ type: "SET_QUALITY", sessionId: this.sessionId, quality });
  }

  resetMetricsWindow(): void {
    if (!this.worker || this.disposed) return;
    this.samplingEpoch += 1;
    this.metricsAfterSeq = this.seq;
    this.skipped = 0;
    this.faceRoundTrips = [];
    this.handRoundTrips = [];
    // This is ordered before the resumed pump's first frame. The epoch also
    // rejects old metrics that were already in transit when capture stopped.
    this.post({ type: "RESET_METRICS", sessionId: this.sessionId, samplingEpoch: this.samplingEpoch });
  }

  get busy(): boolean {
    return this.inFlight || this.handInitializationPending;
  }

  dispose(): void {
    this.watchdog.dispose();
    this.clearHandInitializationTimeout();
    if (!this.worker) {
      this.disposed = true;
      this.inFlight = false;
      this.faceReady = false;
      this.handInitializationPending = false;
      this.handReady = false;
      this.handsRequested = false;
      this.receivedFirstResult = false;
      return;
    }
    const worker = this.worker;
    const sessionId = this.sessionId;
    try {
      worker.postMessage({ type: "DISPOSE", sessionId } satisfies MainToVisionWorker);
    } catch {
      // Worker may already be gone.
    }
    worker.onmessage = null;
    worker.onerror = null;
    window.setTimeout(() => worker.terminate(), 250);
    this.worker = undefined;
    this.disposed = true;
    this.inFlight = false;
    this.faceReady = false;
    this.handInitializationPending = false;
    this.handReady = false;
    this.handsRequested = false;
    this.receivedFirstResult = false;
  }

  private post(message: MainToVisionWorker): void {
    this.worker?.postMessage(message);
  }

  private handleMessage = (event: MessageEvent<VisionWorkerToMain>): void => {
    const message = event.data;
    if (message.sessionId !== this.sessionId || this.disposed) return;
    switch (message.type) {
      case "READY":
        if (message.component === "face") {
          this.faceReady = true;
          this.watchdog.markReady();
          this.callbacks.onReady(message.component, message.delegate);
        }
        if (message.component === "hand") {
          const acceptHandReady = this.handInitializationPending && this.handsRequested;
          this.clearHandInitializationTimeout();
          // A late READY can arrive after the idle timeout or after the user
          // disabled Hands while Worker initialization was serialized. Do not
          // silently re-enable a capability that is no longer requested.
          // Re-enabling a cached model can acknowledge READY again. A duplicate
          // must not erase readiness merely because no load was pending.
          this.handReady = this.handReady || acceptHandReady;
          this.handInitializationPending = false;
          if (acceptHandReady) this.callbacks.onReady(message.component, message.delegate);
        }
        break;
      case "VISION_RESULT":
        this.watchdog.markResult();
        this.inFlight = false;
        this.receivedFirstResult = true;
        {
          // capturedAtMs originates on this main thread. Normalize completion
          // here too; Worker performance clocks must not be compared directly
          // with the Window clock even when a browser currently aligns them.
          const receivedAtMs = performance.now();
          const normalized = { ...message.result, completedAtMs: receivedAtMs };
          const latency = Math.max(0, receivedAtMs - normalized.capturedAtMs);
          if (normalized.seq > this.metricsAfterSeq) {
            const samples = normalized.taskRan === "face" ? this.faceRoundTrips : this.handRoundTrips;
            samples.push(latency);
            if (samples.length > 240) samples.shift();
          }
          this.callbacks.onResult(normalized);
        }
        break;
      case "PERF_METRICS":
        if ((message.metrics.samplingEpoch ?? 0) !== this.samplingEpoch) break;
        this.callbacks.onMetrics({
          ...message.metrics,
          faceLatencyP95Ms: percentile95(this.faceRoundTrips),
          handLatencyP95Ms: percentile95(this.handRoundTrips),
          inputFramesSkipped: message.metrics.inputFramesSkipped + this.skipped
        });
        this.skipped = 0;
        this.faceRoundTrips = [];
        this.handRoundTrips = [];
        break;
      case "LOAD_PROGRESS":
        // Face and Hand have independent lifecycles. Hand is loaded lazily
        // after Face is ready, so Hand progress must never re-arm the Face
        // initialization watchdog.
        if (message.progress.resource === "hand") {
          if (this.handInitializationPending) this.armHandInitializationTimeout();
        } else if (!this.faceReady) {
          // Treat Face/runtime loading as an idle watchdog, not a total-duration
          // limit. A slow DERP/mobile link may take minutes while progressing.
          this.watchdog.armInit();
        }
        this.callbacks.onLoadProgress?.(message.progress);
        break;
      case "HAND_DISABLED":
        // This acknowledgement may belong to an earlier off-toggle while the
        // user has already turned Hands back on. Ignore that stale ack. Also
        // keep handReady: disabling inference does not unload a ready model.
        if (!this.handsRequested) {
          this.clearHandInitializationTimeout();
          this.handInitializationPending = false;
        }
        break;
      case "ERROR":
        if (message.code === "HAND_MODEL_INIT_FAILED") {
          this.clearHandInitializationTimeout();
          this.handInitializationPending = false;
          // The Worker disables Hand inference after a failed lazy load. Keep
          // the client in sync so a later enableHands(true) retries it.
          this.handsRequested = false;
        } else if (!message.recoverable) {
          this.clearHandInitializationTimeout();
          this.handInitializationPending = false;
          this.handReady = false;
          this.handsRequested = false;
        }
        // Only inference/frame failures complete an outstanding frame. Lazy
        // Hand initialization can fail while a frame is already queued behind
        // it in the serialized Worker; releasing backpressure for that error
        // would allow multiple frames into the queue.
        if (
          !message.recoverable ||
          message.code === "FRAME_INVALID" ||
          message.code === "FACE_INFERENCE_FAILED" ||
          message.code === "HAND_INFERENCE_FAILED"
        ) {
          this.watchdog.markResult();
          this.inFlight = false;
        }
        if (!message.recoverable) this.watchdog.markReady();
        this.callbacks.onError(message.code, message.recoverable, message.message);
        break;
    }
  };

  private armHandInitializationTimeout(): void {
    this.clearHandInitializationTimeout();
    this.handInitializationTimeoutId = window.setTimeout(() => {
      this.handInitializationTimeoutId = undefined;
      if (this.disposed || !this.handInitializationPending) return;
      this.handInitializationPending = false;
      this.handReady = false;
      this.handsRequested = false;
      // The Worker serializes operations, so this disable is queued safely
      // behind an initialization that may still finish after the client timeout.
      this.post({ type: "ENABLE_HANDS", sessionId: this.sessionId, enabled: false });
      this.callbacks.onError(
        "HAND_MODEL_INIT_FAILED",
        true,
        "手部模型连续 45 秒没有下载或初始化进展，已关闭手部提示"
      );
    }, HAND_INIT_IDLE_TIMEOUT_MS);
  }

  private clearHandInitializationTimeout(): void {
    if (this.handInitializationTimeoutId === undefined) return;
    window.clearTimeout(this.handInitializationTimeoutId);
    this.handInitializationTimeoutId = undefined;
  }
}

function percentile95(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}
