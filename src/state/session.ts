import type { PostPrecheckPhase, QualityLevel, SessionPhase, SessionState, SpeechPersona, SpeechProvider } from "../domain/types";

// The product contract is deliberately a six-step routine: five guided
// modules followed by review. Reducer actions can be triggered by imported
// drafts, browser events, or future integrations, so keep runtime values
// inside that contract even if a caller bypasses TypeScript.
const LAST_STEP_INDEX = 5;
const LAST_GUIDED_STEP_INDEX = 4;

function safeStepIndex(value: unknown, fallback = 0): number {
  if (!Number.isInteger(value)) return fallback;
  return Math.max(0, Math.min(LAST_STEP_INDEX, value as number));
}

function safeGuidedStepIndex(value: unknown): number {
  if (!Number.isInteger(value)) return LAST_GUIDED_STEP_INDEX;
  return Math.max(0, Math.min(LAST_GUIDED_STEP_INDEX, value as number));
}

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
  | { type: "START_COMPANION" }
  | {
      type: "START_CAMERA";
      sessionId: string;
      initialStepIndex?: number;
      /** A call that is already teaching should resume guidance after precheck. */
      returnPhase?: PostPrecheckPhase;
    }
  | { type: "CAMERA_GRANTED" }
  | { type: "VISION_FACE_READY" }
  | { type: "VISION_HAND_READY" }
  | { type: "ENTER_PRECHECK"; returnPhase?: PostPrecheckPhase }
  | { type: "REENTER_PRECHECK"; returnPhase: PostPrecheckPhase; notice?: string }
  | {
      type: "USE_FALLBACK";
      reason?: string;
      currentStepIndex?: number;
      returnPhase?: "routineIntro" | "fallbackTutorial" | "review";
    }
  | { type: "USE_MIRROR_FALLBACK"; reason: string }
  | { type: "PRECHECK_CONTINUE" }
  | { type: "START_ROUTINE"; startStepIndex?: number }
  | { type: "NEXT_STEP"; lastGuidedIndex: number; expectedStepIndex: number }
  | { type: "PREVIOUS_STEP"; expectedStepIndex: number }
  | { type: "PAUSE" }
  | { type: "RESUME" }
  | { type: "OPEN_REVIEW" }
  /** Stop camera resources while a still-active assistant call remains open. */
  | {
      type: "RETURN_TO_CALL";
      currentStepIndex?: number;
      notice?: string;
      returnPhase?: "fallbackTutorial" | "review";
    }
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
    gestureEnabled: false,
    // A voice-first companion should speak after the user explicitly starts a
    // call. The default engine remains the on-device browser voice; selecting
    // MiniMax is still an independent, explicit choice.
    ttsEnabled: true,
    speechProvider: "local",
    speechPersona: "gentle",
    speechRate: 1,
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
    case "START_COMPANION":
      return {
        ...state,
        phase: "fallbackTutorial",
        mode: "fallback",
        currentStepIndex: 0,
        cameraStatus: "off",
        visionStatus: "idle",
        qualityLevel: "preferred",
        afterPrecheckPhase: undefined,
        resumePhase: undefined,
        error: undefined,
        notice: undefined
      };
    case "START_CAMERA":
      return {
        ...state,
        sessionId: action.sessionId,
        phase: "cameraStarting",
        mode: "camera",
        currentStepIndex: safeStepIndex(action.initialStepIndex),
        cameraStatus: "starting",
        visionStatus: "loading",
        afterPrecheckPhase: action.returnPhase,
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
        phase: action.returnPhase ?? "fallbackTutorial",
        mode: "fallback",
        currentStepIndex: safeStepIndex(action.currentStepIndex),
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
        phase:
          state.phase === "cameraStarting" && state.afterPrecheckPhase
            ? state.afterPrecheckPhase
            : (["routineIntro", "guiding", "paused", "review"] as SessionPhase[]).includes(state.phase)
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
      return {
        ...state,
        phase: "guiding",
        currentStepIndex: safeStepIndex(action.startStepIndex, safeStepIndex(state.currentStepIndex)),
        notice: undefined
      };
    case "NEXT_STEP":
      {
        const currentStepIndex = safeStepIndex(state.currentStepIndex);
        // React buttons, keyboard shortcuts and voice commands can deliver the
        // same user intent twice before a render commits. The caller includes
        // the step it observed; once the first transition advances state, a
        // duplicate or late action becomes a no-op instead of skipping a step.
        if (!Number.isInteger(action.expectedStepIndex) || action.expectedStepIndex !== currentStepIndex) {
          return state;
        }
        const lastGuidedIndex = safeGuidedStepIndex(action.lastGuidedIndex);
        if (currentStepIndex >= lastGuidedIndex) {
          return { ...state, phase: "review", currentStepIndex: lastGuidedIndex + 1 };
        }
        return { ...state, currentStepIndex: currentStepIndex + 1 };
      }
    case "PREVIOUS_STEP":
      if (
        !Number.isInteger(action.expectedStepIndex) ||
        action.expectedStepIndex !== safeStepIndex(state.currentStepIndex)
      ) return state;
      if (state.phase === "review") {
        return { ...state, phase: "guiding", currentStepIndex: Math.max(0, safeStepIndex(state.currentStepIndex) - 1) };
      }
      return { ...state, currentStepIndex: Math.max(0, safeStepIndex(state.currentStepIndex) - 1) };
    case "PAUSE":
      return state.phase === "guiding" ? { ...state, phase: "paused" } : state;
    case "RESUME":
      return state.phase === "paused" ? { ...state, phase: "guiding" } : state;
    case "OPEN_REVIEW":
      return { ...state, phase: "review" };
    case "RETURN_TO_CALL":
      return {
        ...state,
        // The call is now another view over the reducer-owned tutorial, not a
        // separate progress store. Returning from a mirror must therefore
        // remain inside the active fallback tutorial; moving to consent would
        // make subsequent call commands advance only the transcript while the
        // authoritative step index stayed behind.
        phase: action.returnPhase ?? "fallbackTutorial",
        mode: "fallback",
        // Returning from the mirror must not silently discard the step the
        // user was working on. The call overlay keeps its own pointer, while
        // this value lets the static tutorial resume at the same step if the
        // user later chooses to continue without the camera.
        currentStepIndex: safeStepIndex(action.currentStepIndex, safeStepIndex(state.currentStepIndex)),
        cameraStatus: "ended",
        visionStatus: "idle",
        qualityLevel: "preferred",
        afterPrecheckPhase: undefined,
        resumePhase: undefined,
        error: undefined,
        notice: action.notice
      };
    case "COMPLETE":
      if (state.phase === "completed") return state;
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
