import { describe, expect, it } from "vitest";

import { naturalGlowRoutine } from "../domain/routine";
import type { Point3D, RuntimeTargetZone } from "../domain/types";
import {
  boundingBoxPacked,
  boundingBox,
  buildTargetZones,
  createContainTransform,
  hitTestZone,
  interactionPointForStep,
  mapPointToStage,
  orderBrowPointsOutward,
  outwardDirectionForSide,
  packLandmarks,
  pointInPolygon,
  unpackLandmarks
} from "./geometry";

function faceMesh(): Point3D[] {
  return Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
}

describe("landmark geometry", () => {
  it("uses anatomical sides for mirrored outward motion regardless of stage position", () => {
    expect(outwardDirectionForSide("user_left")).toBe(-1);
    expect(outwardDirectionForSide("user_right")).toBe(1);
    expect(outwardDirectionForSide("center")).toBeUndefined();

    const faceShiftedRight = [
      { x: 820, y: 100 },
      { x: 760, y: 102 },
      { x: 700, y: 108 }
    ];
    expect(orderBrowPointsOutward(faceShiftedRight, "user_left").map((point) => point.x)).toEqual([820, 760, 700]);

    const faceShiftedLeft = [
      { x: 120, y: 105 },
      { x: 180, y: 102 },
      { x: 240, y: 100 }
    ];
    expect(orderBrowPointsOutward(faceShiftedLeft, "user_right").map((point) => point.x)).toEqual([120, 180, 240]);
    expect(orderBrowPointsOutward([...faceShiftedLeft].reverse(), "user_right").map((point) => point.x)).toEqual([120, 180, 240]);
  });

  it("packs, unpacks, and bounds landmark points", () => {
    const points = [
      { x: 0.1, y: 0.2, z: -0.01 },
      { x: 0.8, y: 0.7, z: 0.02 }
    ];

    const unpacked = unpackLandmarks(packLandmarks(points));
    expect(unpacked[0].x).toBeCloseTo(0.1);
    expect(unpacked[1].z).toBeCloseTo(0.02);
    expect(boundingBox(unpacked)).toMatchObject({ x: expect.closeTo(0.1), y: expect.closeTo(0.2) });
    expect(boundingBox(unpacked)?.width).toBeCloseTo(0.7);
    expect(boundingBox([])).toBeUndefined();
    expect(boundingBoxPacked(packLandmarks(points))).toEqual(
      expect.objectContaining({
        x: expect.closeTo(0.1),
        y: expect.closeTo(0.2),
        width: expect.closeTo(0.7),
        height: expect.closeTo(0.5)
      })
    );
    expect(boundingBoxPacked(new Float32Array([Number.NaN, 0.2, 0]))).toBeUndefined();
    expect(boundingBoxPacked(packLandmarks([
      { x: -0.2, y: -0.1, z: 0 },
      { x: 1.2, y: 1.1, z: 0 }
    ]))).toEqual(expect.objectContaining({
      x: expect.closeTo(-0.2),
      y: expect.closeTo(-0.1),
      width: expect.closeTo(1.4),
      height: expect.closeTo(1.2)
    }));
  });

  it("keeps anatomical left/right anchors semantic until the viewport mirror", () => {
    const mesh = faceMesh();
    mesh[0] = { x: 0.1, y: 0.1, z: 0 };
    mesh[1] = { x: 0.9, y: 0.9, z: 0 };
    const leftBrowIds = [336, 296, 334, 293, 300];
    const rightBrowIds = [70, 63, 105, 66, 107];
    leftBrowIds.forEach((id, index) => {
      mesh[id] = { x: 0.72 + index * 0.01, y: 0.3, z: 0 };
    });
    rightBrowIds.forEach((id, index) => {
      mesh[id] = { x: 0.24 + index * 0.01, y: 0.3, z: 0 };
    });

    const browStep = naturalGlowRoutine.steps.find((step) => step.id === "brow")!;
    const zones = buildTargetZones(browStep, mesh);
    const anatomicalLeft = zones.find((zone) => zone.id === "brow-user-left");
    const anatomicalRight = zones.find((zone) => zone.id === "brow-user-right");

    expect(anatomicalLeft).toMatchObject({ side: "user_left", kind: "polyline", visualCue: "brow_sweep" });
    expect(anatomicalRight).toMatchObject({ side: "user_right", kind: "polyline", visualCue: "brow_sweep" });
    if (anatomicalLeft?.kind !== "polyline" || anatomicalRight?.kind !== "polyline") {
      throw new Error("Expected eyebrow polylines");
    }
    expect(anatomicalLeft.points[0].x).toBeCloseTo(0.72);
    expect(anatomicalRight.points[0].x).toBeCloseTo(0.24);

    const displayedLeft = mapPointToStage(anatomicalLeft.points[0], 100, 100, 100, 100, true);
    expect(displayedLeft.x).toBeCloseTo(28);
    expect(anatomicalLeft.id).toBe("brow-user-left");
  });

  it("uses the documented cheek anchors without swapping semantic sides", () => {
    const mesh = faceMesh();
    mesh[0] = { x: 0.1, y: 0.1, z: 0 };
    mesh[1] = { x: 0.9, y: 0.9, z: 0 };
    [345, 346, 347].forEach((id, index) => {
      mesh[id] = { x: 0.73 + index * 0.01, y: 0.57 + index * 0.01, z: 0 };
    });
    [116, 117, 118].forEach((id, index) => {
      mesh[id] = { x: 0.25 + index * 0.01, y: 0.57 + index * 0.01, z: 0 };
    });
    const blushStep = naturalGlowRoutine.steps.find((step) => step.id === "blush")!;

    const zones = buildTargetZones(blushStep, mesh);
    expect(zones[0]).toMatchObject({
      id: "cheek-user-left",
      label: blushStep.targetZones[0].label,
      side: "user_left",
      visualCue: "blush_blend",
      center: { x: 0.74, y: 0.58, z: 0 }
    });
    expect(zones[1]).toMatchObject({
      id: "cheek-user-right",
      label: blushStep.targetZones[1].label,
      side: "user_right",
      visualCue: "blush_blend",
      center: { x: 0.26, y: 0.58, z: 0 }
    });
  });

  it("builds runtime geometry from target-zone data rather than the step phase", () => {
    const mesh = faceMesh();
    mesh[0] = { x: 0.1, y: 0.1, z: 0 };
    mesh[1] = { x: 0.9, y: 0.9, z: 0 };
    mesh[2] = { x: 0.2, y: 0.3, z: -0.01 };
    mesh[3] = { x: 0.3, y: 0.35, z: -0.02 };
    const custom = structuredClone(naturalGlowRoutine.steps[0]);
    custom.phase = "base";
    custom.targetZones = [
      {
        id: "content-defined-zone",
        label: "内容定义的引导区",
        side: "user_right",
        kind: "eyebrow",
        anchorIds: [3, 2],
        interactionPoint: "index_fingertip"
      }
    ];

    const zones = buildTargetZones(custom, mesh);

    expect(zones).toHaveLength(1);
    expect(zones[0]).toMatchObject({
      id: "content-defined-zone",
      label: "内容定义的引导区",
      side: "user_right",
      kind: "polyline",
      points: [mesh[3], mesh[2]]
    });
  });

  it("omits a content zone whose declared anchors are unavailable", () => {
    const custom = structuredClone(naturalGlowRoutine.steps[0]);
    custom.targetZones = [
      {
        id: "missing",
        label: "missing",
        side: "center",
        kind: "lips",
        anchorIds: [900, 901, 902],
        interactionPoint: "thumb_index_midpoint"
      }
    ];

    expect(buildTargetZones(custom, faceMesh())).toEqual([]);
  });

  it("maps normalized points with contain letterboxing and optional mirroring", () => {
    expect(createContainTransform(100, 100, 300, 200)).toEqual({
      scale: 2,
      offsetX: 50,
      offsetY: 0,
      drawWidth: 200,
      drawHeight: 200
    });

    const point = { x: 0.2, y: 0.3, z: 0 };
    expect(mapPointToStage(point, 100, 100, 300, 200, false)).toMatchObject({ x: 90, y: 60 });
    expect(mapPointToStage(point, 100, 100, 300, 200, true)).toMatchObject({ x: 210, y: 60 });
  });

  it("hit-tests ellipse, polygon, and polyline target zones", () => {
    const ellipse: RuntimeTargetZone = {
      id: "ellipse",
      label: "ellipse",
      side: "center",
      kind: "ellipse",
      center: { x: 0.5, y: 0.5, z: 0 },
      radiusX: 0.2,
      radiusY: 0.1
    };
    const polygon: RuntimeTargetZone = {
      id: "polygon",
      label: "polygon",
      side: "center",
      kind: "polygon",
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 1, z: 0 },
        { x: 0, y: 1, z: 0 }
      ]
    };
    const line: RuntimeTargetZone = {
      id: "line",
      label: "line",
      side: "center",
      kind: "polyline",
      points: [
        { x: 0.1, y: 0.1, z: 0 },
        { x: 0.9, y: 0.1, z: 0 }
      ],
      tolerance: 0.03
    };

    expect(hitTestZone({ x: 0.5, y: 0.55, z: 0 }, ellipse)).toBe(true);
    expect(hitTestZone({ x: 0.5, y: 0.7, z: 0 }, ellipse)).toBe(false);
    expect(pointInPolygon({ x: 0.5, y: 0.5, z: 0 }, polygon.points)).toBe(true);
    expect(hitTestZone({ x: 0.4, y: 0.12, z: 0 }, line)).toBe(true);
    expect(hitTestZone({ x: 0.4, y: 0.2, z: 0 }, line)).toBe(false);
  });

  it("uses an index fingertip for blush and a thumb-index midpoint for brows and lips", () => {
    const hands = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
    hands[4] = { x: 0.2, y: 0.4, z: -0.2 };
    hands[8] = { x: 0.6, y: 0.8, z: 0.2 };
    const brow = naturalGlowRoutine.steps.find((step) => step.id === "brow")!;
    const blush = naturalGlowRoutine.steps.find((step) => step.id === "blush")!;

    const browPoint = interactionPointForStep(brow, hands);
    expect(browPoint?.x).toBeCloseTo(0.4);
    expect(browPoint?.y).toBeCloseTo(0.6);
    expect(browPoint?.z).toBeCloseTo(0);
    expect(interactionPointForStep(blush, hands)).toEqual(hands[8]);
    expect(interactionPointForStep(blush, [])).toBeUndefined();
  });

  it("selects the interaction point declared by target-zone content, independent of phase", () => {
    const hands = Array.from({ length: 21 }, (_, index) => ({ x: index / 100, y: index / 50, z: index / 10 }));
    const custom = structuredClone(naturalGlowRoutine.steps.find((step) => step.id === "brow")!);
    custom.targetZones.forEach((zone) => {
      zone.interactionPoint = "index_fingertip";
    });
    expect(interactionPointForStep(custom, hands)).toBe(hands[8]);

    custom.targetZones.forEach((zone) => {
      zone.interactionPoint = "thumb_index_midpoint";
    });
    expect(interactionPointForStep(custom, hands)).toEqual({
      x: (hands[4].x + hands[8].x) / 2,
      y: (hands[4].y + hands[8].y) / 2,
      z: (hands[4].z + hands[8].z) / 2
    });

    custom.targetZones.forEach((zone) => {
      zone.interactionPoint = "user_confirmation_only";
    });
    expect(interactionPointForStep(custom, hands)).toBeUndefined();
  });

  it("uses the closest-to-camera declared fingertip for nearest_fingertip", () => {
    const hands = Array.from({ length: 21 }, (_, index) => ({ x: index / 100, y: 0.5, z: 0.1 }));
    hands[4].z = -0.1;
    hands[8].z = -0.2;
    hands[12].z = -0.5;
    hands[16].z = -0.3;
    hands[20].z = -0.4;
    const custom = structuredClone(naturalGlowRoutine.steps.find((step) => step.id === "lip")!);
    custom.targetZones[0].interactionPoint = "nearest_fingertip";

    expect(interactionPointForStep(custom, hands)).toBe(hands[12]);
  });
});
