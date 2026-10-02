import { PassThrough, Readable } from "node:stream";
import { EventEmitter, getEventListeners, once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSpeechStateForTests } from "./minimax-speech.mjs";
import { createSpeechApiHandler } from "./speech-api.mjs";

function request(method, url, body) {
  const encoded = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const stream = Readable.from(encoded.length ? [encoded] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { "content-length": String(encoded.length), "content-type": "application/json" };
  return stream;
}

class FakeResponse extends EventEmitter {
  status = 0;
  headers = {};
  body = Buffer.alloc(0);
  destroyed = false;
  writableEnded = false;
  writeHead(status, headers = {}) {
    this.status = status;
    this.headers = headers;
    return this;
  }
  end(value) {
    this.body = value === undefined ? Buffer.alloc(0) : Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    this.writableEnded = true;
    return this;
  }
}

function response() {
  return new FakeResponse();
}

function dynamicInput(text = "少量多次完成当前步骤。") {
  return { routineId: "inspiration-shutdown", routineVersion: "demo-1", stepId: "base", text, persona: "gentle" };
}

function providerResponse() {
  return new Response(JSON.stringify({
    data: { audio: Buffer.from("ID3-shutdown-test-audio").toString("hex"), status: 2 },
    base_resp: { status_code: 0 }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  delete process.env.MINIMAX_API_KEY;
  vi.unstubAllGlobals();
  resetSpeechStateForTests();
});

describe("speech same-origin API", () => {
  it("returns a bounded 422 for malformed JSON objects without invoking MiniMax", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = response();

    await createSpeechApiHandler()(request("POST", "/api/speech/synthesize", null), result);

    expect(result.status).toBe(422);
    expect(JSON.parse(result.body.toString())).toMatchObject({ error: { code: "INVALID_SPEECH_REQUEST" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns validated MP3 bytes for one dynamic step without exposing provider JSON", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    const audio = Buffer.from("ID3-api-audio-content");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      data: { audio: audio.toString("hex"), status: 2 },
      extra_info: { usage_characters: 20 },
      base_resp: { status_code: 0, status_msg: "success" }
    }), { status: 200, headers: { "content-type": "application/json" } })));
    const result = response();
    const handled = await createSpeechApiHandler()(request("POST", "/api/speech/synthesize", {
      routineId: "inspiration-api-test",
      routineVersion: "demo-1",
      stepId: "base",
      text: "少量多次完成当前步骤。",
      persona: "gentle"
    }), result);

    expect(handled).toBe(true);
    expect(result.status).toBe(200);
    expect(result.headers).toMatchObject({
      "content-type": "audio/mpeg",
      "cache-control": "no-store",
      "x-speech-cache": "miss"
    });
    expect(result.body.equals(audio)).toBe(true);
    expect(result.body.toString()).not.toContain("api-test-key");
  });

  it("rejects oversized request bodies before invoking the provider", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const oversized = request("POST", "/api/speech/synthesize", {});
    oversized.headers["content-length"] = String(17 * 1024);
    const result = response();
    await createSpeechApiHandler()(oversized, result);
    expect(result.status).toBe(413);
    expect(JSON.parse(result.body.toString())).toMatchObject({ error: { code: "REQUEST_TOO_LARGE" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-JSON payloads before reading the request body", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const input = request("POST", "/api/speech/synthesize", {});
    input.headers["content-type"] = "text/plain";
    const result = response();

    await createSpeechApiHandler()(input, result);

    expect(result.status).toBe(415);
    expect(JSON.parse(result.body.toString())).toMatchObject({ error: { code: "UNSUPPORTED_MEDIA_TYPE" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turns a malformed request URL into a client error", async () => {
    const result = response();
    const input = request("GET", "http://[invalid");

    await createSpeechApiHandler()(input, result);

    expect(result.status).toBe(400);
    expect(JSON.parse(result.body.toString())).toMatchObject({ error: { code: "INVALID_URL" } });
  });

  it("aborts an in-flight provider request when the client disconnects", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    let providerSignal;
    const fetchMock = vi.fn(async (_url, init) => {
      providerSignal = init.signal;
      return await new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = response();
    const pending = createSpeechApiHandler()(request("POST", "/api/speech/synthesize", {
      routineId: "inspiration-disconnect",
      routineVersion: "demo-1",
      stepId: "base",
      text: "一次性关闭语音请求。",
      persona: "gentle"
    }), result);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    result.emit("close");
    await pending;

    expect(providerSignal?.aborted).toBe(true);
    expect(result.status).toBe(0);
  });

  it("rejects synthesis synchronously after shutdown while leaving config available", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    const fetchMock = vi.fn(async () => providerResponse());
    vi.stubGlobal("fetch", fetchMock);
    const shutdown = new AbortController();
    const handler = createSpeechApiHandler({ signal: shutdown.signal });
    shutdown.abort(new Error("server shutdown"));
    const result = response();
    const pending = handler(request("POST", "/api/speech/synthesize", dynamicInput()), result);
    try {
      expect(result.status).toBe(503);
    } finally {
      await pending;
    }
    expect(JSON.parse(result.body.toString())).toMatchObject({ error: { code: "TTS_SHUTTING_DOWN" } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);

    const config = response();
    await handler(request("GET", "/api/speech/config"), config);
    expect(config.status).toBe(200);
  });

  it("cancels active provider requests on shutdown and removes request listeners", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    const providerSignals = [];
    const fetchMock = vi.fn((_url, init) => {
      providerSignals.push(init.signal);
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const shutdown = new AbortController();
    const handler = createSpeechApiHandler({ signal: shutdown.signal });
    const inputs = ["关闭活动语音一。", "关闭活动语音二。"].map((text) =>
      request("POST", "/api/speech/synthesize", dynamicInput(text))
    );
    const outputs = [response(), response()];
    const pending = inputs.map((input, index) => handler(input, outputs[index]));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    shutdown.abort(new Error("server shutdown"));
    try {
      await vi.waitFor(() => expect(providerSignals.every((signal) => signal.aborted)).toBe(true));
    } finally {
      outputs.forEach((output) => output.emit("close"));
      await Promise.all(pending);
    }
    expect(outputs.every((output) => output.status === 503)).toBe(true);
    expect(inputs.every((input) => input.listenerCount("aborted") === 0)).toBe(true);
    expect(outputs.every((output) => output.listenerCount("close") === 0)).toBe(true);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it("keeps a shared provider alive for another client until that client or the server cancels", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    let providerSignal;
    const fetchMock = vi.fn((_url, init) => {
      providerSignal = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const shutdown = new AbortController();
    const handler = createSpeechApiHandler({ signal: shutdown.signal });
    const firstOutput = response();
    const secondOutput = response();
    const pending = [firstOutput, secondOutput].map((output) =>
      handler(request("POST", "/api/speech/synthesize", dynamicInput("两个客户端共享的语音。")), output)
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    firstOutput.emit("close");
    await pending[0];
    expect(providerSignal.aborted).toBe(false);
    expect(shutdown.signal.aborted).toBe(false);
    shutdown.abort(new Error("server shutdown"));
    try {
      await vi.waitFor(() => expect(providerSignal.aborted).toBe(true));
    } finally {
      secondOutput.emit("close");
      await pending[1];
    }
    expect(firstOutput.status).toBe(0);
    expect(secondOutput.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it("interrupts an unfinished upload on shutdown without a provider request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const shutdown = new AbortController();
    const input = new PassThrough();
    input.method = "POST";
    input.url = "/api/speech/synthesize";
    input.headers = { "content-type": "application/json" };
    const output = response();
    const pending = createSpeechApiHandler({ signal: shutdown.signal })(input, output);
    input.write('{"text":"');
    shutdown.abort(new Error("server shutdown"));
    try {
      expect(input.destroyed).toBe(true);
    } finally {
      if (!input.destroyed) input.destroy();
      await pending;
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(input.listenerCount("aborted")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it("closes a real partial HTTP upload before it can start paid synthesis during shutdown", async () => {
    process.env.MINIMAX_API_KEY = "api-test-key";
    const fetchMock = vi.fn(async () => providerResponse());
    vi.stubGlobal("fetch", fetchMock);
    const shutdown = new AbortController();
    const handler = createSpeechApiHandler({ signal: shutdown.signal });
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
    const payload = JSON.stringify(dynamicInput("半包上传不能越过服务关闭。"));
    const client = httpRequest({
      host: "127.0.0.1", port: server.address().port, path: "/api/speech/synthesize", method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
    });
    const clientClosed = new Promise((resolve) => {
      client.once("error", resolve);
      client.once("response", (response) => { response.resume(); response.once("end", () => resolve(response)); });
    });
    try {
      client.write(payload.slice(0, 20));
      await bodyStarted;
      shutdown.abort(new Error("server shutdown"));
      server.close();
      // The red implementation still owns an open body. Complete it to prove
      // the actual provider boundary without allowing the test to hang.
      if (!input.destroyed) client.end(payload.slice(20));
      await handling;
      await expect(clientClosed).resolves.toMatchObject({ code: "ECONNRESET" });
      expect(input.destroyed).toBe(true);
      expect(output.destroyed).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(input.listenerCount("aborted")).toBe(0);
      expect(output.listenerCount("close")).toBe(0);
      expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
    } finally {
      client.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 3_000);
});
