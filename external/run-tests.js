#!/usr/bin/env node
'use strict';

/**
 * Command line client for the Dynamic FCP testing RESTlet.
 *
 *   node run-tests.js health
 *   node run-tests.js runAll [--include-external] [--async] [--engine MAP_REDUCE]
 *   node run-tests.js runModule --module OPTIMIZER
 *   node run-tests.js runTest --test FCP-DI-001
 *   node run-tests.js runSmokeTests | runRegression | runIntegration | runPerformance | runDataIntegrity
 *   node run-tests.js validateScenario --scenario PLANNING_SYNC_HEALTH
 *   node run-tests.js runFailedTests [--execution FCP-TEST-...]      (default: last execution)
 *   node run-tests.js status --execution FCP-TEST-...
 *   node run-tests.js compare --current FCP-TEST-... (--base FCP-TEST-... | --baseline)
 *   node run-tests.js registerExternalResults [--execution FCP-TEST-...]
 *   node run-tests.js report                                          (local only)
 *
 * Common options: --mode READ_ONLY|SIMULATION|E2E (default READ_ONLY),
 *   --fail-on CRITICAL,HIGH (priorities that fail the process; default: any),
 *   --publish (after a run that waits for external results, send local Jest/Playwright results),
 *   --poll-ms 10000, --max-wait-ms 3600000, --allow-unconfigured.
 *
 * Exit codes: 0 success; 1 tests failed (per --fail-on) or execution FAILED/TIMEOUT/CANCELLED;
 *   2 request rejected or client error; 3 NetSuite not configured (0 with --allow-unconfigured);
 *   4 execution still running when --max-wait-ms elapsed.
 *
 * SANDBOX_WRITE is not offered here: writes must be started deliberately
 * (Postman or a direct call) by someone with a write role.
 */
const fs = require('fs');
const path = require('path');
require('./lib/env').load();
const { createClient, readConfig, ConfigError } = require('./lib/netsuite-client');
const reportWriter = require('./lib/report-writer');

const REPORTS = path.join(__dirname, 'reports');
const LAST = path.join(REPORTS, 'last-execution.json');
const RUN_COMMANDS = ['runAll', 'runModule', 'runTest', 'runSmokeTests', 'runRegression', 'runIntegration', 'runPerformance',
  'runDataIntegrity', 'runFailedTests', 'validateScenario'];
const ACTIVE = ['QUEUED', 'RUNNING', 'CANCEL_REQUESTED'];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true; else { out[key] = next; i++; }
  }
  return out;
}

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function writeJson(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }

function lastExecutionId() { const l = readJson(LAST); return l && l.executionId; }

function requireOk(res) {
  if (!res || res.success !== true) {
    const e = new Error('Request rejected: ' + JSON.stringify(res && res.error ? res.error : res));
    e.exitCode = 2;
    throw e;
  }
  return res;
}

async function poll(client, executionId, args) {
  const every = Number(args.pollMs) || 10000;
  const maxWait = Number(args.maxWaitMs) || 3600000;
  const t0 = Date.now();
  for (;;) {
    const st = requireOk(await client.get('getExecutionStatus', { executionId }));
    log('  ' + new Date().toISOString() + ' ' + st.status + ' ' + st.progress.completed + '/' + st.progress.serverTests + ' server tests' +
      (st.progress.externalPending ? ', ' + st.progress.externalPending + ' external pending' : ''));
    if (!ACTIVE.includes(st.status)) return st;
    if (Date.now() - t0 > maxWait) {
      const e = new Error('Execution ' + executionId + ' still ' + st.status + ' after ' + maxWait + ' ms. Check later with: node run-tests.js status --execution ' + executionId);
      e.exitCode = 4;
      throw e;
    }
    await sleep(every);
  }
}

async function fetchResults(client, executionId) {
  const rows = [];
  let page = 1;
  let res;
  do {
    res = requireOk(await client.get('getExecutionResults', { executionId, page, pageSize: 500 }));
    rows.push(...res.results.items);
    page++;
  } while (page <= res.results.totalPages);
  const details = {};
  let fpage = 1, f;
  do {
    f = requireOk(await client.get('getFailedTests', { executionId, page: fpage, pageSize: 50 }));
    f.failed.items.forEach((x) => { details[x.testId] = x; });
    fpage++;
  } while (fpage <= f.failed.totalPages);
  return { header: res, results: rows.map((r) => Object.assign({}, r, details[r.testId] ? { reason: details[r.testId].reason, failedAssertions: details[r.testId].failedAssertions, error: details[r.testId].error, diagnostics: details[r.testId].diagnostics } : {})) };
}

function localExternalResults() {
  const out = [];
  const jest = readJson(path.join(REPORTS, 'jest-results.json'));
  (jest && jest.results || []).forEach((r) => out.push({ testId: r.testId, status: r.status, durationMs: Math.round(r.durationMs || 0), cases: (r.cases || []).slice(0, 50) }));
  const pw = reportWriter.fromPlaywright(readJson(path.join(REPORTS, 'e2e-results.json')));
  pw.forEach((r) => out.push({ testId: r.testId, status: r.status, durationMs: Math.round(r.durationMs || 0), reason: r.reason, cases: r.cases, evidence: r.evidence }));
  return out;
}

function batches(list, maxBytes) {
  const out = [[]];
  let size = 0;
  list.forEach((item) => {
    const s = JSON.stringify(item).length + 1;
    if (size + s > maxBytes && out[out.length - 1].length) { out.push([]); size = 0; }
    out[out.length - 1].push(item);
    size += s;
  });
  return out.filter((b) => b.length);
}

async function publish(client, executionId, args) {
  const results = localExternalResults();
  if (!results.length) { log('No local Jest/Playwright results with FCP ids (run npm run test:local / test:e2e first).'); return null; }
  let id = executionId;
  let last = null;
  for (const batch of batches(results, 80000)) {
    const body = { runner: args.runner || (process.env.GITHUB_ACTIONS ? 'github-actions' : 'local'), results: batch };
    if (id) body.executionId = id;
    if (process.env.GITHUB_SHA) body.commit = process.env.GITHUB_SHA;
    last = requireOk(await client.post('registerExternalResults', body));
    id = last.executionId;
    if (last.invalid && last.invalid.length) log('  rejected: ' + JSON.stringify(last.invalid.slice(0, 10)));
  }
  log('External results registered: ' + id + ' -> ' + last.status + ' (' + JSON.stringify(last.summary) + ')');
  return last;
}

function exitCodeFor(status, results, args) {
  if (['FAILED', 'TIMEOUT', 'CANCELLED'].includes(status)) return 1;
  const priorities = args.failOn && args.failOn !== true ? String(args.failOn).toUpperCase().split(',') : null;
  const failing = results.filter((r) => (r.status === 'FAILED' || r.status === 'ERROR') && (!priorities || priorities.includes(String(r.priority).toUpperCase())));
  return failing.length ? 1 : 0;
}

async function runCommand(client, command, args) {
  const body = { mode: String(args.mode || 'READ_ONLY').toUpperCase(), compact: true };
  if (body.mode === 'SANDBOX_WRITE') { const e = new Error('SANDBOX_WRITE is not available from the CLI.'); e.exitCode = 2; throw e; }
  if (args.async) body.async = true;
  if (args.engine) body.engine = String(args.engine).toUpperCase();
  if (args.includeExternal && command === 'runAll') body.includeExternal = true;
  if (args.label) body.label = String(args.label);
  if (process.env.GITHUB_SHA) body.commit = process.env.GITHUB_SHA;
  if (command === 'runModule') body.module = args.module;
  if (command === 'runTest') body.testId = args.test;
  if (command === 'validateScenario') body.scenarioId = args.scenario;
  if (command === 'runFailedTests') body.executionId = args.execution || lastExecutionId();
  if (command === 'runFailedTests' && !body.executionId) { const e = new Error('No --execution given and no reports/last-execution.json.'); e.exitCode = 2; throw e; }

  log('POST ' + command + ' ' + JSON.stringify(Object.assign({}, body, { compact: undefined })));
  const res = requireOk(await client.post(command, body));
  log('  executionId ' + res.executionId + ' status ' + res.status + (res.async ? ' (async, task ' + res.taskId + ')' : ''));
  writeJson(LAST, { executionId: res.executionId, command, at: new Date().toISOString() });
  let status = res.status;
  if (ACTIVE.includes(status)) status = (await poll(client, res.executionId, args)).status;
  if (status === 'WAITING_EXTERNAL_RUNNER' && args.publish) {
    const p = await publish(client, res.executionId, args);
    if (p) status = p.status;
  }
  const fetched = await fetchResults(client, res.executionId);
  const out = { executionId: res.executionId, environment: res.environment, status, command, summary: fetched.header.summary && fetched.header.summary.summary, results: fetched.results };
  writeJson(path.join(REPORTS, 'netsuite-results.json'), out);
  const report = reportWriter.write(REPORTS);
  log('Execution ' + res.executionId + ': ' + status + ' ' + JSON.stringify(out.summary));
  log('Reports: reports/fcp-report.html, fcp-report.json, fcp-junit.xml (all sources: ' + JSON.stringify(report.summary) + ')');
  if (status === 'WAITING_EXTERNAL_RUNNER') log('External tests are pending. Send them with: node run-tests.js registerExternalResults --execution ' + res.executionId);
  return exitCodeFor(status, out.results, args);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  if (!command || args.help) { log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); return 0; }

  if (command === 'report') {
    const r = reportWriter.write(REPORTS);
    log('Report written: ' + JSON.stringify(r.summary));
    r.sources.forEach((s) => log('  ' + s.source + ': ' + (s.present ? 'present' : 'not run')));
    return exitCodeFor(null, r.results, args);
  }

  let client;
  try {
    client = createClient(readConfig());
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    log('NetSuite is not configured: ' + e.message);
    log('Nothing was run or simulated against NetSuite. See documentation/INSTALLATION.md and external/.env.example.');
    return args.allowUnconfigured ? 0 : 3;
  }
  log('Account ' + client.config.account + (client.config.isSandbox ? ' (Sandbox)' : '') + ', auth ' + client.config.auth);

  if (command === 'health') {
    const h = requireOk(await client.get('health'));
    log(JSON.stringify({ status: h.status, environment: h.environment, registry: h.registry, persistence: h.persistence, governance: h.governance }, null, 2));
    return h.status === 'OK' ? 0 : 1;
  }
  if (command === 'status') {
    const st = requireOk(await client.get('getExecutionStatus', { executionId: args.execution || lastExecutionId() }));
    log(JSON.stringify(st, null, 2));
    return 0;
  }
  if (command === 'compare') {
    const body = { currentExecutionId: args.current || lastExecutionId() };
    if (args.baseline) body.useActiveBaseline = true; else body.baseExecutionId = args.base;
    const c = requireOk(await client.post('compareExecutions', body));
    writeJson(path.join(REPORTS, 'comparison.json'), c);
    log(JSON.stringify(c.comparison.totals, null, 2));
    log('Regressions: ' + (c.comparison.regressions.join(', ') || 'none'));
    return c.comparison.regressions.length ? 1 : 0;
  }
  if (command === 'registerExternalResults') {
    const p = await publish(client, args.execution || null, args);
    return p ? exitCodeFor(p.status, [], args) : 2;
  }
  if (RUN_COMMANDS.includes(command)) return runCommand(client, command, args);
  log('Unknown command ' + command + '. Use --help.');
  return 2;
}

if (require.main === module) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(e.message);
    process.exit(e.exitCode || 2);
  });
}

module.exports = { parseArgs, exitCodeFor, batches, localExternalResults, main };
