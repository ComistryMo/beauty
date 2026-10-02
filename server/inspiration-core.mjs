import { createHash } from "node:crypto";
import { createMinimaxTutorialPlan } from "./minimax-client.mjs";
import { createOcrProcess } from "./ocr-process.mjs";

const MOBILE_USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";
const PAGE_HOSTS = new Set([
  "xhslink.cn",
  "www.xhslink.cn",
  "xhslink.com",
  "www.xhslink.com",
  "xiaohongshu.com",
  "www.xiaohongshu.com"
]);
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16_000_000;
const MAX_IMAGE_EDGE = 8_000;
const MAX_SCREENSHOTS = 3;
const MAX_REMOTE_IMAGES = 2;
const OCR_TIMEOUT_MS = 20_000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const TOPICS = [
  { id: "prep", label: "妆前与防晒", keywords: ["妆前", "护肤", "防晒", "隔离", "乳液", "面霜"] },
  { id: "base", label: "底妆与定妆", keywords: ["底妆", "气垫", "粉底", "遮瑕", "定妆", "散粉", "粉扑"] },
  { id: "brow", label: "眉妆", keywords: ["眉毛", "眉形", "眉笔", "眉粉", "画眉"] },
  { id: "eye", label: "眼妆", keywords: ["眼影", "眼线", "睫毛", "眼妆", "下眼睑"] },
  { id: "complexion", label: "修容与高光", keywords: ["修容", "鼻影", "侧影", "高光", "提亮", "卧蚕"] },
  { id: "blush", label: "腮红", keywords: ["腮红", "笑肌", "颧骨", "面中"] },
  { id: "lip", label: "唇妆", keywords: ["唇妆", "口红", "唇釉", "嘴唇", "咬唇"] }
];

let ocrWorkerPromise;
let ocrHost;
let ocrDisposed = false;
let ocrDisposePromise;
let ocrQueue = Promise.resolve();

export class InspirationImportError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "InspirationImportError";
    this.code = code;
    this.status = status;
  }
}

function isPageHost(hostname) {
  return PAGE_HOSTS.has(hostname.toLowerCase());
}

function isImageHost(hostname) {
  const host = hostname.toLowerCase();
  return host === "xhscdn.com" || host.endsWith(".xhscdn.com");
}

function validatePublicPageUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new InspirationImportError("INVALID_URL", "链接格式不完整，请重新复制公开分享链接。");
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !isPageHost(url.hostname)) {
    throw new InspirationImportError("UNSUPPORTED_URL", "Demo 只读取小红书公开分享链接。");
  }
  url.hash = "";
  return url;
}

function discardResponseBody(response) {
  try {
    // Start cancelling before another redirect/fallback can run. Cleanup must
    // not hide the selected result or wait on an unresponsive upstream body.
    void response.body?.cancel().catch(() => undefined);
  } catch { /* Preserve the original response or validation error. */ }
}

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new InspirationImportError("SOURCE_TOO_LARGE", "来源内容超过 Demo 的安全大小限制。", 413);
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new InspirationImportError("SOURCE_TOO_LARGE", "来源内容超过 Demo 的安全大小限制。", 413);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    // The fetch owner cancels any unread body in its finally block, including
    // failures after headers or a partial read. Release its reader first.
    reader.releaseLock();
  }
}

function operationSignal(signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function throwIfAborted(signal) {
  signal?.throwIfAborted();
}

async function fetchPublicPage(startUrl, externalSignal) {
  let current = validatePublicPageUrl(startUrl);
  const signal = operationSignal(externalSignal, 12_000);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      headers: {
        "user-agent": MOBILE_USER_AGENT,
        "accept-language": "zh-CN,zh;q=0.9",
        accept: "text/html,application/xhtml+xml"
      },
      signal
    });
    try {
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) throw new InspirationImportError("BAD_REDIRECT", "分享链接没有提供可用的跳转地址。", 502);
        const next = new URL(location, current);
        if (!/^https?:$/.test(next.protocol) || !isPageHost(next.hostname)) {
          throw new InspirationImportError("UNSAFE_REDIRECT", "链接跳转到了不受支持的站点。", 400);
        }
        current = next;
        continue;
      }
      if (!response.ok) throw new InspirationImportError("SOURCE_UNAVAILABLE", `帖子页面暂时无法读取（HTTP ${response.status}）。`, 502);
      const type = response.headers.get("content-type") ?? "";
      if (!type.includes("text/html")) throw new InspirationImportError("UNEXPECTED_CONTENT", "链接返回的不是公开帖子页面。", 422);
      return { html: (await readLimited(response, MAX_HTML_BYTES)).toString("utf8"), finalUrl: current.href };
    } finally {
      discardResponseBody(response);
    }
  }
  throw new InspirationImportError("TOO_MANY_REDIRECTS", "分享链接跳转次数过多。", 400);
}

function parseServerState(html) {
  const marker = "window.__SETUP_SERVER_STATE__=";
  const start = html.indexOf(marker);
  if (start < 0) throw new InspirationImportError("CONTENT_NOT_PUBLIC", "页面可以打开，但未找到公开帖子内容；可能需要登录或作者已限制访问。", 422);
  const valueStart = start + marker.length;
  const end = html.indexOf("</script>", valueStart);
  if (end < 0) throw new InspirationImportError("CONTENT_PARSE_FAILED", "公开页面结构暂时无法识别。", 422);
  const raw = html.slice(valueStart, end).trim().replace(/;$/, "");
  try {
    const state = JSON.parse(raw);
    const note = state?.LAUNCHER_SSR_STORE_PAGE_DATA?.noteData;
    if (!note || typeof note !== "object") throw new Error("missing noteData");
    return note;
  } catch {
    throw new InspirationImportError("CONTENT_PARSE_FAILED", "公开页面结构发生变化，暂时无法提取帖子。", 422);
  }
}

function cleanText(value, limit = 12_000) {
  return String(value ?? "")
    .replace(/#[^#\n]{1,50}\[话题\]#/g, " ")
    .replace(/[\t\r]+/g, " ")
    .replace(/ {2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, limit);
}

function imageUrlsFrom(note) {
  return (Array.isArray(note.imageList) ? note.imageList : [])
    .flatMap((image) => [image?.url, image?.urlDefault, image?.urlPre, ...(Array.isArray(image?.infoList) ? image.infoList.map((item) => item?.url) : [])])
    .filter((value, index, values) => typeof value === "string" && values.indexOf(value) === index)
    .filter((value) => {
      try {
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) && isImageHost(url.hostname);
      } catch {
        return false;
      }
    });
}

/** Read dimensions from the encoded header without decoding image pixels. */
export function inspectImageBuffer(buffer) {
  let type;
  let width;
  let height;
  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    type = "image/png";
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
  } else if (buffer.length >= 12 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    type = "image/jpeg";
    let offset = 2;
    while (offset + 8 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
      if (offset >= buffer.length) break;
      const marker = buffer[offset++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) break;
      const segmentLength = buffer.readUInt16BE(offset);
      const isStartOfFrame = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker);
      if (isStartOfFrame && segmentLength >= 7 && offset + 7 <= buffer.length) {
        height = buffer.readUInt16BE(offset + 3);
        width = buffer.readUInt16BE(offset + 5);
        break;
      }
      if (segmentLength < 2) break;
      offset += segmentLength;
    }
  } else if (buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    type = "image/webp";
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      width = 1 + buffer.readUIntLE(24, 3);
      height = 1 + buffer.readUIntLE(27, 3);
    } else if (chunk === "VP8L" && buffer[20] === 0x2f) {
      width = 1 + buffer[21] + ((buffer[22] & 0x3f) << 8);
      height = 1 + (buffer[22] >> 6) + (buffer[23] << 2) + ((buffer[24] & 0x0f) << 10);
    } else if (chunk === "VP8 " && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      width = buffer.readUInt16LE(26) & 0x3fff;
      height = buffer.readUInt16LE(28) & 0x3fff;
    }
  }
  if (!type || !width || !height) throw new InspirationImportError("INVALID_IMAGE", "图片格式或尺寸信息无法识别。", 422);
  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE || width * height > MAX_IMAGE_PIXELS) {
    throw new InspirationImportError("IMAGE_DIMENSIONS_TOO_LARGE", `图片 ${width}×${height} 超过 Demo 的安全像素限制。`, 413);
  }
  return { type, width, height };
}

function screenshotBuffers(items) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_SCREENSHOTS).map((item, index) => {
    const type = String(item?.type ?? "");
    const encoded = String(item?.dataBase64 ?? "");
    if (!/^image\/(png|jpeg|webp)$/.test(type) || !/^[A-Za-z0-9+/=]+$/.test(encoded)) {
      throw new InspirationImportError("INVALID_SCREENSHOT", `截图 ${index + 1} 的格式无效。`, 422);
    }
    const buffer = Buffer.from(encoded, "base64");
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
      throw new InspirationImportError("INVALID_SCREENSHOT", `截图 ${index + 1} 为空或超过 6MB。`, 413);
    }
    const info = inspectImageBuffer(buffer);
    if (info.type !== type) throw new InspirationImportError("SCREENSHOT_TYPE_MISMATCH", `截图 ${index + 1} 的扩展类型与真实内容不一致。`, 422);
    return { buffer, type: info.type, width: info.width, height: info.height, label: cleanText(item?.name, 80) || `用户截图 ${index + 1}`, origin: "user_screenshot" };
  });
}

async function fetchImage(startUrl, externalSignal) {
  let current = new URL(startUrl);
  const signal = operationSignal(externalSignal, 6_000);
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    if (!/^https?:$/.test(current.protocol) || !isImageHost(current.hostname)) throw new Error("blocked image host");
    const response = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": MOBILE_USER_AGENT, referer: "https://www.xiaohongshu.com/", accept: "image/*" },
      signal
    });
    try {
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) throw new Error("image redirect missing location");
        const next = new URL(location, current);
        if (!/^https?:$/.test(next.protocol) || !isImageHost(next.hostname)) throw new Error("blocked image redirect");
        current = next;
        continue;
      }
      const declaredType = (response.headers.get("content-type") ?? "").split(";")[0].toLowerCase().replace("image/jpg", "image/jpeg");
      if (!response.ok || !declaredType.startsWith("image/")) throw new Error(`image HTTP ${response.status}`);
      const buffer = await readLimited(response, MAX_IMAGE_BYTES);
      const info = inspectImageBuffer(buffer);
      if (declaredType !== info.type) throw new Error("image content-type mismatch");
      return { buffer, ...info };
    } finally {
      discardResponseBody(response);
    }
  }
  throw new Error("too many image redirects");
}

function getOcrWorker() {
  if (ocrDisposed) return Promise.reject(new InspirationImportError("OCR_DISPOSED", "本地 OCR 已关闭。", 503));
  if (ocrHost?.closed) {
    ocrHost = undefined;
    ocrWorkerPromise = undefined;
  }
  if (ocrHost?.stopping || (ocrHost && !ocrWorkerPromise)) {
    // Never overlap hosts when the previous process has not confirmed exit.
    return Promise.reject(new InspirationImportError("OCR_UNAVAILABLE", "本地 OCR 暂时不可用。", 503));
  }
  if (!ocrWorkerPromise) {
    const host = createOcrProcess();
    ocrHost = host;
    const pending = host.ready.catch((error) => {
      if (ocrWorkerPromise === pending) ocrWorkerPromise = undefined;
      if (ocrHost === host && host.closed) ocrHost = undefined;
      throw error;
    });
    ocrWorkerPromise = pending;
  }
  // Return the stored Promise itself. An async wrapper would create a new
  // identity, preventing the first timed-out job from releasing this Worker.
  return ocrWorkerPromise;
}

function recognizeBuffer(buffer, label, origin, signal) {
  const job = async () => {
    let workerPromise;
    let worker;
    let timeout;
    try {
      throwIfAborted(signal);
      workerPromise = getOcrWorker();
      worker = await workerPromise;
      throwIfAborted(signal);
      const { data } = await Promise.race([
        worker.recognize(buffer),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            const error = new Error("OCR timed out");
            error.code = "OCR_TIMEOUT";
            reject(error);
          }, OCR_TIMEOUT_MS);
        })
      ]);
      return {
        label,
        origin,
        text: cleanText(data.text, 4_000),
        confidence: Math.max(0, Math.min(100, Math.round(data.confidence ?? 0)))
      };
    } catch (error) {
      if (worker && (error?.code === "OCR_TIMEOUT" || worker.closed || worker.stopping)) {
        await worker.terminate(error).catch(() => undefined);
        if (ocrWorkerPromise === workerPromise) ocrWorkerPromise = undefined;
        if (ocrHost === worker && worker.closed) ocrHost = undefined;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      buffer = undefined;
    }
  };
  const queued = ocrQueue.then(job, job);
  // Serialize the actual OCR work, not the caller's abortable wait. Cancelling
  // one caller must not start another recognition on this shared Worker early.
  ocrQueue = queued.then(() => undefined, () => undefined);
  if (!signal) return queued;
  return new Promise((resolve, reject) => {
    const cancel = () => {
      // A cancelled queued job no longer needs to retain its image. Its
      // signal is checked again before creating/using the shared OCR Worker.
      buffer = undefined;
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    queued.then(
      (result) => {
        signal.removeEventListener("abort", cancel);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", cancel);
        reject(error);
      }
    );
  });
}

function evidenceForTopic(topic, text) {
  const fragments = text.split(/[\n。！？；]+/).map((part) => part.trim()).filter(Boolean);
  const matches = fragments.filter((part) => topic.keywords.some((keyword) => part.includes(keyword))).slice(0, 2);
  return cleanText(matches.join("；"), 180);
}

function inferTopics(sources) {
  return TOPICS.flatMap((topic) => {
    const matches = sources.flatMap((source) => {
      const evidence = evidenceForTopic(topic, source.text);
      return evidence ? [{ id: source.id, evidence, reliability: source.reliability }] : [];
    });
    if (!matches.length) return [];
    const combined = matches.map((item) => item.evidence).join("；");
    const keywordHits = topic.keywords.filter((keyword) => combined.includes(keyword)).length;
    const reliability = Math.max(...matches.map((item) => item.reliability));
    return [{
      id: topic.id,
      label: topic.label,
      evidence: cleanText(combined, 180),
      confidence: Math.min(0.98, reliability + keywordHits * 0.06),
      evidenceIds: matches.map((item) => item.id)
    }];
  });
}

export async function importInspiration({ url, userText, screenshots, useLlm = false, signal }) {
  const startedAt = Date.now();
  const providedText = cleanText(userText, 4_000);
  const ocrInputs = screenshotBuffers(screenshots);
  const rawUrl = String(url ?? "").trim();
  const originalUrl = rawUrl ? validatePublicPageUrl(rawUrl) : undefined;
  if (!originalUrl && !providedText && !ocrInputs.length) {
    throw new InspirationImportError("MISSING_EVIDENCE", "请提供小红书公开链接、帖子文字或至少一张清晰截图。", 422);
  }
  throwIfAborted(signal);
  const imageErrors = [];
  let note;
  let title = "灵感导入妆容";
  let publicText = "";
  let pageStatus = originalUrl ? "read" : "unavailable";
  let pageMessage = originalUrl ? "已读取公开帖子正文。" : "未提供公开链接，已使用你提供的文字或截图。";

  if (originalUrl) {
    try {
      const { html } = await fetchPublicPage(originalUrl, signal);
      note = parseServerState(html);
      title = cleanText(note.title, 100) || "导入妆容";
      publicText = cleanText(note.desc);
    } catch (error) {
      throwIfAborted(signal);
      if (!providedText && !ocrInputs.length) throw error;
      pageStatus = "unavailable";
      pageMessage = error instanceof InspirationImportError
        ? error.message
        : "公开页面暂时无法读取。";
      imageErrors.push(`${pageMessage} 已继续使用你提供的文字或截图。`);
    }
  }

  let remoteImageCount = 0;
  const preliminarySources = [
    publicText && { id: "public-text", text: publicText, reliability: 0.72 },
    providedText && { id: "user-text", text: providedText, reliability: 0.76 }
  ].filter(Boolean);
  const needsRemoteVisualEvidence = useLlm || inferTopics(preliminarySources).length < 3;
  if (note && needsRemoteVisualEvidence && ocrInputs.length < MAX_SCREENSHOTS) {
    const remaining = Math.min(MAX_REMOTE_IMAGES, MAX_SCREENSHOTS - ocrInputs.length);
    const candidates = imageUrlsFrom(note).slice(0, remaining);
    const downloaded = await Promise.allSettled(candidates.map((imageUrl) => fetchImage(imageUrl, signal)));
    throwIfAborted(signal);
    for (const [index, result] of downloaded.entries()) {
      if (result.status === "fulfilled") {
        ocrInputs.push({ ...result.value, label: `帖子图片 ${index + 1}`, origin: "linked_image" });
        remoteImageCount += 1;
      } else {
        imageErrors.push(`帖子图片 ${index + 1} 暂时无法下载或未通过图片校验，已继续使用公开正文。`);
      }
    }
  }

  const ocr = [];
  for (const input of ocrInputs) {
    throwIfAborted(signal);
    try {
      ocr.push(await recognizeBuffer(input.buffer, input.label, input.origin, signal));
    } catch {
      imageErrors.push(`${input.label} OCR 失败，已跳过。`);
    }
    throwIfAborted(signal);
  }

  const evidenceSources = [
    publicText && { id: "public-text", text: publicText, reliability: 0.72 },
    providedText && { id: "user-text", text: providedText, reliability: 0.76 },
    ...ocr.filter((item) => item.text).map((item, index) => ({
      id: `ocr-${index + 1}`,
      text: item.text,
      reliability: Math.max(0.5, Math.min(0.78, item.confidence / 100))
    }))
  ].filter(Boolean);
  const combined = evidenceSources.map((source) => source.text).join("\n");
  const topics = inferTopics(evidenceSources);
  if (!combined || !topics.length) {
    throw new InspirationImportError("NO_MAKEUP_EVIDENCE", "已读取帖子，但没有找到足够的妆容步骤证据。可补充帖子文字或上传清晰截图。", 422);
  }

  let llm = { requested: Boolean(useLlm), used: false };
  let llmPlan;
  if (useLlm) {
    throwIfAborted(signal);
    try {
      const result = await createMinimaxTutorialPlan({
        title,
        publicText,
        topics,
        ocr,
        image: ocrInputs[0]
      }, { signal });
      llm = {
        requested: true,
        used: result.used,
        cacheHit: result.cacheHit ?? false,
        sharedRequest: result.sharedRequest ?? false,
        provider: result.provider,
        model: result.model,
        reasoning: result.reasoning,
        imageIncluded: result.imageIncluded ?? false,
        usage: result.usage,
        fallbackReason: result.used ? undefined : result.reason
      };
      llmPlan = result.plan;
      throwIfAborted(signal);
      if (!result.used && result.reason) imageErrors.push(`智能分析未启用：${result.reason} 已使用规则编译器。`);
    } catch (error) {
      throwIfAborted(signal);
      llm = { requested: true, used: false, fallbackReason: "MiniMax 返回失败或未通过能力/安全校验。" };
      imageErrors.push("智能分析暂时失败或返回越界能力，已自动使用规则编译器。此次结果不会再次调用模型。");
    }
  }

  const noteId = cleanText(note?.noteId, 80);
  const localEvidenceHasher = createHash("sha256").update(providedText);
  for (const item of ocrInputs) localEvidenceHasher.update(item.buffer.subarray(0, 4_096));
  const localEvidenceHash = localEvidenceHasher.digest("hex").slice(0, 20);
  const canonicalUrl = noteId
    ? `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}`
    : originalUrl?.href ?? `urn:wujie:inspiration:${localEvidenceHash}`;
  return {
    schemaVersion: "1.0",
    source: {
      platform: "xiaohongshu",
      title,
      canonicalUrl,
      extractedAt: new Date().toISOString(),
      methods: [publicText && "public_text", providedText && "user_text", ocr.some((item) => item.text) && "ocr", llm.used && "llm"].filter(Boolean),
      pageStatus,
      pageMessage
    },
    topics,
    llm,
    llmPlan,
    ocr: ocr.map((item) => ({
      label: item.label,
      origin: item.origin,
      confidence: item.confidence,
      excerpt: cleanText(item.text, 220)
    })),
    warnings: [
      ...imageErrors,
      "这是机器生成的教程草稿；位置提示只覆盖眉、腮红和唇部，其他步骤仅使用字幕、TTS和用户确认。",
      "系统不会判断妆效好坏，也不会复刻作者的完整原文。"
    ],
    processing: {
      durationMs: Date.now() - startedAt,
      screenshotCount: Array.isArray(screenshots) ? Math.min(screenshots.length, MAX_SCREENSHOTS) : 0,
      ocrSuccessCount: ocr.filter((item) => item.text).length,
      remoteImageCount
    }
  };
}

export async function disposeOcr() {
  // Close admission synchronously: pending queue entries must never respawn a
  // model after server shutdown. The host is available before SDK readiness.
  ocrDisposed = true;
  if (!ocrDisposePromise) {
    const host = ocrHost;
    ocrDisposePromise = (async () => {
      if (!host) return;
      try {
        await host.terminate();
      } finally {
        if (ocrHost === host && host.closed) {
          ocrHost = undefined;
          ocrWorkerPromise = undefined;
        }
      }
    })();
  }
  return ocrDisposePromise;
}

/** Warm the local Chinese OCR worker while the server is starting so the
 * first user's import does not pay the language-model initialization cost. */
export async function warmOcr() {
  try {
    await getOcrWorker();
    return true;
  } catch {
    // Retry transient failures only after the old process confirms exit;
    // disposal and an unconfirmed cleanup remain closed to new work.
    return false;
  }
}
