export type CameraErrorCode =
  | "SECURE_CONTEXT_REQUIRED"
  | "CAMERA_UNSUPPORTED"
  | "CAMERA_DENIED"
  | "CAMERA_NOT_FOUND"
  | "CAMERA_BUSY"
  | "CAMERA_CONSTRAINT_FAILED"
  | "CAMERA_INTERRUPTED"
  | "CAMERA_UNKNOWN";

export interface CameraFailure {
  code: CameraErrorCode;
  title: string;
  message: string;
}

export type CameraCapability =
  | {
      available: true;
      code: "AVAILABLE";
      message: string;
    }
  | {
      available: false;
      code: "SECURE_CONTEXT_REQUIRED" | "CAMERA_UNSUPPORTED";
      message: string;
    };

const constraints: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: "user" },
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30, max: 30 }
  }
};

/**
 * Report whether this page can ask for a camera before the user presses the
 * consent button. A phone opening a PC's plain HTTP LAN address is not a
 * secure context even though the same app works at localhost on the PC.
 */
export function detectCameraCapability(): CameraCapability {
  if (typeof window === "undefined" || !window.isSecureContext) {
    return {
      available: false,
      code: "SECURE_CONTEXT_REQUIRED",
      message: "当前地址只能阅读无相机教程。手机实时镜面需要 HTTPS；Android 也可通过 USB 端口转发后访问手机自己的 localhost。"
    };
  }
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    return {
      available: false,
      code: "CAMERA_UNSUPPORTED",
      message: "当前浏览器没有提供网页摄像头能力。请改用最新版系统 Chrome 或 Safari，或继续使用无相机教程。"
    };
  }
  if (
    typeof Worker === "undefined" ||
    typeof WebAssembly === "undefined" ||
    typeof createImageBitmap !== "function" ||
    typeof OffscreenCanvas === "undefined"
  ) {
    return {
      available: false,
      code: "CAMERA_UNSUPPORTED",
      message: "当前浏览器缺少本地视觉分析所需能力。请升级系统 Chrome 或 Safari，或继续使用无相机教程。"
    };
  }
  return {
    available: true,
    code: "AVAILABLE",
    message: "当前连接可以申请前置摄像头；只有点击下方按钮后才会出现系统授权窗口。"
  };
}

export function mapCameraError(error: unknown): CameraFailure {
  if (
    error instanceof Error &&
    "code" in error &&
    (error as Error & { code?: string }).code === "SECURE_CONTEXT_REQUIRED"
  ) {
    return {
      code: "SECURE_CONTEXT_REQUIRED",
      title: "当前页面不能使用摄像头",
      message: "实时镜面需要 HTTPS 安全连接。请使用正式 HTTPS 地址，或继续使用无相机教程。"
    };
  }
  if (
    error instanceof Error &&
    "code" in error &&
    (error as Error & { code?: string }).code === "CAMERA_UNSUPPORTED"
  ) {
    return {
      code: "CAMERA_UNSUPPORTED",
      title: "当前浏览器不支持实时镜面",
      message: "请使用最新版系统 Chrome 或 Safari 打开，或继续使用无相机教程。"
    };
  }
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return {
        code: "CAMERA_DENIED",
        title: "摄像头权限未开启",
        message: "您可以在浏览器地址栏的权限设置中重新允许，或直接使用无相机教程。"
      };
    case "NotFoundError":
      return {
        code: "CAMERA_NOT_FOUND",
        title: "没有找到摄像头",
        message: "请检查设备连接；即使没有摄像头，也能继续阅读完整教程。"
      };
    case "NotReadableError":
    case "AbortError":
      return {
        code: "CAMERA_BUSY",
        title: "摄像头暂时无法使用",
        message: "摄像头可能被其他程序占用。关闭其他相机应用后重试，或进入无相机教程。"
      };
    case "OverconstrainedError":
      return {
        code: "CAMERA_CONSTRAINT_FAILED",
        title: "摄像头参数不兼容",
        message: "系统已尝试使用更通用的相机设置。您仍可重试或进入无相机教程。"
      };
    default:
      return {
        code: "CAMERA_UNKNOWN",
        title: "摄像头启动失败",
        message: "当前无法启动实时镜面模式。无相机教程仍然可用。"
      };
  }
}

export class CameraService {
  private stream?: MediaStream;
  private requestGeneration = 0;
  private onInterrupted?: () => void;
  private trackEndedHandlers = new WeakMap<MediaStreamTrack, EventListener>();

  async request(onInterrupted: () => void): Promise<MediaStream> {
    const capability = detectCameraCapability();
    if (!capability.available) {
      throw Object.assign(new Error(capability.message), { code: capability.code });
    }
    this.stop();
    const generation = ++this.requestGeneration;
    this.onInterrupted = onInterrupted;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      this.throwIfRequestCancelled(generation);
      if (error instanceof DOMException && error.name === "OverconstrainedError") {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        } catch (fallbackError) {
          this.throwIfRequestCancelled(generation);
          throw fallbackError;
        }
      } else {
        throw error;
      }
    }
    if (generation !== this.requestGeneration) {
      this.stopStream(stream);
      this.throwCancelledError();
    }
    this.stream = stream;
    for (const track of stream.getVideoTracks()) {
      const handler = () => this.handleTrackEnded(stream);
      this.trackEndedHandlers.set(track, handler);
      track.addEventListener("ended", handler, { once: true });
    }
    return stream;
  }

  cancelPending(): void {
    this.requestGeneration += 1;
  }

  stop(): void {
    this.requestGeneration += 1;
    const stream = this.stream;
    this.stream = undefined;
    this.onInterrupted = undefined;
    if (stream) this.stopStream(stream);
  }

  get activeStream(): MediaStream | undefined {
    return this.stream;
  }

  private handleTrackEnded(stream: MediaStream): void {
    if (this.stream !== stream) return;
    this.stream = undefined;
    const onInterrupted = this.onInterrupted;
    this.onInterrupted = undefined;
    this.stopStream(stream);
    onInterrupted?.();
  }

  private stopStream(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      const handler = this.trackEndedHandlers.get(track);
      if (handler) {
        track.removeEventListener("ended", handler);
        this.trackEndedHandlers.delete(track);
      }
      track.stop();
    }
  }

  private throwIfRequestCancelled(generation: number): void {
    if (generation !== this.requestGeneration) this.throwCancelledError();
  }

  private throwCancelledError(): never {
    throw new DOMException("Camera request was cancelled", "AbortError");
  }
}
