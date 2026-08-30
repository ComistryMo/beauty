import { expect, test } from "@playwright/test";

test("智能助手页提供六套妆容与可控的电话式对话", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await expect(page.getByRole("heading", { name: "小愈，随时陪你化妆" })).toBeVisible();
  await expect(page.getByText("6 套可选")).toBeVisible();
  await expect(page.getByRole("button", { name: "烟熏派对妆" })).toBeVisible();

  await page.getByRole("button", { name: "呼叫小愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call).toBeVisible();
  await expect(call.getByText(/你好，我是小愈/)).toBeVisible();
  await call.getByRole("button", { name: "再讲一遍" }).click();
  await expect(call.getByText(/没关系，我再说一次/)).toBeVisible();
  await call.getByLabel("输入一句话给小愈").fill("下一步");
  await call.getByRole("button", { name: "发送" }).click();
  await expect(call.getByText(/进入第 2 步/)).toBeVisible();
  await call.getByRole("button", { name: "静音" }).click();
  await expect(call.getByRole("button", { name: "取消静音" })).toHaveAttribute("aria-pressed", "true");
  // Muting only suppresses sound; a bare “继续” must still advance rather
  // than being misread as a resume command.
  await call.getByLabel("输入一句话给小愈").fill("继续");
  await call.getByRole("button", { name: "发送" }).click();
  await expect(call.getByText(/进入第 3 步/)).toBeVisible();
  await call.getByRole("button", { name: "挂断" }).first().click();
  await expect(call).toBeHidden();
});

test("手机横屏通话层保留挂断并可滚动访问输入控件", async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("button", { name: "呼叫小愈" }).click();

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
  await page.getByRole("tab", { name: "妆友圈" }).click();
  await expect(page.getByRole("heading", { name: "妆友圈" })).toBeVisible();
  await page.getByRole("tab", { name: "化妆包" }).click();
  await expect(page.getByRole("heading", { name: "我的化妆包" })).toBeVisible();
  await page.getByRole("tab", { name: "我的" }).click();
  await expect(page.getByRole("heading", { name: "我的" })).toBeVisible();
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
  await page.getByRole("button", { name: "呼叫小愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await call.getByRole("button", { name: "打开摄像头" }).click();
  await expect(call.getByText(/没能打开摄像头/)).toBeVisible();
  await expect(call.getByRole("button", { name: "打开摄像头" })).toBeVisible();
  await expect(call.getByRole("button", { name: "关闭摄像头" })).toHaveCount(0);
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
  await page.getByRole("button", { name: "呼叫小愈" }).click();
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
  await expect(call.getByText(/进入第 2 步/)).toBeVisible();
});
