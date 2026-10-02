/*
 * Classic Worker is intentional. @mediapipe/tasks-vision 1.0.1 cannot reliably
 * bootstrap its ModuleFactory from a Vite module Worker. The self-hosted IIFE
 * bundle exposes `Vision` and keeps Face/Hand inference off the main thread.
 */

// Worker responses do not inherit a document's meta-delivered CSP. Enforce the
// project's local-only data boundary inside the Worker as well: models/WASM may
// be fetched from this deployment origin, while optional SDK telemetry and any
// other off-origin fetch are answered locally without reaching the network.
const nativeFetch = self.fetch.bind(self);
const ASSET_FETCH_ATTEMPTS = 3;
let handLoadAbortController;

function assetResource(url) {
  if (/vision_wasm_(?:nosimd_)?internal\.wasm(?:$|\?)/.test(url.pathname)) return "runtime";
  if (url.pathname.endsWith("/face_landmarker.task")) return "face";
  if (url.pathname.endsWith("/hand_landmarker.task")) return "hand";
  return undefined;
}

function postLoadProgress(resource, stage, loadedBytes, totalBytes, attempt = 1) {
  if (!resource || !activeSessionId) return;
  self.postMessage({
    type: "LOAD_PROGRESS",
    sessionId: activeSessionId,
    progress: { resource, stage, loadedBytes, totalBytes, attempt }
  });
}

async function fetchAssetWithProgress(input, init, resolved, resource) {
  let lastError;
  for (let attempt = 1; attempt <= ASSET_FETCH_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      postLoadProgress(resource, "retrying", 0, undefined, attempt);
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt - 1)));
    }
    try {
      const response = await nativeFetch(input, init);
      if (!response.ok) {
        if (response.status >= 500 && attempt < ASSET_FETCH_ATTEMPTS) continue;
        return response;
      }
      if (!response.body) return response;
      const declaredTotal = Number(response.headers.get("x-uncompressed-length") || response.headers.get("content-length"));
      const totalBytes = Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : undefined;
      const reader = response.body.getReader();
      const chunks = [];
      let loadedBytes = 0;
      let lastReportedAt = 0;
      postLoadProgress(resource, "downloading", 0, totalBytes, attempt);
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loadedBytes += value.byteLength;
        const now = performance.now();
        if (now - lastReportedAt >= 120 || (totalBytes && loadedBytes >= totalBytes)) {
          postLoadProgress(resource, "downloading", loadedBytes, totalBytes, attempt);
          lastReportedAt = now;
        }
      }
      postLoadProgress(resource, "downloading", loadedBytes, totalBytes ?? loadedBytes, attempt);
      postLoadProgress(resource, "initializing", loadedBytes, totalBytes ?? loadedBytes, attempt);
      const headers = new Headers(response.headers);
      // Fetch has already decoded gzip. The reconstructed in-memory response
      // must describe the decoded bytes, not ask the consumer to decode twice.
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(new Blob(chunks), {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    } catch (error) {
      // An explicit Hand downgrade/disable must stop immediately. Retrying an
      // intentionally aborted optional model would keep Face inference stuck
      // behind the serialized Worker operation.
      if (resource === "hand" && init?.signal?.aborted) throw error;
      lastError = error;
      if (attempt === ASSET_FETCH_ATTEMPTS) break;
    }
  }
  throw new Error(`${resource} resource download failed after ${ASSET_FETCH_ATTEMPTS} attempts: ${safeMessage(lastError)}`);
}

self.fetch = (input, init) => {
  const rawUrl = input instanceof Request ? input.url : String(input);
  const resolved = new URL(rawUrl, self.location.href);
  if (resolved.origin !== self.location.origin) {
    return Promise.resolve(new Response(null, { status: 204, statusText: "Blocked by local-only policy" }));
  }
  const resource = assetResource(resolved);
  const fetchInit = resource === "hand" && handLoadAbortController
    ? { ...init, signal: handLoadAbortController.signal }
    : init;
  return resource
    ? fetchAssetWithProgress(input, fetchInit, resolved, resource)
    : nativeFetch(input, fetchInit);
};

importScripts("../assets/mediapipe/vision_bundle.js");

const PACKAGE_VERSION = "1.0.1";
let activeSessionId = "";
let fileset;
let faceLandmarker;
let handLandmarker;
let faceDelegate = "CPU";
let handDelegate = "CPU";
let faceModelUrl = "";
let handModelUrl = "";
let handsEnabled = false;
let quality = "preferred";
let scheduleSlot = 0;
let consecutiveMissingFaces = 0;
let lastLuminanceAt = -Infinity;
let lastMetricsAt;
let samplingEpoch = 0;
let faceLatencies = [];
let handLatencies = [];
let faceCalls = 0;
let handCalls = 0;
let handSuppressedByMissingFace = false;
let handInitializationGeneration = 0;
// The operation queue may still be waiting for a cancelled model constructor.
// Track user intent at receipt time, before older queued enables can run.
let latestHandIntent = { sessionId: "", sequence: 0, enabled: false, quality: "preferred", disposed: true };
let disposed = false;
let lastFaceTimestamp = -1;
let lastHandTimestamp = -1;
let luminanceCanvas;

function safeMessage(error) {
  if (error instanceof Error) return error.message.slice(0, 240);
  return String(error).slice(0, 240);
}

function postError(code, recoverable, error) {
  self.postMessage({
    type: "ERROR",
    sessionId: activeSessionId,
    code,
    recoverable,
    message: safeMessage(error)
  });
}

function percentile95(values) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function resetMetricsWindow(epoch = samplingEpoch) {
  samplingEpoch = epoch;
  // Start at the next frame, before inference. Waiting for the camera or an
  // explicitly paused pump is not runtime throughput; slow inference is.
  lastMetricsAt = undefined;
  faceLatencies = [];
  handLatencies = [];
  faceCalls = 0;
  handCalls = 0;
  handSuppressedByMissingFace = false;
}

function emitMetricsIfDue() {
  const now = performance.now();
  // Two consecutive 2.5 s windows implement the documented 5 s degradation
  // trigger without reacting to a single transient spike.
  if (lastMetricsAt === undefined || now - lastMetricsAt < 2500) return;
  self.postMessage({
    type: "PERF_METRICS",
    sessionId: activeSessionId,
    metrics: {
      samplingEpoch,
      windowMs: now - lastMetricsAt,
      faceCalls,
      handCalls,
      handsExpected:
        handsEnabled &&
        Boolean(handLandmarker) &&
        quality === "preferred" &&
        !handSuppressedByMissingFace,
      faceLatencyP95Ms: percentile95(faceLatencies),
      handLatencyP95Ms: percentile95(handLatencies),
      inputFramesSkipped: 0
    }
  });
  lastMetricsAt = now;
  faceLatencies = [];
  handLatencies = [];
  faceCalls = 0;
  handCalls = 0;
  handSuppressedByMissingFace = false;
}

function pack(points) {
  const output = new Float32Array(points.length * 3);
  for (let index = 0; index < points.length; index += 1) {
    output[index * 3] = points[index].x;
    output[index * 3 + 1] = points[index].y;
    output[index * 3 + 2] = points[index].z || 0;
  }
  return output;
}

function faceBounds(points) {
  if (!points.length) return undefined;
  // Landmarks may legitimately extend beyond [0, 1] when a face is partly
  // outside the frame. Infinity sentinels preserve that fact so preflight can
  // correctly ask the user to move back instead of clipping the bounds.
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function calculateLuminance(frame, capturedAtMs) {
  if (capturedAtMs - lastLuminanceAt < 1000 || typeof OffscreenCanvas === "undefined") return undefined;
  lastLuminanceAt = capturedAtMs;
  try {
    const width = 64;
    const height = 36;
    luminanceCanvas ||= new OffscreenCanvas(width, height);
    const context = luminanceCanvas.getContext("2d", { willReadFrequently: true });
    if (!context) return undefined;
    context.drawImage(frame, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    let sum = 0;
    let centerSum = 0;
    let centerCount = 0;
    let outerSum = 0;
    let outerCount = 0;
    let dark = 0;
    let bright = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const value = (0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2]) / 255;
        sum += value;
        if (value < 0.08) dark += 1;
        if (value > 0.95) bright += 1;
        const center = x >= width * 0.25 && x <= width * 0.75 && y >= height * 0.2 && y <= height * 0.85;
        if (center) {
          centerSum += value;
          centerCount += 1;
        } else {
          outerSum += value;
          outerCount += 1;
        }
      }
    }
    const count = width * height;
    return {
      mean: sum / count,
      darkFraction: dark / count,
      brightFraction: bright / count,
      centerMean: centerSum / Math.max(1, centerCount),
      outerMean: outerSum / Math.max(1, outerCount)
    };
  } catch {
    return undefined;
  }
}

async function createFace(selectedDelegate) {
  const options = {
    baseOptions: {
      modelAssetPath: faceModelUrl,
      delegate: selectedDelegate
    },
    runningMode: "VIDEO",
    canvas: new OffscreenCanvas(1, 1),
    numFaces: 1,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false
  };
  return Vision.FaceLandmarker.createFromOptions(fileset, options);
}

async function initializeFace(preferGpu) {
  const delegates = preferGpu ? ["GPU", "CPU"] : ["CPU"];
  let lastError;
  for (const selectedDelegate of delegates) {
    try {
      faceLandmarker?.close();
    } catch {}
    try {
      faceLandmarker = await createFace(selectedDelegate);
      faceDelegate = selectedDelegate;
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function cancelHandInitialization() {
  handsEnabled = false;
  handInitializationGeneration += 1;
  handLoadAbortController?.abort();
  handLoadAbortController = undefined;
}

async function initializeHand(generation) {
  if (handLandmarker) return true;
  const delegates = faceDelegate === "GPU" ? ["GPU", "CPU"] : ["CPU"];
  let lastError;
  for (const selectedDelegate of delegates) {
    if (!handsEnabled || generation !== handInitializationGeneration) return false;
    try {
      handLandmarker?.close();
    } catch {}
    try {
      const candidate = await Vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: handModelUrl, delegate: selectedDelegate },
        runningMode: "VIDEO",
        canvas: new OffscreenCanvas(1, 1),
        numHands: 1,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      });
      if (!handsEnabled || generation !== handInitializationGeneration) {
        try {
          candidate.close();
        } catch {}
        return false;
      }
      handLandmarker = candidate;
      handDelegate = selectedDelegate;
      return true;
    } catch (error) {
      if (!handsEnabled || generation !== handInitializationGeneration) return false;
      lastError = error;
    }
  }
  throw lastError;
}

async function initialize(message) {
  activeSessionId = message.sessionId;
  disposed = false;
  quality = message.quality;
  faceModelUrl = message.faceModelUrl;
  handModelUrl = message.handModelUrl;
  scheduleSlot = 0;
  consecutiveMissingFaces = 0;
  lastFaceTimestamp = -1;
  lastHandTimestamp = -1;
  lastLuminanceAt = -Infinity;
  resetMetricsWindow(0);
  if (typeof OffscreenCanvas === "undefined") {
    postError("WASM_LOAD_FAILED", false, "OffscreenCanvas is unavailable");
    return;
  }
  try {
    fileset = await Vision.FilesetResolver.forVisionTasks(message.wasmRootUrl);
    postLoadProgress("runtime", "initializing", undefined, undefined, 1);
  } catch (error) {
    postError("WASM_LOAD_FAILED", false, error);
    return;
  }
  try {
    postLoadProgress("face", "initializing", undefined, undefined, 1);
    await initializeFace(message.preferGpu);
    // Model bootstrap time is not runtime throughput. Start the first metrics
    // window only after Face inference is actually ready.
    resetMetricsWindow();
    self.postMessage({
      type: "READY",
      sessionId: activeSessionId,
      component: "face",
      delegate: faceDelegate,
      packageVersion: PACKAGE_VERSION
    });
  } catch (error) {
    postError("FACE_MODEL_INIT_FAILED", false, error);
  }
}

function selectTask() {
  if (!handsEnabled || !handLandmarker || quality !== "preferred") return "face";
  if (consecutiveMissingFaces >= 2) {
    // Hand is intentionally suppressed while the face is absent. Do not let
    // the main-thread performance governor interpret that product rule as a
    // device failing the 6 Hz Hand throughput target.
    handSuppressedByMissingFace = true;
    return "face";
  }
  const task = scheduleSlot % 4 === 3 ? "hand" : "face";
  scheduleSlot += 1;
  return task;
}

function processFace(message, luminance) {
  const start = performance.now();
  const timestamp = Math.max(message.capturedAtMs, lastFaceTimestamp + 0.001);
  lastFaceTimestamp = timestamp;
  const detected = faceLandmarker.detectForVideo(message.frame, timestamp);
  const duration = performance.now() - start;
  const points = detected.faceLandmarks?.[0] || [];
  consecutiveMissingFaces = points.length ? 0 : consecutiveMissingFaces + 1;
  const landmarks = points.length ? pack(points) : undefined;
  const result = {
    sessionId: activeSessionId,
    seq: message.seq,
    capturedAtMs: message.capturedAtMs,
    completedAtMs: performance.now(),
    sourceWidth: message.frame.width,
    sourceHeight: message.frame.height,
    taskRan: "face",
    face: {
      found: Boolean(points.length),
      landmarks,
      boundingBox: points.length ? faceBounds(points) : undefined
    },
    luminance,
    delegate: faceDelegate,
    inferenceMs: duration
  };
  faceCalls += 1;
  faceLatencies.push(result.completedAtMs - message.capturedAtMs);
  const transfers = landmarks ? [landmarks.buffer] : [];
  self.postMessage({ type: "VISION_RESULT", sessionId: activeSessionId, result }, transfers);
}

function processHand(message, luminance) {
  const start = performance.now();
  const timestamp = Math.max(message.capturedAtMs, lastHandTimestamp + 0.001);
  lastHandTimestamp = timestamp;
  const detected = handLandmarker.detectForVideo(message.frame, timestamp);
  const duration = performance.now() - start;
  const points = detected.landmarks?.[0] || [];
  const landmarks = points.length ? pack(points) : undefined;
  const category = detected.handedness?.[0]?.[0];
  const handedness =
    category?.categoryName === "Left" || category?.categoryName === "Right"
      ? category.categoryName
      : "Unknown";
  const result = {
    sessionId: activeSessionId,
    seq: message.seq,
    capturedAtMs: message.capturedAtMs,
    completedAtMs: performance.now(),
    sourceWidth: message.frame.width,
    sourceHeight: message.frame.height,
    taskRan: "hand",
    hand: landmarks
      ? {
          landmarks,
          handedness,
          handednessScore: category?.score
        }
      : undefined,
    luminance,
    delegate: handDelegate,
    inferenceMs: duration
  };
  handCalls += 1;
  handLatencies.push(result.completedAtMs - message.capturedAtMs);
  const transfers = landmarks ? [landmarks.buffer] : [];
  self.postMessage({ type: "VISION_RESULT", sessionId: activeSessionId, result }, transfers);
}

function processFrame(message) {
  if (disposed || message.sessionId !== activeSessionId || !faceLandmarker) {
    message.frame.close();
    return;
  }
  let task = "face";
  try {
    lastMetricsAt ??= performance.now();
    const luminance = calculateLuminance(message.frame, message.capturedAtMs);
    task = selectTask();
    if (task === "hand") processHand(message, luminance);
    else processFace(message, luminance);
    emitMetricsIfDue();
  } catch (error) {
    postError(task === "hand" ? "HAND_INFERENCE_FAILED" : "FACE_INFERENCE_FAILED", true, error);
  } finally {
    message.frame.close();
  }
}

function dispose() {
  disposed = true;
  cancelHandInitialization();
  try {
    handLandmarker?.close();
  } catch {}
  try {
    faceLandmarker?.close();
  } catch {}
  handLandmarker = undefined;
  faceLandmarker = undefined;
  fileset = undefined;
  luminanceCanvas = undefined;
}

async function handleMessage(message, handIntentSequence) {
  try {
    switch (message.type) {
      case "INIT":
        dispose();
        await initialize(message);
        break;
      case "PROCESS_FRAME":
        processFrame(message);
        break;
      case "RESET_METRICS":
        if (message.sessionId === activeSessionId) resetMetricsWindow(message.samplingEpoch);
        break;
      case "ENABLE_HANDS":
        if (disposed || latestHandIntent.disposed || message.sessionId !== activeSessionId ||
          message.sessionId !== latestHandIntent.sessionId) return;
        if (message.enabled && (handIntentSequence !== latestHandIntent.sequence ||
          !latestHandIntent.enabled || latestHandIntent.quality !== "preferred" || quality !== "preferred")) return;
        handsEnabled = message.enabled;
        if (!handsEnabled) {
          self.postMessage({ type: "HAND_DISABLED", sessionId: activeSessionId });
          break;
        }
        if (handLandmarker) {
          // The initial READY may have crossed an off-toggle on the main
          // thread. Confirm the retained model when it is explicitly enabled
          // again so the client never waits for a load that is already done.
          self.postMessage({
            type: "READY",
            sessionId: activeSessionId,
            component: "hand",
            delegate: handDelegate,
            packageVersion: PACKAGE_VERSION
          });
          break;
        }
        if (handsEnabled && !handLandmarker) {
          const generation = ++handInitializationGeneration;
          const controller = new AbortController();
          handLoadAbortController = controller;
          try {
            postLoadProgress("hand", "initializing", undefined, undefined, 1);
            const ready = await initializeHand(generation);
            if (!ready || !handsEnabled || generation !== handInitializationGeneration) break;
            self.postMessage({
              type: "READY",
              sessionId: activeSessionId,
              component: "hand",
              delegate: handDelegate,
              packageVersion: PACKAGE_VERSION
            });
          } catch (error) {
            handsEnabled = false;
            postError("HAND_MODEL_INIT_FAILED", true, error);
          } finally {
            // All lazy setup outcomes suspend Face sampling: successful,
            // failed or cancelled. None is a measure of inference throughput.
            resetMetricsWindow();
            if (handLoadAbortController === controller) handLoadAbortController = undefined;
          }
        }
        break;
      case "SET_QUALITY":
        if (message.sessionId === activeSessionId) {
          quality = message.quality;
          if (quality !== "preferred" && handLandmarker) {
            // Quality only degrades during a session. Release the Hand model
            // and its GPU/CPU buffers instead of retaining roughly 8 MB of
            // model data after hand inference has been permanently disabled.
            try {
              handLandmarker.close();
            } catch {}
            handLandmarker = undefined;
            handsEnabled = false;
            scheduleSlot = 0;
          }
        }
        break;
      case "DISPOSE":
        if (message.sessionId === activeSessionId) dispose();
        break;
      default:
        postError("INTERNAL_STATE_ERROR", true, "Unknown worker message");
    }
  } catch (error) {
    postError("INTERNAL_STATE_ERROR", false, error);
  }
}

// Serialize initialization, inference and disposal. In particular, lazy Hand
// initialization must never overlap a Face inference call in the same Worker.
let operation = Promise.resolve();
self.onmessage = (event) => {
  const message = event.data;
  let cancelHands = false;
  if (message?.type === "INIT") {
    latestHandIntent = {
      sessionId: message.sessionId,
      sequence: latestHandIntent.sequence + 1,
      enabled: false,
      quality: message.quality,
      disposed: false
    };
    cancelHands = true;
  } else if (message?.sessionId === latestHandIntent.sessionId && !latestHandIntent.disposed) {
    if (message.type === "ENABLE_HANDS") {
      latestHandIntent = { ...latestHandIntent, sequence: latestHandIntent.sequence + 1, enabled: message.enabled };
      cancelHands = !message.enabled;
    } else if (message.type === "SET_QUALITY") {
      latestHandIntent = { ...latestHandIntent, quality: message.quality };
      if (message.quality !== "preferred") {
        latestHandIntent = { ...latestHandIntent, sequence: latestHandIntent.sequence + 1, enabled: false };
        cancelHands = true;
      }
    } else if (message.type === "DISPOSE") {
      latestHandIntent = { ...latestHandIntent, sequence: latestHandIntent.sequence + 1, enabled: false, disposed: true };
      cancelHands = true;
    }
  }
  const handIntentSequence = latestHandIntent.sequence;
  // Cancellation cannot wait behind a stalled lazy Hand download in the
  // serialized queue. Abort it synchronously, then queue normal cleanup.
  // The sequence also invalidates enables already waiting behind that load;
  // only the latest eligible true may create or acknowledge a Hand model.
  if (cancelHands) cancelHandInitialization();
  operation = operation
    .then(() => handleMessage(message, handIntentSequence))
    .catch((error) => postError("INTERNAL_STATE_ERROR", false, error));
};
