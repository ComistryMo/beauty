export interface LandmarkSmootherOptions {
  minAlpha?: number;
  maxAlpha?: number;
  speedGain?: number;
  resetGapMs?: number;
}

/**
 * Adaptive exponential smoothing for packed x/y/z landmark arrays.
 * Small frame-to-frame changes receive stronger smoothing; deliberate fast
 * movement receives a larger alpha so the overlay does not visibly lag.
 */
export class LandmarkSmoother {
  private previous?: Float32Array;
  private lastAtMs?: number;
  private readonly minAlpha: number;
  private readonly maxAlpha: number;
  private readonly speedGain: number;
  private readonly resetGapMs: number;

  constructor(options: LandmarkSmootherOptions = {}) {
    this.minAlpha = options.minAlpha ?? 0.34;
    this.maxAlpha = options.maxAlpha ?? 0.88;
    this.speedGain = options.speedGain ?? 1.4;
    this.resetGapMs = options.resetGapMs ?? 250;
  }

  smooth(input: Float32Array, atMs: number): Float32Array {
    const previous = this.previous;
    const deltaMs = this.lastAtMs === undefined ? undefined : atMs - this.lastAtMs;
    if (
      !previous ||
      previous.length !== input.length ||
      deltaMs === undefined ||
      deltaMs <= 0 ||
      deltaMs > this.resetGapMs
    ) {
      return this.seed(input, atMs);
    }

    const output = new Float32Array(input.length);
    const seconds = Math.max(0.001, deltaMs / 1_000);
    for (let index = 0; index < input.length; index += 1) {
      const current = Number.isFinite(input[index]) ? input[index] : previous[index];
      const movementPerSecond = Math.abs(current - previous[index]) / seconds;
      const alpha = Math.min(
        this.maxAlpha,
        Math.max(this.minAlpha, this.minAlpha + movementPerSecond * this.speedGain)
      );
      output[index] = previous[index] + (current - previous[index]) * alpha;
    }
    this.previous = output;
    this.lastAtMs = atMs;
    return output;
  }

  reset(): void {
    this.previous = undefined;
    this.lastAtMs = undefined;
  }

  private seed(input: Float32Array, atMs: number): Float32Array {
    const output = new Float32Array(input);
    this.previous = output;
    this.lastAtMs = atMs;
    return output;
  }
}
