import { afterEach, describe, expect, it, vi } from "vitest";
import { importInspiration, inspectImageBuffer } from "./inspiration-core.mjs";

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

afterEach(() => vi.unstubAllGlobals());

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

  it("blocks a redirect away from the platform allowlist", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: "http://127.0.0.1/private" }
    })));
    await expect(importInspiration({ url: "http://xhslink.cn/o/demo" })).rejects.toMatchObject({ code: "UNSAFE_REDIRECT" });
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
