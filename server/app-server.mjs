import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createInspirationApiHandler } from "./inspiration-api.mjs";
import { createSpeechApiHandler } from "./speech-api.mjs";
import { disposeOcr } from "./inspiration-core.mjs";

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

const api = createInspirationApiHandler();
const speechApi = createSpeechApiHandler({ staticRoot: dev ? join(projectRoot, "public") : distRoot });
const mime = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream"
};

function serveStatic(request, response) {
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let file = resolve(distRoot, relative);
  if (file !== distRoot && !file.startsWith(`${distRoot}${sep}`)) {
    response.writeHead(400).end("Bad request");
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) file = join(distRoot, "index.html");
  const extension = extname(file).toLowerCase();
  const immutable = /[\\/]assets[\\/].+-[A-Za-z0-9_-]{8,}\./.test(file);
  response.writeHead(200, {
    "content-type": mime[extension] ?? "application/octet-stream",
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff"
  });
  if (request.method === "HEAD") response.end();
  else createReadStream(file).pipe(response);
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
    serveStatic(request, response);
  })().catch((error) => {
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end("Server error");
  });
});

server.listen(port, host, () => {
  console.log(`无界妆伴 ${dev ? "development" : "demo"} server: http://${host}:${port}`);
  console.log("小红书导入 API: POST /api/inspiration/import");
});

async function shutdown() {
  server.close();
  if (vite) await vite.close();
  await disposeOcr();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
