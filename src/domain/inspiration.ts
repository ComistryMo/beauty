import type { RoutineSpec, TutorialCapabilityId } from "./types";

export type InspirationPlatform = "xiaohongshu" | "rednote";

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
  id: "prep" | "base" | "brow" | "eye" | "blush" | "lip";
  label: string;
  evidence: string;
  confidence: number;
}

export interface InspirationAnalysis {
  schemaVersion: "1.0";
  source: {
    platform: "xiaohongshu";
    title: string;
    canonicalUrl: string;
    extractedAt: string;
    methods: Array<"public_text" | "ocr" | "user_text" | "llm">;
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
}

export interface InspirationScreenshot {
  name: string;
  type: "image/png" | "image/jpeg" | "image/webp";
  dataBase64: string;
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

async function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("截图压缩失败。")), "image/jpeg", 0.88);
  });
}

/** Downscale large phone photos before upload to reduce transfer and OCR time. */
export async function prepareInspirationScreenshot(file: File): Promise<InspirationScreenshot> {
  if (!(["image/png", "image/jpeg", "image/webp"] as string[]).includes(file.type)) {
    throw new Error("截图只支持 PNG、JPEG 或 WebP。");
  }
  if (!file.size || file.size > MAX_SCREENSHOT_SOURCE_BYTES) throw new Error(`${file.name} 为空或超过 6MB。`);

  let payload: Blob = file;
  let payloadType = file.type as InspirationScreenshot["type"];
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    try {
      const size = calculateScreenshotSize(bitmap.width, bitmap.height);
      if (size.resized || file.size > MAX_SCREENSHOT_UPLOAD_BYTES) {
        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("浏览器无法处理截图。");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, size.width, size.height);
        context.drawImage(bitmap, 0, 0, size.width, size.height);
        payload = await canvasBlob(canvas);
        payloadType = "image/jpeg";
      }
    } finally {
      bitmap.close();
    }
  }
  if (payload.size > MAX_SCREENSHOT_UPLOAD_BYTES) {
    throw new Error(`${file.name} 处理后仍超过 4MB，请先裁剪后重试。`);
  }
  const bytes = new Uint8Array(await payload.arrayBuffer());
  return { name: file.name, type: payloadType, dataBase64: encodeBase64(bytes) };
}

export const capabilityLabels: Record<TutorialCapabilityId, string> = {
  "caption.show": "持续字幕",
  "tts.speak": "本地 TTS 朗读",
  "face.targetZones": "Face Landmarker 目标区",
  "hand.zoneObservation": "Hand Landmarker 区域观察",
  "gesture.next": "张掌进入下一步",
  "session.userConfirm": "按钮/键盘人工确认"
};

const supportedHosts: Record<string, InspirationPlatform> = {
  "xhslink.cn": "xiaohongshu",
  "www.xhslink.cn": "xiaohongshu",
  "xhslink.com": "xiaohongshu",
  "www.xhslink.com": "xiaohongshu",
  "xiaohongshu.com": "xiaohongshu",
  "www.xiaohongshu.com": "xiaohongshu",
  "rednote.com": "rednote",
  "www.rednote.com": "rednote"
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
    return { valid: false, message: "当前原型只识别小红书或 RedNote 的公开分享链接。" };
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
  url: string;
  userText?: string;
  screenshots?: InspirationScreenshot[];
  useLlm?: boolean;
}): Promise<InspirationAnalysis> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 75_000);
  let response: Response;
  try {
    response = await fetch("/api/inspiration/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: controller.signal
    });
  } catch (error) {
    if (controller.signal.aborted) throw new Error("导入处理超过 75 秒，已停止等待。请减少截图后重试。");
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
  const payload = await response.json() as {
    ok: boolean;
    analysis?: InspirationAnalysis;
    error?: { message?: string };
  };
  if (!response.ok || !payload.ok || !payload.analysis) {
    throw new Error(payload.error?.message || "导入服务暂时不可用。");
  }
  return payload.analysis;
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

  baseStep.title = topics.has("base") ? "轻薄底妆与定妆" : "底妆（可跳过）";
  baseStep.instruction = evidence("base")
    ? "按来源的清透方向，少量多次从面中向外轻拍；需要定妆时按自己的肤感和产品说明操作。本步骤只提供文字，不判断肤色或妆效。"
    : "来源没有足够的底妆证据。如果你不需要底妆，请直接跳过；需要时可少量多次轻拍完成。";
  baseStep.caption = baseStep.instruction;
  baseStep.ttsText = `第二步，${baseStep.instruction}`;

  brow.title = topics.has("eye") ? "自然眉与眼妆提示" : "自然眉";
  brow.instruction = topics.has("brow") || topics.has("eye")
    ? "先沿自己的眉形少量补色。若要跟随来源的眼影或眼线，请只按字幕和个人产品说明操作；当前视觉提示只覆盖眉部，不检测眼影或眼线质量。"
    : "来源没有明确眉眼步骤，可直接跳过。若继续，系统只会给出眉部建议区域。";
  brow.caption = brow.instruction;
  brow.ttsText = `第三步，${brow.instruction}`;

  blush.title = topics.has("blush") ? "来源风格腮红" : "腮红（可跳过）";
  blush.instruction = evidence("blush")
    ? "先少量取用腮红，在两侧建议区域轻拍并逐渐晕开。区域只表示操作位置，不代表特定脸型规则或完成质量。"
    : "来源没有明确腮红证据，可直接跳过；若继续，请少量取用并按个人喜好调整。";
  blush.caption = blush.instruction;
  blush.ttsText = `第四步，${blush.instruction}`;

  lip.title = topics.has("lip") ? "来源风格唇妆" : "唇妆（可跳过）";
  lip.instruction = evidence("lip")
    ? "使用个人唇部产品，从唇中向两侧薄涂；颜色和叠涂次数由你决定。系统只提示唇部区域，不推荐肤色对应色号。"
    : "来源没有明确唇妆证据，可直接跳过；若继续，请使用个人产品薄涂。";
  lip.caption = lip.instruction;
  lip.ttsText = `第五步，${lip.instruction}`;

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
      step.title = module.title.slice(0, 32);
      step.instruction = module.instruction.slice(0, 220);
      step.caption = module.caption.slice(0, 160);
      step.ttsText = module.ttsText.slice(0, 240);
      step.coachMessage = module.coachMessage.slice(0, 100);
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
