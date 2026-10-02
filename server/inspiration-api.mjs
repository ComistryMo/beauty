import { InspirationImportError, importInspiration } from "./inspiration-core.mjs";
import { getMinimaxTutorialConfig } from "./minimax-client.mjs";

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_IMPORTS = 2;
const DEFAULT_MAX_IMPORTS_PER_WINDOW = 20;
const DEFAULT_RATE_WINDOW_MS = 10 * 60 * 1000;

function sendJson(response, status, body, extraHeaders = {}) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    ...extraHeaders
  });
  response.end(JSON.stringify(body));
}

function requestPathname(request) {
  try {
    return new URL(request.url ?? "/", "http://localhost").pathname;
  } catch {
    return undefined;
  }
}

function sendShuttingDown(response) {
  sendJson(response, 503, { ok: false, error: { code: "IMPORT_SHUTTING_DOWN", message: "导入服务正在关闭，请稍后重试。" } }, { "retry-after": "3" });
}

async function readJson(request, signal) {
  signal.throwIfAborted();
  const declared = Number(request.headers["content-length"] || 0);
  if (declared > MAX_REQUEST_BYTES) throw new InspirationImportError("REQUEST_TOO_LARGE", "上传截图超过 Demo 的大小限制。", 413);
  const chunks = [];
  let total = 0;
  // An upload may never deliver EOF. End the input stream on cancellation so
  // its buffered body and admission slot can be released before server exit.
  const abort = () => request.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    for await (const chunk of request) {
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) throw new InspirationImportError("REQUEST_TOO_LARGE", "上传截图超过 Demo 的大小限制。", 413);
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new InspirationImportError("INVALID_JSON", "导入请求格式不正确。", 400);
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    chunks.length = 0;
    signal.removeEventListener("abort", abort);
  }
}

export function createInspirationApiHandler(options = {}) {
  const importer = options.importer ?? importInspiration;
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_IMPORTS;
  const maxRequestsPerWindow = options.maxRequestsPerWindow ?? DEFAULT_MAX_IMPORTS_PER_WINDOW;
  const rateWindowMs = options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS;
  const shutdownSignal = options.signal;
  let activeImports = 0;
  let recentRequests = [];

  return async function inspirationApi(request, response) {
    const pathname = requestPathname(request);
    if (!pathname) {
      sendJson(response, 400, { ok: false, error: { code: "INVALID_URL", message: "请求地址格式不正确。" } });
      return true;
    }
    if (pathname === "/api/inspiration/config") {
      if (request.method !== "GET") {
        sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "请使用 GET 请求。" } }, { allow: "GET" });
        return true;
      }
      sendJson(response, 200, { ok: true, intelligentAnalysis: getMinimaxTutorialConfig() });
      return true;
    }
    if (pathname !== "/api/inspiration/import") return false;
    if (request.method !== "POST") {
      sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "请使用 POST 请求。" } });
      return true;
    }
    if (shutdownSignal?.aborted) {
      sendShuttingDown(response);
      return true;
    }
    const contentType = String(request.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      sendJson(response, 415, { ok: false, error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "导入接口只接受 application/json。" } });
      return true;
    }
    const now = Date.now();
    recentRequests = recentRequests.filter((timestamp) => now - timestamp < rateWindowMs);
    if (recentRequests.length >= maxRequestsPerWindow) {
      const retrySeconds = Math.max(1, Math.ceil((rateWindowMs - (now - recentRequests[0])) / 1_000));
      sendJson(response, 429, { ok: false, error: { code: "IMPORT_RATE_LIMIT", message: `导入请求过于频繁，请在 ${retrySeconds} 秒后重试。` } }, { "retry-after": String(retrySeconds) });
      return true;
    }
    if (activeImports >= maxConcurrent) {
      sendJson(response, 429, { ok: false, error: { code: "IMPORT_BUSY", message: "当前有其他导入任务正在处理，请稍后重试。" } }, { "retry-after": "3" });
      return true;
    }
    recentRequests.push(now);
    activeImports += 1;
    const controller = new AbortController();
    const abortDisconnectedRequest = () => {
      if (!response.writableEnded) controller.abort(new Error("Client disconnected"));
    };
    const abortShutdown = () => controller.abort(shutdownSignal.reason);
    request.once("aborted", abortDisconnectedRequest);
    response.once("close", abortDisconnectedRequest);
    shutdownSignal?.addEventListener("abort", abortShutdown, { once: true });
    if (shutdownSignal?.aborted) abortShutdown();
    try {
      const body = await readJson(request, controller.signal);
      controller.signal.throwIfAborted();
      const analysis = await importer({
        url: body?.url,
        userText: body?.userText,
        screenshots: body?.screenshots,
        useLlm: body?.useLlm === true,
        signal: controller.signal
      });
      controller.signal.throwIfAborted();
      sendJson(response, 200, { ok: true, analysis });
    } catch (error) {
      if (shutdownSignal?.aborted) {
        sendShuttingDown(response);
      } else if (controller.signal.aborted) {
        // Client cancellation is local to this request and has no response.
      } else if (error instanceof InspirationImportError) {
        sendJson(response, error.status, { ok: false, error: { code: error.code, message: error.message } });
      } else {
        console.error("Inspiration import failed", error);
        sendJson(response, 500, { ok: false, error: { code: "IMPORT_FAILED", message: "导入服务暂时失败，请稍后重试或补充截图。" } });
      }
    } finally {
      activeImports -= 1;
      request.removeListener("aborted", abortDisconnectedRequest);
      response.removeListener("close", abortDisconnectedRequest);
      shutdownSignal?.removeEventListener("abort", abortShutdown);
    }
    return true;
  };
}
