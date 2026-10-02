import { createRequire } from "node:module";
import { createWorker } from "tesseract.js";

const require = createRequire(import.meta.url);
const chineseLanguage = require("@tesseract.js-data/chi_sim");
let worker;
let failed = false;
let busy = false;

function send(message) {
  if (!process.connected) return;
  try { process.send(message, () => undefined); } catch { /* Parent owns cleanup. */ }
}

// If the server exits, the host and all its Tesseract Worker threads must leave
// too, even while createWorker() has not returned a terminable SDK object.
process.once("disconnect", () => process.exit(0));

function initializationFailed() {
  if (failed) return;
  failed = true;
  // Keep raw SDK errors, images and recognized text out of diagnostics.
  send({ type: "init-error" });
}

process.on("message", async (message) => {
  if (message?.type !== "recognize" || !Number.isSafeInteger(message.id)) return;
  if (!worker || failed || busy || !Buffer.isBuffer(message.image)) {
    send({ type: "job-error", id: message.id });
    return;
  }
  busy = true;
  try {
    const { data } = await worker.recognize(message.image, {}, { text: true });
    send({ type: "result", id: message.id, text: String(data.text ?? "").slice(0, 4_000), confidence: Number(data.confidence) || 0 });
  } catch {
    send({ type: "job-error", id: message.id });
  } finally {
    busy = false;
    message.image = undefined;
  }
});

try {
  worker = await createWorker(chineseLanguage.code, 1, {
    langPath: chineseLanguage.langPath,
    gzip: chineseLanguage.gzip,
    cacheMethod: "none",
    logger: () => undefined,
    errorHandler: () => {
      // Tesseract 7 does not settle its outer creation Promise for every
      // language/initialize failure. Notify the parent so it can kill us.
      if (!worker) initializationFailed();
    }
  });
  if (!failed) send({ type: "ready" });
} catch {
  initializationFailed();
}
