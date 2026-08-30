import { afterEach, describe, expect, it, vi } from "vitest";

import { calculateScreenshotSize, checkInspirationLink, compileInspirationRoutine, extractMakeupSignals, prepareInspirationScreenshot, requestInspirationImport, validateInspirationAnalysis } from "./inspiration";
import { naturalGlowRoutine, validateRoutine } from "./routine";

afterEach(() => vi.unstubAllGlobals());

describe("inspiration import safety boundary", () => {
  it("does not start a network request when cancellation already happened", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(requestInspirationImport({ userText: "自然眉" }, controller.signal)).rejects.toThrow("已取消本次导入");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not accept a response that arrives after cancellation", async () => {
    const controller = new AbortController();
    let resolveJson!: (value: unknown) => void;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: () => new Promise((resolve) => { resolveJson = resolve; })
    }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = requestInspirationImport({ userText: "demo" }, controller.signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort();
    resolveJson({});
    await expect(pending).rejects.toThrow();
  });

  it("preserves small screenshots and bounds large phone photos for OCR", () => {
    expect(calculateScreenshotSize(1_170, 2_532)).toEqual({ width: 1_109, height: 2_400, resized: true });
    const large = calculateScreenshotSize(4_032, 3_024);
    expect(large.resized).toBe(true);
    expect(large.width * large.height).toBeLessThanOrEqual(4_000_000);
    expect(Math.max(large.width, large.height)).toBeLessThanOrEqual(2_400);
    expect(calculateScreenshotSize(800, 600)).toEqual({ width: 800, height: 600, resized: false });
  });

  it("falls back to an HTML image decoder on iOS without createImageBitmap", async () => {
    const originalBitmap = globalThis.createImageBitmap;
    const originalImage = globalThis.Image;
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => "blob:inspiration-test");
    const revokeObjectURL = vi.fn();
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        fillStyle: "",
        fillRect: vi.fn(),
        drawImage
      })),
      toBlob: vi.fn((callback: BlobCallback) => callback(new Blob(["jpeg"], { type: "image/jpeg" })))
    };
    class FakeImage {
      decoding = "";
      naturalWidth = 4_032;
      naturalHeight = 3_024;
      width = this.naturalWidth;
      height = this.naturalHeight;
      src = "";
      async decode() {}
    }
    Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: undefined });
    Object.defineProperty(globalThis, "Image", { configurable: true, value: FakeImage });
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const createElement = vi.spyOn(document, "createElement").mockReturnValue(canvas as unknown as HTMLElement);
    try {
      const file = new File([new Uint8Array(5 * 1024 * 1024)], "phone.jpg", { type: "image/jpeg" });
      const result = await prepareInspirationScreenshot(file);
      expect(result.type).toBe("image/jpeg");
      expect(result.dataBase64.length).toBeGreaterThan(0);
      expect(createObjectURL).toHaveBeenCalledWith(file);
      expect(drawImage).toHaveBeenCalled();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:inspiration-test");
      expect(createElement).toHaveBeenCalledWith("canvas");
    } finally {
      createElement.mockRestore();
      Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: originalBitmap });
      Object.defineProperty(globalThis, "Image", { configurable: true, value: originalImage });
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreateObjectURL });
      Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevokeObjectURL });
    }
  });

  it("stops screenshot preparation before decoding when the import is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const file = new File(["small"], "cancelled.jpg", { type: "image/jpeg" });
    await expect(prepareInspirationScreenshot(file, controller.signal)).rejects.toThrow();
  });

  it("accepts supported public share links without fetching them", () => {
    expect(checkInspirationLink("http://xhslink.cn/o/5H6u35zshGm#share")).toMatchObject({
      valid: true,
      platform: "xiaohongshu",
      normalizedUrl: "http://xhslink.cn/o/5H6u35zshGm"
    });
    expect(checkInspirationLink("https://www.xiaohongshu.com/explore/demo").valid).toBe(true);
  });

  it("rejects unsupported, credential-bearing, and non-web URLs", () => {
    expect(checkInspirationLink("https://example.com/post").valid).toBe(false);
    expect(checkInspirationLink("https://www.rednote.com/post/demo").valid).toBe(false);
    expect(checkInspirationLink("https://user:secret@xhslink.cn/o/demo").valid).toBe(false);
    expect(checkInspirationLink("javascript:alert(1)").valid).toBe(false);
  });

  it("extracts only explicit makeup keyword evidence from pasted text", () => {
    expect(extractMakeupSignals("清透底妆，加一点腮红和唇釉")).toEqual([
      { id: "base", label: "底妆" },
      { id: "blush", label: "腮红" },
      { id: "lip", label: "唇妆" }
    ]);
    expect(extractMakeupSignals("今天心情不错")).toEqual([]);
  });

  it("keeps unsupported contour and highlight content in text-only guidance", () => {
    const routine = compileInspirationRoutine({
      schemaVersion: "1.0",
      source: {
        platform: "xiaohongshu",
        title: "自然修容高光妆",
        canonicalUrl: "https://www.xiaohongshu.com/explore/complexion",
        extractedAt: "2026-08-13T00:00:00.000Z",
        methods: ["user_text"]
      },
      topics: [{ id: "complexion", label: "修容与高光", evidence: "少量修容和高光", confidence: 0.8 }],
      ocr: [],
      warnings: []
    }, naturalGlowRoutine);
    expect(routine.steps[1].title).toContain("修容");
    expect(routine.steps[1].instruction).toContain("当前视觉系统不检测修容、高光或卧蚕");
    expect(routine.steps[1].capabilityIds).not.toContain("face.targetZones");
  });

  it("compiles imported evidence into the closed six-step capability contract", () => {
    const routine = compileInspirationRoutine({
      schemaVersion: "1.0",
      source: {
        platform: "xiaohongshu",
        title: "10分钟清透通勤妆",
        canonicalUrl: "https://www.xiaohongshu.com/explore/demo",
        extractedAt: "2026-08-11T00:00:00.000Z",
        methods: ["public_text", "ocr"]
      },
      topics: [
        { id: "base", label: "底妆与定妆", evidence: "轻薄底妆", confidence: 0.9 },
        { id: "eye", label: "眼妆", evidence: "单色眼影", confidence: 0.8 },
        { id: "blush", label: "腮红", evidence: "少量腮红", confidence: 0.88 },
        { id: "lip", label: "唇妆", evidence: "薄涂口红", confidence: 0.86 }
      ],
      ocr: [],
      warnings: []
    }, naturalGlowRoutine);

    expect(validateRoutine(routine)).toEqual([]);
    expect(routine.steps).toHaveLength(6);
    expect(routine.steps[2].title).toContain("眼妆");
    expect(routine.steps[2].capabilityIds).toContain("face.targetZones");
    expect(routine.steps[2].instruction).toContain("只覆盖眉部");
    expect(routine.steps[2].actionCues).toBeDefined();
    expect(routine.steps[3].actionCues).toBeDefined();
    expect(routine.steps[4].actionCues).toBeDefined();
    expect(routine.source?.methods).toEqual(["public_text", "ocr"]);
  });

  it("removes inherited actions and arrows from unsupported imported modules", () => {
    const routine = compileInspirationRoutine({
      schemaVersion: "1.0",
      source: {
        platform: "xiaohongshu",
        title: "只讲唇妆",
        canonicalUrl: "https://www.xiaohongshu.com/explore/lip-only",
        extractedAt: "2026-08-13T00:00:00.000Z",
        methods: ["user_text"]
      },
      topics: [{ id: "lip", label: "唇妆", evidence: "薄涂口红", confidence: 0.9 }],
      ocr: [],
      warnings: []
    }, naturalGlowRoutine);

    for (const step of [routine.steps[2], routine.steps[3]]) {
      expect(step.actionCues).toBeUndefined();
      expect(step.targetZones.every((zone) => zone.visualCue === undefined)).toBe(true);
    }
    expect(routine.steps[4].actionCues).toBeDefined();
    expect(routine.steps[4].targetZones.some((zone) => zone.visualCue === "lip_center_out")).toBe(true);
  });

  it("does not apply LLM copy to a module the model marked unsupported", () => {
    const routine = compileInspirationRoutine({
      schemaVersion: "1.0",
      source: {
        platform: "xiaohongshu",
        title: "只有唇妆证据",
        canonicalUrl: "https://www.xiaohongshu.com/explore/demo",
        extractedAt: "2026-08-13T00:00:00.000Z",
        methods: ["user_text", "llm"]
      },
      topics: [{ id: "lip", label: "唇妆", evidence: "薄涂口红", confidence: 0.9, evidenceIds: ["user-text"] }],
      ocr: [],
      llm: { requested: true, used: true },
      llmPlan: {
        title: "唇妆灵感",
        summary: "根据明确证据生成。",
        modules: ["prep", "base", "brow", "blush", "lip"].map((slot) => ({
          slot: slot as "prep" | "base" | "brow" | "blush" | "lip",
          include: slot === "lip",
          title: slot === "lip" ? "柔和唇妆" : "不应采用的标题",
          instruction: slot === "lip" ? "从唇中向两侧薄涂。" : "不应采用的模型指导。",
          caption: "简短字幕",
          ttsText: "朗读文字",
          coachMessage: "鼓励文字",
          evidenceIds: slot === "lip" ? ["lip"] : [],
          capabilityIds: ["caption.show", "tts.speak", "session.userConfirm"]
        })),
        safetyNotes: [],
        uncertaintyNotes: []
      },
      warnings: []
    }, naturalGlowRoutine);
    expect(routine.steps[1].instruction).toContain("没有明确支持");
    expect(routine.steps[1].instruction).not.toContain("不应采用");
    expect(routine.steps[2].actionCues).toBeUndefined();
    expect(routine.steps[2].targetZones.every((zone) => zone.visualCue === undefined)).toBe(true);
    expect(routine.steps[4].title).toBe("柔和唇妆");
    expect(routine.steps[4].actionCues).toBeUndefined();
    expect(routine.steps[4].targetZones.every((zone) => zone.visualCue === undefined)).toBe(true);
  });

  it("fails closed for malformed import responses instead of crashing the page", () => {
    expect(() => validateInspirationAnalysis(null)).toThrow(/返回格式异常/);
    expect(() => validateInspirationAnalysis({
      schemaVersion: "1.0",
      source: {
        platform: "xiaohongshu",
        title: "测试",
        canonicalUrl: "javascript:alert(1)",
        extractedAt: "2026-08-30T00:00:00.000Z",
        methods: ["user_text"]
      },
      topics: [{ id: "brow", label: "眉妆", evidence: "自然眉", confidence: 0.8 }],
      ocr: [],
      warnings: []
    })).toThrow(/不安全/);
  });

  it("bounds valid import text and confidence before rendering it", () => {
    const result = validateInspirationAnalysis({
      schemaVersion: "1.0",
      source: {
        platform: "xiaohongshu",
        title: "  测试妆容  ",
        canonicalUrl: "urn:wujie:inspiration:abc123",
        extractedAt: "2026-08-30T00:00:00.000Z",
        methods: ["user_text", "user_text"],
        pageStatus: "unavailable"
      },
      topics: [{ id: "brow", label: "眉妆", evidence: "自然眉", confidence: 1.4, evidenceIds: ["user-text"] }],
      ocr: [{ label: "截图", origin: "user_screenshot", confidence: 120, excerpt: "眉毛" }],
      warnings: ["提示"]
    });
    expect(result.source.title).toBe("测试妆容");
    expect(result.source.methods).toEqual(["user_text"]);
    expect(result.topics[0].confidence).toBe(1);
    expect(result.ocr[0].confidence).toBe(100);
  });
});
