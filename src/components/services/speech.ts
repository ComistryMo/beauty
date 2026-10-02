export type SpeechRate = 0.75 | 1 | 1.25;

export interface SpeechVoiceOption {
  voiceURI: string;
  name: string;
  lang: string;
}

export interface SpeechStatus {
  supported: boolean;
  localChineseVoice: boolean;
  voiceOptions: SpeechVoiceOption[];
  selectedVoiceURI?: string;
  selectedVoiceName?: string;
  speaking: boolean;
  paused: boolean;
}

export class SpeechService {
  private voice?: SpeechSynthesisVoice;
  private currentText = "";
  private currentRate: SpeechRate = 1;
  private volume = 1;
  // speechSynthesis.cancel() may dispatch the previous utterance's end/error
  // callback asynchronously. Ignore callbacks from an older generation so a
  // rapid “再讲一遍/下一步” cannot overwrite the status of the new utterance.
  private generation = 0;
  private statusCallback?: (status: SpeechStatus) => void;

  constructor(statusCallback?: (status: SpeechStatus) => void) {
    this.statusCallback = statusCallback;
    if (this.supported) {
      window.speechSynthesis.addEventListener("voiceschanged", this.refreshVoices);
      this.refreshVoices();
    }
  }

  get supported(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
  }

  get hasLocalChineseVoice(): boolean {
    return Boolean(this.voice);
  }

  get voiceOptions(): SpeechVoiceOption[] {
    if (!this.supported) return [];
    return this.localChineseVoices().map(({ voiceURI, name, lang }) => ({ voiceURI, name, lang }));
  }

  get selectedVoiceURI(): string | undefined {
    return this.voice?.voiceURI;
  }

  selectVoice(voiceURI: string): boolean {
    const selected = this.localChineseVoices().find((candidate) => candidate.voiceURI === voiceURI);
    if (!selected) return false;
    if (this.voice?.voiceURI !== selected.voiceURI) this.cancel();
    this.voice = selected;
    this.emitStatus();
    return true;
  }

  speak(text: string, rate: SpeechRate): boolean {
    this.currentText = text;
    this.currentRate = rate;
    if (!this.supported || !this.voice) {
      this.cancel();
      this.emitStatus();
      return false;
    }
    const generation = ++this.generation;
    window.speechSynthesis.cancel();
    // cancel() clears utterances but preserves the global paused state.
    // Only a new explicit instruction should release that pause.
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = this.voice.lang;
    utterance.voice = this.voice;
    utterance.rate = rate;
    utterance.pitch = 1;
    utterance.volume = this.volume;
    utterance.onend = () => {
      if (generation === this.generation) this.emitStatus();
    };
    utterance.onerror = () => {
      if (generation === this.generation) this.emitStatus();
    };
    window.speechSynthesis.speak(utterance);
    this.emitStatus();
    return true;
  }

  /** Set the requested media loudness without pretending to control OS volume. */
  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
  }

  replay(): boolean {
    return this.currentText ? this.speak(this.currentText, this.currentRate) : false;
  }

  pause(): void {
    if (this.supported && window.speechSynthesis.speaking) window.speechSynthesis.pause();
    this.emitStatus();
  }

  resume(): void {
    if (this.supported && window.speechSynthesis.paused) window.speechSynthesis.resume();
    this.emitStatus();
  }

  cancel(): void {
    this.generation += 1;
    if (this.supported) window.speechSynthesis.cancel();
    this.emitStatus();
  }

  dispose(): void {
    this.cancel();
    if (this.supported) window.speechSynthesis.removeEventListener("voiceschanged", this.refreshVoices);
  }

  private refreshVoices = (): void => {
    if (!this.supported) return;
    const voices = this.localChineseVoices();
    this.voice = voices.find((candidate) => candidate.voiceURI === this.voice?.voiceURI) ?? preferredChineseVoice(voices);
    this.emitStatus();
  };

  private localChineseVoices(): SpeechSynthesisVoice[] {
    return window.speechSynthesis
      .getVoices()
      // Safari/iOS has shipped builds where `localService` is omitted even
      // for an on-device system voice. Treat an unknown value as usable, but
      // continue to exclude voices explicitly marked as remote: the latter
      // can incur a network request and would violate our local-first
      // fallback contract.
      .filter((candidate) => isChineseVoice(candidate) && candidate.localService !== false);
  }

  private emitStatus(): void {
    this.statusCallback?.({
      supported: this.supported,
      localChineseVoice: Boolean(this.voice),
      voiceOptions: this.voiceOptions,
      selectedVoiceURI: this.voice?.voiceURI,
      selectedVoiceName: this.voice?.name,
      speaking: this.supported ? window.speechSynthesis.speaking : false,
      paused: this.supported ? window.speechSynthesis.paused : false
    });
  }
}

/**
 * iOS exposes different Chinese locale tags depending on the installed
 * language pack and region (`zh-CN`, `zh-Hans`, `zh-TW`, `zh-HK`, and, on some
 * builds, `cmn`/`yue`). The tutorial is written in Mandarin, so Simplified
 * Mandarin is preferred, but a local Chinese voice is still a useful and
 * private fallback when that pack is not installed.
 */
function isChineseVoice(voice: SpeechSynthesisVoice): boolean {
  const lang = String(voice.lang ?? "").trim().toLowerCase().replace(/_/g, "-");
  return /^(?:zh|cmn|yue)(?:-|$)/.test(lang);
}

function preferredChineseVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  return [...voices].sort((left, right) => chineseVoiceRank(left) - chineseVoiceRank(right))[0];
}

function chineseVoiceRank(voice: SpeechSynthesisVoice): number {
  const lang = String(voice.lang ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (/^(?:zh-(?:cn|hans)|cmn(?:-|$))/.test(lang)) return 0;
  if (/^zh-(?:sg|my)/.test(lang)) return 1;
  if (/^zh-(?:tw|hk|hant)/.test(lang)) return 2;
  if (/^yue(?:-|$)/.test(lang)) return 3;
  return 4;
}
