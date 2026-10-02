import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ENDPOINT = "https://api.minimaxi.com/v1/t2a_v2";
const SUPPORTED_MODELS = new Set(["speech-2.8-turbo", "speech-2.8-hd"]);
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 500;
const DEFAULT_MAX_BILLABLE_CHARS_PER_HOUR = 6_000;
const DEFAULT_MAX_CALLS_PER_HOUR = 30;
const BUDGET_WINDOW_MS = 60 * 60 * 1000;
const MAX_ROUTINE_VERSION_LENGTH = 64;
const MAX_STEP_ID_LENGTH = 80;

export const SPEECH_PERSONAS = Object.freeze({
  gentle: Object.freeze({
    id: "gentle",
    label: "温柔陪伴",
    description: "节奏舒缓、鼓励适中",
    voiceId: "Chinese (Mandarin)_Gentle_Senior",
    speed: 0.94,
    pitch: 0,
    emotion: "calm"
  }),
  cheerful: Object.freeze({
    id: "cheerful",
    label: "元气朋友",
    description: "自然明亮、反馈更活泼",
    voiceId: "Chinese (Mandarin)_Warm_Bestie",
    speed: 1.02,
    pitch: 1,
    emotion: "happy"
  }),
  concise: Object.freeze({
    id: "concise",
    label: "简洁教练",
    description: "表达清楚、语气沉稳",
    voiceId: "danya_xuejie",
    speed: 1.04,
    pitch: 0,
    emotion: "calm"
  })
});

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const fixedSpeech = JSON.parse(readFileSync(resolve(moduleDirectory, "../src/domain/fixed-speech.json"), "utf8"));
const publicRoot = resolve(moduleDirectory, "../public");
const cache = new Map();
const inFlight = new Map();
const callHistory = new Map();
let cacheBytes = 0;

export class SpeechSynthesisError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "SpeechSynthesisError";
    this.code = code;
    this.status = status;
  }
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    // Dynamic tutorial text is untrusted model/user-derived content. Do not
    // allow it to smuggle MiniMax pause or sound-effect control tags.
    .replace(/<#[0-9.]+#>/g, "，")
    .replace(/\((?:laughs|chuckle|coughs|clear-throat|groans|breath|pant|inhale|exhale|gasps|sniffs|sighs|snorts|burps|lip-smacking|humming|hissing|emm|sneezes)\)/gi, "")
    .replace(/，{2,}/g, "，")
    .replace(/\s+/g, " ")
    .trim();
}

function configuredModel() {
  const model = String(process.env.MINIMAX_TTS_MODEL ?? "speech-2.8-turbo");
  return SUPPORTED_MODELS.has(model) ? model : "speech-2.8-turbo";
}

function configuredVoice(persona) {
  const envName = `MINIMAX_TTS_VOICE_${persona.id.toUpperCase()}`;
  const override = cleanText(process.env[envName]);
  return override && override.length <= 256 ? override : persona.voiceId;
}

function positiveInteger(value, fallback, maximum) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function speechTextHash(text) {
  return sha256(cleanText(text));
}

export function estimateBillableCharacters(text) {
  let total = 0;
  for (const character of Array.from(text)) total += /\p{Script=Han}/u.test(character) ? 2 : 1;
  return total;
}

export function readFixedSpeechManifest(staticRoot = publicRoot) {
  try {
    const manifest = JSON.parse(readFileSync(resolve(staticRoot, "assets/audio/minimax/manifest.json"), "utf8"));
    if (manifest?.schemaVersion !== "1.0" || !Array.isArray(manifest.assets)) throw new Error("invalid manifest");
    return manifest;
  } catch {
    return {
      schemaVersion: "1.0",
      generatedAt: null,
      model: configuredModel(),
      routineId: fixedSpeech.routineId,
      routineVersion: fixedSpeech.routineVersion,
      assets: []
    };
  }
}

export function getSpeechConfig(options = {}) {
  const staticRoot = options.staticRoot ?? publicRoot;
  const manifest = readFixedSpeechManifest(staticRoot);
  const validAssets = manifest.routineId === fixedSpeech.routineId && manifest.routineVersion === fixedSpeech.routineVersion
    ? manifest.assets.filter((asset) =>
        SPEECH_PERSONAS[asset?.persona] &&
        typeof fixedSpeech.steps[asset?.stepId] === "string" &&
        asset.textHash === speechTextHash(fixedSpeech.steps[asset.stepId]) &&
        typeof asset.path === "string" &&
        /^\/assets\/audio\/minimax\/[a-z]+\/[a-z]+-[a-f0-9]{16}\.mp3$/.test(asset.path) &&
        existsSync(resolve(staticRoot, asset.path.replace(/^\/+/, "")))
      )
    : [];
  return {
    provider: "MiniMax",
    dynamicAvailable: Boolean(process.env.MINIMAX_API_KEY),
    model: configuredModel(),
    personas: Object.values(SPEECH_PERSONAS).map(({ id, label, description }) => ({ id, label, description })),
    fixedRoutine: {
      routineId: fixedSpeech.routineId,
      routineVersion: fixedSpeech.routineVersion,
      assets: validAssets.map(({ persona, stepId, textHash, path }) => ({ persona, stepId, textHash, path }))
    }
  };
}

function cacheKey(text, persona, model) {
  return sha256(JSON.stringify({ text, persona: persona.id, voice: configuredVoice(persona), model }));
}

function normalizeDynamicSpeechInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SpeechSynthesisError("INVALID_SPEECH_REQUEST", "语音请求格式不正确。", 422);
  }
  const candidate = input;
  if (typeof candidate.routineId !== "string") {
    throw new SpeechSynthesisError("INVALID_SPEECH_REQUEST", "语音请求缺少有效的教程编号。", 422);
  }
  const routineId = cleanText(candidate.routineId);
  // Keep the fixed-routine error distinct: it tells callers to use the
  // pre-generated asset and guarantees that a malformed fixed request never
  // reaches the provider.
  if (routineId === fixedSpeech.routineId) return { ...candidate, routineId };
  if (!/^inspiration-[a-z0-9-]{1,80}$/i.test(routineId)) {
    throw new SpeechSynthesisError("DYNAMIC_ROUTINE_REQUIRED", "只有用户主动导入的动态教程可以调用 AI 语音。", 422);
  }
  if (
    typeof candidate.routineVersion !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(candidate.routineVersion) ||
    candidate.routineVersion.length > MAX_ROUTINE_VERSION_LENGTH
  ) {
    throw new SpeechSynthesisError("INVALID_SPEECH_REQUEST", "教程版本编号格式不正确。", 422);
  }
  if (
    typeof candidate.stepId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(candidate.stepId) ||
    candidate.stepId.length > MAX_STEP_ID_LENGTH
  ) {
    throw new SpeechSynthesisError("INVALID_SPEECH_REQUEST", "教程步骤编号格式不正确。", 422);
  }
  if (typeof candidate.text !== "string") {
    throw new SpeechSynthesisError("INVALID_SPEECH_REQUEST", "朗读文字格式不正确。", 422);
  }
  return {
    ...candidate,
    routineId: routineId.toLowerCase()
  };
}

function fromCache(key) {
  const item = cache.get(key);
  if (!item || Date.now() - item.createdAt > CACHE_TTL_MS) {
    if (item) cacheBytes -= item.audio.length;
    cache.delete(key);
    return undefined;
  }
  cache.delete(key);
  cache.set(key, item);
  return item;
}

function putCache(key, value) {
  const previous = cache.get(key);
  if (previous) cacheBytes -= previous.audio.length;
  cache.delete(key);
  cache.set(key, { ...value, createdAt: Date.now() });
  cacheBytes += value.audio.length;
  while (cacheBytes > CACHE_MAX_BYTES && cache.size) {
    const oldestKey = cache.keys().next().value;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    cacheBytes -= oldest.audio.length;
  }
}

function reserveBudget(apiKey, billableCharacters, options) {
  const fingerprint = sha256(apiKey).slice(0, 16);
  const now = Date.now();
  const recent = (callHistory.get(fingerprint) ?? []).filter((item) => now - item.at < BUDGET_WINDOW_MS);
  const characterLimit = positiveInteger(
    options.maxBillableCharactersPerHour ?? process.env.MINIMAX_TTS_MAX_CHARS_PER_HOUR,
    DEFAULT_MAX_BILLABLE_CHARS_PER_HOUR,
    200_000
  );
  const callLimit = positiveInteger(
    options.maxCallsPerHour ?? process.env.MINIMAX_TTS_MAX_CALLS_PER_HOUR,
    DEFAULT_MAX_CALLS_PER_HOUR,
    300
  );
  if (recent.length >= callLimit || recent.reduce((sum, item) => sum + item.characters, 0) + billableCharacters > characterLimit) {
    callHistory.set(fingerprint, recent);
    throw new SpeechSynthesisError("TTS_BUDGET_EXCEEDED", "AI 语音测试额度已达到每小时上限，请改用设备语音。", 429);
  }
  recent.push({ at: now, characters: billableCharacters });
  callHistory.set(fingerprint, recent);
}

export function buildMinimaxSpeechRequest(text, personaId, options = {}) {
  const persona = SPEECH_PERSONAS[personaId];
  if (!persona) throw new SpeechSynthesisError("INVALID_PERSONA", "不支持的 AI 语音风格。", 422);
  const normalizedText = cleanText(text);
  if (!normalizedText || normalizedText.length > MAX_TEXT_LENGTH) {
    throw new SpeechSynthesisError("INVALID_SPEECH_TEXT", "朗读文字为空或超过 500 字。", 422);
  }
  const model = options.model && SUPPORTED_MODELS.has(options.model) ? options.model : configuredModel();
  return {
    model,
    text: normalizedText,
    stream: false,
    voice_setting: {
      voice_id: configuredVoice(persona),
      speed: persona.speed,
      vol: 1,
      pitch: persona.pitch,
      emotion: persona.emotion
    },
    audio_setting: {
      sample_rate: 32_000,
      bitrate: 128_000,
      format: "mp3",
      channel: 1
    },
    language_boost: "Chinese",
    subtitle_enable: false,
    output_format: "hex"
  };
}

async function requestProvider(body, apiKey, fetchImpl, externalSignal) {
  let response;
  try {
    const timeoutSignal = AbortSignal.timeout(20_000);
    const signal = externalSignal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : externalSignal ?? timeoutSignal;
    response = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal
    });
  } catch {
    throw new SpeechSynthesisError("TTS_PROVIDER_TIMEOUT", "MiniMax 语音连接超时，请使用设备语音。", 504);
  }
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > 9 * 1024 * 1024) {
    throw new SpeechSynthesisError("TTS_PROVIDER_INVALID", "MiniMax 语音响应超过安全大小限制。", 502);
  }
  let payload;
  try {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("missing response body");
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 9 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("response too large");
      }
      chunks.push(Buffer.from(value));
    }
    payload = JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch {
    throw new SpeechSynthesisError("TTS_PROVIDER_INVALID", "MiniMax 语音服务返回了无法解析的结果。", 502);
  }
  if (!response.ok || payload?.base_resp?.status_code !== 0) {
    throw new SpeechSynthesisError("TTS_PROVIDER_FAILED", "MiniMax 语音请求失败，请使用设备语音。", 502);
  }
  const encoded = payload?.data?.audio;
  if (payload?.data?.status !== 2 || typeof encoded !== "string" || !/^[0-9a-f]+$/i.test(encoded) || encoded.length % 2 !== 0) {
    throw new SpeechSynthesisError("TTS_AUDIO_INVALID", "MiniMax 没有返回完整的 MP3 音频。", 502);
  }
  const audio = Buffer.from(encoded, "hex");
  const mp3Signature = audio.subarray(0, 3).toString("ascii") === "ID3" || (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0);
  if (audio.length < 16 || audio.length > MAX_AUDIO_BYTES || !mp3Signature) {
    throw new SpeechSynthesisError("TTS_AUDIO_INVALID", "MiniMax 音频大小异常。", 502);
  }
  return {
    audio,
    usageCharacters: Number(payload?.extra_info?.usage_characters || 0),
    traceId: cleanText(payload?.trace_id).slice(0, 120)
  };
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const aborted = () => {
      signal.removeEventListener("abort", aborted);
      reject(signal.reason);
    };
    signal.addEventListener("abort", aborted, { once: true });
    // Observe late provider rejection even when the caller cancelled during
    // fetch startup, before this consumer subscribed to the shared promise.
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
    if (signal.aborted) aborted();
  });
}

async function consumeSharedSpeech(entry, signal) {
  entry.consumers += 1;
  try {
    return await waitWithSignal(entry.promise, signal);
  } catch (error) {
    if (signal?.aborted) throw new SpeechSynthesisError("REQUEST_ABORTED", "Request cancelled.", 499);
    throw error;
  } finally {
    entry.consumers -= 1;
    // Keep a shared provider request alive for any remaining consumer. This
    // matters when a phone changes tabs while another teammate is still
    // waiting for the same dynamic clip.
    if (signal?.aborted && entry.consumers === 0 && !entry.settled) {
      entry.controller.abort(signal.reason);
    }
  }
}

export async function synthesizeDynamicSpeech(input, options = {}) {
  if (options.signal?.aborted) {
    throw new SpeechSynthesisError("REQUEST_ABORTED", "请求已取消。", 499);
  }
  const normalizedInput = normalizeDynamicSpeechInput(input);
  const routineId = normalizedInput.routineId;
  if (routineId === fixedSpeech.routineId) {
    throw new SpeechSynthesisError("FIXED_ASSET_REQUIRED", "固定教程只允许使用预生成音频，不会在运行时调用 MiniMax。", 409);
  }
  const apiKey = options.apiKey ?? process.env.MINIMAX_API_KEY;
  if (!apiKey) throw new SpeechSynthesisError("TTS_NOT_CONFIGURED", "MiniMax AI 语音尚未配置，请使用设备语音。", 503);
  const body = buildMinimaxSpeechRequest(normalizedInput.text, normalizedInput.persona, options);
  const key = cacheKey(body.text, SPEECH_PERSONAS[normalizedInput.persona], body.model);
  const cached = fromCache(key);
  if (cached) return { ...cached, cacheHit: true, sharedRequest: false };
  const pending = inFlight.get(key);
  // A cancelled provider may not have finished its async cleanup yet. New
  // consumers need a fresh budgeted request, not its pending rejection.
  if (pending && !pending.controller.signal.aborted) {
    return { ...(await consumeSharedSpeech(pending, options.signal)), cacheHit: false, sharedRequest: true };
  }

  if (options.signal?.aborted) {
    throw new SpeechSynthesisError("REQUEST_ABORTED", "请求已取消。", 499);
  }
  reserveBudget(apiKey, estimateBillableCharacters(body.text), options);
  const controller = new AbortController();
  const entry = { controller, consumers: 0, settled: false, promise: undefined };
  entry.promise = requestProvider(body, apiKey, options.fetchImpl ?? fetch, controller.signal)
    .then((result) => ({
      ...result,
      contentType: "audio/mpeg",
      model: body.model,
      persona: normalizedInput.persona
    }))
    .then((result) => {
      // Discard a response that won the network race after all consumers
      // left, so it cannot overwrite a retry's audio cache entry.
      controller.signal.throwIfAborted();
      putCache(key, result);
      return result;
    })
    .finally(() => {
      entry.settled = true;
      if (inFlight.get(key) === entry) inFlight.delete(key);
    });
  inFlight.set(key, entry);
  const result = await consumeSharedSpeech(entry, options.signal);
  return { ...result, cacheHit: false, sharedRequest: false };
}

/** Explicit build-time path used by the fixed-audio generator. Runtime API
 * routes never call this function for the built-in routine. */
export async function synthesizeFixedSpeechForGeneration(text, personaId, options = {}) {
  const apiKey = options.apiKey ?? process.env.MINIMAX_API_KEY;
  if (!apiKey) throw new SpeechSynthesisError("TTS_NOT_CONFIGURED", "MINIMAX_API_KEY 未配置。", 503);
  const body = buildMinimaxSpeechRequest(text, personaId, options);
  reserveBudget(apiKey, estimateBillableCharacters(body.text), options);
  const result = await requestProvider(body, apiKey, options.fetchImpl ?? fetch);
  return { ...result, body };
}

export function fixedSpeechSource() {
  return structuredClone(fixedSpeech);
}

export function resetSpeechStateForTests() {
  for (const entry of inFlight.values()) entry.controller.abort();
  cache.clear();
  inFlight.clear();
  callHistory.clear();
  cacheBytes = 0;
}
