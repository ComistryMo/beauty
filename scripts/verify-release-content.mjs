import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import process from "node:process";

const projectRoot = resolve(import.meta.dirname, "..");
const routinePath = resolve(projectRoot, "src/domain/routine.ts");
const speechPath = resolve(projectRoot, "src/domain/fixed-speech.json");

const [routineSource, fixedSpeechSource] = await Promise.all([
  readFile(routinePath, "utf8"),
  readFile(speechPath, "utf8")
]);
const fixedSpeech = JSON.parse(fixedSpeechSource);
const selfContainedSource = routineSource.replace(
  /import fixedSpeech from "\.\/fixed-speech\.json";/,
  `const fixedSpeech = ${JSON.stringify(fixedSpeech)};`
);

if (selfContainedSource === routineSource) {
  throw new Error("Release gate could not inline fixed-speech.json; routine module structure changed.");
}

const outputText = stripTypeScriptTypes(selfContainedSource, { mode: "transform" });
const routineModule = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const routines = routineModule.allRoutines;

if (!Array.isArray(routines) || routines.length === 0) {
  throw new Error("Release gate could not load any routines.");
}

function reviewIssues(review) {
  const issues = [];
  if (review?.status !== "approved") issues.push(`status=${review?.status ?? "missing"}`);
  if (typeof review?.reviewerRole !== "string" || !review.reviewerRole.trim()) issues.push("missing reviewer");
  else if (review.reviewerRole.includes("待邀请")) issues.push(`placeholder reviewer=${review.reviewerRole}`);
  if (typeof review?.reviewedAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(review.reviewedAt)) {
    issues.push(`invalid date=${review?.reviewedAt ?? "missing"}`);
  }
  return issues;
}

const failures = [];
for (const routine of routines) {
  const routineLabel = routine?.title ?? routine?.id ?? "unnamed routine";
  const routineReviewIssues = reviewIssues(routine?.expertReview);
  if (routineReviewIssues.length > 0) {
    failures.push(`${routineLabel} / tutorial: ${routineReviewIssues.join(", ")}`);
  }
  if (!Array.isArray(routine?.steps) || routine.steps.length !== 6) {
    failures.push(`${routineLabel} / steps: expected exactly 6 steps`);
    continue;
  }
  const invalidSteps = [];
  for (const [index, step] of routine.steps.entries()) {
    const stepReviewIssues = reviewIssues(step?.expertReview);
    if (stepReviewIssues.length > 0) {
      invalidSteps.push(`step ${index + 1} ${step?.title ?? step?.id ?? "unnamed"} (${stepReviewIssues.join(", ")})`);
    }
  }
  if (invalidSteps.length > 0) failures.push(`${routineLabel} / steps: ${invalidSteps.join("; ")}`);
  const validationErrors = routineModule.validateRoutine?.(routine) ?? ["validateRoutine export is missing"];
  for (const error of validationErrors) failures.push(`${routineLabel} / contract: ${error}`);
}

if (failures.length > 0) {
  console.error("[BLOCKED] Formal release contains unsigned or invalid tutorial content:");
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  console.error("Keep using normal build/share commands for LAB testing. Do not change approval fields until the professional review is actually signed.");
  process.exit(1);
}

console.log(`[OK] ${routines.length} routines passed signed expert-content release verification.`);
