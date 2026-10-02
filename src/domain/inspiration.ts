import type { RoutineSpec, TutorialCapabilityId } from "./types";

export type InspirationPlatform = "xiaohongshu";

export interface InspirationLinkCheck {
  valid: boolean;
  platform?: InspirationPlatform;
  normalizedUrl?: string;
  message: string;
}

export interface MakeupSignal {
  id: string;
  label: string;
}

export interface InspirationTopic {
  id: "prep" | "base" | "brow" | "eye" | "complexion" | "blush" | "lip";
  label: string;
  evidence: string;
  confidence: number;
  evidenceIds?: string[];
}

export interface InspirationAnalysis {
  schemaVersion: "1.0";
  source: {
    platform: "xiaohongshu";
    title: string;
    canonicalUrl: string;
    extractedAt: string;
    methods: Array<"public_text" | "ocr" | "user_text" | "llm">;
    pageStatus?: "read" | "unavailable";
    pageMessage?: string;
  };
  topics: InspirationTopic[];
  ocr: Array<{
    label: string;
    origin: "linked_image" | "user_screenshot";
    confidence: number;
    excerpt: string;
  }>;
  llm?: {
    requested: boolean;
    used: boolean;
    cacheHit?: boolean;
    sharedRequest?: boolean;
    provider?: "MiniMax";
    model?: string;
    reasoning?: "none";
    imageIncluded?: boolean;
    usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
    fallbackReason?: string;
  };
  llmPlan?: {
    title: string;
    summary: string;
    modules: Array<{
      slot: "prep" | "base" | "brow" | "blush" | "lip";
      include: boolean;
      title: string;
      instruction: string;
      caption: string;
      ttsText: string;
      coachMessage: string;
      evidenceIds: string[];
      capabilityIds: TutorialCapabilityId[];
    }>;
    safetyNotes: string[];
    uncertaintyNotes: string[];
  };
  warnings: string[];
  processing?: {
    durationMs: number;
    screenshotCount: number;
    ocrSuccessCount: number;
    remoteImageCount: number;
  };
}

export interface InspirationScreenshot {
  name: string;
  type: "image/png" | "image/jpeg" | "image/webp";
  dataBase64: string;
}

const INSPIRATION_TOPIC_IDS: readonly InspirationTopic["id"][] = [
  "prep",
  "base",
  "brow",
  "eye",
  "complexion",
  "blush",
  "lip"
];
const INSPIRATION_METHODS: readonly InspirationAnalysis["source"]["methods"][number][] = [
  "public_text",
  "ocr",
  "user_text",
  "llm"
];
const INSPIRATION_CAPABILITIES: readonly TutorialCapabilityId[] = [
  "caption.show",
  "tts.speak",
  "face.targetZones",
  "hand.zoneObservation",
  "gesture.next",
  "session.userConfirm"
];
const INSPIRATION_SLOTS = ["prep", "base", "brow", "blush", "lip"] as const;

function boundedString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === "string" && values.includes(value as T);
}

/**
 * Validate the JSON boundary between the same-origin import service and the
 * React app. The server already validates source/LLM data, but a browser can
 * still receive a proxy error page, a stale service-worker response, or a
 * malformed test/deployment payload. Returning a bounded copy keeps any such
 * response from crashing `compileInspirationRoutine` or rendering unbounded
 * user-controlled text.
 */
export function validateInspirationAnalysis(value: unknown): InspirationAnalysis {
  if (!value || typeof value !== "object") throw new Error("灵感导入服务返回格式异常，请重试。");
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== "1.0") throw new Error("灵感导入服务版本不兼容，请刷新页面后重试。");

  const sourceRaw = raw.source;
  if (!sourceRaw || typeof sourceRaw !== "object") throw new Error("灵感导入结果缺少来源信息。");
  const source = sourceRaw as Record<string, unknown>;
  const sourceTitle = boundedString(source.title, 100);
  const canonicalUrl = boundedString(source.canonicalUrl, 2_048);
  const extractedAt = boundedString(source.extractedAt, 80);
  if (
    source.platform !== "xiaohongshu" ||
    !sourceTitle ||
    !canonicalUrl ||
    !extractedAt ||
    !Array.isArray(source.methods) ||
    source.methods.length > INSPIRATION_METHODS.length ||
    source.methods.some((method) => !isOneOf(method, INSPIRATION_METHODS))
  ) {
    throw new Error("灵感导入结果的来源信息无效，请重试。");
  }
  // The canonical URL is displayed and later copied into the routine source;
  // never accept javascript/data/blob URLs at this client boundary.
  if (!/^https?:\/\//i.test(canonicalUrl) && !/^urn:wujie:inspiration:[a-z0-9]+$/i.test(canonicalUrl)) {
    throw new Error("灵感导入结果包含不安全的来源链接。");
  }

  if (!Array.isArray(raw.topics) || raw.topics.length > INSPIRATION_TOPIC_IDS.length) {
    throw new Error("灵感导入结果缺少可识别的妆容模块。");
  }
  const seenTopics = new Set<string>();
  const topics: InspirationTopic[] = [];
  for (const topicRaw of raw.topics) {
    if (!topicRaw || typeof topicRaw !== "object") throw new Error("灵感导入结果的模块格式无效。");
    const topic = topicRaw as Record<string, unknown>;
    if (!isOneOf(topic.id, INSPIRATION_TOPIC_IDS) || seenTopics.has(topic.id)) {
      throw new Error("灵感导入结果包含未知或重复模块。");
    }
    const label = boundedString(topic.label, 40);
    const evidence = boundedString(topic.evidence, 240);
    const confidence = Number(topic.confidence);
    if (!label || !evidence || !Number.isFinite(confidence)) {
      throw new Error("灵感导入结果的证据格式无效。");
    }
    const evidenceIds = Array.isArray(topic.evidenceIds)
      ? topic.evidenceIds.filter((id): id is string => typeof id === "string").map((id) => id.slice(0, 40)).slice(0, 8)
      : undefined;
    topics.push({ id: topic.id, label, evidence, confidence: Math.max(0, Math.min(1, confidence)), evidenceIds });
    seenTopics.add(topic.id);
  }
  if (!topics.length) throw new Error("没有识别到足够的妆容步骤证据。");

  if (!Array.isArray(raw.ocr) || raw.ocr.length > 3) throw new Error("灵感导入结果的 OCR 信息过多。");
  const ocr: InspirationAnalysis["ocr"] = raw.ocr.map((itemRaw) => {
    if (!itemRaw || typeof itemRaw !== "object") throw new Error("灵感导入结果的 OCR 格式无效。");
    const item = itemRaw as Record<string, unknown>;
    const label = boundedString(item.label, 80);
    const excerpt = typeof item.excerpt === "string" ? item.excerpt.slice(0, 240) : "";
    const confidence = Number(item.confidence);
    if (!label || !isOneOf(item.origin, ["linked_image", "user_screenshot"] as const) || !Number.isFinite(confidence)) {
      throw new Error("灵感导入结果的 OCR 信息无效。");
    }
    return { label, origin: item.origin, confidence: Math.max(0, Math.min(100, Math.round(confidence))), excerpt };
  });

  let llm: InspirationAnalysis["llm"];
  if (raw.llm !== undefined) {
    if (!raw.llm || typeof raw.llm !== "object") throw new Error("灵感导入结果的智能分析信息无效。");
    const item = raw.llm as Record<string, unknown>;
    if (typeof item.requested !== "boolean" || typeof item.used !== "boolean") {
      throw new Error("灵感导入结果的智能分析状态无效。");
    }
    const usageRaw = item.usage;
    const usage = usageRaw && typeof usageRaw === "object"
      ? {
          inputTokens: Math.max(0, Number((usageRaw as Record<string, unknown>).inputTokens) || 0),
          outputTokens: Math.max(0, Number((usageRaw as Record<string, unknown>).outputTokens) || 0),
          totalTokens: Math.max(0, Number((usageRaw as Record<string, unknown>).totalTokens) || 0)
        }
      : undefined;
    llm = {
      requested: item.requested,
      used: item.used,
      cacheHit: item.cacheHit === true,
      sharedRequest: item.sharedRequest === true,
      provider: item.provider === "MiniMax" ? "MiniMax" : undefined,
      model: boundedString(item.model, 80),
      reasoning: item.reasoning === "none" ? "none" : undefined,
      imageIncluded: item.imageIncluded === true,
      usage,
      fallbackReason: boundedString(item.fallbackReason, 240)
    };
  }

  let llmPlan: InspirationAnalysis["llmPlan"];
  if (raw.llmPlan !== undefined) {
    if (!raw.llmPlan || typeof raw.llmPlan !== "object") throw new Error("灵感导入结果的教程草稿无效。");
    const planRaw = raw.llmPlan as Record<string, unknown>;
    const title = boundedString(planRaw.title, 48);
    const summary = boundedString(planRaw.summary, 160);
    if (!title || !summary || !Array.isArray(planRaw.modules) || planRaw.modules.length !== INSPIRATION_SLOTS.length) {
      throw new Error("灵感导入结果的教程步骤不完整。");
    }
    const seenSlots = new Set<string>();
    const modules = planRaw.modules.map((moduleRaw) => {
      if (!moduleRaw || typeof moduleRaw !== "object") throw new Error("灵感导入结果的教程步骤格式无效。");
      const module = moduleRaw as Record<string, unknown>;
      if (!isOneOf(module.slot, INSPIRATION_SLOTS) || seenSlots.has(module.slot) || typeof module.include !== "boolean") {
        throw new Error("灵感导入结果包含未知或重复教程步骤。");
      }
      const fields = {
        title: boundedString(module.title, 32),
        instruction: boundedString(module.instruction, 220),
        caption: boundedString(module.caption, 160),
        ttsText: boundedString(module.ttsText, 240),
        coachMessage: boundedString(module.coachMessage, 100)
      };
      if (Object.values(fields).some((field) => !field)) throw new Error("灵感导入结果的教程文字不完整。");
      const title = fields.title as string;
      const instruction = fields.instruction as string;
      const caption = fields.caption as string;
      const ttsText = fields.ttsText as string;
      const coachMessage = fields.coachMessage as string;
      const evidenceIds = Array.isArray(module.evidenceIds)
        ? module.evidenceIds.filter((id): id is string => typeof id === "string").map((id) => id.slice(0, 40)).slice(0, 8)
        : [];
      const capabilityIds = Array.isArray(module.capabilityIds)
        ? module.capabilityIds.filter((id): id is TutorialCapabilityId => isOneOf(id, INSPIRATION_CAPABILITIES)).slice(0, INSPIRATION_CAPABILITIES.length)
        : [];
      seenSlots.add(module.slot);
      return { slot: module.slot, include: module.include, title, instruction, caption, ttsText, coachMessage, evidenceIds, capabilityIds };
    });
    if (seenSlots.size !== INSPIRATION_SLOTS.length) throw new Error("灵感导入结果缺少教程步骤。");
    const notes = (value: unknown) => Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 120)).filter(Boolean).slice(0, 5)
      : [];
    llmPlan = { title, summary, modules, safetyNotes: notes(planRaw.safetyNotes), uncertaintyNotes: notes(planRaw.uncertaintyNotes) };
  }

  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 240)).filter(Boolean).slice(0, 20)
    : [];
  const processingRaw = raw.processing;
  const processing = processingRaw && typeof processingRaw === "object"
    ? {
        durationMs: Math.max(0, Number((processingRaw as Record<string, unknown>).durationMs) || 0),
        screenshotCount: Math.max(0, Math.min(3, Number((processingRaw as Record<string, unknown>).screenshotCount) || 0)),
        ocrSuccessCount: Math.max(0, Math.min(3, Number((processingRaw as Record<string, unknown>).ocrSuccessCount) || 0)),
        remoteImageCount: Math.max(0, Math.min(2, Number((processingRaw as Record<string, unknown>).remoteImageCount) || 0))
      }
    : undefined;

  return {
    schemaVersion: "1.0",
    source: {
      platform: "xiaohongshu",
      title: sourceTitle,
      canonicalUrl,
      extractedAt,
      methods: [...new Set(source.methods)] as InspirationAnalysis["source"]["methods"],
      pageStatus: source.pageStatus === "unavailable" ? "unavailable" : "read",
      pageMessage: boundedString(source.pageMessage, 240)
    },
    topics,
    ocr,
    llm,
    llmPlan,
    warnings,
    processing
  };
}

const MAX_SCREENSHOT_SOURCE_BYTES = 6 * 1024 * 1024;
const MAX_SCREENSHOT_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_SCREENSHOT_PIXELS = 4_000_000;
const MAX_SCREENSHOT_EDGE = 2_400;

export function calculateScreenshotSize(width: number, height: number): { width: number; height: number; resized: boolean } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error("无法读取截图尺寸。");
  }
  const scale = Math.min(1, MAX_SCREENSHOT_EDGE / Math.max(width, height), Math.sqrt(MAX_SCREENSHOT_PIXELS / (width * height)));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
    resized: scale < 1
  };
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function screenshotCancellationError(): Error {
  return new Error("已取消本次导入；没有保存已上传的截图。");
}

/** Release the caller even when a browser operation itself cannot be aborted. */
function awaitScreenshotTask<T>(start: () => Promise<T>, signal?: AbortSignal, disposeLate?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => fail(screenshotCancellationError());
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      Promise.resolve(start()).then((value) => {
        if (settled) {
          // A cancelled bitmap decode still owns a resource when it completes.
          // Cleanup must not turn that already-handled cancellation into an
          // unhandled rejection of this detached continuation.
          try { disposeLate?.(value); } catch { /* The caller already cancelled. */ }
          return;
        }
        settled = true;
        cleanup();
        resolve(value);
      }, fail);
    } catch (error) {
      fail(error);
    }
  });
}

async function canvasBlob(canvas: HTMLCanvasElement, quality = 0.88, signal?: AbortSignal): Promise<Blob> {
  return await awaitScreenshotTask(() => new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("截图压缩失败。")), "image/jpeg", quality);
  }), signal);
}

interface ScreenshotDrawable {
  width: number;
  height: number;
  draw(context: CanvasRenderingContext2D, width: number, height: number): void;
  dispose(): void;
}

/**
 * Safari/iOS versions without createImageBitmap can still decode a Blob via
 * an HTMLImageElement. Keep this fallback entirely in memory and revoke its
 * temporary object URL as soon as the canvas copy is complete.
 */
async function loadScreenshotDrawable(file: File, signal?: AbortSignal): Promise<ScreenshotDrawable | undefined> {
  if (signal?.aborted) throw screenshotCancellationError();
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await awaitScreenshotTask(() => createImageBitmap(file), signal, (lateBitmap) => lateBitmap.close());
      if (signal?.aborted) {
        bitmap.close();
        throw screenshotCancellationError();
      }
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height),
        dispose: () => bitmap.close()
      };
    } catch {
      if (signal?.aborted) throw screenshotCancellationError();
      // Fall through to the HTMLImageElement path. Some WebKit builds expose
      // createImageBitmap but reject specific WebP/JPEG encodings.
    }
  }

  if (typeof Image === "undefined" || typeof URL.createObjectURL !== "function") return undefined;
  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  image.decoding = "async";
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    image.onload = null;
    image.onerror = null;
    image.removeAttribute("src");
    URL.revokeObjectURL(objectUrl);
  };
  try {
    if (typeof image.decode === "function") {
      await awaitScreenshotTask(() => {
        image.src = objectUrl;
        return image.decode();
      }, signal);
    } else {
      await awaitScreenshotTask(() => new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("image decode failed"));
        image.src = objectUrl;
      }), signal);
    }
    if (signal?.aborted) throw screenshotCancellationError();
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error("image dimensions unavailable");
    return {
      width,
      height,
      draw: (context, targetWidth, targetHeight) => context.drawImage(image, 0, 0, targetWidth, targetHeight),
      dispose
    };
  } catch {
    dispose();
    if (signal?.aborted) throw screenshotCancellationError();
    throw new Error("浏览器无法读取截图尺寸，请直接上传更小的 JPEG 图片。");
  }
}

/** Downscale large phone photos before upload to reduce transfer and OCR time. */
export async function prepareInspirationScreenshot(file: File, signal?: AbortSignal): Promise<InspirationScreenshot> {
  if (signal?.aborted) throw screenshotCancellationError();
  if (!(["image/png", "image/jpeg", "image/webp"] as string[]).includes(file.type)) {
    throw new Error("截图只支持 PNG、JPEG 或 WebP。");
  }
  if (!file.size || file.size > MAX_SCREENSHOT_SOURCE_BYTES) throw new Error(`${file.name} 为空或超过 6MB。`);

  let payload: Blob = file;
  let payloadType = file.type as InspirationScreenshot["type"];
  const drawable = await loadScreenshotDrawable(file, signal);
  if (drawable) {
    try {
      if (signal?.aborted) throw screenshotCancellationError();
      const size = calculateScreenshotSize(drawable.width, drawable.height);
      if (size.resized || file.size > MAX_SCREENSHOT_UPLOAD_BYTES) {
        const canvas = document.createElement("canvas");
        try {
          canvas.width = size.width;
          canvas.height = size.height;
          const context = canvas.getContext("2d", { alpha: false });
          if (!context) throw new Error("浏览器无法处理截图。");
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, size.width, size.height);
          drawable.draw(context, size.width, size.height);
          // Try a high-quality JPEG first, then progressively lower quality so
          // a detailed phone photo has a chance to fit the 4MB upload budget.
          for (const quality of [0.88, 0.72, 0.56]) {
            if (signal?.aborted) throw screenshotCancellationError();
            payload = await canvasBlob(canvas, quality, signal);
            payloadType = "image/jpeg";
            if (payload.size <= MAX_SCREENSHOT_UPLOAD_BYTES) break;
          }
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    } finally {
      drawable.dispose();
    }
  }
  if (payload.size > MAX_SCREENSHOT_UPLOAD_BYTES) {
    throw new Error(`${file.name} 处理后仍超过 4MB，请先裁剪后重试。`);
  }
  if (signal?.aborted) throw screenshotCancellationError();
  const buffer = await awaitScreenshotTask(() => payload.arrayBuffer(), signal);
  if (signal?.aborted) throw screenshotCancellationError();
  const bytes = new Uint8Array(buffer);
  return { name: file.name, type: payloadType, dataBase64: encodeBase64(bytes) };
}

export const capabilityLabels: Record<TutorialCapabilityId, string> = {
  "caption.show": "持续字幕",
  "tts.speak": "语音朗读",
  "face.targetZones": "眉、腮红或唇部位置提示",
  "hand.zoneObservation": "手部进入提示区域的观察",
  "gesture.next": "张掌进入下一步",
  "session.userConfirm": "按钮/键盘人工确认"
};

const supportedHosts: Record<string, InspirationPlatform> = {
  "xhslink.cn": "xiaohongshu",
  "www.xhslink.cn": "xiaohongshu",
  "xhslink.com": "xiaohongshu",
  "www.xhslink.com": "xiaohongshu",
  "xiaohongshu.com": "xiaohongshu",
  "www.xiaohongshu.com": "xiaohongshu"
};

const makeupSignals: Array<MakeupSignal & { keywords: string[] }> = [
  { id: "base", label: "底妆", keywords: ["底妆", "粉底", "遮瑕", "气垫"] },
  { id: "brow", label: "眉妆", keywords: ["眉妆", "眉毛", "眉笔", "眉粉"] },
  { id: "eyeshadow", label: "眼影", keywords: ["眼影", "眼妆", "晕染"] },
  { id: "eyeliner", label: "眼线", keywords: ["眼线", "眼尾"] },
  { id: "lashes", label: "睫毛", keywords: ["睫毛", "睫毛膏", "夹睫毛"] },
  { id: "blush", label: "腮红", keywords: ["腮红", "膨胀色"] },
  { id: "contour", label: "修容", keywords: ["修容", "阴影", "鼻影"] },
  { id: "highlight", label: "高光", keywords: ["高光", "提亮"] },
  { id: "lip", label: "唇妆", keywords: ["唇妆", "口红", "唇釉", "唇泥"] }
];

/** Client-side allowlist precheck. The controlled same-origin API repeats all
 * validation before it performs a network request. */
export function checkInspirationLink(raw: string): InspirationLinkCheck {
  const value = raw.trim();
  if (!value) return { valid: false, message: "请先粘贴公开帖子链接。" };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { valid: false, message: "链接格式不完整，请重新复制分享链接。" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { valid: false, message: "只支持 http 或 https 公开链接。" };
  }
  if (url.username || url.password) {
    return { valid: false, message: "链接不能包含账号或密码信息。" };
  }
  const platform = supportedHosts[url.hostname.toLowerCase()];
  if (!platform) {
    return { valid: false, message: "当前原型只识别小红书的公开分享链接。" };
  }
  url.hash = "";
  return {
    valid: true,
    platform,
    normalizedUrl: url.href,
    message: "链接格式有效；提交后将由受控的同源 Demo 服务读取公开内容。"
  };
}

/** Extracts transparent keyword evidence from pasted copy; this is not OCR or AI analysis. */
export function extractMakeupSignals(text: string): MakeupSignal[] {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return [];
  return makeupSignals
    .filter((signal) => signal.keywords.some((keyword) => normalized.includes(keyword)))
    .map(({ id, label }) => ({ id, label }));
}

export async function requestInspirationImport(input: {
  url?: string;
  userText?: string;
  screenshots?: InspirationScreenshot[];
  useLlm?: boolean;
}, externalSignal?: AbortSignal): Promise<InspirationAnalysis> {
  if (externalSignal?.aborted) {
    throw new Error("已取消本次导入；没有保存已上传的截图。");
  }
  const controller = new AbortController();
  const relayAbort = () => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener("abort", relayAbort, { once: true });
  const timeout = window.setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), 120_000);
  const cleanup = () => {
    window.clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", relayAbort);
  };
  let response: Response;
  try {
    response = await fetch("/api/inspiration/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: controller.signal
    });
  } catch (error) {
    cleanup();
    if (externalSignal?.aborted) throw new Error("已取消本次导入；没有保存已上传的截图。");
    if (controller.signal.aborted) throw new Error("导入处理超过 120 秒，已停止等待。请减少截图或关闭智能分析后重试。");
    throw new Error(`无法连接灵感导入服务。请确认使用 npm run dev、npm run share:team 或部署了同源后端后重试。${error instanceof Error ? `（${error.message}）` : ""}`);
  }
  let payload: {
    ok: boolean;
    analysis?: InspirationAnalysis;
    error?: { message?: string };
  };
  try {
    if (externalSignal?.aborted) throw new Error("已取消本次导入；没有保存已上传的截图。");
    payload = await response.json() as typeof payload;
    if (externalSignal?.aborted) throw new Error("已取消本次导入；没有保存已上传的截图。");
  } catch {
    if (externalSignal?.aborted) throw new Error("已取消本次导入；没有保存已上传的截图。");
    if (controller.signal.aborted) throw new Error("导入处理超过 120 秒，已停止等待。请减少截图或关闭智能分析后重试。");
    throw new Error(response.status === 404
      ? "当前站点只有静态页面，没有运行灵感导入后端。请改用 npm run dev 或 npm run share:team。"
      : `灵感导入服务返回了无法识别的响应（HTTP ${response.status}）。`);
  } finally {
    // Keep the timeout and external abort relay alive while response.json()
    // consumes a potentially slow response body, then release both promptly.
    cleanup();
  }
  if (externalSignal?.aborted) throw new Error("已取消本次导入；没有保存已上传的截图。");
  if (!response.ok || !payload.ok || !payload.analysis) {
    throw new Error(payload.error?.message || "导入服务暂时不可用。");
  }
  return validateInspirationAnalysis(payload.analysis);
}

function stableId(value: string): string {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function topicMap(analysis: InspirationAnalysis): Map<InspirationTopic["id"], InspirationTopic> {
  return new Map(analysis.topics.map((topic) => [topic.id, topic]));
}

/**
 * Imported copy may only retain a motion cue when the source evidence supports
 * that module. Target zones stay available as an optional generic aid, but a
 * skipped/unsupported module must not inherit contradictory arrows or actions
 * from the built-in template.
 */
function setMotionCueAvailability(step: RoutineSpec["steps"][number], enabled: boolean): void {
  if (enabled) return;
  step.actionCues = undefined;
  step.targetZones.forEach((zone) => {
    zone.visualCue = undefined;
  });
}

/**
 * Converts extracted evidence into the app's existing six-step contract.
 * It starts from the reviewed capability topology of the built-in routine;
 * evidence can change copy and optionality, never create a new detector/API.
 */
export function compileInspirationRoutine(analysis: InspirationAnalysis, base: RoutineSpec): RoutineSpec {
  const routine = structuredClone(base);
  const topics = topicMap(analysis);
  const evidence = (id: InspirationTopic["id"]) => topics.get(id)?.evidence;
  const sourceTitle = analysis.source.title.slice(0, 48);
  const minuteMatch = sourceTitle.match(/(\d{1,2})\s*分钟/);
  const estimated = minuteMatch ? Math.max(5, Math.min(30, Number(minuteMatch[1]))) : 12;

  routine.id = `inspiration-${stableId(analysis.source.canonicalUrl)}`;
  routine.version = `demo-${analysis.source.extractedAt.slice(0, 10)}`;
  routine.title = `${sourceTitle} · 跟画版`;
  routine.description = "根据公开帖子正文、可用 OCR 证据与安全模板生成的六步教程草稿；只组合本应用已经实现的指导能力。";
  routine.intendedAudience = ["希望复现公开妆容灵感的化妆用户", "需要分步字幕或语音指导的用户"];
  routine.estimatedMinutes = [Math.max(5, estimated - 2), estimated + 4];
  routine.requiredItems = [
    topics.has("prep") && "个人妆前/防晒产品",
    topics.has("base") && "个人底妆与定妆产品",
    topics.has("complexion") && "个人修容或高光产品",
    (topics.has("brow") || topics.has("eye")) && "个人眉眼产品",
    topics.has("blush") && "个人腮红",
    topics.has("lip") && "个人唇部产品",
    "清洁工具与纸巾"
  ].filter((item): item is string => Boolean(item));
  routine.source = {
    kind: "inspiration_import",
    platform: analysis.source.platform,
    title: sourceTitle,
    url: analysis.source.canonicalUrl,
    extractedAt: analysis.source.extractedAt,
    methods: analysis.source.methods,
    notice: "机器生成草稿，未代表原作者背书；使用前请核对步骤并按自身产品说明操作。"
  };
  routine.expertReview = {
    status: "in_review",
    reviewerRole: "用户确认 + 待邀请的专业化妆师",
    note: "导入教程只能作为演示草稿，不能自动进入正式专家审核状态。"
  };

  const [prepare, baseStep, brow, blush, lip, review] = routine.steps;
  prepare.title = topics.has("prep") ? "妆前准备与防晒" : "准备与安全确认";
  prepare.instruction = evidence("prep")
    ? "来源提到了妆前或防晒。请先按自己的产品说明完成基础护理，等待吸收后再继续；不要机械照搬帖子中的用量。"
    : "来源没有明确妆前步骤。请洗净双手、准备个人用品；如已完成妆前，可直接确认进入下一步。";
  prepare.caption = prepare.instruction;
  prepare.ttsText = `第一步，${prepare.instruction}`;

  baseStep.title = topics.has("complexion")
    ? "底妆、修容与提亮提示"
    : topics.has("base") ? "轻薄底妆与定妆" : "底妆（可跳过）";
  baseStep.instruction = evidence("base") || evidence("complexion")
    ? `按来源的清透方向，少量多次从面中向外轻拍；需要定妆时按自己的肤感和产品说明操作。${topics.has("complexion") ? "来源还提到了修容或提亮；请只按字幕和个人产品说明少量操作，当前视觉系统不检测修容、高光或卧蚕位置与质量。" : ""}本步骤只提供文字，不判断肤色或妆效。`
    : "来源没有足够的底妆证据。如果你不需要底妆，请直接跳过；需要时可少量多次轻拍完成。";
  baseStep.caption = baseStep.instruction;
  baseStep.ttsText = `第二步，${baseStep.instruction}`;

  brow.title = topics.has("eye") ? "自然眉与眼妆提示" : "自然眉";
  brow.instruction = topics.has("brow") || topics.has("eye")
    ? "先沿自己的眉形少量补色。若要跟随来源的眼影或眼线，请只按字幕和个人产品说明操作；当前视觉提示只覆盖眉部，不检测眼影或眼线质量。"
    : "来源没有明确眉眼步骤，可直接跳过。若继续，系统只会给出眉部建议区域。";
  brow.caption = brow.instruction;
  brow.ttsText = `第三步，${brow.instruction}`;
  setMotionCueAvailability(brow, topics.has("brow") || topics.has("eye"));

  blush.title = topics.has("blush") ? "来源风格腮红" : "腮红（可跳过）";
  blush.instruction = evidence("blush")
    ? "先少量取用腮红，在两侧建议区域轻拍并逐渐晕开。区域只表示操作位置，不代表特定脸型规则或完成质量。"
    : "来源没有明确腮红证据，可直接跳过；若继续，请少量取用并按个人喜好调整。";
  blush.caption = blush.instruction;
  blush.ttsText = `第四步，${blush.instruction}`;
  setMotionCueAvailability(blush, Boolean(evidence("blush")));

  lip.title = topics.has("lip") ? "来源风格唇妆" : "唇妆（可跳过）";
  lip.instruction = evidence("lip")
    ? "使用个人唇部产品，从唇中向两侧薄涂；颜色和叠涂次数由你决定。系统只提示唇部区域，不推荐肤色对应色号。"
    : "来源没有明确唇妆证据，可直接跳过；若继续，请使用个人产品薄涂。";
  lip.caption = lip.instruction;
  lip.ttsText = `第五步，${lip.instruction}`;
  setMotionCueAvailability(lip, Boolean(evidence("lip")));

  review.instruction = "对照灵感检查整体是否符合自己的预期。这里没有相似度或美丑评分；你可以返回调整，也可以按自己的感受结束。";
  review.caption = review.instruction;
  review.ttsText = `最后复盘。${review.instruction}`;

  const prohibited = /(诊断|治愈|疗效|疾病|痘痘|皱纹|美丑|颜值|完美复刻|百分百|色号|肤色|黄皮|白皮|黑皮|脸型|圆脸|长脸|鹅蛋脸|菱形脸|毫米)/;
  const plan = analysis.llm?.used && analysis.llmPlan &&
    ![analysis.llmPlan.title, analysis.llmPlan.summary, ...analysis.llmPlan.modules.flatMap((module) => [module.title, module.instruction, module.caption, module.ttsText, module.coachMessage])]
      .some((value) => prohibited.test(value))
    ? analysis.llmPlan
    : undefined;
  if (plan) {
    routine.title = `${plan.title.slice(0, 48)} · 跟画版`;
    routine.description = plan.summary.slice(0, 160);
    const stepBySlot = new Map([
      ["prep", prepare],
      ["base", baseStep],
      ["brow", brow],
      ["blush", blush],
      ["lip", lip]
    ] as const);
    for (const module of plan.modules) {
      const step = stepBySlot.get(module.slot);
      if (!step) continue;
      if (!module.include) {
        step.title = `${step.title.replace(/（可跳过）$/, "")}（可跳过）`;
        step.instruction = "现有证据没有明确支持这一步。你可以直接跳过；如自行继续，请按个人产品说明操作。";
        step.caption = step.instruction;
        step.ttsText = `${step.order === 1 ? "第一" : step.order === 2 ? "第二" : step.order === 3 ? "第三" : step.order === 4 ? "第四" : "第五"}步，现有证据没有明确支持这一步，可以直接跳过。`;
        step.coachMessage = "没有证据的步骤不需要勉强完成。";
        setMotionCueAvailability(step, false);
        continue;
      }
      step.title = module.title.slice(0, 32);
      step.instruction = module.instruction.slice(0, 220);
      step.caption = module.caption.slice(0, 160);
      step.ttsText = module.ttsText.slice(0, 240);
      step.coachMessage = module.coachMessage.slice(0, 100);
      if (module.slot === "brow" || module.slot === "blush" || module.slot === "lip") {
        // The current LLM contract has no trusted structured motion-cue field.
        // Keep the fixed target region, but do not pair free-form model copy
        // with an unrelated arrow inherited from the built-in routine.
        setMotionCueAvailability(step, false);
      }
      // Capability IDs, target zones and completion rules deliberately remain
      // those of the trusted built-in template, regardless of model output.
    }
    routine.globalSafetyNotes = Array.from(new Set([
      ...routine.globalSafetyNotes,
      ...plan.safetyNotes,
      ...plan.uncertaintyNotes.map((note) => `待确认：${note}`)
    ])).slice(0, 10);
  }
  routine.steps.forEach((step) => {
    step.expertReview = { ...routine.expertReview };
  });
  return routine;
}
