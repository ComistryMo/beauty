import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useNetworkCheck } from "./useNetworkCheck";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("network check lifecycle", () => {
  it("deduplicates repeated starts and aborts on leaving without starting a late speed download", async () => {
    let resolveHealth!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveHealth = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const view = renderHook(useNetworkCheck);
    let pending!: Promise<void>;
    act(() => { pending = view.result.current.check(); void view.result.current.check(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const signal = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].signal;
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      resolveHealth(new Response(JSON.stringify({ ok: true })));
      await pending;
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("releases a timed-out check and permits a new explicit attempt", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const view = renderHook(useNetworkCheck);
    act(() => { void view.result.current.check(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(view.result.current.result.status).toBe("error");
    expect(view.result.current.result.message).toContain("20 秒");
    act(() => { void view.result.current.check(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(view.result.current.result.status).toBe("testing");
    view.unmount();
  });
});
