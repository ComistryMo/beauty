import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { allRoutines, naturalGlowRoutine } from "../domain/routine";
import { createInitialSession } from "../state/session";
import { ConsentScreen, GuidePanel, ReviewPanel, RoutineIntroPanel } from "./Screens";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function introProps(overrides: Partial<ComponentProps<typeof RoutineIntroPanel>> = {}): ComponentProps<typeof RoutineIntroPanel> {
  return {
    routine: naturalGlowRoutine,
    mode: "camera",
    state: { ...createInitialSession(), mode: "camera" },
    speechStatus: { supported: false, localChineseVoice: false, voiceOptions: [], speaking: false, paused: false },
    cloudSpeechStatus: { configLoaded: true, dynamicAvailable: false, fixedAssetCount: 0, loading: false, speaking: false, paused: false },
    aiProviderAvailable: false,
    availableAiPersonas: [],
    onStart: vi.fn(),
    onExit: vi.fn(),
    onTts: vi.fn(),
    onRate: vi.fn(),
    onSpeechProvider: vi.fn(),
    onSpeechPersona: vi.fn(),
    onVoice: vi.fn(),
    onGesture: vi.fn(),
    onFontScale: vi.fn(),
    ...overrides
  };
}

describe("RoutineIntroPanel", () => {
  it.each(["face_only", "conserve", "static"] as const)("disables the palm gesture at %s quality while keeping manual start available", async (qualityLevel) => {
    const props = introProps({ state: { ...createInitialSession(), mode: "camera", qualityLevel, gestureEnabled: true } });
    render(<RoutineIntroPanel {...props} />);
    const gesture = screen.getByRole("checkbox", { name: /张掌进入下一步/ });
    expect(gesture).toBeDisabled();
    expect(gesture).not.toBeChecked();
    expect(gesture).toHaveAccessibleDescription(/已关闭免触控.*按钮始终可用/);
    await userEvent.click(gesture);
    expect(props.onGesture).not.toHaveBeenCalled();
    const start = screen.getByRole("button", { name: "开始六步教程" });
    expect(start).toBeEnabled();
    await userEvent.click(start);
    expect(props.onStart).toHaveBeenCalledTimes(1);
  });

  it("keeps palm gestures unavailable without a camera even at preferred quality", async () => {
    const props = introProps({ mode: "fallback", state: { ...createInitialSession(), gestureEnabled: true } });
    render(<RoutineIntroPanel {...props} />);
    const gesture = screen.getByRole("checkbox", { name: /张掌进入下一步/ });
    expect(gesture).toBeDisabled();
    expect(gesture).not.toBeChecked();
    expect(gesture).toHaveAccessibleDescription(/无相机模式已关闭免触控.*按钮始终可用/);
    await userEvent.click(gesture);
    expect(props.onGesture).not.toHaveBeenCalled();
  });

  it("allows palm gestures to be enabled and disabled at preferred camera quality", async () => {
    const props = introProps();
    const view = render(<RoutineIntroPanel {...props} />);
    const gesture = screen.getByRole("checkbox", { name: /张掌进入下一步/ });
    expect(gesture).toBeEnabled();
    expect(gesture).not.toBeChecked();
    await userEvent.click(gesture);
    expect(props.onGesture).toHaveBeenLastCalledWith(true);
    view.rerender(<RoutineIntroPanel {...props} state={{ ...props.state, gestureEnabled: true }} />);
    expect(gesture).toBeChecked();
    await userEvent.click(gesture);
    expect(props.onGesture).toHaveBeenLastCalledWith(false);
    expect(props.onGesture).toHaveBeenCalledTimes(2);
  });
});

describe("GuidePanel", () => {
  it("shows textual status for each detected target zone without relying on color", () => {
    const step = naturalGlowRoutine.steps.find((candidate) => candidate.id === "brow")!;
    const { container } = render(
      <GuidePanel
        routine={naturalGlowRoutine}
        step={step}
        currentStepIndex={2}
        paused={false}
        guidance={{
          activeZoneIds: ["brow-user-left"],
          observedZoneIds: ["brow-user-right"],
          message: "手已接近建议区域，请按自己的节奏操作。"
        }}
        guidanceAnnouncement=""
        mode="camera"
        ttsEnabled={false}
        speechAvailable={false}
        gestureEnabled={false}
        gestureAvailable={false}
        onPrevious={vi.fn()}
        onNext={vi.fn()}
        onPause={vi.fn()}
        onReplay={vi.fn()}
        onStopSpeech={vi.fn()}
        onGesture={vi.fn()}
        onExit={vi.fn()}
      />
    );

    const checklist = container.querySelector(".target-zone-checklist")!;
    expect(checklist).toBeTruthy();
    expect(screen.getByText("1/2 已观察")).toBeVisible();
    expect(checklist.querySelector('[data-state="active"]')).toHaveTextContent("左眉建议区域");
    expect(checklist.querySelector('[data-state="done"]')).toHaveTextContent("右眉建议区域");
    expect(checklist).toHaveTextContent("手在建议区域");
    expect(checklist).toHaveTextContent("已观察到操作");
    expect(checklist).toHaveTextContent("位置框和状态都是辅助建议，不评分");
  });

  it("does not add an empty target checklist to manual-only steps", () => {
    const step = naturalGlowRoutine.steps[0];
    const { container } = render(
      <GuidePanel
        routine={naturalGlowRoutine}
        step={step}
        currentStepIndex={0}
        paused={false}
        guidance={{ activeZoneIds: [], observedZoneIds: [], message: "" }}
        guidanceAnnouncement=""
        mode="fallback"
        ttsEnabled={false}
        speechAvailable={false}
        gestureEnabled={false}
        gestureAvailable={false}
        onPrevious={vi.fn()}
        onNext={vi.fn()}
        onPause={vi.fn()}
        onReplay={vi.fn()}
        onStopSpeech={vi.fn()}
        onGesture={vi.fn()}
        onExit={vi.fn()}
      />
    );

    expect(container.querySelector(".target-zone-checklist")).toBeNull();
    const complete = screen.getByRole("button", { name: "准备好了" });
    const fallbackNotice = screen.getByText(/无相机模式：按文字和位置图跟做/);
    expect(fallbackNotice.compareDocumentPosition(complete) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("更多控制").closest("details")).not.toHaveAttribute("open");
  });

  it("offers an explicit camera choice for target steps and keeps the completion action after feedback", () => {
    const step = naturalGlowRoutine.steps.find((candidate) => candidate.id === "brow")!;
    const onOpenCamera = vi.fn();
    render(
      <GuidePanel
        routine={naturalGlowRoutine}
        step={step}
        currentStepIndex={2}
        paused={false}
        guidance={{ activeZoneIds: [], observedZoneIds: [], message: "" }}
        guidanceAnnouncement=""
        mode="fallback"
        ttsEnabled={false}
        speechAvailable={false}
        gestureEnabled={false}
        gestureAvailable={false}
        onPrevious={vi.fn()}
        onNext={vi.fn()}
        onPause={vi.fn()}
        onReplay={vi.fn()}
        onStopSpeech={vi.fn()}
        onGesture={vi.fn()}
        onOpenCamera={onOpenCamera}
        onExit={vi.fn()}
      />
    );

    const feedback = screen.getByText(/无相机模式：按文字和位置图跟做/);
    const complete = screen.getByRole("button", { name: step.completionText });
    expect(feedback.compareDocumentPosition(complete) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "开启镜面辅助" }));
    expect(onOpenCamera).toHaveBeenCalledTimes(1);
  });

  it("lets camera users close the mirror without exiting the tutorial", () => {
    const onCloseCamera = vi.fn();
    render(
      <GuidePanel
        routine={naturalGlowRoutine}
        step={naturalGlowRoutine.steps[1]}
        currentStepIndex={1}
        paused={false}
        guidance={{ activeZoneIds: [], observedZoneIds: [], message: "光线合适。" }}
        guidanceAnnouncement=""
        mode="camera"
        ttsEnabled={false}
        speechAvailable={false}
        gestureEnabled={false}
        gestureAvailable={false}
        onPrevious={vi.fn()}
        onNext={vi.fn()}
        onPause={vi.fn()}
        onReplay={vi.fn()}
        onStopSpeech={vi.fn()}
        onGesture={vi.fn()}
        onCloseCamera={onCloseCamera}
        onExit={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "关闭镜面，继续教程" }));
    expect(onCloseCamera).toHaveBeenCalledTimes(1);
  });

  it("keeps the start action before expandable overview and accessibility settings", () => {
    const { container } = render(
      <RoutineIntroPanel
        routine={naturalGlowRoutine}
        mode="fallback"
        state={createInitialSession()}
        speechStatus={{
          supported: false,
          localChineseVoice: false,
          voiceOptions: [],
          speaking: false,
          paused: false
        }}
        cloudSpeechStatus={{
          configLoaded: true,
          dynamicAvailable: false,
          fixedAssetCount: 0,
          loading: false,
          speaking: false,
          paused: false
        }}
        aiProviderAvailable={false}
        availableAiPersonas={[]}
        onStart={vi.fn()}
        onExit={vi.fn()}
        onTts={vi.fn()}
        onRate={vi.fn()}
        onSpeechProvider={vi.fn()}
        onSpeechPersona={vi.fn()}
        onVoice={vi.fn()}
        onGesture={vi.fn()}
        onFontScale={vi.fn()}
      />
    );

    const start = screen.getByRole("button", { name: "开始六步教程" });
    const safetySummary = screen.getByRole("list", { name: "开始前必须知道的安全提示" });
    const hygiene = safetySummary.querySelector("li")!;
    const detailSummaries = container.querySelectorAll<HTMLDetailsElement>(".intro-details");
    expect(detailSummaries).toHaveLength(2);
    expect(safetySummary).toHaveTextContent("不共用眼唇用品");
    expect(safetySummary).toHaveTextContent("出现刺痛、明显红肿或其他不适");
    expect(hygiene.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start.compareDocumentPosition(detailSummaries[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("物品、完整步骤与安全提示")).toBeVisible();
    expect(screen.getByText("辅助设置（语音、手势与字号）")).toBeVisible();

    fireEvent.click(screen.getByText("辅助设置（语音、手势与字号）"));
    expect(detailSummaries[1].open).toBe(false);
  });
});

describe("ConsentScreen", () => {
  it("loads import tools only on demand and retains input when their details are collapsed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, intelligentAnalysis: { available: false } })));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConsentScreen
      onCamera={vi.fn()} onFallback={vi.fn()} onFontScale={vi.fn()} fontScale="standard"
      cameraCapability={{ available: true, code: "AVAILABLE", message: "可申请摄像头。", visionAvailable: true, missingVisionFeatures: [] }}
      activeRoutine={naturalGlowRoutine} onUseRoutine={vi.fn()}
    />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/帖子文字/)).not.toBeInTheDocument();
    const details = screen.getByText("灵感导入", { exact: true }).closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const input = await screen.findByLabelText(/帖子文字/);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.change(input, { target: { value: "轻薄底妆，保留我的草稿" } });
    details.open = false;
    fireEvent(details, new Event("toggle"));
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(await screen.findByLabelText(/帖子文字/)).toHaveValue("轻薄底妆，保留我的草稿");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("connects all six Meiyu look cards to the real routine without opening a camera or starting a call", () => {
    const onUseRoutine = vi.fn();
    const onCamera = vi.fn();
    const onCallAssistant = vi.fn();
    render(<ConsentScreen
      onCamera={onCamera}
      onFallback={vi.fn()}
      onFontScale={vi.fn()}
      fontScale="standard"
      cameraCapability={{ available: true, code: "AVAILABLE", message: "可申请摄像头。", visionAvailable: true, missingVisionFeatures: [] }}
      activeRoutine={naturalGlowRoutine}
      onUseRoutine={onUseRoutine}
      onCallAssistant={onCallAssistant}
    />);

    expect(screen.getByRole("heading", { name: "今日妆容" })).toBeVisible();
    allRoutines.forEach((routine) => {
      const card = screen.getByRole("button", { name: new RegExp(routine.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
      expect(card).toHaveTextContent(`${routine.steps.length} 步`);
      fireEvent.click(card);
      expect(onUseRoutine).toHaveBeenLastCalledWith(routine);
    });
    expect(onCamera).not.toHaveBeenCalled();
    expect(onCallAssistant).not.toHaveBeenCalled();
    expect(screen.getByText("灵感导入").closest("details")).not.toHaveAttribute("open");
  });

  it("starts with the assistant without requesting camera access", () => {
    const onCallAssistant = vi.fn();
    const onCamera = vi.fn();
    render(
      <ConsentScreen
        onCamera={onCamera}
        onFallback={vi.fn()}
        onFontScale={vi.fn()}
        fontScale="standard"
        cameraCapability={{
          available: true,
          code: "AVAILABLE",
          message: "可申请摄像头。",
          visionAvailable: true,
          missingVisionFeatures: []
        }}
        activeRoutine={naturalGlowRoutine}
        onUseRoutine={vi.fn()}
        onCallAssistant={onCallAssistant}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "开始陪我化妆" }));
    expect(onCallAssistant).toHaveBeenCalledWith(naturalGlowRoutine);
    expect(onCamera).not.toHaveBeenCalled();
    const privacy = screen.getByRole("list", { name: "摄像头隐私摘要" });
    const mirror = screen.getByRole("button", { name: "可选：同意并开启实时镜面" });
    expect(privacy.compareDocumentPosition(mirror) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mirror).toBeVisible();
    expect(screen.getByRole("button", { name: "不用摄像头，直接看完整教程" })).toBeVisible();
  });
});

describe("ReviewPanel", () => {
  const renderReview = (mode: "camera" | "fallback") => render(
    <ReviewPanel
      routine={naturalGlowRoutine}
      mode={mode}
      comfort="yes"
      ttsEnabled={false}
      speechAvailable={false}
      onComfortChange={vi.fn()}
      onReplay={vi.fn()}
      onStopSpeech={vi.fn()}
      onBack={vi.fn()}
      onComplete={vi.fn()}
      onExit={vi.fn()}
    />
  );

  it("uses a no-camera completion label and keeps secondary review content collapsed", () => {
    renderReview("fallback");
    expect(screen.getByRole("button", { name: "完成教程" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "完成并关闭镜面" })).not.toBeInTheDocument();
    expect(screen.getByText("查看步骤摘要与语音控制").closest("details")).not.toHaveAttribute("open");
  });

  it("uses a mirror-specific completion label in camera mode", () => {
    renderReview("camera");
    expect(screen.getByRole("button", { name: "完成并关闭镜面" })).toBeVisible();
  });
});
