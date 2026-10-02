import type { SpeechPersona } from "../../domain/types";

export interface CloudSpeechRequest {
  routineId: string;
  routineVersion: string;
  stepId: string;
  text: string;
  persona: SpeechPersona;
}

export interface CloudSpeechStatus {
  configLoaded: boolean;
  dynamicAvailable: boolean;
  fixedAssetCount: number;
  model?: string;
  loading: boolean;
  speaking: boolean;
  paused: boolean;
  error?: string;
}

interface SpeechConfig {
  dynamicAvailable: boolean;
  model: string;
  fixedRoutine: {
    routineId: string;
    routineVersion: string;
    assets: Array<{ persona: SpeechPersona; stepId: string; path: string }>;
  };
}

const EMPTY_STATUS: CloudSpeechStatus = {
  configLoaded: false,
  dynamicAvailable: false,
  fixedAssetCount: 0,
  loading: false,
  speaking: false,
  paused: false
};
const MAX_CACHED_CLIPS = 18;

function timeoutSignal(milliseconds: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(milliseconds);
  const controller = new AbortController();
  window.setTimeout(() => controller.abort(), milliseconds);
  return controller.signal;
}

function combineAbortSignals(primary: AbortSignal, timeoutMilliseconds: number): AbortSignal {
  const timeout = timeoutSignal(timeoutMilliseconds);
  if (typeof AbortSignal.any === "function") return AbortSignal.any([primary, timeout]);
  const combined = new AbortController();
  const forward = (signal: AbortSignal) => {
    const abort = () => combined.abort(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  };
  forward(primary);
  forward(timeout);
  return combined.signal;
}

export class CloudSpeechService {
  private readonly audio: HTMLAudioElement;
  private readonly statusCallback?: (status: CloudSpeechStatus) => void;
  private readonly urlApi: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;
  private readonly clips = new Map<string, Promise<string>>();
  private readonly clipUrls = new Map<string, string>();
  private readonly objectUrls = new Set<string>();
  private config?: SpeechConfig;
  private status: CloudSpeechStatus = { ...EMPTY_STATUS };
  private requestGeneration = 0;
  private playbackAttempt = 0;
  private unlockProbe?: { url: string };
  private activeRequest?: CloudSpeechRequest;
  private activeRate = 1;
  private volume = 1;
  private activeFetchController?: AbortController;
  private activeClipKey?: string;
  /**
   * `HTMLAudioElement.pause()` cannot cancel a request that is still waiting
   * for its Blob. Keep an explicit intent flag so a slow mobile connection
   * never starts speaking after the user has already pressed pause.
   */
  private pauseRequested = false;
  private disposed = false;

  constructor(
    statusCallback?: (status: CloudSpeechStatus) => void,
    audio = new Audio(),
    urlApi: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> = URL
  ) {
    this.statusCallback = statusCallback;
    this.audio = audio;
    this.urlApi = urlApi;
    this.audio.preload = "auto";
    this.audio.preservesPitch = true;
    this.audio.addEventListener("play", this.handlePlay);
    this.audio.addEventListener("pause", this.handlePause);
    this.audio.addEventListener("ended", this.handleEnded);
    this.audio.addEventListener("error", this.handleAudioError);
  }

  async initialize(fetchImpl: typeof fetch = fetch): Promise<void> {
    try {
      const response = await fetchImpl("/api/speech/config", {
        headers: { accept: "application/json" },
        signal: timeoutSignal(5_000)
      });
      const payload = await response.json() as { ok?: boolean; config?: SpeechConfig };
      if (this.disposed) return;
      if (!response.ok || !payload.ok || !payload.config) throw new Error("AI 语音配置不可用。");
      this.config = payload.config;
      this.setStatus({
        configLoaded: true,
        dynamicAvailable: payload.config.dynamicAvailable,
        fixedAssetCount: payload.config.fixedRoutine.assets.length,
        model: payload.config.model,
        error: undefined
      });
    } catch {
      if (this.disposed) return;
      this.config = undefined;
      this.setStatus({ configLoaded: true, dynamicAvailable: false, fixedAssetCount: 0, error: "AI 语音服务不可用，已保留设备语音。" });
    }
  }

  canSpeak(request: CloudSpeechRequest): boolean {
    if (!this.config) return false;
    if (this.isFixedRoutine(request)) return Boolean(this.fixedAsset(request));
    return this.config.dynamicAvailable && /^inspiration-/i.test(request.routineId);
  }

  async unlock(): Promise<void> {
    if (this.disposed || this.status.loading || this.hasClipSource()) return;
    this.releaseUnlockProbe();
    const wave = new Uint8Array([82,73,70,70,36,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,1,0,64,31,0,0,64,31,0,0,1,0,8,0,100,97,116,97,0,0,0,0]);
    const url = this.urlApi.createObjectURL(new Blob([wave], { type: "audio/wav" }));
    const probe = { url };
    this.unlockProbe = probe;
    try {
      this.audio.volume = 0;
      this.audio.src = url;
      await this.audio.play();
    } catch {
      // Some browsers reject silent unlock. The first explicit replay button
      // remains a user-gesture path and local TTS remains available.
    } finally {
      // A new clip/cancel may have already released this probe. Its late
      // promise must never pause, clear or change the volume of that clip.
      if (this.unlockProbe === probe) this.releaseUnlockProbe();
    }
  }

  async speak(request: CloudSpeechRequest, playbackRate: number, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    if (!this.canSpeak(request) || this.disposed) return false;
    // A caller may replace an instruction without going through cancel()
    // (for example a rapid replay/step change). Abort the old download before
    // looking up the cache so the new request cannot inherit a rejected,
    // already-cancelled Promise.
    this.abortPendingFetch();
    const generation = ++this.requestGeneration;
    this.playbackAttempt += 1;
    this.releaseUnlockProbe();
    this.pauseRequested = false;
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.audio.volume = this.volume;
    this.activeRequest = request;
    this.activeRate = playbackRate;
    this.setStatus({ loading: true, speaking: false, paused: false, error: undefined });
    try {
      const source = await this.loadClip(request, fetchImpl);
      if (generation !== this.requestGeneration || this.disposed) return false;
      this.audio.src = source;
      this.audio.playbackRate = playbackRate;
      if (this.pauseRequested) {
        // Keep the decoded clip ready for an explicit Continue/Resume click,
        // but do not invoke autoplay while the user has requested a pause.
        this.setStatus({ loading: false, speaking: false, paused: true, error: undefined });
        return true;
      }
      return await this.playClip(generation);
    } catch (error) {
      if (generation !== this.requestGeneration || this.disposed) return false;
      this.setStatus({
        loading: false,
        speaking: false,
        paused: false,
        error: error instanceof Error ? error.message : "AI 语音播放失败。"
      });
      return false;
    }
  }

  async replay(fetchImpl: typeof fetch = fetch): Promise<boolean> {
    return this.activeRequest ? this.speak(this.activeRequest, this.activeRate, fetchImpl) : false;
  }

  pause(): void {
    if (this.disposed) return;
    this.pauseRequested = true;
    this.playbackAttempt += 1;
    if (!this.audio.paused) this.audio.pause();
    if (this.status.loading || this.hasClipSource()) {
      this.setStatus({ loading: this.status.loading && !this.hasClipSource(), speaking: false, paused: true });
    }
  }

  async resume(): Promise<boolean> {
    if (this.disposed) return false;
    this.pauseRequested = false;
    if (!this.hasClipSource() || !this.audio.paused || this.audio.ended) return false;
    return this.playClip(this.requestGeneration, "浏览器阻止了自动继续，请点“重播”。");
  }

  /** Keep the browser media element in sync with the app's loudness toggle. */
  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.audio.volume = this.unlockProbe ? 0 : this.volume;
  }

  cancel(): void {
    this.requestGeneration += 1;
    this.playbackAttempt += 1;
    this.releaseUnlockProbe();
    this.pauseRequested = false;
    this.abortPendingFetch();
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.setStatus({ loading: false, speaking: false, paused: false });
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.audio.removeEventListener("play", this.handlePlay);
    this.audio.removeEventListener("pause", this.handlePause);
    this.audio.removeEventListener("ended", this.handleEnded);
    this.audio.removeEventListener("error", this.handleAudioError);
    for (const url of this.objectUrls) this.urlApi.revokeObjectURL(url);
    this.objectUrls.clear();
    this.clips.clear();
    this.clipUrls.clear();
  }

  private async playClip(generation: number, failureMessage?: string): Promise<boolean> {
    const attempt = ++this.playbackAttempt;
    try {
      await this.audio.play();
      if (generation !== this.requestGeneration || this.disposed) return false;
      // pause() can reject a pending play(), even at currentTime === 0.
      // A pause/resume owns the state now; keep the original clip available
      // and don't make the caller fall back to a different voice/instruction.
      if (attempt !== this.playbackAttempt) return true;
      this.setStatus({ loading: false, speaking: !this.audio.paused && !this.audio.ended, paused: false, error: undefined });
      return true;
    } catch (error) {
      if (generation !== this.requestGeneration || this.disposed) return false;
      if (attempt !== this.playbackAttempt) return true;
      this.setStatus({
        loading: false,
        speaking: false,
        paused: false,
        error: failureMessage ?? (error instanceof Error ? error.message : "AI 语音播放失败。")
      });
      return false;
    }
  }

  private hasClipSource(): boolean {
    return this.objectUrls.has(this.audio.src);
  }

  private releaseUnlockProbe(): void {
    const probe = this.unlockProbe;
    if (!probe) return;
    this.unlockProbe = undefined;
    if (this.audio.src === probe.url) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
      this.audio.volume = this.volume;
    }
    this.urlApi.revokeObjectURL(probe.url);
  }

  private isFixedRoutine(request: CloudSpeechRequest): boolean {
    return Boolean(this.config && request.routineId === this.config.fixedRoutine.routineId && request.routineVersion === this.config.fixedRoutine.routineVersion);
  }

  private fixedAsset(request: CloudSpeechRequest) {
    return this.config?.fixedRoutine.assets.find((asset) => asset.persona === request.persona && asset.stepId === request.stepId);
  }

  private clipKey(request: CloudSpeechRequest): string {
    return `${request.routineId}\u0000${request.routineVersion}\u0000${request.stepId}\u0000${request.persona}\u0000${request.text}`;
  }

  private loadClip(request: CloudSpeechRequest, fetchImpl: typeof fetch): Promise<string> {
    const key = this.clipKey(request);
    const existing = this.clips.get(key);
    if (existing) return existing;
    let promise: Promise<string>;
    promise = this.fetchClip(request, fetchImpl)
      .then((url) => {
        this.rememberClip(key, url);
        return url;
      })
      .catch((error) => {
        // A replacement request may already have installed a newer Promise
        // under the same key. Do not let the stale rejection delete it.
        if (this.clips.get(key) === promise) this.clips.delete(key);
        throw error;
      });
    this.clips.set(key, promise);
    return promise;
  }

  private async fetchClip(request: CloudSpeechRequest, fetchImpl: typeof fetch): Promise<string> {
    const key = this.clipKey(request);
    const fetchController = new AbortController();
    this.activeFetchController = fetchController;
    this.activeClipKey = key;
    const fetchSignal = combineAbortSignals(fetchController.signal, 25_000);
    const fixed = this.isFixedRoutine(request) ? this.fixedAsset(request) : undefined;
    try {
      const response = fixed
        ? await fetchImpl(fixed.path, { headers: { accept: "audio/mpeg" }, signal: fetchSignal })
        : await fetchImpl("/api/speech/synthesize", {
            method: "POST",
            headers: { "content-type": "application/json", accept: "audio/mpeg" },
            body: JSON.stringify(request),
            signal: fetchSignal
          });
      if (!response.ok) {
        let message = "AI 语音暂时不可用，请使用设备语音。";
        try {
          const payload = await response.json() as { error?: { message?: string } };
          if (payload.error?.message) message = payload.error.message;
        } catch {
          // Audio/static responses do not necessarily contain JSON errors.
        }
        throw new Error(message);
      }
      const declared = Number(response.headers.get("content-length") || 0);
      if (declared > 4 * 1024 * 1024) throw new Error("AI 语音文件超过安全大小限制。");
      const blob = await response.blob();
      if (fetchController.signal.aborted || this.disposed) throw new Error("Speech service disposed");
      if (!blob.size || blob.size > 4 * 1024 * 1024 || !/^audio\//i.test(blob.type)) {
        throw new Error("AI 语音文件格式异常。");
      }
      const url = this.urlApi.createObjectURL(blob);
      this.objectUrls.add(url);
      return url;
    } finally {
      if (this.activeFetchController === fetchController) this.activeFetchController = undefined;
      if (this.activeFetchController === undefined && this.activeClipKey === key) this.activeClipKey = undefined;
    }
  }

  private abortPendingFetch(): void {
    const controller = this.activeFetchController;
    const key = this.activeClipKey;
    if (key) this.clips.delete(key);
    this.activeClipKey = undefined;
    this.activeFetchController = undefined;
    controller?.abort(new Error("Speech request cancelled"));
  }

  private rememberClip(key: string, url: string): void {
    this.clipUrls.delete(key);
    this.clipUrls.set(key, url);
    if (this.clipUrls.size <= MAX_CACHED_CLIPS) return;
    for (const [oldestKey, oldestUrl] of this.clipUrls) {
      if (oldestUrl === this.audio.src) continue;
      this.clipUrls.delete(oldestKey);
      this.clips.delete(oldestKey);
      this.objectUrls.delete(oldestUrl);
      this.urlApi.revokeObjectURL(oldestUrl);
      if (this.clipUrls.size <= MAX_CACHED_CLIPS) break;
    }
  }

  private setStatus(patch: Partial<CloudSpeechStatus>): void {
    this.status = { ...this.status, ...patch };
    this.statusCallback?.({ ...this.status });
  }

  private handlePlay = () => {
    if (!this.disposed && this.hasClipSource() && !this.audio.paused && !this.pauseRequested) {
      this.setStatus({ loading: false, speaking: true, paused: false });
    }
  };
  private handlePause = () => {
    if (!this.disposed && this.hasClipSource() && this.audio.paused && !this.audio.ended &&
      (this.pauseRequested || this.audio.currentTime > 0)) this.setStatus({ speaking: false, paused: true });
  };
  private handleEnded = () => {
    if (!this.disposed && this.hasClipSource() && this.audio.ended) this.setStatus({ loading: false, speaking: false, paused: false });
  };
  private handleAudioError = () => {
    if (!this.disposed && this.hasClipSource() && this.audio.error) {
      this.setStatus({ loading: false, speaking: false, paused: false, error: "AI 语音解码失败，已保留字幕。" });
    }
  };
}
