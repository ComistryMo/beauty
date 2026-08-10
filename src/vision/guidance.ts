import type { GuidanceProgress, Point3D, RuntimeTargetZone, StepSpec } from "../domain/types";
import { hitTestZone } from "./geometry";

export class GuidanceTracker {
  private stepId = "";
  private dwell = new Map<string, number>();
  private observed = new Set<string>();
  private lastAtMs?: number;

  reset(stepId = ""): void {
    this.stepId = stepId;
    this.dwell.clear();
    this.observed.clear();
    this.lastAtMs = undefined;
  }

  update(step: StepSpec, zones: RuntimeTargetZone[], interactionPoint: Point3D | undefined, atMs: number): GuidanceProgress {
    if (this.stepId !== step.id) this.reset(step.id);
    const activeZoneIds = interactionPoint ? zones.filter((zone) => hitTestZone(interactionPoint, zone)).map((zone) => zone.id) : [];
    const delta = this.lastAtMs === undefined ? 0 : Math.max(0, Math.min(250, atMs - this.lastAtMs));
    this.lastAtMs = atMs;

    for (const zoneId of activeZoneIds) {
      const next = (this.dwell.get(zoneId) ?? 0) + delta;
      this.dwell.set(zoneId, next);
      const rule = step.validationRules.find(
        (candidate) => candidate.kind === "point_in_zone" && candidate.targetZoneIds?.includes(zoneId)
      );
      if (rule?.dwellMs && next >= rule.dwellMs) this.observed.add(zoneId);
    }

    const observedZoneIds = [...this.observed];
    let message = "请按当前步骤慢慢操作；系统只提供位置建议。";
    if (!interactionPoint && zones.length) message = "暂时没有看到手部；您仍可使用按钮继续。";
    else if (activeZoneIds.length) message = "手已接近建议区域，请按自己的节奏操作。";
    if (zones.length === 2 && observedZoneIds.length === 1) message = "已观察到一侧操作，另一侧可按需要继续。";
    if (zones.length > 0 && observedZoneIds.length === zones.length) message = "建议区域都已观察到操作，您可以进入下一步。";

    return { activeZoneIds, observedZoneIds, message };
  }
}
