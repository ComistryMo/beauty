import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateFixedSpeech } from "./generate-fixed-tts.mjs";

const temporaryDirectories = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("fixed MiniMax speech generator", () => {
  it("generates a persona once, then performs zero provider calls when all hashes still match", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "wujie-fixed-speech-"));
    temporaryDirectories.push(outputRoot);
    const synthesize = vi.fn(async (_text, personaId) => ({ audio: Buffer.from(`ID3-${personaId}-generated-audio`) }));
    const logger = { log: vi.fn() };

    const first = await generateFixedSpeech({ outputRoot, personaIds: ["gentle"], apiKey: "test-key", synthesize, logger });
    expect(first.assets).toHaveLength(6);
    expect(synthesize).toHaveBeenCalledTimes(6);

    synthesize.mockClear();
    const second = await generateFixedSpeech({ outputRoot, personaIds: ["gentle"], apiKey: "test-key", synthesize, logger });
    expect(second.assets).toHaveLength(6);
    expect(synthesize).not.toHaveBeenCalled();
    expect(logger.log.mock.calls.filter(([message]) => String(message).startsWith("[SKIP]"))).toHaveLength(6);
  });

  it("regenerates only the corrupted clip and preserves completed manifest entries", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "wujie-fixed-speech-corrupt-"));
    temporaryDirectories.push(outputRoot);
    const firstSynth = vi.fn(async (_text, personaId) => ({ audio: Buffer.from(`ID3-${personaId}-generated-audio`) }));
    const first = await generateFixedSpeech({ outputRoot, personaIds: ["gentle"], apiKey: "test-key", synthesize: firstSynth, logger: { log() {} } });
    const corrupted = first.assets.find((asset) => asset.stepId === "base");
    writeFileSync(join(outputRoot, "gentle", corrupted.path.split("/").at(-1)), "corrupt");

    const repair = vi.fn(async () => ({ audio: Buffer.from("ID3-repaired-audio-content") }));
    const second = await generateFixedSpeech({ outputRoot, personaIds: ["gentle"], apiKey: "test-key", synthesize: repair, logger: { log() {} } });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(join(outputRoot, "manifest.json"), "utf8")).assets).toHaveLength(6);
    expect(second.assets.find((asset) => asset.stepId === "base").sha256).not.toBe(corrupted.sha256);
  });

  it("checkpoints each paid clip so a failed batch resumes without repeating completed calls", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "wujie-fixed-speech-resume-"));
    temporaryDirectories.push(outputRoot);
    let attempt = 0;
    const interrupted = vi.fn(async () => {
      attempt += 1;
      if (attempt === 3) throw new Error("provider interruption");
      return { audio: Buffer.from(`ID3-checkpoint-audio-${attempt}`) };
    });
    await expect(generateFixedSpeech({
      outputRoot,
      personaIds: ["gentle"],
      apiKey: "test-key",
      synthesize: interrupted,
      logger: { log() {} }
    })).rejects.toThrow("provider interruption");
    expect(JSON.parse(readFileSync(join(outputRoot, "manifest.json"), "utf8")).assets).toHaveLength(2);

    const resumed = vi.fn(async () => ({ audio: Buffer.from("ID3-resumed-audio-content") }));
    const completed = await generateFixedSpeech({
      outputRoot,
      personaIds: ["gentle"],
      apiKey: "test-key",
      synthesize: resumed,
      logger: { log() {} }
    });
    expect(completed.assets).toHaveLength(6);
    expect(resumed).toHaveBeenCalledTimes(4);
  });
});
