import { fork } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const OCR_INIT_TIMEOUT_MS = 30_000;
const OCR_STOP_GRACE_MS = 1_000;
// This is a Node entry point, not a browser asset URL. Resolve it as a path so
// browser-oriented test transforms cannot rewrite it to an HTTP resource.
const runnerPath = join(dirname(fileURLToPath(import.meta.url)), "ocr-runner.mjs");

function ocrError(code, message) {
  return Object.assign(new Error(message), { code });
}

function launchOptions() {
  // OCR only reads packaged local assets. Do not inherit provider credentials,
  // NODE_OPTIONS or the server's integration configuration into its host.
  const env = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return { env, execArgv: [], windowsHide: true, serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] };
}

/** Owns the process before Tesseract starts, including its nested Worker threads. */
export function createOcrProcess({
  spawnChild = (options) => fork(runnerPath, [], options),
  initTimeoutMs = OCR_INIT_TIMEOUT_MS,
  stopGraceMs = OCR_STOP_GRACE_MS
} = {}) {
  let child;
  let state = "starting";
  let initTimer;
  let forceTimer;
  let stopTimer;
  let terminalError;
  let nextRequestId = 0;
  let job;
  let resolveReady;
  let rejectReady;
  let resolveStop;
  let rejectStop;
  let stopPromise;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // The owner may dispose immediately, before anybody has awaited readiness.
  void ready.catch(() => undefined);

  const clearTimers = () => {
    clearTimeout(initTimer);
    clearTimeout(forceTimer);
    clearTimeout(stopTimer);
  };
  const rejectPending = (error) => {
    rejectReady(error);
    if (job) {
      const pending = job;
      job = undefined;
      pending.reject(error);
    }
  };
  const onExit = () => {
    if (state === "closed") return;
    state = "closed";
    clearTimers();
    rejectPending(terminalError ?? ocrError("OCR_PROCESS_EXIT", "Local OCR process exited"));
    resolveStop?.();
    child?.removeListener("message", onMessage);
    child?.removeListener("disconnect", onDisconnect);
    child?.removeListener("error", onError);
    child?.removeListener("exit", onExit);
    child?.removeListener("close", onExit);
  };
  const kill = (signal) => {
    try { child?.kill(signal); } catch { /* Escalation/deadline still apply. */ }
  };
  const terminate = (reason = ocrError("OCR_DISPOSED", "Local OCR process was disposed")) => {
    if (state === "closed") return Promise.resolve();
    if (stopPromise) return stopPromise;
    state = "stopping";
    terminalError = reason;
    clearTimeout(initTimer);
    stopPromise = new Promise((resolve, reject) => { resolveStop = resolve; rejectStop = reject; });
    void stopPromise.catch(() => undefined);
    forceTimer = setTimeout(() => kill("SIGKILL"), stopGraceMs);
    stopTimer = setTimeout(() => {
      const error = ocrError("OCR_STOP_FAILED", "Local OCR process did not confirm exit");
      rejectPending(error);
      rejectStop(error);
      // Stay stopping until an actual exit: the owner must not spawn another
      // process while this generation might still retain resources.
    }, stopGraceMs * 2);
    kill("SIGTERM");
    return stopPromise;
  };
  const stopAfterFailure = (error) => { void terminate(error).catch(() => undefined); };
  const onDisconnect = () => {
    if (state !== "closed" && state !== "stopping") {
      stopAfterFailure(ocrError("OCR_IPC_FAILED", "Local OCR connection closed"));
    }
  };
  const onError = () => {
    terminalError ??= ocrError("OCR_PROCESS_FAILED", "Local OCR process failed");
    if (!child?.pid) onExit();
    else stopAfterFailure(terminalError);
  };
  const onMessage = (message) => {
    if (state === "stopping" || state === "closed") return;
    if (message?.type === "ready" && state === "starting") {
      state = "ready";
      clearTimeout(initTimer);
      resolveReady(api);
    } else if (message?.type === "init-error" && state === "starting") {
      stopAfterFailure(ocrError("OCR_INIT_FAILED", "Local OCR initialization failed"));
    } else if (state === "ready" && job && message?.id === job.id) {
      if (message.type === "result" && typeof message.text === "string" && Number.isFinite(message.confidence)) {
        const pending = job;
        job = undefined;
        pending.resolve({ data: { text: message.text, confidence: message.confidence } });
      } else if (message.type === "job-error") {
        const pending = job;
        job = undefined;
        pending.reject(ocrError("OCR_RECOGNITION_FAILED", "Local OCR recognition failed"));
      }
    }
  };
  const api = {
    ready,
    get closed() { return state === "closed"; },
    get stopping() { return state === "stopping"; },
    terminate,
    recognize(buffer) {
      if (state !== "ready") return Promise.reject(terminalError ?? ocrError("OCR_UNAVAILABLE", "Local OCR is unavailable"));
      if (job) return Promise.reject(ocrError("OCR_BUSY", "Local OCR already has an active image"));
      return new Promise((resolve, reject) => {
        const id = ++nextRequestId;
        job = { id, resolve, reject };
        try {
          child.send({ type: "recognize", id, image: buffer }, (error) => {
            if (error) stopAfterFailure(ocrError("OCR_IPC_FAILED", "Local OCR request could not be sent"));
          });
        } catch {
          stopAfterFailure(ocrError("OCR_IPC_FAILED", "Local OCR request could not be sent"));
        }
      });
    }
  };

  try {
    child = spawnChild(launchOptions());
    child.on("message", onMessage);
    child.on("error", onError);
    child.on("disconnect", onDisconnect);
    child.once("exit", onExit);
    child.once("close", onExit);
    initTimer = setTimeout(() => {
      stopAfterFailure(ocrError("OCR_INIT_TIMEOUT", "Local OCR initialization timed out"));
    }, initTimeoutMs);
  } catch {
    terminalError = ocrError("OCR_PROCESS_FAILED", "Local OCR process could not start");
    onExit();
  }
  return api;
}
