import { afterEach, describe, expect, it, vi } from "vitest";

import type { VisionWorkerToMain } from "../domain/types";
import {
  applicationAssetUrls,
  FIRST_FRAME_TIMEOUT_MS,
  FRAME_TIMEOUT_MS,
  HAND_INIT_IDLE_TIMEOUT_MS,
  VisionWorkerClient
} from "./VisionWorkerClient";

class FakeWorker {
  static latest?: FakeWorker;
  onmessage: ((event: MessageEvent<VisionWorkerToMain>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posts: unknown[] = [];
  terminate = vi.fn();

  constructor() {
    FakeWorker.latest = this;
  }

  postMessage(message: unknown): void {
    this.posts.push(message);
  }

  emit(message: VisionWorkerToMain): void {
    this.onmessage?.({ data: message } as MessageEvent<VisionWorkerToMain>);
  }
}

const assets = {
  worker: "/worker.js",
  wasmRoot: "/wasm",
  faceModel: "/face.task",
  handModel: "/hand.task"
};

function createClient() {
  const callbacks = {
    onReady: vi.fn(),
    onResult: vi.fn(),
    onMetrics: vi.fn(),
    onLoadProgress: vi.fn(),
    onError: vi.fn()
  };
  const client = new VisionWorkerClient(callbacks, assets);
  client.init("session-a", "preferred", false);
  return { client, callbacks, worker: FakeWorker.latest! };
}

function posted(worker: FakeWorker, type: string) {
  return worker.posts.filter((message) => (message as { type?: string }).type === type);
}

function result(seq: number, capturedAtMs: number): VisionWorkerToMain {
  return {
    type: "VISION_RESULT",
    sessionId: "session-a",
    result: {
      sessionId: "session-a",
      seq,
      capturedAtMs,
      completedAtMs: 999_999,
      sourceWidth: 640,
      sourceHeight: 360,
      taskRan: "face",
      face: { found: false },
      delegate: "CPU",
      inferenceMs: 2
    }
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeWorker.latest = undefined;
});

describe("VisionWorkerClient protocol", () => {
  it("versions the Worker protocol URL while keeping assets within the app origin", () => {
    const urls = applicationAssetUrls();
    const worker = new URL(urls.worker);
    expect(worker.origin).toBe(window.location.origin);
    expect(worker.pathname).toMatch(/\/workers\/cv\.worker\.js$/);
    expect(worker.searchParams.get("protocol")).toBe("2");
  });

  it("excludes old metrics and round trips after an explicit sampling restart", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    const clock = vi.spyOn(performance, "now").mockReturnValue(2_000);
    client.process({ close: vi.fn() } as unknown as ImageBitmap, 1_000);
    client.resetMetricsWindow();
    expect(posted(worker, "RESET_METRICS")).toEqual([
      { type: "RESET_METRICS", sessionId: "session-a", samplingEpoch: 1 }
    ]);

    worker.emit(result(1, 1_000));
    worker.emit({
      type: "PERF_METRICS",
      sessionId: "session-a",
      metrics: { samplingEpoch: 0, windowMs: 20_000, faceCalls: 1, handCalls: 0, inputFramesSkipped: 0 }
    });
    expect(callbacks.onMetrics).not.toHaveBeenCalled();

    clock.mockReturnValue(3_000);
    client.process({ close: vi.fn() } as unknown as ImageBitmap, 2_900);
    worker.emit(result(2, 2_900));
    worker.emit({
      type: "PERF_METRICS",
      sessionId: "session-a",
      metrics: { samplingEpoch: 1, windowMs: 2_500, faceCalls: 75, handCalls: 0, inputFramesSkipped: 0 }
    });
    expect(callbacks.onMetrics).toHaveBeenCalledOnce();
    expect(callbacks.onMetrics).toHaveBeenCalledWith(expect.objectContaining({
      samplingEpoch: 1, windowMs: 2_500, faceLatencyP95Ms: 100
    }));
    client.dispose();
  });

  it("reports a distinct cold-start timeout after the mobile allowance", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks } = createClient();

    vi.advanceTimersByTime(74_999);
    expect(callbacks.onError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callbacks.onError).toHaveBeenCalledWith(
      "FACE_MODEL_INIT_TIMEOUT",
      false,
      "本地分析连续 75 秒没有进展"
    );
    client.dispose();
  });

  it("forwards asset download progress for the active session", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    worker.emit({
      type: "LOAD_PROGRESS",
      sessionId: "session-a",
      progress: {
        resource: "face",
        stage: "downloading",
        loadedBytes: 2_000,
        totalBytes: 4_000,
        attempt: 1
      }
    });
    expect(callbacks.onLoadProgress).toHaveBeenCalledWith({
      resource: "face",
      stage: "downloading",
      loadedBytes: 2_000,
      totalBytes: 4_000,
      attempt: 1
    });
    client.dispose();
  });

  it("ignores an error event from a Worker replaced by a newer session", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker: firstWorker } = createClient();
    const staleError = firstWorker.onerror!;

    client.init("session-b", "preferred", false);
    staleError({ message: "stale worker failure" } as ErrorEvent);

    expect(callbacks.onError).not.toHaveBeenCalledWith(
      "INTERNAL_STATE_ERROR",
      false,
      "stale worker failure"
    );
    client.dispose();
  });

  it("keeps a slow initialization alive while download progress continues", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();

    vi.advanceTimersByTime(60_000);
    worker.emit({
      type: "LOAD_PROGRESS",
      sessionId: "session-a",
      progress: { resource: "runtime", stage: "downloading", loadedBytes: 100, totalBytes: 1_000, attempt: 1 }
    });
    vi.advanceTimersByTime(60_000);
    expect(callbacks.onError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(callbacks.onError).toHaveBeenCalledWith(
      "FACE_MODEL_INIT_TIMEOUT",
      false,
      "本地分析连续 75 秒没有进展"
    );
    client.dispose();
  });

  it("blocks frames until the first lazy Hand initialization is ready", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, worker } = createClient();

    client.enableHands(true);
    client.enableHands(true);
    expect(posted(worker, "ENABLE_HANDS")).toHaveLength(1);
    expect(client.busy).toBe(true);

    const blockedBitmap = { close: vi.fn() } as unknown as ImageBitmap;
    expect(client.process(blockedBitmap, performance.now())).toBe(false);
    expect(blockedBitmap.close).toHaveBeenCalledOnce();
    expect(posted(worker, "PROCESS_FRAME")).toHaveLength(0);

    // Disabling is queued behind initialization in the serialized Worker and
    // therefore must not make the client appear ready prematurely.
    client.enableHands(false);
    expect(client.busy).toBe(true);

    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    expect(client.busy).toBe(false);

    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "hand",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });
    expect(client.busy).toBe(false);

    const acceptedBitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const capturedAtMs = performance.now();
    expect(client.process(acceptedBitmap, capturedAtMs)).toBe(true);
    expect(acceptedBitmap.close).not.toHaveBeenCalled();
    expect(posted(worker, "PROCESS_FRAME")).toHaveLength(1);

    worker.emit(result(1, capturedAtMs));
    client.dispose();
  });

  it("waits for the Worker disable acknowledgement before releasing Hand backpressure", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();

    client.enableHands(true);
    client.enableHands(false);
    expect(client.busy).toBe(true);

    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    expect(client.busy).toBe(false);
    expect(callbacks.onReady).not.toHaveBeenCalledWith("hand", expect.anything());
    client.dispose();
  });

  it("ignores a stale disable acknowledgement after Hands are re-enabled", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();

    client.enableHands(true);
    client.enableHands(false);
    client.enableHands(true);
    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    expect(client.busy).toBe(true);

    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "hand",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });
    expect(client.busy).toBe(false);
    expect(callbacks.onReady).toHaveBeenCalledWith("hand", "CPU");
    client.dispose();
  });

  it("re-enables an already initialized Hand model without waiting for another READY", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, worker } = createClient();

    client.enableHands(true);
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "hand",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });
    client.enableHands(false);
    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    client.enableHands(true);

    expect(client.busy).toBe(false);
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    expect(client.process(bitmap, performance.now())).toBe(true);
    client.dispose();
  });

  it("keeps a cached Hand model ready after a repeated acknowledgement on re-enable", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, worker } = createClient();
    const ready = { type: "READY", sessionId: "session-a", component: "hand", delegate: "CPU", packageVersion: "1.0.1" } as const;
    client.enableHands(true);
    worker.emit(ready);
    client.enableHands(false);
    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    client.enableHands(true);
    worker.emit(ready);
    client.enableHands(false);
    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    client.enableHands(true);
    expect(client.busy).toBe(false);
    client.dispose();
  });

  it("accepts the cached Hand acknowledgement after an off-toggle races its initial READY", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    const ready = { type: "READY", sessionId: "session-a", component: "hand", delegate: "CPU", packageVersion: "1.0.1" } as const;
    client.enableHands(true);
    client.enableHands(false);
    worker.emit(ready);
    worker.emit({ type: "HAND_DISABLED", sessionId: "session-a" });
    expect(callbacks.onReady).not.toHaveBeenCalled();
    client.enableHands(true);
    worker.emit(ready);
    expect(client.busy).toBe(false);
    expect(callbacks.onReady).toHaveBeenCalledWith("hand", "CPU");
    client.dispose();
  });

  it("recovers after Hand initialization fails and permits an explicit retry", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();

    client.enableHands(true);
    worker.emit({
      type: "ERROR",
      sessionId: "session-a",
      code: "HAND_MODEL_INIT_FAILED",
      recoverable: true,
      message: "hand unavailable"
    });

    expect(client.busy).toBe(false);
    expect(callbacks.onError).toHaveBeenCalledWith(
      "HAND_MODEL_INIT_FAILED",
      true,
      "hand unavailable"
    );

    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const capturedAtMs = performance.now();
    expect(client.process(bitmap, capturedAtMs)).toBe(true);
    worker.emit(result(1, capturedAtMs));

    client.enableHands(true);
    expect(posted(worker, "ENABLE_HANDS")).toHaveLength(2);
    expect(client.busy).toBe(true);
    client.dispose();
  });

  it("releases Hand initialization backpressure after a non-recoverable error", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, worker } = createClient();

    client.enableHands(true);
    worker.emit({
      type: "ERROR",
      sessionId: "session-a",
      code: "INTERNAL_STATE_ERROR",
      recoverable: false,
      message: "worker failed"
    });

    expect(client.busy).toBe(false);
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    expect(client.process(bitmap, performance.now())).toBe(true);
    client.dispose();
  });

  it("degrades only Hand if lazy initialization stops making progress", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "face",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });

    client.enableHands(true);
    expect(client.busy).toBe(true);
    vi.advanceTimersByTime(HAND_INIT_IDLE_TIMEOUT_MS);

    expect(client.busy).toBe(false);
    expect(callbacks.onError).toHaveBeenCalledWith(
      "HAND_MODEL_INIT_FAILED",
      true,
      "手部模型连续 45 秒没有下载或初始化进展，已关闭手部提示"
    );
    expect(posted(worker, "ENABLE_HANDS")).toEqual([
      expect.objectContaining({ enabled: true }),
      expect.objectContaining({ enabled: false })
    ]);

    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    expect(client.process(bitmap, performance.now())).toBe(true);
    client.dispose();
  });

  it("keeps slow Hand loading alive on progress without rearming the Face watchdog", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "face",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });

    client.enableHands(true);
    for (const loadedBytes of [100, 200, 300]) {
      vi.advanceTimersByTime(HAND_INIT_IDLE_TIMEOUT_MS - 5_000);
      worker.emit({
        type: "LOAD_PROGRESS",
        sessionId: "session-a",
        progress: { resource: "hand", stage: "downloading", loadedBytes, totalBytes: 400, attempt: 1 }
      });
    }
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "hand",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });

    // This exceeds both watchdog windows after Hand becomes ready. Neither a
    // stale Face init timer nor the Hand idle timer may fire.
    vi.advanceTimersByTime(90_000);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onReady).toHaveBeenCalledWith("hand", "CPU");
    expect(client.busy).toBe(false);
    client.dispose();
  });

  it("ignores a late Hand READY after the idle-timeout fallback", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "face",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });
    callbacks.onReady.mockClear();

    client.enableHands(true);
    vi.advanceTimersByTime(HAND_INIT_IDLE_TIMEOUT_MS);
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "hand",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });

    expect(callbacks.onReady).not.toHaveBeenCalled();
    expect(client.busy).toBe(false);
    client.dispose();
  });

  it("normalizes Worker timestamps and reports main-thread round-trip latency", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    const capturedAtMs = performance.now() - 5;
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;

    expect(client.process(bitmap, capturedAtMs)).toBe(true);
    worker.emit(result(1, capturedAtMs));
    expect(callbacks.onResult).toHaveBeenCalledTimes(1);
    expect(callbacks.onResult.mock.calls[0][0].completedAtMs).not.toBe(999_999);

    worker.emit({
      type: "PERF_METRICS",
      sessionId: "session-a",
      metrics: { windowMs: 2_500, faceCalls: 1, handCalls: 0, inputFramesSkipped: 0 }
    });
    expect(callbacks.onMetrics.mock.calls[0][0].faceLatencyP95Ms).toBeGreaterThanOrEqual(0);
    expect(callbacks.onMetrics.mock.calls[0][0].faceLatencyP95Ms).toBeLessThan(1_000);
    client.dispose();
  });

  it("allows one slow warm-up frame then restores the strict frame timeout", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "face",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });

    const firstCapturedAt = performance.now();
    expect(client.process({ close: vi.fn() } as unknown as ImageBitmap, firstCapturedAt)).toBe(true);
    vi.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS - 1);
    expect(callbacks.onError).not.toHaveBeenCalled();
    worker.emit(result(1, firstCapturedAt));

    const secondCapturedAt = performance.now();
    expect(client.process({ close: vi.fn() } as unknown as ImageBitmap, secondCapturedAt)).toBe(true);
    vi.advanceTimersByTime(FRAME_TIMEOUT_MS - 1);
    expect(callbacks.onError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callbacks.onError).toHaveBeenCalledWith(
      "INTERNAL_STATE_ERROR",
      false,
      "单帧视觉分析超过 2 秒"
    );
    client.dispose();
  });

  it("reports the wider first-frame warm-up timeout accurately", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { client, callbacks, worker } = createClient();
    worker.emit({
      type: "READY",
      sessionId: "session-a",
      component: "face",
      delegate: "CPU",
      packageVersion: "1.0.1"
    });

    expect(client.process({ close: vi.fn() } as unknown as ImageBitmap, performance.now())).toBe(true);
    vi.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS);

    expect(callbacks.onError).toHaveBeenCalledWith(
      "INTERNAL_STATE_ERROR",
      false,
      "首次视觉分析预热超过 6 秒"
    );
    client.dispose();
  });
});
