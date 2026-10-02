import { expect, test, type Locator, type Page } from "@playwright/test";

interface VoiceStartHarness {
  instances: Array<{ starts: number; stops: number; aborts: number; active: boolean }>;
  emitStart(index: number): void;
  emitFinal(index: number, text: string): void;
  emitLateEvents(index: number): void;
  setHidden(hidden: boolean): void;
}

type VoiceStartWindow = Window & { __voiceStart: VoiceStartHarness };

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin || url.pathname === "/api/speech/synthesize") return route.abort();
    if (url.pathname === "/api/speech/config") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ ok: true, config: { provider: "MiniMax", dynamicAvailable: false, personas: [], fixedRoutine: { assets: [] } } })
      });
    }
    return route.continue();
  });
  await page.setViewportSize({ width: 390, height: 844 });
});

async function installPendingVoice(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let hidden = false;
    const recognizers: PendingRecognition[] = [];
    const result = (text: string) => ({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: text } }] });
    const harness: VoiceStartHarness = {
      instances: [],
      emitStart(index) { recognizers[index].onstart?.(); },
      emitFinal(index, text) { recognizers[index].onresult?.(result(text)); },
      emitLateEvents(index) {
        const recognition = recognizers[index];
        recognition.onstart?.();
        recognition.onresult?.(result("下一步"));
        recognition.onerror?.({ error: "network" });
        recognition.onend?.();
      },
      setHidden(value) {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      }
    };
    class PendingRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      record = { starts: 0, stops: 0, aborts: 0, active: false };
      constructor() { recognizers.push(this); harness.instances.push(this.record); }
      start() { this.record.starts += 1; this.record.active = true; }
      stop() { this.record.stops += 1; this.record.active = false; this.onresult?.(result("下一步")); this.onend?.(); }
      abort() { this.record.aborts += 1; this.record.active = false; this.onresult?.(result("下一步")); this.onend?.(); }
    }
    Object.defineProperty(window, "__voiceStart", { configurable: true, value: harness });
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: PendingRecognition });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  });
}

async function startSilentCall(page: Page): Promise<Locator> {
  await page.goto("/");
  await page.getByText("教程与语音设置", { exact: true }).click();
  await page.getByRole("combobox", { name: "语音播报", exact: true }).selectOption("off");
  await page.getByRole("button", { name: "呼叫美愈", exact: true }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call.getByText(/第 1 步，共 6 步：准备与安全/)).toBeVisible();
  return call;
}

test("中文候选确认不会发送指令，结束组合后可用新的 Enter 或按钮发送", async ({ page }) => {
  const call = await startSilentCall(page);
  const input = call.getByLabel("输入一句话给小愈");
  const client = await page.context().newCDPSession(page);
  await input.focus();
  await client.send("Input.imeSetComposition", { text: "下一步", selectionStart: 3, selectionEnd: 3 });
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("下一步");
  await expect(call.locator(".conversation-bubble.user")).toHaveCount(0);
  await expect(call.getByText(/第 2 步，共 6 步/)).toHaveCount(0);

  // Commit the native composition, then press Enter again as a separate send.
  await client.send("Input.insertText", { text: "下一步" });
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("");
  await expect(call.locator(".conversation-bubble.user p")).toHaveText(["下一步"]);
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.getByText(/第 3 步，共 6 步/)).toHaveCount(0);

  await input.focus();
  await client.send("Input.imeSetComposition", { text: "再讲一遍", selectionStart: 4, selectionEnd: 4 });
  await client.send("Input.insertText", { text: "再讲一遍" });
  await call.getByRole("button", { name: "发送", exact: true }).click();
  await expect(input).toHaveValue("");
  await expect(call.locator(".conversation-bubble.user p")).toHaveText(["下一步", "再讲一遍"]);
  await client.detach();
});

test("中文候选确认不会添加化妆包产品，提交后的新 Enter 和按钮添加仍有效", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "化妆包", exact: true }).click();
  await page.getByRole("button", { name: "＋ 添加手边产品", exact: true }).click();
  const name = page.getByRole("textbox", { name: "产品名称", exact: true });
  const client = await page.context().newCDPSession(page);
  await name.focus();
  await client.send("Input.imeSetComposition", { text: "润色唇膏", selectionStart: 4, selectionEnd: 4 });
  await page.keyboard.press("Enter");
  await expect(name).toHaveValue("润色唇膏");
  await expect(page.getByText("0 件", { exact: true })).toBeVisible();
  await expect(page.locator(".product-row")).toHaveCount(0);

  await client.send("Input.insertText", { text: "润色唇膏" });
  await page.keyboard.press("Enter");
  await expect(page.locator(".product-row strong")).toHaveText(["润色唇膏"]);
  await expect(page.getByRole("button", { name: "＋ 添加手边产品", exact: true })).toBeFocused();

  await page.getByRole("button", { name: "＋ 添加手边产品", exact: true }).click();
  await name.focus();
  await client.send("Input.imeSetComposition", { text: "轻薄粉底", selectionStart: 4, selectionEnd: 4 });
  await client.send("Input.insertText", { text: "轻薄粉底" });
  await page.getByRole("button", { name: "加入化妆包", exact: true }).click();
  await expect(page.locator(".product-row strong")).toHaveText(["润色唇膏", "轻薄粉底"]);
  await client.detach();
});

test("中文候选确认不会发起灵感导入，确认后新的 Enter 与按钮仍可显式导入", async ({ page }) => {
  let imports = 0;
  await page.route("**/api/inspiration/config", (route) => route.fulfill({
    json: { ok: true, intelligentAnalysis: { available: false } }
  }));
  await page.route("**/api/inspiration/import", (route) => {
    imports += 1;
    return route.fulfill({
      json: {
        ok: true,
        analysis: {
          schemaVersion: "1.0",
          source: {
            platform: "xiaohongshu", title: "组合输入导入回归", canonicalUrl: "urn:wujie:inspiration:ime",
            extractedAt: "2026-10-03T00:00:00.000Z", methods: ["user_text"],
            pageStatus: "unavailable", pageMessage: "本地合成响应。"
          },
          topics: [{ id: "blush", label: "腮红", evidence: "轻拍腮红", confidence: 0.8 }],
          ocr: [], warnings: ["机器生成草稿，待核对。"]
        }
      }
    });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择", exact: true }).click();
  await page.getByText("灵感导入", { exact: true }).click();
  const link = page.getByRole("textbox", { name: /公开帖子链接/ });
  await link.fill("https://www.xiaohongshu.com/explore/");
  await link.focus();
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "日常", selectionStart: 2, selectionEnd: 2 });
  await page.keyboard.press("Enter");
  await expect(link).toHaveValue("https://www.xiaohongshu.com/explore/日常");
  await expect(link).toBeEnabled();
  await expect(page.getByLabel("妆容草稿生成结果")).toHaveCount(0);
  expect(imports).toBe(0);

  await client.send("Input.insertText", { text: "日常" });
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("妆容草稿生成结果")).toBeVisible();
  expect(imports).toBe(1);

  await link.fill("https://www.xiaohongshu.com/explore/");
  await link.focus();
  await client.send("Input.imeSetComposition", { text: "通勤", selectionStart: 2, selectionEnd: 2 });
  await client.send("Input.insertText", { text: "通勤" });
  await page.getByRole("button", { name: "识别并生成草稿", exact: true }).click();
  await expect(page.getByLabel("妆容草稿生成结果")).toBeVisible();
  expect(imports).toBe(2);
  await client.detach();
});

test("等待浏览器启动语音时可用键盘取消，重开后的最终结果只执行一次", async ({ page }) => {
  await installPendingVoice(page);
  const call = await startSilentCall(page);
  await call.getByRole("button", { name: "开始说话", exact: true }).focus();
  await page.keyboard.press("Enter");
  const cancel = call.getByRole("button", { name: "取消语音输入", exact: true });
  await expect(cancel).toBeFocused();
  await expect(cancel).toHaveAttribute("aria-pressed", "true");
  await expect(call.getByText(/正在等待浏览器启动语音输入/)).toBeVisible();
  await page.keyboard.press("Enter");
  await page.evaluate(() => (window as VoiceStartWindow).__voiceStart.emitLateEvents(0));
  await expect(call.getByRole("button", { name: "开始说话", exact: true })).toBeFocused();
  expect(await page.evaluate(() => (window as VoiceStartWindow).__voiceStart.instances)).toEqual([{ starts: 1, stops: 0, aborts: 1, active: false }]);
  await expect(call.locator(".conversation-bubble.user")).toHaveCount(0);

  await call.getByRole("button", { name: "开始说话", exact: true }).click();
  await page.evaluate(() => (window as VoiceStartWindow).__voiceStart.emitStart(1));
  await expect(call.getByRole("button", { name: "停止聆听", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const voice = (window as VoiceStartWindow).__voiceStart;
    voice.emitFinal(1, "下一步");
    voice.emitFinal(1, "下一步");
    voice.emitLateEvents(1);
  });
  await expect(call.locator(".conversation-bubble.user")).toHaveCount(1);
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.getByText(/第 3 步，共 6 步/)).toHaveCount(0);
  await expect(call.getByRole("button", { name: "开始说话", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as VoiceStartWindow).__voiceStart.instances[1])).toEqual({ starts: 1, stops: 0, aborts: 1, active: false });
});

test("待启动语音进入后台即取消，返回前台不会接受旧事件或自动重开", async ({ page }) => {
  await installPendingVoice(page);
  const call = await startSilentCall(page);
  await call.getByRole("button", { name: "开始说话", exact: true }).click();
  await expect(call.getByRole("button", { name: "取消语音输入", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const voice = (window as VoiceStartWindow).__voiceStart;
    voice.setHidden(true);
    voice.emitLateEvents(0);
    voice.setHidden(false);
    voice.emitLateEvents(0);
  });
  await expect(call.getByRole("button", { name: "开始说话", exact: true })).toBeVisible();
  await expect(call.locator(".conversation-bubble.user")).toHaveCount(0);
  expect(await page.evaluate(() => (window as VoiceStartWindow).__voiceStart.instances)).toEqual([{ starts: 1, stops: 0, aborts: 1, active: false }]);
});

async function dimensions(control: Locator) {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
}

async function expectSelectionAndFocus(control: Locator, page: Page) {
  await expect(control).toHaveCSS("border-top-style", "double");
  await expect(control).toHaveCSS("border-top-width", "3px");
  await control.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(control).toBeFocused();
  await expect(control).toHaveCSS("outline-style", "solid");
  await expect(control).toHaveCSS("outline-width", "4px");
  await expect(control).toHaveCSS("outline-offset", "3px");
  await expect(control).toHaveCSS("border-top-style", "double");
}

for (const variant of [
  { name: "手机标准字", width: 390, height: 844, scale: "standard" },
  { name: "窄屏特大字", width: 320, height: 568, scale: "x-large" }
]) {
  test(`${variant.name}强制色下妆容和话题选中态保留独立边框与键盘焦点`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: variant.width, height: variant.height });
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto("/");
    await page.getByRole("tab", { name: "我的", exact: true }).click();
    await page.getByRole("combobox", { name: "字号", exact: true }).selectOption(variant.scale);
    await page.getByRole("tab", { name: "智能助手", exact: true }).click();
    await page.getByText("教程与语音设置", { exact: true }).click();
    const routine = page.getByRole("button", { name: /清透通勤妆.*六步/ });
    const beforeRoutine = await dimensions(routine);
    await expect(routine).toHaveCSS("border-top-style", "solid");
    await routine.click();
    await expect(routine).toHaveAttribute("aria-pressed", "true");
    expect(await dimensions(routine)).toEqual(beforeRoutine);
    await expectSelectionAndFocus(routine, page);
    await page.screenshot({ path: testInfo.outputPath("forced-colors-routine.png") });

    await page.getByRole("tab", { name: "妆友圈", exact: true }).click();
    const topic = page.getByRole("button", { name: "#新手互助", exact: true });
    const beforeTopic = await dimensions(topic);
    await expect(topic).toHaveCSS("border-top-style", "solid");
    await topic.click();
    await expect(topic).toHaveAttribute("aria-pressed", "true");
    expect(await dimensions(topic)).toEqual(beforeTopic);
    await expectSelectionAndFocus(topic, page);
    await expect(page.getByRole("button", { name: "全部", exact: true })).toHaveCSS("border-top-style", "solid");
    await page.screenshot({ path: testInfo.outputPath("forced-colors-topic.png") });
  });
}
