import { describe, expect, it, vi } from "vitest";

import type { VisionWorkerClient } from "./VisionWorkerClient";
import { fitCaptureDimensions, FramePump } from "./FramePump";

function fakeVideo(width = 640, height = 360) {
  let callback: ((now: number, metadata: VideoFrameCallbackMetadata) => void) | undefined;
  const request = vi.fn((next: typeof callback) => {
    callback = next;
    return request.mock.calls.length;
  });
  const cancel = vi.fn();
  const video = {
    readyState: HTMLMediaElement.HAVE_CURRENT_DATA,
    currentTime: 1,
    videoWidth: width,
    videoHeight: height,
    requestVideoFrameCallback: request,
    cancelVideoFrameCallback: cancel
  } as unknown as HTMLVideoElement;
  return { video, request, cancel, fire: (atMs: number) => callback?.(atMs, {} as VideoFrameCallbackMetadata) };
}

function fakeClient() {
  return {
    busy: false,
    process: vi.fn(() => true)
  } as unknown as VisionWorkerClient;
}

describe("FramePump lifecycle", () => {
  it("fits 4:3 and portrait input inside the capture box without distortion", () => {
    expect(fitCaptureDimensions(640, 480, 640, 360)).toEqual({ width: 480, height: 360 });
    expect(fitCaptureDimensions(720, 1280, 640, 360)).toEqual({ width: 203, height: 360 });
    expect(fitCaptureDimensions(1920, 1080, 640, 360)).toEqual({ width: 640, height: 360 });
  });

  it("passes aspect-preserving dimensions to createImageBitmap for a 4:3 camera", async () => {
    const video = fakeVideo(640, 480);
    const client = fakeClient();
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const createBitmap = vi.fn(async () => bitmap);
    vi.stubGlobal("createImageBitmap", createBitmap);
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));

    expect(createBitmap).toHaveBeenCalledWith(
      video.video,
      0,
      0,
      640,
      480,
      { resizeWidth: 480, resizeHeight: 360, resizeQuality: "low" }
    );
  });

  it("passes aspect-preserving dimensions to createImageBitmap for a portrait camera", async () => {
    const video = fakeVideo(720, 1280);
    const client = fakeClient();
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const createBitmap = vi.fn(async () => bitmap);
    vi.stubGlobal("createImageBitmap", createBitmap);
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));

    expect(createBitmap).toHaveBeenCalledWith(
      video.video,
      0,
      0,
      720,
      1280,
      { resizeWidth: 203, resizeHeight: 360, resizeQuality: "low" }
    );
  });

  it("captures preferred quality at a 30 fps cadence", async () => {
    const video = fakeVideo();
    const client = fakeClient();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap)
    );
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));
    video.fire(1_034);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(2));
  });

  it("does not restart an intentionally stopped pump when quality changes", () => {
    const video = fakeVideo();
    const pump = new FramePump(video.video, fakeClient(), "preferred");

    pump.start();
    expect(video.request).toHaveBeenCalledTimes(1);
    pump.stop();
    pump.setQuality("conserve");

    expect(video.request).toHaveBeenCalledTimes(1);
    expect(video.cancel).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale video callback that races with stop and restart", async () => {
    const video = fakeVideo();
    const client = fakeClient();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap)
    );
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    const staleCallback = video.request.mock.calls[0][0] as (
      now: number,
      metadata: VideoFrameCallbackMetadata
    ) => void;
    pump.stop();
    pump.start();

    staleCallback(1_000, {} as VideoFrameCallbackMetadata);
    await Promise.resolve();

    expect(client.process).not.toHaveBeenCalled();
    // Only the new generation owns a scheduled callback; the stale chain must
    // not create a second capture loop after a quick pause/resume.
    expect(video.request).toHaveBeenCalledTimes(2);
  });

  it("closes a late ImageBitmap instead of submitting it after pause", async () => {
    const video = fakeVideo();
    const client = fakeClient();
    const close = vi.fn();
    let resolveBitmap!: (bitmap: ImageBitmap) => void;
    const bitmap = { close } as unknown as ImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(
        () =>
          new Promise<ImageBitmap>((resolve) => {
            resolveBitmap = resolve;
          })
      )
    );
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    pump.stop();
    resolveBitmap(bitmap);
    await Promise.resolve();
    await Promise.resolve();

    expect(client.process).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
