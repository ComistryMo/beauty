import { defineConfig, devices } from "@playwright/test";

const testPort = Number(process.env.WUJIE_E2E_PORT ?? 4174);
if (!Number.isInteger(testPort) || testPort < 1 || testPort > 65_535) {
  throw new Error("WUJIE_E2E_PORT must be an integer between 1 and 65535");
}
const testOrigin = `http://127.0.0.1:${testPort}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Camera/MediaPipe cases load large WASM models; serialize them so the
  // shared Vite server and GPU context are not contended by test workers.
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: testOrigin,
    trace: "retain-on-failure"
  },
  webServer: {
    // Keep E2E isolated from the developer-facing server on 4173.
    command: `npm run dev -- --host 127.0.0.1 --port ${testPort}`,
    url: testOrigin,
    // The suite exercises lazy-loaded Worker assets. Reusing a Vite process
    // owned by another Playwright run lets that owner terminate the server
    // while this run is still fetching the Hand model.
    reuseExistingServer: false,
    timeout: 120_000
  },
  projects: [
    {
      name: "chromium",
      testIgnore: /mobile\.spec\.ts/,
      // The product baseline is the locally installed Chrome Stable.
      use: { ...devices["Desktop Chrome"], channel: "chrome" }
    },
    {
      name: "mobile-chrome",
      // Keep the phone-only checks focused: existing desktop tests already
      // cover the full CV/privacy flow, while this project adds a real touch
      // context, mobile user agent and high-DPI viewport.
      testMatch: /mobile\.spec\.ts/,
      use: { ...devices["Pixel 7"], channel: "chrome" }
    }
  ]
});
