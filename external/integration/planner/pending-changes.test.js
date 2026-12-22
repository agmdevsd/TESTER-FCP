'use strict';

/**
 * PENDING_CHANGES: recordChange, getRevertScope, removePendingTaskChange,
 * requestRemovePendingTaskChange and updateChangesIndicator (client/js/changes.js).
 *
 * removePendingTaskChange() repaints the board after publishing the new state
 * and rolls everything back if painting throws. The fake DOM cannot paint, so
 * the state tests replace the three paint functions (renderPlanningGrid,
 * updateMetrics, showChangeSummary) with no-ops; rendering is covered by
 * Playwright. FCP-CHG-005 uses a throwing painter on purpose to test rollback.
 */
const { S, board } = require('./helpers');

function setup() {
  const tasks = [
    S.task(1, { startDate: S.wall(2027, 3, 1, 8, 0) }),
    S.task(2, { startDate: S.wall(2027, 3, 1, 10, 0), manufacturingTaskId: '5002' }),
    S.task(3, { startDate: S.wall(2027, 3, 2, 8, 0) })
  ];
  const h = board({ tasks, filters: {} });
  h.run('renderPlanningGrid = function () {}; updateMetrics = function () {}; showChangeSummary = function () {};');
  return h;
}

const move1 = { startDate: S.wall(2027, 3, 3, 8, 0), endDate: S.wall(2027, 3, 3, 9, 0) };

describe('Pending changes', () => {
  test('FCP-CHG-001 recordChange creates one pending change, updates the task and the counters', () => {
    const h = setup();
    h.ctx.recordChange('1', move1);
    expect(h.run('pendingChanges')).toEqual([{ taskId: '1', changes: move1 }]);
    const t = h.run('operationTasks').find((x) => x.id === '1');
    expect([t.startDate, t.endDate]).toEqual([move1.startDate, move1.endDate]);
    expect(h.getElement('changeCount').textContent).toBe(1);
    expect(h.getElement('commitBtn').disabled).toBe(false);
  });

  test('FCP-CHG-002 repeated changes on the same task merge into one pending entry (last value wins)', () => {
    const h = setup();
    h.ctx.recordChange('1', move1);
    h.ctx.recordChange('1', { startDate: S.wall(2027, 3, 4, 8, 0), endDate: S.wall(2027, 3, 4, 9, 0) });
    h.ctx.recordChange('1', { workCenterId: '1' });
    const pending = h.run('pendingChanges');
    expect(pending).toHaveLength(1);
    expect(pending[0].changes).toEqual({ startDate: S.wall(2027, 3, 4, 8, 0), endDate: S.wall(2027, 3, 4, 9, 0), workCenterId: '1' });
  });

  test('FCP-CHG-003 removing one pending change restores the original values and leaves other changes untouched', () => {
    const h = setup();
    h.ctx.recordChange('1', move1);
    h.ctx.recordChange('3', { startDate: S.wall(2027, 3, 5, 8, 0), endDate: S.wall(2027, 3, 5, 9, 0) });
    expect(h.ctx.removePendingTaskChange('1')).toBe(true);
    const tasks = h.run('operationTasks');
    const t1 = tasks.find((x) => x.id === '1'), t3 = tasks.find((x) => x.id === '3');
    expect([t1.startDate, t1.endDate]).toEqual([S.wall(2027, 3, 1, 8, 0), S.wall(2027, 3, 1, 9, 0)]);
    expect(t3.startDate).toBe(S.wall(2027, 3, 5, 8, 0));
    expect(h.run('pendingChanges').map((c) => String(c.taskId))).toEqual(['3']);
    expect(h.getElement('changeCount').textContent).toBe(1);
  });

  test('FCP-CHG-004 requestRemove: a change with dependents asks for confirmation; Cancel keeps it, Confirm reverts the chain', () => {
    const h = setup();
    h.ctx.recordChange('1', move1);
    h.ctx.recordChange('2', { startDate: S.wall(2027, 3, 3, 9, 0), endDate: S.wall(2027, 3, 3, 10, 0) }, { source: 'cascade', rootChangeId: 'task:1', rootTaskId: '1', parentTaskId: '1' });
    expect(h.ctx.getRevertScope('1')).toEqual(['1', '2']);
    const panel = h.setElement('changeRevertConfirmation', {});
    expect(h.ctx.requestRemovePendingTaskChange('1')).toBe(true);
    expect(panel.style.display).toBe('block');
    const [message, confirmBtn, cancelBtn] = panel.children;
    expect(message.textContent).toBe('Removing this change will also revert 1 dependent tasks: 2.');
    cancelBtn.onclick();
    expect(panel.style.display).toBe('none');
    expect(h.run('pendingChanges')).toHaveLength(2);
    confirmBtn.onclick();
    expect(h.run('pendingChanges')).toHaveLength(0);
    expect(h.run('operationTasks').find((x) => x.id === '2').startDate).toBe(S.wall(2027, 3, 1, 10, 0));
  });

  test('FCP-CHG-005 a failure while repainting rolls the removal back completely (no partial state)', () => {
    const h = setup();
    h.ctx.recordChange('1', move1);
    const before = JSON.stringify({ t: h.run('operationTasks'), p: h.run('pendingChanges') });
    h.run('renderPlanningGrid = function () { throw new Error("paint failed"); };');
    expect(h.ctx.removePendingTaskChange('1')).toBe(false);
    expect(JSON.stringify({ t: h.run('operationTasks'), p: h.run('pendingChanges') })).toBe(before);
  });

  test('FCP-CHG-006 changes produced by an optimization are pending changes that can be removed one by one', async () => {
    const tasks = [
      S.task(1, { workOrderId: '1000', dueDate: '3/20/2027', runTime: 120, startDate: S.wall(2027, 3, 3, 10, 0) }),
      S.task(2, { workOrderId: '1001', dueDate: '3/20/2027', runTime: 60, startDate: S.wall(2027, 3, 4, 10, 0) })
    ];
    const original = JSON.parse(JSON.stringify(tasks)); // the planner mutates task objects in place
    const h = board({ tasks, filters: { startDate: '2027-03-01T00:00:00.000Z', endDate: '2027-03-05T23:59:59.000Z' } });
    h.run('renderPlanningGrid = function () {}; updateMetrics = function () {}; showChangeSummary = function () {};');
    const opts = Object.assign(h.ctx.getDefaultOptimizationOptions(), { now: Date.UTC(2027, 1, 25), direction: 'forward' });
    const res = await h.ctx.optimizeScheduleForDateRange(h.ctx.getFilteredTasks(), '2027-03-01', '2027-03-05', opts);
    h.set('operationTasks', h.ctx.mergeFilteredOptimizationResults(res.tasks));
    const pending = h.run('pendingChanges');
    expect(res.changedCount).toBeGreaterThan(0);
    expect(pending.length).toBe(res.changedCount);
    const first = String(pending[0].taskId);
    expect(h.ctx.removePendingTaskChange(first)).toBe(true);
    const restored = h.run('operationTasks').find((x) => String(x.id) === first);
    expect(restored.startDate).toBe(original.find((x) => x.id === first).startDate);
    expect(h.run('pendingChanges')).toHaveLength(res.changedCount - 1);
  });
});
