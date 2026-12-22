'use strict';

/**
 * Runs the SERVER suites (SHARED tests) locally in SIMULATION mode against the
 * real Dynamic FCP libraries, through the same registry/runner the RESTlet
 * uses. One Jest case per framework test, so a failing FCP behaviour fails
 * here with its assertions and diagnostics.
 *
 * Titles start with "[SIMULATION]" on purpose: these are server tests, whose
 * official results come from NetSuite; the Jest reporter only maps titles that
 * start with an FCP id to external results.
 *
 * Live tests (SERVER context: READ_ONLY / SANDBOX_WRITE) must be SKIPPED here,
 * never PASSED: they need a NetSuite account.
 */
const fs = require('fs');
const path = require('path');
const { runLocal } = require('../../lib/netsuite-local');

const run = runLocal({});
const byId = Object.fromEntries(run.results.map((r) => [r.testId, r]));
const shared = run.results.filter((r) => r.executionContext === 'SHARED');
const live = run.results.filter((r) => r.executionContext === 'SERVER');

// Local evidence for the consolidated report (source "simulation-local"). It is never sent to
// NetSuite with registerExternalResults: server results there come from the RESTlet runs.
afterAll(() => {
  const dir = path.join(__dirname, '..', '..', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'simulation-results.json'), JSON.stringify({
    executionId: run.executionId, mode: 'SIMULATION', environment: 'LOCAL', finishedAt: new Date().toISOString(),
    results: run.results.map((r) => ({ testId: r.testId, module: r.module, name: r.name, priority: r.priority, status: r.status,
      durationMs: r.durationMs, reason: r.reason, error: r.error, failedAssertions: (r.assertions || []).filter((a) => a.status !== 'PASSED').slice(0, 10),
      diagnostics: r.diagnostics }))
  }, null, 2));
});

test('[SIMULATION] the registry has no problems', () => {
  expect(run.problems).toEqual([]);
});

test.each(shared.map((r) => [r.testId, r.name]))('[SIMULATION] %s %s', (id) => {
  const r = byId[id];
  const failed = (r.assertions || []).filter((a) => a.status !== 'PASSED');
  const detail = JSON.stringify({ status: r.status, reason: r.reason, error: r.error, failedAssertions: failed.slice(0, 5), diagnostics: r.diagnostics }, null, 2);
  expect({ id, status: r.status }).toEqual({ id, status: 'PASSED' });
  if (r.status !== 'PASSED') throw new Error(detail);
});

test('[SIMULATION] live tests are never reported as PASSED without NetSuite', () => {
  const wrong = live.filter((r) => !['SKIPPED', 'NOT_IMPLEMENTED', 'NOT_APPLICABLE', 'BLOCKED'].includes(r.status)).map((r) => r.testId + '=' + r.status);
  expect(wrong).toEqual([]);
  expect(live.length).toBeGreaterThan(0);
});
