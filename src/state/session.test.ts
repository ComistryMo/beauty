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
      gestureEnabled: true,
      ttsEnabled: false,
      speechProvider: "local",
      speechPersona: "gentle",
      speechRate: 0.75,
      fontScale: "standard",
      qualityLevel: "preferred",
      notice: "notice"
    });
    expect(state.sessionId).toBeTruthy();
  });

  it("runs the camera happy path through precheck, guide, review, and completion", () => {
    const state = reduce([
      { type: "START_CAMERA", sessionId: "session-camera" },
      { type: "CAMERA_GRANTED" },
      { type: "VISION_FACE_READY" },
      { type: "ENTER_PRECHECK" },
      { type: "PRECHECK_CONTINUE" },
      { type: "START_ROUTINE" },
      { type: "NEXT_STEP", lastGuidedIndex: 4 },
      { type: "NEXT_STEP", lastGuidedIndex: 4 },
      { type: "NEXT_STEP", lastGuidedIndex: 4 },
      { type: "NEXT_STEP", lastGuidedIndex: 4 },
      { type: "NEXT_STEP", lastGuidedIndex: 4 }
    ]);

    expect(state).toMatchObject({
      sessionId: "session-camera",
      phase: "review",
      mode: "camera",
      currentStepIndex: 5,
      cameraStatus: "active",
      visionStatus: "face_ready"
    });

    const back = sessionReducer(state, { type: "PREVIOUS_STEP" });
    expect(back).toMatchObject({ phase: "guiding", currentStepIndex: 4 });

    const completed = sessionReducer(state, { type: "COMPLETE" });
    expect(completed).toMatchObject({ phase: "completed", cameraStatus: "ended", visionStatus: "idle" });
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
      { type: "NEXT_STEP", lastGuidedIndex: 4 },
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

  it("pauses and resumes only an active guidance step", () => {
    const consent = createInitialSession();
    expect(sessionReducer(consent, { type: "PAUSE" })).toBe(consent);

    const guiding = reduce([{ type: "START_ROUTINE" }]);
    const paused = sessionReducer(guiding, { type: "PAUSE" });
    expect(paused.phase).toBe("paused");
    expect(sessionReducer(paused, { type: "RESUME" }).phase).toBe("guiding");
  });

  it("returns to the interrupted step only after a fresh precheck", () => {
    const guiding = reduce([
      { type: "START_CAMERA", sessionId: "recheck-session" },
      { type: "CAMERA_GRANTED" },
      { type: "VISION_FACE_READY" },
      { type: "ENTER_PRECHECK" },
      { type: "PRECHECK_CONTINUE" },
      { type: "START_ROUTINE" },
      { type: "NEXT_STEP", lastGuidedIndex: 4 }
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
      { type: "SET_GESTURE", enabled: false },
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
      gestureEnabled: false,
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
