import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Camera/MediaPipe cases load large WASM models; serialize them so the
  // shared Vite server and GPU context are not contended by test workers.
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4174",
    trace: "retain-on-failure"
  },
  webServer: {
    // Keep E2E isolated from the developer-facing server on 4173.
    command: "npm run dev -- --host 127.0.0.1 --port 4174",
    url: "http://127.0.0.1:4174",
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
