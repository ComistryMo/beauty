export type VisionTimeoutKind = "init" | "frame";

// A cold mobile visit must fetch and compile the self-hosted WASM and face
// model. This can legitimately take tens of seconds over a remote tailnet.
// Keep frame timeouts strict, but do not mistake a slow first download for a
// broken model.
export const VISION_INIT_TIMEOUT_MS = 75_000;

export class VisionWatchdog {
  private initHandle?: number;
  private frameHandle?: number;
  private initToken = 0;
  private frameToken = 0;

  constructor(private readonly onTimeout: (kind: VisionTimeoutKind) => void) {}

  armInit(timeoutMs = VISION_INIT_TIMEOUT_MS): void {
    this.clearInit();
    const token = ++this.initToken;
    this.initHandle = window.setTimeout(() => {
      if (token !== this.initToken) return;
      this.initHandle = undefined;
      this.onTimeout("init");
    }, timeoutMs);
  }

  markReady(): void {
    this.clearInit();
  }

  armFrame(timeoutMs = 2_000): void {
    this.clearFrame();
    const token = ++this.frameToken;
    this.frameHandle = window.setTimeout(() => {
      if (token !== this.frameToken) return;
      this.frameHandle = undefined;
      this.onTimeout("frame");
    }, timeoutMs);
  }

  markResult(): void {
    this.clearFrame();
  }

  dispose(): void {
    this.clearInit();
    this.clearFrame();
  }

  private clearInit(): void {
    this.initToken += 1;
    if (this.initHandle !== undefined) window.clearTimeout(this.initHandle);
    this.initHandle = undefined;
  }

  private clearFrame(): void {
    this.frameToken += 1;
    if (this.frameHandle !== undefined) window.clearTimeout(this.frameHandle);
    this.frameHandle = undefined;
  }
}
