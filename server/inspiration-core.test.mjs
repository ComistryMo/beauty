import { afterEach, describe, expect, it, vi } from "vitest";
import { importInspiration } from "./inspiration-core.mjs";

function pageResponse(noteData) {
  const html = `<html><script>window.__SETUP_SERVER_STATE__=${JSON.stringify({
    LAUNCHER_SSR_STORE_PAGE_DATA: { noteData }
  })}</script></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("controlled inspiration importer", () => {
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
});
