import { describe, expect, it } from "vitest";

import { LandmarkSmoother } from "./smoothing";

describe("LandmarkSmoother", () => {
  it("copies the first frame without mutating its input", () => {
    const smoother = new LandmarkSmoother();
    const input = new Float32Array([0.1, 0.2, 0]);
    const output = smoother.smooth(input, 100);

    expect([...output]).toEqual([...input]);
    expect(output).not.toBe(input);
    output[0] = 0.9;
    expect(input[0]).toBeCloseTo(0.1);
  });

  it("damps small jitter while following larger deliberate movement faster", () => {
    const smoother = new LandmarkSmoother({ minAlpha: 0.3, maxAlpha: 0.9, speedGain: 1 });
    smoother.smooth(new Float32Array([0.5, 0.5, 0]), 0);
    const jitter = smoother.smooth(new Float32Array([0.51, 0.5, 0]), 50);
    const movement = smoother.smooth(new Float32Array([0.8, 0.5, 0]), 100);

    expect(jitter[0]).toBeGreaterThan(0.5);
    expect(jitter[0]).toBeLessThan(0.51);
    expect(movement[0]).toBeGreaterThan(0.7);
    expect(movement[0]).toBeLessThanOrEqual(0.8);
  });

  it("resets after a long gap, length change, or explicit reset", () => {
    const smoother = new LandmarkSmoother({ resetGapMs: 250 });
    smoother.smooth(new Float32Array([0.1, 0.2, 0]), 0);
    expect([...smoother.smooth(new Float32Array([0.9, 0.8, 0]), 300)]).toEqual([
      expect.closeTo(0.9),
      expect.closeTo(0.8),
      0
    ]);
    expect(smoother.smooth(new Float32Array([0.4, 0.5]), 320)).toEqual(new Float32Array([0.4, 0.5]));
    smoother.reset();
    expect(smoother.smooth(new Float32Array([0.7, 0.6]), 340)).toEqual(new Float32Array([0.7, 0.6]));
  });
});
