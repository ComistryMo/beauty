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
  CameraStartingScreen,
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
import { naturalGlowRoutine } from "./domain/routine";
import type {
  GestureState,
  GuidanceProgress,
  PerfMetrics,
  PostPrecheckPhase,
  QualityLevel,
  RoutineSpec,
  RuntimeTargetZone,
  SessionPhase,
  VisionFrameResult,
  VisionSnapshot,
  WorkerErrorCode
} from "./domain/types";
import { CameraService, detectCameraCapability, mapCameraError } from "./services/camera";
import { SpeechService, type SpeechStatus } from "./services/speech";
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
  const [stableProgress, setStableProgress] = useState(0);
  const [workerEpoch, setWorkerEpoch] = useState(0);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [reviewComfort, setReviewComfort] = useState<ReviewChoice>("yes");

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
  const lastSpokenKeyRef = useRef("");
  const speechStatusRef = useRef<SpeechStatus>(EMPTY_SPEECH_STATUS);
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

  const displayPhase = state.phase === "exiting" ? state.resumePhase : state.phase;
  const currentStep = activeRoutine.steps[
    Math.min(state.currentStepIndex, activeRoutine.steps.length - 1)
  ];
  const preflight = useMemo(() => evaluatePreflight(snapshot), [snapshot]);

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
      activeSessionRef.current = "";
      cameraRef.current.cancelPending();
      framePumpRef.current?.stop();
      framePumpRef.current = undefined;
      workerRef.current?.dispose();
      workerRef.current = undefined;
      faceReadyRef.current = false;
      faceInferenceErrorsRef.current = 0;
      cameraRef.current.stop();
      uiFrameMonitorRef.current.stop();
      speechRef.current?.cancel();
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
    speechRef.current?.cancel();
    if (source === "manual") {
      const locked = enterGestureCooldown(gestureRef.current, performance.now());
      gestureRef.current = locked;
      setGesture(locked);
    }
    const finalGuidedIndex = activeRoutineRef.current.steps.length - 2;
    if (current.currentStepIndex >= finalGuidedIndex) setReviewComfort("yes");
    dispatch({ type: "NEXT_STEP", lastGuidedIndex: finalGuidedIndex });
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
      enterFallbackRef.current(decision.reason ?? "设备负载较高，已关闭实时分析。");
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
      if (code === "HAND_MODEL_INIT_FAILED" || code === "HAND_INFERENCE_FAILED") {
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
        enterFallbackRef.current("实时分析连续失败，已关闭摄像头并切换到无相机教程。");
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
      enterFallbackRef.current("实时分析连续失败，已关闭摄像头并切换到无相机教程。");
    },
    [clearHandDerivedView]
  );

  const startVisionWorker = useCallback(
    (sessionId: string, preferGpu: boolean) => {
      if (!sessionId || sessionId !== activeSessionRef.current) return;
      // A restarted model must earn a fresh precheck; never carry a prior
      // Worker's face/light snapshot into the new READY state.
      resetVisionView();
      framePumpRef.current?.stop();
      framePumpRef.current = undefined;
      workerRef.current?.dispose();
      faceReadyRef.current = false;
      const client = new VisionWorkerClient({
        onReady: (component) => {
          if (sessionId !== activeSessionRef.current) return;
          if (component === "face") {
            faceReadyRef.current = true;
            dispatch({ type: "VISION_FACE_READY" });
            const current = stateRef.current;
            dispatch({
              type: "ENTER_PRECHECK",
              returnPhase:
                current.phase === "cameraStarting"
                  ? undefined
                  : postPrecheckPhaseFor(current)
            });
            setWorkerEpoch((value) => value + 1);
          } else {
            dispatch({ type: "VISION_HAND_READY" });
          }
        },
        onResult: handleVisionResult,
        onMetrics: applyPerformanceMetrics,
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
      cleanupSession();
      dispatch({ type: "USE_FALLBACK", reason });
      dispatch({ type: "PRECHECK_CONTINUE" });
    },
    [cleanupSession]
  );
  enterFallbackRef.current = enterFallback;

  const startCamera = useCallback(async () => {
    cleanupSession();
    const sessionId = createSessionId();
    activeSessionRef.current = sessionId;
    workerRestartsRef.current = 0;
    faceInferenceErrorsRef.current = 0;
    performanceRef.current = new PerformanceGovernor("preferred");
    dispatch({ type: "START_CAMERA", sessionId });
    try {
      const nextStream = await cameraRef.current.request(() => {
        if (sessionId !== activeSessionRef.current) return;
        enterFallbackRef.current("摄像头连接已中断，已安全切换到无相机教程。");
      });
      if (sessionId !== activeSessionRef.current || !mountedRef.current) {
        nextStream.getTracks().forEach((track) => track.stop());
        return;
      }
      setStream(nextStream);
      dispatch({ type: "CAMERA_GRANTED" });
      uiFrameMonitorRef.current.start();
      startWorkerRef.current(sessionId, true);
    } catch (error) {
      if (sessionId !== activeSessionRef.current) return;
      const failure = mapCameraError(error);
      enterFallbackRef.current(`${failure.title}：${failure.message}`);
    }
  }, [cleanupSession]);

  const cancelCameraStart = useCallback(() => {
    cleanupSession();
    dispatch({ type: "RESET", notice: "已取消摄像头授权；没有读取或保存任何画面。" });
  }, [cleanupSession]);

  const requestExit = useCallback(() => {
    exitReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resumeSpeechAfterExitRef.current =
      speechStatusRef.current.speaking || speechStatusRef.current.paused;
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
      if (shouldResumeSpeech) speechRef.current?.resume();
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
    dispatch({ type: "COMPLETE" });
  }, [cleanupSession]);

  const previousStep = useCallback(() => {
    speechRef.current?.cancel();
    const locked = enterGestureCooldown(gestureRef.current, performance.now());
    gestureRef.current = locked;
    setGesture(locked);
    dispatch({ type: "PREVIOUS_STEP" });
  }, []);

  const stopSpeech = useCallback(() => {
    speechRef.current?.cancel();
  }, []);

  const togglePause = useCallback(() => {
    const current = stateRef.current;
    if (current.phase === "paused") {
      dispatch({ type: "RESUME" });
      uiFrameMonitorRef.current.start();
      framePumpRef.current?.start();
      if (current.ttsEnabled) speechRef.current?.resume();
    } else if (current.phase === "guiding") {
      dispatch({ type: "PAUSE" });
      const locked = enterGestureCooldown(gestureRef.current, performance.now());
      gestureRef.current = locked;
      setGesture(locked);
      framePumpRef.current?.stop();
      uiFrameMonitorRef.current.stop();
      speechRef.current?.pause();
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
    return () => {
      service.dispose();
      speechRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const shouldRenderVideo =
      pageVisible &&
      state.mode === "camera" &&
      isLiveCameraPhase(displayPhase) &&
      Boolean(stream);
    const video = videoRef.current;
    const client = workerRef.current;
    if (!shouldRenderVideo || !video || !stream || !client || !faceReadyRef.current) return;
    let cancelled = false;
    video.srcObject = stream;
    void video.play().then(() => {
      if (cancelled || workerRef.current !== client) return;
      framePumpRef.current?.stop();
      const pump = new FramePump(
        video,
        client,
        stateRef.current.qualityLevel,
        () => enterFallbackRef.current("浏览器无法稳定读取摄像头画面，已切换到无相机教程。")
      );
      framePumpRef.current = pump;
      if (stateRef.current.phase !== "paused" && stateRef.current.phase !== "exiting") pump.start();
    }).catch(() => {
      if (!cancelled) enterFallbackRef.current("摄像头画面无法播放，已切换到无相机教程。");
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
    const needsHands =
      state.qualityLevel === "preferred" &&
      guidePhase &&
      (state.gestureEnabled || currentStep.handTracking === "optional");
    client.enableHands(needsHands);
    if (!needsHands) {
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
    const service = speechRef.current;
    if (!service) return;
    if (!state.ttsEnabled) {
      service.cancel();
      lastSpokenKeyRef.current = "";
      return;
    }
    if (state.phase === "paused" || state.phase === "exiting") {
      service.pause();
      return;
    }
    let key = "";
    let text = "";
    if (state.phase === "guiding" || state.phase === "fallbackTutorial") {
      key = `step:${currentStep.id}:${state.speechRate}`;
      text = currentStep.ttsText;
    } else if (state.phase === "review") {
      const reviewStep = activeRoutine.steps[activeRoutine.steps.length - 1];
      key = `review:${state.speechRate}`;
      text = reviewStep.ttsText;
    }
    if (key && key !== lastSpokenKeyRef.current) {
      if (service.speak(text, state.speechRate)) lastSpokenKeyRef.current = key;
    }
  }, [
    currentStep.id,
    currentStep.ttsText,
    activeRoutine,
    speechStatus.localChineseVoice,
    state.phase,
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
        if (stateRef.current.ttsEnabled) speechRef.current?.replay();
      } else if (event.key.toLowerCase() === "p" && (phase === "guiding" || phase === "paused")) {
        event.preventDefault();
        togglePause();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [advanceStep, cancelExit, completeRoutine, previousStep, requestExit, reviewComfort, togglePause]);

  useEffect(() => {
    const handleVisibility = () => {
      const isVisible = !document.hidden;
      setPageVisible(isVisible);
      if (!activeSessionRef.current || stateRef.current.mode !== "camera") return;
      if (!isVisible) {
        framePumpRef.current?.stop();
        uiFrameMonitorRef.current.stop();
        speechRef.current?.cancel();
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

  const setTts = (enabled: boolean) => dispatch({ type: "SET_TTS", enabled });
  const setRate = (rate: 0.75 | 1 | 1.25) => dispatch({ type: "SET_RATE", rate });
  const setGestureEnabled = (enabled: boolean) => {
    const nextGesture = enabled
      ? enterGestureCooldown(gestureRef.current, performance.now())
      : initialGestureState;
    gestureRef.current = nextGesture;
    setGesture(nextGesture);
    dispatch({ type: "SET_GESTURE", enabled });
  };
  const setFontScale = (scale: typeof state.fontScale) => dispatch({ type: "SET_FONT_SCALE", scale });

  const introPanel = (
    <RoutineIntroPanel
      routine={activeRoutine}
      mode={state.mode}
      state={state}
      notice={state.notice}
      speechStatus={speechStatus}
      onStart={() => dispatch({ type: "START_ROUTINE" })}
      onExit={requestExit}
      onTts={setTts}
      onRate={setRate}
      onVoice={(voiceURI) => speechRef.current?.selectVoice(voiceURI)}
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
      localVoice={speechStatus.localChineseVoice}
      gestureEnabled={state.gestureEnabled}
      gestureAvailable={state.qualityLevel === "preferred"}
      onPrevious={previousStep}
      onNext={() => advanceStep()}
      onPause={togglePause}
      onReplay={() => speechRef.current?.replay()}
      onStopSpeech={stopSpeech}
      onGesture={setGestureEnabled}
      onExit={requestExit}
    />
  );

  let content;
  if (state.phase === "consent") {
    content = (
      <ConsentScreen
        notice={state.notice}
        error={state.error}
        onCamera={() => void startCamera()}
        onFallback={() => enterFallback("已选择无相机教程；不会请求摄像头权限。")}
        onFontScale={setFontScale}
        fontScale={state.fontScale}
        cameraCapability={detectCameraCapability()}
        onUseRoutine={setActiveRoutine}
      />
    );
  } else if (state.phase === "cameraStarting") {
    content = <CameraStartingScreen onCancel={cancelCameraStart} onFallback={() => enterFallback("已改用无相机教程。相机请求已取消。")}/>;
  } else if (state.phase === "completed") {
    content = <CompletedScreen onRestart={() => dispatch({ type: "RESET" })} />;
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
    if (displayPhase === "precheck") {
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
          localVoice={speechStatus.localChineseVoice}
          onComfortChange={setReviewComfort}
          onReplay={() => speechRef.current?.replay()}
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
            cameraLabel="前置摄像头实时镜面；视频左右镜像显示"
          />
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
          localVoice={speechStatus.localChineseVoice}
          onComfortChange={setReviewComfort}
          onReplay={() => speechRef.current?.replay()}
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
    </div>
  );
}
