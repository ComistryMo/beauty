/// <reference types="node" />
// @vitest-environment node
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { PerfMetrics } from "../domain/types";
import { PerformanceGovernor } from "./performance";

const source = readFileSync(new URL("../../public/workers/cv.worker.js", import.meta.url), "utf8");

function workerHarness() {
  let now = 0;
  let inferenceMs = 5;
  let handInitFailureMs: number | undefined;
  const createHand = vi.fn(async () => {
    if (handInitFailureMs === undefined) return { close: vi.fn(), detectForVideo: () => ({}) };
    now += handInitFailureMs;
    throw new Error("simulated Hand initialization failure");
  });
  const self = {
    location: { href: "http://localhost/workers/cv.worker.js", origin: "http://localhost" },
    fetch: vi.fn(() => { throw new Error("Tests must not fetch models"); }),
    postMessage: vi.fn(),
    onmessage: undefined as undefined | ((event: { data: unknown }) => void)
  };
  const context = createContext({
    self,
    importScripts: vi.fn(),
    performance: { now: () => now },
    OffscreenCanvas: class { getContext() { return null; } },
    Vision: {
      FilesetResolver: { forVisionTasks: async () => ({}) },
      FaceLandmarker: {
        createFromOptions: async () => ({
          close: vi.fn(),
          detectForVideo: () => {
            now += inferenceMs;
            return { faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]] };
          }
        })
      },
      HandLandmarker: {
        createFromOptions: createHand
      }
    },
    AbortController, Request, Response, Headers, Blob, URL, setTimeout, clearTimeout
  });
  runInContext(source, context);
  const send = async (data: unknown) => {
    self.onmessage!({ data });
    await runInContext("operation", context);
  };
  const metrics = () => self.postMessage.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "PERF_METRICS")
    .map((message) => message.metrics as PerfMetrics);
  let seq = 0;
  return {
    send, metrics, self, createHand,
    post: (data: unknown) => self.onmessage!({ data }),
    drain: async () => { await runInContext("operation", context); },
    setTime: (value: number) => { now = value; },
    setInferenceMs: (value: number) => { inferenceMs = value; },
    setHandInitFailureMs: (value: number) => { handInitFailureMs = value; },
    init: (sessionId = "test-session") => send({
      type: "INIT", sessionId, quality: "preferred", preferGpu: false,
      wasmRootUrl: "/wasm", faceModelUrl: "/face.task", handModelUrl: "/hand.task"
    }),
    frame: async (at: number) => {
      now = at;
      const frame = { width: 640, height: 360, close: vi.fn() };
      await send({ type: "PROCESS_FRAME", sessionId: "test-session", seq: ++seq, capturedAtMs: at, frame });
      expect(frame.close).toHaveBeenCalledOnce();
    }
  };
}

function deferNextHand(worker: ReturnType<typeof workerHarness>) {
  const candidate = { close: vi.fn(), detectForVideo: () => ({}) };
  let resolve!: (model: typeof candidate) => void;
  worker.createHand.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  return { candidate, finish: () => resolve(candidate) };
}

const handToggle = (enabled: boolean, sessionId = "test-session") => ({ type: "ENABLE_HANDS", sessionId, enabled });
const handReady = (worker: ReturnType<typeof workerHarness>) => worker.self.postMessage.mock.calls
  .map(([message]) => message)
  .filter((message) => message.type === "READY" && message.component === "hand");

describe("Worker queued Hand intent", () => {
  it("does not restart a superseded enable after true/false/true/false cancels a deferred model", async () => {
    const worker = workerHarness();
    await worker.init();
    const deferred = deferNextHand(worker);
    worker.post(handToggle(true));
    await vi.waitFor(() => expect(worker.createHand).toHaveBeenCalledOnce());
    worker.post(handToggle(false));
    worker.post(handToggle(true));
    worker.post(handToggle(false));
    deferred.finish();
    await worker.drain();

    expect(worker.createHand).toHaveBeenCalledOnce();
    expect(deferred.candidate.close).toHaveBeenCalledOnce();
    expect(handReady(worker)).toEqual([]);
    for (const at of [0, 34, 68, 102]) await worker.frame(at);
    expect(worker.self.postMessage.mock.calls.filter(([message]) => message.type === "VISION_RESULT")
      .every(([message]) => message.result.taskRan === "face")).toBe(true);
  });

  it("honors the final true request after closing the cancelled candidate", async () => {
    const worker = workerHarness();
    await worker.init();
    const deferred = deferNextHand(worker);
    worker.post(handToggle(true));
    await vi.waitFor(() => expect(worker.createHand).toHaveBeenCalledOnce());
    worker.post(handToggle(false));
    worker.post(handToggle(true));
    deferred.finish();
    await worker.drain();

    expect(worker.createHand).toHaveBeenCalledTimes(2);
    expect(deferred.candidate.close).toHaveBeenCalledOnce();
    expect(handReady(worker)).toHaveLength(1);
    for (const at of [0, 34, 68, 102]) await worker.frame(at);
    expect(worker.self.postMessage.mock.calls.filter(([message]) => message.type === "VISION_RESULT")
      .map(([message]) => message.result.taskRan)).toEqual(["face", "face", "face", "hand"]);
  });

  it.each(["quality", "dispose", "replacement", "reinitialize"] as const)("invalidates queued enables when %s ends their eligibility", async (boundary) => {
    const worker = workerHarness();
    await worker.init();
    const deferred = deferNextHand(worker);
    worker.post(handToggle(true));
    await vi.waitFor(() => expect(worker.createHand).toHaveBeenCalledOnce());
    worker.post(handToggle(false));
    worker.post(handToggle(true));
    let initialization: Promise<void> | undefined;
    if (boundary === "quality") worker.post({ type: "SET_QUALITY", sessionId: "test-session", quality: "face_only" });
    else if (boundary === "dispose") worker.post({ type: "DISPOSE", sessionId: "test-session" });
    else initialization = worker.init(boundary === "replacement" ? "new-session" : "test-session");
    deferred.finish();
    await worker.drain();
    await initialization;

    expect(worker.createHand).toHaveBeenCalledOnce();
    expect(deferred.candidate.close).toHaveBeenCalledOnce();
    expect(handReady(worker)).toEqual([]);
    if (boundary === "replacement") {
      await worker.send(handToggle(true, "test-session"));
      expect(worker.createHand).toHaveBeenCalledOnce();
      await worker.send(handToggle(true, "new-session"));
      expect(worker.createHand).toHaveBeenCalledTimes(2);
      expect(handReady(worker)).toEqual([expect.objectContaining({ sessionId: "new-session" })]);
    } else if (boundary === "reinitialize") {
      await worker.send(handToggle(true));
      expect(worker.createHand).toHaveBeenCalledTimes(2);
      expect(handReady(worker)).toHaveLength(1);
    } else {
      await worker.send(handToggle(true));
      expect(worker.createHand).toHaveBeenCalledOnce();
    }
  });

  it("ignores another session's cancel and downgrade during a valid initialization", async () => {
    const worker = workerHarness();
    await worker.init();
    const deferred = deferNextHand(worker);
    worker.post(handToggle(true));
    await vi.waitFor(() => expect(worker.createHand).toHaveBeenCalledOnce());
    worker.post(handToggle(false, "old-session"));
    worker.post({ type: "SET_QUALITY", sessionId: "old-session", quality: "face_only" });
    worker.post({ type: "DISPOSE", sessionId: "old-session" });
    deferred.finish();
    await worker.drain();

    expect(worker.createHand).toHaveBeenCalledOnce();
    expect(deferred.candidate.close).not.toHaveBeenCalled();
    expect(handReady(worker)).toHaveLength(1);
  });
});

describe("Worker active performance windows", () => {
  it("acknowledges re-enabling a cached Hand model even if its initial READY arrived after an off-toggle", async () => {
    const worker = workerHarness();
    await worker.init();
    await worker.send({ type: "ENABLE_HANDS", sessionId: "test-session", enabled: true });
    expect(worker.self.postMessage.mock.calls.filter(([message]) => message.type === "READY" && message.component === "hand")).toHaveLength(1);
    await worker.send({ type: "ENABLE_HANDS", sessionId: "test-session", enabled: false });
    await worker.send({ type: "ENABLE_HANDS", sessionId: "test-session", enabled: true });
    expect(worker.self.postMessage.mock.calls.filter(([message]) => message.type === "READY" && message.component === "hand")).toHaveLength(2);
  });

  it("starts measuring at the first frame rather than counting time waiting for camera input", async () => {
    const worker = workerHarness();
    await worker.init();
    await worker.frame(20_000);
    expect(worker.metrics()).toEqual([]);
    await worker.frame(22_500);
    expect(worker.metrics()).toHaveLength(1);
    expect(worker.metrics()[0]).toMatchObject({ windowMs: 2_505, faceCalls: 2 });
  });

  it("excludes an explicit pause from the next metrics window", async () => {
    const worker = workerHarness();
    await worker.init();
    await worker.frame(0);
    await worker.frame(2_500);
    worker.setTime(22_500);
    await worker.send({ type: "RESET_METRICS", sessionId: "test-session", samplingEpoch: 2 });
    const beforeResume = worker.metrics().length;
    await worker.frame(25_000);
    expect(worker.metrics()).toHaveLength(beforeResume);
    await worker.frame(27_500);
    expect(worker.metrics().at(-1)).toMatchObject({ samplingEpoch: 2, windowMs: 2_505, faceCalls: 2 });
    expect(worker.self.postMessage.mock.calls.some(([message]) => message.type === "ERROR")).toBe(false);
  });

  it("still measures a genuinely slow first inference in full after a restart", async () => {
    const worker = workerHarness();
    await worker.init();
    worker.setTime(20_000);
    await worker.send({ type: "RESET_METRICS", sessionId: "test-session", samplingEpoch: 1 });
    worker.setInferenceMs(5_500);
    await worker.frame(25_000);
    const measured = worker.metrics().at(-1)!;
    expect(measured).toMatchObject({ samplingEpoch: 1, windowMs: 5_500, faceCalls: 1 });
    expect(new PerformanceGovernor("preferred").evaluate(measured)).toMatchObject({ quality: "face_only", changed: true });
  });

  it("does not count a failed lazy Hand initialization as slow Face throughput", async () => {
    const worker = workerHarness();
    await worker.init();
    await worker.frame(0);
    await worker.frame(2_500);
    worker.setHandInitFailureMs(20_000);
    await worker.send({ type: "ENABLE_HANDS", sessionId: "test-session", enabled: true });
    expect(worker.self.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "ERROR", code: "HAND_MODEL_INIT_FAILED" }));
    const beforeResume = worker.metrics().length;

    await worker.frame(25_000);
    expect(worker.metrics()).toHaveLength(beforeResume);
    await worker.frame(27_500);
    expect(worker.metrics().at(-1)).toMatchObject({ windowMs: 2_505, faceCalls: 2 });
  });
});
