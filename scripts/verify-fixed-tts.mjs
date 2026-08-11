import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SPEECH_PERSONAS, fixedSpeechSource, readFixedSpeechManifest, speechTextHash } from "../server/minimax-speech.mjs";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const publicRoot = resolve(projectRoot, "public");
const fixed = fixedSpeechSource();
const manifest = readFixedSpeechManifest();
const errors = [];
const stepIds = Object.keys(fixed.steps);

if (manifest.routineId !== fixed.routineId || manifest.routineVersion !== fixed.routineVersion) {
  errors.push("manifest routine ID/version does not match fixed-speech.json");
}

for (const asset of manifest.assets) {
  if (!SPEECH_PERSONAS[asset.persona]) errors.push(`unknown persona: ${asset.persona}`);
  if (!stepIds.includes(asset.stepId)) errors.push(`unknown step: ${asset.stepId}`);
  if (asset.textHash !== speechTextHash(fixed.steps[asset.stepId] ?? "")) errors.push(`stale text hash: ${asset.persona}/${asset.stepId}`);
  if (typeof asset.path !== "string" || !asset.path.startsWith("/assets/audio/minimax/")) {
    errors.push(`unsafe asset path: ${asset.path}`);
    continue;
  }
  const file = resolve(publicRoot, asset.path.replace(/^\/+/, ""));
  if (!file.startsWith(`${publicRoot}${sep}`) || !existsSync(file)) {
    errors.push(`missing asset: ${asset.path}`);
    continue;
  }
  const bytes = statSync(file).size;
  const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (bytes !== asset.bytes) errors.push(`size mismatch: ${asset.path}`);
  if (hash !== asset.sha256) errors.push(`hash mismatch: ${asset.path}`);
}

for (const persona of Object.keys(SPEECH_PERSONAS)) {
  const count = manifest.assets.filter((asset) => asset.persona === persona).length;
  if (count !== 0 && count !== stepIds.length) errors.push(`${persona} is incomplete: ${count}/${stepIds.length}`);
}

if (errors.length) {
  for (const error of errors) console.error(`[FAIL] ${error}`);
  process.exit(1);
}
if (!manifest.assets.length) {
  console.log("[OK] No fixed MiniMax audio has been generated; the app will use device speech/captions without runtime generation.");
} else {
  console.log(`[OK] ${manifest.assets.length} fixed MiniMax audio assets passed hash and source-text verification.`);
}
