import path from "node:path";

import { defineConfig } from "@playwright/test";

const webPort = Number(process.env["COG_ACCEPT_WEB_PORT"] ?? 5175);

export default defineConfig({
  testDir: path.join(import.meta.dirname, "src"),
  globalSetup: path.join(import.meta.dirname, "src", "global-setup.ts"),
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    channel: "chrome",
    headless: true,
    trace: "off",
  },
});
