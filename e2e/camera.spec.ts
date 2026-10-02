import { expect, test } from "@playwright/test";

test("经典 Worker 可加载自托管模型，完成后立即停止摄像头", async ({ page, baseURL }) => {
  test.setTimeout(90_000);

  let workerRequestedAt = Number.POSITIVE_INFINITY;
  let cameraPermissionResolvedAt = Number.POSITIVE_INFINITY;
  await page.exposeFunction("__markCameraPermissionResolved", () => {
    cameraPermissionResolvedAt = Date.now();
  });

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          // Simulate a real user reading the native permission sheet. Model
          // loading should already be in flight during this wait.
          await new Promise((resolve) => window.setTimeout(resolve, 1_200));
          await (window as Window & { __markCameraPermissionResolved(): Promise<void> })
            .__markCameraPermissionResolved();
          const canvas = document.createElement("canvas");
          canvas.width = 640;
          canvas.height = 480;
          const context = canvas.getContext("2d")!;
          context.fillStyle = "#d9b29b";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.fillStyle = "#f1cfb7";
          context.beginPath();
          context.ellipse(320, 240, 102, 142, 0, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = "#2b2024";
          context.fillRect(270, 213, 18, 8);
          context.fillRect(352, 213, 18, 8);
          context.fillStyle = "#9f224e";
          context.fillRect(294, 293, 52, 9);

          (window as unknown as { __setTestCameraDark(): void }).__setTestCameraDark = () => {
            context.fillStyle = "#080808";
            context.fillRect(0, 0, canvas.width, canvas.height);
          };
          const stream = canvas.captureStream(30);
          // A static canvas may emit only its initial frame. Toggle one corner
          // pixel so requestVideoFrameCallback keeps receiving camera frames.
          let frameTick = 0;
          const frameTimer = window.setInterval(() => {
            context.fillStyle = frameTick++ % 2 ? "#d9b29b" : "#d8b19a";
            context.fillRect(0, 0, 1, 1);
          }, 33);
          const track = stream.getVideoTracks()[0];
          track.addEventListener("ended", () => window.clearInterval(frameTimer), { once: true });
          (window as unknown as { __testCameraTrack: MediaStreamTrack }).__testCameraTrack = track;
          return stream;
        }
      }
    });
  });

  const offOriginRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/workers/cv.worker.js")) workerRequestedAt = Math.min(workerRequestedAt, Date.now());
    if (url.origin !== new URL(baseURL!).origin) offOriginRequests.push(request.url());
  });

  // iPhone Safari is sensitive to leaving an acquired camera stream detached
  // while a large model initializes. Delay the model and prove that the live
  // mirror is already mounted and playing before Face Landmarker is ready.
  await page.route("**/assets/models/face_landmarker.task", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await route.continue();
  });

  const faceModel = page.waitForResponse(
    (response) => response.url().endsWith("/assets/models/face_landmarker.task") && response.ok(),
    { timeout: 60_000 }
  );
  const wasm = page.waitForResponse(
    (response) => response.url().includes("/assets/mediapipe/vision_wasm_") && response.url().endsWith(".wasm") && response.ok(),
    { timeout: 60_000 }
  );

  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await page.getByRole("button", { name: "可选：同意并开启实时镜面" }).click();
  // A warm browser/server cache can complete the transient loading screen
  // before the next assertion. Accept either observable download progress or
  // the completed preflight state; the response waits below still prove that
  // the real self-hosted model and WASM were requested successfully.
  await expect.poll(async () => {
    const progress = await page.getByRole("progressbar", { name: /下载进度/ }).count();
    const preflight = await page.getByRole("heading", { level: 1, name: "调整画面" }).count();
    return progress + preflight;
  }, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect
    .poll(() => page.locator(".camera-video").evaluate((video: HTMLVideoElement) => video.videoWidth))
    .toBe(640);
  await Promise.all([faceModel, wasm]);
  const preflightHeading = page.getByRole("heading", { level: 1, name: "调整画面" });
  await expect(preflightHeading).toBeVisible({ timeout: 60_000 });
  expect(workerRequestedAt).toBeLessThan(cameraPermissionResolvedAt);
  // Direct camera entry from the landing page is not an assistant call; the
  // call-only floating control must not appear until the user explicitly
  // starts the phone-style assistant flow.
  await expect(page.locator(".floating-assistant")).toHaveCount(0);
  await expect(preflightHeading).toBeFocused();
  await expect(page.getByText(/摄像头使用中/)).toBeVisible();
  // This copy is only produced after a frame has crossed the classic Worker,
  // detectForVideo has returned, and the luminance payload reached React.
  await expect(page.getByText("当前光线适合追踪。")).toBeVisible({ timeout: 30_000 });
  const cameraVideo = page.getByLabel("前置摄像头实时镜面；视频左右镜像显示");
  await expect
    .poll(() =>
      cameraVideo.evaluate((video: HTMLVideoElement) => ({
        width: video.videoWidth,
        height: video.videoHeight
      }))
    )
    .toEqual({ width: 640, height: 480 });

  const cameraStage = page.locator(".camera-stage");
  const defaultStageHeight = (await cameraStage.boundingBox())!.height;
  await page.getByLabel("镜面大小").fill("38");
  await expect.poll(async () => (await cameraStage.boundingBox())!.height).toBeLessThan(defaultStageHeight);
  await page.getByRole("button", { name: "恢复" }).click();
  await expect.poll(async () => (await cameraStage.boundingBox())!.height).toBeGreaterThan(defaultStageHeight - 2);

  // The Hand model is deliberately deferred until guidance actually needs it,
  // so first-time users do not download another ~5.8 MB during onboarding.
  // Register before leaving precheck so the request cannot race the test.
  await page.route("**/assets/models/hand_landmarker.task", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue();
  });
  const handRequest = page.waitForRequest(
    (request) => request.url().endsWith("/assets/models/hand_landmarker.task"),
    { timeout: 60_000 }
  );
  const handModel = page.waitForResponse(
    (response) => response.url().endsWith("/assets/models/hand_landmarker.task") && response.ok(),
    { timeout: 60_000 }
  );
  const handsLoaded = Promise.all([handRequest, handModel]);
  // A failed request wait must also observe the response wait's rejection so
  // Playwright can retain the original failure and finish its trace archive.
  void handsLoaded.catch(() => undefined);
  await page.getByRole("button", { name: /继续$/ }).click();
  const routineHeading = page.getByRole("heading", { level: 1, name: "自然气色妆" });
  await expect(routineHeading).toBeVisible();
  await expect(routineHeading).toBeFocused();

  const introGestureToggle = page.getByRole("checkbox", { name: /张掌进入下一步/ });
  await expect(introGestureToggle).toBeEnabled();
  await introGestureToggle.check();
  await page.getByRole("button", { name: "开始六步教程" }).click();
  await handsLoaded;
  await expect(page.getByRole("heading", { level: 1, name: /准备与安全/ })).toBeFocused();
  await page.evaluate(() => (window as Window & { __setTestCameraDark(): void }).__setTestCameraDark());
  await expect(page.locator(".feedback-card p").filter({ hasText: /画面建议：.*按钮继续/ })).toBeVisible({ timeout: 15_000 });
  await page.getByText("更多控制").click();
  const guideGestureToggle = page.getByRole("checkbox", { name: /张掌进入下一步/ });
  await guideGestureToggle.uncheck();
  await expect(guideGestureToggle).not.toBeChecked();
  await guideGestureToggle.check();
  await expect(guideGestureToggle).toBeChecked();

  await page.evaluate(() => {
    const testWindow = window as Window & {
      __captureCount: number;
      __setTestHidden(hidden: boolean): void;
    };
    const nativeCreateImageBitmap = window.createImageBitmap;
    testWindow.__captureCount = 0;
    window.createImageBitmap = ((...args: unknown[]) => {
      testWindow.__captureCount += 1;
      return Reflect.apply(nativeCreateImageBitmap, window, args) as Promise<ImageBitmap>;
    }) as typeof window.createImageBitmap;
    let simulatedHidden = false;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => simulatedHidden
    });
    testWindow.__setTestHidden = (hidden: boolean) => {
      simulatedHidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  await expect.poll(() => page.evaluate(() => (window as Window & { __captureCount: number }).__captureCount)).toBeGreaterThan(2);
  await page.evaluate(() => (window as Window & { __setTestHidden(hidden: boolean): void }).__setTestHidden(true));
  await page.waitForTimeout(300);
  const hiddenCaptureCount = await page.evaluate(() => (window as Window & { __captureCount: number }).__captureCount);
  await page.waitForTimeout(600);
  await expect.poll(() => page.evaluate(() => (window as Window & { __captureCount: number }).__captureCount)).toBe(hiddenCaptureCount);
  await page.evaluate(() => (window as Window & { __setTestHidden(hidden: boolean): void }).__setTestHidden(false));
  await expect.poll(() => page.evaluate(() => (window as Window & { __captureCount: number }).__captureCount)).toBeGreaterThan(hiddenCaptureCount);
  await page.getByRole("button", { name: /继续$/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /准备与安全/ })).toBeFocused();

  for (const name of ["准备好了", "底妆完成", "眉妆完成", "腮红完成", "唇妆完成"]) {
    await page.getByRole("button", { name }).click();
  }
  await page.getByRole("button", { name: "完成并关闭镜面" }).click();
  await expect(page.getByRole("heading", { name: "今天的自然气色妆已完成" })).toBeVisible();

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __testCameraTrack: MediaStreamTrack }).__testCameraTrack
            .readyState
      )
    )
    .toBe("ended");
  expect(offOriginRequests).toEqual([]);
});

test("拒绝摄像头权限时说明原因并允许重试或使用无相机教程", async ({ page }) => {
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
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await page.getByRole("button", { name: "可选：同意并开启实时镜面" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "今日妆容" })).toBeVisible();
  await expect(page.getByText(/摄像头权限未开启/)).toBeVisible();
  await expect(page.getByRole("button", { name: "可选：同意并开启实时镜面" })).toBeEnabled();
  await expect(page.getByRole("button", { name: /不用摄像头/ })).toBeEnabled();
});

test("缺少本地视觉 API 时仍保留实时镜面并进入按钮教程", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "OffscreenCanvas", { configurable: true, value: undefined });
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
          const stream = canvas.captureStream(15);
          const track = stream.getVideoTracks()[0];
          let tick = 0;
          const timer = window.setInterval(() => {
            context.fillStyle = tick++ % 2 ? "#d9b29b" : "#d8b19a";
            context.fillRect(0, 0, 1, 1);
          }, 66);
          track.addEventListener("ended", () => window.clearInterval(timer), { once: true });
          (window as Window & { __mirrorTrack: MediaStreamTrack }).__mirrorTrack = track;
          return stream;
        }
      }
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await expect(page.getByRole("button", { name: "可选：同意并开启实时镜面" })).toBeEnabled();
  await page.getByRole("button", { name: "可选：同意并开启实时镜面" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "自然气色妆" })).toBeVisible();
  await expect(page.getByText(/已保留实时镜面并切换为按钮教程/)).toBeVisible();
  await expect.poll(() => page.locator(".camera-video").evaluate((video: HTMLVideoElement) => video.videoHeight)).toBe(640);

  await page.getByRole("button", { name: "退出" }).click();
  await page.getByRole("button", { name: "退出并清理" }).click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __mirrorTrack: MediaStreamTrack }).__mirrorTrack.readyState)).toBe("ended");
});
