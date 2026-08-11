import { beforeEach, describe, expect, it, vi } from "vitest";

import { CameraService, detectCameraCapability, mapCameraError } from "./camera";

class FakeTrack extends EventTarget {
  stop = vi.fn();
}

function fakeStream(trackCount = 1): { stream: MediaStream; tracks: FakeTrack[] } {
  const tracks = Array.from({ length: trackCount }, () => new FakeTrack());
  return {
    stream: {
      getTracks: () => tracks as unknown as MediaStreamTrack[],
      getVideoTracks: () => tracks as unknown as MediaStreamTrack[]
    } as MediaStream,
    tracks
  };
}

function installMediaDevices(getUserMedia: ReturnType<typeof vi.fn>, secure = true): void {
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: secure });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia }
  });
  vi.stubGlobal("Worker", class WorkerStub {});
  vi.stubGlobal("createImageBitmap", vi.fn());
  vi.stubGlobal("OffscreenCanvas", class OffscreenCanvasStub {});
}

describe("camera error mapping", () => {
  it.each([
    ["NotAllowedError", "CAMERA_DENIED"],
    ["SecurityError", "CAMERA_DENIED"],
    ["NotFoundError", "CAMERA_NOT_FOUND"],
    ["NotReadableError", "CAMERA_BUSY"],
    ["AbortError", "CAMERA_BUSY"],
    ["OverconstrainedError", "CAMERA_CONSTRAINT_FAILED"],
    ["TimeoutError", "CAMERA_UNKNOWN"]
  ])("maps %s to %s", (name, code) => {
    expect(mapCameraError(new DOMException("failure", name)).code).toBe(code);
  });

  it("maps secure-context and unknown failures", () => {
    const insecure = Object.assign(new Error("insecure"), { code: "SECURE_CONTEXT_REQUIRED" });
    expect(mapCameraError(insecure).code).toBe("SECURE_CONTEXT_REQUIRED");
    const unsupported = Object.assign(new Error("unsupported"), { code: "CAMERA_UNSUPPORTED" });
    expect(mapCameraError(unsupported).code).toBe("CAMERA_UNSUPPORTED");
    expect(mapCameraError(new Error("unknown")).code).toBe("CAMERA_UNKNOWN");
    expect(mapCameraError("unknown").code).toBe("CAMERA_UNKNOWN");
  });
});

describe("camera capability", () => {
  it("reports a secure browser with getUserMedia as available", () => {
    installMediaDevices(vi.fn(), true);
    expect(detectCameraCapability()).toMatchObject({ available: true, code: "AVAILABLE" });
  });

  it("explains why a plain HTTP phone address cannot start the camera", () => {
    installMediaDevices(vi.fn(), false);
    expect(detectCameraCapability()).toMatchObject({
      available: false,
      code: "SECURE_CONTEXT_REQUIRED"
    });
  });

  it("distinguishes an unsupported browser from an insecure connection", () => {
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    expect(detectCameraCapability()).toMatchObject({
      available: false,
      code: "CAMERA_UNSUPPORTED"
    });
  });

  it("keeps the camera available in mirror-only mode when a local-vision API is missing", () => {
    installMediaDevices(vi.fn(), true);
    vi.stubGlobal("OffscreenCanvas", undefined);
    expect(detectCameraCapability()).toMatchObject({
      available: true,
      code: "AVAILABLE",
      visionAvailable: false,
      missingVisionFeatures: ["OffscreenCanvas"]
    });
  });
});

describe("CameraService", () => {
  beforeEach(() => {
    installMediaDevices(vi.fn(), true);
  });

  it("does not request a camera outside a secure context", async () => {
    const getUserMedia = vi.fn();
    installMediaDevices(getUserMedia, false);
    const service = new CameraService();

    await expect(service.request(vi.fn())).rejects.toMatchObject({ code: "SECURE_CONTEXT_REQUIRED" });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("requests video only, exposes the active stream, and stops every track", async () => {
    const { stream, tracks } = fakeStream(2);
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    installMediaDevices(getUserMedia);
    const interrupted = vi.fn();
    const service = new CameraService();

    await expect(service.request(interrupted)).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: false,
        video: expect.objectContaining({ facingMode: { ideal: "user" } })
      })
    );
    expect(service.activeStream).toBe(stream);

    service.stop();
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(service.activeStream).toBeUndefined();

    tracks[0].dispatchEvent(new Event("ended"));
    expect(interrupted).not.toHaveBeenCalled();
  });

  it("retries with broad video constraints after an overconstrained request", async () => {
    const { stream } = fakeStream();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("unsupported", "OverconstrainedError"))
      .mockResolvedValueOnce(stream);
    installMediaDevices(getUserMedia);
    const service = new CameraService();

    await expect(service.request(vi.fn())).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: false, video: true });
  });

  it("does not start the fallback camera request if cancellation arrives with the first constraint error", async () => {
    let rejectRequest!: (error: unknown) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((_resolve, reject) => {
          rejectRequest = reject;
        })
    );
    installMediaDevices(getUserMedia);
    const service = new CameraService();

    const pending = service.request(vi.fn());
    service.cancelPending();
    rejectRequest(new DOMException("unsupported", "OverconstrainedError"));

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("notifies when the active video track ends", async () => {
    const { stream, tracks } = fakeStream(3);
    installMediaDevices(vi.fn().mockResolvedValue(stream));
    const service = new CameraService();
    const interrupted = vi.fn(() => {
      expect(service.activeStream).toBeUndefined();
      expect(tracks[1].stop).toHaveBeenCalledTimes(1);
      expect(tracks[2].stop).toHaveBeenCalledTimes(1);
    });
    await service.request(interrupted);

    tracks[0].dispatchEvent(new Event("ended"));

    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(service.activeStream).toBeUndefined();
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);

    tracks[1].dispatchEvent(new Event("ended"));
    expect(interrupted).toHaveBeenCalledTimes(1);
  });

  it("stops a stream returned after a pending request was cancelled", async () => {
    const { stream, tracks } = fakeStream();
    let resolveRequest!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveRequest = resolve;
        })
    );
    installMediaDevices(getUserMedia);
    const service = new CameraService();

    const pending = service.request(vi.fn());
    service.cancelPending();
    resolveRequest(stream);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);
    expect(service.activeStream).toBeUndefined();
  });

  it("times out a stalled Safari permission request and stops a late stream", async () => {
    vi.useFakeTimers();
    const { stream, tracks } = fakeStream();
    let resolveRequest!: (stream: MediaStream) => void;
    installMediaDevices(vi.fn(() => new Promise<MediaStream>((resolve) => {
      resolveRequest = resolve;
    })));
    const service = new CameraService();

    const pending = service.request(vi.fn());
    const rejection = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;

    resolveRequest(stream);
    await Promise.resolve();
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
