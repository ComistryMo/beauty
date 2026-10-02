import { expect, test, type Locator, type Page } from "@playwright/test";

const viewports = [
  { name: "320px 特大字", width: 320, height: 568, fontScale: "x-large" },
  { name: "手机横屏", width: 568, height: 320, fontScale: "standard" },
  { name: "正常视口", width: 1280, height: 900, fontScale: "standard" }
] as const;

async function openQuietCall(page: Page, fontScale: string) {
  await page.goto("/");
  await page.getByText("教程与语音设置", { exact: true }).click();
  await page.getByRole("combobox", { name: "语音播报", exact: true }).selectOption("off");
  await page.getByRole("combobox", { name: "字号", exact: true }).selectOption(fontScale);
  await page.getByRole("button", { name: "呼叫美愈" }).click();
  const call = page.getByRole("dialog", { name: /正在与小愈通话/ });
  await expect(call).toBeVisible();
  return call;
}

async function readEarlierCaptions(transcript: Locator) {
  return transcript.evaluate(async (element) => {
    element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) * .4);
    element.dispatchEvent(new Event("scroll"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const top = element.getBoundingClientRect().top;
    const paragraphs = [...element.querySelectorAll(".conversation-bubble p")];
    const index = paragraphs.findIndex((paragraph) => paragraph.getBoundingClientRect().bottom > top + 8);
    if (index < 0) throw new Error("No visible earlier caption");
    return { index, offset: paragraphs[index].getBoundingClientRect().top - top };
  });
}

for (const viewport of viewports) {
  test(`${viewport.name}：新字幕提示不遮挡旧字幕并保留阅读位置`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const call = await openQuietCall(page, viewport.fontScale);
    const transcript = call.getByRole("log", { name: "对话字幕" });
    const repeat = call.getByRole("button", { name: "再讲一遍", exact: true });
    const openingCount = await transcript.locator(".conversation-bubble").count();
    for (let index = 0; index < 5; index += 1) await repeat.click();
    await expect(transcript.locator(".conversation-bubble")).toHaveCount(openingCount + 10);
    await transcript.scrollIntoViewIfNeeded();
    const anchor = await readEarlierCaptions(transcript);
    await repeat.click();

    const latest = call.getByRole("button", { name: "查看最新字幕" });
    await expect(latest).toBeVisible();
    const geometry = await transcript.evaluate((element, readingAnchor) => {
      const logRect = element.getBoundingClientRect();
      const buttonRect = element.parentElement!.querySelector("button")!.getBoundingClientRect();
      const paragraphRects = [...element.querySelectorAll(".conversation-bubble p")].flatMap((paragraph) => {
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        return [...range.getClientRects()];
      });
      const intersects = (rect: DOMRect) =>
        Math.min(rect.right, buttonRect.right, logRect.right) > Math.max(rect.left, buttonRect.left, logRect.left)
        && Math.min(rect.bottom, buttonRect.bottom, logRect.bottom) > Math.max(rect.top, buttonRect.top, logRect.top);
      const anchorParagraph = element.querySelectorAll(".conversation-bubble p")[readingAnchor.index];
      return {
        coveredTextLines: paragraphRects.filter(intersects).length,
        overlappingHeight: Math.max(0, Math.min(logRect.bottom, buttonRect.bottom) - Math.max(logRect.top, buttonRect.top)),
        anchorMovement: anchorParagraph.getBoundingClientRect().top - logRect.top - readingAnchor.offset,
        buttonWidth: buttonRect.width,
        buttonHeight: buttonRect.height,
        logHeight: logRect.height
      };
    }, anchor);
    await testInfo.attach("caption-layout", { body: JSON.stringify(geometry, null, 2), contentType: "application/json" });
    expect(geometry.coveredTextLines).toBe(0);
    expect(geometry.overlappingHeight).toBe(0);
    expect(Math.abs(geometry.anchorMovement)).toBeLessThanOrEqual(1);
    expect(geometry.buttonWidth).toBeGreaterThanOrEqual(44);
    expect(geometry.buttonHeight).toBeGreaterThanOrEqual(44);
    expect(geometry.logHeight).toBeGreaterThanOrEqual(64);

    if (viewport.width === 320) {
      const quickActions = call.locator(".call-quick-actions button");
      for (let index = 0; index < await quickActions.count(); index += 1) {
        const action = quickActions.nth(index);
        await action.scrollIntoViewIfNeeded();
        const visible = await action.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          let left = Math.max(0, rect.left);
          let right = Math.min(innerWidth, rect.right);
          let top = Math.max(0, rect.top);
          let bottom = Math.min(innerHeight, rect.bottom);
          for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            const bounds = ancestor.getBoundingClientRect();
            if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
              left = Math.max(left, bounds.left + ancestor.clientLeft);
              right = Math.min(right, bounds.left + ancestor.clientLeft + ancestor.clientWidth);
            }
            if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
              top = Math.max(top, bounds.top + ancestor.clientTop);
              bottom = Math.min(bottom, bounds.top + ancestor.clientTop + ancestor.clientHeight);
            }
          }
          return { width: rect.width, height: rect.height, visibleWidth: Math.max(0, right - left), visibleHeight: Math.max(0, bottom - top) };
        });
        await testInfo.attach(`quick-action-${index}`, { body: JSON.stringify(visible), contentType: "application/json" });
        expect(visible.visibleWidth).toBeGreaterThanOrEqual(44);
        expect(visible.visibleHeight).toBeGreaterThanOrEqual(44);
        expect(visible.width - visible.visibleWidth).toBeLessThanOrEqual(1);
        expect(visible.height - visible.visibleHeight).toBeLessThanOrEqual(1);
        await action.click({ trial: true });
      }
    }

    await latest.click();
    await expect(latest).toHaveCount(0);
    await expect(transcript).toBeFocused();
    await expect.poll(() => transcript.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
    await repeat.click();
    await expect(transcript.locator(".conversation-bubble")).toHaveCount(openingCount + 14);
    await expect.poll(() => transcript.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
    const input = call.getByLabel("输入一句话给小愈");
    await input.scrollIntoViewIfNeeded();
    await expect(input).toBeInViewport();
    await expect(call.getByRole("button", { name: "发送", exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("关闭的教程设置保持隐藏，展开后全部控件仍可使用", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const details = page.locator(".assistant-details");
  const settings = details.locator(".assistant-settings-card");
  await expect(details).not.toHaveAttribute("open");
  await expect(settings).toBeHidden();
  await details.locator("summary").click();
  await expect(settings).toBeVisible();
  await expect(details.getByRole("combobox")).toHaveCount(4);
  await details.getByRole("combobox", { name: "语音播报", exact: true }).selectOption("off");
  await details.getByRole("combobox", { name: "语速", exact: true }).selectOption("0.75");
  await details.getByRole("combobox", { name: "字号", exact: true }).selectOption("x-large");
  await details.getByRole("combobox", { name: /^声音引擎/ }).selectOption("local");
  await expect(details.locator(".assistant-routine-tile")).toHaveCount(6);
  const routine = details.getByRole("button", { name: /清透通勤妆/ });
  await routine.click();
  await expect(routine).toHaveAttribute("aria-pressed", "true");
  await details.locator("summary").click();
  await expect(settings).toBeHidden();
  await details.locator("summary").click();
  await expect(details.getByRole("combobox", { name: "语音播报", exact: true })).toHaveValue("off");
  await expect(details.getByRole("combobox", { name: "语速", exact: true })).toHaveValue("0.75");
  await expect(details.getByRole("combobox", { name: "字号", exact: true })).toHaveValue("x-large");
  await expect(routine).toHaveAttribute("aria-pressed", "true");
});
