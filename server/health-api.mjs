import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { getSpeechConfig } from "./minimax-speech.mjs";

const NETWORK_TEST_BYTES = 512 * 1024;
const networkTestPayload = Buffer.allocUnsafe(NETWORK_TEST_BYTES);
for (let index = 0; index < networkTestPayload.length; index += 1) {
  // Deterministic but poorly compressible bytes. This endpoint measures the
  // private link only and contains no user or application data.
  networkTestPayload[index] = (Math.imul(index + 1, 1103515245) >>> 16) & 0xff;
}

function safeManifest(staticRoot) {
  try {
    const value = JSON.parse(readFileSync(resolve(staticRoot, "assets-manifest.json"), "utf8"));
    return Array.isArray(value?.assets) ? value.assets : [];
  } catch {
    return [];
  }
}

function localAssetReady(staticRoot, asset) {
  if (!asset || typeof asset.path !== "string" || !/^\/assets\/[a-z0-9_./-]+$/i.test(asset.path)) return false;
  const file = resolve(staticRoot, asset.path.replace(/^\/+/, ""));
  try {
    return existsSync(file) && statSync(file).isFile() && statSync(file).size === asset.bytes;
  } catch {
    return false;
  }
}

function compressedVisionAssetsReady(staticRoot) {
  const required = [
    "assets/mediapipe/vision_wasm_internal.wasm.gz",
    "assets/mediapipe/vision_wasm_nosimd_internal.wasm.gz",
    "assets/models/face_landmarker.task.gz",
    "assets/models/hand_landmarker.task.gz"
  ];
  return required.filter((path) => {
    try {
      const file = resolve(staticRoot, path);
      return existsSync(file) && statSync(file).isFile() && statSync(file).size > 0;
    } catch {
      return false;
    }
  }).length;
}

export function getDemoHealth(staticRoot) {
  const visionManifest = safeManifest(staticRoot);
  const visionReady = visionManifest.filter((asset) => localAssetReady(staticRoot, asset)).length;
  const fixedSpeechReady = getSpeechConfig({ staticRoot }).fixedRoutine.assets.length;
  const expectedVisionAssets = visionManifest.length;
  const expectsCompressedRelease = existsSync(resolve(staticRoot, "index.html"));
  const compressedVisionReady = expectsCompressedRelease ? compressedVisionAssetsReady(staticRoot) : 4;
  const ready = expectedVisionAssets === 7 && visionReady === 7 && fixedSpeechReady === 6 && compressedVisionReady === 4;
  return {
    ready,
    app: "wujie-makeup-companion",
    checks: {
      visionAssets: `${visionReady}/${expectedVisionAssets || 7}`,
      compressedVisionAssets: `${compressedVisionReady}/4`,
      fixedSpeechAssets: `${fixedSpeechReady}/6`
    }
  };
}

export function createHealthApiHandler({ staticRoot }) {
  return async function healthApi(request, response) {
    let pathname;
    try {
      pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      response.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ ok: false, error: { code: "INVALID_URL" } }));
      return true;
    }
    if (pathname === "/api/network-test") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", allow: "GET, HEAD" });
        response.end(JSON.stringify({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } }));
        return true;
      }
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": networkTestPayload.length,
        "cache-control": "no-store",
        "content-encoding": "identity",
        "x-network-test-bytes": networkTestPayload.length,
        "x-content-type-options": "nosniff"
      });
      response.end(request.method === "HEAD" ? undefined : networkTestPayload);
      return true;
    }
    if (pathname !== "/api/health") return false;
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", allow: "GET, HEAD" });
      response.end(JSON.stringify({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } }));
      return true;
    }
    const health = getDemoHealth(staticRoot);
    const body = JSON.stringify({ ok: health.ready, ...health });
    response.writeHead(health.ready ? 200 : 503, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    response.end(request.method === "HEAD" ? undefined : body);
    return true;
  };
}
