import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

const requiredVisionTargets = [
  "dist/assets/mediapipe/vision_wasm_internal.wasm",
  "dist/assets/mediapipe/vision_wasm_nosimd_internal.wasm",
  "dist/assets/models/face_landmarker.task",
  "dist/assets/models/hand_landmarker.task"
];
const staticExtensions = new Set([".css", ".html", ".js", ".json", ".svg"]);

async function collectStaticTargets(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const output = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await collectStaticTargets(path));
    else if (!entry.name.endsWith(".gz") && staticExtensions.has(extname(entry.name).toLowerCase())) {
      const details = await stat(path);
      if (details.size > 1_024) output.push(path);
    }
  }
  return output;
}

for (const target of requiredVisionTargets) {
  if (!existsSync(target)) throw new Error(`Missing production vision asset: ${target}`);
}

const staticTargets = await collectStaticTargets("dist");
const targets = [...new Set([...requiredVisionTargets, ...staticTargets])];
let sourceBytes = 0;
let compressedBytes = 0;

for (const target of targets) {
  const output = `${target}.gz`;
  await pipeline(createReadStream(target), createGzip({ level: 6 }), createWriteStream(output));
  const [sourceStats, outputStats] = await Promise.all([stat(target), stat(output)]);
  sourceBytes += sourceStats.size;
  compressedBytes += outputStats.size;
  const savedPercent = Math.round((1 - outputStats.size / sourceStats.size) * 100);
  if (requiredVisionTargets.includes(target)) {
    console.log(`[OK] ${output}: ${outputStats.size} bytes (${savedPercent}% smaller)`);
  }
}

console.log(
  `[OK] Precompressed ${targets.length} release assets: ${compressedBytes} / ${sourceBytes} bytes ` +
  `(${Math.round((1 - compressedBytes / sourceBytes) * 100)}% smaller).`
);
