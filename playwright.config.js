const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "tests",
  timeout: 30000,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    channel: "chrome",
    headless: true,
    serviceWorkers: "block",
    viewport: { width: 1280, height: 800 },
    launchOptions: {
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    },
  },
  webServer: {
    command: "node tests/static-server.js",
    url: "http://127.0.0.1:4173/",
    reuseExistingServer: true,
    timeout: 20000,
  },
});
