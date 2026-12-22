'use strict';

/**
 * DEPENDENCIES (client): cascadeDependencyUpdates and calculateEarliestStartTime
 * (client/js/scheduling.js). Push-only cascade: moving a predecessor later pushes
 * finish-to-start successors (multi-level), never pulls them earlier, and a
 * cycle terminates. Checked with the independent precedence oracle.
 */
const { S, board, precedenceViolations, minutesOfWall } = require('./helpers');

function chain() {
  return [
    S.task(1, { workOrderId: '1000', sequenceNumber: 10, manufacturingTaskId: '5001', runTime: 120, startDate: S.wall(2027, 3, 1, 8, 0) }),
    S.task(2, { workOrderId: '1000', sequenceNumber: 20, manufacturingTaskId: '5002', predecessorId: '5001', connectionType: 'FS', runTime: 60, startDate: S.wall(2027, 3, 1, 10, 0) }),
    S.task(3, { workOrderId: '1000', sequenceNumber: 30, manufacturingTaskId: '5003', predecessorId: '5002', connectionType: 'FS', runTime: 60, startDate: S.wall(2027, 3, 1, 11, 0) })
  ];
}

describe('Dependency cascade', () => {
  test('FCP-DEPC-001 moving a predecessor later pushes direct and indirect successors; precedence holds afterwards', () => {
    const h = board({ tasks: chain(), filters: {} });
    const move = { startDate: S.wall(2027, 3, 1, 12, 0), endDate: S.wall(2027, 3, 1, 14, 0) };
    h.ctx.recordChange('1', move, { source: 'manual', rootChangeId: 'm1', rootTaskId: '1' });
    const cascade = h.ctx.cascadeDependencyUpdates(h.run('operationTasks')[0], move, { rootChangeId: 'm1', rootTaskId: '1' });
    expect(cascade.map((c) => String(c.taskId))).toEqual(['2', '3']);
    expect(cascade.map((c) => String(c.parentTaskId))).toEqual(['1', '2']);
    const tasks = h.run('operationTasks');
    expect(precedenceViolations(tasks)).toEqual([]);
    // Durations are kept (60 working minutes each, same day inside the 08-16 shift).
    tasks.slice(1).forEach((t) => expect(minutesOfWall(t.endDate) - minutesOfWall(t.startDate)).toBe(60));
  });

  test('FCP-DEPC-002 moving a predecessor earlier does not pull successors (push-only)', () => {
    const h = board({ tasks: chain(), filters: {} });
    const before = h.run('operationTasks').map((t) => t.startDate);
    const move = { startDate: S.wall(2027, 3, 1, 8, 0), endDate: S.wall(2027, 3, 1, 9, 0) };
    const cascade = h.ctx.cascadeDependencyUpdates(h.run('operationTasks')[0], move, {});
    expect(cascade).toEqual([]);
    expect(h.run('operationTasks').slice(1).map((t) => t.startDate)).toEqual(before.slice(1));
  });

  test('FCP-DEPC-003 a circular predecessor chain terminates and moves each task at most once', () => {
    const tasks = chain();
    tasks[0].predecessorId = '5003'; // 1 <- 3 <- 2 <- 1
    const h = board({ tasks, filters: {} });
    const move = { startDate: S.wall(2027, 3, 1, 12, 0), endDate: S.wall(2027, 3, 1, 14, 0) };
    const cascade = h.ctx.cascadeDependencyUpdates(h.run('operationTasks')[0], move, {});
    const ids = cascade.map((c) => String(c.taskId));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('1');
  });
});
