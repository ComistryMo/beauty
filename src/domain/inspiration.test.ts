import { describe, expect, it } from "vitest";

import { checkInspirationLink, compileInspirationRoutine, extractMakeupSignals } from "./inspiration";
import { naturalGlowRoutine, validateRoutine } from "./routine";

describe("inspiration import safety boundary", () => {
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
    expect(routine.source?.methods).toEqual(["public_text", "ocr"]);
  });
});
