import { describe, expect, it, vi } from "vitest";

import type { SessionAction } from "./session";
import { createInitialSession, createSessionId, sessionReducer } from "./session";

function reduce(actions: SessionAction[]) {
  return actions.reduce(sessionReducer, createInitialSession());
}

describe("session state machine", () => {
  it("creates a non-security session ID when randomUUID is unavailable", () => {
    vi.stubGlobal("crypto", {});
    expect(createSessionId()).toMatch(/^session-[a-z0-9]+-[a-z0-9]+$/);
  });

  it("starts in privacy-first, camera-off mode", () => {
    const state = createInitialSession("notice");

    expect(state).toMatchObject({
      phase: "consent",
      mode: "fallback",
      cameraStatus: "off",
      visionStatus: "idle",
      gestureEnabled: false,
      ttsEnabled: true,
      speechProvider: "local",
      speechPersona: "gentle",
      speechRate: 1,
      fontScale: "standard",
      qualityLevel: "preferred",
      notice: "notice"
    });
    expect(state.sessionId).toBeTruthy();
  });

  it("starts a companion-led tutorial at the first fallback step without changing preferences", () => {
    const preferences = reduce([
      { type: "SET_TTS", enabled: false },
      { type: "SET_RATE", rate: 1.25 },
      { type: "SET_GESTURE", enabled: true },
      { type: "SET_NOTICE", notice: "旧提示" },
      { type: "SET_ERROR", error: "旧错误" }
    ]);
    const configured = {
      ...preferences,
      phase: "review" as const,
      currentStepIndex: 5,
      cameraStatus: "ended" as const,
      visionStatus: "degraded" as const,
      qualityLevel: "static" as const
    };

    const started = sessionReducer(configured, { type: "START_COMPANION" });

    expect(started).toMatchObject({
      phase: "fallbackTutorial",
      mode: "fallback",
      currentStepIndex: 0,
      cameraStatus: "off",
      visionStatus: "idle",
      qualityLevel: "preferred",
      ttsEnabled: false,
      speechRate: 1.25,
      gestureEnabled: true
    });
    expect(started.notice).toBeUndefined();
    expect(started.error).toBeUndefined();
  });

  it("runs the camera happy path through precheck, guide, review, and completion", () => {
    const state = reduce([
      { type: "START_CAMERA", sessionId: "session-camera" },
      { type: "CAMERA_GRANTED" },
      { type: "VISION_FACE_READY" },
      { type: "ENTER_PRECHECK" },
      { type: "PRECHECK_CONTINUE" },
      { type: "START_ROUTINE" },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 0 },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 1 },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 2 },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 3 },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 4 }
    ]);

    expect(state).toMatchObject({
      sessionId: "session-camera",
      phase: "review",
      mode: "camera",
      currentStepIndex: 5,
      cameraStatus: "active",
      visionStatus: "face_ready"
    });

    const back = sessionReducer(state, { type: "PREVIOUS_STEP", expectedStepIndex: 5 });
    expect(back).toMatchObject({ phase: "guiding", currentStepIndex: 4 });

    const completed = sessionReducer(state, { type: "COMPLETE" });
    expect(completed).toMatchObject({ phase: "completed", cameraStatus: "ended", visionStatus: "idle" });
    expect(sessionReducer(completed, { type: "COMPLETE" })).toBe(completed);
  });

  it("ignores duplicate or stale next/previous actions instead of skipping steps", () => {
    const started = reduce([{ type: "START_COMPANION" }]);
    const nextFromZero = {
      type: "NEXT_STEP" as const,
      lastGuidedIndex: 4,
      expectedStepIndex: 0
    };
    const atOne = sessionReducer(started, nextFromZero);
    expect(atOne.currentStepIndex).toBe(1);
    expect(sessionReducer(atOne, nextFromZero)).toBe(atOne);

    const atTwo = sessionReducer(atOne, {
      type: "NEXT_STEP",
      lastGuidedIndex: 4,
      expectedStepIndex: 1
    });
    const backFromTwo = { type: "PREVIOUS_STEP" as const, expectedStepIndex: 2 };
    const backAtOne = sessionReducer(atTwo, backFromTwo);
    expect(backAtOne.currentStepIndex).toBe(1);
    expect(sessionReducer(backAtOne, backFromTwo)).toBe(backAtOne);

    const invalidExpected = sessionReducer(backAtOne, {
      type: "NEXT_STEP",
      lastGuidedIndex: 4,
      expectedStepIndex: Number.NaN
    });
    expect(invalidExpected).toBe(backAtOne);
  });

  it("uses a non-blocking static tutorial when camera or vision is unavailable", () => {
    const state = reduce([
      { type: "START_CAMERA", sessionId: "failed-session" },
      { type: "USE_FALLBACK", reason: "权限被拒绝" }
    ]);

    expect(state).toMatchObject({
      phase: "fallbackTutorial",
      mode: "fallback",
      currentStepIndex: 0,
      cameraStatus: "ended",
      visionStatus: "degraded",
      qualityLevel: "static",
      notice: "权限被拒绝"
    });
  });

  it("keeps an active mirror when local vision degrades", () => {
    const state = reduce([
      { type: "START_CAMERA", sessionId: "mirror-session" },
      { type: "CAMERA_GRANTED" },
      { type: "USE_MIRROR_FALLBACK", reason: "本地分析不可用" }
    ]);

    expect(state).toMatchObject({
      phase: "routineIntro",
      mode: "camera",
      cameraStatus: "active",
      visionStatus: "degraded",
      qualityLevel: "static",
      gestureEnabled: false,
      notice: "本地分析不可用"
    });

    const guiding = reduce([
      { type: "START_CAMERA", sessionId: "mirror-guiding" },
      { type: "CAMERA_GRANTED" },
      { type: "VISION_FACE_READY" },
      { type: "ENTER_PRECHECK" },
      { type: "PRECHECK_CONTINUE" },
      { type: "START_ROUTINE" },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 0 },
      { type: "USE_MIRROR_FALLBACK", reason: "性能降级" }
    ]);
    expect(guiding).toMatchObject({
      phase: "guiding",
      currentStepIndex: 1,
      mode: "camera",
      qualityLevel: "static",
      notice: "性能降级"
    });
  });

  it("returns to the fallback call tutorial and continues from the preserved step", () => {
    const camera = reduce([
      { type: "START_CAMERA", sessionId: "call-camera" },
      { type: "CAMERA_GRANTED" },
      { type: "VISION_FACE_READY" },
      { type: "ENTER_PRECHECK" },
      { type: "PRECHECK_CONTINUE" },
      { type: "START_ROUTINE" }
    ]);
    const atStepTwo = { ...camera, currentStepIndex: 2 };
    const returned = sessionReducer(atStepTwo, { type: "RETURN_TO_CALL", currentStepIndex: 2 });
    expect(returned).toMatchObject({
      phase: "fallbackTutorial",
      mode: "fallback",
      currentStepIndex: 2,
      cameraStatus: "ended",
      visionStatus: "idle",
      qualityLevel: "preferred"
    });
    const continued = sessionReducer(returned, {
      type: "NEXT_STEP",
      lastGuidedIndex: 4,
      expectedStepIndex: 2
    });
    expect(continued).toMatchObject({ phase: "fallbackTutorial", currentStepIndex: 3 });

    const returnedWithoutOverride = sessionReducer(camera, { type: "RETURN_TO_CALL" });
    expect(returnedWithoutOverride).toMatchObject({
      phase: "fallbackTutorial",
      currentStepIndex: camera.currentStepIndex
    });

    const review = { ...camera, phase: "review" as const, currentStepIndex: 5 };
    const returnedToReview = sessionReducer(review, {
      type: "RETURN_TO_CALL",
      currentStepIndex: 5,
      returnPhase: "review"
    });
    expect(returnedToReview).toMatchObject({
      phase: "review",
      mode: "fallback",
      currentStepIndex: 5
    });
  });

  it("carries a conversational step into camera mode and static fallback", () => {
    const consent = createInitialSession();
    const camera = sessionReducer(consent, {
      type: "START_CAMERA",
      sessionId: "call-step-two",
      initialStepIndex: 2
    });
    expect(camera.currentStepIndex).toBe(2);
    const fallback = sessionReducer(consent, {
      type: "USE_FALLBACK",
      currentStepIndex: 3,
      reason: "保留当前步骤"
    });
    expect(fallback.currentStepIndex).toBe(3);
    const started = sessionReducer(fallback, { type: "START_ROUTINE" });
    expect(started).toMatchObject({ phase: "guiding", currentStepIndex: 3 });

    expect(sessionReducer(camera, {
      type: "USE_FALLBACK",
      currentStepIndex: 2,
      returnPhase: "routineIntro"
    })).toMatchObject({ phase: "routineIntro", mode: "fallback", currentStepIndex: 2 });
    expect(sessionReducer(
      { ...camera, phase: "review", currentStepIndex: 5 },
      { type: "USE_FALLBACK", currentStepIndex: 5, returnPhase: "review" }
    )).toMatchObject({ phase: "review", mode: "fallback", currentStepIndex: 5 });
  });

  it("clamps malformed step indexes to the six-step routine contract", () => {
    expect(sessionReducer(createInitialSession(), {
      type: "START_CAMERA",
      sessionId: "too-large",
      initialStepIndex: 99
    }).currentStepIndex).toBe(5);
    expect(sessionReducer(createInitialSession(), {
      type: "USE_FALLBACK",
      currentStepIndex: -4
    }).currentStepIndex).toBe(0);

    const malformed = { ...createInitialSession(), phase: "guiding" as const, currentStepIndex: 999 };
    expect(sessionReducer(malformed, {
      type: "NEXT_STEP",
      lastGuidedIndex: Number.NaN,
      expectedStepIndex: 5
    })).toMatchObject({
      phase: "review",
      currentStepIndex: 5
    });
    expect(sessionReducer(
      { ...malformed, phase: "review" },
      { type: "PREVIOUS_STEP", expectedStepIndex: 5 }
    ).currentStepIndex).toBe(4);
    expect(sessionReducer(createInitialSession(), {
      type: "RETURN_TO_CALL",
      currentStepIndex: Number.POSITIVE_INFINITY
    }).currentStepIndex).toBe(0);
  });

  it("resumes an in-progress call after camera precheck or vision fallback", () => {
    const starting = sessionReducer(createInitialSession(), {
      type: "START_CAMERA",
      sessionId: "call-camera-resume",
      initialStepIndex: 2,
      returnPhase: "guiding"
    });
    expect(starting).toMatchObject({
      phase: "cameraStarting",
      currentStepIndex: 2,
      afterPrecheckPhase: "guiding"
    });

    const precheck = sessionReducer(starting, {
      type: "ENTER_PRECHECK",
      returnPhase: starting.afterPrecheckPhase
    });
    expect(sessionReducer(precheck, { type: "PRECHECK_CONTINUE" })).toMatchObject({
      phase: "guiding",
      currentStepIndex: 2
    });

    expect(sessionReducer(starting, {
      type: "USE_MIRROR_FALLBACK",
      reason: "分析资源不可用"
    })).toMatchObject({
      phase: "guiding",
      currentStepIndex: 2,
      mode: "camera",
      qualityLevel: "static"
    });
  });

  it("pauses and resumes only an active guidance step", () => {
    const consent = createInitialSession();
    expect(sessionReducer(consent, { type: "PAUSE" })).toBe(consent);

    const guiding = reduce([{ type: "START_ROUTINE" }]);
    const paused = sessionReducer(guiding, { type: "PAUSE" });
    expect(paused.phase).toBe("paused");
    expect(sessionReducer(paused, { type: "RESUME" }).phase).toBe("guiding");
  });

  it("keeps an explicit next-step action usable while paused", () => {
    const paused = sessionReducer(
      sessionReducer(reduce([{ type: "START_ROUTINE" }]), {
        type: "NEXT_STEP",
        lastGuidedIndex: 4,
        expectedStepIndex: 0
      }),
      { type: "PAUSE" }
    );
    const moved = sessionReducer(paused, {
      type: "NEXT_STEP",
      lastGuidedIndex: 4,
      expectedStepIndex: 1
    });
    expect(moved).toMatchObject({ phase: "paused", currentStepIndex: 2 });
    expect(sessionReducer(moved, { type: "RESUME" }).phase).toBe("guiding");
  });

  it("returns to the interrupted step only after a fresh precheck", () => {
    const guiding = reduce([
      { type: "START_CAMERA", sessionId: "recheck-session" },
      { type: "CAMERA_GRANTED" },
      { type: "VISION_FACE_READY" },
      { type: "ENTER_PRECHECK" },
      { type: "PRECHECK_CONTINUE" },
      { type: "START_ROUTINE" },
      { type: "NEXT_STEP", lastGuidedIndex: 4, expectedStepIndex: 0 }
    ]);
    const precheck = sessionReducer(guiding, {
      type: "REENTER_PRECHECK",
      returnPhase: "guiding",
      notice: "请重新确认画面"
    });

    expect(precheck).toMatchObject({
      phase: "precheck",
      currentStepIndex: 1,
      afterPrecheckPhase: "guiding",
      notice: "请重新确认画面"
    });
    expect(sessionReducer(precheck, { type: "PRECHECK_CONTINUE" })).toMatchObject({
      phase: "guiding",
      currentStepIndex: 1,
      afterPrecheckPhase: undefined
    });
  });

  it("restores the prior phase after cancelling exit", () => {
    const guiding = reduce([{ type: "START_ROUTINE" }]);
    const exiting = sessionReducer(guiding, { type: "REQUEST_EXIT" });

    expect(exiting).toMatchObject({ phase: "exiting", resumePhase: "guiding" });
    expect(sessionReducer(exiting, { type: "CANCEL_EXIT" })).toMatchObject({
      phase: "guiding",
      resumePhase: undefined
    });
  });

  it("preserves explicit accessibility preferences across reset", () => {
    const configured = reduce([
      { type: "SET_TTS", enabled: true },
      { type: "SET_SPEECH_PROVIDER", provider: "minimax" },
      { type: "SET_SPEECH_PERSONA", persona: "cheerful" },
      { type: "SET_RATE", rate: 0.75 },
      { type: "SET_GESTURE", enabled: true },
      { type: "SET_FONT_SCALE", scale: "x-large" },
      { type: "START_ROUTINE" }
    ]);
    const reset = sessionReducer(configured, { type: "RESET", notice: "已安全退出" });

    expect(reset).toMatchObject({
      phase: "consent",
      cameraStatus: "off",
      ttsEnabled: true,
      speechProvider: "minimax",
      speechPersona: "cheerful",
      speechRate: 0.75,
      gestureEnabled: true,
      fontScale: "x-large",
      notice: "已安全退出"
    });
    expect(reset.sessionId).not.toBe(configured.sessionId);
  });

  it("marks static quality as degraded and fatal errors as terminal", () => {
    const degraded = sessionReducer(createInitialSession(), {
      type: "SET_QUALITY",
      quality: "static",
      notice: "性能不足"
    });
    expect(degraded).toMatchObject({ qualityLevel: "static", visionStatus: "degraded", notice: "性能不足" });

    const fatal = sessionReducer(degraded, { type: "FATAL_ERROR", error: "初始化失败" });
    expect(fatal).toMatchObject({
      phase: "fatalError",
      error: "初始化失败",
      cameraStatus: "ended",
      visionStatus: "failed"
    });
  });
});
