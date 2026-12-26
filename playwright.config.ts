import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/web",
  timeout: 25_000,
  expect: { timeout: 4500 },
  outputDir: "./target/playwright",
  fullyParallel: false,
  workers: 2,
  retries: 0,
  use: {
    channel: process.platform === "win32" ? "msedge" : undefined,
    headless: true,
    viewport: { width: 1280, height: 760 },
    locale: "zh-CN",
    colorScheme: "light",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: { args: ["--disable-background-networking", "--no-first-run", "--mute-audio"] },
  },
});
