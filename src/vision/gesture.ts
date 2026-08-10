import type { GestureState, NormalizedRect, Point3D } from "../domain/types";

const HOLD_MS = 1200;
const GRACE_MS = 250;
const COOLDOWN_MS = 2000;
const RELEASE_MS = 500;
const MAX_SPEED_PER_SECOND = 0.35;

export const initialGestureState: GestureState = { phase: "idle", progress: 0 };
export const GESTURE_SAFE_ZONES: readonly NormalizedRect[] = [
  { x: 0.06, y: 0.08, width: 0.22, height: 0.28 },
  { x: 0.72, y: 0.08, width: 0.22, height: 0.28 }
];

export function enterGestureCooldown(previous: GestureState, atMs: number): GestureState {
  return {
    phase: "cooldown",
    progress: 0,
    cooldownUntilMs: atMs + COOLDOWN_MS,
    palm: previous.palm,
    lastPalmAtMs: previous.lastPalmAtMs
  };
}

function distance(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function palmCenter(points: Point3D[]): Point3D | undefined {
  const anchors = [0, 5, 9, 13, 17].map((index) => points[index]).filter(Boolean);
  if (anchors.length !== 5) return undefined;
  return anchors.reduce(
    (sum, point) => ({ x: sum.x + point.x / 5, y: sum.y + point.y / 5, z: sum.z + point.z / 5 }),
    { x: 0, y: 0, z: 0 }
  );
}

export function isOpenPalm(points: Point3D[]): boolean {
  const wrist = points[0];
  const middleKnuckle = points[9];
  if (!wrist || !middleKnuckle || points.length < 21) return false;
  const handScale = distance(wrist, middleKnuckle);
  // Reject collapsed/invalid landmark sets. Without this guard, zero-length
  // vectors satisfy a ratio such as 0 >= 0 and can create a false gesture.
  if (handScale < 0.02) return false;
  const fingers = [
    [6, 8],
    [10, 12],
    [14, 16],
    [18, 20]
  ];
  const extended = fingers.filter(
    ([pip, tip]) =>
      distance(points[tip], wrist) > distance(points[pip], wrist) * 1.1 &&
      distance(points[tip], points[pip]) > handScale * 0.35
  ).length;
  return extended >= 3;
}

function mirrorRect(rect: NormalizedRect): NormalizedRect {
  return { ...rect, x: 1 - rect.x - rect.width };
}

function outsideExpandedFace(point: Point3D, face?: NormalizedRect): boolean {
  if (!face) return true;
  const mirrored = mirrorRect(face);
  const expandX = mirrored.width * 0.08;
  const expandY = mirrored.height * 0.08;
  return !(
    point.x >= mirrored.x - expandX &&
    point.x <= mirrored.x + mirrored.width + expandX &&
    point.y >= mirrored.y - expandY &&
    point.y <= mirrored.y + mirrored.height + expandY
  );
}

export function isInGestureSafeZone(sourcePalm: Point3D, face?: NormalizedRect): boolean {
  const displayPalm = { ...sourcePalm, x: 1 - sourcePalm.x };
  const inCorner = GESTURE_SAFE_ZONES.some(
    (zone) =>
      displayPalm.x >= zone.x &&
      displayPalm.x <= zone.x + zone.width &&
      displayPalm.y >= zone.y &&
      displayPalm.y <= zone.y + zone.height
  );
  return inCorner && outsideExpandedFace(displayPalm, face);
}

export interface GestureUpdate {
  state: GestureState;
  triggered: boolean;
  candidate: boolean;
}

export function updateGesture(
  previous: GestureState,
  handPoints: Point3D[],
  face: NormalizedRect | undefined,
  atMs: number
): GestureUpdate {
  const sourcePalm = palmCenter(handPoints);
  const displayPalm = sourcePalm ? { ...sourcePalm, x: 1 - sourcePalm.x } : undefined;
  const elapsed = previous.lastPalmAtMs === undefined ? 0 : Math.max(1, atMs - previous.lastPalmAtMs);
  const speed =
    displayPalm && previous.palm && previous.lastPalmAtMs !== undefined
      ? (distance(displayPalm, previous.palm) * 1000) / elapsed
      : 0;
  const candidate = Boolean(
    sourcePalm && isOpenPalm(handPoints) && isInGestureSafeZone(sourcePalm, face) && speed <= MAX_SPEED_PER_SECOND
  );

  if (previous.phase === "cooldown") {
    const releaseStartedAtMs = candidate ? undefined : previous.releaseStartedAtMs ?? atMs;
    const releasedLongEnough = releaseStartedAtMs !== undefined && atMs - releaseStartedAtMs >= RELEASE_MS;
    const cooledDown = atMs >= (previous.cooldownUntilMs ?? atMs);
    if (releasedLongEnough && cooledDown) {
      return {
        state: { phase: "idle", progress: 0, palm: displayPalm, lastPalmAtMs: atMs },
        triggered: false,
        candidate
      };
    }
    return {
      state: { ...previous, releaseStartedAtMs, palm: displayPalm, lastPalmAtMs: atMs, progress: 0 },
      triggered: false,
      candidate
    };
  }

  if (candidate) {
    const continuesHold =
      previous.phase === "holding" &&
      previous.lastPositiveAtMs !== undefined &&
      atMs - previous.lastPositiveAtMs <= GRACE_MS;
    const holdStartedAtMs = continuesHold ? previous.holdStartedAtMs ?? atMs : atMs;
    const heldMs = atMs - holdStartedAtMs;
    if (heldMs >= HOLD_MS) {
      return {
        state: {
          phase: "cooldown",
          progress: 0,
          cooldownUntilMs: atMs + COOLDOWN_MS,
          palm: displayPalm,
          lastPalmAtMs: atMs
        },
        triggered: true,
        candidate: true
      };
    }
    return {
      state: {
        phase: "holding",
        holdStartedAtMs,
        lastPositiveAtMs: atMs,
        progress: Math.min(1, heldMs / HOLD_MS),
        palm: displayPalm,
        lastPalmAtMs: atMs
      },
      triggered: false,
      candidate: true
    };
  }

  if (previous.phase === "holding" && previous.lastPositiveAtMs !== undefined && atMs - previous.lastPositiveAtMs <= GRACE_MS) {
    return {
      state: { ...previous, palm: displayPalm, lastPalmAtMs: atMs },
      triggered: false,
      candidate: false
    };
  }
  return {
    state: { phase: "idle", progress: 0, palm: displayPalm, lastPalmAtMs: atMs },
    triggered: false,
    candidate: false
  };
}
