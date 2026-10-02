import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

test("小红书导入经同源 API 编译为现有六步指导能力", async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const offOriginRequests: string[] = [];
  let importRequestBody: unknown;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(baseURL!).origin) offOriginRequests.push(request.url());
  });
  await page.route("**/api/inspiration/import", async (route) => {
    importRequestBody = route.request().postDataJSON();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        analysis: {
          schemaVersion: "1.0",
          source: {
            platform: "xiaohongshu",
            title: "懒人10分出门通勤妆",
            canonicalUrl: "https://www.xiaohongshu.com/explore/demo",
            extractedAt: "2026-08-11T00:00:00.000Z",
            methods: ["public_text", "ocr", "llm"],
            pageStatus: "read",
            pageMessage: "已读取公开帖子正文。"
          },
          topics: [
            { id: "base", label: "底妆与定妆", evidence: "轻薄底妆", confidence: 0.9, evidenceIds: ["public-text"] },
            { id: "brow", label: "眉妆", evidence: "沿眉形填补", confidence: 0.88, evidenceIds: ["public-text"] },
            { id: "blush", label: "腮红", evidence: "轻拍腮红", confidence: 0.86, evidenceIds: ["ocr-1"] },
            { id: "lip", label: "唇妆", evidence: "薄涂口红", confidence: 0.84, evidenceIds: ["user-text"] }
          ],
          ocr: [{ label: "帖子图片 1", origin: "linked_image", confidence: 81, excerpt: "七步极速化妆顺序" }],
          llm: {
            requested: true,
            used: true,
            cacheHit: false,
            provider: "MiniMax",
            model: "MiniMax-M3",
            reasoning: "none",
            imageIncluded: true,
            usage: { inputTokens: 200, outputTokens: 300, totalTokens: 500 }
          },
          llmPlan: {
            title: "清透通勤妆",
            summary: "根据公开证据编译的低负担通勤妆教程草稿。",
            modules: ["prep", "base", "brow", "blush", "lip"].map((slot, index) => ({
              slot,
              include: true,
              title: ["妆前准备", "轻薄底妆", "自然眉", "少量腮红", "薄涂唇妆"][index],
              instruction: "少量多次，按自己的节奏完成；如有不适立即停止。",
              caption: "少量多次，保持舒适。",
              ttsText: "我们慢慢完成这一步，觉得舒服就可以继续。",
              coachMessage: "不用着急，你可以随时暂停。",
              evidenceIds: ["base"],
              capabilityIds: ["caption.show", "tts.speak", "session.userConfirm"]
            })),
            safetyNotes: ["不适时立即停止。"],
            uncertaintyNotes: []
          },
          warnings: ["机器生成草稿，待用户确认。"],
          processing: { durationMs: 3200, screenshotCount: 0, ocrSuccessCount: 1, remoteImageCount: 1 }
        }
      })
    });
  });
  await page.route("**/api/inspiration/config", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        intelligentAnalysis: { available: true, provider: "MiniMax", model: "MiniMax-M3", reasoning: "none", maxCallsPerHour: 6 }
      })
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await expect(page.getByRole("button", { name: "标准", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.locator("summary").filter({ hasText: "灵感导入" }).click();
  await page.getByLabel("公开帖子链接").fill("http://xhslink.cn/o/5H6u35zshGm");
  await page.getByLabel("帖子文字（可选）").fill("清透底妆，少量腮红，再加唇釉");
  await page.getByLabel(/使用 MiniMax 智能分析/).check();
  await page.getByRole("button", { name: "识别并生成草稿" }).click();

  await expect(page.getByText(/已生成个性化草稿：清透通勤妆/)).toBeVisible();
  await expect(page.getByText("MiniMax 分析已使用", { exact: true })).toBeVisible();
  await page.getByText("OCR 结果（1 张）").click();
  await expect(page.getByText("七步极速化妆顺序")).toBeVisible();
  await page.getByText("核对并编辑六步草稿").click();
  await expect(page.getByText("眉、腮红或唇部位置提示").first()).toBeVisible();
  const firstInstruction = page.getByLabel("指导文字").first();
  await firstInstruction.fill("先清洁双手，确认皮肤舒适，再按自己的节奏开始。");
  await page.getByLabel(/我已逐步核对/).check();
  await page.getByRole("button", { name: "确认并使用这个教程" }).click();
  await expect(page.getByText(/当前教程已切换为“清透通勤妆 · 跟画版”/)).toBeVisible();
  await expect(page.locator(".privacy-card")).toBeFocused();
  await page.getByRole("button", { name: "不用摄像头，直接看完整教程" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "清透通勤妆 · 跟画版" })).toBeVisible();
  expect(importRequestBody).toMatchObject({ url: "http://xhslink.cn/o/5H6u35zshGm", userText: "清透底妆，少量腮红，再加唇釉", useLlm: true });
  expect(offOriginRequests).toEqual([]);
});

test("没有 MiniMax 密钥时可只用帖子文字生成教程", async ({ page }) => {
  await page.route("**/api/inspiration/config", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        intelligentAnalysis: { available: false, provider: "MiniMax", model: "MiniMax-M3", reasoning: "none", maxCallsPerHour: 6 }
      })
    });
  });
  await page.route("**/api/inspiration/import", async (route) => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ userText: "自然眉、轻拍腮红、薄涂口红", useLlm: false });
    expect(body.url).toBeUndefined();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        analysis: {
          schemaVersion: "1.0",
          source: {
            platform: "xiaohongshu",
            title: "文字导入妆容",
            canonicalUrl: "urn:wujie:inspiration:test",
            extractedAt: "2026-08-13T00:00:00.000Z",
            methods: ["user_text"],
            pageStatus: "unavailable",
            pageMessage: "未提供公开链接，已使用你提供的文字或截图。"
          },
          topics: [
            { id: "brow", label: "眉妆", evidence: "自然眉", confidence: 0.8, evidenceIds: ["user-text"] },
            { id: "blush", label: "腮红", evidence: "轻拍腮红", confidence: 0.8, evidenceIds: ["user-text"] },
            { id: "lip", label: "唇妆", evidence: "薄涂口红", confidence: 0.8, evidenceIds: ["user-text"] }
          ],
          ocr: [],
          llm: { requested: false, used: false },
          warnings: ["机器生成草稿，待核对。"],
          processing: { durationMs: 20, screenshotCount: 0, ocrSuccessCount: 0, remoteImageCount: 0 }
        }
      })
    });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await page.locator("summary").filter({ hasText: "灵感导入" }).click();
  await expect(page.getByLabel(/MiniMax 智能分析当前未配置/)).toBeDisabled();
  await page.getByLabel("帖子文字（可选）").fill("自然眉、轻拍腮红、薄涂口红");
  await page.getByRole("button", { name: "识别并生成草稿" }).click();
  await expect(page.getByText(/已生成规则安全模板草稿：文字导入妆容/)).toBeVisible();
});

const completionButtons = [
  "准备好了",
  "底妆完成",
  "眉妆完成",
  "腮红完成",
  "唇妆完成"
];

async function enterFallbackRoutine(page: Page) {
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "今日妆容" })).toBeVisible();
  await page.getByRole("button", { name: "不用摄像头，直接看完整教程" }).click();
  const routineHeading = page.getByRole("heading", { level: 1, name: "自然气色妆" });
  await expect(routineHeading).toBeVisible();
  await expect(routineHeading).toBeFocused();
  await page.getByRole("button", { name: "开始六步教程" }).click();
  const firstStepHeading = page.getByRole("heading", { level: 1, name: /准备与安全/ });
  await expect(firstStepHeading).toBeVisible();
  await expect(firstStepHeading).toBeFocused();
}

test("跟画途中相机授权失败会保留当前步骤", async ({ page }) => {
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

  await enterFallbackRoutine(page);
  await page.getByRole("button", { name: "准备好了" }).click();
  await page.getByRole("button", { name: "底妆完成" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "自然眉" })).toBeVisible();

  await page.getByRole("button", { name: "开启镜面辅助" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "自然眉" })).toBeVisible();
  await expect(page.getByText(/已回到当前无相机步骤/)).toBeVisible();
  await expect(page.getByRole("button", { name: "眉妆完成" })).toBeVisible();
});

test("跟画途中从相机预检改回普通教程会保留当前步骤", async ({ page }) => {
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
          const stream = canvas.captureStream(15);
          let tick = 0;
          const timer = window.setInterval(() => {
            context.fillStyle = tick++ % 2 ? "#d9b29b" : "#d8b19a";
            context.fillRect(0, 0, 1, 1);
          }, 66);
          const track = stream.getVideoTracks()[0];
          track.addEventListener("ended", () => window.clearInterval(timer), { once: true });
          (window as Window & { __fallbackCameraTrack: MediaStreamTrack }).__fallbackCameraTrack = track;
          return stream;
        }
      }
    });
  });

  await enterFallbackRoutine(page);
  await page.getByRole("button", { name: "准备好了" }).click();
  await page.getByRole("button", { name: "底妆完成" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "自然眉" })).toBeVisible();

  await page.getByRole("button", { name: "开启镜面辅助" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "调整画面" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "关闭相机，改用普通教程" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "自然眉" })).toBeVisible();
  await expect(page.getByText("普通教程", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "眉妆完成" })).toBeVisible();
  await expect.poll(() => page.evaluate(
    () => (window as Window & { __fallbackCameraTrack: MediaStreamTrack }).__fallbackCameraTrack.readyState
  )).toBe("ended");
});

test("妆容页可选择教程并把动作顺序带入指导", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  const commute = page.getByRole("button", { name: /清透通勤妆/ });
  await expect(commute).toBeVisible();
  await commute.click();
  await expect(commute).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { level: 2, name: "清透通勤妆" })).toBeVisible();

  await page.getByRole("button", { name: "不用摄像头，直接看完整教程" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "清透通勤妆" })).toBeVisible();
  await page.getByRole("button", { name: "开始六步教程" }).click();
  await page.getByRole("button", { name: "准备好了" }).click();
  await page.getByRole("button", { name: "底妆完成" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "利落自然眉" })).toBeVisible();
  await expect(page.getByRole("list", { name: "本步动作顺序" })).toHaveText(/眉中补空缺.*顺毛流收眉尾.*余粉柔化眉头/);

  for (const name of ["眉妆完成", "腮红完成", "唇妆完成"]) {
    await page.getByRole("button", { name }).click();
  }
  await page.getByRole("button", { name: "完成教程" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "今天的清透通勤妆已完成" })).toBeVisible();
});

test("无相机模式可完成六步闭环且不留下会话数据", async ({ page, baseURL }) => {
  const offOriginRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(baseURL!).origin) offOriginRequests.push(request.url());
  });

  await enterFallbackRoutine(page);
  for (const [index, buttonName] of completionButtons.entries()) {
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      ["准备与安全", "轻薄底妆", "自然眉", "膏状腮红", "唇妆"][index]
    );
    await page.getByRole("button", { name: buttonName }).click();
  }

  const reviewHeading = page.getByRole("heading", { level: 1, name: "最终复盘" });
  await expect(reviewHeading).toBeVisible();
  await page.getByRole("radio", { name: "想回到上一步调整" }).check();
  await reviewHeading.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { level: 1, name: "唇妆" })).toBeVisible();
  await page.getByRole("button", { name: "唇妆完成" }).click();
  await expect(reviewHeading).toBeVisible();
  await page.getByRole("button", { name: "完成教程" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "今天的自然气色妆已完成" })).toBeVisible();
  await expect(page.getByText("本次会话没有保存照片、视频或人脸关键点。")).toBeVisible();

  const storage = await page.evaluate(async () => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    databases: typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((item) => item.name) : []
  }));
  expect(storage).toEqual({ local: [], session: [], databases: [] });
  expect(offOriginRequests).toEqual([]);
});

test("首页网络自检确认服务资源和私网传输速度", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await page.locator("summary").filter({ hasText: "手机与网络帮助" }).click();
  const responsePromise = page.waitForResponse(
    (response) => response.url().includes("/api/network-test") && response.ok()
  );
  await page.getByRole("button", { name: "先检测模型下载网络" }).click();
  const response = await responsePromise;
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["content-encoding"]).toBe("identity");
  await expect(page.getByText(/连接.*约 .* Mbps.*压缩资源 4\/4/)).toBeVisible();
});

test("键盘可操作、退出可撤销，核心页面无 axe 严重问题", async ({ page }) => {
  await page.addInitScript({ path: path.resolve("node_modules/axe-core/axe.min.js") });
  await enterFallbackRoutine(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { level: 1, name: "轻薄底妆" })).toBeVisible();

  await page.keyboard.press("KeyP");
  await expect(page.getByRole("button", { name: "继续" })).toBeVisible();
  await page.keyboard.press("KeyP");
  await expect(page.getByRole("button", { name: "暂停" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog", { name: "要退出当前教程吗？" })).toBeVisible();
  await page.getByRole("button", { name: "继续教程" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "轻薄底妆" })).toBeVisible();

  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(root: Document, options: object): Promise<{ violations: Array<{ id: string; impact: string | null }> }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag22aa"] } });
    return result.violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious");
  });
  expect(violations).toEqual([]);
});
