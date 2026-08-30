import type {
  NormalizedRect,
  Point3D,
  RuntimeTargetZone,
  SemanticSide,
  StepSpec
} from "../domain/types";

export interface StagePoint {
  x: number;
  y: number;
}

/** Mirrored selfie view: the user's anatomical left appears stage-left. */
export function outwardDirectionForSide(side: SemanticSide): -1 | 1 | undefined {
  if (side === "user_left") return -1;
  if (side === "user_right") return 1;
  return undefined;
}

/** Orders an existing brow path from its inner endpoint towards the temple. */
export function orderBrowPointsOutward(points: StagePoint[], side: SemanticSide): StagePoint[] {
  if (points.length < 2) return [...points];
  const first = points[0];
  const last = points[points.length - 1];
  const firstIsInner = side === "user_left"
    ? first.x >= last.x
    : side === "user_right"
      ? first.x <= last.x
      : true;
  return firstIsInner ? [...points] : [...points].reverse();
}

export function unpackLandmarks(data?: Float32Array): Point3D[] {
  if (!data) return [];
  const points: Point3D[] = [];
  for (let index = 0; index + 2 < data.length; index += 3) {
    points.push({ x: data[index], y: data[index + 1], z: data[index + 2] });
  }
  return points;
}

export function packLandmarks(points: Array<{ x: number; y: number; z?: number }>): Float32Array {
  const packed = new Float32Array(points.length * 3);
  points.forEach((point, index) => {
    packed[index * 3] = point.x;
    packed[index * 3 + 1] = point.y;
    packed[index * 3 + 2] = point.z ?? 0;
  });
  return packed;
}

export function boundingBox(points: Point3D[]): NormalizedRect | undefined {
  if (!points.length) return undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

/** Computes bounds without allocating hundreds of temporary landmark objects. */
export function boundingBoxPacked(data?: Float32Array): NormalizedRect | undefined {
  if (!data || data.length < 3) return undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let found = false;
  for (let index = 0; index + 2 < data.length; index += 3) {
    const x = data[index];
    const y = data[index + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    found = true;
  }
  return found
    ? { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) }
    : undefined;
}

function take(points: Point3D[], indices: number[]): Point3D[] {
  return indices.map((index) => points[index]).filter(Boolean);
}

function centroid(points: Point3D[]): Point3D {
  const count = Math.max(1, points.length);
  return points.reduce(
    (sum, point) => ({ x: sum.x + point.x / count, y: sum.y + point.y / count, z: sum.z + point.z / count }),
    { x: 0, y: 0, z: 0 }
  );
}

function scalePolygon(points: Point3D[], factor: number): Point3D[] {
  const center = centroid(points);
  return points.map((point) => ({
    x: center.x + (point.x - center.x) * factor,
    y: center.y + (point.y - center.y) * factor,
    z: point.z
  }));
}

export function buildTargetZones(step: StepSpec, facePoints: Point3D[]): RuntimeTargetZone[] {
  if (!facePoints.length) return [];
  const faceBox = boundingBox(facePoints);
  if (!faceBox) return [];
  const faceWidth = faceBox.width;
  return step.targetZones.flatMap<RuntimeTargetZone>((zone) => {
    // Anchor IDs, labels, IDs and anatomical sides are content data. They are
    // never inferred from the step phase or swapped for the mirrored preview.
    const anchors = take(facePoints, zone.anchorIds);
    if (!anchors.length) return [];

    if (zone.kind === "eyebrow") {
      if (anchors.length < 2) return [];
      return [{
        id: zone.id,
        label: zone.label,
        side: zone.side,
        visualCue: zone.visualCue,
        kind: "polyline",
        points: anchors,
        tolerance: Math.max(0.012, faceWidth * 0.035)
      }];
    }

    if (zone.kind === "cheek") {
      return [{
        id: zone.id,
        label: zone.label,
        side: zone.side,
        visualCue: zone.visualCue,
        kind: "ellipse",
        center: centroid(anchors),
        radiusX: Math.max(0.012, faceWidth * 0.12),
        radiusY: Math.max(0.008, faceWidth * 0.075)
      }];
    }

    if (anchors.length < 3) return [];
    return [{
      id: zone.id,
      label: zone.label,
      side: zone.side,
      visualCue: zone.visualCue,
      kind: "polygon",
      points: zone.kind === "lips" ? scalePolygon(anchors, 1.15) : anchors
    }];
  });
}

function distance(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function distanceToSegment(point: Point3D, start: Point3D, end: Point3D): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return distance(point, start);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

export function pointInPolygon(point: Point3D, polygon: Point3D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    const intersects =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || Number.EPSILON) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function hitTestZone(point: Point3D, zone: RuntimeTargetZone): boolean {
  if (zone.kind === "ellipse") {
    const nx = (point.x - zone.center.x) / zone.radiusX;
    const ny = (point.y - zone.center.y) / zone.radiusY;
    return nx * nx + ny * ny <= 1;
  }
  if (zone.kind === "polygon") return pointInPolygon(point, zone.points);
  for (let index = 0; index < zone.points.length - 1; index += 1) {
    if (distanceToSegment(point, zone.points[index], zone.points[index + 1]) <= zone.tolerance) return true;
  }
  return false;
}

export function interactionPointForStep(step: StepSpec, handPoints: Point3D[]): Point3D | undefined {
  if (!handPoints.length) return undefined;
  const interactionPoint = step.targetZones
    .map((zone) => zone.interactionPoint)
    .find((candidate) => candidate !== "user_confirmation_only");

  if (!interactionPoint) return undefined;
  if (interactionPoint === "index_fingertip") return handPoints[8];
  if (interactionPoint === "thumb_index_midpoint") {
    const thumbTip = handPoints[4];
    const indexTip = handPoints[8];
    if (!thumbTip || !indexTip) return undefined;
    return {
      x: (thumbTip.x + indexTip.x) / 2,
      y: (thumbTip.y + indexTip.y) / 2,
      z: (thumbTip.z + indexTip.z) / 2
    };
  }

  // MediaPipe hand z is relative depth with smaller values closer to the
  // camera. This makes "nearest_fingertip" deterministic without relying on a
  // hard-coded cosmetic step.
  const fingertips = [4, 8, 12, 16, 20]
    .map((index) => handPoints[index])
    .filter((point): point is Point3D => Boolean(point));
  return fingertips.reduce<Point3D | undefined>(
    (nearest, point) => (!nearest || point.z < nearest.z ? point : nearest),
    undefined
  );
}

export interface StageTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  drawWidth: number;
  drawHeight: number;
}

export function createContainTransform(
  sourceWidth: number,
  sourceHeight: number,
  stageWidth: number,
  stageHeight: number
): StageTransform {
  if (!sourceWidth || !sourceHeight || !stageWidth || !stageHeight) {
    return { scale: 1, offsetX: 0, offsetY: 0, drawWidth: stageWidth, drawHeight: stageHeight };
  }
  const scale = Math.min(stageWidth / sourceWidth, stageHeight / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  return {
    scale,
    drawWidth,
    drawHeight,
    offsetX: (stageWidth - drawWidth) / 2,
    offsetY: (stageHeight - drawHeight) / 2
  };
}

export function mapPointToStage(
  point: Point3D,
  sourceWidth: number,
  sourceHeight: number,
  stageWidth: number,
  stageHeight: number,
  mirror = true
): Point3D {
  const transform = createContainTransform(sourceWidth, sourceHeight, stageWidth, stageHeight);
  return {
    x: transform.offsetX + (mirror ? 1 - point.x : point.x) * transform.drawWidth,
    y: transform.offsetY + point.y * transform.drawHeight,
    z: point.z
  };
}
