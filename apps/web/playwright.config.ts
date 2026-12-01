import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a running stack: backend (docker compose in the
 * platform repo) + `npm run dev`. Credentials of a dev-realm test user come
 * from E2E_USERNAME / E2E_PASSWORD (never committed).
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: process.env.E2E_CHANNEL ?? 'chrome' } },
  ],
});
