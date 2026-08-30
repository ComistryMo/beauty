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
    await expect(createMinimaxTutorialPlan(fixture("invalid-capability"), { apiKey: "invalid-capability-key", fetchImpl: fetchMock }))
      .rejects.toThrow("unsupported capability");
  });

  it("deduplicates identical requests that arrive before the first response finishes", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn(async () => {
      await gate;
      return new Response(JSON.stringify({
        status: "completed",
        output: [{ type: "function_call", name: "compile_makeup_tutorial", arguments: JSON.stringify(validArguments()) }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const input = fixture("concurrent-deduplication");
    const first = createMinimaxTutorialPlan(input, { apiKey: "concurrent-key", fetchImpl: fetchMock });
    const second = createMinimaxTutorialPlan(input, { apiKey: "concurrent-key", fetchImpl: fetchMock });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.used).toBe(true);
    expect(firstResult.sharedRequest).toBeUndefined();
    expect(secondResult).toMatchObject({ used: true, sharedRequest: true });
  });

  it("falls back without a provider request after the per-key hourly test budget is exhausted", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "function_call", name: "compile_makeup_tutorial", arguments: JSON.stringify(validArguments()) }]
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const options = { apiKey: "budget-key", fetchImpl: fetchMock, maxCallsPerHour: 1 };
    const first = await createMinimaxTutorialPlan(fixture("budget-first"), options);
    const second = await createMinimaxTutorialPlan(fixture("budget-second"), options);
    expect(first.used).toBe(true);
    expect(second).toEqual({ used: false, reason: "MiniMax 测试额度已达到每小时 1 次上限。" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects prohibited claims hidden in safety and uncertainty notes", async () => {
    const raw = validArguments();
    raw.uncertainty_notes = ["可以百分百完美复刻原妆容。"];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "function_call", name: "compile_makeup_tutorial", arguments: JSON.stringify(raw) }]
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await expect(createMinimaxTutorialPlan(fixture("unsafe-notes"), { apiKey: "unsafe-notes-key", fetchImpl: fetchMock }))
      .rejects.toThrow("notes failed safety validation");
  });

  it("does not call the provider when no key is configured", async () => {
    const fetchMock = vi.fn();
    const result = await createMinimaxTutorialPlan(fixture("no-key"), { apiKey: "", fetchImpl: fetchMock });
    expect(result).toEqual({ used: false, reason: "MINIMAX_API_KEY 未配置。" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("propagates cancellation to the paid provider request", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    }));
    const pending = createMinimaxTutorialPlan(fixture("cancel-provider"), {
      apiKey: "cancel-provider-key",
      fetchImpl: fetchMock,
      signal: controller.signal
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort(new Error("user cancelled"));
    await expect(pending).rejects.toThrow("user cancelled");
  });

  it("keeps a shared provider request alive while another consumer is waiting", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn(async () => {
      await gate;
      return new Response(JSON.stringify({
        status: "completed",
        output: [{ type: "function_call", name: "compile_makeup_tutorial", arguments: JSON.stringify(validArguments()) }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const firstController = new AbortController();
    const input = fixture("one-consumer-cancels");
    const first = createMinimaxTutorialPlan(input, {
      apiKey: "shared-cancel-key",
      fetchImpl: fetchMock,
      signal: firstController.signal
    });
    const second = createMinimaxTutorialPlan(input, {
      apiKey: "shared-cancel-key",
      fetchImpl: fetchMock
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    firstController.abort(new Error("first consumer left"));
    await expect(first).rejects.toThrow("first consumer left");
    release();
    await expect(second).resolves.toMatchObject({ used: true, sharedRequest: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
