import type { PerfMetrics, QualityLevel } from "../domain/types";

const nextQuality: Record<QualityLevel, QualityLevel> = {
  preferred: "face_only",
  face_only: "conserve",
  conserve: "static",
  static: "static"
};

export interface PerformanceDecision {
  quality: QualityLevel;
  changed: boolean;
  reason?: string;
}

const DEGRADE_AFTER_MS = 5_000;
const MIN_FACE_HZ = 12;
const MIN_HAND_HZ = 6;

export interface EffectiveVisionRates {
  faceHz?: number;
  handHz?: number;
}

export function effectiveVisionRates(metrics: PerfMetrics): EffectiveVisionRates {
  if (!Number.isFinite(metrics.windowMs) || metrics.windowMs <= 0) return {};
  const seconds = metrics.windowMs / 1_000;
  return {
    faceHz: metrics.faceCalls / seconds,
    handHz: metrics.handCalls / seconds
  };
}

export class PerformanceGovernor {
  private quality: QualityLevel;
  private consecutiveSlowMs = 0;
  private samplingEpoch?: number;

  constructor(initial: QualityLevel) {
    this.quality = initial;
  }

  evaluate(metrics: PerfMetrics, uiFrameIntervalP95Ms?: number): PerformanceDecision {
    if (metrics.samplingEpoch !== this.samplingEpoch) {
      this.consecutiveSlowMs = 0;
      this.samplingEpoch = metrics.samplingEpoch;
    }
    const rates = effectiveVisionRates(metrics);
    const faceRateSlow = rates.faceHz !== undefined && rates.faceHz < MIN_FACE_HZ;
    const handRateSlow =
      metrics.handsExpected === true && rates.handHz !== undefined && rates.handHz < MIN_HAND_HZ;
    const slow =
      (metrics.faceLatencyP95Ms ?? 0) > 120 ||
      (metrics.handLatencyP95Ms ?? 0) > 180 ||
      (uiFrameIntervalP95Ms ?? 0) > 41.7 ||
      faceRateSlow ||
      handRateSlow;
    const measuredWindowMs =
      Number.isFinite(metrics.windowMs) && metrics.windowMs > 0 ? metrics.windowMs : 0;
    this.consecutiveSlowMs = slow ? this.consecutiveSlowMs + measuredWindowMs : 0;
    if (this.consecutiveSlowMs < DEGRADE_AFTER_MS || this.quality === "static") {
      return { quality: this.quality, changed: false };
    }
    this.consecutiveSlowMs = 0;
    this.quality = nextQuality[this.quality];
    const reason =
      this.quality === "face_only"
        ? "设备负载较高，免触控与手部区域提示已关闭，请使用按钮。"
        : this.quality === "conserve"
          ? "设备负载仍较高，已降低人脸分析频率。"
          : "设备暂时无法稳定运行实时分析，已关闭分析；镜面和按钮教程仍可使用。";
    return { quality: this.quality, changed: true, reason };
  }
}

export class UiFrameMonitor {
  private intervals: number[] = [];
  private lastAt?: number;
  private handle?: number;

  start(): void {
    if (this.handle !== undefined) return;
    const tick = (at: number) => {
      if (this.lastAt !== undefined) {
        this.intervals.push(at - this.lastAt);
        if (this.intervals.length > 300) this.intervals.shift();
      }
      this.lastAt = at;
      this.handle = requestAnimationFrame(tick);
    };
    this.handle = requestAnimationFrame(tick);
  }

  p95(): number | undefined {
    if (!this.intervals.length) return undefined;
    const sorted = [...this.intervals].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  }

  stop(): void {
    if (this.handle !== undefined) cancelAnimationFrame(this.handle);
    this.handle = undefined;
    this.intervals = [];
    this.lastAt = undefined;
  }
}
