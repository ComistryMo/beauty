import { expect, test, type Page } from "@playwright/test";

interface LifecycleHarness {
  speech: Array<{ text: string; volume: number }>;
  speaking: boolean;
  recognitionActive: boolean;
  recognitionStops: number;
  recognitionAborts: number;
  cameraRequests: number;
  cameraTrack?: MediaStreamTrack;
  endCamera(): void;
  setHidden(hidden: boolean): void;
  emitFinalResult(text: string): void;
}

type LifecycleWindow = Window & { __lifecycle: LifecycleHarness };

test.beforeEach(async ({ page, baseURL }) => {
  // Exercise the application and browser media lifecycle without loading CV
  // models or allowing any provider request. Only same-origin static/config
  // requests are needed by this suite.
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin || url.pathname === "/api/speech/synthesize") {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.addInitScript(() => {
    let hidden = false;
    let currentRecognition: FakeRecognition | undefined;
    const harness: LifecycleHarness = {
      speech: [],
      speaking: false,
      recognitionActive: false,
      recognitionStops: 0,
      recognitionAborts: 0,
      cameraRequests: 0,
      endCamera() { this.cameraTrack?.dispatchEvent(new Event("ended")); },
      setHidden(value) {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      },
      emitFinalResult(text) {
        currentRecognition?.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, length: 1, 0: { transcript: text } }]
        });
      }
    };
    class FakeUtterance {
      text: string;
      lang = "";
      voice: unknown = null;
      rate = 1;
      pitch = 1;
      volume = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    class FakeSpeechSynthesis extends EventTarget {
      speaking = false;
      paused = false;
      queued = false;
      getVoices() {
        return [{ name: "测试设备中文", voiceURI: "lifecycle-local-zh", lang: "zh-CN", localService: true, default: true }];
      }
      speak(utterance: FakeUtterance) {
        harness.speech.push({ text: utterance.text, volume: utterance.volume });
        this.queued = true;
        harness.speaking = !this.paused;
        this.speaking = !this.paused;
      }
      // The browser's global pause survives cancel(), including a hangup.
      cancel() { harness.speaking = false; this.speaking = false; this.queued = false; }
      pause() { this.paused = true; }
      resume() { this.paused = false; this.speaking = this.queued; harness.speaking = this.queued; }
    }
    class FakeRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      constructor() { currentRecognition = this; }
      start() { harness.recognitionActive = true; this.onstart?.(); }
      stop() { harness.recognitionStops += 1; harness.recognitionActive = false; this.onend?.(); }
      abort() { harness.recognitionAborts += 1; harness.recognitionActive = false; this.onend?.(); }
    }
    Object.defineProperty(window, "__lifecycle", { configurable: true, value: harness });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: FakeUtterance });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: new FakeSpeechSynthesis() });
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    Object.defineProperty(window, "OffscreenCanvas", { configurable: true, value: undefined });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          harness.cameraRequests += 1;
          const canvas = document.createElement("canvas");
          canvas.width = 480;
          canvas.height = 640;
          const context = canvas.getContext("2d")!;
          context.fillStyle = "#d9b29b";
          context.fillRect(0, 0, canvas.width, canvas.height);
          const stream = canvas.captureStream(15);
          const track = stream.getVideoTracks()[0];
          harness.cameraTrack = track;
          let tick = 0;
          const timer = window.setInterval(() => {
            if (track.readyState === "ended") {
              window.clearInterval(timer);
              return;
            }
            context.fillStyle = tick++ % 2 ? "#d9b29b" : "#d8b19a";
            context.fillRect(0, 0, 1, 1);
          }, 66);
          return stream;
        }
      }
    });
  });
});

async function startCall(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call.getByText(/第 1 步，共 6 步：准备与安全/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBeGreaterThan(0);
  return call;
}

async function openMirror(page: Page) {
  await page.getByRole("dialog", { name: /正在与小愈通话/ }).getByRole("button", { name: "打开摄像头" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "准备与安全" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBe("live");
}

async function settleEffects(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function startCallWithFailedAiSpeech(page: Page, failure: "download" | "playback") {
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = function play() {
      if (this instanceof HTMLAudioElement) return Promise.reject(new DOMException("Controlled audio rejection", "NotAllowedError"));
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dispatchEvent(new Event("pause"));
    };
    HTMLMediaElement.prototype.load = function load() {};
  });
  await page.route("**/api/speech/config", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ ok: true, config: {
      provider: "MiniMax", dynamicAvailable: false, model: "speech-2.8-turbo", personas: [],
      fixedRoutine: {
        routineId: "silver-natural-glow", routineVersion: "0.1.0-prototype",
        assets: ["prepare", "base", "brow", "blush", "lip", "review"].map((stepId) => ({
          persona: "gentle", stepId, textHash: "0123456789abcdef", path: `/assets/audio/minimax/gentle/${stepId}-0123456789abcdef.mp3`
        }))
      }
    } })
  }));
  await page.route("**/assets/audio/minimax/gentle/*-0123456789abcdef.mp3", (route) => route.fulfill({
    status: failure === "download" ? 503 : 200,
    contentType: "audio/mpeg",
    body: "controlled clip"
  }));
  await page.goto("/");
  await page.getByText("教程与语音设置", { exact: true }).click();
  const engine = page.getByRole("combobox", { name: /^声音引擎/ });
  await expect(engine.locator('option[value="minimax"]')).toBeEnabled();
  await engine.selectOption("minimax");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.at(-1)?.text)).toContain("第 1 步");
  return call;
}

for (const failure of ["download", "playback"] as const) {
  test(`AI ${failure} 失败后按实际设备语音显示状态并继续原朗读`, async ({ page }) => {
    const call = await startCallWithFailedAiSpeech(page, failure);
    await expect.soft(call.locator(".call-status")).toHaveText("小愈正在说话");
    const speechCount = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
    await call.getByRole("button", { name: "暂停", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
    await call.getByRole("button", { name: "继续", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(false);
    expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(speechCount);
    await expect(call.locator(".call-status")).toHaveText("小愈正在说话");
  });

  for (const action of ["pause", "cancel-exit"] as const) {
    test(`镜面 AI ${failure} 降级后 ${action} 恢复同一设备朗读`, async ({ page }) => {
      await startCallWithFailedAiSpeech(page, failure);
      await openMirror(page);
      await expect(page.getByText("AI 语音暂时不可用，本步已改用设备语音。", { exact: true })).toBeVisible();
      await page.getByText("更多控制", { exact: true }).click();
      const speechCount = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
      if (action === "pause") {
        await page.getByRole("button", { name: "暂停", exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
        await page.getByRole("button", { name: "继续", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "退出并关闭镜面" }).click();
        await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
        await page.getByRole("button", { name: "继续教程", exact: true }).click();
      }
      await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(false);
      expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(speechCount);
    });
  }
}

for (const action of ["pause", "cancel-exit"] as const) {
  test(`明确停止朗读后 ${action} 不会重新开始本步语音`, async ({ page }) => {
    await startCallWithFailedAiSpeech(page, "download");
    await openMirror(page);
    await expect(page.getByText("AI 语音暂时不可用，本步已改用设备语音。", { exact: true })).toBeVisible();
    await page.getByText("更多控制", { exact: true }).click();
    await page.getByRole("button", { name: "停止朗读", exact: true }).click();
    const count = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
    if (action === "pause") {
      await page.getByRole("button", { name: "暂停", exact: true }).click();
      await page.getByRole("button", { name: "继续", exact: true }).click();
    } else {
      await page.getByRole("button", { name: "退出并关闭镜面" }).click();
      await page.getByRole("button", { name: "继续教程", exact: true }).click();
    }
    await settleEffects(page);
    expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(count);
    expect(await page.evaluate(() => window.speechSynthesis.speaking)).toBe(false);
  });
}

test("手动重播后暂停继续保留原朗读而不重复合成", async ({ page }) => {
  await startCallWithFailedAiSpeech(page, "download");
  await openMirror(page);
  await expect(page.getByText("AI 语音暂时不可用，本步已改用设备语音。", { exact: true })).toBeVisible();
  await page.getByText("更多控制", { exact: true }).click();
  const beforeReplay = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
  await page.getByRole("button", { name: "重播", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(beforeReplay + 1);
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(false);
  await settleEffects(page);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(beforeReplay + 1);
});

for (const interrupt of ["stop", "hide"] as const) {
  test(`取消退出后的延迟恢复不会越过 ${interrupt}`, async ({ page }) => {
    await startCall(page);
    await openMirror(page);
    await page.getByText("更多控制", { exact: true }).click();
    await page.getByRole("button", { name: "退出并关闭镜面" }).click();
    await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
    const count = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
    // Both actions occur before the next timer task. React's discrete update
    // is allowed to commit, while cancelExit's setTimeout(0) is still queued.
    await page.evaluate(async (action) => {
      const cancel = [...document.querySelectorAll<HTMLButtonElement>(".exit-dialog button")]
        .find((button) => button.textContent?.trim() === "继续教程");
      if (!cancel) throw new Error("Exit cancellation unavailable");
      cancel.click();
      await Promise.resolve();
      if (document.querySelector(".exit-dialog")) throw new Error("Cancelled exit has not committed");
      if (action === "hide") {
        (window as LifecycleWindow).__lifecycle.setHidden(true);
      } else {
        const stop = [...document.querySelectorAll<HTMLButtonElement>(".guide-secondary-controls button")]
          .find((button) => button.textContent?.trim() === "停止朗读");
        if (!stop || stop.disabled) throw new Error("Speech stop unavailable");
        stop.click();
      }
    }, interrupt);
    await settleEffects(page);
    expect(await page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
    expect(await page.evaluate(() => window.speechSynthesis.speaking)).toBe(false);
    expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(count);
  });
}

test("首页只看字幕的选择在通话中如实显示且可明确开启播报", async ({ page }) => {
  await page.goto("/");
  await page.getByText("教程与语音设置", { exact: true }).click();
  await page.getByRole("combobox", { name: "语音播报", exact: true }).selectOption("off");
  await page.getByRole("button", { name: "呼叫美愈", exact: true }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call.getByRole("button", { name: "开启播报", exact: true })).toBeVisible();
  await settleEffects(page);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(0);
  await call.getByRole("button", { name: "开启播报", exact: true }).click();
  await call.getByRole("button", { name: "再讲一遍", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.at(-1)?.text)).toContain("第 1 步");
  await expect(call.getByRole("button", { name: "关闭播报", exact: true })).toBeVisible();
});

test("否定文字和语音不会开摄像头、跳步或挂断，明确暂停优先", async ({ page }) => {
  const call = await startCall(page);
  const commands = ["我还没准备好打开摄像头", "还没完成", "不要下一步", "先别挂断"];
  for (const inputMode of ["text", "voice"] as const) {
    for (const command of commands) {
      if (inputMode === "text") {
        await call.getByLabel("输入一句话给小愈").fill(command);
        await call.getByLabel("输入一句话给小愈").press("Enter");
      } else {
        await call.getByRole("button", { name: "开始说话", exact: true }).click();
        await page.evaluate((text) => (window as LifecycleWindow).__lifecycle.emitFinalResult(text), command);
      }
      await expect(call.locator(".conversation-bubble.user p").last()).toHaveText(command);
      await settleEffects(page);
      expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraRequests)).toBe(0);
      await expect(call).toBeVisible();
      await expect(call.getByText(/第 2 步，共 6 步/)).toHaveCount(0);
    }
  }
  await call.getByLabel("输入一句话给小愈").fill("下一步之前先暂停");
  await call.getByLabel("输入一句话给小愈").press("Enter");
  await expect(call.getByRole("button", { name: "继续", exact: true })).toBeVisible();
  await expect(call.getByText(/第 2 步，共 6 步/)).toHaveCount(0);
  await call.getByLabel("输入一句话给小愈").fill("继续");
  await call.getByLabel("输入一句话给小愈").press("Enter");
  await expect(call.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await call.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
});

test("翻阅旧字幕时新提示保留阅读位置并可回到最新", async ({ page }) => {
  const call = await startCall(page);
  const input = call.getByRole("textbox", { name: "输入一句话给小愈" });
  for (let index = 0; index < 42; index += 1) {
    await input.fill("再讲一遍");
    await input.press("Enter");
  }
  await expect(call.locator(".conversation-bubble.assistant").last()).toContainText("第 1 步");
  const transcript = call.getByRole("log", { name: "对话字幕" });
  await transcript.evaluate((element) => {
    element.scrollTop = 100;
    element.dispatchEvent(new Event("scroll"));
  });
  await input.fill("再讲一遍");
  await input.press("Enter");
  await expect(call.getByRole("button", { name: "查看最新字幕", exact: true })).toBeVisible();
  const scrolledToBottom = () => transcript.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop < 8);
  expect(await scrolledToBottom()).toBe(false);
  await call.getByRole("button", { name: "查看最新字幕", exact: true }).click();
  await expect.poll(scrolledToBottom).toBe(true);
  await expect(transcript).toBeFocused();
});

test("通话发送后保留输入焦点，未发文字在往返镜面时保留，挂断后清空", async ({ page }) => {
  const call = await startCall(page);
  const input = call.getByRole("textbox", { name: "输入一句话给小愈" });
  await input.fill("再讲一遍");
  await call.getByRole("button", { name: "发送", exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await input.fill("这句话还没发送");
  await openMirror(page);
  await page.getByRole("button", { name: "展开小愈通话界面", exact: true }).click();
  await expect(input).toHaveValue("这句话还没发送");
  await call.getByRole("button", { name: "返回镜面", exact: true }).click();
  await page.getByRole("button", { name: "展开小愈通话界面", exact: true }).click();
  await expect(input).toHaveValue("这句话还没发送");
  await call.getByRole("button", { name: "挂断", exact: true }).first().click();
  await page.getByRole("button", { name: "呼叫美愈", exact: true }).click();
  await expect(input).toHaveValue("");
});

test("超长文字和语音不会被截成打开摄像头指令", async ({ page }) => {
  const call = await startCall(page);
  const input = call.getByRole("textbox", { name: "输入一句话给小愈" });
  const oversized = `打开摄像头${"暂时不要执行".repeat(50)}`;
  await input.fill(oversized);
  await input.press("Enter");
  await expect(call.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  await expect(input).toHaveValue(oversized);
  await expect(call.getByText("内容超过 200 字，尚未发送。请缩短后再发送。")).toBeVisible();
  await call.getByRole("button", { name: "开始说话", exact: true }).click();
  await page.evaluate((text) => (window as LifecycleWindow).__lifecycle.emitFinalResult(text), oversized);
  await expect(call.locator(".conversation-bubble.assistant").last()).toContainText("内容超过 200 字，尚未执行");
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBeUndefined();
  await expect(call.locator(".conversation-bubble.user").filter({ hasText: oversized })).toHaveCount(0);
});

test("镜面确认退出后释放摄像头并能再次呼叫美愈", async ({ page }) => {
  await startCall(page);
  await openMirror(page);
  await page.getByRole("button", { name: "退出并关闭镜面" }).click();
  await page.getByRole("button", { name: "退出并清理" }).click();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBe("ended");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  await expect(page.getByRole("dialog", { name: /正在与小愈通话/ })).toBeVisible();
});

test("镜面在后台超时关闭后回到前台可以重新呼叫", async ({ page }) => {
  await page.clock.install();
  await startCall(page);
  await openMirror(page);
  await page.evaluate(() => (window as LifecycleWindow).__lifecycle.setHidden(true));
  await page.clock.fastForward(31_000);
  await page.evaluate(() => (window as LifecycleWindow).__lifecycle.setHidden(false));
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBe("ended");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  await expect(page.getByRole("dialog", { name: /正在与小愈通话/ })).toBeVisible();
});

test("镜面经 pagehide 和浏览器缓存恢复后可以重新呼叫", async ({ page }) => {
  await startCall(page);
  await openMirror(page);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBe("ended");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  await expect(page.getByRole("dialog", { name: /正在与小愈通话/ })).toBeVisible();
});

test("镜面视频播放被浏览器拒绝后释放资源并允许重新呼叫", async ({ page }) => {
  await page.addInitScript(() => {
    let rejectNextVideoPlay = true;
    const nativePlay = HTMLVideoElement.prototype.play;
    HTMLVideoElement.prototype.play = function play() {
      if (rejectNextVideoPlay) {
        rejectNextVideoPlay = false;
        return Promise.reject(new DOMException("受控视频播放拒绝", "NotAllowedError"));
      }
      return nativePlay.call(this);
    };
  });
  const call = await startCall(page);
  await call.getByRole("button", { name: "打开摄像头", exact: true }).click();
  await expect(page.getByText(/Safari 无法播放画面/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBe("ended");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  await expect(call).toBeVisible();
});

for (const target of [
  { completedSteps: 2, stepNumber: 3, title: "自然眉" },
  { completedSteps: 5, stepNumber: 6, title: "最终复盘" }
]) {
  test(`摄像头中断后保留当前${target.title}并回到通话`, async ({ page }) => {
    await startCall(page);
    await openMirror(page);
    for (const name of ["准备好了", "底妆完成", "眉妆完成", "腮红完成", "唇妆完成"].slice(0, target.completedSteps)) {
      await page.getByRole("button", { name, exact: true }).click();
    }
    await expect(page.getByRole("heading", { level: 1, name: target.title })).toBeVisible();
    await page.evaluate(() => (window as LifecycleWindow).__lifecycle.endCamera());
    const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
    await expect(call).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.cameraTrack?.readyState)).toBe("ended");
    await call.getByRole("button", { name: "再讲一遍", exact: true }).click();
    await expect(call.getByText(new RegExp(`没关系，我再说一次。第 ${target.stepNumber} 步，共 6 步：${target.title}`))).toBeVisible();
    if (target.stepNumber === 6) await expect(call.getByRole("button", { name: "完成教程", exact: true })).toBeVisible();
  });
}

test("关闭播报后开镜面和按 R 都不会恢复设备朗读", async ({ page }) => {
  const call = await startCall(page);
  await call.getByRole("button", { name: "关闭播报", exact: true }).click();
  await expect(call.getByRole("button", { name: "开启播报", exact: true })).toHaveAttribute("aria-pressed", "true");
  const quietCount = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
  await openMirror(page);
  await settleEffects(page);
  expect.soft(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(quietCount);
  expect.soft(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speaking)).toBe(false);
  await page.getByRole("heading", { level: 1, name: "准备与安全" }).focus();
  await page.keyboard.press("r");
  await settleEffects(page);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(quietCount);
});

test("通话字幕聚焦时右箭头和 R 不会绕过通话按钮", async ({ page }) => {
  const call = await startCall(page);
  const spokenCount = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
  await call.getByRole("log", { name: "对话字幕" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("r");
  await settleEffects(page);
  expect.soft(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(spokenCount);
  await call.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.getByText(/第 3 步，共 6 步/)).toHaveCount(0);
});

test("通话中 Escape 直接挂断且不叠加教程退出确认", async ({ page }) => {
  const call = await startCall(page);
  await call.getByRole("log", { name: "对话字幕" }).focus();
  await page.keyboard.press("Escape");
  await expect(call).toBeHidden();
  await expect(page.getByRole("alertdialog", { name: "要退出当前教程吗？" })).toHaveCount(0);
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  await expect(call).toBeVisible();
});

test("无相机通话暂停后明确下一步会恢复指导状态", async ({ page }) => {
  const call = await startCall(page);
  await call.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(call.getByRole("button", { name: "继续", exact: true })).toBeVisible();
  await call.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await expect(call.getByText("已暂停，字幕仍可见", { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.at(-1)?.text)).toMatch(/第 2 步，共 6 步：轻薄底妆/);
  expect(await page.evaluate(() => window.speechSynthesis.paused)).toBe(false);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speaking)).toBe(true);
});

test("暂停后挂断再呼叫会解除设备朗读队列暂停", async ({ page }) => {
  const call = await startCall(page);
  await call.getByRole("button", { name: "暂停", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
  await call.getByRole("button", { name: "挂断", exact: true }).first().click();
  expect(await page.evaluate(() => window.speechSynthesis.paused)).toBe(true);
  await page.getByRole("button", { name: "呼叫美愈", exact: true }).click();
  await expect(call.getByText(/第 1 步，共 6 步：准备与安全/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.speechSynthesis.paused)).toBe(false);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speaking)).toBe(true);
});

test("暂停通话开镜面后保持暂停并可继续后续步骤播报", async ({ page }) => {
  const call = await startCall(page);
  await call.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(call.getByRole("button", { name: "继续", exact: true })).toBeVisible();
  const pausedSpeechCount = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
  await openMirror(page);
  await expect(page.getByRole("button", { name: "继续", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "暂停", exact: true })).toHaveCount(0);
  await settleEffects(page);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(pausedSpeechCount);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speaking)).toBe(false);

  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect(page.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "准备好了", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "轻薄底妆" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBeGreaterThan(pausedSpeechCount);
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.at(-1)?.text)).toMatch(/底妆/);
  expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speaking)).toBe(true);
});

test("页面进入后台时停止麦克风且忽略迟到的语音指令", async ({ page }) => {
  const call = await startCall(page);
  await call.getByRole("button", { name: "开始说话", exact: true }).click();
  await expect(call.getByRole("button", { name: "停止聆听", exact: true })).toBeVisible();
  await page.evaluate(() => (window as LifecycleWindow).__lifecycle.setHidden(true));
  await expect.poll(() => page.evaluate(() => (window as LifecycleWindow).__lifecycle.recognitionActive)).toBe(false);
  expect(await page.evaluate(() => {
    const harness = (window as LifecycleWindow).__lifecycle;
    return harness.recognitionStops + harness.recognitionAborts;
  })).toBeGreaterThan(0);
  await page.evaluate(() => {
    const harness = (window as LifecycleWindow).__lifecycle;
    harness.emitFinalResult("下一步");
    harness.setHidden(false);
  });
  await expect(call.getByRole("button", { name: "开始说话", exact: true })).toBeVisible();
  await call.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.getByText(/第 3 步，共 6 步/)).toHaveCount(0);
});

test("镜面待播固定音频切回通话关闭播报后失败不会恢复本地朗读", async ({ page }) => {
  let clipRequests = 0;
  let completedResponses = 0;
  let releaseResponses = () => {};
  const responsesReleased = new Promise<void>((resolve) => { releaseResponses = resolve; });
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = function play() {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dispatchEvent(new Event("pause"));
    };
    HTMLMediaElement.prototype.load = function load() {};
  });
  await page.route("**/api/speech/config", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        config: {
          provider: "MiniMax",
          dynamicAvailable: false,
          model: "speech-2.8-turbo",
          personas: [],
          fixedRoutine: {
            routineId: "silver-natural-glow",
            routineVersion: "0.1.0-prototype",
            assets: ["prepare", "base", "brow", "blush", "lip", "review"].map((stepId) => ({
              persona: "gentle", stepId, textHash: "0123456789abcdef", path: `/assets/audio/minimax/gentle/${stepId}-0123456789abcdef.mp3`
            }))
          }
        }
      })
    });
  });
  await page.route("**/assets/audio/minimax/gentle/prepare-0123456789abcdef.mp3", async (route) => {
    clipRequests += 1;
    await responsesReleased;
    // The application should already have aborted these requests. Finishing
    // the controlled failure still exercises a provider result arriving late.
    try {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "受控音频失败" } }) });
    } finally {
      completedResponses += 1;
    }
  });
  try {
    await page.goto("/");
    await page.getByText("教程与语音设置", { exact: true }).click();
    const engine = page.getByRole("combobox", { name: /^声音引擎/ });
    await expect(engine.locator('option[value="minimax"]')).toBeEnabled();
    await engine.selectOption("minimax");
    await page.getByRole("button", { name: "呼叫美愈" }).click();
    await expect.poll(() => clipRequests).toBe(1);
    await openMirror(page);
    await expect.poll(() => clipRequests).toBeGreaterThanOrEqual(2);
    await page.getByRole("button", { name: "展开小愈通话界面", exact: true }).click();
    const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
    const quietCount = await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length);
    await call.getByRole("button", { name: "关闭播报", exact: true }).click();
    releaseResponses();
    await expect.poll(() => completedResponses).toBe(clipRequests);
    await settleEffects(page);
    expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speech.length)).toBe(quietCount);
    expect(await page.evaluate(() => (window as LifecycleWindow).__lifecycle.speaking)).toBe(false);
    await expect(call.getByRole("button", { name: "开启播报", exact: true })).toHaveAttribute("aria-pressed", "true");
  } finally {
    releaseResponses();
  }
});
