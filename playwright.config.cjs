const { defineConfig, devices } = require('@playwright/test');

const baseURL = 'http://127.0.0.1:3012';
module.exports = defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.spec.cjs',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: {
    command: 'npm -w @navitara/web exec -- next start -p 3012 --hostname 127.0.0.1',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
