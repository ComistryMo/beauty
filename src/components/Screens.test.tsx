import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { naturalGlowRoutine } from "../domain/routine";
import { GuidePanel } from "./Screens";

afterEach(() => cleanup());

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
  });
});
