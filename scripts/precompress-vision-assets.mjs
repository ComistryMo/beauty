import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

const targets = [
  "dist/assets/mediapipe/vision_wasm_internal.wasm",
  "dist/assets/mediapipe/vision_wasm_nosimd_internal.wasm",
  "dist/assets/models/face_landmarker.task",
  "dist/assets/models/hand_landmarker.task"
];

for (const target of targets) {
  if (!existsSync(target)) throw new Error(`Missing production vision asset: ${target}`);
  const output = `${target}.gz`;
  await pipeline(createReadStream(target), createGzip({ level: 6 }), createWriteStream(output));
  const [sourceStats, outputStats] = await Promise.all([stat(target), stat(output)]);
  const savedPercent = Math.round((1 - outputStats.size / sourceStats.size) * 100);
  console.log(`[OK] ${output}: ${outputStats.size} bytes (${savedPercent}% smaller)`);
}
