import { expect, test } from "@playwright/test";

test("首页默认先进入陪伴流程且重复点击不会跳过步骤", async ({ page }) => {
  await page.addInitScript(() => {
    let getUserMediaCalls = 0;
    Object.defineProperty(window, "__getUserMediaCalls", {
      configurable: true,
      get: () => getUserMediaCalls
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          throw new DOMException("Camera must not be requested in the default flow", "NotAllowedError");
        }
      }
    });
  });

  await page.goto("/");
  await expect(page.getByRole("tab", { name: "智能助手" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { level: 1, name: /美愈/ })).toBeVisible();
  const avatar = page.getByRole("img", { name: "美愈 AI 形象" });
  await expect(avatar).toBeVisible();
  await expect.poll(() => avatar.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "呼叫美愈" }).click();

  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call).toBeVisible();
  await expect(call.getByText(/第 1 步，共 6 步：准备与安全/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as Window & { __getUserMediaCalls: number }).__getUserMediaCalls)).toBe(0);

  await call.getByRole("button", { name: "下一步", exact: true }).dblclick();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.getByText(/第 3 步，共 6 步/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as Window & { __getUserMediaCalls: number }).__getUserMediaCalls)).toBe(0);
});

test("智能助手页提供六套妆容与可控的电话式对话", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /美愈/ })).toBeVisible();
  await page.getByRole("button", { name: "简洁教练", exact: true }).click();
  await expect(page.getByRole("button", { name: "简洁教练", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByText("教程与语音设置", { exact: true }).click();
  await expect(page.getByText("6 套可选")).toBeVisible();
  await expect(page.getByRole("button", { name: /夜间氛围基础妆/ })).toBeVisible();
  const commute = page.getByRole("button", { name: /清透通勤妆/ });
  await commute.click();
  await expect(commute).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call).toBeVisible();
  await expect(call.getByText(/你好，我是小愈.*清透通勤妆.*一句一句讲重点/)).toBeVisible();
  await call.getByRole("button", { name: "再讲一遍" }).click();
  await expect(call.getByText(/没关系，我再说一次/)).toBeVisible();
  await call.getByLabel("输入一句话给小愈").fill("下一步");
  await call.getByRole("button", { name: "发送" }).click();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄持妆底妆/)).toBeVisible();
  await call.getByRole("button", { name: "关闭播报" }).click();
  await expect(call.getByRole("button", { name: "开启播报" })).toHaveAttribute("aria-pressed", "true");
  // Muting only suppresses sound; a bare “继续” must still advance rather
  // than being misread as a resume command.
  await call.getByLabel("输入一句话给小愈").fill("继续");
  await call.getByRole("button", { name: "发送" }).click();
  await expect(call.getByText(/第 3 步，共 6 步/)).toBeVisible();
  await call.getByRole("button", { name: "挂断" }).first().click();
  await expect(call).toBeHidden();
});

test("大音量在首页、通话和个人页同步并控制设备朗读音量", async ({ page }) => {
  let dynamicSpeechCalls = 0;
  await page.route("**/api/speech/synthesize", async (route) => {
    dynamicSpeechCalls += 1;
    await route.abort();
  });
  await page.addInitScript(() => {
    const volumes: number[] = [];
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
        return [{ name: "测试设备中文", voiceURI: "test-local-zh", lang: "zh-CN", localService: true, default: true }];
      }
      speak(utterance: FakeUtterance) { volumes.push(utterance.volume); this.queued = true; this.speaking = !this.paused; }
      cancel() { this.speaking = false; this.queued = false; }
      pause() { this.paused = true; }
      resume() { this.paused = false; this.speaking = this.queued; }
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: FakeUtterance });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: new FakeSpeechSynthesis() });
    Object.defineProperty(window, "__speechVolumes", { configurable: true, value: volumes });
  });

  await page.goto("/");
  const homeLoud = page.getByRole("button", { name: /^大音量 / });
  await expect(homeLoud).toHaveAttribute("aria-pressed", "true");
  await homeLoud.click();
  await expect(homeLoud).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call.getByRole("button", { name: "大音量", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => (window as Window & { __speechVolumes: number[] }).__speechVolumes.at(-1))).toBe(0.85);

  await call.getByRole("button", { name: "大音量", exact: true }).click();
  await expect(call.getByRole("button", { name: "大音量已开", exact: true })).toHaveAttribute("aria-pressed", "true");
  await call.getByRole("button", { name: "再讲一遍", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __speechVolumes: number[] }).__speechVolumes.at(-1))).toBe(1);
  await call.getByRole("button", { name: "挂断", exact: true }).first().click();

  await page.getByRole("tab", { name: "我的", exact: true }).click();
  const profileLoud = page.getByRole("button", { name: /^大音量 / });
  await expect(profileLoud).toHaveAttribute("aria-pressed", "true");
  await profileLoud.click();
  await expect(profileLoud).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("tab", { name: "智能助手", exact: true }).click();
  await expect(homeLoud).toHaveAttribute("aria-pressed", "false");
  expect(dynamicSpeechCalls).toBe(0);
});

test("小愈通话可完成第六步并进入同一隐私确认完成页", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("button", { name: "呼叫美愈" }).click();

  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  const next = call.getByRole("button", { name: "下一步", exact: true });
  for (let index = 0; index < 5; index += 1) {
    await next.click();
    await page.waitForTimeout(375);
  }

  const complete = call.getByRole("button", { name: "完成教程", exact: true });
  await expect(complete).toBeVisible();
  await complete.click();

  await expect(call).toBeHidden();
  await expect(page.getByRole("heading", { name: /自然气色妆已完成/ })).toBeVisible();
  await expect(page.getByText("本次会话没有保存照片、视频或人脸关键点。")).toBeVisible();
});

test("手机横屏通话层保留挂断并可滚动访问输入控件", async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("button", { name: "呼叫美愈" }).click();

  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call).toBeVisible();
  const footer = call.locator(".call-controls");
  await expect(footer).toBeVisible();
  const footerBox = await footer.boundingBox();
  expect(footerBox).not.toBeNull();
  expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(320);

  // The compact layout may need to scroll its transcript/body, but the input
  // and voice command remain reachable without enlarging the page itself.
  const input = call.getByLabel("输入一句话给小愈");
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeVisible();
  await expect(call.getByRole("button", { name: "发送" })).toBeVisible();
  await expect(call.getByRole("button", { name: /开始说话/ })).toBeVisible();
  const inputBox = await input.boundingBox();
  expect(inputBox).not.toBeNull();
  expect(inputBox!.y).toBeGreaterThanOrEqual(0);
  expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(320);
});

test("妆容选择页仍可从底部导航切换到社区、化妆包和我的", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("tab")).toHaveCount(5);
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "今日妆容" })).toBeVisible();
  await page.getByRole("tab", { name: "妆友圈" }).click();
  await expect(page.getByRole("heading", { name: "妆友圈" })).toBeVisible();
  await expect(page.getByText(/种子内容均为虚构示例/)).toBeVisible();
  await expect(page.getByText("虚构演示示例")).toHaveCount(4);
  await page.getByRole("tab", { name: "化妆包" }).click();
  await expect(page.getByRole("heading", { name: "我的化妆包" })).toBeVisible();
  await expect(page.getByText("本次尚未记录手边产品")).toBeVisible();
  await expect(page.getByText(/原型没有读取你的账号、相册或购物记录/)).toBeVisible();
  await page.getByRole("tab", { name: "我的" }).click();
  await expect(page.getByRole("heading", { name: "我的" })).toBeVisible();
});

test("化妆包与妆友圈在返回页面和通话后保留本次数据且不持久化", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "化妆包" }).click();
  await page.getByRole("button", { name: "＋ 添加手边产品" }).click();
  await page.getByLabel("产品名称", { exact: true }).fill("我的润色唇膏");
  await page.getByLabel("所属步骤", { exact: true }).selectOption("唇妆");
  await page.getByRole("button", { name: "加入化妆包", exact: true }).click();
  await expect(page.getByRole("region", { name: "我的产品列表" }).getByText("我的润色唇膏", { exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "妆友圈" }).click();
  await page.getByRole("button", { name: "＋ 分享今天的进步" }).click();
  await page.getByLabel("写下今天的小进步", { exact: true }).fill("今天学会按自己的节奏轻拍腮红。");
  await page.getByRole("button", { name: "发布到本机预览", exact: true }).click();
  const ownPost = page.getByRole("article").filter({ hasText: "今天学会按自己的节奏轻拍腮红。" });
  await expect(ownPost).toBeVisible();
  await ownPost.getByRole("button", { name: /鼓励/ }).click();
  await expect(ownPost.getByRole("button", { name: /已鼓励/ })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call).toBeVisible();
  await call.getByRole("button", { name: "挂断", exact: true }).first().click();
  await expect(call).toBeHidden();

  await page.getByRole("tab", { name: "化妆包" }).click();
  await expect(page.getByRole("region", { name: "我的产品列表" }).getByText("我的润色唇膏", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "妆友圈" }).click();
  await expect(ownPost).toBeVisible();
  await expect(ownPost.getByRole("button", { name: /已鼓励/ })).toHaveAttribute("aria-pressed", "true");
  const storage = await page.evaluate(async () => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    databases: typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((item) => item.name) : []
  }));
  expect(storage).toEqual({ local: [], session: [], databases: [] });

  await page.reload();
  await page.getByRole("tab", { name: "化妆包" }).click();
  await expect(page.getByText("本次尚未记录手边产品")).toBeVisible();
  await page.getByRole("tab", { name: "妆友圈" }).click();
  await expect(page.getByText("今天学会按自己的节奏轻拍腮红。", { exact: true })).toHaveCount(0);
});

test("通话中摄像头被拒绝时留在无相机对话，不暴露失效镜面", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw new DOMException("Permission denied by test", "NotAllowedError");
        }
      }
    });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await call.getByRole("button", { name: "打开摄像头" }).click();
  await expect(call.getByText(/没能打开摄像头/)).toBeVisible();
  await expect(call.getByRole("button", { name: "打开摄像头" })).toBeVisible();
  await expect(call.getByRole("button", { name: "关闭摄像头" })).toHaveCount(0);
});

test("复盘时相机被拒绝后一次确认即可完成", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw new DOMException("Permission denied by test", "NotAllowedError");
        }
      }
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  const next = call.getByRole("button", { name: "下一步", exact: true });
  for (let index = 0; index < 5; index += 1) {
    await next.click();
    await page.waitForTimeout(375);
  }

  await expect(call.getByRole("button", { name: "完成教程", exact: true })).toBeVisible();
  await call.getByRole("button", { name: "打开摄像头" }).click();
  await expect(call.getByText(/没能打开摄像头/)).toBeVisible();
  await call.getByRole("button", { name: "完成教程", exact: true }).click();

  await expect(call).toBeHidden();
  await expect(page.getByRole("heading", { name: /自然气色妆已完成/ })).toBeVisible();
});

test("支持浏览器单句语音指令时把最终识别文本交给同一套意图解析", async ({ page }) => {
  await page.addInitScript(() => {
    class FakeRecognition {
      static current: FakeRecognition | undefined;
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      constructor() { FakeRecognition.current = this; }
      start() { this.onstart?.(); }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    Object.defineProperty(window, "__fakeRecognition", { configurable: true, get: () => FakeRecognition.current });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await call.getByRole("button", { name: "开始说话" }).click();
  await expect(call.getByRole("button", { name: "停止聆听" })).toBeVisible();
  await page.evaluate(() => {
    const recognition = (window as Window & { __fakeRecognition?: { onresult?: (event: unknown) => void; onend?: () => void } }).__fakeRecognition;
    recognition?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, length: 1, 0: { transcript: "下一步" } }]
    });
    recognition?.onend?.();
  });
  await expect(call.getByText(/第 2 步，共 6 步/)).toBeVisible();
});
