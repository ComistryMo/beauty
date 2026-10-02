// @vitest-environment node
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOcrProcess, OCR_INIT_TIMEOUT_MS } from "./ocr-process.mjs";

class FakeChild extends EventEmitter {
  pid = 123;
  send = vi.fn((_message, callback) => callback?.());
  kill = vi.fn(() => true);
}

function setup(options = {}) {
  const child = new FakeChild();
  const spawnChild = vi.fn(() => child);
  const host = createOcrProcess({ spawnChild, ...options });
  return { child, host, spawnChild };
}

function blankPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const encoded = Buffer.alloc(data.length + 12);
    encoded.writeUInt32BE(data.length);
    body.copy(encoded, 4);
    encoded.writeUInt32BE((crc ^ 0xffffffff) >>> 0, encoded.length - 4);
    return encoded;
  };
  const width = 80;
  const height = 30;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((width * 3 + 1) * height, 255);
  for (let row = 0; row < height; row += 1) pixels[row * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))
  ]);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("bounded local OCR process", () => {
  it("owns a never-ready process and confirms exit before rejecting initialization", async () => {
    vi.useFakeTimers();
    const { child, host } = setup();
    let settled = false;
    const ready = host.ready.catch((error) => { settled = true; return error; });
    await vi.advanceTimersByTimeAsync(OCR_INIT_TIMEOUT_MS - 1);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    expect(host.stopping).toBe(true);
    expect(host.closed).toBe(false);
    expect(settled).toBe(false);
    child.emit("message", { type: "ready" });
    expect(settled).toBe(false);
    child.emit("exit", null, "SIGTERM");
    await expect(ready).resolves.toMatchObject({ code: "OCR_INIT_TIMEOUT" });
    expect(host.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disposes initialization immediately without waiting for an SDK handle", async () => {
    vi.useFakeTimers();
    const { child, host } = setup();
    const ready = host.ready.catch((error) => error);
    const stopping = host.terminate();
    expect(host.terminate()).toBe(stopping);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    child.emit("exit", null, "SIGTERM");
    await stopping;
    await expect(ready).resolves.toMatchObject({ code: "OCR_DISPOSED" });
    await host.terminate();
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("escalates to KILL but waits for actual exit", async () => {
    vi.useFakeTimers();
    const { child, host } = setup({ stopGraceMs: 20 });
    const stopping = host.terminate();
    let stopped = false;
    void stopping.then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(20);
    expect(child.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    expect(stopped).toBe(false);
    child.emit("exit", null, "SIGKILL");
    await stopping;
    expect(host.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds failed cleanup and quarantines the process until a late exit", async () => {
    vi.useFakeTimers();
    const { child, host } = setup({ stopGraceMs: 20 });
    const ready = host.ready.catch((error) => error);
    const stopping = host.terminate().catch((error) => error);
    await vi.advanceTimersByTimeAsync(40);
    await expect(stopping).resolves.toMatchObject({ code: "OCR_STOP_FAILED" });
    await expect(ready).resolves.toMatchObject({ code: "OCR_STOP_FAILED" });
    expect(host.stopping).toBe(true);
    expect(host.closed).toBe(false);
    child.emit("message", { type: "ready" });
    await expect(host.recognize(Buffer.from("private image"))).rejects.toMatchObject({ code: "OCR_DISPOSED" });
    expect(child.send).not.toHaveBeenCalled();
    child.emit("exit", null, "SIGKILL");
    expect(host.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["init-error", "disconnect"])("cleans up %s instead of leaving initialization pending", async (event) => {
    vi.useFakeTimers();
    const { child, host } = setup();
    const ready = host.ready.catch((error) => error);
    if (event === "init-error") child.emit("message", { type: "init-error", detail: "must not be exposed" });
    else child.emit("disconnect");
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    child.emit("exit", 1);
    await expect(ready).resolves.toMatchObject({ code: event === "init-error" ? "OCR_INIT_FAILED" : "OCR_IPC_FAILED" });
    expect((await ready).message).not.toContain("must not be exposed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles synchronous spawn failure without a nonexistent process to await", async () => {
    vi.useFakeTimers();
    const host = createOcrProcess({ spawnChild: () => { throw new Error("private runtime detail"); } });
    await expect(host.ready).rejects.toMatchObject({ code: "OCR_PROCESS_FAILED" });
    expect(host.closed).toBe(true);
    await host.terminate();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("strips provider settings and Node preload flags from the child environment", async () => {
    vi.useFakeTimers();
    const { child, host, spawnChild } = setup();
    const options = spawnChild.mock.calls[0][0];
    expect(Object.keys(options.env).every((key) => ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"].includes(key))).toBe(true);
    expect(options).toMatchObject({ execArgv: [], windowsHide: true, serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] });
    expect(options.env.NODE_OPTIONS).toBeUndefined();
    expect(options.env.MINIMAX_API_KEY).toBeUndefined();
    const stopping = host.terminate();
    child.emit("exit", 0);
    await stopping;
  });

  it("permits only one image and matches results to the active request", async () => {
    vi.useFakeTimers();
    const { child, host } = setup();
    child.emit("message", { type: "ready" });
    await expect(host.ready).resolves.toBe(host);
    expect(vi.getTimerCount()).toBe(0);
    const image = Buffer.from("private image");
    const result = host.recognize(image);
    await expect(host.recognize(image)).rejects.toMatchObject({ code: "OCR_BUSY" });
    const request = child.send.mock.calls[0][0];
    expect(request).toEqual({ type: "recognize", id: 1, image });
    let settled = false;
    void result.then(() => { settled = true; });
    child.emit("message", { type: "result", id: 0, text: "stale", confidence: 100 });
    child.emit("message", { type: "result", id: request.id, text: "invalid", confidence: Number.NaN });
    await Promise.resolve();
    expect(settled).toBe(false);
    child.emit("message", { type: "result", id: request.id, text: "少量底妆", confidence: 90, image, privateDiagnostic: "unused" });
    await expect(result).resolves.toEqual({ data: { text: "少量底妆", confidence: 90 } });

    const second = host.recognize(image);
    child.emit("message", { type: "job-error", id: 2, reason: "private detail" });
    await expect(second).rejects.toMatchObject({ code: "OCR_RECOGNITION_FAILED", message: "Local OCR recognition failed" });
    expect(host.closed).toBe(false);
    const stopping = host.terminate();
    child.emit("exit", 0);
    await stopping;
  });

  it("rejects active recognition when the process crashes", async () => {
    vi.useFakeTimers();
    const { child, host } = setup();
    child.emit("message", { type: "ready" });
    await host.ready;
    const result = host.recognize(Buffer.from("private image")).catch((error) => error);
    child.emit("exit", 1);
    await expect(result).resolves.toMatchObject({ code: "OCR_PROCESS_EXIT" });
    expect(host.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("terminates a real never-ready Node host with an active nested Worker thread", async () => {
    let child;
    let nestedOnline;
    let exitObserved = false;
    const online = new Promise((resolve) => { nestedOnline = resolve; });
    const host = createOcrProcess({
      // The fixture creates the same process/thread topology without loading
      // a model, starting an HTTP server or making network requests.
      spawnChild: (options) => {
        child = spawn(process.execPath, ["-e", `
          const { Worker } = require('node:worker_threads');
          const worker = new Worker('setInterval(() => {}, 1000)', { eval: true });
          worker.on('online', () => process.send({ type: 'nested-online' }));
          process.on('message', () => {});
        `], options);
        child.on("message", (message) => { if (message.type === "nested-online") nestedOnline(); });
        child.once("exit", () => { exitObserved = true; });
        return child;
      },
      initTimeoutMs: 2_000,
      stopGraceMs: 200
    });
    try {
      await Promise.race([online, host.ready]);
      await expect(host.ready).rejects.toMatchObject({ code: "OCR_INIT_TIMEOUT" });
      expect(exitObserved).toBe(true);
      expect(host.closed).toBe(true);
      expect(() => process.kill(child.pid, 0)).toThrow();
    } finally {
      await host.terminate();
    }
  }, 5_000);

  it("warms the packaged local Chinese model and recognizes an in-memory image over IPC", async () => {
    // Uses bundled node_modules assets with cacheMethod=none; no providers,
    // remote language download, output file or user content is involved.
    const host = createOcrProcess({ initTimeoutMs: 10_000 });
    let timeout;
    try {
      await host.ready;
      timeout = setTimeout(() => {
        void host.terminate(Object.assign(new Error("Local OCR test recognition timed out"), { code: "OCR_TIMEOUT" })).catch(() => undefined);
      }, 5_000);
      await expect(host.recognize(Buffer.from("not an image"))).rejects.toMatchObject({ code: "OCR_RECOGNITION_FAILED" });
      expect(host.closed).toBe(false);
      const result = await host.recognize(blankPng());
      expect(result).toEqual({ data: { text: "", confidence: 0 } });
    } finally {
      clearTimeout(timeout);
      await host.terminate();
    }
    expect(host.closed).toBe(true);
  }, 20_000);
});
