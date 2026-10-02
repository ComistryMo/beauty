import { afterEach, describe, expect, it, vi } from "vitest";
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

class PendingRecognition extends FakeRecognition {
  start = vi.fn();
}

function fakeWindow(Recognition = FakeRecognition) {
  return { webkitSpeechRecognition: Recognition } as unknown as Window;
}

const finalResult = (text = "下一步") => ({
  resultIndex: 0,
  results: [{ isFinal: true, length: 1, 0: { transcript: text } }]
});

afterEach(() => { FakeRecognition.instances = []; });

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

  it("marks a pending start immediately, keeps start idempotent, and toggles it off", () => {
    const states: VoiceInputState[] = [];
    const service = new VoiceInputService(vi.fn(), (state) => states.push(state), fakeWindow(PendingRecognition));
    expect(service.start()).toBe(true);
    expect(service.currentState.phase).toBe("starting");
    expect(service.listening).toBe(false);
    expect(service.start()).toBe(true);
    expect(FakeRecognition.instances).toHaveLength(1);
    const recognition = FakeRecognition.instances[0];
    expect(recognition.start).toHaveBeenCalledOnce();
    expect(states.map((state) => state.phase)).toEqual(["starting"]);

    expect(service.toggle()).toBe(false);
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(service.currentState.phase).toBe("idle");
    service.dispose();
  });

  it("invalidates a cancelled pending start before abort and ignores all late callbacks", () => {
    const onTranscript = vi.fn();
    const service = new VoiceInputService(onTranscript, undefined, fakeWindow(PendingRecognition));
    service.start();
    const recognition = FakeRecognition.instances[0];
    const callbacks = { start: recognition.onstart, result: recognition.onresult, error: recognition.onerror, end: recognition.onend };
    const emitOldCallbacks = () => {
      callbacks.start?.();
      callbacks.result?.(finalResult());
      callbacks.error?.({ error: "not-allowed" });
      callbacks.end?.();
    };
    recognition.abort.mockImplementation(emitOldCallbacks);
    service.stop();
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(service.currentState).toMatchObject({ phase: "idle", error: undefined });
    service.start();
    emitOldCallbacks();
    expect(service.currentState.phase).toBe("starting");
    expect(onTranscript).not.toHaveBeenCalled();
    service.dispose();
  });

  it.each([false, true])("ignores final results during stop and tolerates abort failure=%s without overwriting a new start", (abortFails) => {
    const onTranscript = vi.fn();
    const service = new VoiceInputService(onTranscript, undefined, fakeWindow());
    service.start();
    const recognition = FakeRecognition.instances[0];
    const oldResult = recognition.onresult;
    const oldEnd = recognition.onend;
    recognition.stop.mockImplementation(() => {
      oldResult?.(finalResult());
      service.start();
      throw new DOMException("stop failed", "InvalidStateError");
    });
    recognition.abort.mockImplementation(() => {
      oldResult?.(finalResult());
      oldEnd?.();
      if (abortFails) throw new DOMException("abort failed", "InvalidStateError");
    });
    expect(() => service.stop()).not.toThrow();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(service.currentState.phase).toBe("listening");
    service.dispose();
  });

  it("ends recognition before one final command and preserves a new start from the command callback", () => {
    const commands: string[] = [];
    const service = new VoiceInputService((text) => {
      expect(FakeRecognition.instances[0].abort).toHaveBeenCalledOnce();
      expect(service.currentState.phase).toBe("idle");
      commands.push(text);
      service.start();
    }, undefined, fakeWindow());
    service.start();
    const first = FakeRecognition.instances[0];
    const oldResult = first.onresult;
    const oldEnd = first.onend;
    const oldError = first.onerror;
    first.abort.mockImplementation(() => {
      oldResult?.(finalResult("来自停止过程的旧文本"));
      oldEnd?.();
    });
    oldResult?.(finalResult());
    expect(commands).toEqual(["下一步"]);
    expect(FakeRecognition.instances).toHaveLength(2);
    oldResult?.(finalResult("重复结果"));
    oldError?.({ error: "network" });
    oldEnd?.();
    expect(commands).toEqual(["下一步"]);
    expect(service.currentState).toMatchObject({ phase: "listening", error: undefined });
    service.dispose();
  });

  it("keeps listening for interim and empty final results", () => {
    const onTranscript = vi.fn();
    const service = new VoiceInputService(onTranscript, undefined, fakeWindow());
    service.start();
    const recognition = FakeRecognition.instances[0];
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, length: 1, 0: { transcript: "正在说" } }] });
    recognition.onresult?.(finalResult("  "));
    expect(onTranscript).not.toHaveBeenCalled();
    expect(service.currentState.phase).toBe("listening");
    expect(recognition.abort).not.toHaveBeenCalled();
    recognition.onresult?.(finalResult());
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("下一步");
    service.dispose();
  });

  it("retires a failed recognizer before abort and allows retry after native start failure", () => {
    class FailingStartRecognition extends FakeRecognition {
      start = vi.fn(() => { throw new DOMException("start failed", "InvalidStateError"); });
      abort = vi.fn(() => {
        this.onresult?.(finalResult());
        this.onstart?.();
        this.onend?.();
        throw new DOMException("abort failed", "InvalidStateError");
      });
    }
    const onTranscript = vi.fn();
    const service = new VoiceInputService(onTranscript, undefined, fakeWindow(FailingStartRecognition));
    expect(service.start()).toBe(false);
    expect(service.currentState.phase).toBe("error");
    expect(FakeRecognition.instances[0].abort).toHaveBeenCalledOnce();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(service.start()).toBe(false);
    expect(FakeRecognition.instances).toHaveLength(2);
    service.dispose();
  });

  it("handles a recognizer constructor failure without leaving startup pending", () => {
    class FailingConstructorRecognition extends FakeRecognition {
      constructor() { super(); throw new Error("recognizer construction failed"); }
    }
    const service = new VoiceInputService(vi.fn(), undefined, fakeWindow(FailingConstructorRecognition));
    expect(service.start()).toBe(false);
    expect(service.currentState.phase).toBe("error");
    service.dispose();
  });

  it("retires an errored recognizer and discards its remaining results even when abort throws", () => {
    const onTranscript = vi.fn();
    const service = new VoiceInputService(onTranscript, undefined, fakeWindow());
    service.start();
    const recognition = FakeRecognition.instances[0];
    recognition.abort.mockImplementation(() => { throw new Error("abort failed"); });
    recognition.onerror?.({ error: "network" });
    recognition.onresult?.(finalResult());
    recognition.onend?.();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(service.currentState).toMatchObject({ phase: "error", error: expect.stringContaining("暂时不可用") });
    service.dispose();
  });

  it("cancels pending recognition on dispose even when abort throws", () => {
    const onTranscript = vi.fn();
    const service = new VoiceInputService(onTranscript, undefined, fakeWindow(PendingRecognition));
    service.start();
    const recognition = FakeRecognition.instances[0];
    recognition.abort.mockImplementation(() => {
      recognition.onstart?.();
      recognition.onresult?.(finalResult());
      throw new Error("abort failed");
    });
    expect(() => service.dispose()).not.toThrow();
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(service.start()).toBe(false);
    expect(FakeRecognition.instances).toHaveLength(1);
  });
});
