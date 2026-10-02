import { describe, expect, it, vi } from "vitest";

import { CloudSpeechService, type CloudSpeechStatus } from "./cloudSpeech";

class FakeAudio extends EventTarget {
  preload = "";
  preservesPitch = false;
  volume = 1;
  src = "";
  playbackRate = 1;
  paused = true;
  ended = false;
  currentTime = 0;
  play = vi.fn(async () => {
    this.paused = false;
    this.ended = false;
    this.dispatchEvent(new Event("play"));
  });
  pause = vi.fn(() => {
    const shouldNotify = !this.paused;
    this.paused = true;
    if (shouldNotify) this.dispatchEvent(new Event("pause"));
  });
  load = vi.fn();
  removeAttribute = vi.fn((name: string) => {
    if (name === "src") this.src = "";
  });
}

function configResponse(options: { dynamic?: boolean; fixed?: boolean } = {}) {
  return new Response(JSON.stringify({
    ok: true,
    config: {
      dynamicAvailable: options.dynamic ?? false,
      model: "speech-2.8-turbo",
      fixedRoutine: {
        routineId: "silver-natural-glow",
        routineVersion: "0.1.0-prototype",
        assets: options.fixed ? [{ persona: "gentle", stepId: "prepare", path: "/assets/audio/minimax/gentle/prepare-demo.mp3" }] : []
      }
    }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function audioResponse() {
  return new Response("ID3-demo-audio", {
    status: 200,
    headers: { "content-type": "audio/mpeg", "content-length": "14" }
  });
}

function fakeUrlApi() {
  let nextUrl = 0;
  return {
    createObjectURL: vi.fn(() => `blob:test-${++nextUrl}`),
    revokeObjectURL: vi.fn()
  };
}

const fixedRequest = {
  routineId: "silver-natural-glow",
  routineVersion: "0.1.0-prototype",
  stepId: "prepare",
  text: "固定文字",
  persona: "gentle" as const
};

async function playbackHarness() {
  const audio = new FakeAudio();
  const statuses: CloudSpeechStatus[] = [];
  const urlApi = fakeUrlApi();
  const fetchMock = vi.fn(async (url: string | URL | Request) =>
    String(url) === "/api/speech/config" ? configResponse({ fixed: true }) : audioResponse()
  );
  const service = new CloudSpeechService((status) => statuses.push(status), audio as unknown as HTMLAudioElement, urlApi);
  await service.initialize(fetchMock as typeof fetch);
  return { audio, statuses, urlApi, fetchMock, service };
}

describe("CloudSpeechService", () => {
  it("uses a fixed MP3 asset and replays it without another network request", async () => {
    const audio = new FakeAudio();
    const statuses: CloudSpeechStatus[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) =>
      String(url) === "/api/speech/config" ? configResponse({ fixed: true }) : audioResponse()
    );
    const service = new CloudSpeechService((status) => statuses.push(status), audio as unknown as HTMLAudioElement, fakeUrlApi());
    await service.initialize(fetchMock as typeof fetch);
    const request = {
      routineId: "silver-natural-glow",
      routineVersion: "0.1.0-prototype",
      stepId: "prepare",
      text: "固定文字",
      persona: "gentle" as const
    };
    expect(service.canSpeak(request)).toBe(true);
    const firstPlay = await service.speak(request, 0.75, fetchMock as typeof fetch);
    expect({ firstPlay, error: statuses.at(-1)?.error }).toEqual({ firstPlay: true, error: undefined });
    expect(await service.replay(fetchMock as typeof fetch)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/assets/audio/minimax/gentle/prepare-demo.mp3");
    expect(audio.playbackRate).toBe(0.75);
    expect(statuses.at(-1)).toMatchObject({ speaking: true, loading: false });
    service.dispose();
  });

  it("sends only the current dynamic step contract to the same-origin endpoint", async () => {
    const audio = new FakeAudio();
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/speech/config") return configResponse({ dynamic: true });
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        routineId: "inspiration-demo",
        routineVersion: "demo-1",
        stepId: "lip",
        text: "只朗读当前唇妆步骤。",
        persona: "cheerful"
      });
      expect(String(init?.body)).not.toContain("image");
      return audioResponse();
    });
    const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, fakeUrlApi());
    await service.initialize(fetchMock as typeof fetch);
    const played = await service.speak({
      routineId: "inspiration-demo",
      routineVersion: "demo-1",
      stepId: "lip",
      text: "只朗读当前唇妆步骤。",
      persona: "cheerful"
    }, 1, fetchMock as typeof fetch);
    expect(played).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    service.dispose();
  });

  it("fails closed when configuration or audio is unavailable", async () => {
    const audio = new FakeAudio();
    const statuses: CloudSpeechStatus[] = [];
    const service = new CloudSpeechService((status) => statuses.push(status), audio as unknown as HTMLAudioElement, fakeUrlApi());
    await service.initialize(vi.fn(async () => new Response("offline", { status: 503 })) as typeof fetch);
    expect(service.canSpeak({
      routineId: "inspiration-demo",
      routineVersion: "demo-1",
      stepId: "base",
      text: "文字",
      persona: "gentle"
    })).toBe(false);
    expect(statuses.at(-1)).toMatchObject({ configLoaded: true, dynamicAvailable: false });
    service.dispose();
  });

  it("works on Safari versions without AbortSignal.timeout", async () => {
    const nativeTimeout = AbortSignal.timeout;
    Object.defineProperty(AbortSignal, "timeout", { configurable: true, value: undefined });
    try {
      const audio = new FakeAudio();
      const fetchMock = vi.fn(async (url: string | URL | Request) =>
        String(url) === "/api/speech/config" ? configResponse({ fixed: true }) : audioResponse()
      );
      const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, fakeUrlApi());
      await service.initialize(fetchMock as typeof fetch);
      await expect(service.speak({
        routineId: "silver-natural-glow",
        routineVersion: "0.1.0-prototype",
        stepId: "prepare",
        text: "固定文字",
        persona: "gentle"
      }, 1, fetchMock as typeof fetch)).resolves.toBe(true);
      service.dispose();
    } finally {
      Object.defineProperty(AbortSignal, "timeout", { configurable: true, value: nativeTimeout });
    }
  });

  it("preserves the selected volume across the autoplay unlock probe", async () => {
    const audio = new FakeAudio();
    const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, fakeUrlApi());
    service.setVolume(0.35);

    await service.unlock();

    expect(audio.volume).toBeCloseTo(0.35);
    service.dispose();
  });

  it("does not autoplay a slow clip after pause was pressed while loading", async () => {
    const audio = new FakeAudio();
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "/api/speech/config") return configResponse({ fixed: true });
      // Keep the audio request pending until the test explicitly releases it.
      await new Promise<void>((resolve) => {
        releaseAudio = resolve;
      });
      return audioResponse();
    });
    let releaseAudio!: () => void;
    const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, fakeUrlApi());
    await service.initialize(fetchMock as typeof fetch);
    const pending = service.speak({
      routineId: "silver-natural-glow",
      routineVersion: "0.1.0-prototype",
      stepId: "prepare",
      text: "固定文字",
      persona: "gentle"
    }, 1, fetchMock as typeof fetch);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    service.pause();
    releaseAudio();
    await expect(pending).resolves.toBe(true);
    expect(audio.play).not.toHaveBeenCalled();

    await expect(service.resume()).resolves.toBe(true);
    expect(audio.play).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it("aborts a pending audio download when cancelled", async () => {
    const audio = new FakeAudio();
    let requestSignal!: AbortSignal;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/speech/config") return configResponse({ fixed: true });
      requestSignal = init?.signal as AbortSignal;
      await new Promise<never>((_, reject) => {
        requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
      });
      return audioResponse();
    });
    const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, fakeUrlApi());
    await service.initialize(fetchMock as typeof fetch);
    const pending = service.speak({
      routineId: "silver-natural-glow",
      routineVersion: "0.1.0-prototype",
      stepId: "prepare",
      text: "固定文字",
      persona: "gentle"
    }, 1, fetchMock as typeof fetch);
    await vi.waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
    service.cancel();

    await expect(pending).resolves.toBe(false);
    expect(requestSignal.aborted).toBe(true);
    expect(audio.play).not.toHaveBeenCalled();
    service.dispose();
  });

  it("restarts a clip cleanly when a second speak replaces a pending request", async () => {
    const audio = new FakeAudio();
    let requestSignal!: AbortSignal;
    let audioCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/speech/config") return configResponse({ fixed: true });
      audioCalls += 1;
      if (audioCalls === 1) {
        requestSignal = init?.signal as AbortSignal;
        await new Promise<never>((_, reject) => {
          requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
        });
      }
      return audioResponse();
    });
    const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, fakeUrlApi());
    await service.initialize(fetchMock as typeof fetch);
    const request = {
      routineId: "silver-natural-glow",
      routineVersion: "0.1.0-prototype",
      stepId: "prepare",
      text: "固定文字",
      persona: "gentle" as const
    };

    const first = service.speak(request, 1, fetchMock as typeof fetch);
    await vi.waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
    const second = service.speak(request, 1, fetchMock as typeof fetch);

    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(true);
    expect(audioCalls).toBe(2);
    expect(audio.play).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it("does not create a Blob URL when the service is disposed during download", async () => {
    const audio = new FakeAudio();
    const urlApi = fakeUrlApi();
    let releaseAudio!: () => void;
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "/api/speech/config") return configResponse({ fixed: true });
      await new Promise<void>((resolve) => {
        releaseAudio = resolve;
      });
      return audioResponse();
    });
    const service = new CloudSpeechService(undefined, audio as unknown as HTMLAudioElement, urlApi);
    await service.initialize(fetchMock as typeof fetch);
    const pending = service.speak({
      routineId: "silver-natural-glow",
      routineVersion: "0.1.0-prototype",
      stepId: "prepare",
      text: "固定文字",
      persona: "gentle"
    }, 1, fetchMock as typeof fetch);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    service.dispose();
    releaseAudio();

    await expect(pending).resolves.toBe(false);
    expect(urlApi.createObjectURL).not.toHaveBeenCalled();
  });

  it("does not publish a late initialization failure after disposal", async () => {
    const audio = new FakeAudio();
    const statuses: CloudSpeechStatus[] = [];
    let rejectConfig!: (reason?: unknown) => void;
    const fetchMock = vi.fn(async () => await new Promise<Response>((_, reject) => {
      rejectConfig = reject;
    }));
    const service = new CloudSpeechService((status) => statuses.push(status), audio as unknown as HTMLAudioElement, fakeUrlApi());
    const pending = service.initialize(fetchMock as typeof fetch);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    service.dispose();
    rejectConfig(new Error("network down"));
    await pending;

    expect(statuses).toHaveLength(1);
  });

  it.each(["resolve", "reject"])("keeps the original clip resumable when a paused startup play later %ss", async (settlement) => {
    const { audio, statuses, fetchMock, service } = await playbackHarness();
    let settle!: () => void;
    audio.play.mockImplementationOnce(() => {
      audio.paused = false;
      return new Promise<void>((resolve, reject) => {
        settle = () => settlement === "resolve" ? resolve() : reject(new DOMException("Paused before playback", "AbortError"));
      });
    });
    const pending = service.speak(fixedRequest, 0.75, fetchMock as typeof fetch);
    await vi.waitFor(() => expect(audio.play).toHaveBeenCalledTimes(1));
    const source = audio.src;
    service.pause();
    expect(statuses.at(-1)).toMatchObject({ paused: true, speaking: false });
    settle();

    await expect(pending).resolves.toBe(true);
    expect(statuses.at(-1)).toMatchObject({ loading: false, paused: true, speaking: false, error: undefined });
    await expect(service.resume()).resolves.toBe(true);
    expect(audio.src).toBe(source);
    expect(audio.playbackRate).toBe(0.75);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toMatchObject({ paused: false, speaking: true, error: undefined });
    service.dispose();
  });

  it("ignores a paused play rejection that arrives after a successful resume", async () => {
    const { audio, statuses, fetchMock, service } = await playbackHarness();
    let rejectPlay!: (reason: unknown) => void;
    audio.play.mockImplementationOnce(() => {
      audio.paused = false;
      return new Promise<void>((_, reject) => { rejectPlay = reject; });
    });
    const pending = service.speak(fixedRequest, 1, fetchMock as typeof fetch);
    await vi.waitFor(() => expect(audio.play).toHaveBeenCalledTimes(1));
    service.pause();
    await expect(service.resume()).resolves.toBe(true);
    rejectPlay(new DOMException("Old pause", "AbortError"));

    await expect(pending).resolves.toBe(true);
    expect(statuses.at(-1)).toMatchObject({ speaking: true, paused: false, error: undefined });
    service.dispose();
  });

  it.each(["resolve", "reject"])("ignores a superseded startup play that later %ss", async (settlement) => {
    const { audio, statuses, fetchMock, service } = await playbackHarness();
    let settle!: () => void;
    audio.play.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      settle = () => settlement === "resolve" ? resolve() : reject(new Error("Old playback"));
    }));
    const pending = service.speak(fixedRequest, 1, fetchMock as typeof fetch);
    await vi.waitFor(() => expect(audio.play).toHaveBeenCalledTimes(1));
    service.cancel();
    const count = statuses.length;
    settle();

    await expect(pending).resolves.toBe(false);
    expect(statuses).toHaveLength(count);
    expect(statuses.at(-1)).toMatchObject({ loading: false, paused: false, speaking: false, error: undefined });
    service.dispose();
  });

  it.each(["resolve", "reject"])("a stale unlock that later %ss cannot clear or mute newer playback", async (settlement) => {
    const { audio, statuses, urlApi, fetchMock, service } = await playbackHarness();
    service.setVolume(0.35);
    let settle!: () => void;
    audio.play.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      settle = () => settlement === "resolve" ? resolve() : reject(new Error("Old unlock"));
    }));
    const unlock = service.unlock();
    const probe = audio.src;
    service.cancel();
    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith(probe);
    await expect(service.speak(fixedRequest, 1, fetchMock as typeof fetch)).resolves.toBe(true);
    const source = audio.src;
    expect(audio.volume).toBe(0.35);
    settle();
    await unlock;

    expect(audio.src).toBe(source);
    expect(audio.paused).toBe(false);
    expect(statuses.at(-1)).toMatchObject({ speaking: true, paused: false, error: undefined });
    expect(urlApi.revokeObjectURL.mock.calls.filter(([url]) => url === probe)).toHaveLength(1);
    service.dispose();
  });

  it("does not run an unlock probe over an active or paused clip", async () => {
    const { audio, fetchMock, service } = await playbackHarness();
    await service.speak(fixedRequest, 1, fetchMock as typeof fetch);
    const source = audio.src;
    await service.unlock();
    expect(audio.src).toBe(source);
    expect(audio.paused).toBe(false);
    service.pause();
    await service.unlock();
    expect(audio.src).toBe(source);
    expect(audio.paused).toBe(true);
    expect(audio.play).toHaveBeenCalledTimes(1);
    service.dispose();
  });
});
