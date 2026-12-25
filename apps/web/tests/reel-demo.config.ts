import { defineConfig } from "@playwright/test";
import path from "node:path";
const baseURL = process.env.REEL_DEMO_URL;
if (!baseURL || !process.env.REEL_DEMO_API_URL)
  throw new Error("Run the prompt-to-reel proof through pnpm render:test --graduation-demo.");
export default defineConfig({
  testDir: "../reel-demo",
  workers: 1,
  retries: 0,
  // US-321 allows ten minutes. The test must fail before that, not run past it.
  timeout: 540_000,
  outputDir: path.resolve(__dirname, "../../../.local/reel-private/playwright"),
  reporter: "list",
  use: {
    baseURL,
    browserName: "chromium",
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROME_EXECUTABLE ?? "/opt/google/chrome/chrome",
      args: ["--no-sandbox"],
    },
    trace: "off",
    screenshot: "off",
    video: "off",
    acceptDownloads: true,
  },
});
