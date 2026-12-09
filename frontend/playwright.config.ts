import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'test',
  testMatch: '**/*.spec.ts',
  timeout: 28_000,
  fullyParallel: true,
  workers: 3,
  reporter: 'list',
  use: {
    baseURL: process.env.MEZOL_E2E_URL || 'http://127.0.0.1:4397',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], channel: process.env.MEZOL_E2E_BUNDLED_CHROMIUM ? undefined : 'chrome' } }],
});
