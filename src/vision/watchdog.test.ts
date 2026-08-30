import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VISION_INIT_TIMEOUT_MS, VisionWatchdog } from "./watchdog";

describe("VisionWatchdog", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reports initialization timeout unless Face becomes ready", () => {
    const onTimeout = vi.fn();
    const watchdog = new VisionWatchdog(onTimeout);
    watchdog.armInit(15_000);
    vi.advanceTimersByTime(14_999);
    expect(onTimeout).not.toHaveBeenCalled();
    watchdog.markReady();
    vi.advanceTimersByTime(1);
    expect(onTimeout).not.toHaveBeenCalled();

    watchdog.armInit(15_000);
    vi.advanceTimersByTime(15_000);
    expect(onTimeout).toHaveBeenCalledWith("init");
  });

  it("allows a slow mobile cold start before using the default timeout", () => {
    const onTimeout = vi.fn();
    const watchdog = new VisionWatchdog(onTimeout);
    watchdog.armInit();
    vi.advanceTimersByTime(VISION_INIT_TIMEOUT_MS - 1);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledWith("init");
  });

  it("reports a stuck frame and ignores superseded timer callbacks", () => {
    const onTimeout = vi.fn();
    const watchdog = new VisionWatchdog(onTimeout);
    watchdog.armFrame(2_000);
    vi.advanceTimersByTime(1_000);
    watchdog.armFrame(2_000);
    vi.advanceTimersByTime(1_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(onTimeout).toHaveBeenCalledOnce();
    expect(onTimeout).toHaveBeenCalledWith("frame");
  });

  it("clears both timers on result/dispose", () => {
    const onTimeout = vi.fn();
    const watchdog = new VisionWatchdog(onTimeout);
    watchdog.armInit(10);
    watchdog.armFrame(10);
    watchdog.markResult();
    watchdog.dispose();
    vi.runAllTimers();
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
