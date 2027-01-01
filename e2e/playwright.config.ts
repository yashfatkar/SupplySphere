import { defineConfig } from '@playwright/test';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/supplysphere_test';
const env = { ...process.env, DATABASE_URL, DB_SCHEMA: 'supplysphere_e2e', SERVICE_KEY: 'e2e-service-key' } as Record<string, string>;

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  timeout: 90_000,
  use: {
    baseURL: 'http://localhost:4100', screenshot: 'only-on-failure', trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  webServer: [
    { command: `${process.env.PYTHON ?? 'python3'} -m uvicorn app.main:app --port 8101 --no-access-log`, cwd: '../services/planning', url: 'http://localhost:8101/health', env },
    { command: 'node ../../e2e/reset.mjs && node dist/server.js', cwd: '../apps/api', url: 'http://localhost:4100/health', env: { ...env, PORT: '4100', PLANNING_URL: 'http://localhost:8101', SEED_DEMO: 'true' } },
  ],
});
