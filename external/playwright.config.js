'use strict';

/**
 * Playwright E2E against a REAL NetSuite Sandbox planner page.
 *
 * Nothing is simulated: without NS_E2E_PLANNER_URL and a saved login state
 * (NS_E2E_STORAGE_STATE, created by `npx playwright codegen --save-storage`),
 * every spec is skipped with the reason. The runner never types credentials.
 */
const { defineConfig } = require('@playwright/test');
require('./lib/env').load();

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 120000,
  retries: 0,
  workers: 1,
  outputDir: './reports/e2e-artifacts',
  reporter: [['list'], ['json', { outputFile: './reports/e2e-results.json' }], ['junit', { outputFile: './reports/e2e-junit.xml' }]],
  use: {
    storageState: process.env.NS_E2E_STORAGE_STATE || undefined,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    viewport: { width: 1600, height: 900 }
  }
});
