import { describe, expect, it } from "vitest";

import type { PerfMetrics } from "../domain/types";
import { effectiveVisionRates, PerformanceGovernor } from "./performance";

function metrics(overrides: Partial<PerfMetrics> = {}): PerfMetrics {
  return {
    windowMs: 2_500,
    faceCalls: 30,
    handCalls: 15,
    handsExpected: true,
    faceLatencyP95Ms: 80,
    handLatencyP95Ms: 120,
    inputFramesSkipped: 0,
    ...overrides
  };
}

describe("PerformanceGovernor", () => {
  it("keeps preferred quality for healthy metrics", () => {
    const governor = new PerformanceGovernor("preferred");
    expect(governor.evaluate(metrics(), 30)).toEqual({ quality: "preferred", changed: false });
  });

  it("requires five continuous slow seconds before degrading", () => {
    const governor = new PerformanceGovernor("preferred");
    const slow = metrics({ faceLatencyP95Ms: 121 });

    expect(governor.evaluate(slow)).toEqual({ quality: "preferred", changed: false });
    expect(governor.evaluate(slow)).toMatchObject({ quality: "face_only", changed: true });
  });

  it("resets the slow-window counter after a healthy window", () => {
    const governor = new PerformanceGovernor("preferred");
    const slow = metrics({ handLatencyP95Ms: 181 });

    governor.evaluate(slow);
    governor.evaluate(metrics());
    expect(governor.evaluate(slow)).toEqual({ quality: "preferred", changed: false });
  });

  it("does not combine slow windows across an explicit sampling restart", () => {
    const governor = new PerformanceGovernor("preferred");
    governor.evaluate(metrics({ samplingEpoch: 1, faceLatencyP95Ms: 121 }));
    const resumed = metrics({ samplingEpoch: 3, faceLatencyP95Ms: 121 });

    expect(governor.evaluate(resumed)).toEqual({ quality: "preferred", changed: false });
    expect(governor.evaluate(resumed)).toMatchObject({ quality: "face_only", changed: true });
  });

  it("degrades in order and never moves below static tutorial mode", () => {
    const governor = new PerformanceGovernor("preferred");
    const slow = metrics();
    const evaluateSlowPair = () => {
      governor.evaluate(slow, 42);
      return governor.evaluate(slow, 42);
    };

    expect(evaluateSlowPair()).toMatchObject({ quality: "face_only", changed: true });
    expect(evaluateSlowPair()).toMatchObject({ quality: "conserve", changed: true });
    expect(evaluateSlowPair()).toMatchObject({ quality: "static", changed: true });
    expect(governor.evaluate(slow, 100)).toEqual({ quality: "static", changed: false });
  });

  it("derives effective Face and Hand rates from the metrics window", () => {
    expect(effectiveVisionRates(metrics())).toEqual({ faceHz: 12, handHz: 6 });
    expect(effectiveVisionRates(metrics({ windowMs: 0 }))).toEqual({});
  });

  it("degrades after five seconds below the 12 Hz Face target", () => {
    const governor = new PerformanceGovernor("preferred");
    const lowFaceRate = metrics({ faceCalls: 29 });

    expect(governor.evaluate(lowFaceRate)).toEqual({ quality: "preferred", changed: false });
    expect(governor.evaluate(lowFaceRate)).toMatchObject({ quality: "face_only", changed: true });
  });

  it("uses the 6 Hz Hand target only while hands are expected", () => {
    const optionalHands = new PerformanceGovernor("preferred");
    const requiredHands = new PerformanceGovernor("preferred");
    const noHandCalls = metrics({ handCalls: 0, handsExpected: false });
    const slowHandCalls = metrics({ handCalls: 14, handsExpected: true });

    optionalHands.evaluate(noHandCalls);
    expect(optionalHands.evaluate(noHandCalls)).toEqual({ quality: "preferred", changed: false });
    requiredHands.evaluate(slowHandCalls);
    expect(requiredHands.evaluate(slowHandCalls)).toMatchObject({ quality: "face_only", changed: true });
  });

  it("accumulates variable slow windows and resets elapsed time after a healthy one", () => {
    const governor = new PerformanceGovernor("preferred");
    const slowTwoSeconds = metrics({ windowMs: 2_000, faceCalls: 20 });
    const slowOneSecond = metrics({ windowMs: 1_000, faceCalls: 10 });

    governor.evaluate(slowTwoSeconds);
    governor.evaluate(metrics());
    governor.evaluate(slowTwoSeconds);
    expect(governor.evaluate(slowTwoSeconds)).toEqual({ quality: "preferred", changed: false });
    expect(governor.evaluate(slowOneSecond)).toMatchObject({ quality: "face_only", changed: true });
  });
});
