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
  const [workerEpoch, setWorkerEpoch] = useState(0);
  const [visionLoadingSeconds, setVisionLoadingSeconds] = useState(0);
  const [visionLoadProgress, setVisionLoadProgress] = useState<VisionLoadProgress>();
  const [handPreparing, setHandPreparing] = useState(false);
  const [visionRetryCount, setVisionRetryCount] = useState(0);
  const [networkOnline, setNetworkOnline] = useState(() => navigator.onLine);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [reviewComfort, setReviewComfort] = useState<ReviewChoice>("yes");
  const [activeTab, setActiveTab] = useState<HomeTab>("looks");
  const [callView, setCallView] = useState<CallView>("idle");
  const [callTurns, setCallTurns] = useState<ConversationTurn[]>([]);
  const [callStartedAt, setCallStartedAt] = useState<number>();
  const [callElapsedSeconds, setCallElapsedSeconds] = useState(0);
  const [callStepIndex, setCallStepIndex] = useState(0);
  const [callMuted, setCallMuted] = useState(false);
  const [callPaused, setCallPaused] = useState(false);
  const [callLoud, setCallLoud] = useState(false);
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
  const zonesRef = useRef<RuntimeTargetZone[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraRef = useRef(new CameraService());
  const workerRef = useRef<VisionWorkerClient | undefined>(undefined);
  const framePumpRef = useRef<FramePump | undefined>(undefined);
  const speechRef = useRef<SpeechService | undefined>(undefined);
  const cloudSpeechRef = useRef<CloudSpeechService | undefined>(undefined);
  const guidanceTrackerRef = useRef(new GuidanceTracker());
  const faceSmootherRef = useRef(new LandmarkSmoother());
  const handSmootherRef = useRef(new LandmarkSmoother({ minAlpha: 0.42, maxAlpha: 0.92 }));
  const gestureRef = useRef<GestureState>(initialGestureState);
  const performanceRef = useRef<PerformanceGovernor | undefined>(undefined);
  const uiFrameMonitorRef = useRef(new UiFrameMonitor());
  const workerRestartsRef = useRef(0);
  const faceInferenceErrorsRef = useRef(0);
  const stepEnteredAtRef = useRef(performance.now());
  const faceReadyRef = useRef(false);
  const handPreloadedRef = useRef(false);
  const handPreparingRef = useRef(false);
  const lastSpokenKeyRef = useRef("");
  const guideSpeechGenerationRef = useRef(0);
  const speechStatusRef = useRef<SpeechStatus>(EMPTY_SPEECH_STATUS);
  const cloudSpeechStatusRef = useRef<CloudSpeechStatus>(EMPTY_CLOUD_SPEECH_STATUS);
  const callSpeechGenerationRef = useRef(0);
  const callStepIndexRef = useRef(0);
  const callMutedRef = useRef(false);
  const callPausedRef = useRef(false);
  const cameraStartInFlightRef = useRef(false);
  const cameraStartTokenRef = useRef(0);
  const resumeSpeechAfterExitRef = useRef(false);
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

  /**
   * Invalidate both speech pipelines before changing a setting or leaving a
   * view. Cloud clips can resolve after an arbitrary network delay; a shared
   * invalidation point prevents stale results from speaking or falling back to
   * the device voice after the user has made a new choice.
   */
  const invalidateSpeech = useCallback(() => {
    callSpeechGenerationRef.current += 1;
    guideSpeechGenerationRef.current += 1;
    lastSpokenKeyRef.current = "";
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
  }, []);

  callMutedRef.current = callMuted;
  callStepIndexRef.current = callStepIndex;
  callPausedRef.current = callPaused;

  const displayPhase = state.phase === "exiting" ? state.resumePhase : state.phase;
  const currentStep = activeRoutine.steps[
    Math.min(state.currentStepIndex, activeRoutine.steps.length - 1)
  ];
  const preflight = useMemo(() => evaluatePreflight(snapshot), [snapshot]);

  const updateCallTurns = useCallback((turns: ConversationTurn[]) => {
    setCallTurns((existing) => [...existing, ...turns].slice(-80));
  }, []);

  const speakCallText = useCallback((text: string, step?: StepSpec) => {
    const current = stateRef.current;
    if (!current.ttsEnabled || callMutedRef.current) {
      setCallStatus(callMutedRef.current ? "muted" : "listening");
      return;
    }
    const generation = ++callSpeechGenerationRef.current;
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
    // Use a pre-generated clip whenever the exact current step is covered by
    // the manifest. Dynamic/imported routines may use the guarded server API;
    // greeting and connective copy always stay on the local device voice.
    if (step && current.speechProvider === "minimax") {
      const request = cloudSpeechRequest(activeRoutineRef.current, step, current.speechPersona);
      const cloud = cloudSpeechRef.current;
      if (cloud?.canSpeak(request)) {
        setCallStatus("speaking");
        void cloud.speak(request, current.speechRate).then((played) => {
          const latest = stateRef.current;
          // A provider/rate/persona/TTS change invalidates this request even
          // when the media element itself has not finished loading yet.
          // Without the checks, a late MiniMax failure could restart local
          // speech after the user had switched engines or muted TTS.
          if (
            generation !== callSpeechGenerationRef.current ||
            !mountedRef.current ||
            callMutedRef.current ||
            !latest.ttsEnabled ||
            latest.speechProvider !== current.speechProvider ||
            latest.speechPersona !== current.speechPersona ||
            latest.speechRate !== current.speechRate
          ) return;
          if (!played) {
            const localPlayed = speechRef.current?.speak(text, latest.speechRate) === true;
            setCallStatus(localPlayed ? "speaking" : "listening");
          }
        });
        return;
      }
    }
    const played = speechRef.current?.speak(text, current.speechRate) === true;
    setCallStatus(played ? "speaking" : "listening");
  }, []);

  const resetVisionView = useCallback(() => {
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
    zonesRef.current = [];
    gestureRef.current = initialGestureState;
    guidanceTrackerRef.current.reset();
    faceSmootherRef.current.reset();
    handSmootherRef.current.reset();
    if (mountedRef.current) {
      setSnapshot(EMPTY_SNAPSHOT);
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
      callSpeechGenerationRef.current += 1;
      guideSpeechGenerationRef.current += 1;
      speechRef.current?.cancel();
      cloudSpeechRef.current?.cancel();
      resumeSpeechAfterExitRef.current = false;
      lastSpokenKeyRef.current = "";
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
    [resetVisionView]
  );
  cleanupRef.current = cleanupSession;

  const advanceStep = useCallback((source: "manual" | "gesture" = "manual") => {
    const current = stateRef.current;
    if (current.phase !== "guiding" && current.phase !== "paused" && current.phase !== "fallbackTutorial") return;
    const wasPaused = current.phase === "paused";
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
    if (source === "manual") {
      const locked = enterGestureCooldown(gestureRef.current, performance.now());
      gestureRef.current = locked;
      setGesture(locked);
    }
    const finalGuidedIndex = activeRoutineRef.current.steps.length - 2;
    if (current.currentStepIndex >= finalGuidedIndex) setReviewComfort("yes");
    dispatch({ type: "NEXT_STEP", lastGuidedIndex: finalGuidedIndex });
    // An explicit “下一步” is a continuation choice, even when the previous
    // state was paused. Restore the guiding phase before restarting the frame
    // pump; otherwise the UI advances its pointer while hand/guidance rules
    // remain permanently disabled behind the paused guard.
    if (wasPaused) {
      dispatch({ type: "RESUME" });
      setCallPaused(false);
    }
    // Entering the review screen intentionally keeps the camera idle.
    if (wasPaused && current.currentStepIndex < finalGuidedIndex) {
      uiFrameMonitorRef.current.start();
      framePumpRef.current?.start();
    }
  }, []);

  const handleVisionResult = useCallback(
    (result: VisionFrameResult) => {
      if (
        !mountedRef.current ||
        document.hidden ||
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
      // The last routine item is the review screen, not a guided operation.
      // Keep a call/camera hand-off on a real editable step so the static
      // fallback never opens with a review card rendered as step guidance.
      const maxGuidedStep = Math.max(0, activeRoutineRef.current.steps.length - 2);
      const preservedStep = Math.min(
        maxGuidedStep,
        Math.max(0, stateRef.current.currentStepIndex)
      );
      cleanupSession();
      setCallView("idle");
      setCallTurns([]);
      dispatch({ type: "USE_FALLBACK", reason, currentStepIndex: preservedStep });
      dispatch({ type: "PRECHECK_CONTINUE" });
    },
    [cleanupSession]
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
      setWorkerEpoch((value) => value + 1);
    },
    [resetVisionView]
  );
  enterMirrorFallbackRef.current = enterMirrorFallback;

  const startCamera = useCallback(async (fromAssistantCall = false): Promise<boolean> => {
    if (cameraStartInFlightRef.current) return false;
    // Capture the conversational pointer before START_CAMERA resets the
    // session reducer. If permission is denied or the user cancels, the call
    // can return to the same step instead of silently jumping to step one.
    const callStepAtStart = callStepIndexRef.current;
    const capability = detectCameraCapability();
    if (!capability.available) {
      if (fromAssistantCall) {
        const message = `当前设备暂时不能开启摄像头：${capability.message} 你可以继续使用字幕和按钮完成教程。`;
        setCallView("call");
        setCallStatus("listening");
        dispatch({ type: "RETURN_TO_CALL", currentStepIndex: callStepAtStart });
        updateCallTurns([createConversationTurn("assistant", message)]);
        speakCallText(message);
      } else {
        dispatch({ type: "SET_ERROR", error: capability.message });
      }
      return false;
    }
    cleanupSession();
    const cameraStartToken = ++cameraStartTokenRef.current;
    cameraStartInFlightRef.current = true;
    if (!fromAssistantCall) setCallView("idle");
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
      initialStepIndex: fromAssistantCall ? Math.min(callStepAtStart, maxGuidedStep) : 0,
      returnPhase: fromAssistantCall ? "guiding" : undefined
    });
    try {
      if (fromAssistantCall) {
        const message = "好的，我先申请前置摄像头。画面只在你的设备上处理，请在系统弹窗中允许访问。";
        updateCallTurns([createConversationTurn("assistant", message)]);
        speakCallText(message);
      }
      const cameraRequest = cameraRef.current.request(() => {
        if (sessionId !== activeSessionRef.current) return;
        cleanupRef.current();
        const message = "摄像头连接中断了。你可以检查浏览器权限或相机占用后重试，也可以继续使用无相机教程。";
        if (fromAssistantCall) {
          setCallView("call");
          setCallStatus("listening");
          updateCallTurns([createConversationTurn("assistant", message)]);
          dispatch({ type: "RETURN_TO_CALL", currentStepIndex: callStepAtStart });
          speakCallText(message);
        } else {
          dispatch({ type: "RESET", notice: message });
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
        dispatch({ type: "RETURN_TO_CALL", currentStepIndex: callStepAtStart });
        speakCallText(message);
      } else {
        setCallView("idle");
        dispatch({ type: "RESET", notice: `${failure.title}：${failure.message}` });
      }
      return false;
    } finally {
      if (cameraStartTokenRef.current === cameraStartToken) {
        cameraStartInFlightRef.current = false;
      }
    }
  }, [cleanupSession, speakCallText, updateCallTurns]);

  const startAssistantCall = useCallback((selectedRoutine?: RoutineSpec) => {
    if (callView !== "idle") return;
    // AssistantHomePanel passes this callback directly to a button's
    // onClick, so React supplies a MouseEvent at runtime. Only treat an
    // argument as a routine when it actually has the routine contract; this
    // keeps the callback safe for both the no-argument and explicit-routine
    // entry points.
    const routine = isUsableRoutine(selectedRoutine)
      ? selectedRoutine
      : activeRoutineRef.current;
    const now = Date.now();
    const openingGeneration = ++callSpeechGenerationRef.current;
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
    setActiveTab("assistant");
    setCallView("call");
    setCallStartedAt(now);
    setCallElapsedSeconds(0);
    setCallStepIndex(0);
    setCallMuted(false);
    setCallPaused(false);
    setCallStatus("connecting");
    if (routine !== activeRoutineRef.current) {
      activeRoutineRef.current = routine;
      setActiveRoutine(routine);
    }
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
      if (mountedRef.current && callSpeechGenerationRef.current === openingGeneration) {
        speakCallText(opening[2].text, firstStep);
      }
    }, 0);
  }, [callView, speakCallText]);

  const finishAssistantCall = useCallback(() => {
    callSpeechGenerationRef.current += 1;
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
    setCallView("idle");
    setCallTurns([]);
    setCallStartedAt(undefined);
    setCallElapsedSeconds(0);
    setCallStatus("listening");
    setCallMuted(false);
    setCallPaused(false);
    setActiveTab("assistant");
  }, []);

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

    switch (intent) {
      case "open_camera":
        addUser("打开摄像头");
        setCallStatus("connecting");
        void startCamera(true);
        return;
      case "close_camera":
        addUser("关掉摄像头");
        if (current.mode === "camera") {
          // Stop every track and Worker before returning to the call. The
          // assistant remains available, but no camera frame can continue in
          // the background after the user says they are done with the mirror.
          cleanupSession();
          dispatch({ type: "RETURN_TO_CALL", currentStepIndex: callStepIndexRef.current });
        }
        setCallView("call");
        addAssistant("好的，先回到通话里。你仍然可以按文字和语音提示完成教程。", undefined);
        return;
      case "repeat_step": {
        addUser("再讲一遍");
        const index = Math.min(callStepIndexRef.current, routine.steps.length - 1);
        const step = routine.steps[index];
        addAssistant(`没关系，我再说一次。${stepConversationText(step, index, routine.steps.length)}`, step.id);
        return;
      }
      case "prev_step": {
        addUser("上一步");
        const index = Math.max(0, callStepIndexRef.current - 1);
        setCallStepIndex(index);
        const step = routine.steps[index];
        addAssistant(`好，我们回到第 ${index + 1} 步。${step.title}。${step.instruction}`, step.id);
        if (current.phase === "guiding" || current.phase === "paused" || current.phase === "review") previousStepRef.current();
        return;
      }
      case "next_step": {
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
          setCallStepIndex(nextIndex);
          return;
        }
        const currentCallStepIndex = callStepIndexRef.current;
        const nextIndex = Math.min(routine.steps.length - 1, currentCallStepIndex + 1);
        const previous = routine.steps[currentCallStepIndex];
        if (previous && nextIndex !== currentCallStepIndex) {
          updateCallTurns([createConversationTurn("assistant", `小贴士：${stepTipText(previous)}`, previous.id, now + 1)]);
        }
        setCallStepIndex(nextIndex);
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
        setCallPaused(false);
        setCallStatus("listening");
        addAssistant("好，我们继续。你可以慢慢来。", undefined, false);
        if (current.phase === "paused") {
          dispatch({ type: "RESUME" });
          uiFrameMonitorRef.current.start();
          framePumpRef.current?.start();
        }
        if (callMutedRef.current) {
          setCallStatus("muted");
          return;
        }
        if (current.ttsEnabled && current.speechProvider === "minimax" &&
          (cloudSpeechStatusRef.current.paused || cloudSpeechStatusRef.current.loading)) {
          // If the clip is still loading, resume() clears the pending pause
          // flag; the original request will play when its Blob arrives.
          void cloudSpeechRef.current?.resume();
        } else if (current.ttsEnabled && current.speechProvider === "local" && speechStatusRef.current.paused) {
          speechRef.current?.resume();
        } else {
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
        invalidateSpeech();
        if (current.mode === "camera") cleanupSession();
        setCallView("idle");
        setCallTurns([]);
        setCallStartedAt(undefined);
        setActiveTab("looks");
        dispatch({ type: "RESET", notice: "已回到妆容选择；选好后可以重新呼叫小愈。" });
        return;
      case "hangup":
        addUser("挂断");
        finishAssistantCall();
        if (current.mode === "camera") {
          cleanupSession();
          dispatch({ type: "RESET", notice: "通话已结束，摄像头与实时分析均已关闭。" });
        }
        return;
      case "unknown":
        addUser("未识别指令");
        addAssistant(unknownIntentResponse());
        return;
    }
  }, [advanceStep, cleanupSession, finishAssistantCall, invalidateSpeech, speakCallText, startCamera, updateCallTurns]);

  const handleCallText = useCallback((text: string) => {
    handleCallIntent(
      parseCallIntent(text, {
        // Muting only suppresses playback. It must not change “继续” into a
        // resume command, because a muted user still expects the next step.
        paused: stateRef.current.phase === "paused" || callPausedRef.current
      }),
      text
    );
  }, [handleCallIntent]);

  const interruptCallSpeech = useCallback(() => {
    // Voice input is an explicit barge-in action. Stop both engines before the
    // browser begins listening so the recognizer cannot transcribe our own TTS.
    callSpeechGenerationRef.current += 1;
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
    setCallStatus(callMutedRef.current ? "muted" : "listening");
  }, []);

  const toggleCallMute = useCallback(() => {
    setCallMuted((muted) => {
      const next = !muted;
      callMutedRef.current = next;
      // A muted call must also invalidate the request generation. Otherwise a
      // request cancelled just before the click can resolve later (especially
      // on a cached fixed clip) and replay stale text when the user unmutes.
      callSpeechGenerationRef.current += 1;
      if (next) {
        // Cancel rather than merely pause: an in-flight cloud clip can finish
        // loading after the click, and must not begin speaking while muted.
        speechRef.current?.cancel();
        cloudSpeechRef.current?.cancel();
        setCallStatus("muted");
      } else {
        setCallStatus("listening");
      }
      return next;
    });
  }, []);

  const toggleCallLoud = useCallback(() => {
    setCallLoud((loud) => {
      const next = !loud;
      speechRef.current?.setVolume(next ? 1 : 0.85);
      cloudSpeechRef.current?.setVolume(next ? 1 : 0.85);
      return next;
    });
  }, []);

  const cancelCameraStart = useCallback(() => {
    const returningToCall = callView === "camera" && callStartedAt !== undefined;
    cleanupSession();
    if (returningToCall) {
      setCallView("call");
      setCallStatus("listening");
      dispatch({ type: "RETURN_TO_CALL", currentStepIndex: callStepIndexRef.current });
      const message = "好的，先不打开摄像头。我们留在通话里，用字幕和按钮继续。";
      updateCallTurns([createConversationTurn("assistant", message)]);
      speakCallText(message);
    } else {
      setCallView("idle");
      dispatch({ type: "RESET", notice: "已取消摄像头授权；没有读取或保存任何画面。" });
    }
  }, [callStartedAt, callView, cleanupSession, speakCallText, updateCallTurns]);

  const retryVisionLoad = useCallback(() => {
    const sessionId = activeSessionRef.current;
    if (!sessionId || !navigator.onLine) return;
    setVisionRetryCount((count) => count + 1);
    setVisionLoadProgress(undefined);
    dispatch({ type: "SET_NOTICE", notice: "正在重新连接并下载本地分析资源；镜面保持开启。" });
    startWorkerRef.current(sessionId, true);
  }, []);

  const requestExit = useCallback(() => {
    exitReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resumeSpeechAfterExitRef.current =
      stateRef.current.speechProvider === "minimax"
        ? cloudSpeechStatusRef.current.speaking || cloudSpeechStatusRef.current.paused
        : speechStatusRef.current.speaking || speechStatusRef.current.paused;
    const locked = enterGestureCooldown(gestureRef.current, performance.now());
    gestureRef.current = locked;
    setGesture(locked);
    framePumpRef.current?.stop();
    uiFrameMonitorRef.current.stop();
    dispatch({ type: "REQUEST_EXIT" });
  }, []);

  const cancelExit = useCallback(() => {
    const shouldResumeSpeech =
      resumeSpeechAfterExitRef.current &&
      (stateRef.current.resumePhase === "guiding" || stateRef.current.resumePhase === "review") &&
      stateRef.current.ttsEnabled;
    const shouldResumeVision =
      stateRef.current.mode === "camera" &&
      stateRef.current.resumePhase !== "paused" &&
      isLiveCameraPhase(stateRef.current.resumePhase) &&
      !document.hidden;
    dispatch({ type: "CANCEL_EXIT" });
    window.setTimeout(() => {
      exitReturnFocusRef.current?.focus();
      if (shouldResumeSpeech) {
        if (stateRef.current.speechProvider === "minimax") void cloudSpeechRef.current?.resume();
        else speechRef.current?.resume();
      }
      resumeSpeechAfterExitRef.current = false;
      if (shouldResumeVision) {
        uiFrameMonitorRef.current.start();
        framePumpRef.current?.start();
      }
    }, 0);
  }, []);

  const confirmExit = useCallback(() => {
    cleanupSession();
    dispatch({ type: "RESET", notice: "已退出教程，摄像头与实时分析均已关闭。" });
  }, [cleanupSession]);

  const completeRoutine = useCallback(() => {
    cleanupSession();
    setCallView("idle");
    setCallTurns([]);
    setSessionStats((current) => ({
      ...current,
      completedRoutines: current.completedRoutines + 1,
      checkIns: current.checkIns + 1
    }));
    dispatch({ type: "COMPLETE" });
  }, [cleanupSession]);

  const previousStep = useCallback(() => {
    guideSpeechGenerationRef.current += 1;
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
    const locked = enterGestureCooldown(gestureRef.current, performance.now());
    gestureRef.current = locked;
    setGesture(locked);
    dispatch({ type: "PREVIOUS_STEP" });
  }, []);
  previousStepRef.current = previousStep;

  const stopSpeech = useCallback(() => {
    // Invalidate an in-flight cloud request as well as the media element. A
    // late network response must not fall back to local speech after the user
    // explicitly pressed Stop.
    guideSpeechGenerationRef.current += 1;
    lastSpokenKeyRef.current = "";
    speechRef.current?.cancel();
    cloudSpeechRef.current?.cancel();
  }, []);

  const replaySpeech = useCallback(() => {
    const generation = ++guideSpeechGenerationRef.current;
    const current = stateRef.current;
    const routine = activeRoutineRef.current;
    const step = current.phase === "review"
      ? routine.steps[routine.steps.length - 1]
      : routine.steps[Math.min(current.currentStepIndex, routine.steps.length - 1)];
    if (!current.ttsEnabled || !step) return;
    if (current.speechProvider === "minimax") {
      const request = cloudSpeechRequest(routine, step, current.speechPersona);
      if (cloudSpeechRef.current?.canSpeak(request)) {
        void cloudSpeechRef.current.speak(request, current.speechRate).then((played) => {
          const latest = stateRef.current;
          const latestRoutine = activeRoutineRef.current;
          const latestStep = latest.phase === "review"
            ? latestRoutine.steps[latestRoutine.steps.length - 1]
            : latestRoutine.steps[Math.min(latest.currentStepIndex, latestRoutine.steps.length - 1)];
          if (
            generation === guideSpeechGenerationRef.current &&
            !played &&
            mountedRef.current &&
            latest.ttsEnabled &&
            latestRoutine.id === routine.id &&
            latestRoutine.version === routine.version &&
            latestStep?.id === step.id
          ) {
            const localPlayed = speechRef.current?.speak(step.ttsText, current.speechRate) === true;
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
    speechRef.current?.speak(step.ttsText, current.speechRate);
  }, []);

  const togglePause = useCallback(() => {
    const current = stateRef.current;
    if (current.phase === "paused") {
      dispatch({ type: "RESUME" });
      uiFrameMonitorRef.current.start();
      framePumpRef.current?.start();
      if (current.ttsEnabled) {
        if (current.speechProvider === "minimax") void cloudSpeechRef.current?.resume();
        else speechRef.current?.resume();
      }
    } else if (current.phase === "guiding") {
      dispatch({ type: "PAUSE" });
      const locked = enterGestureCooldown(gestureRef.current, performance.now());
      gestureRef.current = locked;
      setGesture(locked);
      framePumpRef.current?.stop();
      uiFrameMonitorRef.current.stop();
      speechRef.current?.pause();
      cloudSpeechRef.current?.pause();
    }
  }, []);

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
    if (callView === "idle" || callStartedAt === undefined) {
      setCallElapsedSeconds(0);
      return;
    }
    const update = () => setCallElapsedSeconds(Math.max(0, Math.floor((Date.now() - callStartedAt) / 1_000)));
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [callStartedAt, callView]);

  useEffect(() => {
    if (callView === "idle") return;
    if (state.phase === "guiding" || state.phase === "paused" || state.phase === "review" || state.phase === "fallbackTutorial") {
      const nextIndex = Math.min(activeRoutine.steps.length - 1, Math.max(0, state.currentStepIndex));
      setCallStepIndex((currentIndex) => currentIndex === nextIndex ? currentIndex : nextIndex);
    }
  }, [activeRoutine.steps.length, callView, state.currentStepIndex, state.phase]);

  useEffect(() => {
    if (callView === "idle") return;
    if (callMuted || callPaused || state.phase === "paused") {
      setCallStatus("muted");
      return;
    }
    const cloudSpeaking = state.speechProvider === "minimax" && (cloudSpeechStatus.speaking || cloudSpeechStatus.loading);
    const localSpeaking = state.speechProvider === "local" && speechStatus.speaking;
    if (cloudSpeaking || localSpeaking) setCallStatus("speaking");
    else if (callView === "camera") setCallStatus("camera");
    else setCallStatus("listening");
  }, [callMuted, callPaused, callView, cloudSpeechStatus.loading, cloudSpeechStatus.speaking, speechStatus.speaking, state.phase, state.speechProvider]);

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
      if (stateRef.current.phase !== "paused" && stateRef.current.phase !== "exiting") pump.start();
    }).catch(() => {
      if (!cancelled) {
        cleanupRef.current();
        dispatch({ type: "RESET", notice: "摄像头已经授权，但 Safari 无法播放画面。请关闭其他相机页面、确认网站摄像头权限后重试。" });
      }
    });
    return () => {
      cancelled = true;
      framePumpRef.current?.stop();
      if (framePumpRef.current && videoRef.current !== video) framePumpRef.current = undefined;
    };
  }, [displayPhase, pageVisible, stream, workerEpoch, state.mode, state.phase]);

  useEffect(() => {
    const client = workerRef.current;
    if (!client || state.mode !== "camera" || !faceReadyRef.current) return;
    const guidePhase = state.phase === "guiding";
    const guideNeedsHands =
      state.qualityLevel === "preferred" &&
      guidePhase &&
      (state.gestureEnabled || currentStep.handTracking === "optional");
    const shouldPreloadHands =
      state.qualityLevel === "preferred" &&
      state.phase === "routineIntro" &&
      state.gestureEnabled &&
      !handPreloadedRef.current;
    const needsHandCapability = guideNeedsHands || shouldPreloadHands;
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
  }, [currentStep.handTracking, state.gestureEnabled, state.mode, state.phase, state.qualityLevel, workerEpoch]);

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
    if (state.phase !== "precheck" || !preflight.allGood) {
      setStableProgress(0);
      return;
    }
    const startedAt = performance.now();
    const update = () => setStableProgress(Math.min(1, (performance.now() - startedAt) / 800));
    update();
    const handle = window.setInterval(update, 80);
    return () => window.clearInterval(handle);
  }, [preflight.allGood, state.phase]);

  useEffect(() => {
    const localService = speechRef.current;
    const cloudService = cloudSpeechRef.current;
    if (!localService || !cloudService) return;
    if (!state.ttsEnabled) {
      localService.cancel();
      cloudService.cancel();
      lastSpokenKeyRef.current = "";
      return;
    }
    if (state.phase === "paused" || state.phase === "exiting") {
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

    localService.cancel();
    cloudService.cancel();
    const generation = ++guideSpeechGenerationRef.current;
    if (state.speechProvider === "minimax") {
      if (!cloudSpeechStatus.configLoaded) return;
      const request = cloudSpeechRequest(activeRoutine, step, state.speechPersona);
      if (cloudService.canSpeak(request)) {
        lastSpokenKeyRef.current = key;
        void cloudService.speak(request, state.speechRate).then((played) => {
          if (generation === guideSpeechGenerationRef.current && !played && mountedRef.current && lastSpokenKeyRef.current === key && stateRef.current.ttsEnabled) {
            const localPlayed = localService.speak(step.ttsText, state.speechRate);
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
    if (localService.speak(step.ttsText, state.speechRate)) {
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
    state.ttsEnabled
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
      if (event.altKey || event.ctrlKey || event.metaKey || isEditableTarget(event.target)) return;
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
      if (!activeSessionRef.current || stateRef.current.mode !== "camera") return;
      if (!isVisible) {
        framePumpRef.current?.stop();
        uiFrameMonitorRef.current.stop();
        speechRef.current?.cancel();
        cloudSpeechRef.current?.cancel();
        lastSpokenKeyRef.current = "";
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
          cleanupRef.current();
          dispatch({
            type: "RESET",
            notice: "页面在后台停留超过 30 秒，已为保护隐私关闭摄像头。"
          });
        }, 30_000);
      } else {
        if (hiddenTimerRef.current !== undefined) {
          window.clearTimeout(hiddenTimerRef.current);
          hiddenTimerRef.current = undefined;
        }
        if (stateRef.current.phase !== "paused" && stateRef.current.phase !== "exiting") {
          uiFrameMonitorRef.current.start();
        }
      }
    };
    const handlePageHide = () => cleanupRef.current(false);
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || stateRef.current.mode !== "camera") return;
      resetVisionView();
      setStream(null);
      dispatch({
        type: "RESET",
        notice: "页面已从浏览器缓存恢复；此前的摄像头会话已经安全关闭。"
      });
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [resetVisionView]);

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
  const availableAiPersonas = (["gentle", "cheerful", "concise"] as const).filter((persona) =>
    activeRoutine.steps.every((step) =>
      cloudSpeechRef.current?.canSpeak(cloudSpeechRequest(activeRoutine, step, persona)) === true
    )
  );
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
    if (state.ttsEnabled && state.speechProvider === "minimax") await cloudSpeechRef.current?.unlock();
    dispatch({ type: "START_ROUTINE" });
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
      speechAvailable={speechPlaybackAvailable}
      gestureEnabled={state.gestureEnabled}
      gestureAvailable={state.qualityLevel === "preferred"}
      onPrevious={previousStep}
      onNext={() => advanceStep()}
      onPause={togglePause}
      onReplay={replaySpeech}
      onStopSpeech={stopSpeech}
      onGesture={setGestureEnabled}
      onExit={requestExit}
    />
  );

  let content;
  if (state.phase === "consent") {
    const homePanel = activeTab === "looks"
      ? (
        <ConsentScreen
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
        ? <AssistantHomePanel routine={activeRoutine} routines={allRoutines} state={state} onCall={startAssistantCall} onSelectRoutine={selectHomeRoutine} onTts={setTts} onRate={setRate} onSpeechProvider={setSpeechProvider} aiProviderAvailable={aiProviderAvailable} availableAiPersonas={availableAiPersonas} onPersona={setSpeechPersona} onFontScale={setFontScale} />
        : activeTab === "community"
          ? <CommunityPanel />
          : activeTab === "products"
            ? <ProductsPanel />
            : <ProfilePanel state={state} onTts={setTts} onRate={setRate} onFontScale={setFontScale} stats={sessionStats} />;
    content = (
      <div className="home-shell">
        {homePanel}
        <AppTabBar activeTab={activeTab} onChange={setActiveTab} />
      </div>
    );
  } else if (state.phase === "cameraStarting" && !stream) {
    content = <CameraStartingScreen onCancel={cancelCameraStart} onFallback={() => enterFallback("已改用无相机教程。相机请求已取消。")}/>;
  } else if (state.phase === "completed") {
    content = <CompletedScreen routineTitle={activeRoutine.title} onRestart={() => dispatch({ type: "RESET" })} />;
  } else if (state.phase === "fatalError") {
    content = (
      <main className="center-page page-frame" id="main-content">
        <div className="completion-mark error-mark" aria-hidden="true">!</div>
        <h1 tabIndex={-1}>应用暂时无法继续</h1>
        <p role="alert">{state.error ?? "发生了未预期的问题。"}</p>
        <div className="action-stack compact">
          <button className="button primary" type="button" onClick={() => enterFallback("已切换到无相机教程。")}>使用无相机教程</button>
          <button className="button secondary" type="button" onClick={() => dispatch({ type: "RESET" })}>回到首页</button>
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
          onContinue={() => dispatch({ type: "PRECHECK_CONTINUE" })}
          onFallback={() => enterFallback("已关闭摄像头并改用无相机教程。")}
          onExit={requestExit}
        />
      );
    } else if (displayPhase === "routineIntro") {
      panel = introPanel;
    } else if (displayPhase === "review") {
      panel = (
        <ReviewPanel
          routine={activeRoutine}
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
      );
    }
    content = (
      <main className="experience-page" id="main-content">
        <header className="experience-header">
          <a className="brand" href="#main-content" aria-label="无界妆伴，回到主要内容">无界妆伴</a>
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
              onExpand={() => setCallView("call")}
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
        inert={state.phase === "exiting" ? true : undefined}
        aria-hidden={state.phase === "exiting" ? true : undefined}
      >
        <a className="skip-link" href="#main-content">跳到主要内容</a>
        {content}
      </div>
      {state.phase === "exiting" && <ExitDialog onCancel={cancelExit} onConfirm={confirmExit} />}
      {callView === "call" && (
        <ConversationOverlay
          routine={activeRoutine}
          turns={callTurns}
          status={callStatus}
          elapsedSeconds={callElapsedSeconds}
          muted={callMuted}
          paused={callPaused || state.phase === "paused"}
          loud={callLoud}
          cameraMode={state.mode === "camera"}
          onToggleMute={toggleCallMute}
          onToggleLoud={toggleCallLoud}
          onHangup={() => handleCallIntent("hangup")}
          onQuickIntent={handleCallIntent}
          onBackToCamera={() => setCallView("camera")}
          onTextCommand={handleCallText}
          onInterruptSpeech={interruptCallSpeech}
        />
      )}
    </div>
  );
}
