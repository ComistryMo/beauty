import { expect, test } from "@playwright/test";

// Use a real media element and valid silent PCM. No provider/model is called;
// only the old unlock promise is deliberately delayed in the second case.
test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin || url.pathname === "/api/speech/synthesize") await route.abort();
    else await route.continue();
  });
  await page.goto("/");
  await page.getByRole("heading", { level: 1, name: /美愈/ }).click();
});

for (const scenario of ["pause-startup", "stale-unlock"] as const) {
  test(`真实 Audio 生命周期：${scenario}`, async ({ page }) => {
    const result = await page.evaluate(async (mode) => {
      const modulePath = "/src/components/services/cloudSpeech.ts";
      const { CloudSpeechService } = await import(/* @vite-ignore */ modulePath);
      const buffer = new ArrayBuffer(44 + 8_000 * 2 * 10);
      const data = new DataView(buffer);
      const tag = (offset: number, value: string) => {
        for (let index = 0; index < value.length; index += 1) data.setUint8(offset + index, value.charCodeAt(index));
      };
      tag(0, "RIFF"); data.setUint32(4, buffer.byteLength - 8, true);
      tag(8, "WAVE"); tag(12, "fmt "); data.setUint32(16, 16, true);
      data.setUint16(20, 1, true); data.setUint16(22, 1, true);
      data.setUint32(24, 8_000, true); data.setUint32(28, 16_000, true);
      data.setUint16(32, 2, true); data.setUint16(34, 16, true);
      tag(36, "data"); data.setUint32(40, buffer.byteLength - 44, true);
      const clip = new Blob([buffer], { type: "audio/wav" });
      const request = { routineId: "silver-natural-glow", routineVersion: "test", stepId: "prepare", text: "测试", persona: "gentle" };
      const fetchMedia = async (url: string) => url === "/api/speech/config"
        ? new Response(JSON.stringify({ ok: true, config: {
            dynamicAvailable: false, model: "test", fixedRoutine: {
              routineId: request.routineId, routineVersion: request.routineVersion,
              assets: [{ persona: "gentle", stepId: "prepare", path: "/test-silent.wav" }]
            }
          } }), { headers: { "content-type": "application/json" } })
        : new Response(clip);
      const audio = new Audio();
      const originalPlay = audio.play.bind(audio);
      const statuses: Array<{ loading: boolean; speaking: boolean; paused: boolean; error?: string }> = [];
      const revoked: string[] = [];
      const service = new CloudSpeechService((status: typeof statuses[number]) => statuses.push(status), audio, {
        createObjectURL: URL.createObjectURL.bind(URL),
        revokeObjectURL(url: string) { revoked.push(url); URL.revokeObjectURL(url); }
      });
      await service.initialize(fetchMedia);
      service.setVolume(0.35);
      let firstPlay = true;
      let startupError: string | undefined;
      let releaseUnlock!: () => void;
      let probe: string | undefined;
      let unlock: Promise<void> | undefined;
      audio.play = () => {
        const pending = originalPlay();
        if (!firstPlay) return pending;
        firstPlay = false;
        void pending.catch((error) => { startupError = error.name; });
        if (mode === "pause-startup") {
          service.pause();
          return pending;
        }
        return new Promise<void>((resolve) => { releaseUnlock = resolve; });
      };
      try {
        if (mode === "stale-unlock") {
          unlock = service.unlock();
          probe = audio.src;
        }
        const accepted = await service.speak(request, 0.75, fetchMedia);
        const afterSpeak = { ...statuses.at(-1) };
        const source = audio.src;
        if (mode === "pause-startup") await service.resume();
        else { releaseUnlock(); await unlock; }
        // Wait for native playback progress, rather than trusting a mocked
        // play() call or a service status callback.
        const deadline = performance.now() + 3_000;
        while (audio.currentTime < 0.05 && performance.now() < deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, 20));
        }
        return {
          accepted, afterSpeak, startupError, sourcePreserved: audio.src === source,
          currentTime: audio.currentTime, paused: audio.paused, volume: audio.volume,
          status: statuses.at(-1), probeRevocations: revoked.filter((url) => url === probe).length
        };
      } finally {
        service.dispose();
      }
    }, scenario);

    expect(result.accepted).toBe(true);
    expect(result.sourcePreserved).toBe(true);
    expect(result.currentTime).toBeGreaterThanOrEqual(0.05);
    expect(result.paused).toBe(false);
    expect(result.volume).toBe(0.35);
    expect(result.status).toMatchObject({ speaking: true, paused: false });
    expect(result.status?.error).toBeUndefined();
    if (scenario === "pause-startup") {
      expect(result.startupError).toBe("AbortError");
      expect(result.afterSpeak).toMatchObject({ loading: false, speaking: false, paused: true });
      expect(result.afterSpeak.error).toBeUndefined();
    } else {
      expect(result.probeRevocations).toBe(1);
    }
  });
}
