import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { createServer, request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = join(projectRoot, "dist");
const indexPath = join(distRoot, "index.html");
const REQUEST_TIMEOUT_MS = 15_000;

if (!existsSync(indexPath)) {
  throw new Error("dist/index.html is missing. Run npm run build:share first.");
}

function reservePort() {
  return new Promise((resolvePort, reject) => {
    const reservation = createServer();
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => {
      const address = reservation.address();
      if (!address || typeof address === "string") {
        reservation.close();
        reject(new Error("Could not reserve a loopback port"));
        return;
      }
      const port = address.port;
      reservation.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

function rawRequest(port, pathname, headers = {}) {
  return new Promise((resolveRequest, reject) => {
    const startedAt = performance.now();
    let firstByteAt;
    let bytes = 0;
    const req = request({
      hostname: "127.0.0.1",
      port,
      path: pathname,
      method: "GET",
      headers
    }, (response) => {
      response.on("data", (chunk) => {
        firstByteAt ??= performance.now();
        bytes += chunk.length;
      });
      response.once("end", () => {
        clearTimeout(timeoutId);
        const endedAt = performance.now();
        resolveRequest({
          path: pathname,
          status: response.statusCode,
          headers: response.headers,
          bytes,
          ttfbMs: Math.round((firstByteAt ?? endedAt) - startedAt),
          totalMs: Math.round(endedAt - startedAt)
        });
      });
      response.once("error", (error) => {
        clearTimeout(timeoutId);
        reject(error);
      });
    });
    const timeoutId = setTimeout(() => {
      req.destroy(new Error(`${pathname} exceeded ${REQUEST_TIMEOUT_MS} ms`));
    }, REQUEST_TIMEOUT_MS);
    req.once("error", (error) => {
      clearTimeout(timeoutId);
      reject(error);
    });
    req.end();
  });
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    const onExit = () => {
      clearTimeout(timeoutId);
      resolveExit(true);
    };
    const timeoutId = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolveExit(false);
    }, timeoutMs);
    child.once("exit", onExit);
  });
}

async function waitUntilReady(port, child, stderr, childFailure) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (childFailure.value) throw childFailure.value;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Demo server exited before readiness (${child.exitCode ?? child.signalCode}): ${stderr.value.trim()}`
      );
    }
    try {
      const health = await rawRequest(port, "/api/health");
      if (health.status === 200) return;
    } catch {
      // The child may still be binding the loopback socket.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 80));
  }
  throw new Error(`Demo server did not become ready: ${stderr.value.trim()}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const port = await reservePort();
const stderr = { value: "" };
const childFailure = { value: undefined };
const childEnvironment = { ...process.env, WUJIE_PREWARM_OCR: "0" };
// Static deployment measurements never need a billable provider. Avoid
// exposing an inherited test key to even this short-lived loopback process.
delete childEnvironment.MINIMAX_API_KEY;
const child = spawn(process.execPath, [
  "server/app-server.mjs",
  "--host",
  "127.0.0.1",
  "--port",
  String(port)
], {
  cwd: projectRoot,
  env: childEnvironment,
  stdio: ["ignore", "ignore", "pipe"]
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderr.value = `${stderr.value}${chunk}`.slice(-4_000);
});
child.once("error", (error) => {
  childFailure.value = error;
});

try {
  await waitUntilReady(port, child, stderr, childFailure);
  const html = await readFile(indexPath, "utf8");
  const entryPaths = [...html.matchAll(/(?:src|href)="\.\/([^"?#]+)"/g)]
    .map((match) => `/${match[1]}`)
    .filter((value, index, values) => values.indexOf(value) === index);
  const faceColdPaths = [
    "/",
    ...entryPaths,
    "/workers/cv.worker.js",
    "/assets/mediapipe/vision_bundle.js",
    "/assets/mediapipe/vision_wasm_internal.js",
    "/assets/mediapipe/vision_wasm_internal.wasm",
    "/assets/models/face_landmarker.task"
  ];
  const allPaths = [...new Set([...faceColdPaths, "/assets/models/hand_landmarker.task", "/assets/meiyu/ai-avatar.webp"])];
  for (const pathname of allPaths) {
    const releaseFile = pathname === "/" ? indexPath : join(distRoot, pathname.replace(/^\/+/, ""));
    const releaseStats = await stat(releaseFile);
    if (releaseStats.size > 1_024 && !pathname.endsWith(".webp")) {
      assert(existsSync(`${releaseFile}.gz`), `${pathname} is missing its build-time gzip sidecar`);
    }
  }
  const rows = [];
  for (const pathname of allPaths) {
    const result = await rawRequest(port, pathname, { "accept-encoding": "gzip" });
    assert(result.status === 200, `${pathname} returned HTTP ${result.status}`);
    assert(result.bytes > 0, `${pathname} returned an empty body`);
    const expectedCache = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\./.test(pathname)
      ? "public, max-age=31536000, immutable"
      : /^\/assets\/(?:mediapipe|models)\//.test(pathname)
        ? "public, max-age=86400, stale-while-revalidate=604800"
        : "no-cache";
    assert(result.headers["cache-control"] === expectedCache, `${pathname} has unexpected cache-control`);
    if (Number(result.headers["x-uncompressed-length"]) > 1_024 && !pathname.endsWith(".webp")) {
      assert(result.headers["content-encoding"] === "gzip", `${pathname} was not served precompressed`);
      assert(Number(result.headers["content-length"]) === result.bytes, `${pathname} content-length mismatch`);
    }
    rows.push(result);
  }

  const indexResult = rows.find((row) => row.path === "/");
  assert(indexResult?.headers["content-security-policy"], "index response is missing CSP");
  assert(rows.find((row) => row.path.endsWith(".webp"))?.headers["content-type"] === "image/webp", "WebP avatar has the wrong content-type");

  const etag = indexResult?.headers.etag;
  assert(typeof etag === "string" && etag.length > 0, "index response is missing ETag");
  const revalidated = await rawRequest(port, "/", { "if-none-match": etag, "accept-encoding": "gzip" });
  assert(revalidated.status === 304 && revalidated.bytes === 0, "index ETag revalidation did not return an empty 304");

  const distAssetNames = await readdir(join(distRoot, "assets"));
  assert(!distAssetNames.some((name) => name.endsWith(".map")), "share build unexpectedly contains source maps");

  const faceColdBytes = rows
    .filter((row) => faceColdPaths.includes(row.path))
    .reduce((sum, row) => sum + row.bytes, 0);
  const handBytes = rows.find((row) => row.path.endsWith("hand_landmarker.task"))?.bytes ?? 0;
  console.table(rows.map((row) => ({
    path: row.path,
    status: row.status,
    encoding: row.headers["content-encoding"] ?? "identity",
    transferKB: Math.round(row.bytes / 1024),
    rawKB: Math.round(Number(row.headers["x-uncompressed-length"] ?? row.bytes) / 1024),
    ttfbMs: row.ttfbMs,
    totalMs: row.totalMs,
    cache: row.headers["cache-control"]
  })));
  console.log(`[OK] Selected entry + Face runtime assets: ${(faceColdBytes / 1024 / 1024).toFixed(2)} MiB transferred on loopback.`);
  console.log("[INFO] This static probe excludes images and dynamic UI chunks from that total. Use npm run perf:ui for actual first-screen browser requests.");
  console.log(`[OK] Lazy Hand path: ${(handBytes / 1024 / 1024).toFixed(2)} MiB transferred.`);
  console.log("[OK] gzip, CSP, ETag/304, cache headers, source-map exclusion and health startup passed.");
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  if (!await waitForChildExit(child, 2_000)) {
    child.kill("SIGKILL");
    await waitForChildExit(child, 2_000);
  }
  if (child.exitCode === null && child.signalCode === null) {
    throw new Error("Demo server did not exit after the performance smoke run");
  }
}
