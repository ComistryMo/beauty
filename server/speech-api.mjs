import { SpeechSynthesisError, getSpeechConfig, synthesizeDynamicSpeech } from "./minimax-speech.mjs";

const MAX_REQUEST_BYTES = 16 * 1024;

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
  if (declared > MAX_REQUEST_BYTES) throw new SpeechSynthesisError("REQUEST_TOO_LARGE", "语音请求超过大小限制。", 413);
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_REQUEST_BYTES) throw new SpeechSynthesisError("REQUEST_TOO_LARGE", "语音请求超过大小限制。", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new SpeechSynthesisError("INVALID_JSON", "语音请求格式不正确。", 400);
  }
}

export function createSpeechApiHandler(options = {}) {
  return async function speechApi(request, response) {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (pathname === "/api/speech/config") {
      if (request.method !== "GET") {
        sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "请使用 GET 请求。" } });
        return true;
      }
      sendJson(response, 200, { ok: true, config: getSpeechConfig(options) });
      return true;
    }
    if (pathname !== "/api/speech/synthesize") return false;
    if (request.method !== "POST") {
      sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "请使用 POST 请求。" } });
      return true;
    }
    try {
      const body = await readJson(request);
      const result = await synthesizeDynamicSpeech(body);
      response.writeHead(200, {
        "content-type": result.contentType,
        "content-length": result.audio.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-speech-cache": result.cacheHit ? "hit" : result.sharedRequest ? "shared" : "miss",
        "x-speech-model": result.model
      });
      response.end(result.audio);
    } catch (error) {
      if (error instanceof SpeechSynthesisError) {
        sendJson(response, error.status, { ok: false, error: { code: error.code, message: error.message } });
      } else {
        console.error("Speech synthesis failed", error);
        sendJson(response, 500, { ok: false, error: { code: "TTS_FAILED", message: "AI 语音暂时不可用，请使用设备语音。" } });
      }
    }
    return true;
  };
}
