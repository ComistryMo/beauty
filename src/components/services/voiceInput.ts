/**
 * Small adapter around the browser Web Speech Recognition API.
 *
 * It is deliberately optional: browsers (notably some iOS Safari versions)
 * do not expose the API. We never request a MediaStream ourselves and never
 * send the resulting transcript to this app's server; the browser may apply
 * its own speech-service privacy policy. The caller receives only a final text
 * command and routes it through the same deterministic intent parser as
 * buttons.
 */

export type VoiceInputPhase = "unsupported" | "idle" | "starting" | "listening" | "error";

export interface VoiceInputState {
  supported: boolean;
  phase: VoiceInputPhase;
  error?: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex?: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface SpeechRecognitionWindow extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

export function getSpeechRecognitionConstructor(
  target?: Window
): SpeechRecognitionConstructor | undefined {
  const candidate = (target ?? (typeof window !== "undefined" ? window : undefined)) as SpeechRecognitionWindow | undefined;
  if (!candidate) return undefined;
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition;
}

function errorMessage(code: string | undefined): string {
  switch (code) {
    case "not-allowed":
      return "浏览器没有允许语音输入；你仍可以使用文字指令。";
    case "no-speech":
      return "我没有听到声音，请再点一次并慢慢说。";
    case "audio-capture":
      return "没有找到可用麦克风；你仍可以使用文字指令。";
    case "network":
      return "浏览器语音识别暂时不可用；你仍可以使用文字指令。";
    default:
      return "语音输入暂时不可用；你仍可以使用文字指令。";
  }
}

export class VoiceInputService {
  private readonly statusCallback?: (state: VoiceInputState) => void;
  private readonly onTranscript: (text: string) => void;
  private readonly Recognition?: SpeechRecognitionConstructor;
  private recognition?: SpeechRecognitionLike;
  private state: VoiceInputState;
  private disposed = false;
  private operationId = 0;

  constructor(
    onTranscript: (text: string) => void,
    statusCallback?: (state: VoiceInputState) => void,
    target?: Window
  ) {
    this.onTranscript = onTranscript;
    this.statusCallback = statusCallback;
    this.Recognition = getSpeechRecognitionConstructor(target);
    this.state = {
      supported: Boolean(this.Recognition),
      phase: this.Recognition ? "idle" : "unsupported"
    };
  }

  get currentState(): VoiceInputState {
    return { ...this.state };
  }

  get listening(): boolean {
    return this.state.phase === "listening";
  }

  get active(): boolean {
    return !this.disposed && Boolean(this.recognition);
  }

  toggle(): boolean {
    if (this.active) {
      this.stop();
      return false;
    }
    return this.start();
  }

  start(): boolean {
    if (this.disposed) return false;
    if (!this.Recognition) {
      this.setState({ phase: "unsupported", error: undefined });
      return false;
    }
    // start() returns before the permission prompt and native onstart event.
    // Keep that interval owned so another click can cancel, not replace, it.
    if (this.active) return true;
    const operationId = ++this.operationId;
    let recognition: SpeechRecognitionLike;
    try {
      recognition = new this.Recognition();
    } catch {
      this.setState({ phase: "error", error: "浏览器没有开始语音输入；你仍可以使用文字指令。" });
      return false;
    }
    this.recognition = recognition;
    recognition.lang = "zh-CN";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      if (this.disposed || this.recognition !== recognition) return;
      this.setState({ phase: "listening", error: undefined });
    };
    recognition.onresult = (event) => {
      if (this.disposed || this.recognition !== recognition) return;
      let transcript = "";
      const start = Math.max(0, event.resultIndex ?? 0);
      for (let index = start; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal) transcript += result[0]?.transcript ?? "";
      }
      const text = transcript.trim();
      if (!text) return;
      // Retire this one-shot recognizer before a command can start playback or
      // re-enter start(). A duplicate final/onend cannot act on the next input.
      this.recognition = undefined;
      this.setState({ phase: "idle", error: undefined });
      this.endRecognition(recognition, "abort");
      if (!this.disposed && this.operationId === operationId) this.onTranscript(text);
    };
    recognition.onerror = (event) => {
      if (this.disposed || this.recognition !== recognition) return;
      this.recognition = undefined;
      this.setState({ phase: "error", error: errorMessage(event.error) });
      this.endRecognition(recognition, "abort");
    };
    recognition.onend = () => {
      if (this.disposed || this.recognition !== recognition) return;
      this.recognition = undefined;
      this.setState({ phase: "idle", error: undefined });
    };
    this.setState({ phase: "starting", error: undefined });
    if (this.disposed || this.recognition !== recognition) return false;
    try {
      recognition.start();
      return true;
    } catch {
      if (this.recognition === recognition) {
        this.recognition = undefined;
        this.setState({ phase: "error", error: "浏览器没有开始语音输入；你仍可以使用文字指令。" });
        this.endRecognition(recognition, "abort");
      }
      return false;
    }
  }

  stop(): void {
    ++this.operationId;
    const recognition = this.recognition;
    if (!recognition) return;
    const wasStarting = this.state.phase === "starting";
    // stop()/abort() may synchronously deliver events or throw. Invalidate
    // ownership and state first, and never write state after calling either.
    this.recognition = undefined;
    this.setState({ phase: "idle", error: undefined });
    this.endRecognition(recognition, wasStarting ? "abort" : "stop");
  }

  dispose(): void {
    this.disposed = true;
    ++this.operationId;
    const recognition = this.recognition;
    this.recognition = undefined;
    this.state = { ...this.state, phase: this.Recognition ? "idle" : "unsupported", error: undefined };
    if (recognition) this.endRecognition(recognition, "abort");
  }

  private endRecognition(recognition: SpeechRecognitionLike, method: "stop" | "abort"): void {
    try {
      recognition[method]();
    } catch {
      if (method === "stop") {
        try {
          recognition.abort();
        } catch {
          // Ownership is already revoked even if the browser rejects cleanup.
        }
      }
    }
  }

  private setState(patch: Partial<VoiceInputState>): void {
    this.state = { ...this.state, ...patch };
    this.statusCallback?.({ ...this.state });
  }
}
