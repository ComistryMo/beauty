import { describe, expect, it } from "vitest";

import type { RoutineSpec } from "./types";
import { allRoutines, curatedRoutines, isRoutineApproved, naturalGlowRoutine, validateRoutine } from "./routine";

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

  it("keeps all six built-in routines inside the implemented six-step capability contract", () => {
    const implementedCapabilities = new Set([
      "caption.show",
      "tts.speak",
      "face.targetZones",
      "hand.zoneObservation",
      "gesture.next",
      "session.userConfirm"
    ]);
    const implementedPhases = naturalGlowRoutine.steps.map((step) => step.phase);

    expect(allRoutines).toHaveLength(6);
    expect(new Set(allRoutines.map((routine) => routine.id)).size).toBe(6);
    for (const routine of allRoutines) {
      expect(validateRoutine(routine), routine.id).toEqual([]);
      expect(routine.expertReview.status, routine.id).toBe("in_review");
      expect(routine.steps.map((step) => step.phase), routine.id).toEqual(implementedPhases);
      expect(routine.steps.every((step) => step.expertReview.status === "in_review"), routine.id).toBe(true);
      expect(
        routine.steps.flatMap((step) => step.capabilityIds).every((capability) => implementedCapabilities.has(capability)),
        routine.id
      ).toBe(true);
    }
  });

  it("does not let a customized step fall back to the natural-look speech", () => {
    const naturalSteps = new Map(naturalGlowRoutine.steps.map((step) => [step.phase, step]));

    for (const routine of allRoutines.slice(1)) {
      for (const step of routine.steps) {
        const naturalStep = naturalSteps.get(step.phase)!;
        const hasCustomizedGuidance =
          step.title !== naturalStep.title ||
          step.instruction !== naturalStep.instruction ||
          step.caption !== naturalStep.caption ||
          step.coachMessage !== naturalStep.coachMessage ||
          JSON.stringify(step.actionCues ?? []) !== JSON.stringify(naturalStep.actionCues ?? []);
        if (!hasCustomizedGuidance) continue;

        expect(step.ttsText, `${routine.id}:${step.phase}`).not.toBe(naturalStep.ttsText);
        expect(step.ttsText, `${routine.id}:${step.phase}`).toContain(step.title);
      }
    }
  });

  it("keeps each routine's required items aligned with the written steps", () => {
    const expectedItems: Record<string, string[]> = {
      "silver-natural-glow": ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品", "纸巾"],
      "clear-commute-v1": ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品", "纸巾"],
      "soft-date-v1": ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品或唇蜜"],
      "glass-skin-v1": ["日常保湿产品", "个人常用底妆", "眉粉或眉笔", "膏状腮红", "个人唇部产品或唇蜜"],
      "smoky-party-v1": ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "低饱和唇部产品"],
      "creative-cosplay-v1": ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品"]
    };

    for (const routine of allRoutines) {
      expect(routine.requiredItems, routine.id).toEqual(expectedItems[routine.id]);
    }
  });

  it("labels experimental looks honestly instead of promising unsupported eye or character rendering", () => {
    const nightRoutine = allRoutines.find((routine) => routine.id === "smoky-party-v1")!;
    const characterRoutine = allRoutines.find((routine) => routine.id === "creative-cosplay-v1")!;

    expect(nightRoutine.title).toBe("夜间氛围基础妆（LAB）");
    expect(nightRoutine.description).toContain("实验版不包含眼影、眼线或烟熏眼妆指导");
    expect(characterRoutine.title).toBe("角色氛围基础妆（LAB）");
    expect(characterRoutine.description).toContain("实验版不包含眼妆、面部彩绘或角色妆面还原");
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

  it("rejects blank or duplicated required items", () => {
    const routine = cloneRoutine();
    routine.requiredItems = ["", "纸巾", "纸巾"];

    const errors = validateRoutine(routine);

    expect(errors.some((error) => error.includes("非空的所需用品"))).toBe(true);
    expect(errors.some((error) => error.includes("所需用品不能重复"))).toBe(true);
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
