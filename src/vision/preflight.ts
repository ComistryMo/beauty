import type { FrameLuminance, NormalizedRect, Point3D, VisionSnapshot } from "../domain/types";
import { unpackLandmarks } from "./geometry";

export interface PreflightCheck {
  id: "face" | "frame" | "distance" | "pose" | "light";
  label: string;
  status: "pass" | "suggestion" | "pending";
  message: string;
}

export interface PreflightResult {
  checks: PreflightCheck[];
  allGood: boolean;
  primaryMessage: string;
}

function faceInside(rect?: NormalizedRect): boolean {
  if (!rect) return false;
  return rect.x >= 0.04 && rect.y >= 0.04 && rect.x + rect.width <= 0.96 && rect.y + rect.height <= 0.96;
}

function poseUsable(points: Point3D[]): boolean {
  const leftEye = points[33];
  const rightEye = points[263];
  const nose = points[1];
  if (!leftEye || !rightEye || !nose) return false;
  const eyeDistance = Math.max(0.001, Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y));
  const eyeMidX = (leftEye.x + rightEye.x) / 2;
  const roll = Math.abs(rightEye.y - leftEye.y) / eyeDistance;
  const yawProxy = Math.abs(nose.x - eyeMidX) / eyeDistance;
  return roll <= 0.18 && yawProxy <= 0.22;
}

function lightUsable(light?: FrameLuminance): boolean {
  return Boolean(
    light &&
      light.mean >= 0.18 &&
      light.mean <= 0.9 &&
      light.darkFraction < 0.45 &&
      light.brightFraction < 0.45 &&
      light.outerMean - light.centerMean < 0.2
  );
}

export function evaluatePreflight(snapshot: VisionSnapshot): PreflightResult {
  const face = snapshot.face;
  const points = unpackLandmarks(face?.landmarks);
  const found = Boolean(face?.found && points.length);
  const rect = face?.boundingBox;
  const inside = found && faceInside(rect);
  const heightOk = Boolean(rect && rect.height >= 0.25 && rect.height <= 0.7);
  const poseOk = found && poseUsable(points);
  const lightingOk = lightUsable(snapshot.luminance);

  const checks: PreflightCheck[] = [
    {
      id: "face",
      label: "看到脸部",
      status: found ? "pass" : "pending",
      message: found ? "已经看到您的脸。请单独使用此镜面。" : "请让完整脸部出现在画面中。"
    },
    {
      id: "frame",
      label: "完整入框",
      status: inside ? "pass" : found ? "suggestion" : "pending",
      message: inside ? "额头、下巴和脸侧都在画面内。" : "请后退或向中间移动一些。"
    },
    {
      id: "distance",
      label: "距离合适",
      status: heightOk ? "pass" : found ? "suggestion" : "pending",
      message: heightOk ? "当前距离适合显示引导。" : rect && rect.height > 0.7 ? "请稍微后退一些。" : "请稍微靠近一些。"
    },
    {
      id: "pose",
      label: "正对镜头",
      status: poseOk ? "pass" : found ? "suggestion" : "pending",
      message: poseOk ? "当前姿态适合指导。" : "请稍微正对镜头；也可以手动继续。"
    },
    {
      id: "light",
      label: "光线可用",
      status: lightingOk ? "pass" : snapshot.luminance ? "suggestion" : "pending",
      message: lightingOk ? "当前光线适合追踪。" : "请面向柔和光源，避免过暗或强背光。"
    }
  ];
  const allGood = checks.every((check) => check.status === "pass");
  const primaryMessage = checks.find((check) => check.status !== "pass")?.message ?? "准备好了，可以开始。";
  return { checks, allGood, primaryMessage };
}
