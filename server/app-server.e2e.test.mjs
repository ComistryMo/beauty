import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const describeWithProductionBuild = existsSync("dist/index.html") ? describe : describe.skip;

async function freePort() {
  const { createServer } = await import("node:net");
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForReady(baseUrl) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Process may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("production server did not become ready");
}

describeWithProductionBuild("production app server", () => {
  it("serves a healthy release with cache/security headers and real asset 404s", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, ["server/app-server.mjs", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: process.cwd(),
      stdio: "ignore"
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      await waitForReady(baseUrl);
      const health = await fetch(`${baseUrl}/api/health`);
      expect(await health.json()).toMatchObject({ ok: true, checks: { visionAssets: "7/7", compressedVisionAssets: "4/4", fixedSpeechAssets: "6/6" } });
      expect(health.headers.get("permissions-policy")).toBe("camera=(self), microphone=(self), geolocation=()");

      const index = await fetch(`${baseUrl}/`);
      expect(index.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(index.headers.get("x-frame-options")).toBe("DENY");
      const indexEtag = index.headers.get("etag");
      expect(indexEtag).toBeTruthy();
      const revalidated = await fetch(`${baseUrl}/`, { headers: { "if-none-match": indexEtag } });
      expect(revalidated.status).toBe(304);

      const wasm = await fetch(`${baseUrl}/assets/mediapipe/vision_wasm_internal.wasm`, { headers: { "accept-encoding": "gzip" } });
      expect(wasm.status).toBe(200);
      expect(wasm.headers.get("cache-control")).toContain("max-age=86400");
      expect(wasm.headers.get("content-encoding")).toBe("gzip");

      const faceModel = await fetch(`${baseUrl}/assets/models/face_landmarker.task`, { headers: { "accept-encoding": "gzip" } });
      expect(faceModel.status).toBe(200);
      expect(faceModel.headers.get("content-encoding")).toBe("gzip");

      const missing = await fetch(`${baseUrl}/assets/models/missing.task`);
      expect(missing.status).toBe(404);
      expect(await missing.text()).toBe("Not found");
    } finally {
      child.kill("SIGTERM");
      await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 2_000))]);
      if (!child.killed) child.kill("SIGKILL");
    }
  }, 20_000);
});
