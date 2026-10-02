export type ReviewStatus = "draft" | "in_review" | "approved" | "changes_required";

export interface ExpertReview {
  status: ReviewStatus;
  reviewerRole: string;
  reviewerName?: string;
  reviewedAt?: string;
  contentHash?: string;
  note?: string;
}

export type RoutinePhase =
  | "preparation"
  | "base"
  | "eyebrow"
  | "blush"
  | "lip"
  | "review";

export type SemanticSide = "user_left" | "user_right" | "bilateral" | "center" | "none";
export type InteractionPoint = "nearest_fingertip" | "thumb_index_midpoint" | "index_fingertip" | "user_confirmation_only";
export type VisualCue = "brow_sweep" | "blush_blend" | "lip_center_out";

/**
 * Closed capability vocabulary for every tutorial, including imported drafts.
 * Importers may compose these existing app abilities, but cannot invent a
 * detector or claim a capability that is not implemented by this client.
 */
export type TutorialCapabilityId =
  | "caption.show"
  | "tts.speak"
  | "face.targetZones"
  | "hand.zoneObservation"
  | "gesture.next"
  | "session.userConfirm";

export interface TargetZone {
  id: string;
  label: string;
  side: SemanticSide;
  kind: "eyebrow" | "cheek" | "lips" | "face";
  anchorIds: number[];
  interactionPoint: InteractionPoint;
  /** Small, non-scoring motion hint drawn inside the existing target zone. */
  visualCue?: VisualCue;
}

export interface ValidationRule {
  id: string;
  kind: "manual" | "point_in_zone" | "bilateral_observed";
  advisoryOnly: true;
  dwellMs?: number;
  targetZoneIds?: string[];
  message: string;
}

export interface StepSpec {
  id: string;
  order: number;
  phase: RoutinePhase;
  title: string;
  instruction: string;
  caption: string;
  coachMessage: string;
  /** At most three short, visible actions; also serves as the Canvas cue's text equivalent. */
  actionCues?: string[];
  ttsText: string;
  capabilityIds: TutorialCapabilityId[];
  completionText: string;
  safetyNotes: string[];
  estimatedSeconds: number;
  requiresCamera: boolean;
  handTracking: "off" | "optional";
  targetZones: TargetZone[];
  validationRules: ValidationRule[];
  completion: {
    mode: "user_confirm";
    allowSkip: true;
    recommendedRuleIds: string[];
  };
  expertReview: ExpertReview;
}

export interface RoutineSpec {
  schemaVersion: "1.0";
  id: string;
  version: string;
  locale: "zh-CN";
  title: string;
  description: string;
  intendedAudience: string[];
  estimatedMinutes: [number, number];
  requiredItems: string[];
  globalSafetyNotes: string[];
  source?: {
    kind: "inspiration_import";
    platform: "xiaohongshu";
    title: string;
    url: string;
    extractedAt: string;
    methods: Array<"public_text" | "ocr" | "user_text" | "llm">;
    notice: string;
  };
  expertReview: ExpertReview;
  steps: StepSpec[];
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FaceObservation {
  found: boolean;
  landmarks?: Float32Array;
  boundingBox?: NormalizedRect;
}

export interface HandObservation {
  landmarks: Float32Array;
  handedness: "Left" | "Right" | "Unknown";
  handednessScore?: number;
}

export interface FrameLuminance {
  mean: number;
  darkFraction: number;
  brightFraction: number;
  centerMean: number;
  outerMean: number;
}

export interface VisionFrameResult {
  sessionId: string;
  seq: number;
  capturedAtMs: number;
  completedAtMs: number;
  sourceWidth: number;
  sourceHeight: number;
  taskRan: "face" | "hand";
  face?: FaceObservation;
  hand?: HandObservation;
  luminance?: FrameLuminance;
  delegate: "GPU" | "CPU";
  inferenceMs: number;
}

export interface VisionSnapshot {
  sourceWidth: number;
  sourceHeight: number;
  face?: FaceObservation;
  faceAtMs?: number;
  hand?: HandObservation;
  handAtMs?: number;
  luminance?: FrameLuminance;
  delegate?: "GPU" | "CPU";
}

export type QualityLevel = "preferred" | "face_only" | "conserve" | "static";

export interface PerfMetrics {
  /** Changes when capture explicitly pauses/restarts; idle time is not a sample. */
  samplingEpoch?: number;
  windowMs: number;
  faceCalls: number;
  handCalls: number;
  /** True only while the Worker is expected to run the FFFH hand schedule. */
  handsExpected?: boolean;
  faceLatencyP95Ms?: number;
  handLatencyP95Ms?: number;
  inputFramesSkipped: number;
}

export type WorkerErrorCode =
  | "WASM_LOAD_FAILED"
  | "FACE_MODEL_INIT_FAILED"
  | "FACE_MODEL_INIT_TIMEOUT"
  | "HAND_MODEL_INIT_FAILED"
  | "FRAME_INVALID"
  | "FACE_INFERENCE_FAILED"
  | "HAND_INFERENCE_FAILED"
  | "INTERNAL_STATE_ERROR";

export interface VisionLoadProgress {
  resource: "runtime" | "face" | "hand";
  stage: "downloading" | "initializing" | "retrying";
  loadedBytes?: number;
  totalBytes?: number;
  attempt: number;
}

export type MainToVisionWorker =
  | {
      type: "INIT";
      sessionId: string;
      wasmRootUrl: string;
      faceModelUrl: string;
      handModelUrl: string;
      quality: QualityLevel;
      preferGpu: boolean;
    }
  | {
      type: "PROCESS_FRAME";
      sessionId: string;
      seq: number;
      capturedAtMs: number;
      frame: ImageBitmap;
    }
  | { type: "ENABLE_HANDS"; sessionId: string; enabled: boolean }
  | { type: "RESET_METRICS"; sessionId: string; samplingEpoch: number }
  | { type: "SET_QUALITY"; sessionId: string; quality: QualityLevel }
  | { type: "DISPOSE"; sessionId: string };

export type VisionWorkerToMain =
  | {
      type: "READY";
      sessionId: string;
      component: "face" | "hand";
      delegate: "GPU" | "CPU";
      packageVersion: string;
    }
  | { type: "VISION_RESULT"; sessionId: string; result: VisionFrameResult }
  | { type: "PERF_METRICS"; sessionId: string; metrics: PerfMetrics }
  | { type: "LOAD_PROGRESS"; sessionId: string; progress: VisionLoadProgress }
  | { type: "HAND_DISABLED"; sessionId: string }
  | {
      type: "ERROR";
      sessionId: string;
      code: WorkerErrorCode;
      recoverable: boolean;
      message: string;
    };

export interface RuntimePolylineZone {
  id: string;
  label: string;
  side: SemanticSide;
  visualCue?: VisualCue;
  kind: "polyline";
  points: Point3D[];
  tolerance: number;
}

export interface RuntimeEllipseZone {
  id: string;
  label: string;
  side: SemanticSide;
  visualCue?: VisualCue;
  kind: "ellipse";
  center: Point3D;
  radiusX: number;
  radiusY: number;
}

export interface RuntimePolygonZone {
  id: string;
  label: string;
  side: SemanticSide;
  visualCue?: VisualCue;
  kind: "polygon";
  points: Point3D[];
}

export type RuntimeTargetZone = RuntimePolylineZone | RuntimeEllipseZone | RuntimePolygonZone;

export interface GuidanceProgress {
  activeZoneIds: string[];
  observedZoneIds: string[];
  message: string;
}

export interface GestureState {
  phase: "idle" | "holding" | "cooldown";
  holdStartedAtMs?: number;
  lastPositiveAtMs?: number;
  cooldownUntilMs?: number;
  releaseStartedAtMs?: number;
  progress: number;
  palm?: Point3D;
  lastPalmAtMs?: number;
}

export type SessionPhase =
  | "consent"
  | "cameraStarting"
  | "precheck"
  | "routineIntro"
  | "fallbackTutorial"
  | "guiding"
  | "paused"
  | "review"
  | "completed"
  | "exiting"
  | "fatalError";

export type PostPrecheckPhase = "routineIntro" | "guiding" | "review";
export type SpeechProvider = "local" | "minimax";
export type SpeechPersona = "gentle" | "cheerful" | "concise";

export interface SessionState {
  sessionId: string;
  phase: SessionPhase;
  resumePhase?: SessionPhase;
  afterPrecheckPhase?: PostPrecheckPhase;
  mode: "camera" | "fallback";
  currentStepIndex: number;
  cameraStatus: "off" | "starting" | "active" | "ended" | "failed";
  visionStatus: "idle" | "loading" | "face_ready" | "ready" | "degraded" | "failed";
  gestureEnabled: boolean;
  ttsEnabled: boolean;
  speechProvider: SpeechProvider;
  speechPersona: SpeechPersona;
  speechRate: 0.75 | 1 | 1.25;
  fontScale: "standard" | "large" | "x-large";
  qualityLevel: QualityLevel;
  notice?: string;
  error?: string;
}
