import type {
  MainToVisionWorker,
  PerfMetrics,
  QualityLevel,
  VisionFrameResult,
  VisionWorkerToMain,
  WorkerErrorCode
} from "../domain/types";
import { VisionWatchdog } from "./watchdog";

export interface VisionClientCallbacks {
  onReady(component: "face" | "hand", delegate: "GPU" | "CPU"): void;
  onResult(result: VisionFrameResult): void;
  onMetrics(metrics: PerfMetrics): void;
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
    worker: new URL("workers/cv.worker.js", base).href,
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
  private handInitializationPending = false;
  private handReady = false;
  private handsRequested = false;
  private handInitializationTimeoutId?: number;
  private disposed = true;
  private callbacks: VisionClientCallbacks;
  private assets: VisionAssetUrls;
  private skipped = 0;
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
        "INTERNAL_STATE_ERROR",
        false,
        kind === "init"
          ? "视觉模型初始化超过 15 秒"
          : "单帧视觉分析超过 2 秒"
      );
    });
  }

  init(sessionId: string, quality: QualityLevel, preferGpu = true): void {
    this.dispose();
    this.sessionId = sessionId;
    this.seq = 0;
    this.skipped = 0;
    this.faceRoundTrips = [];
    this.handRoundTrips = [];
    this.inFlight = false;
    this.handInitializationPending = false;
    this.handReady = false;
    this.handsRequested = false;
    this.disposed = false;
    this.watchdog.armInit();
    const worker = new Worker(this.assets.worker);
    this.worker = worker;
    worker.onmessage = this.handleMessage;
    worker.onerror = (event) => {
      this.watchdog.markReady();
      this.watchdog.markResult();
      this.inFlight = false;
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
      this.watchdog.armFrame();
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

  get busy(): boolean {
    return this.inFlight || this.handInitializationPending;
  }

  dispose(): void {
    this.watchdog.dispose();
    this.clearHandInitializationTimeout();
    if (!this.worker) {
      this.disposed = true;
      this.inFlight = false;
      this.handInitializationPending = false;
      this.handReady = false;
      this.handsRequested = false;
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
    this.handInitializationPending = false;
    this.handReady = false;
    this.handsRequested = false;
  }

  private post(message: MainToVisionWorker): void {
    this.worker?.postMessage(message);
  }

  private handleMessage = (event: MessageEvent<VisionWorkerToMain>): void => {
    const message = event.data;
    if (message.sessionId !== this.sessionId || this.disposed) return;
    switch (message.type) {
      case "READY":
        if (message.component === "face") this.watchdog.markReady();
        if (message.component === "hand") {
          this.clearHandInitializationTimeout();
          this.handReady = true;
          this.handInitializationPending = false;
        }
        this.callbacks.onReady(message.component, message.delegate);
        break;
      case "VISION_RESULT":
        this.watchdog.markResult();
        this.inFlight = false;
        {
          // capturedAtMs originates on this main thread. Normalize completion
          // here too; Worker performance clocks must not be compared directly
          // with the Window clock even when a browser currently aligns them.
          const receivedAtMs = performance.now();
          const normalized = { ...message.result, completedAtMs: receivedAtMs };
          const latency = Math.max(0, receivedAtMs - normalized.capturedAtMs);
          const samples = normalized.taskRan === "face" ? this.faceRoundTrips : this.handRoundTrips;
          samples.push(latency);
          if (samples.length > 240) samples.shift();
          this.callbacks.onResult(normalized);
        }
        break;
      case "PERF_METRICS":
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
      this.callbacks.onError(
        "INTERNAL_STATE_ERROR",
        false,
        "手部模型初始化超时，实时分析需要重新启动"
      );
    }, 15_000);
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
