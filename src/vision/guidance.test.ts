import { describe, expect, it } from "vitest";

import { naturalGlowRoutine } from "../domain/routine";
import type { RuntimeEllipseZone, StepSpec } from "../domain/types";
import { GuidanceTracker } from "./guidance";

const point = { x: 0.5, y: 0.5, z: 0 };

function oneZoneFixture(dwellMs = 500): { step: StepSpec; zone: RuntimeEllipseZone } {
  const step = structuredClone(naturalGlowRoutine.steps.find((candidate) => candidate.id === "lip")!);
  step.validationRules = [
    {
      id: "zone-dwell",
      kind: "point_in_zone",
      advisoryOnly: true,
      dwellMs,
      targetZoneIds: ["zone"],
      message: "observed"
    }
  ];
  const zone: RuntimeEllipseZone = {
    id: "zone",
    label: "target",
    side: "center",
    kind: "ellipse",
    center: point,
    radiusX: 0.1,
    radiusY: 0.1
  };
  return { step, zone };
}

describe("GuidanceTracker", () => {
  it("accumulates dwell only while a point is in-zone and caps one sample at 250 ms", () => {
    const tracker = new GuidanceTracker();
    const { step, zone } = oneZoneFixture();

    expect(tracker.update(step, [zone], point, 0)).toMatchObject({
      activeZoneIds: ["zone"],
      observedZoneIds: []
    });
    expect(tracker.update(step, [zone], point, 1_000).observedZoneIds).toEqual([]);
    expect(tracker.update(step, [zone], point, 1_250).observedZoneIds).toEqual(["zone"]);
  });

  it("does not count time spent outside the target", () => {
    const tracker = new GuidanceTracker();
    const { step, zone } = oneZoneFixture(500);

    tracker.update(step, [zone], point, 0);
    tracker.update(step, [zone], point, 100);
    tracker.update(step, [zone], { x: 0.9, y: 0.9, z: 0 }, 1_000);
    const backInside = tracker.update(step, [zone], point, 1_100);

    expect(backInside.activeZoneIds).toEqual(["zone"]);
    expect(backInside.observedZoneIds).toEqual([]);
  });

  it("resets accumulated and observed zones when the step changes", () => {
    const tracker = new GuidanceTracker();
    const { step, zone } = oneZoneFixture(250);
    tracker.update(step, [zone], point, 0);
    expect(tracker.update(step, [zone], point, 250).observedZoneIds).toEqual(["zone"]);

    const nextStep = structuredClone(step);
    nextStep.id = "different-step";
    expect(tracker.update(nextStep, [zone], point, 500).observedZoneIds).toEqual([]);
  });

  it("tracks bilateral targets independently", () => {
    const tracker = new GuidanceTracker();
    const step = structuredClone(naturalGlowRoutine.steps.find((candidate) => candidate.id === "brow")!);
    step.validationRules = [
      {
        id: "left-dwell",
        kind: "point_in_zone",
        advisoryOnly: true,
        dwellMs: 500,
        targetZoneIds: ["left"],
        message: "left"
      },
      {
        id: "right-dwell",
        kind: "point_in_zone",
        advisoryOnly: true,
        dwellMs: 500,
        targetZoneIds: ["right"],
        message: "right"
      }
    ];
    const left: RuntimeEllipseZone = {
      id: "left",
      label: "left",
      side: "user_left",
      kind: "ellipse",
      center: { x: 0.25, y: 0.5, z: 0 },
      radiusX: 0.1,
      radiusY: 0.1
    };
    const right: RuntimeEllipseZone = {
      ...left,
      id: "right",
      label: "right",
      side: "user_right",
      center: { x: 0.75, y: 0.5, z: 0 }
    };

    tracker.update(step, [left, right], left.center, 0);
    tracker.update(step, [left, right], left.center, 250);
    expect(tracker.update(step, [left, right], left.center, 500).observedZoneIds).toEqual(["left"]);
    tracker.update(step, [left, right], right.center, 750);
    expect(tracker.update(step, [left, right], right.center, 1_000).observedZoneIds).toEqual([
      "left",
      "right"
    ]);
  });
});
