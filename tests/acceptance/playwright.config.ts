import path from "node:path";

import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: path.join(import.meta.dirname, "src"),
  globalSetup: path.join(import.meta.dirname, "src", "global-setup.ts"),
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: "http://127.0.0.1:5175",
    channel: "chrome",
    headless: true,
    trace: "off",
  },
});
