'use strict';

/**
 * Builds the consolidated report from whatever result files exist:
 *   reports/jest-results.json       (Jest reporter: external Node tests)
 *   reports/e2e-results.json        (Playwright JSON reporter)
 *   reports/simulation-results.json (server suites run locally in SIMULATION; never published)
 *   reports/netsuite-results.json   (run-tests.js: results fetched from the RESTlet)
 * and writes reports/fcp-report.json, fcp-report.html and fcp-junit.xml.
 *
 * Source files that do not exist are listed as "not run"; nothing is invented.
 * passRate = passed / (passed + failed + errors) * 100, null when none ran.
 */
const fs = require('fs');
const path = require('path');

const ID = /^(FCP-[A-Z]{2,6}-\d{3})\b/;
const STATUSES = ['PASSED', 'FAILED', 'ERROR', 'SKIPPED', 'BLOCKED', 'NOT_IMPLEMENTED', 'NOT_APPLICABLE'];

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }

function summarise(results) {
  const s = { total: results.length, passed: 0, failed: 0, errors: 0, skipped: 0, blocked: 0, notImplemented: 0, notApplicable: 0, passRate: null };
  const key = { PASSED: 'passed', FAILED: 'failed', ERROR: 'errors', SKIPPED: 'skipped', BLOCKED: 'blocked', NOT_IMPLEMENTED: 'notImplemented', NOT_APPLICABLE: 'notApplicable' };
  results.forEach((r) => { if (key[r.status]) s[key[r.status]]++; });
  const executed = s.passed + s.failed + s.errors;
  s.passRate = executed ? Math.round(s.passed / executed * 10000) / 100 : null;
  return s;
}

/** Playwright JSON -> results keyed by FCP id. */
function fromPlaywright(json) {
  const out = {};
  const walk = (suite, titles) => {
    (suite.specs || []).forEach((spec) => {
      const m = spec.title.match(ID);
      if (!m) return;
      const results = (spec.tests || []).flatMap((t) => t.results || []);
      const statuses = (spec.tests || []).map((t) => t.status || (t.results && t.results[0] && t.results[0].status));
      let status = 'PASSED';
      if (statuses.some((s) => s === 'unexpected' || s === 'failed' || s === 'timedOut')) status = 'FAILED';
      else if (statuses.every((s) => s === 'skipped')) status = 'SKIPPED';
      const failure = results.map((r) => r.error && r.error.message).filter(Boolean).join('\n').slice(0, 4000) || null;
      const skipNote = (spec.tests || []).flatMap((t) => t.annotations || []).filter((a) => a.type === 'skip').map((a) => a.description).filter(Boolean)[0];
      out[m[1]] = {
        testId: m[1], status, durationMs: results.reduce((s, r) => s + (r.duration || 0), 0), source: 'playwright',
        reason: status === 'SKIPPED' ? (skipNote || 'skipped') : null,
        cases: [{ title: titles.concat(spec.title).join(' > '), status, failure }],
        evidence: results.flatMap((r) => (r.attachments || []).map((a) => a.path || a.name)).filter(Boolean).slice(0, 20)
      };
    });
    (suite.suites || []).forEach((s) => walk(s, titles.concat(s.title || [])));
  };
  (json && json.suites || []).forEach((s) => walk(s, [s.title]));
  return Object.values(out);
}

function collect(reportsDir) {
  const sources = [];
  const results = [];
  const jest = readJson(path.join(reportsDir, 'jest-results.json'));
  sources.push({ source: 'jest', file: 'jest-results.json', present: !!jest, finishedAt: jest && jest.finishedAt, untagged: jest && jest.untagged });
  (jest && jest.results || []).forEach((r) => results.push(Object.assign({ source: 'jest' }, r)));
  const pw = readJson(path.join(reportsDir, 'e2e-results.json'));
  sources.push({ source: 'playwright', file: 'e2e-results.json', present: !!pw });
  fromPlaywright(pw).forEach((r) => results.push(r));
  const sim = readJson(path.join(reportsDir, 'simulation-results.json'));
  sources.push({ source: 'simulation-local', file: 'simulation-results.json', present: !!sim, executionId: sim && sim.executionId });
  (sim && sim.results || []).forEach((r) => results.push(Object.assign({}, r, { source: 'simulation-local' })));
  const ns = readJson(path.join(reportsDir, 'netsuite-results.json'));
  sources.push({ source: 'netsuite', file: 'netsuite-results.json', present: !!ns, executionId: ns && ns.executionId, status: ns && ns.status, environment: ns && ns.environment });
  (ns && ns.results || []).forEach((r) => results.push(Object.assign({}, r, { source: 'netsuite:' + (ns.environment || '') })));
  return { sources, results };
}

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const xmlEsc = (s) => esc(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function html(report) {
  const s = report.summary;
  const rows = report.results.map((r) => '<tr class="' + esc(r.status) + '"><td>' + esc(r.testId) + '</td><td>' + esc(r.module || '') + '</td><td>' + esc(r.name || (r.cases && r.cases[0] && r.cases[0].title) || '') +
    '</td><td><b>' + esc(r.status) + '</b></td><td>' + esc(r.source) + '</td><td>' + esc(r.durationMs) + '</td><td><pre>' +
    esc([r.reason, ...(r.cases || []).map((c) => c.failure).filter(Boolean)].filter(Boolean).join('\n').slice(0, 3000)) + '</pre></td></tr>').join('\n');
  const src = report.sources.map((x) => '<li>' + esc(x.source) + ': ' + (x.present ? 'present' + (x.executionId ? ' (' + esc(x.executionId) + ', ' + esc(x.status) + ')' : '') : '<b>not run</b>') + '</li>').join('');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Dynamic FCP test report</title><style>' +
    'body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d1d1f}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}' +
    'th{background:#f4f4f6}tr.FAILED td,tr.ERROR td{background:#fdecec}tr.SKIPPED td,tr.BLOCKED td,tr.NOT_IMPLEMENTED td,tr.NOT_APPLICABLE td{color:#666}pre{white-space:pre-wrap;margin:0;font-size:12px}' +
    '.k{display:inline-block;margin-right:18px}</style></head><body><h1>Dynamic FCP test report</h1><p>Generated ' + esc(report.generatedAt) + '</p>' +
    '<p>' + ['total', 'passed', 'failed', 'errors', 'skipped', 'blocked', 'notImplemented', 'notApplicable'].map((k) => '<span class="k">' + k + ': <b>' + s[k] + '</b></span>').join('') +
    '<span class="k">pass rate: <b>' + (s.passRate === null ? 'n/a' : s.passRate + '%') + '</b></span></p><h2>Sources</h2><ul>' + src + '</ul>' +
    '<p>Pass rate counts only executed tests (passed, failed, errors). Skipped and blocked tests are not successes. Coverage is reported separately (docs/FCP_TEST_COVERAGE_MATRIX.md).</p>' +
    '<h2>Results</h2><table><thead><tr><th>Test</th><th>Module</th><th>Name</th><th>Status</th><th>Source</th><th>ms</th><th>Detail</th></tr></thead><tbody>' + rows + '</tbody></table></body></html>\n';
}

function junit(report) {
  const bySource = {};
  report.results.forEach((r) => { (bySource[r.source] = bySource[r.source] || []).push(r); });
  const suites = Object.entries(bySource).map(([source, list]) => {
    const s = summarise(list);
    const cases = list.map((r) => {
      const name = xmlEsc(r.testId + ' ' + (r.name || (r.cases && r.cases[0] && r.cases[0].title) || ''));
      const detail = xmlEsc([r.reason, ...(r.cases || []).map((c) => c.failure).filter(Boolean)].filter(Boolean).join('\n').slice(0, 8000));
      let inner = '';
      if (r.status === 'FAILED') inner = '<failure message="' + xmlEsc(r.reason || 'failed') + '">' + detail + '</failure>';
      else if (r.status === 'ERROR') inner = '<error message="' + xmlEsc(r.reason || 'error') + '">' + detail + '</error>';
      else if (r.status !== 'PASSED') inner = '<skipped message="' + xmlEsc(r.status + (r.reason ? ': ' + r.reason : '')) + '"/>';
      return '    <testcase classname="' + xmlEsc((r.module || 'FCP') + '.' + source) + '" name="' + name + '" time="' + ((r.durationMs || 0) / 1000).toFixed(3) + '">' + inner + '</testcase>';
    }).join('\n');
    return '  <testsuite name="' + xmlEsc(source) + '" tests="' + s.total + '" failures="' + s.failed + '" errors="' + s.errors + '" skipped="' + (s.total - s.passed - s.failed - s.errors) + '">\n' + cases + '\n  </testsuite>';
  }).join('\n');
  const t = report.summary;
  return '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="Dynamic FCP" tests="' + t.total + '" failures="' + t.failed + '" errors="' + t.errors + '">\n' + suites + '\n</testsuites>\n';
}

/** Test metadata (module, name, priority) from the framework registry, so every source reports them. */
function registryIndex() {
  try {
    const { loadFramework } = require('./netsuite-local');
    const fw = loadFramework();
    const reg = fw.registry.create(fw.suiteIndex.suites, fw.externalCatalog.tests);
    return Object.fromEntries(reg.all().map((t) => [t.id, { module: t.module, name: t.name, priority: t.priority }]));
  } catch (e) {
    return {};
  }
}

function build(reportsDir) {
  const { sources, results } = collect(reportsDir);
  const index = registryIndex();
  results.forEach((r) => { const m = index[r.testId]; if (m) { r.module = r.module || m.module; r.name = r.name || m.name; r.priority = r.priority || m.priority; } });
  results.sort((a, b) => a.testId.localeCompare(b.testId) || String(a.source).localeCompare(String(b.source)));
  const report = { generatedAt: new Date().toISOString(), sources, summary: summarise(results), results };
  report.summary.bySource = Object.fromEntries([...new Set(results.map((r) => r.source))].map((s) => [s, summarise(results.filter((r) => r.source === s))]));
  return report;
}

function write(reportsDir) {
  fs.mkdirSync(reportsDir, { recursive: true });
  const report = build(reportsDir);
  fs.writeFileSync(path.join(reportsDir, 'fcp-report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(reportsDir, 'fcp-report.html'), html(report));
  fs.writeFileSync(path.join(reportsDir, 'fcp-junit.xml'), junit(report));
  return report;
}

module.exports = { build, write, summarise, fromPlaywright, html, junit, STATUSES };
