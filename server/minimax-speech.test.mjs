import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMinimaxSpeechRequest,
  estimateBillableCharacters,
  getSpeechConfig,
  resetSpeechStateForTests,
  synthesizeDynamicSpeech
} from "./minimax-speech.mjs";

function providerResponse(audio = Buffer.from("ID3-demo-audio-content")) {
  return new Response(JSON.stringify({
    data: { audio: audio.toString("hex"), status: 2 },
    extra_info: { usage_characters: 24 },
    trace_id: "trace-test",
    base_resp: { status_code: 0, status_msg: "success" }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function input(suffix = "one") {
  return {
    routineId: `inspiration-${suffix}`,
    routineVersion: "demo-1",
    stepId: "base",
    text: `少量多次完成这一步，${suffix}。`,
    persona: "gentle"
  };
}

beforeEach(() => resetSpeechStateForTests());

describe("MiniMax speech boundary", () => {
  it("rejects malformed dynamic request envelopes before checking the provider key", async () => {
    const fetchMock = vi.fn();
    await expect(synthesizeDynamicSpeech(null, { apiKey: "test-key", fetchImpl: fetchMock }))
      .rejects.toMatchObject({ code: "INVALID_SPEECH_REQUEST", status: 422 });
    await expect(synthesizeDynamicSpeech({ routineId: "inspiration-demo", routineVersion: "bad version", stepId: "base", text: "文字", persona: "gentle" }, { apiKey: "test-key", fetchImpl: fetchMock }))
      .rejects.toMatchObject({ code: "INVALID_SPEECH_REQUEST", status: 422 });
    await expect(synthesizeDynamicSpeech({ routineId: "inspiration-demo", routineVersion: "demo-1", stepId: "base", text: { malicious: true }, persona: "gentle" }, { apiKey: "test-key", fetchImpl: fetchMock }))
      .rejects.toMatchObject({ code: "INVALID_SPEECH_REQUEST", status: 422 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps only controlled personas to a non-streaming low-cost speech request", () => {
    expect(buildMinimaxSpeechRequest("慢慢完成这一步。", "gentle", { model: "speech-2.8-turbo" })).toMatchObject({
      model: "speech-2.8-turbo",
      stream: false,
      voice_setting: {
        voice_id: "Chinese (Mandarin)_Gentle_Senior",
        speed: 0.94,
        pitch: 0,
        emotion: "calm"
      },
      audio_setting: { format: "mp3", channel: 1 },
      output_format: "hex"
    });
    expect(() => buildMinimaxSpeechRequest("文字", "unknown")).toThrow("不支持的 AI 语音风格");
    expect(buildMinimaxSpeechRequest("慢慢来<#9#>(laughs)，继续。", "gentle").text).toBe("慢慢来，继续。");
    expect(estimateBillableCharacters("妆A。" )).toBe(4);
  });

  it("never calls MiniMax at runtime for the fixed built-in routine", async () => {
    const fetchMock = vi.fn();
    await expect(synthesizeDynamicSpeech({
      ...input(),
      routineId: "silver-natural-glow"
    }, { apiKey: "test-key", fetchImpl: fetchMock })).rejects.toMatchObject({ code: "FIXED_ASSET_REQUIRED", status: 409 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not start a provider call for an already-cancelled request", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    await expect(synthesizeDynamicSpeech(input("cancelled"), {
      apiKey: "cancelled-key",
      fetchImpl: fetchMock,
      signal: controller.signal
    })).rejects.toMatchObject({ code: "REQUEST_ABORTED", status: 499 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caches duplicate dynamic text and does not expose the API key", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      expect(init.headers.authorization).toBe("Bearer secret-test-key");
      expect(init.body).not.toContain("secret-test-key");
      return providerResponse();
    });
    const first = await synthesizeDynamicSpeech(input("cache"), { apiKey: "secret-test-key", fetchImpl: fetchMock });
    const second = await synthesizeDynamicSpeech(input("cache"), { apiKey: "secret-test-key", fetchImpl: fetchMock });
    expect(first).toMatchObject({ cacheHit: false, sharedRequest: false, contentType: "audio/mpeg" });
    expect(second).toMatchObject({ cacheHit: true, sharedRequest: false });
    expect(first.audio.equals(second.audio)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent synthesis", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn(async () => {
      await gate;
      return providerResponse();
    });
    const first = synthesizeDynamicSpeech(input("shared"), { apiKey: "shared-key", fetchImpl: fetchMock });
    const second = synthesizeDynamicSpeech(input("shared"), { apiKey: "shared-key", fetchImpl: fetchMock });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    release();
    const results = await Promise.all([first, second]);
    expect(results.map((result) => result.sharedRequest)).toEqual([false, true]);
  });

  it("keeps a shared provider request alive when one consumer aborts", async () => {
    let release;
    let providerSignal;
    const gate = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn(async (_url, init) => {
      providerSignal = init.signal;
      await gate;
      return providerResponse();
    });
    const firstController = new AbortController();
    const first = synthesizeDynamicSpeech(input("shared-abort"), {
      apiKey: "shared-abort-key",
      fetchImpl: fetchMock,
      signal: firstController.signal
    });
    const second = synthesizeDynamicSpeech(input("shared-abort"), {
      apiKey: "shared-abort-key",
      fetchImpl: fetchMock
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    firstController.abort();

    await expect(first).rejects.toMatchObject({ code: "REQUEST_ABORTED", status: 499 });
    expect(providerSignal?.aborted).toBe(false);
    release();
    await expect(second).resolves.toMatchObject({ sharedRequest: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("enforces both character budget and provider response validation", async () => {
    const fetchMock = vi.fn(async () => providerResponse());
    await expect(synthesizeDynamicSpeech(input("budget"), {
      apiKey: "budget-key",
      fetchImpl: fetchMock,
      maxBillableCharactersPerHour: 1
    })).rejects.toMatchObject({ code: "TTS_BUDGET_EXCEEDED", status: 429 });
    expect(fetchMock).not.toHaveBeenCalled();

    const invalidFetch = vi.fn(async () => new Response(JSON.stringify({
      data: { audio: "not-hex", status: 2 },
      base_resp: { status_code: 0, status_msg: "success" }
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await expect(synthesizeDynamicSpeech(input("bad-audio"), {
      apiKey: "another-key",
      fetchImpl: invalidFetch
    })).rejects.toMatchObject({ code: "TTS_AUDIO_INVALID", status: 502 });
  });

  it("turns provider network failures into a bounded fallback error", async () => {
    await expect(synthesizeDynamicSpeech(input("timeout"), {
      apiKey: "timeout-key",
      fetchImpl: vi.fn(async () => { throw new Error("network down"); })
    })).rejects.toMatchObject({ code: "TTS_PROVIDER_TIMEOUT", status: 504 });
  });

  it("does not expose voice IDs or malformed manifest entries in public config", () => {
    const staticRoot = mkdtempSync(join(tmpdir(), "wujie-speech-config-"));
    try {
      const manifestDirectory = join(staticRoot, "assets", "audio", "minimax");
      mkdirSync(manifestDirectory, { recursive: true });
      writeFileSync(join(manifestDirectory, "manifest.json"), JSON.stringify({
        schemaVersion: "1.0",
        routineId: "silver-natural-glow",
        routineVersion: "0.1.0-prototype",
        assets: [{
          persona: "gentle",
          stepId: "prepare",
          textHash: "invalid",
          path: "/assets/audio/minimax/gentle/../../secret.mp3",
          voiceId: "must-not-leak"
        }]
      }));
      const config = getSpeechConfig({ staticRoot });
      expect(config.personas.every((persona) => !("voiceId" in persona))).toBe(true);
      expect(config.fixedRoutine.routineId).toBe("silver-natural-glow");
      expect(config.fixedRoutine.assets).toEqual([]);
    } finally {
      rmSync(staticRoot, { recursive: true, force: true });
    }
  });
});
