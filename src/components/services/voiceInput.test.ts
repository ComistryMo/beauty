import { describe, expect, it, vi } from "vitest";
import { VoiceInputService, type VoiceInputState } from "./voiceInput";

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = true;
  interimResults = true;
  maxAlternatives = 0;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  start = vi.fn(() => this.onstart?.());
  stop = vi.fn(() => this.onend?.());
  abort = vi.fn(() => this.onend?.());

  constructor() {
    FakeRecognition.instances.push(this);
  }
}

function fakeWindow() {
  return { webkitSpeechRecognition: FakeRecognition } as unknown as Window;
}

describe("VoiceInputService", () => {
  it("uses the optional browser recognizer and emits final Chinese text", () => {
    FakeRecognition.instances = [];
    const transcripts: string[] = [];
    const states: VoiceInputState[] = [];
    const service = new VoiceInputService((text) => transcripts.push(text), (state) => states.push(state), fakeWindow());

    expect(service.currentState).toMatchObject({ supported: true, phase: "idle" });
    expect(service.start()).toBe(true);
    const recognition = FakeRecognition.instances[0];
    expect(recognition.lang).toBe("zh-CN");
    expect(service.listening).toBe(true);
    recognition.onresult?.({
      resultIndex: 0,
      results: [
        { isFinal: false, length: 1, 0: { transcript: "打开" } },
        { isFinal: true, length: 1, 0: { transcript: "打开摄像头" } }
      ]
    });
    expect(transcripts).toEqual(["打开摄像头"]);
    recognition.onend?.();
    expect(service.currentState.phase).toBe("idle");
    expect(states.some((state) => state.phase === "listening")).toBe(true);
    service.dispose();
  });

  it("fails closed when recognition is unavailable or permission is denied", () => {
    const states: VoiceInputState[] = [];
    const unsupported = new VoiceInputService(vi.fn(), (state) => states.push(state), {} as Window);
    expect(unsupported.start()).toBe(false);
    expect(unsupported.currentState.phase).toBe("unsupported");

    FakeRecognition.instances = [];
    const denied = new VoiceInputService(vi.fn(), (state) => states.push(state), fakeWindow());
    expect(denied.start()).toBe(true);
    const recognition = FakeRecognition.instances[0];
    recognition.onerror?.({ error: "not-allowed" });
    expect(denied.currentState).toMatchObject({ phase: "error", error: expect.stringContaining("没有允许") });
    denied.dispose();
    unsupported.dispose();
  });

  it("stops without leaving a recognizer running", () => {
    FakeRecognition.instances = [];
    const service = new VoiceInputService(vi.fn(), undefined, fakeWindow());
    service.start();
    const recognition = FakeRecognition.instances[0];
    service.stop();
    expect(recognition.stop).toHaveBeenCalledTimes(1);
    expect(service.listening).toBe(false);
    service.dispose();
  });
});
