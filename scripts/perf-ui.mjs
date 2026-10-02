import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(projectRoot, process.argv[2] ?? ".tmp-doc/perf-ui.json");
const cpuRate = Number(process.env.PERF_UI_CPU_RATE ?? 4);
const bootOnly = process.env.PERF_UI_SCENARIO === "boot";
const rounds = Number(process.env.PERF_UI_ROUNDS ?? 3);
const networkMbps = Number(process.env.PERF_UI_NETWORK_MBPS ?? 0);
const networkLatencyMs = Number(process.env.PERF_UI_LATENCY_MS ?? 0);
if (!Number.isFinite(cpuRate) || cpuRate < 1 || !Number.isInteger(rounds) || rounds < 1 || rounds > 20 ||
  !Number.isFinite(networkMbps) || networkMbps < 0 || !Number.isFinite(networkLatencyMs) || networkLatencyMs < 0) {
  throw new Error("Invalid performance sampling parameters");
}
await readFile(resolve(projectRoot, "dist/index.html"));

const port = await new Promise((done, reject) => {
  const reservation = createServer();
  reservation.once("error", reject);
  reservation.listen(0, "127.0.0.1", () => {
    const address = reservation.address();
    reservation.close(() => done(address.port));
  });
});
const origin = `http://127.0.0.1:${port}`;
const childEnvironment = { ...process.env, WUJIE_PREWARM_OCR: "0" };
delete childEnvironment.MINIMAX_API_KEY;
const child = spawn(process.execPath, ["server/app-server.mjs", "--host", "127.0.0.1", "--port", String(port)], {
  cwd: projectRoot, env: childEnvironment, stdio: ["ignore", "ignore", "pipe"], windowsHide: true
});
let serverError = "";
child.stderr.on("data", (value) => { serverError = `${serverError}${value}`.slice(-2000); });
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const waitForExit = () => new Promise((done) => {
  if (child.exitCode !== null || child.signalCode !== null) return done();
  child.once("exit", done);
});
let browser;
const report = { cpuRate, scenario: bootOnly ? "boot" : "call", networkMbps, networkLatencyMs, rounds: [], measuredAt: new Date().toISOString() };
try {
  const readyDeadline = Date.now() + 10_000;
  while (true) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Preview exited: ${serverError}`);
    try { if ((await fetch(`${origin}/api/health`)).ok) break; } catch { /* binding */ }
    if (Date.now() >= readyDeadline) throw new Error(`Preview unavailable: ${serverError}`);
    await delay(80);
  }
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (let round = 0; round < rounds; round += 1) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      return url.origin !== origin || url.pathname === "/api/speech/synthesize" ? route.abort() : route.continue();
    });
    await page.addInitScript(() => {
      const measurements = { commits: 0, renderedComponents: 0, longTasks: [], lcp: 0, lcpDetails: undefined };
      window.__uiPerf = measurements;
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        inject: () => 1,
        onCommitFiberRoot(_rendererId, root) {
          measurements.commits += 1;
          const visit = (fiber) => {
            if (!fiber) return;
            // Count committed component implementations, not memo wrappers (14).
            // This does not count render attempts discarded before a commit.
            if ([0, 1, 11, 15].includes(fiber.tag) && (fiber.flags & 1)) measurements.renderedComponents += 1;
            // A bailout can reuse children with PerformedWork left from an old
            // commit. Descend only into new child work; an unchanged memo parent
            // with a child's state update still has a different child pointer.
            if (!fiber.alternate || fiber.child !== fiber.alternate.child) visit(fiber.child);
            visit(fiber.sibling);
          };
          visit(root.current);
        },
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {}
      };
      new PerformanceObserver((list) => {
        measurements.longTasks.push(...list.getEntries().map((entry) => entry.duration));
      }).observe({ type: "longtask", buffered: true });
      new PerformanceObserver((list) => {
        const entry = list.getEntries().at(-1);
        if (!entry) return;
        measurements.lcp = entry.startTime;
        measurements.lcpDetails = {
          element: entry.element?.tagName,
          path: entry.url ? new URL(entry.url).pathname : undefined,
          loadTime: entry.loadTime, renderTime: entry.renderTime, size: entry.size
        };
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    if (networkMbps > 0) {
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false, latency: networkLatencyMs, connectionType: "cellular4g",
        downloadThroughput: networkMbps * 1_000_000 / 8,
        uploadThroughput: networkMbps * 1_000_000 / 8
      });
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
    await cdp.send("Performance.enable");
    await page.goto(origin);
    await page.getByRole("button", { name: "呼叫美愈", exact: true }).waitFor();
    await page.waitForFunction(() => [...document.images].every((image) => image.complete));
    await delay(300);
    const initial = await page.evaluate(() => ({
      lcpMs: window.__uiPerf.lcp,
      fcpMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
      lcpDetails: window.__uiPerf.lcpDetails,
      navigationResponseStartMs: performance.getEntriesByType("navigation")[0]?.responseStart,
      longTaskMs: window.__uiPerf.longTasks.reduce((sum, time) => sum + time, 0),
      resources: performance.getEntriesByType("resource").filter((entry) => entry.name.startsWith(location.origin)).map((entry) => ({
        path: new URL(entry.name).pathname, initiator: entry.initiatorType,
        startMs: entry.startTime, responseStartMs: entry.responseStart, responseEndMs: entry.responseEnd,
        encodedBytes: entry.encodedBodySize, decodedBytes: entry.decodedBodySize
      }))
    }));
    if (bootOnly) {
      report.rounds.push({ initial, pageErrors });
      console.log(JSON.stringify({ round: round + 1, ...initial, pageErrors }));
      await context.close();
      continue;
    }
    // Closed optional panels should not perform import work just to show looks.
    await page.getByRole("tab", { name: "妆容选择", exact: true }).click();
    await delay(150);
    initial.closedImportConfigRequests = await page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname === "/api/inspiration/config").length);
    await page.getByRole("tab", { name: "智能助手", exact: true }).click();
    await page.getByText("教程与语音设置", { exact: true }).click();
    await page.getByRole("combobox", { name: "语音播报", exact: true }).selectOption("off");
    await page.getByRole("button", { name: "呼叫美愈", exact: true }).click();
    const input = page.getByRole("textbox", { name: "输入一句话给小愈" });
    for (let index = 0; index < 42; index += 1) {
      await input.fill("再说一遍");
      await input.press("Enter");
    }
    if (!(await page.locator(".conversation-bubble.assistant").last().textContent())?.includes("第 1 步")) {
      throw new Error("Performance warmup did not repeat the active tutorial step");
    }
    const sample = async (action) => {
      await page.evaluate(() => { window.__uiPerf.commits = 0; window.__uiPerf.renderedComponents = 0; });
      const before = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));
      await action();
      const after = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));
      return {
        ...await page.evaluate(() => ({ commits: window.__uiPerf.commits, renderedComponents: window.__uiPerf.renderedComponents })),
        taskMs: (after.TaskDuration - before.TaskDuration) * 1000,
        scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
        layouts: after.LayoutCount - before.LayoutCount,
        styleRecalculations: after.RecalcStyleCount - before.RecalcStyleCount
      };
    };
    const idleCall = await sample(() => delay(3200));
    const typing = await sample(async () => { await input.pressSequentially("请把当前步骤慢慢讲清楚，我正在认真学习", { delay: 15 }); });
    const call = await page.evaluate(() => ({
      transcriptMessages: document.querySelectorAll(".conversation-bubble").length,
      hiddenRunningAnimations: document.getAnimations().filter((animation) => animation.playState === "running" && animation.effect?.target?.closest?.("[inert]")).length
    }));
    report.rounds.push({ initial, idleCall, typing, call, pageErrors });
    console.log(JSON.stringify({ round: round + 1, initialEncodedBytes: initial.resources.reduce((sum, resource) => sum + resource.encodedBytes, 0), lcpMs: Math.round(initial.lcpMs), closedImportConfigRequests: initial.closedImportConfigRequests, idleCall, typing, ...call, pageErrors }));
    await context.close();
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(report, null, 2));
  if (report.rounds.some((round) => round.pageErrors.length)) throw new Error("UI performance run had page errors");
  console.log(`Report: ${outputPath}`);
} finally {
  await browser?.close();
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.race([waitForExit(), delay(2000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([waitForExit(), delay(2000)]);
  }
  if (child.exitCode === null && child.signalCode === null) throw new Error("Performance preview did not terminate");
}
