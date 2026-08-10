import { describe, expect, it } from "vitest";

import type { Point3D } from "../domain/types";
import {
  enterGestureCooldown,
  initialGestureState,
  isInGestureSafeZone,
  isOpenPalm,
  palmCenter,
  updateGesture
} from "./gesture";

function openPalm(centerX = 0.8): Point3D[] {
  const points = Array.from({ length: 21 }, () => ({ x: centerX, y: 0.38, z: 0 }));
  points[0] = { x: centerX, y: 0.4, z: 0 };
  points[5] = { x: centerX - 0.04, y: 0.32, z: 0 };
  points[9] = { x: centerX - 0.01, y: 0.31, z: 0 };
  points[13] = { x: centerX + 0.02, y: 0.32, z: 0 };
  points[17] = { x: centerX + 0.05, y: 0.34, z: 0 };
  points[6] = { x: centerX - 0.04, y: 0.25, z: 0 };
  points[8] = { x: centerX - 0.04, y: 0.07, z: 0 };
  points[10] = { x: centerX - 0.01, y: 0.24, z: 0 };
  points[12] = { x: centerX - 0.01, y: 0.05, z: 0 };
  points[14] = { x: centerX + 0.02, y: 0.25, z: 0 };
  points[16] = { x: centerX + 0.02, y: 0.07, z: 0 };
  points[18] = { x: centerX + 0.05, y: 0.27, z: 0 };
  points[20] = { x: centerX + 0.05, y: 0.1, z: 0 };
  return points;
}

describe("open-palm gesture", () => {
  it("recognizes a stable open palm in a mirrored corner safe zone", () => {
    const points = openPalm();
    const center = palmCenter(points);

    expect(isOpenPalm(points)).toBe(true);
    expect(center).toBeDefined();
    expect(isInGestureSafeZone(center!)).toBe(true);
  });

  it("rejects a degenerate zero-area landmark set", () => {
    const wrist = { x: 0.8, y: 0.5, z: 0 };
    expect(isOpenPalm(Array.from({ length: 21 }, () => wrist))).toBe(false);
  });

  it("triggers once after a 1.2 second hold and starts a 2 second cooldown", () => {
    const hand = openPalm();
    const start = updateGesture(initialGestureState, hand, undefined, 0);
    let current = start;
    let halfway = start;
    for (const atMs of [200, 400, 600, 800, 1_000, 1_200]) {
      current = updateGesture(current.state, hand, undefined, atMs);
      if (atMs === 600) halfway = current;
    }
    const triggered = current;

    expect(start).toMatchObject({ triggered: false, candidate: true, state: { phase: "holding", progress: 0 } });
    expect(halfway.state.progress).toBeCloseTo(0.5);
    expect(triggered).toMatchObject({
      triggered: true,
      candidate: true,
      state: { phase: "cooldown", cooldownUntilMs: 3_200, progress: 0 }
    });

    const stillHeld = updateGesture(triggered.state, hand, undefined, 3_200);
    expect(stillHeld).toMatchObject({ triggered: false, state: { phase: "cooldown" } });
  });

  it("requires both cooldown expiry and a 500 ms release before rearming", () => {
    const hand = openPalm();
    let triggered = updateGesture(initialGestureState, hand, undefined, 0);
    for (const atMs of [200, 400, 600, 800, 1_000, 1_200]) {
      triggered = updateGesture(triggered.state, hand, undefined, atMs);
    }

    const releaseStarted = updateGesture(triggered.state, [], undefined, 3_201);
    expect(releaseStarted.state.phase).toBe("cooldown");
    expect(updateGesture(releaseStarted.state, [], undefined, 3_700).state.phase).toBe("cooldown");
    expect(updateGesture(releaseStarted.state, [], undefined, 3_701).state.phase).toBe("idle");
  });

  it("clears a partial hold after leaving the safe gesture for more than 250 ms", () => {
    const hand = openPalm();
    const start = updateGesture(initialGestureState, hand, undefined, 0);
    const holding = updateGesture(start.state, hand, undefined, 600);
    const withinGrace = updateGesture(holding.state, [], undefined, 800);
    const leftLongEnough = updateGesture(withinGrace.state, [], undefined, 851);

    expect(withinGrace.state.phase).toBe("holding");
    expect(leftLongEnough).toMatchObject({
      triggered: false,
      candidate: false,
      state: { phase: "idle", progress: 0 }
    });
  });

  it("does not carry partial hold time across a long frame gap", () => {
    const hand = openPalm();
    const start = updateGesture(initialGestureState, hand, undefined, 0);
    const partial = updateGesture(start.state, hand, undefined, 900);
    const afterGap = updateGesture(partial.state, hand, undefined, 1_500);

    expect(afterGap).toMatchObject({
      triggered: false,
      state: { phase: "holding", holdStartedAtMs: 1_500, progress: 0 }
    });
  });

  it("requires release after manual navigation cooldown before rearming", () => {
    const hand = openPalm();
    const locked = enterGestureCooldown(initialGestureState, 1_000);
    expect(updateGesture(locked, hand, undefined, 3_500).state.phase).toBe("cooldown");
    const release = updateGesture(locked, [], undefined, 3_001);
    expect(updateGesture(release.state, [], undefined, 3_501).state.phase).toBe("idle");
  });

  it("stays idle when hand input is absent (the disabled/no-hand path)", () => {
    expect(updateGesture(initialGestureState, [], undefined, 10_000)).toMatchObject({
      triggered: false,
      candidate: false,
      state: { phase: "idle", progress: 0 }
    });
  });
});
