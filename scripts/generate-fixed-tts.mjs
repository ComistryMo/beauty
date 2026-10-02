import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SPEECH_PERSONAS,
  buildMinimaxSpeechRequest,
  fixedSpeechSource,
  speechTextHash,
  synthesizeFixedSpeechForGeneration
} from "../server/minimax-speech.mjs";

const modulePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(modulePath), "..");
const RENAME_RETRY_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

function renameWithWindowsRetry(source, target) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      if (attempt >= 5 || !RENAME_RETRY_CODES.has(error?.code)) throw error;
      // Virus scanners and file indexers can briefly retain a handle after a
      // write on Windows. Keep the atomic temp-file replacement, but retry for
      // at most 620 ms instead of losing an already-paid generation batch.
      const delayMs = 20 * (2 ** attempt);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function generateFixedSpeech(options = {}) {
  const fixed = fixedSpeechSource();
  const outputRoot = resolve(options.outputRoot ?? resolve(projectRoot, "public/assets/audio/minimax"));
  const manifestPath = resolve(outputRoot, "manifest.json");
  const personaIds = options.personaIds ?? Object.keys(SPEECH_PERSONAS);
  const apiKey = options.apiKey ?? process.env.MINIMAX_API_KEY;
  const synthesize = options.synthesize ?? ((text, personaId) => synthesizeFixedSpeechForGeneration(text, personaId, { apiKey }));
  const logger = options.logger ?? console;

  if (personaIds.some((id) => !SPEECH_PERSONAS[id])) {
    throw new Error(`Unknown persona. Use one of: ${Object.keys(SPEECH_PERSONAS).join(", ")}`);
  }
  if (!apiKey && !options.synthesize) throw new Error("MINIMAX_API_KEY is required. Use npm run speech:generate.");

  mkdirSync(outputRoot, { recursive: true });
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    manifest = { schemaVersion: "1.0", generatedAt: null, model: null, routineId: fixed.routineId, routineVersion: fixed.routineVersion, assets: [] };
  }
  if (manifest.routineId !== fixed.routineId || manifest.routineVersion !== fixed.routineVersion || !Array.isArray(manifest.assets)) manifest.assets = [];
  const effectiveModel = buildMinimaxSpeechRequest(Object.values(fixed.steps)[0], "gentle").model;

  const saveManifest = () => {
    manifest = {
      schemaVersion: "1.0",
      generatedAt: new Date().toISOString(),
      model: effectiveModel,
      routineId: fixed.routineId,
      routineVersion: fixed.routineVersion,
      assets: manifest.assets.sort((a, b) => `${a.persona}/${a.stepId}`.localeCompare(`${b.persona}/${b.stepId}`))
    };
    const temporaryManifest = `${manifestPath}.tmp`;
    writeFileSync(temporaryManifest, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "w" });
    renameWithWindowsRetry(temporaryManifest, manifestPath);
  };

  for (const personaId of personaIds) {
    for (const [stepId, text] of Object.entries(fixed.steps)) {
      const body = buildMinimaxSpeechRequest(text, personaId);
      const requestHash = hash(JSON.stringify(body)).slice(0, 16);
      const fileName = `${stepId}-${requestHash}.mp3`;
      const relativePath = `/assets/audio/minimax/${personaId}/${fileName}`;
      const targetPath = resolve(outputRoot, personaId, fileName);
      mkdirSync(dirname(targetPath), { recursive: true });
      const existing = manifest.assets.find((asset) => asset.persona === personaId && asset.stepId === stepId && asset.requestHash === requestHash);
      if (existing && existsSync(targetPath) && hash(readFileSync(targetPath)) === existing.sha256) {
        logger.log(`[SKIP] ${personaId}/${stepId} already generated and verified`);
        continue;
      }

      const result = await synthesize(text, personaId);
      if (!Buffer.isBuffer(result?.audio) || result.audio.length < 16) throw new Error(`Invalid generated audio for ${personaId}/${stepId}`);
      const audioHash = hash(result.audio);
      const temporary = `${targetPath}.tmp`;
      writeFileSync(temporary, result.audio, { flag: "w" });
      renameWithWindowsRetry(temporary, targetPath);
      manifest.assets = manifest.assets.filter((asset) => !(asset.persona === personaId && asset.stepId === stepId));
      manifest.assets.push({
        persona: personaId,
        stepId,
        textHash: speechTextHash(text),
        requestHash,
        path: relativePath,
        bytes: result.audio.length,
        sha256: audioHash,
        model: body.model,
        voiceId: body.voice_setting.voice_id
      });
      // Persist after every paid result. A retry skips verified clips even if
      // a later provider call or the process itself fails.
      saveManifest();
      logger.log(`[OK] ${personaId}/${stepId} (${result.audio.length} bytes)`);
    }
  }

  saveManifest();
  logger.log(`Manifest updated: ${manifestPath}`);
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(modulePath)) {
  const requestedPersona = process.argv.find((argument) => argument.startsWith("--persona="))?.split("=")[1];
  await generateFixedSpeech({ personaIds: requestedPersona ? [requestedPersona] : undefined });
}
