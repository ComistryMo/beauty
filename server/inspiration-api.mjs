import { InspirationImportError, importInspiration } from "./inspiration-core.mjs";

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;

function sendJson(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const declared = Number(request.headers["content-length"] || 0);
  if (declared > MAX_REQUEST_BYTES) throw new InspirationImportError("REQUEST_TOO_LARGE", "上传截图超过 Demo 的大小限制。", 413);
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_REQUEST_BYTES) throw new InspirationImportError("REQUEST_TOO_LARGE", "上传截图超过 Demo 的大小限制。", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new InspirationImportError("INVALID_JSON", "导入请求格式不正确。", 400);
  }
}

export function createInspirationApiHandler() {
  return async function inspirationApi(request, response) {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (pathname !== "/api/inspiration/import") return false;
    if (request.method !== "POST") {
      sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "请使用 POST 请求。" } });
      return true;
    }
    try {
      const body = await readJson(request);
      const analysis = await importInspiration({
        url: body?.url,
        userText: body?.userText,
        screenshots: body?.screenshots,
        useLlm: body?.useLlm === true
      });
      sendJson(response, 200, { ok: true, analysis });
    } catch (error) {
      if (error instanceof InspirationImportError) {
        sendJson(response, error.status, { ok: false, error: { code: error.code, message: error.message } });
      } else {
        console.error("Inspiration import failed", error);
        sendJson(response, 500, { ok: false, error: { code: "IMPORT_FAILED", message: "导入服务暂时失败，请稍后重试或补充截图。" } });
      }
    }
    return true;
  };
}
