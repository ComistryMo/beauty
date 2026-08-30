import { describe, expect, it } from "vitest";

import type { RoutineSpec } from "./types";
import { curatedRoutines, isRoutineApproved, naturalGlowRoutine, validateRoutine } from "./routine";

function cloneRoutine(): RoutineSpec {
  return structuredClone(naturalGlowRoutine);
}

describe("routine validation", () => {
  it("accepts the bundled six-step prototype schema", () => {
    expect(validateRoutine(naturalGlowRoutine)).toEqual([]);
    expect(naturalGlowRoutine.steps.map((step) => step.order)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(naturalGlowRoutine.steps[0].expertReview).not.toBe(naturalGlowRoutine.expertReview);
    expect(naturalGlowRoutine.steps[0].expertReview).not.toBe(naturalGlowRoutine.steps[1].expertReview);
  });

  it("offers three valid curated looks without inventing new tutorial capabilities", () => {
    expect(curatedRoutines).toHaveLength(3);
    expect(new Set(curatedRoutines.map((routine) => routine.id)).size).toBe(3);
    for (const routine of curatedRoutines) {
      expect(validateRoutine(routine)).toEqual([]);
      expect(routine.steps).toHaveLength(6);
      expect(routine.steps.flatMap((step) => step.capabilityIds).every((capability) => [
        "caption.show",
        "tts.speak",
        "face.targetZones",
        "hand.zoneObservation",
        "gesture.next",
        "session.userConfirm"
      ].includes(capability))).toBe(true);
    }
  });

  it("keeps visual motion cues short and aligned with their target-zone type", () => {
    const brow = naturalGlowRoutine.steps.find((step) => step.id === "brow")!;
    const blush = naturalGlowRoutine.steps.find((step) => step.id === "blush")!;
    const lip = naturalGlowRoutine.steps.find((step) => step.id === "lip")!;

    expect(brow.actionCues).toHaveLength(3);
    expect(brow.targetZones.every((zone) => zone.visualCue === "brow_sweep")).toBe(true);
    expect(blush.targetZones.every((zone) => zone.visualCue === "blush_blend")).toBe(true);
    expect(lip.targetZones.every((zone) => zone.visualCue === "lip_center_out")).toBe(true);
  });

  it("reports missing steps, duplicate IDs, discontinuous order, unsafe skip policy, and missing safety notes", () => {
    const routine = cloneRoutine();
    routine.steps.pop();
    routine.steps[1].id = routine.steps[0].id;
    routine.steps[1].order = 9;
    (routine.steps[2].completion as { allowSkip: boolean }).allowSkip = false;
    routine.steps[3].safetyNotes = [];

    const errors = validateRoutine(routine);

    expect(errors).toHaveLength(5);
    expect(errors.some((error) => error.includes("六个步骤"))).toBe(true);
    expect(errors.some((error) => error.includes("order"))).toBe(true);
    expect(errors.some((error) => error.includes("ID"))).toBe(true);
    expect(errors.some((error) => error.includes("跳过"))).toBe(true);
    expect(errors.some((error) => error.includes("安全"))).toBe(true);
  });

  it("rejects overly long action sequences and a visual cue on the wrong zone kind", () => {
    const routine = cloneRoutine();
    routine.steps[2].actionCues = ["一", "二", "三", "四"];
    routine.steps[2].targetZones[0].visualCue = "blush_blend";

    const errors = validateRoutine(routine);
    expect(errors.some((error) => error.includes("动作提示必须"))).toBe(true);
    expect(errors.some((error) => error.includes("区域类型不匹配"))).toBe(true);
  });
});

describe("expert-review gate", () => {
  it("keeps the current in-review content out of a formal demonstration", () => {
    expect(naturalGlowRoutine.expertReview.status).toBe("in_review");
    expect(isRoutineApproved(naturalGlowRoutine)).toBe(false);
  });

  it("requires approval both at routine level and for every step", () => {
    const routine = cloneRoutine();
    routine.expertReview.status = "approved";
    routine.steps.forEach((step) => {
      step.expertReview.status = "approved";
    });

    expect(isRoutineApproved(routine)).toBe(true);

    routine.steps[2].expertReview.status = "changes_required";
    expect(isRoutineApproved(routine)).toBe(false);

    routine.steps[2].expertReview.status = "approved";
    routine.expertReview.status = "in_review";
    expect(isRoutineApproved(routine)).toBe(false);
  });
});
