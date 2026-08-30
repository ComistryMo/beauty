import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createInspirationApiHandler } from "./inspiration-api.mjs";

function request(body = {}, headers = { "content-type": "application/json" }) {
  const stream = new PassThrough();
  stream.method = "POST";
  stream.url = "/api/inspiration/import";
  stream.headers = headers;
  queueMicrotask(() => stream.end(JSON.stringify(body)));
  return stream;
}

function response() {
  const headers = {};
  return {
    destroyed: false,
    writableEnded: false,
    status: undefined,
    body: "",
    once: vi.fn(),
    removeListener: vi.fn(),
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
  };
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
});
