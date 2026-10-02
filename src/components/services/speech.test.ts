import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SpeechStatus } from "./speech";
import { SpeechService } from "./speech";

class FakeUtterance {
  readonly text: string;
  lang = "";
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

class FakeSpeechSynthesis extends EventTarget {
  voices: SpeechSynthesisVoice[] = [];
  speaking = false;
  paused = false;
  private queued = false;
  getVoices = vi.fn(() => this.voices);
  cancel = vi.fn(() => {
    this.speaking = false;
    this.queued = false;
  });
  speak = vi.fn((_utterance: SpeechSynthesisUtterance) => {
    this.queued = true;
    this.speaking = !this.paused;
  });
  pause = vi.fn(() => {
    this.paused = true;
  });
  resume = vi.fn(() => {
    this.paused = false;
    this.speaking = this.queued;
  });
}

function voice(lang: string, localService: boolean, name = `${lang}-${localService ? "local" : "remote"}`): SpeechSynthesisVoice {
  return {
    default: false,
    lang,
    localService,
    name,
    voiceURI: name
  };
}

function installSpeech(voices: SpeechSynthesisVoice[] = []): FakeSpeechSynthesis {
  const synthesis = new FakeSpeechSynthesis();
  synthesis.voices = voices;
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synthesis });
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  return synthesis;
}

describe("SpeechService", () => {
  beforeEach(() => {
    installSpeech();
  });

  it("uses a local Simplified Chinese voice before other locales", () => {
    const localChinese = voice("zh-CN", true);
    const synthesis = installSpeech([
      voice("zh-CN", false),
      voice("zh-TW", true),
      voice("en-US", true),
      localChinese
    ]);
    const service = new SpeechService();

    expect(service.supported).toBe(true);
    expect(service.hasLocalChineseVoice).toBe(true);
    expect(service.speak("下一步", 0.75)).toBe(true);
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
    expect(synthesis.speak).toHaveBeenCalledTimes(1);

    const utterance = synthesis.speak.mock.calls[0][0] as unknown as FakeUtterance;
    expect(utterance).toMatchObject({
      text: "下一步",
      lang: "zh-CN",
      voice: localChinese,
      rate: 0.75,
      pitch: 1,
      volume: 1
    });
  });

  it("falls back to captions when no local Chinese voice exists", () => {
    const synthesis = installSpeech([voice("zh-CN", false), voice("zh-TW", false), voice("en-US", true)]);
    const statuses: SpeechStatus[] = [];
    const service = new SpeechService((status) => statuses.push(status));

    expect(service.hasLocalChineseVoice).toBe(false);
    expect(service.speak("仍应显示字幕", 1)).toBe(false);
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toMatchObject({ supported: true, localChineseVoice: false });
  });

  it("accepts an iOS Chinese voice when Safari omits localService", () => {
    const safariVoice = {
      ...voice("zh-CN", true, "iOS 系统中文"),
      localService: undefined
    } as unknown as SpeechSynthesisVoice;
    installSpeech([safariVoice]);
    const service = new SpeechService();

    expect(service.hasLocalChineseVoice).toBe(true);
    expect(service.speak("可以开始了", 1)).toBe(true);
  });

  it("accepts a local Traditional Chinese voice when Simplified Chinese is unavailable", () => {
    const synthesis = installSpeech([
      voice("zh-TW", true, "iOS 繁體中文"),
      voice("en-US", true, "English")
    ]);
    const service = new SpeechService();

    expect(service.hasLocalChineseVoice).toBe(true);
    expect(service.selectedVoiceURI).toBe("iOS 繁體中文");
    expect(service.speak("可以開始了", 1)).toBe(true);
    const utterance = synthesis.speak.mock.calls[0][0] as unknown as FakeUtterance;
    expect(utterance.lang).toBe("zh-TW");
  });

  it("refreshes voices on voiceschanged and detaches the listener on dispose", () => {
    const synthesis = installSpeech([]);
    const service = new SpeechService();
    expect(service.hasLocalChineseVoice).toBe(false);

    synthesis.voices = [voice("zh-Hans", true)];
    synthesis.dispatchEvent(new Event("voiceschanged"));
    expect(service.hasLocalChineseVoice).toBe(true);

    const readsBeforeDispose = synthesis.getVoices.mock.calls.length;
    service.dispose();
    synthesis.voices = [];
    synthesis.dispatchEvent(new Event("voiceschanged"));
    expect(synthesis.getVoices).toHaveBeenCalledTimes(readsBeforeDispose);
  });

  it("lists and switches only between local Chinese voices", () => {
    const first = voice("zh-CN", true, "本地女声一");
    const second = voice("zh-Hans", true, "本地女声二");
    installSpeech([first, voice("zh-CN", false, "联网音色"), second, voice("en-US", true, "English")]);
    const statuses: SpeechStatus[] = [];
    const service = new SpeechService((status) => statuses.push(status));

    expect(service.voiceOptions.map((item) => item.name)).toEqual(["本地女声一", "本地女声二"]);
    expect(service.selectedVoiceURI).toBe("本地女声一");
    expect(service.selectVoice("本地女声二")).toBe(true);
    expect(statuses.at(-1)).toMatchObject({
      selectedVoiceURI: "本地女声二",
      selectedVoiceName: "本地女声二"
    });
    expect(service.selectVoice("联网音色")).toBe(false);
  });

  it("replays the last instruction at its chosen rate", () => {
    const synthesis = installSpeech([voice("zh-CN", true)]);
    const service = new SpeechService();

    expect(service.replay()).toBe(false);
    service.speak("慢速说明", 1.25);
    expect(service.replay()).toBe(true);
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
    const replay = synthesis.speak.mock.calls[1][0] as unknown as FakeUtterance;
    expect(replay).toMatchObject({ text: "慢速说明", rate: 1.25 });
  });

  it("stops an utterance before switching the active device voice", () => {
    const first = voice("zh-CN", true, "系统音色一");
    const second = voice("zh-CN", true, "系统音色二");
    const synthesis = installSpeech([first, second]);
    const service = new SpeechService();
    service.speak("正在说明", 1);

    expect(service.selectVoice(second.voiceURI)).toBe(true);
    expect(synthesis.cancel).toHaveBeenCalledTimes(2); // speak + voice switch
    expect(service.selectedVoiceURI).toBe(second.voiceURI);
  });

  it("ignores an old utterance callback after a rapid replacement", () => {
    const synthesis = installSpeech([voice("zh-CN", true)]);
    const statuses: SpeechStatus[] = [];
    const service = new SpeechService((status) => statuses.push(status));
    service.speak("第一句", 1);
    const first = synthesis.speak.mock.calls[0][0] as unknown as FakeUtterance;
    service.speak("第二句", 1);
    synthesis.speaking = true;
    first.onend?.();
    expect(statuses.at(-1)?.speaking).toBe(true);
  });

  it("pauses and resumes only when the browser reports the matching state", () => {
    const synthesis = installSpeech([voice("zh-CN", true)]);
    const service = new SpeechService();
    service.speak("说明", 1);

    synthesis.speaking = true;
    service.pause();
    expect(synthesis.pause).toHaveBeenCalledTimes(1);

    synthesis.paused = true;
    service.resume();
    expect(synthesis.resume).toHaveBeenCalledTimes(1);
  });

  it("does not replay stopped or already-finished speech when the tutorial resumes", () => {
    const synthesis = installSpeech([voice("zh-CN", true)]);
    const service = new SpeechService();
    service.speak("本步说明", 1);
    expect(synthesis.speak).toHaveBeenCalledTimes(1);

    synthesis.speaking = false;
    synthesis.paused = false;
    service.resume();

    expect(synthesis.resume).not.toHaveBeenCalled();
    expect(synthesis.speak).toHaveBeenCalledTimes(1);
  });

  it.each(["next instruction", "new call", "replay"])("starts an explicit %s after the global synthesis queue was paused", (action) => {
    const synthesis = installSpeech([voice("zh-CN", true)]);
    const service = new SpeechService();
    service.speak("上一句", 1);
    service.pause();
    if (action === "new call") service.cancel();
    expect(synthesis.paused).toBe(true);

    if (action === "replay") service.replay();
    else service.speak("下一句", 1);

    expect(synthesis.paused).toBe(false);
    expect(synthesis.speaking).toBe(true);
    expect(synthesis.resume).toHaveBeenCalledTimes(1);
    service.dispose();
  });
});
