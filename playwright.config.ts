import 'dotenv/config';
import fs from 'fs';
import { defineConfig } from '@playwright/test';

const preinstalledHeadlessChrome =
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';

const executablePath =
  process.env.CHROME_EXECUTABLE_PATH ||
  (fs.existsSync(preinstalledHeadlessChrome) ? preinstalledHeadlessChrome : undefined);

export default defineConfig({
  testDir: './tests/e2e/specs',
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:3000',
    headless: true,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    },
  },
  ...(process.env.CI && !process.env.E2E_BASE_URL
    ? {
        webServer: {
          command: 'NODE_ENV=production node server.ts',
          url: 'http://127.0.0.1:3000/api/health/ready',
          timeout: 30_000,
          reuseExistingServer: false,
        },
      }
    : {}),
});
