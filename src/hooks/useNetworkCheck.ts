import { useCallback, useEffect, useRef, useState } from "react";

export function useNetworkCheck() {
  const [result, setResult] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message: string;
  }>({ status: "idle", message: "" });
  const pendingRef = useRef<{ controller: AbortController; timeout: number } | undefined>(undefined);

  useEffect(() => () => {
    const pending = pendingRef.current;
    pendingRef.current = undefined;
    if (pending) {
      window.clearTimeout(pending.timeout);
      pending.controller.abort();
    }
  }, []);

  const check = useCallback(async () => {
    if (pendingRef.current) return;
    const controller = new AbortController();
    const pending = { controller, timeout: window.setTimeout(() => controller.abort(), 20_000) };
    pendingRef.current = pending;
    setResult({ status: "testing", message: "正在测试与演示电脑的连接……" });
    try {
      const health = await fetch("/api/health", { cache: "no-store", signal: controller.signal });
      const healthPayload = await health.json() as { ok?: boolean; checks?: { compressedVisionAssets?: string } };
      if (pendingRef.current !== pending) return;
      if (controller.signal.aborted) throw controller.signal.reason;
      if (!health.ok || !healthPayload.ok) throw new Error("演示服务或视觉资源未准备完成");
      const startedAt = performance.now();
      const response = await fetch(`/api/network-test?t=${Date.now()}`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`测速请求返回 ${response.status}`);
      const payload = await response.arrayBuffer();
      if (pendingRef.current !== pending) return;
      if (controller.signal.aborted) throw controller.signal.reason;
      const elapsedMs = Math.max(1, performance.now() - startedAt);
      const megabitsPerSecond = payload.byteLength * 8 / elapsedMs / 1_000;
      const estimateSeconds = Math.ceil(6.8 * 8 / Math.max(0.05, megabitsPerSecond));
      const quality = megabitsPerSecond >= 2 ? "连接良好" : megabitsPerSecond >= 0.5 ? "连接偏慢" : "连接很慢";
      setResult({
        status: "success",
        message: `${quality}：约 ${megabitsPerSecond.toFixed(1)} Mbps；首次视觉资源预计至少 ${estimateSeconds} 秒。压缩资源 ${healthPayload.checks?.compressedVisionAssets ?? "状态未知"}。`
      });
    } catch (error) {
      if (pendingRef.current !== pending) return;
      const timedOut = controller.signal.aborted;
      setResult({ status: "error", message: timedOut
        ? "20 秒内未完成连接测试。请检查网络连接后重试。"
        : `连接测试失败：${error instanceof Error ? error.message : "无法访问演示电脑"}。` });
    } finally {
      window.clearTimeout(pending.timeout);
      if (pendingRef.current === pending) pendingRef.current = undefined;
    }
  }, []);

  return { result, check };
}
