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
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = this.voice.lang;
    utterance.voice = this.voice;
    utterance.rate = rate;
    utterance.pitch = 1;
    utterance.volume = 1;
    utterance.onend = () => this.emitStatus();
    utterance.onerror = () => this.emitStatus();
    window.speechSynthesis.speak(utterance);
    this.emitStatus();
    return true;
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
    this.voice = voices.find((candidate) => candidate.voiceURI === this.voice?.voiceURI) ?? voices[0];
    this.emitStatus();
  };

  private localChineseVoices(): SpeechSynthesisVoice[] {
    return window.speechSynthesis
      .getVoices()
      .filter((candidate) => /^zh(?:-CN|-Hans)/i.test(candidate.lang) && candidate.localService === true);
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
