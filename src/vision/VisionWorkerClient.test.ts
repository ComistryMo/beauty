import { afterEach, describe, expect, it, vi } from "vitest";

import type { VisionWorkerToMain } from "../domain/types";
import { VisionWorkerClient } from "./VisionWorkerClient";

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

  it("fails fast if lazy Hand initialization never answers", () => {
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
    vi.advanceTimersByTime(15_000);

    expect(client.busy).toBe(false);
    expect(callbacks.onError).toHaveBeenCalledWith(
      "INTERNAL_STATE_ERROR",
      false,
      "手部模型初始化超时，实时分析需要重新启动"
    );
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
});
