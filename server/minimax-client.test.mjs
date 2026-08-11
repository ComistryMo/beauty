import { describe, expect, it, vi } from "vitest";
import { createMinimaxTutorialPlan } from "./minimax-client.mjs";

function fixture(suffix = "") {
  return {
    title: `清透通勤妆${suffix}`,
    publicText: "轻薄底妆，自然眉，少量腮红，薄涂口红。",
    topics: [{ id: "base", label: "底妆", evidence: "轻薄底妆", confidence: 0.9 }],
    ocr: [],
    image: { buffer: Buffer.from("small-image"), type: "image/jpeg" }
  };
}

function validArguments() {
  const modules = ["prep", "base", "brow", "blush", "lip"].map((slot) => ({
    slot,
    include: true,
    title: `${slot} 步骤`,
    instruction: "少量多次，按自己的节奏完成；如有不适立即停止。",
    caption: "少量多次，保持舒适。",
    tts_text: "我们慢慢完成这一步，觉得舒服就可以继续。",
    coach_message: "不用着急，你可以随时暂停。",
    evidence_ids: ["base"],
    capability_ids: slot === "brow" || slot === "blush" || slot === "lip"
      ? ["caption.show", "tts.speak", "face.targetZones", "hand.zoneObservation", "gesture.next", "session.userConfirm"]
      : ["caption.show", "tts.speak", "gesture.next", "session.userConfirm"]
  }));
  return { title: "清透通勤妆", summary: "从公开证据整理的教程草稿。", modules, safety_notes: ["不适时停止。"], uncertainty_notes: [] };
}

describe("MiniMax constrained tutorial planner", () => {
  it("uses one low-detail M3 request with reasoning disabled and caches duplicates", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const request = JSON.parse(init.body);
      expect(request.model).toBe("MiniMax-M3");
      expect(request.reasoning).toEqual({ effort: "none" });
      expect(request.service_tier).toBe("standard");
      expect(request.max_output_tokens).toBe(1400);
      expect(request.input[0].content.filter((part) => part.type === "input_image")).toHaveLength(1);
      expect(request.input[0].content.find((part) => part.type === "input_image").image_url.detail).toBe("low");
      return new Response(JSON.stringify({
        status: "completed",
        output: [{ type: "function_call", name: "compile_makeup_tutorial", arguments: JSON.stringify(validArguments()) }],
        usage: { input_tokens: 210, output_tokens: 330, total_tokens: 540 }
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const input = fixture("cache-test");
    const first = await createMinimaxTutorialPlan(input, { apiKey: "test-key", fetchImpl: fetchMock });
    const second = await createMinimaxTutorialPlan(input, { apiKey: "test-key", fetchImpl: fetchMock });
    expect(first).toMatchObject({ used: true, cacheHit: false, reasoning: "none", imageIncluded: true });
    expect(second).toMatchObject({ used: true, cacheHit: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses capabilities outside the slot authorization", async () => {
    const raw = validArguments();
    raw.modules[0].capability_ids.push("face.targetZones");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "function_call", name: "compile_makeup_tutorial", arguments: JSON.stringify(raw) }]
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await expect(createMinimaxTutorialPlan(fixture("invalid-capability"), { apiKey: "test-key", fetchImpl: fetchMock }))
      .rejects.toThrow("unsupported capability");
  });

  it("does not call the provider when no key is configured", async () => {
    const fetchMock = vi.fn();
    const result = await createMinimaxTutorialPlan(fixture("no-key"), { apiKey: "", fetchImpl: fetchMock });
    expect(result).toEqual({ used: false, reason: "MINIMAX_API_KEY 未配置。" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
