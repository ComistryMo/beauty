import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from "react";
import CameraStage from "./components/CameraStage";
import {
  AppTabBar,
  AssistantHomePanel,
  CommunityPanel,
  ConversationOverlay,
  createHomeMemory,
  FloatingAssistant,
  ProductsPanel,
  ProfilePanel,
  type HomeTab
} from "./components/AssistantShell";
import {
  CameraStartingScreen,
  CameraStartingPanel,
  CompletedScreen,
  ConsentScreen,
  ExitDialog,
  GuidePanel,
  PreflightPanel,
  ReviewPanel,
  RoutineIntroPanel,
  StaticStage,
  type ReviewChoice
} from "./components/Screens";
import { allRoutines, naturalGlowRoutine } from "./domain/routine";
import {
  assistantGreeting,
  MAX_CALL_COMMAND_LENGTH,
  createConversationTurn,
  parseCallIntent,
  routineIntroTurn,
  stepConversationText,
  stepTipText,
  unknownIntentResponse,
  type CallIntent,
  type CallStatus,
  type CallView,
  type ConversationTurn
} from "./domain/conversation";
import type {
  GestureState,
  GuidanceProgress,
  PerfMetrics,
  PostPrecheckPhase,
  QualityLevel,
  RoutineSpec,
  RuntimeTargetZone,
  SessionState,
  SessionPhase,
  StepSpec,
  VisionFrameResult,
  VisionLoadProgress,
  VisionSnapshot,
  WorkerErrorCode
} from "./domain/types";
import { CameraService, detectCameraCapability, mapCameraError } from "./components/services/camera";
import { SpeechService, type SpeechStatus } from "./components/services/speech";
import {
  CloudSpeechService,
  type CloudSpeechRequest,
  type CloudSpeechStatus
} from "./components/services/cloudSpeech";
import { createInitialSession, createSessionId, sessionReducer } from "./state/session";
import { FramePump } from "./vision/FramePump";
import { boundingBoxPacked, buildTargetZones, interactionPointForStep, unpackLandmarks } from "./vision/geometry";
import { enterGestureCooldown, initialGestureState, updateGesture } from "./vision/gesture";
import { GuidanceTracker } from "./vision/guidance";
import { PerformanceGovernor, UiFrameMonitor } from "./vision/performance";
import { evaluatePreflight } from "./vision/preflight";
import { LandmarkSmoother } from "./vision/smoothing";
import { VisionWorkerClient } from "./vision/VisionWorkerClient";
import { useInstance } from "./hooks/useInstance";
import { createInspirationDraftSession } from "./domain/inspirationDraft";

const LIVE_PHASES = new Set<SessionPhase>([
  "cameraStarting",
  "precheck",
  "routineIntro",
  "fallbackTutorial",
  "guiding",
  "paused",
  "review"
]);
const EMPTY_GUIDANCE: GuidanceProgress = {
  activeZoneIds: [],
  observedZoneIds: [],
  message: "请按当前步骤慢慢操作；系统只提供位置建议。"
};

const GUIDANCE_ANNOUNCEMENT_INTERVAL_MS = 3_000;
const ENVIRONMENT_GUIDANCE_PREFIX = "画面建议：";
const EMPTY_PREFLIGHT_ANNOUNCEMENT = "正在检查画面。";
const EMPTY_SNAPSHOT: VisionSnapshot = { sourceWidth: 640, sourceHeight: 360 };
const EMPTY_PREFLIGHT = evaluatePreflight(EMPTY_SNAPSHOT);
const EMPTY_SPEECH_STATUS: SpeechStatus = {
  supported: false,
  localChineseVoice: false,
  voiceOptions: [],
  speaking: false,
  paused: false
};
const EMPTY_CLOUD_SPEECH_STATUS: CloudSpeechStatus = {
  configLoaded: false,
  dynamicAvailable: false,
  fixedAssetCount: 0,
  loading: false,
  speaking: false,
  paused: false
};

function cloudSpeechRequest(routine: RoutineSpec, step: StepSpec, persona: SessionState["speechPersona"]): CloudSpeechRequest {
  return {
    routineId: routine.id,
    routineVersion: routine.version,
    stepId: step.id,
    text: step.ttsText,
    persona
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")
  );
}

function isLiveCameraPhase(phase: SessionPhase | undefined): boolean {
  return Boolean(phase && LIVE_PHASES.has(phase));
}

function isVisionInferencePhase(phase: SessionPhase | undefined): boolean {
  return phase === "precheck" || phase === "guiding";
}

function postPrecheckPhaseFor(state: { phase: SessionPhase; afterPrecheckPhase?: PostPrecheckPhase }): PostPrecheckPhase {
  if (state.phase === "guiding" || state.phase === "paused") return "guiding";
  if (state.phase === "review") return "review";
  if (state.phase === "precheck" && state.afterPrecheckPhase) return state.afterPrecheckPhase;
  return "routineIntro";
}

/**
 * React event handlers are JavaScript at runtime.  Keep the routine entry
 * point defensive so an accidental MouseEvent (or a malformed imported draft)
 * can never reach the conversation builder and crash the whole app.
 */
function isUsableRoutine(value: unknown): value is RoutineSpec {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { id?: unknown; title?: unknown; steps?: unknown };
  if (typeof candidate.id !== "string" || typeof candidate.title !== "string") return false;
  // The conversation and session reducers are intentionally six-step based;
  // reject partial/custom objects at this boundary instead of letting a
  // malformed callback reach `steps[length - 2]` or an undefined TTS field.
  if (!Array.isArray(candidate.steps) || candidate.steps.length !== 6) return false;
  return candidate.steps.every((step) => {
    if (!step || typeof step !== "object") return false;
    const item = step as { id?: unknown; title?: unknown; instruction?: unknown; ttsText?: unknown; completionText?: unknown };
    return typeof item.id === "string" && typeof item.title === "string" && typeof item.instruction === "string" &&
      typeof item.ttsText === "string" && typeof item.completionText === "string";
  });
}

export default function App() {
  const [state, dispatch] = useReducer(sessionReducer, undefined, () => createInitialSession());
  const [activeRoutine, setActiveRoutine] = useState<RoutineSpec>(naturalGlowRoutine);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [snapshot, setSnapshot] = useState<VisionSnapshot>(EMPTY_SNAPSHOT);
  const [zones, setZones] = useState<RuntimeTargetZone[]>([]);
  const [guidance, setGuidance] = useState<GuidanceProgress>(EMPTY_GUIDANCE);
  const [guidanceAnnouncement, setGuidanceAnnouncement] = useState(EMPTY_GUIDANCE.message);
  const [preflightAnnouncement, setPreflightAnnouncement] = useState(EMPTY_PREFLIGHT_ANNOUNCEMENT);
  const [gesture, setGesture] = useState<GestureState>(initialGestureState);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>(EMPTY_SPEECH_STATUS);
  const [cloudSpeechStatus, setCloudSpeechStatus] = useState<CloudSpeechStatus>(EMPTY_CLOUD_SPEECH_STATUS);
  const [stableProgress, setStableProgress] = useState(0);
  const [preflightFrameFresh, setPreflightFrameFresh] = useState(false);
  const [workerEpoch, setWorkerEpoch] = useState(0);
  const [visionLoadingSeconds, setVisionLoadingSeconds] = useState(0);
  const [visionLoadProgress, setVisionLoadProgress] = useState<VisionLoadProgress>();
  const [handPreparing, setHandPreparing] = useState(false);
  const [visionRetryCount, setVisionRetryCount] = useState(0);
  const [networkOnline, setNetworkOnline] = useState(() => navigator.onLine);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [reviewComfort, setReviewComfort] = useState<ReviewChoice>("unsure");
  const [activeTab, setActiveTab] = useState<HomeTab>("assistant");
  const [homeMemory, setHomeMemory] = useState(createHomeMemory);
  const [callView, setCallView] = useState<CallView>("idle");
  const [callTurns, setCallTurns] = useState<ConversationTurn[]>([]);
  const [callStartedAt, setCallStartedAt] = useState<number>();
  const [callMuted, setCallMuted] = useState(false);
  const [callPaused, setCallPaused] = useState(false);
  // Both speech services start at volume 1; expose that same setting on the cover.
  const [callLoud, setCallLoud] = useState(true);
  const [callStatus, setCallStatus] = useState<CallStatus>("listening");
  const [sessionStats, setSessionStats] = useState({
    completedRoutines: 0,
    checkIns: 0,
    favorites: 0
  });

  const stateRef = useRef(state);
  stateRef.current = state;
  const activeRoutineRef = useRef(activeRoutine);
  activeRoutineRef.current = activeRoutine;
  const mountedRef = useRef(true);
  const activeSessionRef = useRef("");
  const snapshotRef = useRef<VisionSnapshot>(EMPTY_SNAPSHOT);
  const faceCapturedAtRef = useRef<number | undefined>(undefined);
  const zonesRef = useRef<RuntimeTargetZone[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraRef = useInstance(() => new CameraService());
  const inspirationDraftRef = useInstance(createInspirationDraftSession);
  const workerRef = useRef<VisionWorkerClient | undefined>(undefined);
  const framePumpRef = useRef<FramePump | undefined>(undefined);
  const visionResultsAfterRef = useRef(0);
  const speechRef = useRef<SpeechService | undefined>(undefined);
  const cloudSpeechRef = useRef<CloudSpeechService | undefined>(undefined);
  const guidanceTrackerRef = useInstance(() => new GuidanceTracker());
  const faceSmootherRef = useInstance(() => new LandmarkSmoother());
  const handSmootherRef = useInstance(() => new LandmarkSmoother({ minAlpha: 0.42, maxAlpha: 0.92 }));
  const gestureRef = useRef<GestureState>(initialGestureState);
  const performanceRef = useRef<PerformanceGovernor | undefined>(undefined);
  const uiFrameMonitorRef = useInstance(() => new UiFrameMonitor());
  const workerRestartsRef = useRef(0);
  const faceInferenceErrorsRef = useRef(0);
  const stepEnteredAtRef = useRef(performance.now());
  const faceReadyRef = useRef(false);
  const handPreloadedRef = useRef(false);
  const handPreparingRef = useRef(false);
  const lastSpokenKeyRef = useRef("");
  const speechGenerationRef = useRef(0);
  // The preferred provider can differ from this instruction's actual player
  // after a cloud failure or while speaking device-only connective copy.
  const playbackOwnerRef = useRef<SessionState["speechProvider"] | undefined>(undefined);
  const speechStatusRef = useRef<SpeechStatus>(EMPTY_SPEECH_STATUS);
  const cloudSpeechStatusRef = useRef<CloudSpeechStatus>(EMPTY_CLOUD_SPEECH_STATUS);
  const callTransitionStepRef = useRef<number | undefined>(undefined);
  const callTransitionLockedUntilRef = useRef(0);
  const callViewRef = useRef<CallView>(callView);
  const callCommandDraftRef = useRef({ text: "" });
  const callMutedRef = useRef(false);
  const callPausedRef = useRef(false);
  const cameraStartInFlightRef = useRef(false);
  const cameraStartTokenRef = useRef(0);
  const cameraEntryRef = useRef<{
    source: "home" | "call" | "guide";
    stepIndex: number;
    fallbackPhase: "fallbackTutorial" | "review";
  }>({
    source: "home",
    stepIndex: 0,
    fallbackPhase: "fallbackTutorial"
  });
  const completionCommittedRef = useRef(false);
  const resumeSpeechAfterExitRef = useRef<{
    generation: number;
    owner: SessionState["speechProvider"] | undefined;
    shouldResume: boolean;
  } | undefined>(undefined);
  const exitReturnFocusRef = useRef<HTMLElement | null>(null);
  const hiddenTimerRef = useRef<number | undefined>(undefined);
  const guidanceAnnouncementTimerRef = useRef<number | undefined>(undefined);
  const lastGuidanceAnnouncementRef = useRef("");
  const lastGuidanceAnnouncementAtRef = useRef(0);
  const preflightAnnouncementTimerRef = useRef<number | undefined>(undefined);
  const lastPreflightAnnouncementRef = useRef("");
  const lastPreflightAnnouncementAtRef = useRef(0);
  const cleanupRef = useRef<(updateView?: boolean) => void>(() => undefined);
  const startWorkerRef = useRef<(sessionId: string, preferGpu: boolean) => void>(() => undefined);
  const enterFallbackRef = useRef<(reason: string) => void>(() => undefined);
  const enterMirrorFallbackRef = useRef<(reason: string) => void>(() => undefined);
  const previousStepRef = useRef<() => void>(() => undefined);
  const completeRoutineRef = useRef<() => void>(() => undefined);

  /**
   * Invalidate both speech pipelines before changing a setting or leaving a
   * view. Cloud clips can resolve after an arbitrary network delay; a shared
   * invalidation point prevents stale results from speaking or falling back to
   * the device voice after the user has made a new choice.
   */
  const invalidateSpeech = useCallback((preserveStepKey = false) => {
    speechGenerationRef.current += 1;
    playbackOwnerRef.current = undefined;
    if (!preserveStepKey) lastSpokenKeyRef.current = "";
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
  }, []);

  callMutedRef.current = callMuted;
  callPausedRef.current = callPaused;
  callViewRef.current = callView;

  const resetAssistantCall = useCallback(() => {
    invalidateSpeech();
    callCommandDraftRef.current.text = "";
    callViewRef.current = "idle";
    callMutedRef.current = false;
    callPausedRef.current = false;
    callTransitionStepRef.current = undefined;
    callTransitionLockedUntilRef.current = 0;
    setCallView("idle");
    setCallTurns([]);
    setCallStartedAt(undefined);
    setCallStatus("listening");
    setCallMuted(false);
    setCallPaused(false);
  }, [invalidateSpeech]);

  const canPlaySpeech = useCallback(() => (
    stateRef.current.ttsEnabled && !document.hidden &&
    !callMutedRef.current && !callPausedRef.current &&
    stateRef.current.phase !== "exiting"
  ), []);

  const speakDeviceText = useCallback((text: string, rate: SessionState["speechRate"]) => {
    const played = speechRef.current?.speak(text, rate) === true;
    playbackOwnerRef.current = played ? "local" : undefined;
    return played;
  }, []);

  const resumeCurrentSpeech = useCallback(() => {
    if (!canPlaySpeech()) return false;
    if (playbackOwnerRef.current === "local" && speechStatusRef.current.speaking && speechStatusRef.current.paused) {
      speechRef.current?.resume();
      return true;
    }
    if (playbackOwnerRef.current === "minimax" &&
      (cloudSpeechStatusRef.current.paused || cloudSpeechStatusRef.current.loading)) {
      // A downloading clip has no media source yet. Accept the resume intent
      // now so that same request can play when ready, without new narration.
      void cloudSpeechRef.current?.resume();
      return true;
    }
    return false;
  }, [canPlaySpeech]);

  const displayPhase = state.phase === "exiting" ? state.resumePhase : state.phase;
  const currentStep = activeRoutine.steps[
    Math.min(state.currentStepIndex, activeRoutine.steps.length - 1)
  ];
  const preflight = useMemo(() => {
    if (displayPhase !== "precheck") return EMPTY_PREFLIGHT;
    if (preflightFrameFresh) return evaluatePreflight(snapshot);
    return snapshot.faceAtMs === undefined ? EMPTY_PREFLIGHT : {
      ...EMPTY_PREFLIGHT,
      primaryMessage: "画面反馈暂时延迟，请稍候；您仍可手动继续。"
    };
  }, [displayPhase, preflightFrameFresh, snapshot]);

  const updateCallTurns = useCallback((turns: ConversationTurn[]) => {
    setCallTurns((existing) => [...existing, ...turns].slice(-80));
  }, []);

  const speakCallText = useCallback((text: string, step?: StepSpec) => {
    const current = stateRef.current;
    if (!canPlaySpeech()) {
      setCallStatus(!current.ttsEnabled || callMutedRef.current || callPausedRef.current ? "muted" : "listening");
      return;
    }
    invalidateSpeech();
    const generation = speechGenerationRef.current;
    // Use a pre-generated clip whenever the exact current step is covered by
    // the manifest. Dynamic/imported routines may use the guarded server API;
    // greeting and connective copy always stay on the local device voice.
    if (step && current.speechProvider === "minimax") {
      const request = cloudSpeechRequest(activeRoutineRef.current, step, current.speechPersona);
      const cloud = cloudSpeechRef.current;
      if (cloud?.canSpeak(request)) {
        playbackOwnerRef.current = "minimax";
        setCallStatus("speaking");
        void cloud.speak(request, current.speechRate).then((played) => {
          const latest = stateRef.current;
          // A provider/rate/persona/TTS change invalidates this request even
          // when the media element itself has not finished loading yet.
          // Without the checks, a late MiniMax failure could restart local
          // speech after the user had switched engines or muted TTS.
          if (
            generation !== speechGenerationRef.current ||
            !mountedRef.current ||
            !canPlaySpeech() || latest.phase === "paused" ||
            latest.speechProvider !== current.speechProvider ||
            latest.speechPersona !== current.speechPersona ||
            latest.speechRate !== current.speechRate
          ) return;
          if (!played) {
            const localPlayed = speakDeviceText(text, latest.speechRate);
            setCallStatus(localPlayed ? "speaking" : "listening");
          }
        });
        return;
      }
    }
    const played = speakDeviceText(text, current.speechRate);
    setCallStatus(played ? "speaking" : "listening");
  }, [canPlaySpeech, invalidateSpeech, speakDeviceText]);

  const resetVisionView = useCallback(() => {
    // A pending inference may outlive a pause or a quick call/mirror switch.
    // Only frames captured after this reset may repopulate the cleared view.
    visionResultsAfterRef.current = performance.now();
    if (guidanceAnnouncementTimerRef.current !== undefined) {
      window.clearTimeout(guidanceAnnouncementTimerRef.current);
      guidanceAnnouncementTimerRef.current = undefined;
    }
    lastGuidanceAnnouncementRef.current = "";
    lastGuidanceAnnouncementAtRef.current = 0;
    if (preflightAnnouncementTimerRef.current !== undefined) {
      window.clearTimeout(preflightAnnouncementTimerRef.current);
      preflightAnnouncementTimerRef.current = undefined;
    }
    lastPreflightAnnouncementRef.current = "";
    lastPreflightAnnouncementAtRef.current = 0;
    snapshotRef.current = EMPTY_SNAPSHOT;
    faceCapturedAtRef.current = undefined;
    zonesRef.current = [];
    gestureRef.current = initialGestureState;
    guidanceTrackerRef.current.reset();
    faceSmootherRef.current.reset();
    handSmootherRef.current.reset();
    if (mountedRef.current) {
      setSnapshot(EMPTY_SNAPSHOT);
      setPreflightFrameFresh(false);
      setZones([]);
      setGuidance(EMPTY_GUIDANCE);
      setGuidanceAnnouncement(EMPTY_GUIDANCE.message);
      setPreflightAnnouncement(EMPTY_PREFLIGHT_ANNOUNCEMENT);
      setGesture(initialGestureState);
      setStableProgress(0);
    }
  }, []);

  const cleanupSession = useCallback(
    (updateView = true) => {
      // Invalidate a pending permission promise as well as the active stream.
      // Safari may resolve getUserMedia long after the user has tapped
      // Cancel; the token prevents that late result from reopening the page
      // or blocking an immediate retry.
      cameraStartTokenRef.current += 1;
      cameraStartInFlightRef.current = false;
      activeSessionRef.current = "";
      cameraRef.current.cancelPending();
      framePumpRef.current?.stop();
      framePumpRef.current = undefined;
      workerRef.current?.dispose();
      workerRef.current = undefined;
      faceReadyRef.current = false;
      handPreloadedRef.current = false;
      handPreparingRef.current = false;
      if (mountedRef.current) setHandPreparing(false);
      setVisionLoadProgress(undefined);
      faceInferenceErrorsRef.current = 0;
      cameraRef.current.stop();
      uiFrameMonitorRef.current.stop();
      invalidateSpeech();
      resumeSpeechAfterExitRef.current = undefined;
      stepEnteredAtRef.current = performance.now();
      if (hiddenTimerRef.current !== undefined) {
        window.clearTimeout(hiddenTimerRef.current);
        hiddenTimerRef.current = undefined;
      }
      if (guidanceAnnouncementTimerRef.current !== undefined) {
        window.clearTimeout(guidanceAnnouncementTimerRef.current);
        guidanceAnnouncementTimerRef.current = undefined;
      }
      if (preflightAnnouncementTimerRef.current !== undefined) {
        window.clearTimeout(preflightAnnouncementTimerRef.current);
        preflightAnnouncementTimerRef.current = undefined;
      }
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.srcObject = null;
      }
      if (updateView && mountedRef.current) {
        setStream(null);
        resetVisionView();
      }
    },
    [invalidateSpeech, resetVisionView]
  );
  cleanupRef.current = cleanupSession;

  const returnHome = useCallback((notice?: string) => {
    cleanupSession();
    resetAssistantCall();
    dispatch({ type: "RESET", notice });
  }, [cleanupSession, resetAssistantCall]);

  const advanceStep = useCallback((source: "manual" | "gesture" = "manual") => {
    const current = stateRef.current;
    if (current.phase !== "guiding" && current.phase !== "paused" && current.phase !== "fallbackTutorial") return;
    const wasPaused = current.phase === "paused";
    invalidateSpeech();
    if (source === "manual") {
      const locked = enterGestureCooldown(gestureRef.current, performance.now());
      gestureRef.current = locked;
      setGesture(locked);
    }
    const finalGuidedIndex = activeRoutineRef.current.steps.length - 2;
    const enteringReview = current.currentStepIndex >= finalGuidedIndex;
    if (enteringReview) {
      setReviewComfort("unsure");
      framePumpRef.current?.stop();
      uiFrameMonitorRef.current.stop();
    }
    dispatch({
      type: "NEXT_STEP",
      lastGuidedIndex: finalGuidedIndex,
      expectedStepIndex: current.currentStepIndex
    });
    // An explicit “下一步” is a continuation choice, even when the previous
    // state was paused. Restore the guiding phase before restarting the frame
    // pump; otherwise the UI advances its pointer while hand/guidance rules
    // remain permanently disabled behind the paused guard.
    if (wasPaused) {
      dispatch({ type: "RESUME" });
    }
    if (wasPaused || callPausedRef.current) {
      callPausedRef.current = false;
      setCallPaused(false);
    }
  }, [invalidateSpeech]);

  const handleVisionResult = useCallback(
    (result: VisionFrameResult) => {
      if (
        !mountedRef.current ||
        document.hidden ||
        callViewRef.current === "call" ||
        !isVisionInferencePhase(stateRef.current.phase) ||
        result.capturedAtMs < visionResultsAfterRef.current ||
        result.sessionId !== activeSessionRef.current
      ) return;
      const resultAgeMs = result.completedAtMs - result.capturedAtMs;
      if (resultAgeMs > 250) {
        if (result.taskRan === "face") {
          zonesRef.current = [];
          setZones([]);
          setGuidance((currentGuidance) => ({
            ...currentGuidance,
            activeZoneIds: [],
            message: "画面反馈暂时延迟，请稍候；您仍可使用按钮继续。"
          }));
        }
        if (gestureRef.current.phase === "holding") {
          const locked = enterGestureCooldown(gestureRef.current, performance.now());
          gestureRef.current = locked;
          setGesture(locked);
        }
        return;
      }
      const previous = snapshotRef.current;
      if (result.taskRan === "face" && (previous.faceAtMs ?? -Infinity) > result.completedAtMs) return;
      if (result.taskRan === "hand" && (previous.handAtMs ?? -Infinity) > result.completedAtMs) return;

      const next: VisionSnapshot = {
        ...previous,
        sourceWidth: result.sourceWidth,
        sourceHeight: result.sourceHeight,
        delegate: result.delegate,
        luminance: result.luminance ?? previous.luminance
      };
      if (result.taskRan === "face") {
        faceInferenceErrorsRef.current = 0;
        faceCapturedAtRef.current = result.capturedAtMs;
        if (result.face?.found && result.face.landmarks) {
          const landmarks = faceSmootherRef.current.smooth(
            result.face.landmarks,
            result.capturedAtMs
          );
          next.face = {
            ...result.face,
            landmarks,
            boundingBox: boundingBoxPacked(landmarks)
          };
        } else {
          faceSmootherRef.current.reset();
          next.face = result.face;
          if (previous.face?.found !== false) {
            const locked = enterGestureCooldown(gestureRef.current, performance.now());
            gestureRef.current = locked;
            setGesture(locked);
          }
        }
        next.faceAtMs = result.completedAtMs;
      } else {
        if (result.hand?.landmarks) {
          next.hand = {
            ...result.hand,
            landmarks: handSmootherRef.current.smooth(
              result.hand.landmarks,
              result.capturedAtMs
            )
          };
        } else {
          handSmootherRef.current.reset();
          next.hand = undefined;
        }
        next.handAtMs = result.completedAtMs;
      }
      snapshotRef.current = next;
      // Hand frames can arrive 6-8 times per second. Their derived gesture and
      // guidance states already trigger the required canvas update, so avoid a
      // redundant whole-app render just to expose an internal hand snapshot.
      if (result.taskRan === "face") setSnapshot(next);

      const current = stateRef.current;
      const routine = activeRoutineRef.current;
      const step = routine.steps[
        Math.min(current.currentStepIndex, routine.steps.length - 1)
      ];
      let nextZones = zonesRef.current;
      if (result.taskRan === "face") {
        const facePoints = unpackLandmarks(next.face?.landmarks);
        nextZones =
          (current.phase === "guiding" || current.phase === "paused") && next.face?.found
            ? buildTargetZones(step, facePoints)
            : [];
        zonesRef.current = nextZones;
        setZones(nextZones);
      }

      if (current.phase === "guiding" || current.phase === "paused") {
        const runtimePreflight = evaluatePreflight(next);
        const environmentIssue = runtimePreflight.checks.find((check) => check.status !== "pass");
        if (environmentIssue) {
          const environmentMessage = `${ENVIRONMENT_GUIDANCE_PREFIX}${environmentIssue.message} 您仍可使用按钮继续。`;
          setGuidance((currentGuidance) =>
            currentGuidance.message === environmentMessage && currentGuidance.activeZoneIds.length === 0
              ? currentGuidance
              : { ...currentGuidance, activeZoneIds: [], message: environmentMessage }
          );
          if (gestureRef.current.phase === "holding") {
            const locked = enterGestureCooldown(gestureRef.current, performance.now());
            gestureRef.current = locked;
            setGesture(locked);
          }
          // Position/lighting advice takes precedence over hand-region advice;
          // it remains advisory and never disables the visible controls.
          if (result.taskRan === "hand") return;
        } else if (result.taskRan === "face") {
          setGuidance((currentGuidance) =>
            currentGuidance.message.startsWith(ENVIRONMENT_GUIDANCE_PREFIX) ||
            currentGuidance.message.startsWith("画面反馈暂时延迟")
              ? { ...currentGuidance, activeZoneIds: [], message: EMPTY_GUIDANCE.message }
              : currentGuidance
          );
        }
      }

      if (
        result.taskRan !== "hand" ||
        current.phase !== "guiding" ||
        result.capturedAtMs < stepEnteredAtRef.current
      ) return;
      const faceIsFresh =
        next.faceAtMs !== undefined && Math.abs(result.completedAtMs - next.faceAtMs) <= 250;
      if (!faceIsFresh) {
        zonesRef.current = [];
        setZones([]);
        setGuidance((currentGuidance) => ({
          ...currentGuidance,
          activeZoneIds: [],
          message: "画面反馈暂时延迟，请稍候；您仍可使用按钮继续。"
        }));
        return;
      }

      // Drive guidance and gesture rules from the same smoothed landmarks that
      // are rendered/stored in the current snapshot. Using the raw Worker
      // payload here would reintroduce visible dwell resets and gesture jitter.
      const handPoints = unpackLandmarks(next.hand?.landmarks);
      const point = interactionPointForStep(step, handPoints);
      const nextGuidance = guidanceTrackerRef.current.update(
        step,
        nextZones,
        point,
        result.completedAtMs
      );
      setGuidance(nextGuidance);

      if (!current.gestureEnabled || current.qualityLevel !== "preferred") return;
      if (!next.face?.found || !next.face.boundingBox) {
        gestureRef.current = initialGestureState;
        setGesture(initialGestureState);
        return;
      }
      const gestureUpdate = updateGesture(
        gestureRef.current,
        handPoints,
        next.face?.boundingBox,
        result.completedAtMs
      );
      gestureRef.current = gestureUpdate.state;
      setGesture(gestureUpdate.state);
      if (gestureUpdate.triggered) advanceStep("gesture");
    },
    [advanceStep]
  );

  const clearHandDerivedView = useCallback((message: string) => {
    guidanceTrackerRef.current.reset();
    handSmootherRef.current.reset();
    gestureRef.current = initialGestureState;
    const nextSnapshot = {
      ...snapshotRef.current,
      hand: undefined,
      handAtMs: undefined
    };
    snapshotRef.current = nextSnapshot;
    setSnapshot(nextSnapshot);
    setGesture(initialGestureState);
    handPreparingRef.current = false;
    setHandPreparing(false);
    setVisionLoadProgress((current) => current?.resource === "hand" ? undefined : current);
    setGuidance({
      activeZoneIds: [],
      observedZoneIds: [],
      message
    });
  }, []);

  const applyPerformanceMetrics = useCallback((metrics: PerfMetrics) => {
    if (!mountedRef.current || document.hidden || callViewRef.current === "call" ||
      stateRef.current.mode !== "camera" || !isVisionInferencePhase(stateRef.current.phase)) return;
    const governor = performanceRef.current;
    if (!governor) return;
    const decision = governor.evaluate(metrics, uiFrameMonitorRef.current.p95());
    if (!decision.changed) return;
    if (decision.quality === "static") {
      enterMirrorFallbackRef.current(decision.reason ?? "设备负载较高，已关闭实时分析；镜面和按钮教程仍可使用。");
      return;
    }
    dispatch({ type: "SET_QUALITY", quality: decision.quality, notice: decision.reason });
    workerRef.current?.setQuality(decision.quality);
    framePumpRef.current?.setQuality(decision.quality);
    if (decision.quality !== "preferred") {
      workerRef.current?.enableHands(false);
      clearHandDerivedView(decision.reason ?? "手部提示已关闭，请使用按钮继续。");
    }
  }, [clearHandDerivedView]);

  const handleWorkerError = useCallback(
    (code: WorkerErrorCode, recoverable: boolean, message: string) => {
      if (!activeSessionRef.current) return;
      if (code === "FACE_MODEL_INIT_TIMEOUT") {
        enterMirrorFallbackRef.current(
          "本地分析连续 75 秒没有下载或初始化进展，已停止分析并保留镜面。您仍可用按钮完成教程；网络恢复后可返回首页重试。"
        );
        return;
      }
      if (code === "WASM_LOAD_FAILED" || code === "FACE_MODEL_INIT_FAILED") {
        // The Worker already tries GPU and then CPU while initializing Face.
        // Repeating the full cold load here only doubles the wait and cannot
        // repair a missing/corrupt runtime asset.
        enterMirrorFallbackRef.current(
          "本地分析资源未能初始化，已保留镜面并切换到按钮教程。请检查网络后返回首页重试。"
        );
        return;
      }
      if (code === "HAND_MODEL_INIT_FAILED" || code === "HAND_INFERENCE_FAILED") {
        handPreparingRef.current = false;
        setHandPreparing(false);
        setVisionLoadProgress((current) => current?.resource === "hand" ? undefined : current);
        const notice = "手部提示暂时不可用，已保留人脸引导和全部按钮控制。";
        dispatch({ type: "SET_QUALITY", quality: "face_only", notice });
        performanceRef.current = new PerformanceGovernor("face_only");
        workerRef.current?.setQuality("face_only");
        workerRef.current?.enableHands(false);
        framePumpRef.current?.setQuality("face_only");
        clearHandDerivedView(notice);
        return;
      }
      if (code === "FACE_INFERENCE_FAILED" || code === "FRAME_INVALID") {
        faceInferenceErrorsRef.current += 1;
        if (faceInferenceErrorsRef.current < 3) {
          dispatch({
            type: "SET_NOTICE",
            notice: "实时人脸分析刚刚失败一次，正在自动重试；按钮仍可使用。"
          });
          return;
        }
        faceInferenceErrorsRef.current = 0;
        if (workerRestartsRef.current < 1) {
          workerRestartsRef.current += 1;
          dispatch({ type: "SET_NOTICE", notice: "实时分析连续失败，正在改用 CPU 重新启动一次。" });
          startWorkerRef.current(activeSessionRef.current, false);
          return;
        }
        enterMirrorFallbackRef.current("实时分析连续失败，已保留镜面并切换到按钮教程。");
        return;
      }
      if (recoverable) {
        dispatch({ type: "SET_NOTICE", notice: `${message} 系统会继续尝试；您也可以随时使用按钮。` });
        return;
      }
      if (workerRestartsRef.current < 1) {
        workerRestartsRef.current += 1;
        dispatch({ type: "SET_NOTICE", notice: "实时分析中断，正在改用 CPU 重新启动一次。" });
        startWorkerRef.current(activeSessionRef.current, false);
        return;
      }
      enterMirrorFallbackRef.current("实时分析连续失败，已保留镜面并切换到按钮教程。");
    },
    [clearHandDerivedView]
  );

  const startVisionWorker = useCallback(
    (sessionId: string, preferGpu: boolean) => {
      if (!sessionId || sessionId !== activeSessionRef.current) return;
      // Never carry a prior Worker's face/light snapshot into a replacement
      // Worker. Initial startup still requires precheck, but a background
      // GPU-to-CPU recovery must not pull someone who already continued into
      // the tutorial back to the precheck screen.
      resetVisionView();
      framePumpRef.current?.stop();
      framePumpRef.current = undefined;
      workerRef.current?.dispose();
      faceReadyRef.current = false;
      handPreloadedRef.current = false;
      handPreparingRef.current = false;
      setHandPreparing(false);
      let client: VisionWorkerClient;
      client = new VisionWorkerClient({
        onReady: (component) => {
          if (sessionId !== activeSessionRef.current) return;
          if (component === "face") {
            faceReadyRef.current = true;
            setVisionLoadProgress(undefined);
            dispatch({ type: "VISION_FACE_READY" });
            const current = stateRef.current;
            if (current.phase === "cameraStarting" && current.cameraStatus === "active") {
              dispatch({
                type: "ENTER_PRECHECK",
                returnPhase: current.afterPrecheckPhase
              });
            }
            setWorkerEpoch((value) => value + 1);
          } else {
            handPreloadedRef.current = true;
            handPreparingRef.current = false;
            setHandPreparing(false);
            setVisionLoadProgress((current) => current?.resource === "hand" ? undefined : current);
            dispatch({ type: "VISION_HAND_READY" });
            // Routine-intro preloading should compile/cache the Hand model,
            // not spend battery running Hand inference while the user is only
            // reading. The guiding-phase effect re-enables it instantly.
            if (stateRef.current.phase !== "guiding") client.enableHands(false);
          }
        },
        onResult: handleVisionResult,
        onMetrics: applyPerformanceMetrics,
        onLoadProgress: setVisionLoadProgress,
        onError: handleWorkerError
      });
      workerRef.current = client;
      try {
        client.init(sessionId, stateRef.current.qualityLevel, preferGpu);
      } catch (error) {
        handleWorkerError(
          "INTERNAL_STATE_ERROR",
          false,
          error instanceof Error ? error.message : "视觉 Worker 无法启动"
        );
        return;
      }
      setWorkerEpoch((value) => value + 1);
    },
    [applyPerformanceMetrics, handleVisionResult, handleWorkerError, resetVisionView]
  );
  startWorkerRef.current = startVisionWorker;

  const enterFallback = useCallback(
    (reason: string) => {
      const current = stateRef.current;
      const returnPhase =
        current.phase === "review" || current.afterPrecheckPhase === "review"
          ? "review"
          : current.phase === "guiding" ||
              current.phase === "paused" ||
              current.phase === "fallbackTutorial" ||
              current.afterPrecheckPhase === "guiding"
            ? "fallbackTutorial"
            : "routineIntro";
      // The last routine item is the review screen. Preserve it only when the
      // user was already reviewing; every other fallback stays on a real
      // editable step or enters the routine introduction from the homepage.
      const maxGuidedStep = Math.max(0, activeRoutineRef.current.steps.length - 2);
      const maxPreservedStep = returnPhase === "review"
        ? activeRoutineRef.current.steps.length - 1
        : maxGuidedStep;
      const preservedStep = Math.min(
        maxPreservedStep,
        Math.max(0, current.currentStepIndex)
      );
      cleanupSession();
      resetAssistantCall();
      dispatch({ type: "USE_FALLBACK", reason, currentStepIndex: preservedStep, returnPhase });
    },
    [cleanupSession, resetAssistantCall]
  );
  enterFallbackRef.current = enterFallback;

  const enterMirrorFallback = useCallback(
    (reason: string) => {
      framePumpRef.current?.stop();
      framePumpRef.current = undefined;
      workerRef.current?.dispose();
      workerRef.current = undefined;
      faceReadyRef.current = false;
      handPreloadedRef.current = false;
      handPreparingRef.current = false;
      setHandPreparing(false);
      uiFrameMonitorRef.current.stop();
      resetVisionView();
      dispatch({ type: "USE_MIRROR_FALLBACK", reason });
      if (callPausedRef.current) dispatch({ type: "PAUSE" });
      setWorkerEpoch((value) => value + 1);
    },
    [resetVisionView]
  );
  enterMirrorFallbackRef.current = enterMirrorFallback;

  const startCamera = useCallback(async (
    source: "home" | "call" | "guide" = "home"
  ): Promise<boolean> => {
    if (cameraStartInFlightRef.current) return false;
    // Capture the reducer-owned pointer before START_CAMERA changes phase.
    // Both call and static-guide hand-offs return to this exact step if the
    // permission sheet is cancelled or the camera cannot start.
    const stepAtStart = stateRef.current.currentStepIndex;
    const preservesStep = source !== "home";
    const fromAssistantCall = source === "call";
    const fallbackPhaseAtStart = stateRef.current.phase === "review" ? "review" : "fallbackTutorial";
    const postPrecheckReturnPhase = preservesStep
      ? fallbackPhaseAtStart === "review" ? "review" : "guiding"
      : undefined;
    cameraEntryRef.current = { source, stepIndex: stepAtStart, fallbackPhase: fallbackPhaseAtStart };
    const capability = detectCameraCapability();
    if (!capability.available) {
      if (fromAssistantCall) {
        const message = `当前设备暂时不能开启摄像头：${capability.message} 你可以继续使用字幕和按钮完成教程。`;
        setCallView("call");
        setCallStatus("listening");
        dispatch({
          type: "RETURN_TO_CALL",
          currentStepIndex: stepAtStart,
          returnPhase: fallbackPhaseAtStart
        });
        updateCallTurns([createConversationTurn("assistant", message)]);
        speakCallText(message);
      } else if (source === "guide") {
        dispatch({ type: "SET_NOTICE", notice: `镜面暂时不可用：${capability.message} 你仍可继续当前步骤。` });
      } else {
        dispatch({ type: "SET_ERROR", error: capability.message });
      }
      return false;
    }
    cleanupSession();
    const cameraStartToken = ++cameraStartTokenRef.current;
    cameraStartInFlightRef.current = true;
    if (!fromAssistantCall) resetAssistantCall();
    const sessionId = createSessionId();
    activeSessionRef.current = sessionId;
    if (fromAssistantCall) setCallView("camera");
    workerRestartsRef.current = 0;
    setVisionRetryCount(0);
    setVisionLoadProgress(undefined);
    faceInferenceErrorsRef.current = 0;
    performanceRef.current = new PerformanceGovernor("preferred");
    const maxGuidedStep = Math.max(0, activeRoutineRef.current.steps.length - 2);
    dispatch({
      type: "START_CAMERA",
      sessionId,
      initialStepIndex: preservesStep
        ? Math.min(stepAtStart, postPrecheckReturnPhase === "review" ? activeRoutineRef.current.steps.length - 1 : maxGuidedStep)
        : 0,
      returnPhase: postPrecheckReturnPhase
    });
    try {
      if (fromAssistantCall) {
        const message = "好的，我先申请前置摄像头。画面只在你的设备上处理，请在系统弹窗中允许访问。";
        updateCallTurns([createConversationTurn("assistant", message)]);
        speakCallText(message);
      }
      const cameraRequest = cameraRef.current.request(() => {
        if (sessionId !== activeSessionRef.current) return;
        // Interruption may happen many steps after permission was granted.
        // Read the live pointer before cleanup instead of the entry snapshot.
        const interrupted = stateRef.current;
        const interruptedPhase = interrupted.phase === "exiting" ? interrupted.resumePhase : interrupted.phase;
        const returnPhase = interruptedPhase === "review" || interrupted.afterPrecheckPhase === "review"
          ? "review" : "fallbackTutorial";
        cleanupRef.current();
        const message = "摄像头连接中断了。你可以检查浏览器权限或相机占用后重试，也可以继续使用无相机教程。";
        if (fromAssistantCall) {
          setCallView("call");
          setCallStatus("listening");
          updateCallTurns([createConversationTurn("assistant", message)]);
          dispatch({
            type: "RETURN_TO_CALL",
            currentStepIndex: interrupted.currentStepIndex,
            returnPhase
          });
          speakCallText(message);
        } else if (source === "guide") {
          dispatch({ type: "USE_FALLBACK", reason: message, currentStepIndex: interrupted.currentStepIndex, returnPhase });
        } else {
          returnHome(message);
        }
      });
      // Invoke getUserMedia first so the native permission sheet stays tied
      // to this direct user gesture, then start the local model in the same
      // turn. Permission waiting and model initialization now overlap instead
      // of making first-time users pay both delays in sequence. A denied or
      // cancelled request disposes this speculative Worker in the catch path.
      if (capability.visionAvailable) {
        startWorkerRef.current(sessionId, true);
      }
      const nextStream = await cameraRequest;
      if (sessionId !== activeSessionRef.current || !mountedRef.current) {
        nextStream.getTracks().forEach((track) => track.stop());
        return false;
      }
      if (capability.visionAvailable) uiFrameMonitorRef.current.start();
      setStream(nextStream);
      dispatch({ type: "CAMERA_GRANTED" });
      // Face can finish warming while the native permission sheet is open.
      // Enter precheck only after both resources are ready; otherwise a blank
      // CameraStage could replace the permission/loading screen.
      if (faceReadyRef.current && stateRef.current.phase === "cameraStarting") {
        dispatch({
          type: "ENTER_PRECHECK",
          returnPhase: stateRef.current.afterPrecheckPhase
        });
      }
      if (fromAssistantCall) {
        const message = "镜面已打开。现在我会只给你位置和节奏建议，不评价妆效；准备好后我们继续。";
        updateCallTurns([createConversationTurn("assistant", message)]);
        speakCallText(message);
      }
      if (!capability.visionAvailable) {
        enterMirrorFallbackRef.current(
          `当前 Safari 缺少 ${capability.missingVisionFeatures.join("、")}；已保留实时镜面并切换为按钮教程。`
        );
      }
      return true;
    } catch (error) {
      if (sessionId !== activeSessionRef.current) return false;
      const failure = mapCameraError(error);
      cleanupSession();
      if (fromAssistantCall) {
        const message = `我没能打开摄像头：${failure.title}。${failure.message} 你仍可以留在通话里，用字幕和按钮完成教程。`;
        setCallView("call");
        setCallStatus("listening");
        updateCallTurns([createConversationTurn("assistant", message)]);
        dispatch({
          type: "RETURN_TO_CALL",
          currentStepIndex: stepAtStart,
          returnPhase: fallbackPhaseAtStart
        });
        speakCallText(message);
      } else if (source === "guide") {
        setCallView("idle");
        dispatch({ type: "USE_FALLBACK", reason: `${failure.title}：${failure.message} 已回到当前无相机步骤。`, currentStepIndex: stepAtStart });
      } else {
        returnHome(`${failure.title}：${failure.message}`);
      }
      return false;
    } finally {
      if (cameraStartTokenRef.current === cameraStartToken) {
        cameraStartInFlightRef.current = false;
      }
    }
  }, [cleanupSession, resetAssistantCall, returnHome, speakCallText, updateCallTurns]);

  const startAssistantCall = useCallback((selectedRoutine?: RoutineSpec) => {
    if (callView !== "idle") return;
    callCommandDraftRef.current.text = "";
    // AssistantHomePanel passes this callback directly to a button's
    // onClick, so React supplies a MouseEvent at runtime. Only treat an
    // argument as a routine when it actually has the routine contract; this
    // keeps the callback safe for both the no-argument and explicit-routine
    // entry points.
    const routine = isUsableRoutine(selectedRoutine)
      ? selectedRoutine
      : activeRoutineRef.current;
    const now = Date.now();
    invalidateSpeech();
    const openingGeneration = speechGenerationRef.current;
    callViewRef.current = "call";
    callMutedRef.current = false;
    callPausedRef.current = false;
    setActiveTab("assistant");
    setCallView("call");
    setCallStartedAt(now);
    setCallMuted(false);
    setCallPaused(false);
    setCallStatus("connecting");
    callTransitionStepRef.current = undefined;
    callTransitionLockedUntilRef.current = 0;
    completionCommittedRef.current = false;
    if (routine !== activeRoutineRef.current) {
      activeRoutineRef.current = routine;
      setActiveRoutine(routine);
    }
    dispatch({ type: "START_COMPANION" });
    const firstStep = routine.steps[0];
    const opening = [
      createConversationTurn("assistant", assistantGreeting(routine, stateRef.current.speechPersona), undefined, now),
      createConversationTurn("assistant", routineIntroTurn(routine), undefined, now + 1),
      createConversationTurn("assistant", stepConversationText(firstStep, 0, routine.steps.length), firstStep.id, now + 2)
    ];
    setCallTurns(opening);
    if (stateRef.current.ttsEnabled && stateRef.current.speechProvider === "minimax") {
      // Run the silent unlock from the user's click. The actual fixed MP3 may
      // finish downloading after the transient iOS activation window.
      void cloudSpeechRef.current?.unlock();
    }
    window.setTimeout(() => {
      // Lead with the actionable first step. Greeting and routine context stay
      // visible in the transcript, while a selected fixed MiniMax persona can
      // use its reviewed step asset instead of falling back to a generic voice.
      // The generation guard prevents a zero-delay callback from speaking
      // after the user has already hung up or switched routines.
      if (mountedRef.current && speechGenerationRef.current === openingGeneration) {
        speakCallText(opening[2].text, firstStep);
      }
    }, 0);
  }, [callView, invalidateSpeech, speakCallText]);

  const finishAssistantCall = useCallback(() => {
    resetAssistantCall();
    setActiveTab("assistant");
  }, [resetAssistantCall]);

  const handleCallIntent = useCallback((intent: CallIntent, userText?: string) => {
    const routine = activeRoutineRef.current;
    const current = stateRef.current;
    const now = Date.now();
    const addUser = (text: string) => updateCallTurns([createConversationTurn("user", userText?.trim() || text, undefined, now)]);
    const addAssistant = (text: string, stepId?: string, shouldSpeak = true) => {
      const turn = createConversationTurn("assistant", text, stepId, now + 1);
      updateCallTurns([turn]);
      if (shouldSpeak) {
        const step = stepId ? routine.steps.find((candidate) => candidate.id === stepId) : undefined;
        speakCallText(text, step);
      }
    };

    if ((intent === "next_step" || intent === "prev_step") &&
      !["guiding", "paused", "fallbackTutorial", "review"].includes(current.phase)) {
      addUser(intent === "next_step" ? "下一步" : "上一步");
      addAssistant("镜面还在准备中，请先返回镜面确认画面并开始教程；也可以关闭摄像头，继续当前步骤。");
      return;
    }

    switch (intent) {
      case "open_camera":
        addUser("打开摄像头");
        setCallStatus("connecting");
        void startCamera("call");
        return;
      case "close_camera":
        addUser("关掉摄像头");
        if (current.mode === "camera") {
          // Stop every track and Worker before returning to the call. The
          // assistant remains available, but no camera frame can continue in
          // the background after the user says they are done with the mirror.
          cleanupSession();
          dispatch({
            type: "RETURN_TO_CALL",
            currentStepIndex: current.currentStepIndex,
            returnPhase:
              current.phase === "review" ||
              ((current.phase === "precheck" || current.phase === "cameraStarting") &&
                cameraEntryRef.current.fallbackPhase === "review")
                ? "review"
                : "fallbackTutorial"
          });
        }
        setCallView("call");
        addAssistant("好的，先回到通话里。你仍然可以按文字和语音提示完成教程。", undefined);
        return;
      case "repeat_step": {
        addUser("再讲一遍");
        const index = Math.min(current.currentStepIndex, routine.steps.length - 1);
        const step = routine.steps[index];
        addAssistant(`没关系，我再说一次。${stepConversationText(step, index, routine.steps.length)}`, step.id);
        return;
      }
      case "prev_step": {
        if (current.currentStepIndex <= 0) {
          addUser("上一步");
          addAssistant("现在已经是第一步了。需要的话，我可以再讲一遍。", routine.steps[0]?.id);
          return;
        }
        const transitionNow = performance.now();
        const protectRepeatedQuickAction = userText === undefined;
        if (
          callTransitionStepRef.current === current.currentStepIndex ||
          (protectRepeatedQuickAction && transitionNow < callTransitionLockedUntilRef.current)
        ) return;
        callTransitionStepRef.current = current.currentStepIndex;
        callTransitionLockedUntilRef.current = protectRepeatedQuickAction ? transitionNow + 350 : 0;
        addUser("上一步");
        const index = Math.max(0, current.currentStepIndex - 1);
        const step = routine.steps[index];
        if (
          current.phase === "guiding" ||
          current.phase === "paused" ||
          current.phase === "review" ||
          current.phase === "fallbackTutorial"
        ) previousStepRef.current();
        addAssistant(`好，我们回到第 ${index + 1} 步。${step.title}。${step.instruction}`, step.id);
        return;
      }
      case "next_step": {
        const transitionNow = performance.now();
        const protectRepeatedQuickAction = userText === undefined;
        if (
          callTransitionStepRef.current === current.currentStepIndex ||
          (protectRepeatedQuickAction && transitionNow < callTransitionLockedUntilRef.current)
        ) return;
        const lastStepIndex = routine.steps.length - 1;
        const sessionOwnsStepProgress =
          current.phase === "guiding" ||
          current.phase === "paused" ||
          current.phase === "fallbackTutorial";
        // The call-only path used to stop at the review copy and tell the user
        // to hang up. Treat the next explicit confirmation as completion so
        // the most prominent companion flow reaches the same completion and
        // privacy-confirmation screen as the visual tutorial.
        if (
          current.phase === "review" ||
          (!sessionOwnsStepProgress && current.currentStepIndex >= lastStepIndex)
        ) {
          callTransitionStepRef.current = current.currentStepIndex;
          callTransitionLockedUntilRef.current = protectRepeatedQuickAction ? transitionNow + 350 : 0;
          addUser("完成教程");
          completeRoutineRef.current();
          return;
        }
        callTransitionStepRef.current = current.currentStepIndex;
        callTransitionLockedUntilRef.current = protectRepeatedQuickAction ? transitionNow + 350 : 0;
        addUser("下一步");
        if (current.phase === "guiding" || current.phase === "paused" || current.phase === "fallbackTutorial") {
          const currentStep = routine.steps[Math.min(current.currentStepIndex, routine.steps.length - 1)];
          if (currentStep) {
            updateCallTurns([createConversationTurn("assistant", `小贴士：${stepTipText(currentStep)}`, currentStep.id, now + 1)]);
          }
          advanceStep("manual");
          const nextIndex = Math.min(routine.steps.length - 1, current.currentStepIndex + 1);
          const nextStep = routine.steps[nextIndex];
          addAssistant(
            nextStep && nextIndex !== current.currentStepIndex
              ? `好的，按你的节奏继续。${stepConversationText(nextStep, nextIndex, routine.steps.length)}`
              : "好的，按你的节奏继续下一步。",
            nextStep?.id
          );
          return;
        }
        const currentCallStepIndex = current.currentStepIndex;
        const nextIndex = Math.min(routine.steps.length - 1, currentCallStepIndex + 1);
        const previous = routine.steps[currentCallStepIndex];
        if (previous && nextIndex !== currentCallStepIndex) {
          updateCallTurns([createConversationTurn("assistant", `小贴士：${stepTipText(previous)}`, previous.id, now + 1)]);
        }
        const step = routine.steps[nextIndex];
        addAssistant(nextIndex === currentCallStepIndex
          ? "这已经是当前最后一步了。觉得舒服就可以停下来，或者说“挂断”。"
          : nextIndex === routine.steps.length - 1
            ? `我们来到最后一步，${stepConversationText(step, nextIndex, routine.steps.length)}`
            : `好，进入第 ${nextIndex + 1} 步。${stepConversationText(step, nextIndex, routine.steps.length)}`, step.id);
        return;
      }
      case "pause":
        addUser("暂停");
        callPausedRef.current = true;
        speechRef.current?.pause();
        cloudSpeechRef.current?.pause();
        setCallPaused(true);
        if (current.phase === "guiding") {
          dispatch({ type: "PAUSE" });
          const locked = enterGestureCooldown(gestureRef.current, performance.now());
          gestureRef.current = locked;
          setGesture(locked);
          framePumpRef.current?.stop();
          uiFrameMonitorRef.current.stop();
        }
        setCallStatus("muted");
        addAssistant("好的，我先停在这里。准备好时点“继续”，我们接着来。", undefined, false);
        return;
      case "resume":
        addUser("继续");
        callPausedRef.current = false;
        setCallPaused(false);
        setCallStatus("listening");
        addAssistant("好，我们继续。你可以慢慢来。", undefined, false);
        if (current.phase === "paused") {
          dispatch({ type: "RESUME" });
        }
        if (callMutedRef.current) {
          setCallStatus("muted");
          return;
        }
        if (!resumeCurrentSpeech()) {
          speakCallText("好，我们继续。你可以慢慢来。");
        }
        return;
      case "set_slow":
        addUser("慢一点");
        invalidateSpeech();
        dispatch({ type: "SET_RATE", rate: 0.75 });
        addAssistant("好的，我把语速放慢到 0.75 倍；你跟着自己的节奏就好。", undefined);
        return;
      case "set_fast":
        addUser("快一点");
        invalidateSpeech();
        dispatch({ type: "SET_RATE", rate: 1.25 });
        addAssistant("好的，我稍微加快一点；需要我放慢时随时告诉我。", undefined);
        return;
      case "set_loud":
        addUser("大声一点");
        setCallLoud(true);
        speechRef.current?.setVolume(1);
        cloudSpeechRef.current?.setVolume(1);
        addAssistant("好的，我把播放音量调大了。字幕也会一直保留。", undefined);
        return;
      case "set_quiet":
        addUser("小声一点");
        setCallLoud(false);
        speechRef.current?.setVolume(0.85);
        cloudSpeechRef.current?.setVolume(0.85);
        addAssistant("好的，我把音量调回舒适一些。", undefined);
        return;
      case "switch_routine":
        addUser("换一套妆容");
        returnHome("已回到妆容选择；选好后可以重新呼叫小愈。");
        setActiveTab("looks");
        return;
      case "hangup":
        addUser("挂断");
        finishAssistantCall();
        returnHome(current.mode === "camera"
            ? "通话已结束，摄像头与实时分析均已关闭。"
            : "通话已结束；本次没有开启摄像头。"
        );
        return;
      case "unknown":
        addUser("未识别指令");
        addAssistant(unknownIntentResponse());
        return;
    }
  }, [advanceStep, cleanupSession, finishAssistantCall, invalidateSpeech, resumeCurrentSpeech, returnHome, speakCallText, startCamera, updateCallTurns]);

  const handleCallText = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_CALL_COMMAND_LENGTH) {
      const message = `内容超过 ${MAX_CALL_COMMAND_LENGTH} 字，尚未执行。请用一句简短的话重试。`;
      updateCallTurns([createConversationTurn("assistant", message)]);
      speakCallText(message);
      return;
    }
    handleCallIntent(
      parseCallIntent(trimmed, {
        // Muting only suppresses playback. It must not change “继续” into a
        // resume command, because a muted user still expects the next step.
        paused: stateRef.current.phase === "paused" || callPausedRef.current
      }),
      trimmed
    );
  }, [handleCallIntent, speakCallText, updateCallTurns]);

  const interruptCallSpeech = useCallback(() => {
    // Voice input is an explicit barge-in action. Stop both engines before the
    // browser begins listening so the recognizer cannot transcribe our own TTS.
    invalidateSpeech();
    setCallStatus(callMutedRef.current || callPausedRef.current ? "muted" : "listening");
  }, [invalidateSpeech]);

  const toggleCallMute = useCallback(() => {
    const next = !(callMutedRef.current || !stateRef.current.ttsEnabled);
    callMutedRef.current = next;
    setCallMuted(next);
    invalidateSpeech();
    // This explicit playback choice also releases the global "captions only"
    // setting; entering a call alone still respects that saved preference.
    if (!next && !stateRef.current.ttsEnabled) dispatch({ type: "SET_TTS", enabled: true });
    setCallStatus(next || callPausedRef.current ? "muted" : "listening");
  }, [invalidateSpeech]);

  const toggleCallLoud = useCallback(() => {
    setCallLoud((loud) => {
      const next = !loud;
      speechRef.current?.setVolume(next ? 1 : 0.85);
      cloudSpeechRef.current?.setVolume(next ? 1 : 0.85);
      return next;
    });
  }, []);

  const cancelCameraStart = useCallback(() => {
    const entry = cameraEntryRef.current;
    const returningToCall = entry.source === "call" && callView === "camera" && callStartedAt !== undefined;
    cleanupSession();
    if (returningToCall) {
      setCallView("call");
      setCallStatus("listening");
      dispatch({
        type: "RETURN_TO_CALL",
        currentStepIndex: entry.stepIndex,
        returnPhase: entry.fallbackPhase
      });
      const message = "好的，先不打开摄像头。我们留在通话里，用字幕和按钮继续。";
      updateCallTurns([createConversationTurn("assistant", message)]);
      speakCallText(message);
    } else if (entry.source === "guide") {
      setCallView("idle");
      dispatch({
        type: "USE_FALLBACK",
        currentStepIndex: entry.stepIndex,
        reason: "已取消开启镜面；仍停留在当前步骤。"
      });
    } else {
      returnHome("已取消摄像头授权；没有读取或保存任何画面。");
    }
  }, [callStartedAt, callView, cleanupSession, returnHome, speakCallText, updateCallTurns]);

  const retryVisionLoad = useCallback(() => {
    const sessionId = activeSessionRef.current;
    if (!sessionId || !navigator.onLine) return;
    setVisionRetryCount((count) => count + 1);
    setVisionLoadProgress(undefined);
    dispatch({ type: "SET_NOTICE", notice: "正在重新连接并下载本地分析资源；镜面保持开启。" });
    startWorkerRef.current(sessionId, true);
  }, []);

  const closeMirrorAndContinue = useCallback(() => {
    const current = stateRef.current;
    const stepIndex = current.currentStepIndex;
    const returnPhase =
      current.phase === "review" ||
      ((current.phase === "precheck" || current.phase === "cameraStarting") &&
        cameraEntryRef.current.fallbackPhase === "review")
        ? "review"
        : "fallbackTutorial";
    const returningToCall = callView === "camera" && callStartedAt !== undefined;
    cleanupSession();
    if (returningToCall) {
      setCallView("call");
      setCallStatus("listening");
      dispatch({ type: "RETURN_TO_CALL", currentStepIndex: stepIndex, returnPhase });
      const message = "镜面已经关闭。我们保留当前步骤，继续用字幕、语音和按钮完成。";
      updateCallTurns([createConversationTurn("assistant", message)]);
      speakCallText(message);
      return;
    }
    setCallView("idle");
    dispatch({
      type: "USE_FALLBACK",
      currentStepIndex: stepIndex,
      returnPhase,
      reason: "镜面已关闭；当前步骤和进度已保留。"
    });
  }, [callStartedAt, callView, cleanupSession, speakCallText, updateCallTurns]);

  const requestExit = useCallback(() => {
    exitReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const owner = playbackOwnerRef.current;
    const shouldResume = owner === "minimax"
      ? cloudSpeechStatusRef.current.speaking || cloudSpeechStatusRef.current.paused || cloudSpeechStatusRef.current.loading
      : owner === "local" && speechStatusRef.current.speaking;
    // Pause synchronously; a failed pending clip must not fall back to local
    // speech while the exit dialog is opening.
    speechGenerationRef.current += 1;
    resumeSpeechAfterExitRef.current = { generation: speechGenerationRef.current, owner, shouldResume };
    speechRef.current?.pause();
    cloudSpeechRef.current?.pause();
    const locked = enterGestureCooldown(gestureRef.current, performance.now());
    gestureRef.current = locked;
    setGesture(locked);
    framePumpRef.current?.stop();
    uiFrameMonitorRef.current.stop();
    dispatch({ type: "REQUEST_EXIT" });
  }, []);

  const cancelExit = useCallback(() => {
    const pendingResume = resumeSpeechAfterExitRef.current;
    const returnPhase = stateRef.current.resumePhase;
    const returnFocus = exitReturnFocusRef.current;
    dispatch({ type: "CANCEL_EXIT" });
    window.setTimeout(() => {
      if (resumeSpeechAfterExitRef.current !== pendingResume) return;
      resumeSpeechAfterExitRef.current = undefined;
      if (!mountedRef.current || stateRef.current.phase !== returnPhase) return;
      if (returnFocus?.isConnected) returnFocus.focus();
      if (pendingResume?.shouldResume &&
        pendingResume.generation === speechGenerationRef.current &&
        pendingResume.owner === playbackOwnerRef.current &&
        (returnPhase === "guiding" || returnPhase === "fallbackTutorial" || returnPhase === "review")) {
        resumeCurrentSpeech();
      }
    }, 0);
  }, [resumeCurrentSpeech]);

  const confirmExit = useCallback(() => {
    returnHome("已退出教程，摄像头与实时分析均已关闭。");
  }, [returnHome]);

  const completeRoutine = useCallback(() => {
    if (completionCommittedRef.current || stateRef.current.phase !== "review") return;
    completionCommittedRef.current = true;
    cleanupSession();
    resetAssistantCall();
    setSessionStats((current) => ({
      ...current,
      completedRoutines: current.completedRoutines + 1,
      checkIns: current.checkIns + 1
    }));
    dispatch({ type: "COMPLETE" });
  }, [cleanupSession, resetAssistantCall]);
  completeRoutineRef.current = completeRoutine;

  const previousStep = useCallback(() => {
    const current = stateRef.current;
    const expectedStepIndex = current.currentStepIndex;
    invalidateSpeech();
    if (current.phase === "paused") dispatch({ type: "RESUME" });
    callPausedRef.current = false;
    setCallPaused(false);
    const locked = enterGestureCooldown(gestureRef.current, performance.now());
    gestureRef.current = locked;
    setGesture(locked);
    dispatch({ type: "PREVIOUS_STEP", expectedStepIndex });
  }, [invalidateSpeech]);
  previousStepRef.current = previousStep;

  const stopSpeech = useCallback(() => {
    // Invalidate an in-flight cloud request as well as the media element. A
    // late network response must not fall back to local speech after the user
    // explicitly pressed Stop.
    // Keep this step acknowledged: a later pause or cancelled exit must not
    // make the automatic narration effect recreate an explicitly stopped clip.
    invalidateSpeech(true);
  }, [invalidateSpeech]);

  const replaySpeech = useCallback(() => {
    const current = stateRef.current;
    const routine = activeRoutineRef.current;
    const step = current.phase === "review"
      ? routine.steps[routine.steps.length - 1]
      : routine.steps[Math.min(current.currentStepIndex, routine.steps.length - 1)];
    if (!canPlaySpeech() || current.phase === "paused" || !step) return;
    invalidateSpeech(true);
    const generation = speechGenerationRef.current;
    if (current.speechProvider === "minimax") {
      const request = cloudSpeechRequest(routine, step, current.speechPersona);
      if (cloudSpeechRef.current?.canSpeak(request)) {
        playbackOwnerRef.current = "minimax";
        void cloudSpeechRef.current.speak(request, current.speechRate).then((played) => {
          const latest = stateRef.current;
          const latestRoutine = activeRoutineRef.current;
          const latestStep = latest.phase === "review"
            ? latestRoutine.steps[latestRoutine.steps.length - 1]
            : latestRoutine.steps[Math.min(latest.currentStepIndex, latestRoutine.steps.length - 1)];
          if (
            generation === speechGenerationRef.current &&
            !played &&
            mountedRef.current &&
            canPlaySpeech() && latest.phase !== "paused" &&
            callViewRef.current !== "call" &&
            latestRoutine.id === routine.id &&
            latestRoutine.version === routine.version &&
            latestStep?.id === step.id
          ) {
            const localPlayed = speakDeviceText(step.ttsText, current.speechRate);
            dispatch({
              type: "SET_NOTICE",
              notice: localPlayed
                ? "AI 语音暂时不可用，本步已改用设备语音。"
                : "AI 语音暂时不可用；请阅读持续字幕，仍可继续教程。"
            });
          }
        });
        return;
      }
    }
    speakDeviceText(step.ttsText, current.speechRate);
  }, [canPlaySpeech, invalidateSpeech, speakDeviceText]);

  const togglePause = useCallback(() => {
    const current = stateRef.current;
    if (current.phase === "paused") {
      callPausedRef.current = false;
      setCallPaused(false);
      dispatch({ type: "RESUME" });
      resumeCurrentSpeech();
    } else if (current.phase === "guiding") {
      if (callViewRef.current !== "idle") {
        callPausedRef.current = true;
        setCallPaused(true);
      }
      dispatch({ type: "PAUSE" });
      const locked = enterGestureCooldown(gestureRef.current, performance.now());
      gestureRef.current = locked;
      setGesture(locked);
      framePumpRef.current?.stop();
      uiFrameMonitorRef.current.stop();
      speechRef.current?.pause();
      cloudSpeechRef.current?.pause();
    }
  }, [resumeCurrentSpeech]);

  useEffect(() => {
    const service = new SpeechService((status) => {
      speechStatusRef.current = status;
      if (mountedRef.current) setSpeechStatus(status);
    });
    speechRef.current = service;
    const initialStatus = {
      supported: service.supported,
      localChineseVoice: service.hasLocalChineseVoice,
      voiceOptions: service.voiceOptions,
      selectedVoiceURI: service.selectedVoiceURI,
      selectedVoiceName: service.voiceOptions.find((voice) => voice.voiceURI === service.selectedVoiceURI)?.name,
      speaking: false,
      paused: false
    };
    speechStatusRef.current = initialStatus;
    setSpeechStatus(initialStatus);
    const cloudService = new CloudSpeechService((status) => {
      cloudSpeechStatusRef.current = status;
      if (mountedRef.current) setCloudSpeechStatus(status);
    });
    cloudSpeechRef.current = cloudService;
    void cloudService.initialize();
    return () => {
      service.dispose();
      cloudService.dispose();
      speechRef.current = undefined;
      cloudSpeechRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    callTransitionStepRef.current = undefined;
  }, [state.currentStepIndex, state.phase]);

  useEffect(() => {
    if (callView === "idle") return;
    if (!state.ttsEnabled || callMuted || callPaused || state.phase === "paused") {
      setCallStatus("muted");
      return;
    }
    const cloudSpeaking = playbackOwnerRef.current === "minimax" && (cloudSpeechStatus.speaking || cloudSpeechStatus.loading);
    const localSpeaking = playbackOwnerRef.current === "local" && speechStatus.speaking && !speechStatus.paused;
    if (cloudSpeaking || localSpeaking) setCallStatus("speaking");
    else if (callView === "camera") setCallStatus("camera");
    else setCallStatus("listening");
  }, [callMuted, callPaused, callView, cloudSpeechStatus.loading, cloudSpeechStatus.speaking, speechStatus.paused, speechStatus.speaking, state.phase, state.ttsEnabled]);

  useEffect(() => {
    const shouldRenderVideo =
      pageVisible &&
      state.mode === "camera" &&
      isLiveCameraPhase(displayPhase) &&
      Boolean(stream);
    const video = videoRef.current;
    const client = workerRef.current;
    if (!shouldRenderVideo || !video || !stream) return;
    let cancelled = false;
    video.srcObject = stream;
    void video.play().then(() => {
      if (cancelled || !client || !faceReadyRef.current || workerRef.current !== client) return;
      framePumpRef.current?.stop();
      const pump = new FramePump(
        video,
        client,
        stateRef.current.qualityLevel,
        () => enterMirrorFallbackRef.current("浏览器无法稳定读取分析帧；已保留镜面并切换为按钮教程。")
      );
      framePumpRef.current = pump;
      if (!document.hidden && callViewRef.current !== "call" && isVisionInferencePhase(stateRef.current.phase)) {
        visionResultsAfterRef.current = performance.now();
        uiFrameMonitorRef.current.start();
        pump.start();
      } else {
        uiFrameMonitorRef.current.stop();
      }
    }).catch(() => {
      if (!cancelled) {
        returnHome("摄像头已经授权，但 Safari 无法播放画面。请关闭其他相机页面、确认网站摄像头权限后重试。");
      }
    });
    return () => {
      cancelled = true;
      framePumpRef.current?.stop();
      if (framePumpRef.current && videoRef.current !== video) framePumpRef.current = undefined;
    };
  }, [displayPhase, pageVisible, returnHome, stream, workerEpoch, state.mode, state.phase]);

  useEffect(() => {
    // The mirror keeps its live track while the expanded conversation owns
    // input. Suspend capture and gestures without reattaching the video.
    visionResultsAfterRef.current = performance.now();
    if (pageVisible && callView !== "call" && state.mode === "camera" &&
      isVisionInferencePhase(state.phase) && faceReadyRef.current) {
      uiFrameMonitorRef.current.start();
      framePumpRef.current?.start();
    } else {
      framePumpRef.current?.stop();
      uiFrameMonitorRef.current.stop();
    }
  }, [callView, pageVisible, state.mode, state.phase, workerEpoch]);

  useEffect(() => {
    const client = workerRef.current;
    if (!client || state.mode !== "camera" || !faceReadyRef.current) return;
    const guidePhase = state.phase === "guiding";
    const guideNeedsHands =
      pageVisible && callView !== "call" &&
      state.qualityLevel === "preferred" &&
      guidePhase &&
      (state.gestureEnabled || currentStep.handTracking === "optional");
    // Do not download the ~5.8 MB Hand model during onboarding. It becomes
    // eligible only once the user enters guidance and either explicitly
    // enables the gesture or reaches a step with optional hand observation.
    const needsHandCapability = guideNeedsHands;
    if (needsHandCapability && !handPreloadedRef.current && !handPreparingRef.current) {
      handPreparingRef.current = true;
      setHandPreparing(true);
    } else if (!needsHandCapability && handPreparingRef.current) {
      handPreparingRef.current = false;
      setHandPreparing(false);
    }
    client.enableHands(needsHandCapability);
    if (!guideNeedsHands) {
      gestureRef.current = initialGestureState;
      setGesture(initialGestureState);
    }
  }, [callView, currentStep.handTracking, pageVisible, state.gestureEnabled, state.mode, state.phase, state.qualityLevel, workerEpoch]);

  useEffect(() => {
    guidanceTrackerRef.current.reset(currentStep.id);
    setGuidance(EMPTY_GUIDANCE);
    const nextZones =
      state.mode === "camera" && (state.phase === "guiding" || state.phase === "paused")
        ? buildTargetZones(currentStep, unpackLandmarks(snapshotRef.current.face?.landmarks))
        : [];
    zonesRef.current = nextZones;
    setZones(nextZones);
  }, [currentStep.id, state.mode, state.phase]);

  useEffect(() => {
    if (preflightAnnouncementTimerRef.current !== undefined) {
      window.clearTimeout(preflightAnnouncementTimerRef.current);
      preflightAnnouncementTimerRef.current = undefined;
    }
    if (state.phase !== "precheck") {
      lastPreflightAnnouncementRef.current = "";
      lastPreflightAnnouncementAtRef.current = 0;
      setPreflightAnnouncement(EMPTY_PREFLIGHT_ANNOUNCEMENT);
      return;
    }

    const message = preflight.primaryMessage.trim();
    if (!message || message === lastPreflightAnnouncementRef.current) return;
    const announce = () => {
      if (!mountedRef.current) return;
      lastPreflightAnnouncementRef.current = message;
      lastPreflightAnnouncementAtRef.current = performance.now();
      setPreflightAnnouncement(message);
      preflightAnnouncementTimerRef.current = undefined;
    };
    const elapsed = performance.now() - lastPreflightAnnouncementAtRef.current;
    if (lastPreflightAnnouncementAtRef.current === 0 || elapsed >= GUIDANCE_ANNOUNCEMENT_INTERVAL_MS) {
      announce();
      return;
    }
    preflightAnnouncementTimerRef.current = window.setTimeout(
      announce,
      GUIDANCE_ANNOUNCEMENT_INTERVAL_MS - elapsed
    );
    return () => {
      if (preflightAnnouncementTimerRef.current !== undefined) {
        window.clearTimeout(preflightAnnouncementTimerRef.current);
        preflightAnnouncementTimerRef.current = undefined;
      }
    };
  }, [preflight.primaryMessage, state.phase]);

  useEffect(() => {
    if (guidanceAnnouncementTimerRef.current !== undefined) {
      window.clearTimeout(guidanceAnnouncementTimerRef.current);
      guidanceAnnouncementTimerRef.current = undefined;
    }

    if (state.mode !== "camera" || state.phase !== "guiding") {
      lastGuidanceAnnouncementRef.current = "";
      lastGuidanceAnnouncementAtRef.current = 0;
      setGuidanceAnnouncement(EMPTY_GUIDANCE.message);
      return;
    }

    const message = guidance.message.trim();
    if (!message || message === lastGuidanceAnnouncementRef.current) return;

    const announce = () => {
      if (!mountedRef.current) return;
      lastGuidanceAnnouncementRef.current = message;
      lastGuidanceAnnouncementAtRef.current = performance.now();
      setGuidanceAnnouncement(message);
      guidanceAnnouncementTimerRef.current = undefined;
    };
    const elapsed = performance.now() - lastGuidanceAnnouncementAtRef.current;
    if (lastGuidanceAnnouncementAtRef.current === 0 || elapsed >= GUIDANCE_ANNOUNCEMENT_INTERVAL_MS) {
      announce();
      return;
    }

    guidanceAnnouncementTimerRef.current = window.setTimeout(
      announce,
      GUIDANCE_ANNOUNCEMENT_INTERVAL_MS - elapsed
    );
    return () => {
      if (guidanceAnnouncementTimerRef.current !== undefined) {
        window.clearTimeout(guidanceAnnouncementTimerRef.current);
        guidanceAnnouncementTimerRef.current = undefined;
      }
    };
  }, [guidance.message, state.mode, state.phase]);

  useLayoutEffect(() => {
    stepEnteredAtRef.current = performance.now();
    handSmootherRef.current.reset();
  }, [currentStep.id]);

  useEffect(() => {
    const handleOnline = () => setNetworkOnline(true);
    const handleOffline = () => setNetworkOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (state.phase !== "cameraStarting" || !stream) {
      setVisionLoadingSeconds(0);
      return;
    }
    const startedAt = performance.now();
    const update = () => setVisionLoadingSeconds(Math.floor((performance.now() - startedAt) / 1_000));
    update();
    const handle = window.setInterval(update, 1_000);
    return () => window.clearInterval(handle);
  }, [state.phase, stream]);

  useEffect(() => {
    if (state.phase !== "precheck" || callView === "call" || !pageVisible) {
      setStableProgress(0);
      setPreflightFrameFresh(false);
      return;
    }
    let startedAt: number | undefined;
    let previousFrameAtMs: number | undefined;
    const update = () => {
      const now = performance.now();
      const capturedAtMs = faceCapturedAtRef.current;
      const fresh = capturedAtMs !== undefined && capturedAtMs >= visionResultsAfterRef.current &&
        now - capturedAtMs <= 250;
      setPreflightFrameFresh(fresh);
      // Check the capture clock even when no new Worker message arrives. Keep
      // checking after 100%, since a frozen video need not arm the watchdog.
      const interrupted = capturedAtMs !== undefined && previousFrameAtMs !== undefined &&
        capturedAtMs - previousFrameAtMs > 250;
      previousFrameAtMs = capturedAtMs;
      if (!fresh || !evaluatePreflight(snapshotRef.current).allGood) {
        startedAt = undefined;
        setStableProgress(0);
        return;
      }
      if (startedAt === undefined || interrupted) startedAt = now;
      setStableProgress(Math.min(1, (now - startedAt) / 800));
    };
    update();
    const handle = window.setInterval(update, 80);
    return () => window.clearInterval(handle);
  }, [callView, pageVisible, preflight.allGood, state.phase]);

  useEffect(() => {
    const localService = speechRef.current;
    const cloudService = cloudSpeechRef.current;
    if (!localService || !cloudService) return;
    // The expanded call surface owns its own event-aware speech. Keep the
    // reducer-backed guide silent only while that modal is open; in compact
    // camera mode the visible guide must still speak after its own button or
    // gesture advances a step.
    if (callView === "call") return;
    if (!state.ttsEnabled || callMuted || !pageVisible) {
      invalidateSpeech();
      return;
    }
    if (callPaused || state.phase === "paused" || state.phase === "exiting") {
      localService.pause();
      cloudService.pause();
      return;
    }
    let key = "";
    let step: StepSpec | undefined;
    if (state.phase === "guiding" || state.phase === "fallbackTutorial") {
      step = currentStep;
    } else if (state.phase === "review") {
      step = activeRoutine.steps[activeRoutine.steps.length - 1];
    }
    if (!step) return;
    key = `${state.speechProvider}:${state.speechPersona}:${activeRoutine.id}:${activeRoutine.version}:${step.id}:${state.speechRate}:${step.ttsText}`;
    if (key === lastSpokenKeyRef.current) return;

    invalidateSpeech();
    const generation = speechGenerationRef.current;
    if (state.speechProvider === "minimax") {
      if (!cloudSpeechStatus.configLoaded) return;
      const request = cloudSpeechRequest(activeRoutine, step, state.speechPersona);
      if (cloudService.canSpeak(request)) {
        lastSpokenKeyRef.current = key;
        playbackOwnerRef.current = "minimax";
        void cloudService.speak(request, state.speechRate).then((played) => {
          if (generation === speechGenerationRef.current && !played && mountedRef.current &&
            lastSpokenKeyRef.current === key && canPlaySpeech() &&
            stateRef.current.phase !== "paused" && callViewRef.current !== "call") {
            const localPlayed = speakDeviceText(step.ttsText, state.speechRate);
            dispatch({
              type: "SET_NOTICE",
              notice: localPlayed
                ? "AI 语音暂时不可用，本步已改用设备语音。"
                : "AI 语音暂时不可用；请阅读持续字幕，仍可继续教程。"
            });
          }
        });
        return;
      }
    }
    if (speakDeviceText(step.ttsText, state.speechRate)) {
      lastSpokenKeyRef.current = key;
    }
  }, [
    currentStep.id,
    currentStep.ttsText,
    activeRoutine,
    speechStatus.localChineseVoice,
    cloudSpeechStatus.configLoaded,
    cloudSpeechStatus.dynamicAvailable,
    cloudSpeechStatus.fixedAssetCount,
    state.phase,
    state.speechPersona,
    state.speechProvider,
    state.speechRate,
    state.ttsEnabled,
    callView,
    callMuted,
    callPaused,
    pageVisible,
    canPlaySpeech,
    invalidateSpeech,
    speakDeviceText
  ]);

  useEffect(() => {
    if (state.phase === "completed") cleanupSession();
  }, [cleanupSession, state.phase]);

  useEffect(() => {
    if (
      state.phase !== "cameraStarting" &&
      state.phase !== "precheck" &&
      state.phase !== "routineIntro" &&
      state.phase !== "review" &&
      state.phase !== "completed" &&
      state.phase !== "fatalError"
    ) {
      return;
    }
    const handle = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("#main-content h1")?.focus();
    });
    return () => window.cancelAnimationFrame(handle);
  }, [state.phase]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        callViewRef.current === "call" ||
        event.altKey || event.ctrlKey || event.metaKey || isEditableTarget(event.target)) return;
      if (stateRef.current.phase === "exiting") {
        if (event.key === "Escape") {
          event.preventDefault();
          cancelExit();
          return;
        }
        if (event.key === "Tab") {
          const buttons = Array.from(document.querySelectorAll<HTMLElement>(".exit-dialog button:not([disabled])"));
          if (!buttons.length) return;
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          const dialog = document.querySelector(".exit-dialog");
          if (!dialog?.contains(document.activeElement)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
        return;
      }
      const phase = stateRef.current.phase;
      if (event.key === "Escape" && isLiveCameraPhase(phase)) {
        event.preventDefault();
        requestExit();
        return;
      }
      if (phase !== "guiding" && phase !== "paused" && phase !== "fallbackTutorial" && phase !== "review") return;
      if (event.repeat && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        previousStep();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        if (phase === "review") {
          if (reviewComfort === "adjust") previousStep();
          else completeRoutine();
        } else {
          advanceStep();
        }
      } else if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (stateRef.current.ttsEnabled) replaySpeech();
      } else if (event.key.toLowerCase() === "p" && (phase === "guiding" || phase === "paused")) {
        event.preventDefault();
        togglePause();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [advanceStep, cancelExit, completeRoutine, previousStep, replaySpeech, requestExit, reviewComfort, togglePause]);

  useEffect(() => {
    const handleVisibility = () => {
      const isVisible = !document.hidden;
      setPageVisible(isVisible);
      if (!isVisible) invalidateSpeech();
      if (!activeSessionRef.current || stateRef.current.mode !== "camera") return;
      if (!isVisible) {
        framePumpRef.current?.stop();
        uiFrameMonitorRef.current.stop();
        const locked = enterGestureCooldown(gestureRef.current, performance.now());
        gestureRef.current = locked;
        setGesture(locked);
        if (faceReadyRef.current && isLiveCameraPhase(stateRef.current.phase)) {
          const returnPhase = postPrecheckPhaseFor(stateRef.current);
          resetVisionView();
          dispatch({
            type: "REENTER_PRECHECK",
            returnPhase,
            notice: "页面曾切换到后台；请重新确认画面后继续当前步骤。"
          });
        }
        if (hiddenTimerRef.current !== undefined) window.clearTimeout(hiddenTimerRef.current);
        hiddenTimerRef.current = window.setTimeout(() => {
          returnHome("页面在后台停留超过 30 秒，已为保护隐私关闭摄像头。");
        }, 30_000);
      } else {
        if (hiddenTimerRef.current !== undefined) {
          window.clearTimeout(hiddenTimerRef.current);
          hiddenTimerRef.current = undefined;
        }
      }
    };
    const handlePageHide = () => cleanupRef.current(false);
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || stateRef.current.mode !== "camera") return;
      returnHome("页面已从浏览器缓存恢复；此前的摄像头会话已经安全关闭。");
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [invalidateSpeech, resetVisionView, returnHome]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupRef.current(false);
    };
  }, []);

  const setTts = (enabled: boolean) => {
    invalidateSpeech();
    dispatch({ type: "SET_TTS", enabled });
  };
  const setRate = (rate: 0.75 | 1 | 1.25) => {
    invalidateSpeech();
    dispatch({ type: "SET_RATE", rate });
  };
  const setSpeechProvider = (provider: typeof state.speechProvider) => {
    invalidateSpeech();
    if (provider === "minimax") void cloudSpeechRef.current?.unlock();
    dispatch({ type: "SET_SPEECH_PROVIDER", provider });
  };
  const setSpeechPersona = (persona: typeof state.speechPersona) => {
    invalidateSpeech();
    dispatch({ type: "SET_SPEECH_PERSONA", persona });
  };
  const setVoice = useCallback((voiceURI: string) => {
    invalidateSpeech();
    speechRef.current?.selectVoice(voiceURI);
  }, [invalidateSpeech]);
  const setGestureEnabled = (enabled: boolean) => {
    const nextGesture = enabled
      ? enterGestureCooldown(gestureRef.current, performance.now())
      : initialGestureState;
    gestureRef.current = nextGesture;
    setGesture(nextGesture);
    if (!enabled) {
      handPreparingRef.current = false;
      setHandPreparing(false);
      setVisionLoadProgress((current) => current?.resource === "hand" ? undefined : current);
    }
    dispatch({ type: "SET_GESTURE", enabled });
  };
  const setFontScale = (scale: typeof state.fontScale) => dispatch({ type: "SET_FONT_SCALE", scale });
  const availableAiPersonas = useMemo(() => (["gentle", "cheerful", "concise"] as const).filter((persona) =>
    activeRoutine.steps.every((step) =>
      cloudSpeechRef.current?.canSpeak(cloudSpeechRequest(activeRoutine, step, persona)) === true
    )
  ), [activeRoutine, cloudSpeechStatus.configLoaded, cloudSpeechStatus.dynamicAvailable, cloudSpeechStatus.fixedAssetCount]);
  const availableAiPersonasKey = availableAiPersonas.join(",");
  const aiProviderAvailable = availableAiPersonas.length > 0;
  const aiSpeechAvailable = availableAiPersonas.includes(state.speechPersona);
  useEffect(() => {
    if (state.speechProvider !== "minimax" || !cloudSpeechStatus.configLoaded || aiSpeechAvailable) return;
    lastSpokenKeyRef.current = "";
    const availablePersona = availableAiPersonas[0];
    if (availablePersona) {
      invalidateSpeech();
      dispatch({ type: "SET_SPEECH_PERSONA", persona: availablePersona });
      dispatch({ type: "SET_NOTICE", notice: "原 AI 音色未生成，已切换到当前教程可用的陪伴风格。" });
    } else {
      invalidateSpeech();
      dispatch({ type: "SET_SPEECH_PROVIDER", provider: "local" });
      dispatch({ type: "SET_NOTICE", notice: "当前教程的 AI 语音不可用，已安全切回设备语音。" });
    }
  }, [aiSpeechAvailable, availableAiPersonasKey, cloudSpeechStatus.configLoaded, invalidateSpeech, state.speechProvider]);
  const speechPlaybackAvailable = speechStatus.localChineseVoice || (state.speechProvider === "minimax" && aiSpeechAvailable);
  const handPreparationStatus = handPreparing
    ? visionLoadProgress?.resource === "hand" && visionLoadProgress.stage === "retrying"
      ? "手势资源重试中 · 按钮可用"
      : visionLoadProgress?.resource === "hand" && visionLoadProgress.stage === "initializing"
        ? "正在本机初始化手势 · 按钮可用"
        : "手势准备中 · 位置提示稍候，按钮可用"
    : undefined;
  const startRoutine = async () => {
    const entry = stateRef.current;
    const routine = activeRoutineRef.current;
    const entryToken = cameraStartTokenRef.current;
    if (entry.phase !== "routineIntro") return;
    if (entry.ttsEnabled && entry.speechProvider === "minimax") await cloudSpeechRef.current?.unlock();
    if (!mountedRef.current || document.hidden ||
      stateRef.current.sessionId !== entry.sessionId || stateRef.current.phase !== entry.phase ||
      activeRoutineRef.current !== routine || cameraStartTokenRef.current !== entryToken) return;
    completionCommittedRef.current = false;
    dispatch({ type: "START_ROUTINE" });
    if (callPausedRef.current) dispatch({ type: "PAUSE" });
  };

  const selectHomeRoutine = useCallback((routine: RoutineSpec) => {
    setActiveRoutine(routine);
    setActiveTab("assistant");
  }, []);

  const introPanel = (
    <RoutineIntroPanel
      routine={activeRoutine}
      mode={state.mode}
      state={state}
      notice={state.notice}
      speechStatus={speechStatus}
      cloudSpeechStatus={cloudSpeechStatus}
      aiProviderAvailable={aiProviderAvailable}
      availableAiPersonas={availableAiPersonas}
      onStart={() => void startRoutine()}
      onExit={requestExit}
      onTts={setTts}
      onRate={setRate}
      onSpeechProvider={setSpeechProvider}
      onSpeechPersona={setSpeechPersona}
      onVoice={setVoice}
      onGesture={setGestureEnabled}
      onFontScale={setFontScale}
    />
  );

  const guidePanel = (
    <GuidePanel
      routine={activeRoutine}
      step={currentStep}
      currentStepIndex={state.currentStepIndex}
      paused={displayPhase === "paused"}
      guidance={guidance}
      guidanceAnnouncement={guidanceAnnouncement}
      mode={state.mode}
      notice={state.notice}
      ttsEnabled={state.ttsEnabled}
      speechAvailable={speechPlaybackAvailable && !callMuted && !callPaused && displayPhase !== "paused"}
      gestureEnabled={state.gestureEnabled}
      gestureAvailable={state.qualityLevel === "preferred"}
      onPrevious={previousStep}
      onNext={() => advanceStep()}
      onPause={togglePause}
      onReplay={replaySpeech}
      onStopSpeech={stopSpeech}
      onGesture={setGestureEnabled}
      onOpenCamera={() => void startCamera("guide")}
      onCloseCamera={closeMirrorAndContinue}
      onExit={requestExit}
    />
  );

  let content;
  const showHomeBehindCompanion =
    callView === "call" &&
    state.mode === "fallback" &&
    (displayPhase === "fallbackTutorial" ||
      displayPhase === "guiding" ||
      displayPhase === "paused" ||
      displayPhase === "review");
  if (state.phase === "consent" || showHomeBehindCompanion) {
    const homePanel = activeTab === "looks"
      ? (
        <ConsentScreen
          inspirationDraft={inspirationDraftRef.current}
          notice={state.notice}
          error={state.error}
          onCamera={() => void startCamera()}
          onFallback={() => enterFallback("已选择无相机教程；不会请求摄像头权限。")}
          onFontScale={setFontScale}
          fontScale={state.fontScale}
          cameraCapability={detectCameraCapability()}
          activeRoutine={activeRoutine}
          onUseRoutine={setActiveRoutine}
          onCallAssistant={startAssistantCall}
        />
      )
      : activeTab === "assistant"
        ? <AssistantHomePanel routine={activeRoutine} routines={allRoutines} state={state} onCall={startAssistantCall} onSelectRoutine={selectHomeRoutine} onTts={setTts} onRate={setRate} onSpeechProvider={setSpeechProvider} aiProviderAvailable={aiProviderAvailable} availableAiPersonas={availableAiPersonas} onPersona={setSpeechPersona} onFontScale={setFontScale} loud={callLoud} onToggleLoud={toggleCallLoud} />
        : activeTab === "community"
          ? <CommunityPanel session={homeMemory.community} onSessionChange={(community) => setHomeMemory((current) => ({ ...current, community }))} />
          : activeTab === "products"
            ? <ProductsPanel session={homeMemory.products} onSessionChange={(products) => setHomeMemory((current) => ({ ...current, products }))} />
            : <ProfilePanel state={state} onTts={setTts} onRate={setRate} onFontScale={setFontScale} stats={sessionStats} loud={callLoud} onToggleLoud={toggleCallLoud} />;
    content = (
      <div className="home-shell">
        {activeTab !== "looks" && state.notice && <p className="notice-card home-session-notice" role="status">{state.notice}</p>}
        {activeTab !== "looks" && state.error && <p className="error-card home-session-notice" role="alert">{state.error}</p>}
        <AppTabBar activeTab={activeTab} onChange={(tab) => {
          setActiveTab(tab);
          window.scrollTo({ top: 0, behavior: "instant" });
        }} />
        <div id="home-tabpanel" role="tabpanel" aria-labelledby={`home-tab-${activeTab}`} tabIndex={0}>
          {homePanel}
        </div>
      </div>
    );
  } else if (state.phase === "cameraStarting" && !stream) {
    content = (
      <CameraStartingScreen
        onCancel={cancelCameraStart}
        onFallback={() => {
          if (cameraEntryRef.current.source === "home") {
            enterFallback("已改用无相机教程。相机请求已取消。");
          } else {
            cancelCameraStart();
          }
        }}
      />
    );
  } else if (state.phase === "completed") {
    content = (
      <CompletedScreen
        routineTitle={activeRoutine.title}
        onRestart={() => {
          completionCommittedRef.current = false;
          setReviewComfort("unsure");
          setActiveTab("looks");
          returnHome();
        }}
      />
    );
  } else if (state.phase === "fatalError") {
    content = (
      <main className="center-page page-frame" id="main-content">
        <div className="completion-mark error-mark" aria-hidden="true">!</div>
        <h1 tabIndex={-1}>应用暂时无法继续</h1>
        <p role="alert">{state.error ?? "发生了未预期的问题。"}</p>
        <div className="action-stack compact">
          <button className="button primary" type="button" onClick={() => enterFallback("已切换到无相机教程。")}>使用无相机教程</button>
          <button className="button secondary" type="button" onClick={() => returnHome()}>回到首页</button>
        </div>
      </main>
    );
  } else if (state.mode === "camera" && isLiveCameraPhase(displayPhase)) {
    let panel = guidePanel;
    if (displayPhase === "cameraStarting") {
      panel = (
        <CameraStartingPanel
          elapsedSeconds={visionLoadingSeconds}
          loadProgress={visionLoadProgress}
          online={networkOnline}
          retryCount={visionRetryCount}
          onCancel={cancelCameraStart}
          onRetry={retryVisionLoad}
          onMirrorFallback={() => enterMirrorFallback("已停止本地分析并保留镜面，您可以继续使用按钮教程。")}
        />
      );
    } else if (displayPhase === "precheck") {
      panel = (
        <PreflightPanel
          result={preflight}
          announcement={preflightAnnouncement}
          stableProgress={stableProgress}
          onContinue={() => {
            dispatch({ type: "PRECHECK_CONTINUE" });
            if (callPausedRef.current) dispatch({ type: "PAUSE" });
          }}
          onFallback={() => {
            if (cameraEntryRef.current.source === "call") {
              closeMirrorAndContinue();
            } else {
              enterFallback("已关闭摄像头并改用无相机教程。");
            }
          }}
          onExit={requestExit}
        />
      );
    } else if (displayPhase === "routineIntro") {
      panel = introPanel;
    } else if (displayPhase === "review") {
      panel = (
        <ReviewPanel
          routine={activeRoutine}
          mode={state.mode}
          comfort={reviewComfort}
          ttsEnabled={state.ttsEnabled}
          speechAvailable={speechPlaybackAvailable && !callMuted && !callPaused}
          onComfortChange={setReviewComfort}
          onReplay={replaySpeech}
          onStopSpeech={stopSpeech}
          onBack={previousStep}
          onComplete={completeRoutine}
          onExit={requestExit}
        />
      );
    }
    content = (
      <main className="experience-page" id="main-content">
        <header className="experience-header">
          <a className="brand" href="#main-content" aria-label="美愈 AI，回到主要内容">美愈 AI</a>
          <span className="local-processing-badge">本机处理 · 不保存画面</span>
        </header>
        <div className="experience-grid">
          <CameraStage
            ref={videoRef}
            snapshot={snapshot}
            zones={zones}
            guidance={guidance}
            gesture={gesture}
            gestureEnabled={
              state.gestureEnabled &&
              state.qualityLevel === "preferred" &&
              displayPhase === "guiding"
            }
            showPreflightGuide={displayPhase === "precheck"}
            paused={displayPhase === "paused" || state.phase === "exiting"}
            analysisStatus={handPreparationStatus}
            cameraLabel="前置摄像头实时镜面；视频左右镜像显示"
          />
          {callView === "camera" && (
            <FloatingAssistant
              status={callStatus}
              onExpand={() => {
                invalidateSpeech();
                callViewRef.current = "call";
                framePumpRef.current?.stop();
                uiFrameMonitorRef.current.stop();
                setCallView("call");
              }}
              onHangup={() => handleCallIntent("hangup")}
            />
          )}
          {panel}
        </div>
      </main>
    );
  } else if (displayPhase === "routineIntro") {
    content = (
      <main className="fallback-page page-frame" id="main-content">
        <StaticStage step={activeRoutine.steps[0]} />
        {introPanel}
      </main>
    );
  } else if (displayPhase === "review") {
    content = (
      <main className="fallback-page page-frame" id="main-content">
        <StaticStage step={activeRoutine.steps[activeRoutine.steps.length - 1]} />
        <ReviewPanel
          routine={activeRoutine}
          mode={state.mode}
          comfort={reviewComfort}
          ttsEnabled={state.ttsEnabled}
          speechAvailable={speechPlaybackAvailable}
          onComfortChange={setReviewComfort}
          onReplay={replaySpeech}
          onStopSpeech={stopSpeech}
          onBack={previousStep}
          onComplete={completeRoutine}
          onExit={requestExit}
        />
      </main>
    );
  } else {
    content = (
      <main className="fallback-page page-frame" id="main-content">
        <StaticStage step={currentStep} />
        {guidePanel}
      </main>
    );
  }

  return (
    <div className="app" data-font-scale={state.fontScale}>
      <div
        className="app-content"
        inert={state.phase === "exiting" || callView === "call" ? true : undefined}
        aria-hidden={state.phase === "exiting" || callView === "call" ? true : undefined}
      >
        <a className="skip-link" href="#main-content">跳到主要内容</a>
        {content}
      </div>
      {state.phase === "exiting" && <ExitDialog onCancel={cancelExit} onConfirm={confirmExit} />}
      {callView === "call" && (
        <ConversationOverlay
          commandDraft={callCommandDraftRef.current}
          routine={activeRoutine}
          turns={callTurns}
          status={callStatus}
          startedAt={callStartedAt}
          muted={callMuted || !state.ttsEnabled}
          paused={callPaused || state.phase === "paused"}
          loud={callLoud}
          cameraMode={state.mode === "camera"}
          atLastStep={state.currentStepIndex >= activeRoutine.steps.length - 1}
          onToggleMute={toggleCallMute}
          onToggleLoud={toggleCallLoud}
          onHangup={() => handleCallIntent("hangup")}
          onQuickIntent={handleCallIntent}
          onBackToCamera={() => {
            invalidateSpeech();
            resetVisionView();
            callViewRef.current = "camera";
            setCallView("camera");
          }}
          onTextCommand={handleCallText}
          onInterruptSpeech={interruptCallSpeech}
        />
      )}
    </div>
  );
}
