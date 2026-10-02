import { expect, test, type Page } from "@playwright/test";

interface FramePacket {
  sessionId: string;
  seq: number;
  capturedAtMs: number;
  samplingEpoch: number;
}

interface CallVisionHarness {
  captures: number;
  frames: FramePacket[];
  samplingEpoch: number;
  handsEnabled: boolean;
  qualities: string[];
  track?: MediaStreamTrack;
  setHidden(value: boolean): void;
  holdResults(): void;
  freezeVideo(): void;
  resumeResults(withPalm?: boolean): void;
  roundtripAndReplay(task: "face" | "hand"): Promise<{ ageMs: number; oldEpoch: number; newEpoch: number }>;
}

type VisionWindow = Window & { __callVision: CallVisionHarness };

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin || url.pathname === "/api/speech/synthesize" ||
      url.pathname.startsWith("/assets/models/") || url.pathname.startsWith("/assets/mediapipe/")) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.addInitScript(() => {
    let hidden = false;
    let hold = false;
    let videoFrozen = false;
    let palm = false;
    let pending: FramePacket | undefined;
    let held: (() => void) | undefined;
    let worker: ControlledWorker;
    const face = new Float32Array(468 * 3);
    for (let index = 0; index < 468; index += 1) face.set([0.5, 0.5, 0], index * 3);
    for (const [index, x, y] of [[10, 0.32, 0.25], [152, 0.68, 0.75], [33, 0.42, 0.42], [263, 0.58, 0.42], [1, 0.5, 0.52]]) {
      face.set([x, y, 0], index * 3);
    }
    const hand = new Float32Array(21 * 3);
    for (let index = 0; index < 21; index += 1) hand.set([0.8, 0.38, 0], index * 3);
    for (const [index, x, y] of [
      [0, 0.8, 0.4], [5, 0.76, 0.32], [9, 0.79, 0.31], [13, 0.82, 0.32], [17, 0.85, 0.34],
      [6, 0.76, 0.25], [8, 0.76, 0.07], [10, 0.79, 0.24], [12, 0.79, 0.05],
      [14, 0.82, 0.25], [16, 0.82, 0.07], [18, 0.85, 0.27], [20, 0.85, 0.1]
    ]) hand.set([x, y, 0], index * 3);
    const nextTask = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const harness: CallVisionHarness = {
      captures: 0, frames: [], samplingEpoch: 0, handsEnabled: false, qualities: [],
      setHidden(value) {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      },
      holdResults() { hold = true; },
      freezeVideo() { videoFrozen = true; },
      resumeResults(withPalm = false) {
        hold = false;
        videoFrozen = false;
        palm = withPalm;
        if (pending) {
          const frame = pending;
          pending = undefined;
          worker.result(frame, "face");
        }
      },
      async roundtripAndReplay(task) {
        hold = true;
        // Wait in the page for the very next frame so the old result remains
        // younger than the separate 250ms age guard during this quick switch.
        await new Promise<void>((resolve) => { held = resolve; });
        const old = pending!;
        pending = undefined;
        document.querySelector<HTMLButtonElement>('[aria-label="展开小愈通话界面"]')!.click();
        await nextTask();
        document.querySelector<HTMLButtonElement>(".call-back-button")!.click();
        await nextPaint();
        await nextTask();
        if (task === "hand") {
          // A fresh face makes the stale Hand payload otherwise eligible for
          // gesture recognition; the capture cutoff must still reject it.
          worker.result({ ...old, capturedAtMs: performance.now() }, "face");
        }
        const ageMs = performance.now() - old.capturedAtMs;
        worker.result(old, task);
        worker.emit({
          type: "PERF_METRICS", sessionId: old.sessionId,
          metrics: { samplingEpoch: old.samplingEpoch, windowMs: 10_000, faceCalls: 0, handCalls: 0, handsExpected: true, inputFramesSkipped: 0 }
        });
        return { ageMs, oldEpoch: old.samplingEpoch, newEpoch: harness.samplingEpoch };
      }
    };
    class ControlledWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      sessionId = "";
      terminated = false;
      constructor() { worker = this; }
      emit(message: unknown) {
        if (!this.terminated) this.onmessage?.(new MessageEvent("message", { data: message }));
      }
      result(packet: FramePacket, task: "face" | "hand") {
        this.emit({
          type: "VISION_RESULT", sessionId: packet.sessionId,
          result: {
            sessionId: packet.sessionId, seq: packet.seq, capturedAtMs: packet.capturedAtMs,
            completedAtMs: performance.now(), sourceWidth: 640, sourceHeight: 480,
            taskRan: task, delegate: "CPU", inferenceMs: 1,
            luminance: { mean: 0.5, darkFraction: 0, brightFraction: 0, centerMean: 0.5, outerMean: 0.5 },
            ...(task === "face" ? { face: { found: true, landmarks: face.slice() } }
              : { hand: { landmarks: hand.slice(), handedness: "Right", handednessScore: 1 } })
          }
        });
      }
      postMessage(message: { type: string; sessionId: string; seq: number; capturedAtMs: number; frame?: ImageBitmap; samplingEpoch: number; enabled: boolean; quality: string }) {
        if (message.type === "INIT") {
          this.sessionId = message.sessionId;
          queueMicrotask(() => this.emit({ type: "READY", sessionId: this.sessionId, component: "face", delegate: "CPU", packageVersion: "1.0.1" }));
        } else if (message.type === "RESET_METRICS") {
          harness.samplingEpoch = message.samplingEpoch;
        } else if (message.type === "ENABLE_HANDS") {
          harness.handsEnabled = message.enabled;
          queueMicrotask(() => this.emit(message.enabled
            ? { type: "READY", sessionId: this.sessionId, component: "hand", delegate: "CPU", packageVersion: "1.0.1" }
            : { type: "HAND_DISABLED", sessionId: this.sessionId }));
        } else if (message.type === "SET_QUALITY") {
          harness.qualities.push(message.quality);
        } else if (message.type === "PROCESS_FRAME") {
          const packet = { sessionId: message.sessionId, seq: message.seq, capturedAtMs: message.capturedAtMs, samplingEpoch: harness.samplingEpoch };
          harness.frames.push(packet);
          message.frame!.close();
          if (hold) {
            pending = packet;
            held?.();
            held = undefined;
          } else {
            queueMicrotask(() => this.result(packet, palm && harness.handsEnabled && packet.seq % 2 === 0 ? "hand" : "face"));
          }
        } else if (message.type === "DISPOSE") this.terminate();
      }
      terminate() { this.terminated = true; }
    }
    const createBitmap = window.createImageBitmap;
    window.createImageBitmap = ((...args: unknown[]) => {
      harness.captures += 1;
      return Reflect.apply(createBitmap, window, args);
    }) as typeof window.createImageBitmap;
    Object.defineProperty(window, "__callVision", { value: harness });
    Object.defineProperty(window, "Worker", { configurable: true, value: ControlledWorker });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: undefined });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: undefined });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 480;
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#d9b29b";
        context.fillRect(0, 0, 640, 480);
        const stream = canvas.captureStream(30);
        const track = stream.getVideoTracks()[0];
        harness.track = track;
        let tick = 0;
        const timer = window.setInterval(() => {
          if (track.readyState === "ended") { window.clearInterval(timer); return; }
          if (videoFrozen) return;
          context.fillStyle = tick++ % 2 ? "#d9b29b" : "#d8b19a";
          context.fillRect(0, 0, 1, 1);
        }, 33);
        return stream;
      } }
    });
  });
});

const sample = (page: Page) => page.evaluate(() => {
  const test = (window as VisionWindow).__callVision;
  return { captures: test.captures, frames: test.frames.length, track: test.track?.readyState, hands: test.handsEnabled };
});

async function expectStopped(page: Page, track: "live" | "ended" = "live") {
  await expect.poll(async () => {
    const state = await sample(page);
    return { track: state.track, hands: state.hands };
  }).toEqual({ track, hands: false });
  const stopped = await sample(page);
  await page.waitForTimeout(220);
  expect(await sample(page)).toEqual({ ...stopped, track, hands: false });
  return stopped;
}

async function openPrecheck(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "呼叫美愈", exact: true }).click();
  await page.getByRole("button", { name: "打开摄像头", exact: true }).click();
  await expect(page.getByRole("heading", { name: "调整画面", exact: true })).toBeVisible();
  await expect(page.getByText("已经看到您的脸。请单独使用此镜面。", { exact: true })).toBeVisible();
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(3);
}

async function startGuidance(page: Page) {
  await page.getByRole("button", { name: /继续$/ }).click();
  await expect(page.getByRole("heading", { name: "准备与安全", exact: true })).toBeVisible();
  await page.getByText("更多控制", { exact: true }).click();
  await page.getByRole("checkbox", { name: /张掌进入下一步/ }).check();
  await expect.poll(async () => (await sample(page)).hands).toBe(true);
}

test("展开通话停止采样但保留镜面，暂停、后台与退出遵守同一边界", async ({ page }) => {
  await openPrecheck(page);
  await startGuidance(page);
  await page.getByRole("button", { name: "展开小愈通话界面", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "正在与小愈通话" })).toBeVisible();
  await expect.poll(async () => (await sample(page)).hands).toBe(false);
  const expanded = await expectStopped(page);
  await page.getByRole("button", { name: "返回镜面", exact: true }).click();
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(expanded.frames + 2);
  await expect.poll(async () => (await sample(page)).hands).toBe(true);

  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(page.getByRole("button", { name: "继续", exact: true })).toBeVisible();
  const paused = await expectStopped(page);
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(paused.frames + 2);

  await page.evaluate(() => (window as VisionWindow).__callVision.setHidden(true));
  await expect.poll(async () => (await sample(page)).hands).toBe(false);
  const hidden = await expectStopped(page);
  await page.evaluate(() => (window as VisionWindow).__callVision.setHidden(false));
  await expect(page.getByRole("heading", { name: "调整画面", exact: true })).toBeVisible();
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(hidden.frames + 2);
  await page.getByRole("button", { name: /继续$/ }).click();
  await page.getByRole("button", { name: "退出并关闭镜面", exact: true }).click();
  await expect(page.getByRole("button", { name: "退出并清理", exact: true })).toBeVisible();
  await expectStopped(page);
  await page.getByRole("button", { name: "退出并清理", exact: true }).click();
  await expect.poll(async () => (await sample(page)).track).toBe("ended");
  await expectStopped(page, "ended");
});

test("快速展开再返回不会用旧 Face 重新填充预检或接受旧性能降档", async ({ page }) => {
  await openPrecheck(page);
  await page.getByRole("button", { name: "展开小愈通话界面", exact: true }).click();
  // The hidden precheck must not finish its 800ms stability timer using the
  // face snapshot retained behind the conversation overlay.
  await page.waitForTimeout(900);
  await expect(page.locator('[role="progressbar"][aria-label="画面稳定进度"]')).toHaveAttribute("aria-valuenow", "0");
  await page.getByRole("button", { name: "返回镜面", exact: true }).click();
  await expect(page.getByText("已经看到您的脸。请单独使用此镜面。", { exact: true })).toBeVisible();
  const replay = await page.evaluate(() => (window as VisionWindow).__callVision.roundtripAndReplay("face"));
  expect(replay.ageMs).toBeLessThan(250);
  expect(replay.newEpoch).toBeGreaterThan(replay.oldEpoch);
  await expect(page.getByRole("list").getByText("请让完整脸部出现在画面中。", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "画面稳定进度" })).toHaveAttribute("aria-valuenow", "0");
  expect(await page.evaluate(() => (window as VisionWindow).__callVision.qualities)).toEqual([]);
  await page.evaluate(() => (window as VisionWindow).__callVision.resumeResults());
  await expect(page.getByText("已经看到您的脸。请单独使用此镜面。", { exact: true })).toBeVisible();
});

test("旧 Hand 不会在返回后启动张掌，新的有效手势仍可前进", async ({ page }) => {
  await openPrecheck(page);
  await startGuidance(page);
  const replay = await page.evaluate(() => (window as VisionWindow).__callVision.roundtripAndReplay("hand"));
  expect(replay.ageMs).toBeLessThan(250);
  await expect(page.locator(".camera-equivalent")).not.toContainText("张掌保持进度");
  await expect(page.getByRole("heading", { name: "准备与安全", exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /张掌进入下一步/ })).toBeEnabled();
  expect(await page.evaluate(() => (window as VisionWindow).__callVision.qualities)).toEqual([]);
  await page.evaluate(() => (window as VisionWindow).__callVision.resumeResults(true));
  await expect(page.locator(".camera-equivalent")).toContainText("张掌保持进度");
  await expect(page.getByRole("heading", { name: "轻薄底妆", exact: true })).toBeVisible();
});

for (const fullyStable of [false, true]) {
  test(`预检${fullyStable ? "稳定完成后" : "稳定期间"}停帧会撤销过期检查，恢复后重新计时`, async ({ page }) => {
    await openPrecheck(page);
    const progress = page.getByRole("progressbar", { name: "画面稳定进度" });
    if (fullyStable) await expect(progress).toHaveAttribute("aria-valuenow", "100");
    else expect(Number(await progress.getAttribute("aria-valuenow"))).toBeLessThan(100);
    await page.evaluate((freeze) => {
      const harness = (window as VisionWindow).__callVision;
      if (freeze) harness.freezeVideo();
      else harness.holdResults();
    }, fullyStable);
    // A pending Worker is inspected before its two-second watchdog. A frozen
    // video is inspected after that window: it sends no frame to arm a timer.
    await page.waitForTimeout(fullyStable ? 2_300 : 900);
    await expect(progress).toHaveAttribute("aria-valuenow", "0", { timeout: 200 });
    await expect(page.locator('.check-list [data-status="pass"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "跳过检查，手动继续" })).toBeEnabled();
    await page.evaluate(() => (window as VisionWindow).__callVision.resumeResults());
    await expect(page.getByRole("button", { name: "画面合适，继续" })).toBeVisible();
    expect(Number(await progress.getAttribute("aria-valuenow"))).toBeLessThan(100);
    await expect(progress).toHaveAttribute("aria-valuenow", "100");
  });
}
