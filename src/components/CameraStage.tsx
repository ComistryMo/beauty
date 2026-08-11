import { forwardRef, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  GestureState,
  GuidanceProgress,
  RuntimeTargetZone,
  VisionSnapshot
} from "../domain/types";
import { mapPointToStage } from "../vision/geometry";
import { GESTURE_SAFE_ZONES } from "../vision/gesture";

interface CameraStageProps {
  snapshot: VisionSnapshot;
  zones: RuntimeTargetZone[];
  guidance: GuidanceProgress;
  gesture: GestureState;
  gestureEnabled: boolean;
  showPreflightGuide?: boolean;
  paused?: boolean;
  cameraLabel: string;
}

const CameraStage = forwardRef<HTMLVideoElement, CameraStageProps>(function CameraStage(
  {
    snapshot,
    zones,
    guidance,
    gesture,
    gestureEnabled,
    showPreflightGuide = false,
    paused = false,
    cameraLabel
  },
  videoRef
) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef<() => void>(() => undefined);
  const [cameraHeight, setCameraHeight] = useState(58);
  const stageStyle = {
    "--camera-user-height": `${cameraHeight}dvh`
  } as CSSProperties;

  const draw = useCallback(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));
    // Assigning width/height recreates the backing store and resets the 2D
    // context. Vision results arrive many times per second, so resize only when
    // the stage or DPR actually changed; ordinary frames just clear and redraw.
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const sourceWidth = snapshot.sourceWidth || 640;
    const sourceHeight = snapshot.sourceHeight || 360;
    const active = new Set(guidance.activeZoneIds);
    const observed = new Set(guidance.observedZoneIds);
    const stale = snapshot.faceAtMs !== undefined && performance.now() - snapshot.faceAtMs > 250;

    if (showPreflightGuide) {
      context.save();
      context.strokeStyle = "rgba(255,255,255,0.9)";
      context.lineWidth = 3;
      context.setLineDash([10, 8]);
      context.beginPath();
      context.ellipse(width / 2, height / 2, width * 0.19, height * 0.36, 0, 0, Math.PI * 2);
      context.stroke();
      context.restore();
    }

    if (gestureEnabled) {
      context.save();
      context.fillStyle = "rgba(246, 230, 190, 0.16)";
      context.strokeStyle = "rgba(255, 232, 167, 0.85)";
      context.setLineDash([8, 6]);
      context.lineWidth = 2;
      for (const zone of GESTURE_SAFE_ZONES) {
        const topLeft = mapPointToStage({ x: zone.x, y: zone.y, z: 0 }, sourceWidth, sourceHeight, width, height, false);
        const bottomRight = mapPointToStage(
          { x: zone.x + zone.width, y: zone.y + zone.height, z: 0 },
          sourceWidth,
          sourceHeight,
          width,
          height,
          false
        );
        context.fillRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
        context.strokeRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
      }
      context.restore();
    }

    for (const zone of zones) {
      const color = observed.has(zone.id) ? "#54d89a" : active.has(zone.id) ? "#ffd166" : "#ff8fb1";
      context.save();
      context.strokeStyle = stale ? "rgba(255,255,255,0.36)" : color;
      context.fillStyle = stale ? "rgba(255,255,255,0.05)" : `${color}26`;
      context.lineWidth = active.has(zone.id) ? 5 : 3;
      context.shadowColor = "rgba(0,0,0,0.72)";
      context.shadowBlur = 4;
      if (stale) context.setLineDash([8, 8]);

      if (zone.kind === "ellipse") {
        const center = mapPointToStage(zone.center, sourceWidth, sourceHeight, width, height);
        const radiusXPoint = mapPointToStage(
          { ...zone.center, x: zone.center.x + zone.radiusX },
          sourceWidth,
          sourceHeight,
          width,
          height
        );
        const radiusYPoint = mapPointToStage(
          { ...zone.center, y: zone.center.y + zone.radiusY },
          sourceWidth,
          sourceHeight,
          width,
          height
        );
        context.beginPath();
        context.ellipse(center.x, center.y, Math.abs(radiusXPoint.x - center.x), Math.abs(radiusYPoint.y - center.y), 0, 0, Math.PI * 2);
        context.fill();
        context.stroke();
      } else {
        const points = zone.points.map((point) => mapPointToStage(point, sourceWidth, sourceHeight, width, height));
        if (points.length) {
          context.beginPath();
          context.moveTo(points[0].x, points[0].y);
          points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
          if (zone.kind === "polygon") {
            context.closePath();
            context.fill();
          }
          context.stroke();
        }
      }
      context.restore();
    }

    if (gesture.phase === "holding" && gesture.palm) {
      const palm = mapPointToStage(gesture.palm, sourceWidth, sourceHeight, width, height, false);
      context.save();
      context.lineWidth = 7;
      context.strokeStyle = "rgba(255,255,255,0.36)";
      context.beginPath();
      context.arc(palm.x, palm.y, 34, -Math.PI / 2, Math.PI * 1.5);
      context.stroke();
      context.strokeStyle = "#ffd166";
      context.beginPath();
      context.arc(palm.x, palm.y, 34, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * gesture.progress);
      context.stroke();
      context.restore();
    }
  }, [gesture, gestureEnabled, guidance.activeZoneIds, guidance.observedZoneIds, showPreflightGuide, snapshot, zones]);

  drawRef.current = draw;

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (snapshot.faceAtMs === undefined) return;
    const remainingMs = Math.max(0, 251 - (performance.now() - snapshot.faceAtMs));
    const handle = window.setTimeout(() => drawRef.current(), remainingMs);
    return () => window.clearTimeout(handle);
  }, [snapshot.faceAtMs]);

  return (
    <section className="camera-shell" aria-label="实时镜面画面">
      <div
        className="camera-stage"
        ref={stageRef}
        style={stageStyle}
        data-source-orientation={snapshot.sourceHeight > snapshot.sourceWidth ? "portrait" : "landscape"}
      >
        <video ref={videoRef} className="camera-video" autoPlay playsInline muted aria-label={cameraLabel} />
        <canvas ref={canvasRef} className="camera-overlay" aria-hidden="true" />
        <div
          className="camera-status"
          role="status"
          aria-label="摄像头使用中；画面仅在本机内存处理"
        >
          <span className="camera-dot" aria-hidden="true" /> 摄像头使用中
          <span className="camera-status-detail" aria-hidden="true"> · 画面仅在本机内存处理</span>
        </div>
        {paused && <div className="camera-paused">分析已暂停</div>}
      </div>
      <div className="camera-size-controls">
        <label htmlFor="camera-height">镜面大小</label>
        <input
          id="camera-height"
          type="range"
          min="38"
          max="68"
          step="2"
          value={cameraHeight}
          onChange={(event) => setCameraHeight(Number(event.target.value))}
          aria-valuetext={`${cameraHeight}% 屏幕高度`}
        />
        <output htmlFor="camera-height">{cameraHeight}%</output>
        <button className="camera-size-reset" type="button" onClick={() => setCameraHeight(58)}>恢复</button>
      </div>
      <p className="camera-equivalent">
        {zones.length ? `当前显示 ${zones.map((zone) => zone.label).join("、")}。` : "当前没有需要追踪的化妆区域。"}
        {gestureEnabled && gesture.phase === "holding" ? ` 张掌保持进度 ${Math.round(gesture.progress * 100)}%。` : ""}
      </p>
    </section>
  );
});

export default CameraStage;
