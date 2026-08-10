import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

const completionButtons = [
  "准备好了",
  "底妆完成",
  "眉妆完成",
  "腮红完成",
  "唇妆完成"
];

async function enterFallbackRoutine(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "无界妆伴" })).toBeVisible();
  await page.getByRole("button", { name: "不用摄像头，阅读完整教程" }).click();
  const routineHeading = page.getByRole("heading", { level: 1, name: "银龄自然气色妆" });
  await expect(routineHeading).toBeVisible();
  await expect(routineHeading).toBeFocused();
  await page.getByRole("button", { name: "开始六步教程" }).click();
  const firstStepHeading = page.getByRole("heading", { level: 1, name: /准备与安全/ });
  await expect(firstStepHeading).toBeVisible();
  await expect(firstStepHeading).toBeFocused();
}

test("无相机模式可完成六步闭环且不留下会话数据", async ({ page }) => {
  const offOriginRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== "http://127.0.0.1:4174") offOriginRequests.push(request.url());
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
  await page.getByRole("button", { name: "完成并关闭摄像头" }).click();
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
