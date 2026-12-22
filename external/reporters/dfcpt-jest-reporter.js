'use strict';

/**
 * Jest reporter: maps every Jest test whose title starts with an FCP test id
 * ("FCP-OPT-001 ...") to a framework result and writes
 * reports/jest-results.json. A test id with several Jest cases gets the worst
 * status (FAILED > ERROR > SKIPPED > PASSED). Jest tests without an id are
 * counted separately (harness self-tests).
 */
const fs = require('fs');
const path = require('path');

const ID = /^(FCP-[A-Z]{2,6}-\d{3})\b/;
const RANK = { FAILED: 4, ERROR: 3, NOT_IMPLEMENTED: 2, SKIPPED: 1, PASSED: 0 };

function statusOf(a) {
  if (a.status === 'passed') return 'PASSED';
  if (a.status === 'failed') return 'FAILED';
  if (a.status === 'todo') return 'NOT_IMPLEMENTED';
  return 'SKIPPED';
}

function stripAnsi(s) { return String(s || '').replace(/\u001b\[[0-9;]*m/g, ''); }

class DfcptJestReporter {
  constructor(globalConfig) { this.rootDir = globalConfig.rootDir; }

  onRunComplete(contexts, aggregated) {
    const byId = {};
    const untagged = { passed: 0, failed: 0, skipped: 0 };
    aggregated.testResults.forEach((file) => {
      const rel = path.relative(this.rootDir, file.testFilePath);
      if (file.testExecError) {
        untagged.failed++;
      }
      file.testResults.forEach((a) => {
        const title = a.title;
        const m = title.match(ID) || (a.ancestorTitles || []).join(' ').match(ID);
        const st = statusOf(a);
        if (!m) {
          if (st === 'PASSED') untagged.passed++; else if (st === 'FAILED') untagged.failed++; else untagged.skipped++;
          return;
        }
        const id = m[1];
        const entry = byId[id] || (byId[id] = { testId: id, status: 'PASSED', durationMs: 0, cases: [], file: rel });
        entry.durationMs += a.duration || 0;
        entry.cases.push({ title: [].concat(a.ancestorTitles || [], title).join(' > '), status: st,
          failure: a.failureMessages && a.failureMessages.length ? stripAnsi(a.failureMessages.join('\n')).slice(0, 4000) : null });
        if (RANK[st] > RANK[entry.status]) entry.status = st;
      });
    });
    // A test id whose cases were all skipped is SKIPPED; mixed passed+skipped stays PASSED only if at least one ran.
    Object.values(byId).forEach((e) => {
      if (e.status === 'PASSED' && !e.cases.some((c) => c.status === 'PASSED')) e.status = 'SKIPPED';
    });
    const out = {
      tool: 'jest', finishedAt: new Date().toISOString(),
      totals: { tests: aggregated.numTotalTests, passed: aggregated.numPassedTests, failed: aggregated.numFailedTests, pending: aggregated.numPendingTests },
      untagged, results: Object.values(byId).sort((a, b) => a.testId.localeCompare(b.testId))
    };
    const dir = path.join(this.rootDir, 'reports');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'jest-results.json'), JSON.stringify(out, null, 2));
  }
}

module.exports = DfcptJestReporter;
