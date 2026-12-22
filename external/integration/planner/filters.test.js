'use strict';

/**
 * PLANNER_FILTERS: getFilteredTasks / getFilteredTasksExcluding (client/js/filters.js).
 * Expected sets are written by hand from the synthetic board.
 */
const { S, board } = require('./helpers');

const DEFS = [
  { taskAttr: 'workOrderId', label: 'Work Order', multi: false },
  { taskAttr: 'workCenterId', label: 'Work Center', multi: true },
  { taskAttr: 'locationId', label: 'Location', multi: false }
];

function tasks() {
  return [
    S.task(1, { workOrderId: '1000', workCenterId: '1', locationId: '1', startDate: S.wall(2027, 3, 1, 8, 0) }),
    S.task(2, { workOrderId: '1000', workCenterId: '2', locationId: '1', startDate: S.wall(2027, 3, 2, 8, 0) }),
    S.task(3, { workOrderId: '2000', workCenterId: '2', locationId: '2', startDate: S.wall(2027, 3, 3, 8, 0) }),
    S.task(4, { workOrderId: '3000', workCenterId: '3', locationId: '2', startDate: S.wall(2027, 3, 15, 8, 0) })
  ];
}
const ids = (list) => list.map((t) => t.id).sort();

describe('Planner filters', () => {
  test('FCP-FLT-101 each filter alone selects exactly the matching tasks', () => {
    const h = board({ tasks: tasks(), filterDefinitions: DEFS, filters: { workOrderId: '1000' } });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['1', '2']);
    h.set('filters', { workCenterId: ['2'] });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['2', '3']);
    h.set('filters', { locationId: '2' });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['3', '4']);
  });

  test('FCP-FLT-102 combined filters intersect; multi-select is a union inside one filter', () => {
    const h = board({ tasks: tasks(), filterDefinitions: DEFS, filters: { workCenterId: ['2', '3'], locationId: '2' } });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['3', '4']);
    h.set('filters', { workOrderId: '1000', workCenterId: ['2', '3'] });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['2']);
  });

  test('FCP-FLT-103 empty values do not filter; resetting restores every task', () => {
    const h = board({ tasks: tasks(), filterDefinitions: DEFS, filters: { workOrderId: '', workCenterId: [], locationId: null } });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['1', '2', '3', '4']);
    h.set('filters', { workOrderId: '1000' });
    expect(h.ctx.getFilteredTasks()).toHaveLength(2);
    h.set('filters', {});
    expect(h.ctx.getFilteredTasks()).toHaveLength(4);
  });

  test('FCP-FLT-104 a filter with no match gives an empty list; cascading options ignore their own filter', () => {
    const h = board({ tasks: tasks(), filterDefinitions: DEFS, filters: { workOrderId: '9999', locationId: '1' } });
    expect(h.ctx.getFilteredTasks()).toEqual([]);
    // Options for the Work Order dropdown are computed without the Work Order selection itself.
    expect(ids(h.ctx.getFilteredTasksExcluding('workOrderId'))).toEqual(['1', '2']);
  });

  test('FCP-FLT-105 the planner date range keeps only tasks overlapping it', () => {
    const h = board({ tasks: tasks(), filterDefinitions: DEFS, filters: { startDate: '2027-03-01T00:00:00.000Z', endDate: '2027-03-05T23:59:59.000Z' } });
    expect(ids(h.ctx.getFilteredTasks())).toEqual(['1', '2', '3']);
  });
});
