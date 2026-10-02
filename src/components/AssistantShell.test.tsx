import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { naturalGlowRoutine } from "../domain/routine";
import { createInitialSession } from "../state/session";
import { MAX_CALL_COMMAND_LENGTH, type ConversationTurn } from "../domain/conversation";
import { AppTabBar, AssistantHomePanel, CommunityPanel, ConversationOverlay, createHomeMemory, ProductsPanel, type ConversationOverlayProps, type HomeTab } from "./AssistantShell";

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() { FakeRecognition.instances.push(this); }
  start() { this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  FakeRecognition.instances = [];
  Reflect.deleteProperty(window, "SpeechRecognition");
  Reflect.deleteProperty(document, "hidden");
});

function callProps(overrides: Partial<ConversationOverlayProps> = {}): ConversationOverlayProps {
  return {
    routine: naturalGlowRoutine,
    turns: [],
    status: "listening",
    elapsedSeconds: 0,
    muted: false,
    loud: false,
    onToggleMute: vi.fn(),
    onToggleLoud: vi.fn(),
    onHangup: vi.fn(),
    onQuickIntent: vi.fn(),
    onTextCommand: vi.fn(),
    ...overrides
  };
}

describe("AppTabBar", () => {
  it("supports a single tab stop, wrapping arrow navigation, Home and End with panel associations", () => {
    function TabHarness() {
      const [activeTab, setActiveTab] = useState<HomeTab>("assistant");
      return <><AppTabBar activeTab={activeTab} onChange={setActiveTab} /><div id="home-tabpanel" role="tabpanel" aria-labelledby={`home-tab-${activeTab}`} tabIndex={0}>当前页面</div></>;
    }
    render(<TabHarness />);
    const assistant = screen.getByRole("tab", { name: "智能助手" });
    expect(screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0)).toEqual([assistant]);
    assistant.focus();

    fireEvent.keyDown(assistant, { key: "ArrowRight" });
    const products = screen.getByRole("tab", { name: "化妆包" });
    expect(products).toHaveFocus();
    expect(products).toHaveAttribute("aria-selected", "true");
    expect(products).toHaveAttribute("aria-controls", "home-tabpanel");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", products.id);
    fireEvent.keyDown(products, { key: "Home" });
    const looks = screen.getByRole("tab", { name: "妆容选择" });
    expect(looks).toHaveFocus();
    fireEvent.keyDown(looks, { key: "ArrowLeft" });
    const profile = screen.getByRole("tab", { name: "我的" });
    expect(profile).toHaveFocus();
    fireEvent.keyDown(profile, { key: "ArrowRight" });
    expect(looks).toHaveFocus();
    fireEvent.keyDown(looks, { key: "End" });
    expect(profile).toHaveFocus();
    expect(screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0)).toEqual([profile]);
  });
});

describe("ConversationOverlay", () => {
  it("ignores IME and handled Escape events, and contains an actual hangup Escape", () => {
    const props = callProps();
    render(<ConversationOverlay {...props} />);
    const input = screen.getByRole("textbox", { name: "输入一句话给小愈" });
    input.focus();
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handled.preventDefault();
    fireEvent(input, handled);
    expect(props.onHangup).not.toHaveBeenCalled();

    const globalShortcut = vi.fn();
    window.addEventListener("keydown", globalShortcut);
    fireEvent.keyDown(input, { key: "Escape" });
    window.removeEventListener("keydown", globalShortcut);
    expect(props.onHangup).toHaveBeenCalledTimes(1);
    expect(globalShortcut).not.toHaveBeenCalled();
  });

  it("keeps Tab inside the dialog even when focus has moved outside it", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{} as DOMRect] as unknown as DOMRectList);
    render(<><button type="button">外部控件</button><ConversationOverlay {...callProps()} /></>);
    const outside = screen.getByRole("button", { name: "外部控件" });
    const first = screen.getByRole("button", { name: "结束通话" });
    const last = within(screen.getByRole("contentinfo", { name: "通话控制" })).getByRole("button", { name: "挂断" });
    outside.focus();
    fireEvent.keyDown(outside, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
  });

  it("returns focus to the assistant call button when the original entry point was removed", async () => {
    function CallHarness() {
      const [phase, setPhase] = useState<"looks" | "call" | "home">("looks");
      return <>{phase === "looks"
        ? <button key="looks-entry" type="button" onClick={() => setPhase("call")}>从妆容呼叫</button>
        : <button key="assistant-entry" id="assistant-call-trigger" type="button">呼叫美愈</button>}
      {phase === "call" && <ConversationOverlay {...callProps({ onHangup: () => setPhase("home") })} />}</>;
    }
    render(<CallHarness />);
    const original = screen.getByRole("button", { name: "从妆容呼叫" });
    original.focus();
    fireEvent.click(original);
    expect(original).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束通话" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "呼叫美愈" })).toHaveFocus());
  });

  it("keeps new captions visible when the rolling transcript stays at eighty turns", () => {
    const turns: ConversationTurn[] = Array.from({ length: 80 }, (_, index) => ({ id: `turn-${index}`, role: "assistant", text: `步骤提示 ${index}`, at: index }));
    const props = callProps({ turns });
    const view = render(<ConversationOverlay {...props} />);
    const transcript = screen.getByRole("log", { name: "对话字幕" });
    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1200 });
    transcript.scrollTop = 0;
    view.rerender(<ConversationOverlay {...props} turns={[...turns.slice(1), { id: "turn-80", role: "assistant", text: "最新提示", at: 80 }]} />);
    expect(transcript.scrollTop).toBe(1200);
    expect(screen.getByText("最新提示")).toBeVisible();
  });

  it("keeps earlier captions in place until the reader chooses to follow new turns", () => {
    const turns: ConversationTurn[] = [{ id: "first", role: "assistant", text: "先轻轻铺开底妆", at: 0 }];
    const props = callProps({ turns });
    const view = render(<ConversationOverlay {...props} />);
    const transcript = screen.getByRole("log", { name: "对话字幕" });
    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(transcript, "clientHeight", { configurable: true, value: 300 });
    transcript.scrollTop = 300;
    fireEvent.scroll(transcript);
    const updated: ConversationTurn[] = [...turns, { id: "second", role: "assistant", text: "再检查鼻翼", at: 1 }];
    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1400 });
    view.rerender(<ConversationOverlay {...props} turns={updated} />);

    expect(transcript.scrollTop).toBe(300);
    const latest = screen.getByRole("button", { name: "查看最新字幕" });
    expect(transcript).not.toContainElement(latest);
    latest.focus();
    fireEvent.click(latest);
    expect(transcript.scrollTop).toBe(1400);
    expect(transcript).toHaveFocus();
    expect(screen.queryByRole("button", { name: "查看最新字幕" })).not.toBeInTheDocument();

    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1600 });
    view.rerender(<ConversationOverlay {...props} turns={[...updated, { id: "third", role: "assistant", text: "跟上最新一步", at: 2 }]} />);
    expect(transcript.scrollTop).toBe(1600);
  });

  it("continues following when the reader is already near the bottom", () => {
    const turns: ConversationTurn[] = [{ id: "first", role: "assistant", text: "当前步骤", at: 0 }];
    const props = callProps({ turns });
    const view = render(<ConversationOverlay {...props} />);
    const transcript = screen.getByRole("log", { name: "对话字幕" });
    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(transcript, "clientHeight", { configurable: true, value: 300 });
    transcript.scrollTop = 880;
    fireEvent.scroll(transcript);
    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1400 });
    view.rerender(<ConversationOverlay {...props} turns={[...turns, { id: "second", role: "assistant", text: "最新步骤", at: 1 }]} />);
    expect(transcript.scrollTop).toBe(1400);
    expect(screen.queryByRole("button", { name: "查看最新字幕" })).not.toBeInTheDocument();
  });

  it("keeps caption rendering idle while composing and submitting a Chinese command", () => {
    const readCaption = vi.fn(() => "已有步骤提示");
    const turns: ConversationTurn[] = [{ id: "first", role: "assistant", get text() { return readCaption(); }, at: 0 }];
    const props = callProps({ turns });
    const view = render(<ConversationOverlay {...props} />);
    const transcript = screen.getByRole("log", { name: "对话字幕" });
    const initialReads = readCaption.mock.calls.length;
    const input = screen.getByRole("textbox", { name: "输入一句话给小愈" });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "慢" } });
    fireEvent.change(input, { target: { value: "慢一点" } });
    fireEvent.compositionEnd(input);
    view.rerender(<ConversationOverlay {...props} status="speaking" />);
    expect(input).toHaveValue("慢一点");
    expect(props.onTextCommand).not.toHaveBeenCalled();
    fireEvent.submit(input.closest("form")!);
    expect(props.onTextCommand).toHaveBeenCalledWith("慢一点");
    expect(input).toHaveValue("");
    expect(screen.getByRole("log", { name: "对话字幕" })).toBe(transcript);
    expect(readCaption).toHaveBeenCalledTimes(initialReads);
  });

  it("returns focus to the input without scrolling after clicking send", async () => {
    const props = callProps();
    render(<ConversationOverlay {...props} />);
    const input = screen.getByRole("textbox", { name: "输入一句话给小愈" });
    const focusInput = vi.spyOn(input, "focus");
    fireEvent.change(input, { target: { value: "慢一点" } });
    const send = screen.getByRole("button", { name: "发送" });
    send.focus();
    fireEvent.click(send);
    await waitFor(() => expect(input).toHaveFocus());
    expect(focusInput).toHaveBeenCalledWith({ preventScroll: true });
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("enterkeyhint", "send");
    expect(props.onTextCommand).toHaveBeenCalledWith("慢一点");
  });

  it("does not focus a removed input when the sent command closes the call", async () => {
    function ClosingCall() {
      const [open, setOpen] = useState(true);
      return <><button id="assistant-call-trigger" type="button">呼叫美愈</button>{open && <ConversationOverlay {...callProps({ onTextCommand: () => setOpen(false) })} />}</>;
    }
    render(<ClosingCall />);
    const input = screen.getByRole("textbox", { name: "输入一句话给小愈" });
    const focusInput = vi.spyOn(input, "focus");
    fireEvent.change(input, { target: { value: "挂断" } });
    screen.getByRole("button", { name: "发送" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "呼叫美愈" })).toHaveFocus());
    expect(input).not.toBeInTheDocument();
    expect(focusInput).not.toHaveBeenCalled();
  });

  it("keeps a full over-limit draft for editing and rejects form submission without truncating", () => {
    const draft = { text: "" };
    const props = callProps({ commandDraft: draft });
    render(<ConversationOverlay {...props} />);
    const input = screen.getByRole("textbox", { name: "输入一句话给小愈" });
    const longCommand = `下一步${"请先等待".repeat(MAX_CALL_COMMAND_LENGTH)}`;
    fireEvent.change(input, { target: { value: longCommand } });
    expect(input).toHaveValue(longCommand);
    expect(draft.text).toBe(longCommand);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(new RegExp(`最多 ${MAX_CALL_COMMAND_LENGTH} 字.*尚未发送`));
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    fireEvent.submit(input.closest("form")!);
    expect(props.onTextCommand).not.toHaveBeenCalled();
    expect(input).toHaveValue(longCommand);
    expect(draft.text).toBe(longCommand);

    const accepted = "字".repeat(MAX_CALL_COMMAND_LENGTH);
    fireEvent.change(input, { target: { value: accepted } });
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(/尚未发送/)).not.toBeInTheDocument();
    fireEvent.submit(input.closest("form")!);
    expect(props.onTextCommand).toHaveBeenCalledWith(accepted);
    expect(draft.text).toBe("");
  });

  it("preserves draft memory across mirror round trips without rerendering the owning component while typing", () => {
    const draft = { text: "" };
    const parentRender = vi.fn();
    function DraftCall() {
      parentRender();
      const [expanded, setExpanded] = useState(true);
      return expanded
        ? <ConversationOverlay {...callProps({ cameraMode: true, commandDraft: draft, onBackToCamera: () => setExpanded(false) })} />
        : <button type="button" onClick={() => setExpanded(true)}>返回通话</button>;
    }
    const view = render(<DraftCall />);
    const initialRenders = parentRender.mock.calls.length;
    fireEvent.change(screen.getByRole("textbox", { name: "输入一句话给小愈" }), { target: { value: "请先保留未发的问题" } });
    expect(parentRender).toHaveBeenCalledTimes(initialRenders);
    expect(draft.text).toBe("请先保留未发的问题");
    fireEvent.click(screen.getByRole("button", { name: "返回镜面" }));
    fireEvent.click(screen.getByRole("button", { name: "返回通话" }));
    expect(screen.getByRole("textbox", { name: "输入一句话给小愈" })).toHaveValue("请先保留未发的问题");
    view.unmount();

    // The owning call session explicitly clears memory on hangup/new call.
    draft.text = "";
    render(<ConversationOverlay {...callProps({ commandDraft: draft })} />);
    expect(screen.getByRole("textbox", { name: "输入一句话给小愈" })).toHaveValue("");
  });

  it("ticks only the visible call clock and catches up after visibility and page lifecycle changes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-26T08:00:00Z"));
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    const readCaption = vi.fn(() => "保持当前字幕");
    const turns: ConversationTurn[] = [{ id: "first", role: "assistant", get text() { return readCaption(); }, at: 0 }];
    const view = render(<ConversationOverlay {...callProps({ turns, startedAt: Date.now() - 61_000, elapsedSeconds: undefined })} />);
    const timer = screen.getByRole("timer", { name: "通话时长" });
    const initialReads = readCaption.mock.calls.length;
    expect(timer).toHaveTextContent("01:01");
    expect(timer).toHaveAttribute("aria-live", "off");
    act(() => vi.advanceTimersByTime(1000));
    expect(timer).toHaveTextContent("01:02");
    expect(readCaption).toHaveBeenCalledTimes(initialReads);

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    fireEvent(document, new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(10_000));
    expect(timer).toHaveTextContent("01:02");
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    fireEvent(document, new Event("visibilitychange"));
    expect(timer).toHaveTextContent("01:12");

    fireEvent(window, new Event("pagehide"));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(3000));
    expect(timer).toHaveTextContent("01:12");
    fireEvent(window, new Event("pageshow"));
    expect(timer).toHaveTextContent("01:15");
    expect(readCaption).toHaveBeenCalledTimes(initialReads);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("supports a supplied elapsed time without starting a timer", () => {
    vi.useFakeTimers();
    const startInterval = vi.spyOn(window, "setInterval");
    const props = callProps({ elapsedSeconds: 65 });
    const view = render(<ConversationOverlay {...props} />);
    expect(screen.getByRole("timer", { name: "通话时长" })).toHaveTextContent("01:05");
    expect(startInterval).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByRole("timer", { name: "通话时长" })).toHaveTextContent("01:05");
    view.rerender(<ConversationOverlay {...props} elapsedSeconds={70} />);
    expect(screen.getByRole("timer", { name: "通话时长" })).toHaveTextContent("01:10");
  });

  it("names the output playback control separately from microphone input", () => {
    const props = callProps();
    const view = render(<ConversationOverlay {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭播报" }));
    expect(props.onToggleMute).toHaveBeenCalledTimes(1);
    view.rerender(<ConversationOverlay {...props} muted status="muted" />);
    expect(screen.getByRole("button", { name: "开启播报" })).toBeVisible();
    expect(screen.getByText("播报已关闭，字幕仍可见")).toBeVisible();
    expect(screen.getByRole("button", { name: "开始说话" })).toBeVisible();
  });

  it.each(["visibilitychange", "pagehide"])("stops recognition on %s and discards synchronous and late results without auto-restarting", (lifecycleEvent) => {
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    const props = callProps();
    render(<ConversationOverlay {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "开始说话" }));
    const recognition = FakeRecognition.instances[0];
    const result = { resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "下一步" } }] };
    const lateResult = recognition.onresult;
    const stop = vi.spyOn(recognition, "stop").mockImplementation(() => {
      lateResult?.(result);
      recognition.onend?.();
    });
    if (lifecycleEvent === "visibilitychange") {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      fireEvent(document, new Event("visibilitychange"));
    } else {
      fireEvent(window, new Event("pagehide"));
    }
    expect(stop).toHaveBeenCalledTimes(1);
    lateResult?.(result);
    expect(props.onTextCommand).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "开始说话" })).toHaveAttribute("aria-pressed", "false");

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    fireEvent(document, new Event("visibilitychange"));
    lateResult?.(result);
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(props.onTextCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开始说话" }));
    expect(FakeRecognition.instances).toHaveLength(2);
    FakeRecognition.instances[1].onresult?.(result);
    expect(props.onTextCommand).toHaveBeenCalledWith("下一步");
  });

  it("interrupts assistant playback before starting browser voice input", () => {
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: FakeRecognition
    });
    const interrupt = vi.fn();
    render(
      <ConversationOverlay
        routine={naturalGlowRoutine}
        turns={[]}
        status="speaking"
        elapsedSeconds={3}
        muted={false}
        loud={false}
        onToggleMute={vi.fn()}
        onToggleLoud={vi.fn()}
        onHangup={vi.fn()}
        onQuickIntent={vi.fn()}
        onTextCommand={vi.fn()}
        onInterruptSpeech={interrupt}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "开始说话" }));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "停止聆听" })).toBeVisible();
  });

  it("offers cancellation while the browser is still starting speech input", () => {
    const start = vi.spyOn(FakeRecognition.prototype, "start").mockImplementation(() => {});
    const abort = vi.spyOn(FakeRecognition.prototype, "abort");
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    const props = callProps({ onInterruptSpeech: vi.fn() });
    render(<ConversationOverlay {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "开始说话" }));
    const cancel = screen.getByRole("button", { name: "取消语音输入" });
    expect(cancel).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/正在等待浏览器启动语音输入/)).toBeVisible();
    fireEvent.click(cancel);
    expect(start).toHaveBeenCalledOnce();
    expect(abort).toHaveBeenCalledOnce();
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(props.onInterruptSpeech).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "开始说话" })).toHaveAttribute("aria-pressed", "false");

    const recognition = FakeRecognition.instances[0];
    act(() => {
      recognition.onstart?.();
      recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "下一步" } }] });
      recognition.onerror?.({ error: "network" });
      recognition.onend?.();
    });
    expect(props.onTextCommand).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "开始说话" })).toBeVisible();
  });

  it.each(["visibilitychange", "pagehide", "unmount"])("cancels pending speech input on %s before late callbacks can act", (lifecycleEvent) => {
    vi.spyOn(FakeRecognition.prototype, "start").mockImplementation(() => {});
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    const props = callProps();
    const view = render(<ConversationOverlay {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "开始说话" }));
    const recognition = FakeRecognition.instances[0];
    const abort = vi.spyOn(recognition, "abort").mockImplementation(() => {
      recognition.onstart?.();
      recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "下一步" } }] });
      recognition.onend?.();
    });
    if (lifecycleEvent === "unmount") view.unmount();
    else if (lifecycleEvent === "visibilitychange") {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      fireEvent(document, new Event("visibilitychange"));
    } else fireEvent(window, new Event("pagehide"));
    expect(abort).toHaveBeenCalledOnce();
    expect(props.onTextCommand).not.toHaveBeenCalled();
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("submits one voice result only after the recognizer has stopped", () => {
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    const props = callProps();
    render(<ConversationOverlay {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "开始说话" }));
    const recognition = FakeRecognition.instances[0];
    const abort = vi.spyOn(recognition, "abort");
    const result = recognition.onresult;
    act(() => {
      result?.({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "下一步" } }] });
      result?.({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "下一步" } }] });
    });
    expect(abort).toHaveBeenCalledOnce();
    expect(props.onTextCommand).toHaveBeenCalledExactlyOnceWith("下一步");
    expect(screen.getByRole("button", { name: "开始说话" })).toBeVisible();
  });

  it("labels the last-step action as completing the tutorial without changing the intent contract", () => {
    const onQuickIntent = vi.fn();
    render(
      <ConversationOverlay
        routine={naturalGlowRoutine}
        turns={[]}
        status="listening"
        elapsedSeconds={8}
        muted={false}
        loud={false}
        atLastStep
        onToggleMute={vi.fn()}
        onToggleLoud={vi.fn()}
        onHangup={vi.fn()}
        onQuickIntent={onQuickIntent}
        onTextCommand={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "完成教程" }));
    expect(onQuickIntent).toHaveBeenCalledWith("next_step");
    expect(screen.queryByRole("button", { name: "下一步" })).not.toBeInTheDocument();
    expect(screen.getByText("等待你的指令")).toBeVisible();
    expect(screen.getByText("LAB · 内容草稿")).toBeVisible();
    expect(screen.getByRole("log", { name: "对话字幕" })).toHaveAttribute("tabindex", "0");
  });
});

describe("AssistantHomePanel", () => {
  it("uses the product name consistently and explains the MiniMax text boundary beside its selector", () => {
    const state = createInitialSession();
    state.speechProvider = "minimax";
    render(
      <AssistantHomePanel
        routine={naturalGlowRoutine}
        routines={[naturalGlowRoutine]}
        state={state}
        onCall={vi.fn()}
        onSelectRoutine={vi.fn()}
        onTts={vi.fn()}
        onRate={vi.fn()}
        onSpeechProvider={vi.fn()}
        aiProviderAvailable
        onPersona={vi.fn()}
        onFontScale={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { level: 1, name: /美愈/ })).toBeVisible();
    expect(screen.getByRole("img", { name: "美愈 AI 形象" })).toHaveAttribute("src", "/assets/meiyu/ai-avatar.png");
    expect(screen.getByRole("img", { name: "美愈 AI 形象" })).toHaveAttribute("fetchpriority", "high");
    expect(screen.getByRole("img", { name: "美愈 AI 形象" }).closest("picture")?.querySelector("source")).toHaveAttribute("srcset", "/assets/meiyu/ai-avatar.webp");
    expect(screen.queryByText(/BeautyBridge/)).not.toBeInTheDocument();
    expect(screen.getByText(/无需先开相机/)).toBeVisible();
    expect(screen.getByText(/镜面由你开启，画面仅在本机处理/)).toBeVisible();
    expect(screen.getByText(/当前妆容.*LAB · 内容草稿/)).toBeVisible();
    fireEvent.click(screen.getByText("教程与语音设置").closest("summary")!);
    expect(screen.getByText(/只有动态或导入教程才会发送当前步骤文字生成语音/)).toBeVisible();
    expect(screen.getByText(/不发送图片、链接或人脸数据/)).toBeVisible();
  });

  it("connects the demo cover controls to the existing call, persona and accessibility actions", () => {
    const onCall = vi.fn();
    const onPersona = vi.fn();
    const onFontScale = vi.fn();
    const onToggleLoud = vi.fn();
    render(<AssistantHomePanel routine={naturalGlowRoutine} routines={[naturalGlowRoutine]} state={createInitialSession()} onCall={onCall} onSelectRoutine={vi.fn()} onTts={vi.fn()} onRate={vi.fn()} onPersona={onPersona} onFontScale={onFontScale} loud onToggleLoud={onToggleLoud} />);

    fireEvent.click(screen.getByRole("button", { name: "呼叫美愈" }));
    fireEvent.click(screen.getByRole("button", { name: "简洁教练" }));
    fireEvent.click(screen.getByRole("button", { name: "大字 关" }));
    fireEvent.click(screen.getByRole("button", { name: "大音量 开" }));

    expect(onCall).toHaveBeenCalledTimes(1);
    expect(onPersona).toHaveBeenCalledWith("concise");
    expect(onFontScale).toHaveBeenCalledWith("large");
    expect(onToggleLoud).toHaveBeenCalledTimes(1);
  });
});

describe("prototype data boundaries", () => {
  it("derives draft and approved labels from the full step review state", () => {
    const approved = structuredClone(naturalGlowRoutine);
    approved.id = "approved-routine";
    approved.title = "已审核测试教程";
    approved.expertReview.status = "approved";
    for (const step of approved.steps) step.expertReview.status = "approved";

    render(
      <AssistantHomePanel
        routine={approved}
        routines={[approved, naturalGlowRoutine]}
        state={createInitialSession()}
        onCall={vi.fn()}
        onSelectRoutine={vi.fn()}
        onTts={vi.fn()}
        onRate={vi.fn()}
        onPersona={vi.fn()}
        onFontScale={vi.fn()}
      />
    );

    expect(screen.getByText(/当前妆容.*已审核测试教程.*专家已审核/)).toBeVisible();
    fireEvent.click(screen.getByText("教程与语音设置").closest("summary")!);
    expect(within(screen.getByRole("button", { name: /已审核测试教程/ })).getByText("专家已审核")).toBeVisible();
    expect(screen.getByText("LAB · 内容草稿")).toBeVisible();
  });

  it("marks every seeded community card as a fictional demo", () => {
    render(<CommunityPanel />);

    expect(screen.getByText(/种子内容均为虚构示例/)).toBeVisible();
    expect(screen.getAllByText("虚构演示示例")).toHaveLength(4);
    expect(screen.getAllByText("非真实用户")).toHaveLength(4);
  });

  it("starts the makeup bag empty and only records an item the user adds", () => {
    render(<ProductsPanel />);

    expect(screen.getByText("本次尚未记录手边产品")).toBeVisible();
    expect(screen.getByText(/原型没有读取你的账号、相册或购物记录/)).toBeVisible();
    expect(screen.getByText("0 件")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加手边产品" }));
    fireEvent.change(screen.getByLabelText("产品名称"), { target: { value: "我的润色唇膏" } });
    screen.getByRole("button", { name: "加入化妆包" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "加入化妆包" }));

    expect(screen.getByText("我的润色唇膏")).toBeVisible();
    expect(screen.getByText("本次已记录 1 件手边产品")).toBeVisible();
    expect(screen.getByRole("button", { name: "＋ 添加手边产品" })).toHaveFocus();
  });

  it("keeps community actions and products in the owning app session when panels remount", () => {
    function SessionHarness() {
      const [memory, setMemory] = useState(createHomeMemory);
      const [panel, setPanel] = useState<"community" | "products">("community");
      return <><button type="button" onClick={() => setPanel((current) => current === "community" ? "products" : "community")}>切换测试页面</button>{panel === "community"
        ? <CommunityPanel session={memory.community} onSessionChange={(community) => setMemory((current) => ({ ...current, community }))} />
        : <ProductsPanel session={memory.products} onSessionChange={(products) => setMemory((current) => ({ ...current, products }))} />}</>;
    }
    render(<SessionHarness />);

    fireEvent.click(screen.getAllByRole("button", { name: "♡ 鼓励" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "＋ 分享今天的进步" }));
    fireEvent.change(screen.getByLabelText("写下今天的小进步"), { target: { value: "今天完成了自己的第一套妆容" } });
    screen.getByRole("button", { name: "发布到本机预览" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "发布到本机预览" }));
    expect(screen.getByRole("button", { name: "＋ 分享今天的进步" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "切换测试页面" }));
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加手边产品" }));
    fireEvent.change(screen.getByLabelText("产品名称"), { target: { value: "我的口红" } });
    fireEvent.click(screen.getByRole("button", { name: "加入化妆包" }));
    fireEvent.click(screen.getByRole("button", { name: "切换测试页面" }));

    expect(screen.getByText("今天完成了自己的第一套妆容")).toBeVisible();
    expect(screen.getByRole("button", { name: "♥ 已鼓励" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "切换测试页面" }));
    expect(screen.getByText("我的口红")).toBeVisible();
    expect(screen.getByText("1 件")).toBeVisible();
  });
});

describe("product name Chinese composition", () => {
  function setupProductName() {
    render(<ProductsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加手边产品" }));
    const input = screen.getByRole("textbox", { name: "产品名称" });
    fireEvent.change(input, { target: { value: "润色唇膏" } });
    input.focus();
    return { input, form: input.closest("form")! };
  }

  function expectUnadded(input: HTMLElement) {
    expect(input).toHaveValue("润色唇膏");
    expect(input).toBeInTheDocument();
    expect(screen.getByText("0 件")).toBeVisible();
    expect(screen.queryByRole("region", { name: "我的产品列表" })).not.toBeInTheDocument();
  }

  it("keeps the product draft through active composition and its confirming Enter, then adds once on a new Enter", () => {
    const { input, form } = setupProductName();
    fireEvent.compositionStart(input);
    fireEvent.submit(form);
    expectUnadded(input);

    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    fireEvent.compositionEnd(input, { data: "润色唇膏" });
    fireEvent.submit(form);
    expectUnadded(input);

    fireEvent.keyUp(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    fireEvent.submit(form);
    expect(screen.getByText("1 件")).toBeVisible();
    expect(screen.getByRole("region", { name: "我的产品列表" }).querySelectorAll("article")).toHaveLength(1);
    expect(screen.getByText("润色唇膏")).toBeVisible();
  });

  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 }
  ])("blocks native candidate metadata and a held Enter without requiring compositionstart: %j", (metadata) => {
    const { input, form } = setupProductName();
    fireEvent.keyDown(input, { key: "Enter", ...metadata });
    fireEvent.submit(form);
    expectUnadded(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, repeat: true });
    fireEvent.submit(form);
    expectUnadded(input);
  });

  it("allows the explicit add button after composition commits and focus leaves before keyup", () => {
    const { input } = setupProductName();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    fireEvent.compositionEnd(input, { data: "润色唇膏" });
    const add = screen.getByRole("button", { name: "加入化妆包" });
    add.focus();
    fireEvent.click(add);
    expect(screen.getByText("1 件")).toBeVisible();
    expect(screen.getByText("润色唇膏")).toBeVisible();
    expect(screen.getByRole("button", { name: "＋ 添加手边产品" })).toHaveFocus();
  });
});
