import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";
import { createHealthApiHandler } from "./health-api.mjs";
import { createInspirationApiHandler } from "./inspiration-api.mjs";
import { createSpeechApiHandler } from "./speech-api.mjs";
import { disposeOcr, warmOcr } from "./inspiration-core.mjs";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distRoot = join(projectRoot, "dist");
const args = process.argv.slice(2);
let host = "0.0.0.0";
let port = 4173;
let dev = false;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--host" && args[index + 1]) host = args[++index];
  else if (args[index] === "--port" && args[index + 1]) port = Number(args[++index]);
  else if (args[index] === "--dev") dev = true;
}

if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Invalid --port value");
if (!dev && !existsSync(join(distRoot, "index.html"))) throw new Error("dist/index.html is missing. Run npm run build:share first.");

const shutdownController = new AbortController();
const api = createInspirationApiHandler({ signal: shutdownController.signal });
const staticRoot = dev ? join(projectRoot, "public") : distRoot;
const speechApi = createSpeechApiHandler({ staticRoot, signal: shutdownController.signal });
const healthApi = createHealthApiHandler({ staticRoot });
const mime = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream"
};

const contentSecurityPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";
// Release assets are precompressed by the build. Serving ready-made gzip keeps
// large MediaPipe bootstrap scripts from spending hundreds of milliseconds in
// createGzip on every phone request. Dynamic gzip remains a development/legacy
// fallback when an older dist directory has no matching sidecar.
const compressible = new Set([".css", ".html", ".js", ".json", ".svg"]);

async function serveStatic(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { "content-type": "text/plain; charset=utf-8", allow: "GET, HEAD" }).end("Method not allowed");
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  } catch {
    // A malformed percent escape must be a client error, not an uncaught
    // URIError that becomes a generic 500 response (and noisy server log).
    response.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end("Bad request");
    return;
  }
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let file = resolve(distRoot, relative);
  if (file !== distRoot && !file.startsWith(`${distRoot}${sep}`)) {
    response.writeHead(400).end("Bad request");
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    const assetLike = pathname.startsWith("/assets/") || pathname.startsWith("/workers/") || extname(pathname);
    if (assetLike) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end("Not found");
      return;
    }
    file = join(distRoot, "index.html");
  }
  const extension = extname(file).toLowerCase();
  const fileStats = statSync(file);
  const immutable = /[\\/]assets[\\/].+-[A-Za-z0-9_-]{8,}\./.test(file);
  const pinnedRuntime = /[\\/]assets[\\/](?:mediapipe|models)[\\/]/.test(file);
  const cacheControl = immutable
    ? "public, max-age=31536000, immutable"
    : pinnedRuntime
      ? "public, max-age=86400, stale-while-revalidate=604800"
      : "no-cache";
  const acceptsGzip = /(?:^|,)\s*gzip\s*(?:,|$)/i.test(String(request.headers["accept-encoding"] ?? ""));
  const precompressedFile = `${file}.gz`;
  const usePrecompressedGzip = acceptsGzip && existsSync(precompressedFile);
  const useDynamicGzip = !usePrecompressedGzip && acceptsGzip && compressible.has(extension) && fileStats.size > 1024;
  const responseStats = usePrecompressedGzip ? statSync(precompressedFile) : fileStats;
  // Hashed assets are already immutable, while index/runtime files are
  // intentionally revalidated. An ETag lets that revalidation return a tiny
  // 304 instead of retransmitting the page on every phone refresh.
  const etag = `"${fileStats.size.toString(16)}-${Math.trunc(fileStats.mtimeMs).toString(16)}${usePrecompressedGzip || useDynamicGzip ? "-gzip" : ""}"`;
  const commonHeaders = {
    "content-type": mime[extension] ?? "application/octet-stream",
    "cache-control": cacheControl,
    "content-security-policy": contentSecurityPolicy,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    // Browser SpeechRecognition is an optional, user-initiated control in the
    // call overlay. Keep it available to this origin while still denying
    // every embedded/third-party origin and unrelated sensor.
    "permissions-policy": "camera=(self), microphone=(self), geolocation=()",
    "cross-origin-resource-policy": "same-origin",
    "x-uncompressed-length": fileStats.size,
    etag,
    "last-modified": fileStats.mtime.toUTCString(),
    ...(usePrecompressedGzip
      ? { "content-encoding": "gzip", vary: "Accept-Encoding", "content-length": responseStats.size }
      : useDynamicGzip
        ? { "content-encoding": "gzip", vary: "Accept-Encoding" }
        : { "content-length": fileStats.size })
  };
  const ifNoneMatch = String(request.headers["if-none-match"] ?? "");
  if (ifNoneMatch.split(",").some((candidate) => candidate.trim() === "*" || candidate.trim() === etag)) {
    const notModifiedHeaders = { ...commonHeaders };
    delete notModifiedHeaders["content-length"];
    response.writeHead(304, notModifiedHeaders);
    response.end();
    return;
  }
  response.writeHead(200, commonHeaders);
  if (request.method === "HEAD") response.end();
  else if (usePrecompressedGzip) await pipeline(createReadStream(precompressedFile), response);
  else if (useDynamicGzip) await pipeline(createReadStream(file), createGzip({ level: 6 }), response);
  else await pipeline(createReadStream(file), response);
}

const vite = dev
  ? await (await import("vite")).createServer({
      root: projectRoot,
      server: { middlewareMode: true, allowedHosts: [".ts.net"] },
      appType: "spa"
    })
  : undefined;

const server = createServer((request, response) => {
  void (async () => {
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("x-frame-options", "DENY");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("permissions-policy", "camera=(self), microphone=(self), geolocation=()");
    if (await healthApi(request, response)) return;
    if (await speechApi(request, response)) return;
    if (await api(request, response)) return;
    if (vite) {
      vite.middlewares(request, response, (error) => {
        if (error) {
          console.error(error);
          if (!response.headersSent) response.writeHead(500);
          response.end("Development server error");
        }
      });
      return;
    }
    await serveStatic(request, response);
  })().catch((error) => {
    // A phone can leave the page while a large model is streaming. The
    // pipeline then reports a premature close; there is no useful response to
    // write and logging it as a server failure only obscures real faults.
    if (response.destroyed || error?.code === "ERR_STREAM_PREMATURE_CLOSE") return;
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end("Server error");
  });
});

server.listen(port, host, () => {
  console.log(`无界妆伴 ${dev ? "development" : "demo"} server: http://${host}:${port}`);
  console.log("小红书导入 API: POST /api/inspiration/import");
  if (process.env.WUJIE_PREWARM_OCR !== "0") {
    void warmOcr().then((ready) => {
      console.log(ready ? "Local Chinese OCR worker warmed." : "Local Chinese OCR warm-up failed; it will retry on first import.");
    });
  }
});

let shutdownStarted = false;
async function shutdown() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  // Stop admission and cancel active imports before any asynchronous cleanup.
  // Otherwise an OCR cancellation could fall through to a new provider call
  // while Vite or another cleanup operation is still completing.
  shutdownController.abort(new Error("Server shutting down"));
  let exitCode = 0;
  server.close();
  try {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => vite?.close()),
      disposeOcr()
    ]);
    if (results.some((result) => result.status === "rejected")) {
      exitCode = 1;
      console.error("SHUTDOWN_CLEANUP_FAILED");
    }
  } finally {
    process.exit(exitCode);
  }
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
