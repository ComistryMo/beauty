import { expect, test, type Page } from "@playwright/test";

const imported = {
  ok: true,
  analysis: {
    schemaVersion: "1.0",
    source: {
      platform: "xiaohongshu", title: "保留我的草稿", canonicalUrl: "urn:wujie:inspiration:draft",
      extractedAt: "2026-09-26T00:00:00.000Z", methods: ["user_text"],
      pageStatus: "unavailable", pageMessage: "未提供公开链接。"
    },
    topics: [{ id: "blush", label: "腮红", evidence: "轻拍腮红", confidence: 0.8 }],
    ocr: [], warnings: ["机器生成草稿，待核对。"]
  }
};

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin || url.pathname === "/api/speech/synthesize") return route.abort();
    return route.continue();
  });
  await page.route("**/api/inspiration/config", (route) => route.fulfill({
    json: { ok: true, intelligentAnalysis: { available: true, maxCallsPerHour: 6 } }
  }));
});

async function openImport(page: Page) {
  await page.goto("/");
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await page.locator("summary").filter({ hasText: "灵感导入" }).click();
  await expect(page.getByLabel("帖子文字（可选）")).toBeVisible();
}

test("跨页保留编辑草稿且可以在内置与导入教程间反复选择", async ({ page }) => {
  let imports = 0;
  await page.route("**/api/inspiration/import", (route) => { imports += 1; return route.fulfill({ json: imported }); });
  await openImport(page);
  await page.getByLabel("帖子文字（可选）").fill("轻拍腮红");
  await page.getByRole("button", { name: "识别并生成草稿" }).click();
  await page.getByText("核对并编辑六步草稿", { exact: true }).click();
  await page.getByLabel("指导文字", { exact: true }).nth(3).fill("本步跳过，不涂腮红。");
  await page.getByLabel(/我已逐步核对/).check();
  await page.getByRole("button", { name: "确认并使用这个教程" }).click();
  await expect(page.getByRole("button", { name: "已选择这个教程" })).toBeDisabled();
  await page.getByRole("button", { name: /清透通勤妆/ }).click();
  await expect(page.getByRole("button", { name: "确认并使用这个教程" })).toBeEnabled();
  await page.getByRole("tab", { name: "智能助手" }).click();
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await expect(page.getByLabel("帖子文字（可选）")).toHaveValue("轻拍腮红");
  await page.getByText("核对并编辑六步草稿", { exact: true }).click();
  await expect(page.getByLabel("指导文字", { exact: true }).nth(3)).toHaveValue("本步跳过，不涂腮红。");
  await expect(page.getByLabel(/我已逐步核对/)).toBeChecked();
  await page.getByRole("button", { name: "确认并使用这个教程" }).click();
  await expect(page.locator(".current-routine-title")).toContainText("保留我的草稿");
  expect(imports).toBe(1);
  await page.getByRole("button", { name: "清空导入草稿" }).click();
  await expect(page.getByLabel(/公开帖子链接/)).toBeFocused();
  await expect(page.locator(".current-routine-title")).toHaveText("自然气色妆");
  await expect(page.getByLabel("帖子文字（可选）")).toHaveValue("");
});

test("离开导入页取消待处理请求，返回不自动上传也不复用智能分析勾选", async ({ page }) => {
  let imports = 0;
  let release!: () => void;
  await page.route("**/api/inspiration/import", async (route) => {
    imports += 1;
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ json: imported }).catch(() => undefined);
  });
  await openImport(page);
  await page.getByLabel("帖子文字（可选）").fill("轻拍腮红");
  await page.getByRole("checkbox", { name: /使用 MiniMax/ }).check();
  await page.getByRole("button", { name: "识别并生成草稿" }).click();
  await expect.poll(() => imports).toBe(1);
  await page.getByRole("tab", { name: "妆友圈" }).click();
  await page.getByRole("tab", { name: "妆容选择" }).click();
  await expect(page.getByText(/离开页面已停止上次导入/)).toBeVisible();
  await expect(page.getByLabel("帖子文字（可选）")).toHaveValue("轻拍腮红");
  await expect(page.getByRole("checkbox", { name: /使用 MiniMax/ })).not.toBeChecked();
  release();
  await expect(page.getByRole("button", { name: "识别并生成草稿" })).toBeEnabled();
  await expect(page.getByLabel("妆容草稿生成结果")).toHaveCount(0);
  expect(imports).toBe(1);
});
