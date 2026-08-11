import { Readable } from "node:stream";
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

function response() {
  return {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers = {}) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(value) {
      this.body = value === undefined ? Buffer.alloc(0) : Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    }
  };
}

afterEach(() => {
  delete process.env.MINIMAX_API_KEY;
  vi.unstubAllGlobals();
  resetSpeechStateForTests();
});

describe("speech same-origin API", () => {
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
});
