import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CameraStage from "./CameraStage";

afterEach(() => vi.restoreAllMocks());

describe("CameraStage", () => {
  it("uses the video's intrinsic orientation before the first vision result arrives", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { container } = render(
      <CameraStage
        snapshot={{ sourceWidth: 640, sourceHeight: 360 }}
        zones={[]}
        guidance={{ activeZoneIds: [], observedZoneIds: [], message: "" }}
        gesture={{ phase: "idle", progress: 0 }}
        gestureEnabled={false}
        cameraLabel="测试镜面"
      />
    );
    const video = container.querySelector("video")!;
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 480 });
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 640 });

    fireEvent.loadedMetadata(video);

    expect(container.querySelector(".camera-stage")).toHaveAttribute(
      "data-source-orientation",
      "portrait"
    );
  });

  it("exposes Hand preparation without hiding the usable mirror", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { container } = render(
      <CameraStage
        snapshot={{ sourceWidth: 640, sourceHeight: 360 }}
        zones={[]}
        guidance={{ activeZoneIds: [], observedZoneIds: [], message: "" }}
        gesture={{ phase: "idle", progress: 0 }}
        gestureEnabled={false}
        analysisStatus="手势准备中 · 位置提示稍候，按钮可用"
        cameraLabel="测试镜面"
      />
    );

    expect(container.querySelector(".camera-analysis-status")).toHaveTextContent("手势准备中");
  });
});
