'use strict';

/**
 * OPTIMIZER and "optimizer respects active planner filters" (requirement 4.12)
 * on the REAL planner bundle: getOptimizationScope, isOptimizationReschedulable,
 * optimizeScheduleForDateRange, mergeFilteredOptimizationResults,
 * optimizeSchedule and showOptimizationModal (client/js/scheduling.js, modals.js).
 *
 * Board: work center 1, 8h Mon-Fri from 08:00, week of Mon 2027-03-01 (in the
 * future, so the "now" floor does not interfere). Expected values come from
 * the helpers' independent oracles, never from planner functions.
 */
const { S, board, optimize, dailyLoad, precedenceViolations, overlaps, byId } = require('./helpers');

const RANGE = ['2027-03-01', '2027-03-05'];
const DATE_FILTERS = { startDate: '2027-03-01T00:00:00.000Z', endDate: '2027-03-05T23:59:59.000Z' };
const NOW = Date.UTC(2027, 1, 25);
const due = '3/20/2027';

function mixedBoard() {
  return [
    S.task(1, { workOrderId: '2000', workOrder: 'WO-H', runTime: 480, dueDate: due, startDate: S.wall(2027, 3, 1, 8, 0) }),
    S.task(2, { workOrderId: '1000', workOrder: 'WO-V', runTime: 120, dueDate: due, startDate: S.wall(2027, 3, 3, 10, 0) }),
    S.task(3, { workOrderId: '1000', workOrder: 'WO-V', runTime: 60, isLocked: true, dueDate: due, startDate: S.wall(2027, 3, 4, 13, 0), manufacturingTaskId: '7003' }),
    S.task(4, { workOrderId: '1000', workOrder: 'WO-V', runTime: 60, status: 'In Progress', dueDate: due, startDate: S.wall(2027, 3, 5, 8, 0), manufacturingTaskId: '7004' }),
    S.task(5, { workOrderId: '1000', workOrder: 'WO-V', runTime: 60, status: 'Completed', dueDate: due, startDate: S.wall(2027, 3, 5, 10, 0), manufacturingTaskId: '7005' }),
    // Downtime in the shape getPlanningData returns: no work order, setup/run 0, duration in downtimeDuration (minutes).
    S.task(6, { workOrderId: '', workOrder: '', isDowntime: true, setupTime: 0, runTime: 0, expectedHours: 1, downtimeDuration: 60,
      downtimeReason: 'Maintenance', name: 'Downtime - Maintenance', startDate: S.wall(2027, 3, 2, 14, 0), endDate: S.wall(2027, 3, 2, 15, 0), manufacturingTaskId: '' })
  ];
}

describe('Optimizer scope with active filters (4.12)', () => {
  test('FCP-OPT-001 scope = tasks matching the filters that are reschedulable; summary counts and labels', () => {
    const h = board({ tasks: mixedBoard(), filters: Object.assign({ workOrderId: '1000' }, DATE_FILTERS) });
    h.set('filterValues', { workOrderId: [{ id: '1000', text: 'WO-V' }] });
    const scope = h.ctx.getOptimizationScope();
    // Independent expectation: WO 1000 tasks minus locked (3), in progress (4), completed (5).
    expect(scope.tasks.map((t) => t.id)).toEqual(['2']);
    expect(scope.total).toBe(6);
    expect(scope.activeFilters).toEqual(['Work Order = WO-V']);
  });

  test('FCP-OPT-008 without filters the scope is every reschedulable task in the date range and no scope ids are passed', async () => {
    const h = board({ tasks: mixedBoard(), filters: Object.assign({}, DATE_FILTERS) });
    const scope = h.ctx.getOptimizationScope();
    expect(scope.tasks.map((t) => t.id).sort()).toEqual(['1', '2']);
    expect(scope.activeFilters).toEqual([]);
    const run = await optimize(h, RANGE, { now: NOW });
    expect(run.opts.reschedulableTaskIds).toBeUndefined();
  });

  test('FCP-OPT-010 clearing the filters restores the unfiltered scope; combined filters intersect', () => {
    const h = board({
      tasks: mixedBoard(),
      filterDefinitions: [{ taskAttr: 'workOrderId', label: 'Work Order', multi: false }, { taskAttr: 'workCenterId', label: 'Work Center', multi: true }],
      filters: Object.assign({ workOrderId: '1000', workCenterId: ['1'] }, DATE_FILTERS)
    });
    expect(h.ctx.getOptimizationScope().tasks.map((t) => t.id)).toEqual(['2']);
    h.set('filters', Object.assign({ workOrderId: '1000', workCenterId: ['9'] }, DATE_FILTERS));
    expect(h.ctx.getOptimizationScope().tasks).toHaveLength(0);
    h.set('filters', Object.assign({ workOrderId: '', workCenterId: [] }, DATE_FILTERS));
    expect(h.ctx.getOptimizationScope().tasks.map((t) => t.id).sort()).toEqual(['1', '2']);
  });
});

describe('Optimizer run with active filters (4.12)', () => {
  test('FCP-OPT-002 tasks outside the scope keep their exact positions', async () => {
    const tasks = mixedBoard();
    const h = board({ tasks, filters: Object.assign({ workOrderId: '1000' }, DATE_FILTERS) });
    const run = await optimize(h, RANGE, { now: NOW, direction: 'forward' });
    const before = byId(run.before), after = byId(run.merged);
    ['1', '3', '4', '5', '6'].forEach((id) => {
      expect({ id, start: after[id].startDate, end: after[id].endDate, wc: after[id].workCenterId })
        .toEqual({ id, start: before[id].startDate, end: before[id].endDate, wc: before[id].workCenterId });
    });
  });

  test('FCP-OPT-003 tasks hidden by the filter keep consuming capacity (no day over 8h, no overlap)', async () => {
    const tasks = mixedBoard().filter((t) => ['1', '2'].includes(t.id));
    const h = board({ tasks, filters: Object.assign({ workOrderId: '1000' }, DATE_FILTERS) });
    const run = await optimize(h, RANGE, { now: NOW, direction: 'forward' });
    expect(run.result.changedCount).toBeGreaterThan(0); // the visible task was moved earlier
    const load = dailyLoad(run.merged)['1'];
    Object.entries(load).forEach(([day, hours]) => expect({ day, over: hours > 8 + 1e-9 }).toEqual({ day, over: false }));
    expect(overlaps(run.merged, '1')).toEqual([]);
    expect(byId(run.merged)['2'].startDate.slice(0, 10)).not.toBe('2027-03-01'); // Monday is full with the hidden task
  });

  test('FCP-OPT-004 a filtered run keeps precedence with a locked successor and matches the unfiltered placement', async () => {
    // V (seq 10) is the routing predecessor of locked L (seq 20, Thu 09:00). Hidden H fills Monday.
    function tasks() {
      return [
        S.task(1, { workOrderId: '2000', workOrder: 'WO-H', runTime: 480, dueDate: due, startDate: S.wall(2027, 3, 1, 8, 0) }),
        S.task(2, { workOrderId: '1000', workOrder: 'WO-V', runTime: 120, dueDate: due, startDate: S.wall(2027, 3, 3, 10, 0) }),
        S.task(3, { workOrderId: '1000', workOrder: 'WO-V', runTime: 60, isLocked: true, sequenceNumber: 20, predecessorId: '5002',
          dueDate: due, startDate: S.wall(2027, 3, 4, 9, 0), manufacturingTaskId: '7003' })
      ];
    }
    const unfiltered = await optimize(board({ tasks: tasks(), filters: Object.assign({}, DATE_FILTERS) }), RANGE, { now: NOW, direction: 'forward' });
    const filtered = await optimize(board({ tasks: tasks(), filters: Object.assign({ workOrderId: '1000' }, DATE_FILTERS) }), RANGE, { now: NOW, direction: 'forward' });
    expect(precedenceViolations(unfiltered.merged)).toEqual([]);
    // Hidden H is not moved by either run, so the board V is placed on is the same: V must not end after L starts.
    expect(precedenceViolations(filtered.merged)).toEqual([]);
    expect(byId(filtered.merged)['2'].startDate).toBe(byId(unfiltered.merged)['2'].startDate);
  });

  test('FCP-OPT-005 no operation is lost or duplicated (60-task synthetic plan, filtered and unfiltered)', async () => {
    for (const filters of [Object.assign({}, DATE_FILTERS), Object.assign({ workCenterId: ['2', '3'] }, DATE_FILTERS)]) {
      const plan = S.generatePlan(60, { year: 2027, month: 3, startDay: 1, seed: 7 });
      const h = board({ tasks: plan.tasks, workCenters: plan.workCenters, filters,
        filterDefinitions: [{ taskAttr: 'workCenterId', label: 'Work Center', multi: true }] });
      const run = await optimize(h, ['2027-03-01', '2027-03-12'], { now: NOW });
      const ids = run.merged.map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.slice().sort()).toEqual(plan.tasks.map((t) => t.id).sort());
    }
  });

  test('FCP-OPT-009 deterministic: the same board optimized twice gives the same schedule', async () => {
    const results = [];
    for (let i = 0; i < 2; i++) {
      const plan = S.generatePlan(40, { year: 2027, month: 3, startDay: 1, seed: 11 });
      const h = board({ tasks: plan.tasks, workCenters: plan.workCenters, filters: Object.assign({}, DATE_FILTERS) });
      const run = await optimize(h, ['2027-03-01', '2027-03-12'], { now: NOW });
      results.push(run.merged.map((t) => [t.id, t.startDate, t.endDate, t.workCenterId].join('|')).sort());
    }
    expect(results[1]).toEqual(results[0]);
  });

  test('FCP-OPT-011 locked tasks never move; a forced direction keeps in-progress and completed tasks', async () => {
    const h = board({ tasks: mixedBoard(), filters: Object.assign({}, DATE_FILTERS) });
    const run = await optimize(h, RANGE, { now: NOW, direction: 'forward' });
    const before = byId(run.before), after = byId(run.merged);
    ['3', '4', '5'].forEach((id) => expect([id, after[id].startDate, after[id].endDate]).toEqual([id, before[id].startDate, before[id].endDate]));
  });

  // REQUIRES_VALIDATION (business rule): isOptimizationReschedulable() excludes downtime, so a filtered run never
  // moves it; buildOptimalSchedule() has no downtime guard for unfiltered runs. The test expects the filtered-mode
  // rule (downtime is fixed blocked capacity) in both modes.
  test('FCP-OPT-012 downtime blocks are not moved by an unfiltered optimization', async () => {
    for (const direction of ['wo', 'forward']) {
      const h = board({ tasks: mixedBoard(), filters: Object.assign({}, DATE_FILTERS) });
      const run = await optimize(h, RANGE, { now: NOW, direction });
      const before = byId(run.before)['6'], after = byId(run.merged)['6'];
      expect({ direction, start: after.startDate, end: after.endDate }).toEqual({ direction, start: before.startDate, end: before.endDate });
    }
  });
});

describe('Optimizer user interface guards', () => {
  test('FCP-OPT-006 optimizeSchedule with an empty scope alerts and changes nothing', async () => {
    const h = board({ tasks: mixedBoard(), filters: Object.assign({ workOrderId: '99999' }, DATE_FILTERS) });
    const before = JSON.stringify(h.run('operationTasks'));
    await h.ctx.optimizeSchedule();
    expect(h.alerts).toContain('Nothing in the current filter can be optimized.');
    expect(JSON.stringify(h.run('operationTasks'))).toBe(before);
    expect(h.run('pendingChanges')).toEqual([]);
  });

  test('FCP-OPT-007 the Optimize modal shows the scope and disables Run only when nothing in scope can move', () => {
    function open(filters) {
      const h = board({ tasks: mixedBoard(), filters: Object.assign(filters, DATE_FILTERS) });
      h.getElement('startDateFilter') || h.setElement('startDateFilter');
      h.ctx.document.getElementById('startDateFilter').value = '2027-03-01';
      h.ctx.document.getElementById('endDateFilter').value = '2027-03-05';
      // The real modal markup creates the horizon input with value = filter end + 7 days; the fake DOM cannot parse innerHTML.
      h.ctx.document.getElementById('opt_horizon').value = '2027-03-12';
      h.ctx.showOptimizationModal();
      return { run: h.getElement('opt_run_btn'), error: h.getElement('opt_horizon_error').textContent,
        scopeText: (h.getElement('optimizationModalContent').innerHTML.match(/Scope:[^<]*/) || [''])[0] };
    }
    const empty = open({ workOrderId: '99999' });
    expect(empty.scopeText).toBe('Scope: 0 of 6 tasks — Work Order = 99999');
    expect(empty.run.disabled).toBe(true);
    expect(empty.error).toBe('Nothing in the current filter can be optimized.');
    const some = open({ workOrderId: '1000' });
    expect(some.scopeText).toBe('Scope: 1 of 6 tasks — Work Order = 1000');
    expect(some.run.disabled).toBe(false);
  });
});
