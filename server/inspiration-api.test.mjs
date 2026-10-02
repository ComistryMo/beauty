// @vitest-environment node
import { EventEmitter, getEventListeners, once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInspirationApiHandler } from "./inspiration-api.mjs";

const { createOcrHost, planTutorial } = vi.hoisted(() => ({ createOcrHost: vi.fn(), planTutorial: vi.fn() }));
vi.mock("./ocr-process.mjs", () => ({ createOcrProcess: createOcrHost }));
vi.mock("./minimax-client.mjs", async (importOriginal) => ({
  ...await importOriginal(),
  createMinimaxTutorialPlan: planTutorial
}));

beforeEach(() => {
  createOcrHost.mockReset();
  planTutorial.mockReset().mockResolvedValue({ used: false, reason: "local provider stub" });
});

function request(body = {}, headers = { "content-type": "application/json" }, end = true) {
  const stream = new PassThrough();
  stream.method = "POST";
  stream.url = "/api/inspiration/import";
  stream.headers = headers;
  if (end) queueMicrotask(() => stream.end(JSON.stringify(body)));
  return stream;
}

function response() {
  const headers = {};
  return Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    status: undefined,
    body: "",
    writeHead(status, values) {
      this.status = status;
      Object.assign(headers, values);
      return this;
    },
    end(value = "") {
      this.body += value;
      this.writableEnded = true;
    },
    headers
  });
}

function abortableGate(signal) {
  let finish;
  let aborted;
  const promise = new Promise((resolve, reject) => {
    finish = resolve;
    aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  }).finally(() => signal.removeEventListener("abort", aborted));
  return { promise, finish };
}

function screenshot() {
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(32, 16);
  bytes.writeUInt32BE(24, 20);
  return { type: "image/png", dataBase64: bytes.toString("base64") };
}

describe("inspiration API admission controls", () => {
  it("reports whether optional intelligent analysis is configured", async () => {
    const handler = createInspirationApiHandler({ importer: vi.fn() });
    const input = request({}, {});
    input.method = "GET";
    input.url = "/api/inspiration/config";
    const output = response();
    await handler(input, output);
    expect(output.status).toBe(200);
    expect(JSON.parse(output.body)).toMatchObject({
      ok: true,
      intelligentAnalysis: { provider: "MiniMax", reasoning: "none" }
    });
  });

  it("rejects non-JSON requests before invoking the importer", async () => {
    const importer = vi.fn();
    const handler = createInspirationApiHandler({ importer });
    const output = response();
    await handler(request({}, { "content-type": "text/plain" }), output);
    expect(output.status).toBe(415);
    expect(JSON.parse(output.body).error.code).toBe("UNSUPPORTED_MEDIA_TYPE");
    expect(importer).not.toHaveBeenCalled();
  });

  it("limits concurrent OCR/import work", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const importer = vi.fn(async () => gate);
    const handler = createInspirationApiHandler({ importer, maxConcurrent: 1 });
    const firstOutput = response();
    const first = handler(request({ url: "https://xhslink.cn/o/one" }), firstOutput);
    await vi.waitFor(() => expect(importer).toHaveBeenCalledTimes(1));
    const secondOutput = response();
    await handler(request({ url: "https://xhslink.cn/o/two" }), secondOutput);
    expect(secondOutput.status).toBe(429);
    expect(JSON.parse(secondOutput.body).error.code).toBe("IMPORT_BUSY");
    release({ source: {}, topics: [], ocr: [], warnings: [] });
    await first;
  });

  it("rate limits repeated imports and advertises retry-after", async () => {
    const importer = vi.fn(async () => ({ source: {}, topics: [], ocr: [], warnings: [] }));
    const handler = createInspirationApiHandler({ importer, maxRequestsPerWindow: 1, rateWindowMs: 60_000 });
    const firstOutput = response();
    await handler(request({}), firstOutput);
    expect(firstOutput.status).toBe(200);
    const secondOutput = response();
    await handler(request({}), secondOutput);
    expect(secondOutput.status).toBe(429);
    expect(secondOutput.headers["retry-after"]).toBeTruthy();
    expect(JSON.parse(secondOutput.body).error.code).toBe("IMPORT_RATE_LIMIT");
  });

  it("returns a client error for a malformed request URL", async () => {
    const handler = createInspirationApiHandler({ importer: vi.fn() });
    const input = request({}, {});
    input.url = "http://[invalid";
    const output = response();

    await handler(input, output);

    expect(output.status).toBe(400);
    expect(JSON.parse(output.body)).toMatchObject({ error: { code: "INVALID_URL" } });
  });

  it("rejects new imports synchronously after shutdown while leaving read-only config available", async () => {
    const shutdown = new AbortController();
    const importer = vi.fn();
    const handler = createInspirationApiHandler({ importer, signal: shutdown.signal });
    shutdown.abort(new Error("server shutdown"));
    const output = response();
    await handler(request({}), output);
    expect(output.status).toBe(503);
    expect(JSON.parse(output.body)).toMatchObject({ error: { code: "IMPORT_SHUTTING_DOWN" } });
    expect(importer).not.toHaveBeenCalled();
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);

    const config = request();
    config.method = "GET";
    config.url = "/api/inspiration/config";
    const configOutput = response();
    await handler(config, configOutput);
    expect(configOutput.status).toBe(200);
  });

  it("aborts active import signals immediately and releases admission listeners", async () => {
    const shutdown = new AbortController();
    const importer = vi.fn(({ signal }) => abortableGate(signal).promise);
    const handler = createInspirationApiHandler({ importer, signal: shutdown.signal });
    const inputs = [request(), request()];
    const outputs = [response(), response()];
    const pending = inputs.map((input, index) => handler(input, outputs[index]));
    await vi.waitFor(() => expect(importer).toHaveBeenCalledTimes(2));
    const reason = new Error("server shutdown");
    shutdown.abort(reason);
    const signals = importer.mock.calls.map(([input]) => input.signal);
    try {
      expect(signals.every((signal) => signal.aborted && signal.reason === reason)).toBe(true);
    } finally {
      // Keep the red test bounded too: emulate client disconnect if the old
      // implementation failed to forward the server shutdown signal.
      outputs.forEach((output) => output.emit("close"));
      await Promise.all(pending);
    }
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
    expect(signals.every((signal) => getEventListeners(signal, "abort").length === 0)).toBe(true);
    expect(inputs.every((input) => input.listenerCount("aborted") === 0)).toBe(true);
    expect(outputs.every((output) => output.listenerCount("close") === 0 && output.status === 503)).toBe(true);
  });

  it("interrupts an unfinished body upload instead of waiting for EOF during shutdown", async () => {
    const shutdown = new AbortController();
    const importer = vi.fn();
    const handler = createInspirationApiHandler({ importer, signal: shutdown.signal });
    const input = request({}, { "content-type": "application/json" }, false);
    const output = response();
    const pending = handler(input, output);
    input.write('{"screenshots":[');
    shutdown.abort(new Error("server shutdown"));
    try {
      expect(input.destroyed).toBe(true);
    } finally {
      if (!input.destroyed) input.destroy();
      await pending;
    }
    expect(importer).not.toHaveBeenCalled();
    expect(input.listenerCount("aborted")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it("closes a real partial HTTP upload and releases its request listeners", async () => {
    const shutdown = new AbortController();
    const importer = vi.fn();
    const handler = createInspirationApiHandler({ importer, signal: shutdown.signal });
    let input;
    let output;
    let handling;
    let started;
    const bodyStarted = new Promise((resolve) => { started = resolve; });
    const server = createServer((request, response) => {
      input = request;
      output = response;
      handling = handler(request, response);
      request.once("data", started);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const client = httpRequest({
      host: "127.0.0.1", port: server.address().port, path: "/api/inspiration/import", method: "POST",
      headers: { "content-type": "application/json" }
    });
    const clientClosed = new Promise((resolve) => {
      client.once("error", resolve);
      client.once("response", (response) => { response.resume(); resolve(response); });
    });
    try {
      client.write('{"screenshots":[');
      await bodyStarted;
      shutdown.abort(new Error("server shutdown"));
      await handling;
      await expect(clientClosed).resolves.toMatchObject({ code: "ECONNRESET" });
      expect(input.destroyed).toBe(true);
      expect(output.destroyed).toBe(true);
      expect(importer).not.toHaveBeenCalled();
      expect(input.listenerCount("aborted")).toBe(0);
      expect(output.listenerCount("close")).toBe(0);
      expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
    } finally {
      client.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 3_000);

  it("keeps one client's cancellation isolated from another request and releases its slot", async () => {
    const shutdown = new AbortController();
    const gates = [];
    const importer = vi.fn(({ signal }) => {
      const gate = abortableGate(signal);
      gates.push(gate);
      return gate.promise;
    });
    const handler = createInspirationApiHandler({ importer, signal: shutdown.signal });
    const cancelledOutput = response();
    const first = handler(request(), cancelledOutput);
    const secondOutput = response();
    const second = handler(request(), secondOutput);
    await vi.waitFor(() => expect(importer).toHaveBeenCalledTimes(2));
    cancelledOutput.destroyed = true;
    cancelledOutput.emit("close");
    await first;
    expect(importer.mock.calls[0][0].signal.aborted).toBe(true);
    expect(importer.mock.calls[1][0].signal.aborted).toBe(false);
    expect(shutdown.signal.aborted).toBe(false);
    const thirdOutput = response();
    const third = handler(request(), thirdOutput);
    await vi.waitFor(() => expect(importer).toHaveBeenCalledTimes(3));
    gates[1].finish({ source: {}, topics: [], ocr: [], warnings: [] });
    gates[2].finish({ source: {}, topics: [], ocr: [], warnings: [] });
    await Promise.all([second, third]);
    expect(secondOutput.status).toBe(200);
    expect(thirdOutput.status).toBe(200);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it.each([false, true])("prevents LLM fallback after shutdown even when OCR cleanup fails: %s", async (cleanupFails) => {
    vi.resetModules();
    const { importInspiration, disposeOcr } = await import("./inspiration-core.mjs");
    const { createInspirationApiHandler: freshHandler } = await import("./inspiration-api.mjs");
    let failRecognition;
    const host = {
      closed: false,
      stopping: false,
      recognize: vi.fn(() => new Promise((_resolve, reject) => { failRecognition = reject; })),
      terminate: vi.fn(async () => {
        host.closed = !cleanupFails;
        host.stopping = cleanupFails;
        const error = Object.assign(new Error("local cleanup stub"), { code: cleanupFails ? "OCR_STOP_FAILED" : "OCR_DISPOSED" });
        failRecognition?.(error);
        if (cleanupFails) throw error;
      })
    };
    host.ready = Promise.resolve(host);
    createOcrHost.mockReturnValue(host);
    const shutdown = new AbortController();
    const importer = vi.fn((input) => importInspiration(input));
    const handler = freshHandler({ importer, signal: shutdown.signal });
    const body = { screenshots: [screenshot()], userText: "少量气垫完成底妆。", useLlm: true };
    const outputs = [response(), response()];
    const pending = outputs.map((output) => handler(request(body), output));
    await vi.waitFor(() => expect(host.recognize).toHaveBeenCalledOnce());
    shutdown.abort(new Error("server shutdown"));
    const abortedAtShutdown = importer.mock.calls.map(([input]) => input.signal.aborted);
    // Mirrors app-server ordering: abort admission first, then stop OCR while
    // other shutdown work (such as Vite) may still be pending.
    await disposeOcr().catch((error) => expect(error.code).toBe("OCR_STOP_FAILED"));
    await Promise.all(pending);
    expect(abortedAtShutdown).toEqual([true, true]);
    expect(planTutorial).not.toHaveBeenCalled();
    expect(host.recognize).toHaveBeenCalledOnce();
    expect(createOcrHost).toHaveBeenCalledOnce();
    expect(outputs.every((output) => output.status === 503 && output.listenerCount("close") === 0)).toBe(true);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it.each(["download", "provider"])("forwards shutdown cancellation while awaiting %s", async (stage) => {
    vi.resetModules();
    const { createInspirationApiHandler: freshHandler } = await import("./inspiration-api.mjs");
    const shutdown = new AbortController();
    let operationSignal;
    let finishOperation;
    const operation = vi.fn((_input, { signal }) => {
      operationSignal = signal;
      const gate = abortableGate(signal);
      finishOperation = gate.finish;
      return gate.promise;
    });
    if (stage === "download") vi.stubGlobal("fetch", operation);
    else planTutorial.mockImplementation(operation);
    const handler = freshHandler({ signal: shutdown.signal });
    const output = response();
    const pending = handler(request({
      ...(stage === "download" && { url: "https://xhslink.cn/o/local-stub" }),
      userText: "少量气垫完成底妆。",
      useLlm: true
    }), output);
    await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
    shutdown.abort(new Error("server shutdown"));
    try {
      expect(operationSignal.aborted).toBe(true);
    } finally {
      // Bound the red path without making any real fetch/provider request.
      output.destroyed = true;
      output.emit("close");
      finishOperation({ used: false });
      await pending;
    }
    if (stage === "download") expect(planTutorial).not.toHaveBeenCalled();
    expect(createOcrHost).not.toHaveBeenCalled();
    expect(output.listenerCount("close")).toBe(0);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });
});
