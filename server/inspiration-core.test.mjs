import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importInspiration, inspectImageBuffer } from "./inspiration-core.mjs";

const { ocrWorker, createOcrWorker, createOcrHost } = vi.hoisted(() => ({
  ocrWorker: { recognize: vi.fn(), terminate: vi.fn() },
  createOcrWorker: vi.fn(),
  createOcrHost: vi.fn()
}));
vi.mock("./ocr-process.mjs", () => ({ createOcrProcess: createOcrHost }));

function mockHost(creation) {
  let closed = false;
  let worker;
  let resolveReady;
  let rejectReady;
  let rejectRecognition;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void ready.catch(() => undefined);
  const host = {
    ready,
    get closed() { return closed; },
    get stopping() { return false; },
    recognize: vi.fn((...args) => new Promise((resolve, reject) => {
      rejectRecognition = reject;
      worker.recognize(...args).then(resolve, reject);
    })),
    terminate: vi.fn(async () => {
      if (closed) return;
      closed = true;
      const error = Object.assign(new Error("Local OCR disposed"), { code: "OCR_DISPOSED" });
      rejectReady(error);
      rejectRecognition?.(error);
      await worker?.terminate();
    })
  };
  creation.then((created) => {
    if (closed) return;
    worker = created;
    resolveReady(host);
  }, rejectReady);
  return host;
}

function pageResponse(noteData) {
  const html = `<html><script>window.__SETUP_SERVER_STATE__=${JSON.stringify({
    LAUNCHER_SSR_STORE_PAGE_DATA: { noteData }
  })}</script></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
}

function pngBuffer(width = 32, height = 24) {
  const buffer = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

beforeEach(() => {
  createOcrWorker.mockReset().mockResolvedValue(ocrWorker);
  createOcrHost.mockReset().mockImplementation(() => mockHost(createOcrWorker()));
  ocrWorker.recognize.mockReset().mockResolvedValue({ data: { text: "少量气垫完成底妆，再画眉和薄涂口红。", confidence: 90 } });
  ocrWorker.terminate.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function screenshot(width) {
  return { name: `capture-${width}.png`, type: "image/png", dataBase64: pngBuffer(width).toString("base64") };
}

function pendingResponse(init, { chunk = new Uint8Array([1]), onCancel } = {}) {
  const cancel = vi.fn(onCancel);
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(chunk); },
    cancel
  }), init);
  return { response, cancel };
}

describe("controlled inspiration importer", () => {
  it("validates encoded image type and rejects excessive pixel dimensions before decoding", () => {
    expect(inspectImageBuffer(pngBuffer())).toEqual({ type: "image/png", width: 32, height: 24 });
    expect(() => inspectImageBuffer(Buffer.from("not-an-image"))).toThrow("图片格式或尺寸信息无法识别");
    expect(() => inspectImageBuffer(pngBuffer(8_000, 8_000))).toThrow("超过 Demo 的安全像素限制");
  });

  it("rejects a screenshot whose declared type does not match its encoded content", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => pageResponse({
      noteId: "demo-note",
      title: "测试",
      desc: "轻薄底妆。",
      imageList: []
    })));
    await expect(importInspiration({
      url: "https://www.xiaohongshu.com/explore/demo-note",
      screenshots: [{ name: "fake.jpg", type: "image/jpeg", dataBase64: pngBuffer().toString("base64") }]
    })).rejects.toMatchObject({ code: "SCREENSHOT_TYPE_MISMATCH" });
  });

  it("extracts public text and makeup topics without invoking OCR when no images exist", async () => {
    const fetchMock = vi.fn(async () => pageResponse({
      noteId: "demo-note",
      title: "十分钟通勤妆",
      desc: "妆前防晒后，少量气垫完成底妆。沿眉形画眉，再轻拍腮红并薄涂口红。",
      imageList: []
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await importInspiration({ url: "https://www.xiaohongshu.com/explore/demo-note" });
    expect(result.source.title).toBe("十分钟通勤妆");
    expect(result.source.methods).toEqual(["public_text"]);
    expect(result.topics.map((topic) => topic.id)).toEqual(["prep", "base", "brow", "blush", "lip"]);
    expect(result.ocr).toEqual([]);
  });

  it("skips remote image downloads when public text already covers enough modules", async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes("/explore/")) return pageResponse({
        noteId: "text-complete",
        title: "完整文字教程",
        desc: "少量气垫完成底妆。沿眉形画眉，再轻拍腮红并薄涂口红。",
        imageList: [{ url: "https://sns-img-qc.xhscdn.com/unused.png" }]
      });
      throw new Error("remote image should not be requested");
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await importInspiration({ url: "https://www.xiaohongshu.com/explore/text-complete" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.processing.remoteImageCount).toBe(0);
    expect(result.source.methods).toEqual(["public_text"]);
  });

  it("blocks a redirect away from the platform allowlist", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: "http://127.0.0.1/private" }
    })));
    await expect(importInspiration({ url: "http://xhslink.cn/o/demo" })).rejects.toMatchObject({ code: "UNSAFE_REDIRECT" });
  });

  it("continues with user text when the public page cannot be fetched", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network unavailable");
    }));
    const result = await importInspiration({
      url: "https://xhslink.cn/o/demo",
      userText: "先少量气垫完成底妆，再画眉、轻拍腮红，最后薄涂口红。"
    });
    expect(result.source.pageStatus).toBe("unavailable");
    expect(result.source.methods).toEqual(["user_text"]);
    expect(result.topics.map((topic) => topic.id)).toEqual(["base", "brow", "blush", "lip"]);
    expect(result.topics.every((topic) => topic.evidenceIds.includes("user-text"))).toBe(true);
    expect(result.warnings[0]).toContain("已继续使用你提供的文字或截图");
  });

  it("supports text-only import when the user cannot provide a platform link", async () => {
    const result = await importInspiration({
      userText: "少量气垫完成底妆，再画眉、轻拍腮红，最后薄涂口红。"
    });
    expect(result.source.pageStatus).toBe("unavailable");
    expect(result.source.pageMessage).toContain("未提供公开链接");
    expect(result.source.canonicalUrl).toMatch(/^urn:wujie:inspiration:/);
    expect(result.source.methods).toEqual(["user_text"]);
    expect(result.topics.map((topic) => topic.id)).toEqual(["base", "brow", "blush", "lip"]);
  });

  it("requires at least one source of evidence", async () => {
    await expect(importInspiration({})).rejects.toMatchObject({ code: "MISSING_EVIDENCE" });
  });

  it("still fails if the page is unavailable and the user supplied no fallback evidence", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network unavailable");
    }));
    await expect(importInspiration({ url: "https://xhslink.cn/o/demo" }))
      .rejects.toThrow("network unavailable");
  });

  it("does not continue to OCR or LLM after the caller cancels", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = importInspiration({
      url: "https://xhslink.cn/o/demo",
      userText: "少量气垫完成底妆，再画眉、腮红和口红。",
      useLlm: true,
      signal: controller.signal
    });
    controller.abort(new Error("test cancellation"));
    await expect(pending).rejects.toThrow("test cancellation");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a queued OCR cancellation immediately without recognizing it or terminating another import", async () => {
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    ocrWorker.recognize.mockImplementationOnce(() => firstGate);
    const first = importInspiration({ screenshots: [screenshot(32)] });
    await vi.waitFor(() => expect(ocrWorker.recognize).toHaveBeenCalledTimes(1));

    const controller = new AbortController();
    const reason = new Error("queued import cancelled");
    let cancellation;
    const cancelled = importInspiration({ screenshots: [screenshot(33)], signal: controller.signal })
      .then(() => undefined, (error) => { cancellation = error; });
    controller.abort(reason);

    try {
      await vi.waitFor(() => expect(cancellation).toBe(reason), { timeout: 100, interval: 5 });
      expect(ocrWorker.recognize).toHaveBeenCalledTimes(1);
      expect(ocrWorker.terminate).not.toHaveBeenCalled();
    } finally {
      releaseFirst({ data: { text: "少量气垫完成底妆，再画眉和薄涂口红。", confidence: 90 } });
      await first;
      await cancelled;
    }

    await importInspiration({ screenshots: [screenshot(34)] });
    expect(ocrWorker.recognize).toHaveBeenCalledTimes(2);
    expect(ocrWorker.recognize.mock.calls.map(([buffer]) => buffer.readUInt32BE(16))).toEqual([32, 34]);
    expect(ocrWorker.terminate).not.toHaveBeenCalled();
  });

  it("keeps shared OCR serialized when an active caller cancels before recognition finishes", async () => {
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    ocrWorker.recognize.mockImplementationOnce(() => firstGate);
    const controller = new AbortController();
    const reason = new Error("active import cancelled");
    let cancellation;
    const first = importInspiration({ screenshots: [screenshot(40)], signal: controller.signal })
      .then(() => undefined, (error) => { cancellation = error; });
    await vi.waitFor(() => expect(ocrWorker.recognize).toHaveBeenCalledTimes(1));
    controller.abort(reason);
    const second = importInspiration({ screenshots: [screenshot(41)] });

    try {
      await vi.waitFor(() => expect(cancellation).toBe(reason), { timeout: 100, interval: 5 });
      expect(ocrWorker.recognize).toHaveBeenCalledTimes(1);
      expect(ocrWorker.terminate).not.toHaveBeenCalled();
    } finally {
      releaseFirst({ data: { text: "少量气垫完成底妆，再画眉和薄涂口红。", confidence: 90 } });
      await first;
      await second;
    }
    expect(ocrWorker.recognize).toHaveBeenCalledTimes(2);
    expect(ocrWorker.terminate).not.toHaveBeenCalled();
  });

  it("creates a fresh OCR Worker after the first cold recognition times out", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const coldWorker = {
      recognize: vi.fn()
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockRejectedValue(new Error("terminated worker reused")),
      terminate: vi.fn().mockResolvedValue(undefined)
    };
    const replacement = {
      recognize: vi.fn().mockResolvedValue({ data: { text: "少量气垫完成底妆，再画眉和薄涂口红。", confidence: 90 } }),
      terminate: vi.fn().mockResolvedValue(undefined)
    };
    createOcrWorker.mockResolvedValueOnce(coldWorker).mockResolvedValueOnce(replacement);
    const { importInspiration: coldImport } = await import("./inspiration-core.mjs");
    const first = coldImport({ screenshots: [screenshot(48)], userText: "少量气垫完成底妆。" });
    await vi.advanceTimersByTimeAsync(20_000);
    await first;
    expect(coldWorker.terminate).toHaveBeenCalledOnce();

    const second = coldImport({ screenshots: [screenshot(49)] }).then((value) => value, (error) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(createOcrWorker).toHaveBeenCalledTimes(2);
    expect(replacement.recognize).toHaveBeenCalledOnce();
    expect(coldWorker.recognize).toHaveBeenCalledOnce();
    await expect(second).resolves.toMatchObject({ ocr: [expect.objectContaining({ confidence: 90 })] });
  });

  it("disposes a pending warm-up without waiting for model initialization", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    let finishInitialization;
    createOcrWorker.mockImplementationOnce(() => new Promise((resolve) => { finishInitialization = resolve; }));
    const { warmOcr, disposeOcr } = await import("./inspiration-core.mjs");
    const warming = warmOcr();
    await vi.advanceTimersByTimeAsync(0);
    expect(createOcrWorker).toHaveBeenCalledOnce();
    let disposed = false;
    const disposing = disposeOcr().then(() => { disposed = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(disposed).toBe(true);
    await disposing;
    await expect(warming).resolves.toBe(false);
    // A late completion cannot reopen admission after shutdown.
    finishInitialization(ocrWorker);
    await vi.advanceTimersByTimeAsync(0);
    await expect(warmOcr()).resolves.toBe(false);
    expect(createOcrWorker).toHaveBeenCalledOnce();
  });

  it("retries initialization only after the failed process has confirmed exit", async () => {
    vi.resetModules();
    const failure = Promise.reject(Object.assign(new Error("Local OCR initialization timed out"), { code: "OCR_INIT_TIMEOUT" }));
    void failure.catch(() => undefined);
    createOcrHost.mockReturnValueOnce({ ready: failure, closed: true, stopping: false });
    const { warmOcr } = await import("./inspiration-core.mjs");
    await expect(warmOcr()).resolves.toBe(false);
    await expect(warmOcr()).resolves.toBe(true);
    expect(createOcrHost).toHaveBeenCalledTimes(2);
  });

  it("releases the OCR queue after failed initialization so the next import can retry", async () => {
    vi.resetModules();
    let failInitialization;
    const failed = { closed: false, stopping: false, ready: new Promise((_resolve, reject) => { failInitialization = reject; }) };
    createOcrHost.mockReturnValueOnce(failed);
    const { importInspiration: queuedImport } = await import("./inspiration-core.mjs");
    const first = queuedImport({ screenshots: [screenshot(55)], userText: "少量气垫完成底妆。" });
    const second = queuedImport({ screenshots: [screenshot(56)] });
    await vi.waitFor(() => expect(createOcrHost).toHaveBeenCalledOnce());
    expect(ocrWorker.recognize).not.toHaveBeenCalled();
    failed.closed = true;
    failInitialization(Object.assign(new Error("Local OCR initialization timed out"), { code: "OCR_INIT_TIMEOUT" }));
    const [fallback, retried] = await Promise.all([first, second]);
    expect(fallback.ocr).toEqual([]);
    expect(retried.ocr).toHaveLength(1);
    expect(createOcrHost).toHaveBeenCalledTimes(2);
    expect(ocrWorker.recognize.mock.calls.map(([buffer]) => buffer.readUInt32BE(16))).toEqual([56]);
  });

  it("replaces a cached host that exits while idle", async () => {
    vi.resetModules();
    const exited = { closed: false, stopping: false };
    exited.ready = Promise.resolve(exited);
    createOcrHost.mockReturnValueOnce(exited);
    const { warmOcr } = await import("./inspiration-core.mjs");
    await expect(warmOcr()).resolves.toBe(true);
    exited.closed = true;
    await expect(warmOcr()).resolves.toBe(true);
    expect(createOcrHost).toHaveBeenCalledTimes(2);
  });

  it("does not spawn a replacement until an unconfirmed failed shutdown eventually exits", async () => {
    vi.resetModules();
    const failure = Promise.reject(Object.assign(new Error("Local OCR process did not confirm exit"), { code: "OCR_STOP_FAILED" }));
    void failure.catch(() => undefined);
    const quarantined = { ready: failure, closed: false, stopping: true };
    createOcrHost.mockReturnValueOnce(quarantined);
    const { warmOcr } = await import("./inspiration-core.mjs");
    await expect(warmOcr()).resolves.toBe(false);
    await expect(warmOcr()).resolves.toBe(false);
    expect(createOcrHost).toHaveBeenCalledOnce();
    quarantined.closed = true;
    quarantined.stopping = false;
    await expect(warmOcr()).resolves.toBe(true);
    expect(createOcrHost).toHaveBeenCalledTimes(2);
  });

  it("quarantines a recognition timeout if its process cannot confirm shutdown", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const stuck = {
      closed: false,
      stopping: false,
      recognize: vi.fn(() => new Promise(() => {})),
      terminate: vi.fn(async () => {
        stuck.stopping = true;
        throw Object.assign(new Error("Local OCR process did not confirm exit"), { code: "OCR_STOP_FAILED" });
      })
    };
    stuck.ready = Promise.resolve(stuck);
    createOcrHost.mockReturnValueOnce(stuck);
    const { importInspiration: queuedImport, warmOcr } = await import("./inspiration-core.mjs");
    const first = queuedImport({ screenshots: [screenshot(57)], userText: "少量气垫完成底妆。" });
    const second = queuedImport({ screenshots: [screenshot(58)], userText: "沿眉形画眉。" });
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all([first, second]);
    expect(stuck.terminate).toHaveBeenCalledOnce();
    expect(stuck.recognize).toHaveBeenCalledOnce();
    expect(createOcrHost).toHaveBeenCalledOnce();
    await expect(warmOcr()).resolves.toBe(false);
    stuck.closed = true;
    stuck.stopping = false;
    await expect(warmOcr()).resolves.toBe(true);
    expect(createOcrHost).toHaveBeenCalledTimes(2);
  });

  it("does not let queued images recreate OCR after disposal", async () => {
    vi.resetModules();
    const { importInspiration: queuedImport, disposeOcr, warmOcr } = await import("./inspiration-core.mjs");
    ocrWorker.recognize.mockImplementationOnce(() => new Promise(() => {}));
    const first = queuedImport({ screenshots: [screenshot(50)], userText: "少量气垫完成底妆。" });
    await vi.waitFor(() => expect(ocrWorker.recognize).toHaveBeenCalledOnce());
    const second = queuedImport({ screenshots: [screenshot(51)], userText: "沿眉形画眉。" });
    await disposeOcr();
    await Promise.all([first, second]);
    expect(ocrWorker.recognize).toHaveBeenCalledOnce();
    expect(createOcrHost).toHaveBeenCalledOnce();
    expect(ocrWorker.terminate).toHaveBeenCalledOnce();
    await expect(warmOcr()).resolves.toBe(false);
  });

  it("cancels an initialization waiter without stopping the shared warm-up or another import", async () => {
    vi.resetModules();
    let finishInitialization;
    createOcrWorker.mockImplementationOnce(() => new Promise((resolve) => { finishInitialization = resolve; }));
    const { importInspiration: coldImport } = await import("./inspiration-core.mjs");
    const first = coldImport({ screenshots: [screenshot(52)] });
    const controller = new AbortController();
    const reason = new Error("cancel waiting for local OCR");
    const second = coldImport({ screenshots: [screenshot(53)], signal: controller.signal }).catch((error) => error);
    await vi.waitFor(() => expect(createOcrWorker).toHaveBeenCalledOnce());
    controller.abort(reason);
    await expect(second).resolves.toBe(reason);
    expect(ocrWorker.terminate).not.toHaveBeenCalled();
    expect(ocrWorker.recognize).not.toHaveBeenCalled();
    finishInitialization(ocrWorker);
    await first;
    await coldImport({ screenshots: [screenshot(54)] });
    expect(createOcrWorker).toHaveBeenCalledOnce();
    expect(ocrWorker.recognize.mock.calls.map(([buffer]) => buffer.readUInt32BE(16))).toEqual([52, 54]);
    expect(ocrWorker.terminate).not.toHaveBeenCalled();
  });

  it("starts remote image downloads concurrently and blocks redirects away from the image allowlist", async () => {
    let imageCalls = 0;
    let releaseImages;
    const imageGate = new Promise((resolve) => { releaseImages = resolve; });
    const fetchMock = vi.fn(async (url) => {
      const target = String(url);
      if (target.includes("/explore/")) {
        return pageResponse({
          noteId: "demo-note",
          title: "并发下载测试",
          desc: "自然眉和腮红。",
          imageList: [
            { url: "https://sns-img-qc.xhscdn.com/one.png" },
            { url: "https://sns-img-qc.xhscdn.com/two.png" }
          ]
        });
      }
      imageCalls += 1;
      await imageGate;
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = importInspiration({ url: "https://www.xiaohongshu.com/explore/demo-note" });
    await vi.waitFor(() => expect(imageCalls).toBe(2));
    releaseImages();
    const result = await pending;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.warnings.filter((warning) => warning.includes("帖子图片"))).toHaveLength(2);
    expect(result.source.methods).toEqual(["public_text"]);
  });
});

describe("upstream inspiration response cleanup", () => {
  const pageUrl = "https://www.xiaohongshu.com/explore/body-cleanup";
  const imageUrl = "https://sns-img-qc.xhscdn.com/body-cleanup.png";
  const note = { title: "资源清理测试", desc: "沿眉形轻扫。", imageList: [] };
  const imagePage = () => pageResponse({ ...note, imageList: [{ url: imageUrl }] });

  it("cancels each public-page redirect body before following the next hop", async () => {
    const first = pendingResponse({ status: 302, headers: { location: pageUrl } });
    const second = pendingResponse({ status: 307, headers: { location: `${pageUrl}?final=1` } });
    const cancellationAtNextHop = [];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(first.response)
      .mockImplementationOnce(async () => {
        cancellationAtNextHop.push(first.cancel.mock.calls.length);
        return second.response;
      })
      .mockImplementationOnce(async () => {
        cancellationAtNextHop.push(second.cancel.mock.calls.length);
        return pageResponse(note);
      });
    vi.stubGlobal("fetch", fetchMock);

    const result = await importInspiration({ url: "https://xhslink.cn/body-cleanup" });
    expect(result.source.pageStatus).toBe("read");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(cancellationAtNextHop).toEqual([1, 1]);
  });

  it.each([
    ["missing redirect location", { status: 302 }, { code: "BAD_REDIRECT" }],
    ["off-platform redirect", { status: 302, headers: { location: "http://127.0.0.1/private" } }, { code: "UNSAFE_REDIRECT" }],
    ["invalid redirect URL", { status: 302, headers: { location: "http://[" } }, { name: "TypeError" }],
    ["HTTP rejection", { status: 503 }, { code: "SOURCE_UNAVAILABLE" }],
    ["unexpected content type", { headers: { "content-type": "application/json" } }, { code: "UNEXPECTED_CONTENT" }],
    ["excessive declared size", { headers: { "content-type": "text/html", "content-length": String(2 * 1024 * 1024 + 1) } }, { code: "SOURCE_TOO_LARGE" }]
  ])("cancels a public-page body after %s", async (_label, init, expectedError) => {
    const { response, cancel } = pendingResponse(init);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(importInspiration({ url: pageUrl })).rejects.toMatchObject(expectedError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
  });

  it("cancels all bodies when the public-page redirect limit is reached", async () => {
    const redirects = Array.from({ length: 6 }, () => pendingResponse({ status: 302, headers: { location: pageUrl } }));
    const fetchMock = vi.fn();
    for (const item of redirects) fetchMock.mockResolvedValueOnce(item.response);
    vi.stubGlobal("fetch", fetchMock);

    await expect(importInspiration({ url: pageUrl })).rejects.toMatchObject({ code: "TOO_MANY_REDIRECTS" });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    for (const item of redirects) expect(item.cancel).toHaveBeenCalledOnce();
  });

  it("fully reads accepted HTML and releases its reader", async () => {
    const response = pageResponse(note);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const result = await importInspiration({ url: pageUrl });
    expect(result.source.title).toBe(note.title);
    expect(result.topics.map((topic) => topic.id)).toEqual(["brow"]);
    expect(response.bodyUsed).toBe(true);
    expect(response.body.locked).toBe(false);
  });

  it.each(["declared", "streamed"])("preserves the %s size error if cancelling the body fails", async (kind) => {
    const size = 2 * 1024 * 1024 + 1;
    const { response, cancel } = pendingResponse({
      headers: { "content-type": "text/html", ...(kind === "declared" ? { "content-length": String(size) } : {}) }
    }, {
      chunk: kind === "streamed" ? new Uint8Array(size) : new Uint8Array([1]),
      onCancel: () => Promise.reject(new Error("cleanup failed"))
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(importInspiration({ url: pageUrl })).rejects.toMatchObject({ code: "SOURCE_TOO_LARGE" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
  });

  it("does not wait for an unresponsive body cancellation before returning the original rejection", async () => {
    const { response, cancel } = pendingResponse({ status: 503 }, { onCancel: () => new Promise(() => {}) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    let failure;
    const pending = importInspiration({ url: pageUrl }).catch((error) => { failure = error; });

    await vi.waitFor(() => expect(failure).toMatchObject({ code: "SOURCE_UNAVAILABLE" }), { timeout: 200, interval: 5 });
    await pending;
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("releases a reader and preserves the caller's cancellation when a pending read fails", async () => {
    const controller = new AbortController();
    const reason = new Error("import cancelled during download");
    let streamController;
    let readStarted;
    const reading = new Promise((resolve) => { readStarted = resolve; });
    const response = new Response(new ReadableStream({
      start(current) { streamController = current; },
      pull() { readStarted(); }
    }), { headers: { "content-type": "text/html" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const pending = importInspiration({ url: pageUrl, signal: controller.signal });
    const rejection = expect(pending).rejects.toBe(reason);
    await reading;
    controller.abort(reason);
    streamController.error(reason);

    await rejection;
    expect(response.body.locked).toBe(false);
  });

  it.each([
    ["missing redirect location", { status: 302 }],
    ["off-platform redirect", { status: 302, headers: { location: "http://127.0.0.1/private" } }],
    ["invalid redirect URL", { status: 302, headers: { location: "http://[" } }],
    ["HTTP rejection", { status: 503, headers: { "content-type": "image/png" } }],
    ["unexpected content type", { headers: { "content-type": "text/html" } }],
    ["excessive declared size", { headers: { "content-type": "image/png", "content-length": String(6 * 1024 * 1024 + 1) } }]
  ])("cancels a remote-image body after %s and preserves text fallback", async (_label, init) => {
    const { response, cancel } = pendingResponse(init);
    const fetchMock = vi.fn().mockResolvedValueOnce(imagePage()).mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", fetchMock);

    const result = await importInspiration({ url: pageUrl });
    expect(result.source.methods).toEqual(["public_text"]);
    expect(result.warnings.some((warning) => warning.includes("帖子图片"))).toBe(true);
    expect(ocrWorker.recognize).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
  });

  it("cancels each image redirect and fully reads an accepted image before OCR", async () => {
    const first = pendingResponse({ status: 302, headers: { location: `${imageUrl}?hop=2` } });
    const second = pendingResponse({ status: 307, headers: { location: `${imageUrl}?hop=3` } });
    const accepted = new Response(pngBuffer(), { headers: { "content-type": "image/png" } });
    const cancellationAtNextHop = [];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(imagePage())
      .mockResolvedValueOnce(first.response)
      .mockImplementationOnce(async () => {
        cancellationAtNextHop.push(first.cancel.mock.calls.length);
        return second.response;
      })
      .mockImplementationOnce(async () => {
        cancellationAtNextHop.push(second.cancel.mock.calls.length);
        return accepted;
      });
    vi.stubGlobal("fetch", fetchMock);

    const result = await importInspiration({ url: pageUrl });
    expect(result.processing.remoteImageCount).toBe(1);
    expect(ocrWorker.recognize).toHaveBeenCalledOnce();
    expect(ocrWorker.recognize.mock.calls[0][0]).toEqual(pngBuffer());
    expect(cancellationAtNextHop).toEqual([1, 1]);
    expect(accepted.bodyUsed).toBe(true);
    expect(accepted.body.locked).toBe(false);
  });

  it("cancels all bodies when the remote-image redirect limit is reached", async () => {
    const redirects = Array.from({ length: 4 }, () => pendingResponse({ status: 302, headers: { location: imageUrl } }));
    const fetchMock = vi.fn().mockResolvedValueOnce(imagePage());
    for (const item of redirects) fetchMock.mockResolvedValueOnce(item.response);
    vi.stubGlobal("fetch", fetchMock);

    const result = await importInspiration({ url: pageUrl });
    expect(result.source.methods).toEqual(["public_text"]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (const item of redirects) expect(item.cancel).toHaveBeenCalledOnce();
  });
});
