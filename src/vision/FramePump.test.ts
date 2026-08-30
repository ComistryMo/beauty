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
  it("fits landscape and portrait input in the rotated pixel budget without distortion", () => {
    expect(fitCaptureDimensions(640, 480, 640, 360)).toEqual({ width: 480, height: 360 });
    expect(fitCaptureDimensions(720, 1280, 640, 360)).toEqual({ width: 360, height: 640 });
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
      { resizeWidth: 360, resizeHeight: 640, resizeQuality: "low" }
    );
  });

  it("waits for Safari metadata dimensions without counting a capture failure", async () => {
    const video = fakeVideo(0, 0);
    const client = fakeClient();
    const captureFailure = vi.fn();
    const createBitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", createBitmap);
    const pump = new FramePump(video.video, client, "preferred", captureFailure);

    pump.start();
    video.fire(1_000);
    await Promise.resolve();

    expect(createBitmap).not.toHaveBeenCalled();
    expect(client.process).not.toHaveBeenCalled();
    expect(captureFailure).not.toHaveBeenCalled();
  });

  it("tries the resize-only overload before a full-resolution fallback", async () => {
    const video = fakeVideo(3_840, 2_160);
    const client = fakeClient();
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const createBitmap = vi
      .fn()
      .mockRejectedValueOnce(new Error("crop overload unsupported"))
      .mockResolvedValueOnce(bitmap);
    vi.stubGlobal("createImageBitmap", createBitmap);
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));

    expect(createBitmap).toHaveBeenNthCalledWith(2, video.video, {
      resizeWidth: 640,
      resizeHeight: 360,
      resizeQuality: "low"
    });
  });

  it("uses a bounded canvas copy when Safari rejects both video resize overloads", async () => {
    const video = fakeVideo(3_840, 2_160);
    const client = fakeClient();
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage
    } as unknown as CanvasRenderingContext2D);
    const createBitmap = vi
      .fn()
      .mockRejectedValueOnce(new Error("crop overload unsupported"))
      .mockRejectedValueOnce(new Error("resize overload unsupported"))
      .mockResolvedValueOnce(bitmap);
    vi.stubGlobal("createImageBitmap", createBitmap);
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));

    const canvas = createBitmap.mock.calls[2][0] as HTMLCanvasElement;
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
    expect(drawImage).toHaveBeenCalledWith(video.video, 0, 0, 640, 360);
  });

  it("remembers a Safari overload downgrade instead of retrying the rejected crop path", async () => {
    const video = fakeVideo(3_840, 2_160);
    const client = fakeClient();
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const createBitmap = vi
      .fn()
      .mockRejectedValueOnce(new Error("crop overload unsupported"))
      .mockResolvedValue(bitmap);
    vi.stubGlobal("createImageBitmap", createBitmap);
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));
    video.fire(1_034);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(2));

    expect(createBitmap).toHaveBeenCalledTimes(3);
    expect(createBitmap.mock.calls[2]).toEqual([
      video.video,
      { resizeWidth: 640, resizeHeight: 360, resizeQuality: "low" }
    ]);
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

  it("can capture again after restarting while an old bitmap is still pending", async () => {
    const video = fakeVideo();
    const client = fakeClient();
    const firstClose = vi.fn();
    const secondClose = vi.fn();
    const firstBitmap = { close: firstClose } as unknown as ImageBitmap;
    const secondBitmap = { close: secondClose } as unknown as ImageBitmap;
    const resolvers: Array<(bitmap: ImageBitmap) => void> = [];
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(() => new Promise<ImageBitmap>((resolve) => resolvers.push(resolve)))
    );
    const pump = new FramePump(video.video, client, "preferred");

    pump.start();
    video.fire(1_000);
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));

    // Simulate Safari leaving the first capture unresolved while the user
    // pauses and immediately retries the camera/tutorial.
    pump.stop();
    pump.start();
    video.fire(2_000);
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));

    resolvers[1](secondBitmap);
    await vi.waitFor(() => expect(client.process).toHaveBeenCalledTimes(1));
    resolvers[0](firstBitmap);
    await vi.waitFor(() => expect(firstClose).toHaveBeenCalledTimes(1));

    expect(client.process).toHaveBeenCalledWith(secondBitmap, 2_000);
    expect(secondClose).not.toHaveBeenCalled();
  });
});
