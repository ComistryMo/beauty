import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { naturalGlowRoutine } from "../domain/routine";
import { ConversationOverlay } from "./AssistantShell";

class FakeRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  start() { this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
}

afterEach(() => {
  Reflect.deleteProperty(window, "SpeechRecognition");
});

describe("ConversationOverlay", () => {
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
});
