import { cpSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHealthApiHandler, getDemoHealth } from "./health-api.mjs";

const roots = [];
function copyReleaseAssets() {
  const root = mkdtempSync(join(tmpdir(), "wujie-health-"));
  roots.push(root);
  cpSync(resolve("public/assets-manifest.json"), join(root, "assets-manifest.json"));
  cpSync(resolve("public/assets"), join(root, "assets"), { recursive: true });
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

describe("demo health", () => {
  it("reports the checked-in vision and fixed speech release as ready", () => {
    expect(getDemoHealth(resolve("public"))).toEqual({
      ready: true,
      app: "wujie-makeup-companion",
      checks: { visionAssets: "7/7", compressedVisionAssets: "4/4", fixedSpeechAssets: "6/6" }
    });
  });

  it("serves an uncompressed, non-cacheable link test without application data", async () => {
    const handler = createHealthApiHandler({ staticRoot: resolve("public") });
    const headers = {};
    let status;
    let body;
    const response = {
      writeHead(nextStatus, nextHeaders) {
        status = nextStatus;
        Object.assign(headers, nextHeaders);
        return this;
      },
      end(nextBody) { body = nextBody; }
    };
    expect(await handler({ method: "GET", url: "/api/network-test" }, response)).toBe(true);
    expect(status).toBe(200);
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["content-encoding"]).toBe("identity");
    expect(body).toBeInstanceOf(Buffer);
    expect(body.length).toBe(512 * 1024);
  });

  it("fails closed if a large runtime asset is missing", () => {
    const root = copyReleaseAssets();
    unlinkSync(join(root, "assets", "models", "face_landmarker.task"));
    expect(getDemoHealth(root)).toMatchObject({
      ready: false,
      checks: { visionAssets: "6/7", fixedSpeechAssets: "6/6" }
    });
  });

  it("returns a client error for a malformed request URL", async () => {
    const handler = createHealthApiHandler({ staticRoot: resolve("public") });
    const result = { status: 0, headers: {}, body: "", writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); return this; }, end(body) { this.body = body ?? ""; } };

    await handler({ method: "GET", url: "http://[invalid" }, result);

    expect(result.status).toBe(400);
    expect(JSON.parse(result.body)).toMatchObject({ error: { code: "INVALID_URL" } });
  });
});
