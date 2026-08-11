import { createRequire } from "node:module";
import { createWorker } from "tesseract.js";
import { createMinimaxTutorialPlan } from "./minimax-client.mjs";

const require = createRequire(import.meta.url);
const chineseLanguage = require("@tesseract.js-data/chi_sim");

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
const MAX_SCREENSHOTS = 3;
const MAX_REMOTE_IMAGES = 2;

const TOPICS = [
  { id: "prep", label: "妆前与防晒", keywords: ["妆前", "护肤", "防晒", "隔离", "乳液", "面霜"] },
  { id: "base", label: "底妆与定妆", keywords: ["底妆", "气垫", "粉底", "遮瑕", "定妆", "散粉", "粉扑"] },
  { id: "brow", label: "眉妆", keywords: ["眉毛", "眉形", "眉笔", "眉粉", "画眉"] },
  { id: "eye", label: "眼妆", keywords: ["眼影", "眼线", "睫毛", "眼妆", "下眼睑"] },
  { id: "blush", label: "腮红", keywords: ["腮红", "笑肌", "颧骨", "面中"] },
  { id: "lip", label: "唇妆", keywords: ["唇妆", "口红", "唇釉", "嘴唇", "咬唇"] }
];

let ocrWorkerPromise;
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

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new InspirationImportError("SOURCE_TOO_LARGE", "来源内容超过 Demo 的安全大小限制。", 413);
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new InspirationImportError("SOURCE_TOO_LARGE", "来源内容超过 Demo 的安全大小限制。", 413);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

async function fetchPublicPage(startUrl) {
  let current = validatePublicPageUrl(startUrl);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      headers: {
        "user-agent": MOBILE_USER_AGENT,
        "accept-language": "zh-CN,zh;q=0.9",
        accept: "text/html,application/xhtml+xml"
      },
      signal: AbortSignal.timeout(12_000)
    });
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
    .flatMap((image) => [image?.url, ...(Array.isArray(image?.infoList) ? image.infoList.map((item) => item?.url) : [])])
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

function screenshotBuffers(items) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_SCREENSHOTS).flatMap((item, index) => {
    const type = String(item?.type ?? "");
    const encoded = String(item?.dataBase64 ?? "");
    if (!/^image\/(png|jpeg|webp)$/.test(type) || !/^[A-Za-z0-9+/=]+$/.test(encoded)) return [];
    const buffer = Buffer.from(encoded, "base64");
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) return [];
    return [{ buffer, type, label: cleanText(item?.name, 80) || `用户截图 ${index + 1}`, origin: "user_screenshot" }];
  });
}

async function fetchImage(url) {
  const parsed = new URL(url);
  if (!/^https?:$/.test(parsed.protocol) || !isImageHost(parsed.hostname)) throw new Error("blocked image host");
  const response = await fetch(parsed, {
    headers: { "user-agent": MOBILE_USER_AGENT, referer: "https://www.xiaohongshu.com/", accept: "image/*" },
    signal: AbortSignal.timeout(6_000)
  });
  if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) throw new Error(`image HTTP ${response.status}`);
  return {
    buffer: await readLimited(response, MAX_IMAGE_BYTES),
    type: (response.headers.get("content-type") ?? "image/jpeg").split(";")[0]
  };
}

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = createWorker(chineseLanguage.code, 1, {
      langPath: chineseLanguage.langPath,
      gzip: chineseLanguage.gzip,
      // The language package already lives in node_modules. Do not let the
      // OCR worker create a persistent traineddata cache in the repository.
      cacheMethod: "none"
    }).catch((error) => {
      ocrWorkerPromise = undefined;
      throw error;
    });
  }
  return ocrWorkerPromise;
}

function recognizeBuffer(buffer, label, origin) {
  const job = async () => {
    const worker = await getOcrWorker();
    const { data } = await worker.recognize(buffer);
    return {
      label,
      origin,
      text: cleanText(data.text, 4_000),
      confidence: Math.max(0, Math.min(100, Math.round(data.confidence ?? 0)))
    };
  };
  const queued = ocrQueue.then(job, job);
  ocrQueue = queued.then(() => undefined, () => undefined);
  return queued;
}

function evidenceForTopic(topic, text) {
  const fragments = text.split(/[\n。！？；]+/).map((part) => part.trim()).filter(Boolean);
  const matches = fragments.filter((part) => topic.keywords.some((keyword) => part.includes(keyword))).slice(0, 2);
  return cleanText(matches.join("；"), 180);
}

function inferTopics(text) {
  return TOPICS.flatMap((topic) => {
    const evidence = evidenceForTopic(topic, text);
    if (!evidence) return [];
    const keywordHits = topic.keywords.filter((keyword) => text.includes(keyword)).length;
    return [{ id: topic.id, label: topic.label, evidence, confidence: Math.min(0.98, 0.58 + keywordHits * 0.08) }];
  });
}

export async function importInspiration({ url, userText, screenshots, useLlm = false }) {
  const { html } = await fetchPublicPage(url);
  const note = parseServerState(html);
  const title = cleanText(note.title, 100) || "导入妆容";
  const publicText = cleanText(note.desc);
  const providedText = cleanText(userText, 4_000);
  const ocrInputs = screenshotBuffers(screenshots);
  const imageErrors = [];

  if (ocrInputs.length < MAX_SCREENSHOTS) {
    for (const [index, imageUrl] of imageUrlsFrom(note).slice(0, MAX_REMOTE_IMAGES).entries()) {
      try {
        const image = await fetchImage(imageUrl);
        ocrInputs.push({ ...image, label: `帖子图片 ${index + 1}`, origin: "linked_image" });
      } catch {
        imageErrors.push(`帖子图片 ${index + 1} 暂时无法下载，已继续使用公开正文。`);
      }
      if (ocrInputs.length >= MAX_SCREENSHOTS) break;
    }
  }

  const ocr = [];
  for (const input of ocrInputs) {
    try {
      ocr.push(await recognizeBuffer(input.buffer, input.label, input.origin));
    } catch {
      imageErrors.push(`${input.label} OCR 失败，已跳过。`);
    }
  }

  const combined = [publicText, providedText, ...ocr.map((item) => item.text)].filter(Boolean).join("\n");
  const topics = inferTopics(combined);
  if (!combined || !topics.length) {
    throw new InspirationImportError("NO_MAKEUP_EVIDENCE", "已读取帖子，但没有找到足够的妆容步骤证据。可补充帖子文字或上传清晰截图。", 422);
  }

  let llm = { requested: Boolean(useLlm), used: false };
  let llmPlan;
  if (useLlm) {
    try {
      const result = await createMinimaxTutorialPlan({
        title,
        publicText,
        topics,
        ocr,
        image: ocrInputs[0]
      });
      llm = {
        requested: true,
        used: result.used,
        cacheHit: result.cacheHit ?? false,
        provider: result.provider,
        model: result.model,
        reasoning: result.reasoning,
        imageIncluded: result.imageIncluded ?? false,
        usage: result.usage,
        fallbackReason: result.used ? undefined : result.reason
      };
      llmPlan = result.plan;
      if (!result.used && result.reason) imageErrors.push(`智能分析未启用：${result.reason} 已使用规则编译器。`);
    } catch {
      llm = { requested: true, used: false, fallbackReason: "MiniMax 返回失败或未通过能力/安全校验。" };
      imageErrors.push("智能分析暂时失败或返回越界能力，已自动使用规则编译器。此次结果不会再次调用模型。");
    }
  }

  const noteId = cleanText(note.noteId, 80);
  const canonicalUrl = noteId ? `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}` : validatePublicPageUrl(url).href;
  return {
    schemaVersion: "1.0",
    source: {
      platform: "xiaohongshu",
      title,
      canonicalUrl,
      extractedAt: new Date().toISOString(),
      methods: [publicText && "public_text", providedText && "user_text", ocr.some((item) => item.text) && "ocr", llm.used && "llm"].filter(Boolean)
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
    ]
  };
}

export async function disposeOcr() {
  if (!ocrWorkerPromise) return;
  try {
    const worker = await ocrWorkerPromise;
    await worker.terminate();
  } finally {
    ocrWorkerPromise = undefined;
  }
}
