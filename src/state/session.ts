import type { PostPrecheckPhase, QualityLevel, SessionPhase, SessionState, SpeechPersona, SpeechProvider } from "../domain/types";

export function createSessionId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  // This ID only separates in-memory results from stale Worker messages; it is
  // not an authentication token. Keep the static tutorial usable even in a
  // browser that lacks randomUUID (including non-secure legacy contexts).
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export type SessionAction =
  | { type: "START_CAMERA"; sessionId: string }
  | { type: "CAMERA_GRANTED" }
  | { type: "VISION_FACE_READY" }
  | { type: "VISION_HAND_READY" }
  | { type: "ENTER_PRECHECK"; returnPhase?: PostPrecheckPhase }
  | { type: "REENTER_PRECHECK"; returnPhase: PostPrecheckPhase; notice?: string }
  | { type: "USE_FALLBACK"; reason?: string }
  | { type: "USE_MIRROR_FALLBACK"; reason: string }
  | { type: "PRECHECK_CONTINUE" }
  | { type: "START_ROUTINE" }
  | { type: "NEXT_STEP"; lastGuidedIndex: number }
  | { type: "PREVIOUS_STEP" }
  | { type: "PAUSE" }
  | { type: "RESUME" }
  | { type: "OPEN_REVIEW" }
  | { type: "COMPLETE" }
  | { type: "REQUEST_EXIT" }
  | { type: "CANCEL_EXIT" }
  | { type: "RESET"; notice?: string }
  | { type: "SET_TTS"; enabled: boolean }
  | { type: "SET_SPEECH_PROVIDER"; provider: SpeechProvider }
  | { type: "SET_SPEECH_PERSONA"; persona: SpeechPersona }
  | { type: "SET_RATE"; rate: 0.75 | 1 | 1.25 }
  | { type: "SET_GESTURE"; enabled: boolean }
  | { type: "SET_FONT_SCALE"; scale: SessionState["fontScale"] }
  | { type: "SET_QUALITY"; quality: QualityLevel; notice?: string }
  | { type: "SET_NOTICE"; notice?: string }
  | { type: "SET_ERROR"; error?: string }
  | { type: "FATAL_ERROR"; error: string };

export function createInitialSession(notice?: string): SessionState {
  return {
    sessionId: createSessionId(),
    phase: "consent",
    mode: "fallback",
    currentStepIndex: 0,
    cameraStatus: "off",
    visionStatus: "idle",
    gestureEnabled: true,
    ttsEnabled: false,
    speechProvider: "local",
    speechPersona: "gentle",
    speechRate: 0.75,
    fontScale: "standard",
    qualityLevel: "preferred",
    notice
  };
}

function canResume(phase: SessionPhase | undefined): phase is SessionPhase {
  return Boolean(phase && phase !== "exiting" && phase !== "completed");
}

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case "START_CAMERA":
      return {
        ...state,
        sessionId: action.sessionId,
        phase: "cameraStarting",
        mode: "camera",
        currentStepIndex: 0,
        cameraStatus: "starting",
        visionStatus: "loading",
        afterPrecheckPhase: undefined,
        error: undefined,
        notice: undefined
      };
    case "CAMERA_GRANTED":
      return { ...state, cameraStatus: "active" };
    case "VISION_FACE_READY":
      return { ...state, visionStatus: "face_ready" };
    case "VISION_HAND_READY":
      return { ...state, visionStatus: "ready" };
    case "ENTER_PRECHECK":
      return {
        ...state,
        phase: "precheck",
        afterPrecheckPhase: action.returnPhase,
        visionStatus: state.visionStatus === "loading" ? "face_ready" : state.visionStatus
      };
    case "REENTER_PRECHECK":
      return {
        ...state,
        phase: "precheck",
        afterPrecheckPhase: action.returnPhase,
        notice: action.notice
      };
    case "USE_FALLBACK":
      return {
        ...state,
        phase: "fallbackTutorial",
        mode: "fallback",
        currentStepIndex: 0,
        cameraStatus: "ended",
        visionStatus: "degraded",
        gestureEnabled: false,
        qualityLevel: "static",
        afterPrecheckPhase: undefined,
        notice: action.reason,
        error: undefined
      };
    case "USE_MIRROR_FALLBACK":
      return {
        ...state,
        phase: (["routineIntro", "guiding", "paused", "review"] as SessionPhase[]).includes(state.phase)
          ? state.phase
          : "routineIntro",
        mode: "camera",
        cameraStatus: "active",
        visionStatus: "degraded",
        gestureEnabled: false,
        qualityLevel: "static",
        afterPrecheckPhase: undefined,
        notice: action.reason,
        error: undefined
      };
    case "PRECHECK_CONTINUE":
      return {
        ...state,
        phase: state.afterPrecheckPhase ?? "routineIntro",
        afterPrecheckPhase: undefined
      };
    case "START_ROUTINE":
      return { ...state, phase: "guiding", currentStepIndex: 0, notice: undefined };
    case "NEXT_STEP":
      if (state.currentStepIndex >= action.lastGuidedIndex) {
        return { ...state, phase: "review", currentStepIndex: action.lastGuidedIndex + 1 };
      }
      return { ...state, currentStepIndex: state.currentStepIndex + 1 };
    case "PREVIOUS_STEP":
      if (state.phase === "review") {
        return { ...state, phase: "guiding", currentStepIndex: Math.max(0, state.currentStepIndex - 1) };
      }
      return { ...state, currentStepIndex: Math.max(0, state.currentStepIndex - 1) };
    case "PAUSE":
      return state.phase === "guiding" ? { ...state, phase: "paused" } : state;
    case "RESUME":
      return state.phase === "paused" ? { ...state, phase: "guiding" } : state;
    case "OPEN_REVIEW":
      return { ...state, phase: "review" };
    case "COMPLETE":
      return { ...state, phase: "completed", cameraStatus: "ended", visionStatus: "idle" };
    case "REQUEST_EXIT":
      return { ...state, resumePhase: state.phase, phase: "exiting" };
    case "CANCEL_EXIT":
      return canResume(state.resumePhase) ? { ...state, phase: state.resumePhase, resumePhase: undefined } : state;
    case "RESET": {
      const next = createInitialSession(action.notice);
      return {
        ...next,
        ttsEnabled: state.ttsEnabled,
        speechProvider: state.speechProvider,
        speechPersona: state.speechPersona,
        speechRate: state.speechRate,
        gestureEnabled: state.gestureEnabled,
        fontScale: state.fontScale
      };
    }
    case "SET_TTS":
      return { ...state, ttsEnabled: action.enabled };
    case "SET_SPEECH_PROVIDER":
      return { ...state, speechProvider: action.provider };
    case "SET_SPEECH_PERSONA":
      return { ...state, speechPersona: action.persona };
    case "SET_RATE":
      return { ...state, speechRate: action.rate };
    case "SET_GESTURE":
      return { ...state, gestureEnabled: action.enabled };
    case "SET_FONT_SCALE":
      return { ...state, fontScale: action.scale };
    case "SET_QUALITY":
      return {
        ...state,
        qualityLevel: action.quality,
        visionStatus: action.quality === "static" ? "degraded" : state.visionStatus,
        notice: action.notice ?? state.notice
      };
    case "SET_NOTICE":
      return { ...state, notice: action.notice };
    case "SET_ERROR":
      return { ...state, error: action.error };
    case "FATAL_ERROR":
      return { ...state, phase: "fatalError", error: action.error, cameraStatus: "ended", visionStatus: "failed" };
    default:
      return state;
  }
}
