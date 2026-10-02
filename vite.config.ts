import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: "./",
  worker: {
    // MediaPipe Tasks Vision 1.0.1 is loaded by a classic, self-hosted Worker.
    // Keep any future Vite-generated workers compatible with that decision.
    format: "iife"
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    exclude: ["e2e/**", "node_modules/**", "dist/**"],
    css: true,
    coverage: {
      reporter: ["text", "html"]
    }
  },
  build: {
    target: "es2022",
    // Team sharing should not expose a megabyte of original TypeScript source
    // to every test phone. Keep maps for normal local builds and omit them from
    // the private HTTPS share artifact.
    sourcemap: !["share", "release"].includes(mode)
  },
  preview: {
    // The preview listens on loopback only. Tailscale Serve forwards requests
    // with a *.ts.net Host header, so permit that controlled DNS suffix.
    allowedHosts: [".ts.net"]
  }
}));
