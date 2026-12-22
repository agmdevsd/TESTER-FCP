'use strict';

/**
 * PERFORMANCE (planner algorithms outside NetSuite) on synthetic boards.
 * Sizes: PERF_SIZES (default 10,100,500,1000; add 5000,10000 for the full
 * profile). Limits: perf-limits.json (ms per size). Results, including the
 * timings, go to reports/perf-results.json so run-tests.js can compare them
 * with a baseline. Correctness invariants are checked at every size.
 */
const fs = require('fs');
const path = require('path');
const { S, board } = require('./helpers');

const SIZES = (process.env.PERF_SIZES || '10,100,500,1000').split(',').map(Number).filter((n) => n > 0);
const LIMITS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'perf-limits.json'), 'utf8'));
const results = [];

function timeIt(fn) { const t0 = process.hrtime.bigint(); const out = fn(); return { out, ms: Number(process.hrtime.bigint() - t0) / 1e6 }; }
async function timeItAsync(fn) { const t0 = process.hrtime.bigint(); const out = await fn(); return { out, ms: Number(process.hrtime.bigint() - t0) / 1e6 }; }

afterAll(() => {
  const dir = path.join(__dirname, '..', '..', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'perf-results.json'), JSON.stringify({ finishedAt: new Date().toISOString(), node: process.version, results }, null, 2));
});

describe('Planner performance', () => {
  test.each(SIZES)('FCP-PERF-101 optimizer on %i operations: within the limit, no loss, no duplicates', async (n) => {
    const days = Math.max(5, Math.ceil(n / 40));
    const plan = S.generatePlan(n, { year: 2027, month: 3, startDay: 1, seed: 3, workCenters: Math.max(5, Math.ceil(n / 100)) });
    const h = board({ tasks: plan.tasks, workCenters: plan.workCenters, filters: { startDate: '2027-03-01T00:00:00.000Z', endDate: '2027-06-30T23:59:59.000Z' } });
    const opts = Object.assign(h.ctx.getDefaultOptimizationOptions(), { now: Date.UTC(2027, 1, 25) });
    const end = new Date(Date.UTC(2027, 2, 1 + days)).toISOString().slice(0, 10);
    const r = await timeItAsync(() => h.ctx.optimizeScheduleForDateRange(h.ctx.getFilteredTasks(), '2027-03-01', end, opts));
    const merged = h.ctx.mergeFilteredOptimizationResults(r.out.tasks).filter((t) => !t.isProfileChange);
    const ids = merged.map((t) => t.id);
    results.push({ testId: 'FCP-PERF-101', function: 'optimizeScheduleForDateRange', size: n, ms: Math.round(r.ms), changed: r.out.changedCount });
    expect(new Set(ids).size).toBe(n);
    const limit = (LIMITS.optimizer || {})[String(n)];
    if (limit) expect(r.ms).toBeLessThanOrEqual(limit);
  });

  test.each(SIZES)('FCP-PERF-102 filtering and booked hours on %i operations within the limit', (n) => {
    const plan = S.generatePlan(n, { year: 2027, month: 3, startDay: 1, seed: 5 });
    plan.tasks.forEach((t, i) => { t.assignedMachineIds = ['M' + (i % 7)]; });
    const h = board({ tasks: plan.tasks, workCenters: plan.workCenters, filterDefinitions: [{ taskAttr: 'workCenterId', label: 'WC', multi: true }],
      filters: { workCenterId: ['1', '2'] } });
    h.set('allResources', { machines: [], employees: [], tools: [], calendarsById: {} });
    const f = timeIt(() => h.ctx.getFilteredTasks());
    const b = timeIt(() => h.ctx.calculateAssignmentBookedHours('machine'));
    results.push({ testId: 'FCP-PERF-102', function: 'getFilteredTasks', size: n, ms: Math.round(f.ms * 100) / 100 },
      { testId: 'FCP-PERF-102', function: 'calculateAssignmentBookedHours', size: n, ms: Math.round(b.ms * 100) / 100 });
    // Independent: filtered = tasks on work center 1 or 2 within March (the month of currentDate).
    const expected = plan.tasks.filter((t) => ['1', '2'].includes(t.workCenterId) && t.startDate.startsWith('2027-03')).length;
    expect(f.out.length).toBe(expected);
    const limit = (LIMITS.filterAndBooked || {})[String(n)];
    if (limit) expect(f.ms + b.ms).toBeLessThanOrEqual(limit);
  });
});
