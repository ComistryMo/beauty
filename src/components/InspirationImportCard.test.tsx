import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compileInspirationRoutine, requestInspirationImport, type InspirationAnalysis } from "../domain/inspiration";
import { createInspirationDraftSession } from "../domain/inspirationDraft";
import { clearCommuteRoutine, naturalGlowRoutine, validateRoutine } from "../domain/routine";
import type { RoutineSpec } from "../domain/types";
import InspirationImportCard from "./InspirationImportCard";

vi.mock("../domain/inspiration", async (importOriginal) => ({
  ...await importOriginal<typeof import("../domain/inspiration")>(),
  requestInspirationImport: vi.fn()
}));

const analysis: InspirationAnalysis = {
  schemaVersion: "1.0",
  source: {
    platform: "xiaohongshu", title: "自然通勤妆", canonicalUrl: "urn:wujie:inspiration:test",
    extractedAt: "2026-09-26T00:00:00.000Z", methods: ["user_text"],
    pageStatus: "unavailable", pageMessage: "未提供公开链接。"
  },
  topics: [
    { id: "blush", label: "腮红", evidence: "轻拍腮红", confidence: 0.8 },
    { id: "brow", label: "眉妆", evidence: "自然眉", confidence: 0.8 }
  ],
  ocr: [], warnings: ["机器生成草稿，待核对。"]
};

function preparedSession() {
  const session = createInspirationDraftSession();
  session.update({ sourceCopy: "自然眉，轻拍腮红", analysis, draftRoutine: compileInspirationRoutine(analysis, naturalGlowRoutine) });
  return session;
}

function openEditor() {
  const summary = screen.getByText("核对并编辑六步草稿");
  fireEvent.click(summary);
}

beforeEach(() => {
  vi.mocked(requestInspirationImport).mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    ok: true, intelligentAnalysis: { available: true, maxCallsPerHour: 6 }
  }), { status: 200 })));
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});
afterEach(cleanup);

describe("inspiration URL Chinese composition", () => {
  async function setupLink() {
    const session = createInspirationDraftSession();
    session.update({ link: "https://www.xiaohongshu.com/explore/日常", sourceCopy: "自然眉，轻拍腮红" });
    vi.mocked(requestInspirationImport).mockResolvedValue(analysis);
    render(<InspirationImportCard activeRoutine={naturalGlowRoutine} draftSession={session} onUseRoutine={vi.fn()} onRoutineSelected={vi.fn()} />);
    await screen.findByRole("checkbox", { name: /使用 MiniMax/ });
    const input = screen.getByRole("textbox", { name: /公开帖子链接/ });
    input.focus();
    return { input, form: input.closest("form")!, session };
  }

  it("keeps source evidence and makes no request during composition or its confirming Enter, then imports on a new Enter", async () => {
    const { input, form, session } = await setupLink();
    fireEvent.compositionStart(input);
    fireEvent.submit(form);
    expect(requestInspirationImport).not.toHaveBeenCalled();
    expect(input).toBeEnabled();

    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    fireEvent.compositionEnd(input, { data: "日常" });
    fireEvent.submit(form);
    expect(requestInspirationImport).not.toHaveBeenCalled();
    expect(input).toHaveValue("https://www.xiaohongshu.com/explore/日常");
    expect(session.getSnapshot().sourceCopy).toBe("自然眉，轻拍腮红");

    fireEvent.keyUp(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    fireEvent.submit(form);
    await screen.findByLabelText("妆容草稿生成结果");
    expect(requestInspirationImport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(requestInspirationImport).mock.calls[0][0]).toMatchObject({ userText: "自然眉，轻拍腮红", useLlm: false });
  });

  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 }
  ])("does not import for native candidate metadata or a held Enter without compositionstart: %j", async (metadata) => {
    const { input, form } = await setupLink();
    fireEvent.keyDown(input, { key: "Enter", ...metadata });
    fireEvent.submit(form);
    expect(requestInspirationImport).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, repeat: true });
    fireEvent.submit(form);
    expect(requestInspirationImport).not.toHaveBeenCalled();
    expect(input).toHaveValue("https://www.xiaohongshu.com/explore/日常");
  });

  it("allows an explicit import button click after composition commits and focus leaves before keyup", async () => {
    const { input } = await setupLink();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    fireEvent.compositionEnd(input, { data: "日常" });
    const importButton = screen.getByRole("button", { name: "识别并生成草稿" });
    importButton.focus();
    fireEvent.click(importButton);
    await screen.findByLabelText("妆容草稿生成结果");
    expect(requestInspirationImport).toHaveBeenCalledTimes(1);
  });
});

describe("inspiration draft lifecycle", () => {
  it("can select the imported draft again after returning to a built-in routine", async () => {
    const session = preparedSession();
    function Harness() {
      const [routine, setRoutine] = useState<RoutineSpec>(naturalGlowRoutine);
      return <><button onClick={() => setRoutine(naturalGlowRoutine)}>选内置教程</button><InspirationImportCard activeRoutine={routine} draftSession={session} onUseRoutine={setRoutine} onRoutineSelected={() => {}} /></>;
    }
    render(<Harness />);
    openEditor();
    fireEvent.click(screen.getByRole("checkbox", { name: /我已逐步核对/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并使用这个教程" }));
    expect(screen.getByRole("button", { name: "已选择这个教程" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "选内置教程" }));
    const useAgain = screen.getByRole("button", { name: "确认并使用这个教程" });
    expect(useAgain).toBeEnabled();
    fireEvent.click(useAgain);
    expect(screen.getByRole("button", { name: "已选择这个教程" })).toBeDisabled();
    await screen.findByRole("checkbox", { name: /使用 MiniMax/ });
  });

  it("requires confirmation after editing and removes contradictory inherited guidance", async () => {
    const session = preparedSession();
    const original = session.getSnapshot().draftRoutine!;
    session.update({ confirmed: true });
    const onUse = vi.fn();
    render(<InspirationImportCard activeRoutine={original} draftSession={session} onUseRoutine={onUse} onRoutineSelected={() => {}} />);
    openEditor();
    const blushIndex = original.steps.findIndex((step) => step.id === "blush");
    expect(original.steps[blushIndex].actionCues?.length).toBeGreaterThan(0);
    fireEvent.change(screen.getAllByLabelText("指导文字")[blushIndex], { target: { value: "本步跳过，不涂腮红。" } });
    expect(screen.getByRole("checkbox", { name: /我已逐步核对/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "核对并勾选确认后使用" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /我已逐步核对/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并使用这个教程" }));
    const edited = onUse.mock.calls[0][0] as RoutineSpec;
    const step = edited.steps[blushIndex];
    expect(step).toMatchObject({ instruction: "本步跳过，不涂腮红。", caption: "本步跳过，不涂腮红。", coachMessage: "按自己的节奏完成，也可以跳过这一步。" });
    expect(step.ttsText).toContain("本步跳过，不涂腮红。");
    expect(step.actionCues).toBeUndefined();
    expect(step.targetZones.every((zone) => !zone.visualCue)).toBe(true);
    expect(validateRoutine(edited)).toEqual([]);
    expect(original.steps[blushIndex].actionCues?.length).toBeGreaterThan(0);
    await screen.findByRole("checkbox", { name: /使用 MiniMax/ });
  });

  it("retains text across remount, aborts the old request and ignores its late result", async () => {
    const session = createInspirationDraftSession();
    let finishOld!: (value: InspirationAnalysis) => void;
    vi.mocked(requestInspirationImport).mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    const props = { activeRoutine: naturalGlowRoutine, draftSession: session, onUseRoutine: vi.fn(), onRoutineSelected: vi.fn() };
    const first = render(<InspirationImportCard {...props} />);
    fireEvent.change(screen.getByLabelText("帖子文字（可选）"), { target: { value: "自然眉，轻拍腮红" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: /使用 MiniMax/ }));
    fireEvent.click(screen.getByRole("button", { name: "识别并生成草稿" }));
    await waitFor(() => expect(requestInspirationImport).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(requestInspirationImport).mock.calls[0][1]!;
    expect(vi.mocked(requestInspirationImport).mock.calls[0][0].useLlm).toBe(true);
    first.unmount();
    expect(signal.aborted).toBe(true);
    render(<InspirationImportCard {...props} />);
    expect(screen.getByLabelText("帖子文字（可选）")).toHaveValue("自然眉，轻拍腮红");
    expect(screen.getByText(/离开页面已停止上次导入/)).toBeVisible();
    expect(await screen.findByRole("checkbox", { name: /使用 MiniMax/ })).not.toBeChecked();
    expect(requestInspirationImport).toHaveBeenCalledTimes(1);
    vi.mocked(requestInspirationImport).mockResolvedValueOnce({ ...analysis, source: { ...analysis.source, title: "新请求的教程" } });
    fireEvent.click(screen.getByRole("button", { name: "识别并生成草稿" }));
    await screen.findByText(/已生成规则安全模板草稿：新请求的教程/);
    await act(async () => { finishOld(analysis); });
    expect(screen.getByText(/已生成规则安全模板草稿：新请求的教程/)).toBeVisible();
    expect(vi.mocked(requestInspirationImport).mock.calls[1][0].useLlm).toBe(false);
  });

  it("restores an edited draft and releases its sources through an explicit clear action", async () => {
    const session = preparedSession();
    const sourceFile = new File(["test"], "妆容截图.png", { type: "image/png" });
    session.update({ screenshots: [sourceFile] });
    const props = { activeRoutine: naturalGlowRoutine, draftSession: session, onUseRoutine: vi.fn(), onRoutineSelected: vi.fn() };
    const first = render(<InspirationImportCard {...props} />);
    openEditor();
    fireEvent.change(screen.getAllByLabelText("指导文字")[0], { target: { value: "先按自己的节奏准备。" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /我已逐步核对/ }));
    const edited = session.getSnapshot().draftRoutine!;
    first.unmount();
    render(<InspirationImportCard {...props} activeRoutine={edited} />);
    openEditor();
    expect(screen.getAllByLabelText("指导文字")[0]).toHaveValue("先按自己的节奏准备。");
    expect(screen.getByRole("checkbox", { name: /我已逐步核对/ })).toBeChecked();
    expect(screen.getByText(/妆容截图.png/)).toBeVisible();
    expect(requestInspirationImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "清空导入草稿" }));
    expect(screen.getByLabelText("帖子文字（可选）")).toHaveValue("");
    expect(session.getSnapshot().screenshots).toEqual([]);
    expect(session.getSnapshot().draftRoutine).toBeUndefined();
    expect(screen.queryByLabelText("妆容草稿生成结果")).not.toBeInTheDocument();
    expect(props.onUseRoutine).toHaveBeenLastCalledWith(naturalGlowRoutine);
    expect(screen.getByLabelText(/公开帖子链接/)).toHaveFocus();
    await screen.findByRole("checkbox", { name: /使用 MiniMax/ });
  });

  it.each(["edit", "empty source", "choose built-in"])("clears the last applied import after %s without replacing another routine", async (action) => {
    const session = preparedSession();
    function Harness() {
      const [routine, setRoutine] = useState<RoutineSpec>(naturalGlowRoutine);
      return <><output aria-label="当前教程">{routine.title}</output><button onClick={() => setRoutine(clearCommuteRoutine)}>选内置教程</button><InspirationImportCard activeRoutine={routine} draftSession={session} onUseRoutine={setRoutine} onRoutineSelected={() => {}} /></>;
    }
    render(<Harness />);
    openEditor();
    fireEvent.click(screen.getByRole("checkbox", { name: /我已逐步核对/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并使用这个教程" }));
    if (action === "edit") fireEvent.change(screen.getAllByLabelText("指导文字")[0], { target: { value: "先按自己的节奏准备。" } });
    if (action === "empty source") fireEvent.change(screen.getByLabelText("帖子文字（可选）"), { target: { value: "" } });
    if (action === "choose built-in") fireEvent.click(screen.getByRole("button", { name: "选内置教程" }));
    fireEvent.click(screen.getByRole("button", { name: "清空导入草稿" }));
    expect(screen.getByLabelText("当前教程")).toHaveTextContent(action === "choose built-in" ? "清透通勤妆" : "自然气色妆");
    expect(session.getSnapshot().appliedRoutine).toBeUndefined();
    await screen.findByRole("checkbox", { name: /使用 MiniMax/ });
  });
});
