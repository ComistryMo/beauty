import { expect, test } from "@playwright/test";

test("语音 API 未配置密钥时公开能力但拒绝运行时生成固定教程", async ({ request }) => {
  const configResponse = await request.get("/api/speech/config");
  expect(configResponse.ok()).toBe(true);
  const config = await configResponse.json();
  expect(config).toMatchObject({
    ok: true,
    config: {
      provider: "MiniMax",
      dynamicAvailable: false,
      fixedRoutine: { routineId: "silver-natural-glow" }
    }
  });
  const fixedAssets = config.config.fixedRoutine.assets as Array<Record<string, string>>;
  expect(fixedAssets).toHaveLength(6);
  expect(fixedAssets.every((asset) => asset.persona === "gentle" && !("voiceId" in asset))).toBe(true);
  expect(fixedAssets.map((asset) => asset.stepId).sort()).toEqual(["base", "blush", "brow", "lip", "prepare", "review"]);
  expect(config.config.personas.every((persona: Record<string, string>) => !("voiceId" in persona))).toBe(true);

  const fixedResponse = await request.post("/api/speech/synthesize", {
    data: {
      routineId: "silver-natural-glow",
      routineVersion: "0.1.0-prototype",
      stepId: "prepare",
      text: "固定文字",
      persona: "gentle"
    }
  });
  expect(fixedResponse.status()).toBe(409);
  expect(await fixedResponse.json()).toMatchObject({
    ok: false,
    error: { code: "FIXED_ASSET_REQUIRED" }
  });

  const dynamicResponse = await request.post("/api/speech/synthesize", {
    data: {
      routineId: "inspiration-demo",
      routineVersion: "demo-1",
      stepId: "prepare",
      text: "只发送当前步骤文字。",
      persona: "gentle"
    }
  });
  expect(dynamicResponse.status()).toBe(503);
  expect(await dynamicResponse.json()).toMatchObject({ ok: false, error: { code: "TTS_NOT_CONFIGURED" } });
});

test("内置教程的 AI 语音只读取预生成 MP3，不调用动态合成接口", async ({ page }) => {
  const stepIds = ["prepare", "base", "brow", "blush", "lip", "review"];
  let dynamicCalls = 0;
  let fixedAudioCalls = 0;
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
          dynamicAvailable: true,
          model: "speech-2.8-turbo",
          personas: [],
          fixedRoutine: {
            routineId: "silver-natural-glow",
            routineVersion: "0.1.0-prototype",
            assets: stepIds.map((stepId) => ({
              persona: "gentle",
              stepId,
              textHash: "test",
              path: `/assets/audio/minimax/gentle/${stepId}-0123456789abcdef.mp3`
            }))
          }
        }
      })
    });
  });
  await page.route("**/api/speech/synthesize", async (route) => {
    dynamicCalls += 1;
    await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  await page.route("**/assets/audio/minimax/gentle/*.mp3", async (route) => {
    fixedAudioCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: "audio/mpeg",
      headers: { "content-length": "18" },
      body: Buffer.from("ID3-fixed-e2e-audio")
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await page.getByRole("button", { name: "不用摄像头，直接看完整教程" }).click();
  await page.getByLabel("语音朗读").check();
  await page.getByLabel("朗读方式").selectOption("minimax");
  await expect(page.getByText(/内置教程只播放预生成 MP3/)).toBeVisible();
  await page.getByRole("button", { name: "开始六步教程" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /准备与安全/ })).toBeVisible();
  await expect.poll(() => fixedAudioCalls).toBe(1);
  expect(dynamicCalls).toBe(0);

  await page.getByText("更多控制").click();
  await page.getByRole("button", { name: "重播" }).click();
  await expect.poll(() => fixedAudioCalls).toBe(1);
  expect(dynamicCalls).toBe(0);
});
