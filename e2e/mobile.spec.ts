import { expect, test, type Page } from "@playwright/test";

const PORTRAIT = { width: 412, height: 915 };
const SHORT_PORTRAIT = { width: 390, height: 664 };
const NARROW_PORTRAIT = { width: 320, height: 700 };
const COMPACT_LANDSCAPE = { width: 568, height: 320 };
const LANDSCAPE = { width: 915, height: 412 };

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const widest = Math.max(
          document.documentElement.scrollWidth,
          document.body?.scrollWidth ?? 0
        );
        return widest - window.innerWidth;
      })
    )
    .toBeLessThanOrEqual(1);
}

async function expectLargeTouchControls(page: Page): Promise<void> {
  const undersized = await page
    .locator("button:visible:not([disabled]), select:visible, summary:visible")
    .evaluateAll((controls) =>
      controls.flatMap((control) => {
        const rect = control.getBoundingClientRect();
        if (rect.width >= 44 && rect.height >= 44) return [];
        return [{
          label: control.getAttribute("aria-label") || control.textContent?.trim() || control.tagName,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10
        }];
      })
    );
  expect(undersized).toEqual([]);
}

async function rotate(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  await page.evaluate(() => window.dispatchEvent(new Event("orientationchange")));
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([
    viewport.width,
    viewport.height
  ]);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(PORTRAIT);
});

test("短屏手机首屏可直接开始且通话字幕不被底栏挤压", async ({ page }) => {
  await page.setViewportSize(SHORT_PORTRAIT);
  await page.goto("/");

  const primaryStart = page.getByRole("button", { name: "呼叫美愈" });
  const tabbar = page.locator(".app-tabbar");
  await expect(primaryStart).toBeVisible();
  const homeLayout = await page.evaluate(() => {
    const startButton = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("呼叫美愈"))!;
    const nav = document.querySelector<HTMLElement>(".app-tabbar")!;
    const startRect = startButton.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    return {
      startBottom: startRect.bottom,
      navTop: navRect.top,
      horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth
    };
  });
  expect(homeLayout.startBottom).toBeLessThanOrEqual(homeLayout.navTop - 1);
  expect(homeLayout.horizontalOverflow).toBeLessThanOrEqual(1);

  await page.getByRole("tab", { name: "妆容选择" }).tap();
  await page.getByRole("button", { name: "不用摄像头，直接看完整教程" }).tap();
  const start = page.getByRole("button", { name: "开始六步教程" });
  await expect(start).toBeInViewport();
  await start.tap();
  await expect(page.getByRole("region", { name: "无相机教程示意" })).toBeHidden();
  await expect(page.getByRole("button", { name: "准备好了" })).toBeInViewport();

  await page.goto("/");
  await page.getByRole("tab", { name: "智能助手" }).tap();
  const callButton = page.getByRole("button", { name: "呼叫美愈" });
  await expect(callButton).toBeInViewport();
  const callButtonBox = await callButton.boundingBox();
  const tabbarBox = await tabbar.boundingBox();
  expect(callButtonBox).not.toBeNull();
  expect(tabbarBox).not.toBeNull();
  expect(callButtonBox!.y + callButtonBox!.height).toBeLessThanOrEqual(tabbarBox!.y - 1);

  await callButton.tap();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  const callLayout = await call.evaluate((dialog) => {
    const transcript = dialog.querySelector<HTMLElement>(".conversation-transcript")!;
    const footer = dialog.querySelector<HTMLElement>(".call-controls")!;
    return {
      transcriptHeight: transcript.clientHeight,
      footerBottom: footer.getBoundingClientRect().bottom,
      viewportHeight: window.innerHeight
    };
  });
  expect(callLayout.transcriptHeight).toBeGreaterThanOrEqual(96);
  expect(callLayout.footerBottom).toBeLessThanOrEqual(callLayout.viewportHeight + 1);
});

test("美愈五页在 320px 特大字号下可触控且助手可开始通话", async ({ page }) => {
  await page.setViewportSize(NARROW_PORTRAIT);
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "智能助手" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("img", { name: "美愈 AI 形象" })).toBeVisible();
  await page.getByRole("tab", { name: "我的", exact: true }).tap();
  await page.getByRole("combobox", { name: "字号", exact: true }).selectOption("x-large");
  await expect(page.locator(".app")).toHaveAttribute("data-font-scale", "x-large");

  for (const name of ["妆容选择", "妆友圈", "化妆包", "我的", "智能助手"]) {
    const tab = page.getByRole("tab", { name, exact: true });
    await tab.tap();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expectNoHorizontalOverflow(page);
    await expectLargeTouchControls(page);
  }

  await page.getByText("教程与语音设置", { exact: true }).tap();
  await expect(page.getByRole("button", { name: /夜间氛围基础妆/ })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);
  await page.getByRole("button", { name: "呼叫美愈" }).tap();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call.getByText(/第 1 步，共 6 步：准备与安全/)).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);
  await call.getByRole("button", { name: "下一步", exact: true }).tap();
  await expect(call.getByText(/第 2 步，共 6 步：轻薄底妆/)).toBeVisible();
  await expect(call.locator(".call-controls").getByRole("button", { name: "挂断", exact: true })).toBeInViewport();
});

test("手机竖屏和横屏可通过触控使用完整的无相机教程", async ({ page }) => {
  await page.setViewportSize(NARROW_PORTRAIT);
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "今日妆容" })).toBeVisible();
  const help = page.locator("summary").filter({ hasText: "手机与网络帮助" });
  await expect(page.getByRole("heading", { level: 2, name: "手机使用提示" })).toBeHidden();
  await help.tap();
  await expect(help).toContainText("收起");
  await expect(page.getByRole("heading", { level: 2, name: "手机使用提示" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "特大" }).tap();
  await expect(page.getByRole("button", { name: "特大" })).toHaveAttribute("aria-pressed", "true");
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);

  await page.getByRole("button", { name: "不用摄像头，直接看完整教程" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "自然气色妆" })).toBeVisible();
  await expect(page.getByText("无相机教程", { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);

  await page.getByRole("button", { name: "开始六步教程" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: /准备与安全/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "无相机教程示意" })).toBeHidden();
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);

  await rotate(page, LANDSCAPE);
  await expect(page.getByRole("heading", { level: 1, name: /准备与安全/ })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);

  await page.getByRole("button", { name: "准备好了" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "轻薄底妆" })).toBeVisible();

  await rotate(page, PORTRAIT);
  await expect(page.getByRole("heading", { level: 1, name: "轻薄底妆" })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  for (const buttonName of ["底妆完成", "眉妆完成", "腮红完成", "唇妆完成"]) {
    await page.getByRole("button", { name: buttonName }).tap();
    await expectNoHorizontalOverflow(page);
    if (buttonName === "底妆完成") {
      await expect(page.getByRole("heading", { level: 1, name: "自然眉" })).toBeVisible();
      await expect(page.getByRole("region", { name: "无相机教程示意" })).toBeVisible();
    }
  }
  await expect(page.getByRole("heading", { level: 1, name: "最终复盘" })).toBeVisible();
  await page.getByRole("button", { name: "完成教程" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "今天的自然气色妆已完成" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("手机相机预检支持竖屏视频、旋转重排和安全关闭", async ({ page }) => {
  test.setTimeout(90_000);

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 480;
          canvas.height = 640;
          const context = canvas.getContext("2d")!;
          context.fillStyle = "#d9b29b";
          context.fillRect(0, 0, canvas.width, canvas.height);
          const stream = canvas.captureStream(24);
          let tick = 0;
          const frameTimer = window.setInterval(() => {
            context.fillStyle = tick++ % 2 ? "#d9b29b" : "#d8b19a";
            context.fillRect(0, 0, 1, 1);
          }, 42);
          const track = stream.getVideoTracks()[0];
          track.addEventListener("ended", () => window.clearInterval(frameTimer), { once: true });
          (window as Window & { __mobileCameraTrack: MediaStreamTrack }).__mobileCameraTrack = track;
          return stream;
        }
      }
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).tap();
  await page.getByRole("button", { name: "可选：同意并开启实时镜面" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "调整画面" })).toBeVisible({
    timeout: 60_000
  });

  const video = page.getByLabel("前置摄像头实时镜面；视频左右镜像显示");
  await expect(video).toHaveAttribute("playsinline", "");
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => [element.videoWidth, element.videoHeight])
    )
    .toEqual([480, 640]);
  const cameraStage = page.locator(".camera-stage");
  await expect(cameraStage).toHaveAttribute("data-source-orientation", "portrait");
  const effectivePortraitHeight = await cameraStage.evaluate((stage) => stage.getBoundingClientRect().height);
  expect(effectivePortraitHeight).toBeGreaterThanOrEqual(PORTRAIT.width * 0.9);
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);

  const stageBefore = await page.locator(".camera-stage").evaluate((stage) => ({
    width: stage.clientWidth,
    height: stage.clientHeight
  }));
  const canvasBefore = await page.locator(".camera-overlay").evaluate((canvas: HTMLCanvasElement) => ({
    width: canvas.width,
    height: canvas.height
  }));

  await rotate(page, COMPACT_LANDSCAPE);
  const compactLayout = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>(".camera-stage")!.getBoundingClientRect();
    const panel = document.querySelector<HTMLElement>(".side-panel")!.getBoundingClientRect();
    const status = document.querySelector<HTMLElement>(".camera-status")!.getBoundingClientRect();
    return {
      stageHeight: stage.height,
      stageBottom: stage.bottom,
      stageWidth: stage.width,
      stageCenter: stage.left + stage.width / 2,
      panelTop: panel.top,
      panelLeft: panel.left,
      stageRight: stage.right,
      statusWidth: status.width,
      statusHeight: status.height,
      statusCenter: status.left + status.width / 2,
      viewportHeight: window.innerHeight
    };
  });
  expect(compactLayout.stageHeight).toBeLessThan(compactLayout.viewportHeight);
  expect(compactLayout.stageBottom).toBeLessThanOrEqual(compactLayout.viewportHeight + 1);
  expect(compactLayout.panelTop).toBeLessThan(compactLayout.viewportHeight);
  expect(compactLayout.panelLeft).toBeGreaterThanOrEqual(compactLayout.stageRight - 1);
  expect(compactLayout.statusWidth).toBeLessThan(compactLayout.stageWidth * 0.7);
  expect(compactLayout.statusHeight).toBeLessThanOrEqual(48);
  expect(Math.abs(compactLayout.statusCenter - compactLayout.stageCenter)).toBeLessThanOrEqual(2);
  await expectNoHorizontalOverflow(page);

  await rotate(page, LANDSCAPE);
  await expectNoHorizontalOverflow(page);
  await expectLargeTouchControls(page);
  await expect
    .poll(() =>
      page.locator(".camera-stage").evaluate((stage) => ({
        width: stage.clientWidth,
        height: stage.clientHeight
      }))
    )
    .not.toEqual(stageBefore);
  await expect
    .poll(() =>
      page.locator(".camera-overlay").evaluate((canvas: HTMLCanvasElement) => ({
        width: canvas.width,
        height: canvas.height
      }))
    )
    .not.toEqual(canvasBefore);
  // The stage has a 2px border on each edge, so its border box is 4px
  // larger than the absolutely positioned canvas content box.
  await expect
    .poll(() => page.locator(".camera-stage").evaluate((stage) => {
      const canvas = stage.querySelector("canvas")!;
      const stageRect = stage.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();
      return Math.max(
        Math.abs(stageRect.width - canvasRect.width),
        Math.abs(stageRect.height - canvasRect.height)
      );
    }))
    .toBeLessThanOrEqual(5);

  await rotate(page, PORTRAIT);
  await page.getByRole("button", { name: /继续$/ }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "自然气色妆" })).toBeVisible();
  await page.locator("summary").filter({ hasText: "辅助设置" }).tap();
  const gestureSwitch = page.getByRole("checkbox", { name: /张掌进入下一步/ });
  if (await gestureSwitch.isChecked()) await gestureSwitch.uncheck();
  await page.getByRole("button", { name: "开始六步教程" }).tap();
  const focusedStepHeading = page.getByRole("heading", { level: 1, name: /准备与安全/ });
  await expect(focusedStepHeading).toBeFocused();
  const stickyLayout = await page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>(".camera-shell")!;
    const heading = document.querySelector<HTMLElement>(".guide-panel h1")!;
    const shellRect = shell.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    return {
      overlap: Math.max(0, shellRect.bottom - headingRect.top),
      shellTop: shellRect.top,
      shellBottom: shellRect.bottom,
      shellHeight: shellRect.height,
      headingTop: headingRect.top,
      scrollY: window.scrollY,
      documentHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight
    };
  });
  expect(stickyLayout.overlap, JSON.stringify(stickyLayout)).toBeLessThanOrEqual(1);
  await expectNoHorizontalOverflow(page);

  await page.getByRole("button", { name: "退出并关闭镜面" }).tap();
  await page.getByRole("button", { name: "退出并清理" }).tap();
  await expect(page.getByRole("heading", { level: 1, name: "今日妆容" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { __mobileCameraTrack: MediaStreamTrack }).__mobileCameraTrack.readyState
      )
    )
    .toBe("ended");
  await expectNoHorizontalOverflow(page);
});

test("手机通过普通局域网 HTTP 打开时会在授权前解释并禁用实时镜面", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: false
    });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).tap();
  await expect(page.getByText(/手机实时镜面需要 HTTPS/)).toBeVisible();
  await expect(page.getByRole("button", { name: "当前连接无法开启镜面" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "不用摄像头，直接看完整教程" })).toBeEnabled();
});
