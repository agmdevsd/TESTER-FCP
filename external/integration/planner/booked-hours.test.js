'use strict';

/**
 * BOOKED_HOURS: getTaskHoursPerCalendarDay, calculateAssignmentBookedHours and
 * renderBookedHoursSummaryView (client/js/views.js), i.e. bookedData[dateKey][rowId].
 * Expected hours are computed by hand from the 08:00-16:00 Mon-Fri shift.
 */
const { S, board } = require('./helpers');

function setup(extraTasks, filters) {
  const h = board({ tasks: extraTasks, filters: filters || {} });
  h.set('allResources', { machines: [{ id: 'M1', name: 'Mach 1' }, { id: 'M2', name: 'Mach 2' }], employees: [], tools: [], calendarsById: {} });
  return h;
}

describe('Booked hours', () => {
  test('FCP-BKH-001 a multi-day task is split per working day inside the shift; weekends get nothing', () => {
    const t1 = S.task(1, { runTime: 360, startDate: S.wall(2027, 3, 1, 14, 0), endDate: S.wall(2027, 3, 2, 12, 0) });
    const t2 = S.task(2, { runTime: 360, startDate: S.wall(2027, 3, 5, 14, 0), endDate: S.wall(2027, 3, 8, 12, 0) });
    const h = setup([t1, t2]);
    expect(h.ctx.getTaskHoursPerCalendarDay(t1)).toEqual({ '2027-03-01': 2, '2027-03-02': 4 });
    expect(h.ctx.getTaskHoursPerCalendarDay(t2)).toEqual({ '2027-03-05': 2, '2027-03-08': 4 });
  });

  test('FCP-BKH-002 machine booked hours: every assigned machine gets the full hours, no duplicates, downtime and filtered tasks excluded', () => {
    const tasks = [
      S.task(1, { workOrderId: '1000', assignedMachineIds: ['M1', 'M2'], runTime: 120, startDate: S.wall(2027, 3, 1, 8, 0) }),
      S.task(2, { workOrderId: '1000', assignedMachineIds: ['M1'], runTime: 180, startDate: S.wall(2027, 3, 1, 10, 0) }),
      S.task(3, { workOrderId: '', isDowntime: true, assignedMachineIds: ['M1'], runTime: 60, startDate: S.wall(2027, 3, 1, 14, 0) }),
      S.task(4, { workOrderId: '2000', assignedMachineIds: ['M1'], runTime: 60, startDate: S.wall(2027, 3, 1, 15, 0) })
    ];
    const h = setup(tasks, { workOrderId: '1000' });
    const booked = h.ctx.calculateAssignmentBookedHours('machine');
    expect(Object.keys(booked)).toEqual(['2027-03-01']);
    expect(booked['2027-03-01'].M1.totalHours).toBeCloseTo(5, 9);
    expect(booked['2027-03-01'].M2.totalHours).toBeCloseTo(2, 9);
    expect(booked['2027-03-01'].M1.tasks.map((t) => t.id)).toEqual(['1', '2']);
    expect(booked['2027-03-01'].M2.tasks.map((t) => t.id)).toEqual(['1']);
  });

  test('FCP-BKH-003 the summary grid renders one row per machine and one day-cell per date, weekends non-working', () => {
    const tasks = [
      S.task(1, { assignedMachineIds: ['M1', 'M2'], runTime: 120, startDate: S.wall(2027, 3, 1, 8, 0) }),
      S.task(2, { assignedMachineIds: ['M1'], runTime: 180, startDate: S.wall(2027, 3, 1, 10, 0) })
    ];
    const h = setup(tasks, { startDate: '2027-03-01T00:00:00.000Z', endDate: '2027-03-07T00:00:00.000Z' });
    const container = h.setElement('bh', {});
    h.ctx.renderBookedHoursSummaryView(container, 'machine');
    const html = container.innerHTML;
    expect((html.match(/class="capacity-grid-row"/g) || []).length).toBe(2);
    const cells = [...html.matchAll(/class="(capacity-cell day-cell[^"]*)" data-resource-id="([^"]+)" data-date="([^"]+)">(.*?)<\/div>(?=<div class="capacity-cell|<\/div>)/g)];
    expect(cells.length).toBe(14);
    const m1 = cells.filter((c) => c[2] === 'M1');
    expect(m1.map((c) => c[3])).toEqual(['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05', '2027-03-06', '2027-03-07']);
    expect(m1[0][4]).toContain('5.0h');
    expect(m1[0][4]).toContain('2 tasks');
    expect(m1.filter((c) => c[1].includes('non-working-day')).map((c) => c[3])).toEqual(['2027-03-06', '2027-03-07']);
  });

  // REQUIRES_VALIDATION: the legend describes utilization as a percentage of capacity (0-49 / 50-79 / 80-100 / >100%),
  // the cells use fixed hour thresholds (>4h medium, >8h high) and never use over-capacity (views.js renderBookedHoursSummaryView).
  test('FCP-BKH-004 cell utilization class follows the legend percentages for a 16h two-shift work center', () => {
    const wc = S.workCenter(1, { dailyHours: 16, startAtHour: 6, capacity: 16 });
    const h = board({ tasks: [S.task(1, { assignedMachineIds: ['M1'], runTime: 600, startDate: S.wall(2027, 3, 1, 6, 0) })],
      workCenters: [wc], filters: { startDate: '2027-03-01T00:00:00.000Z', endDate: '2027-03-01T23:59:59.000Z' } });
    h.set('allResources', { machines: [{ id: 'M1', name: 'Mach 1' }], employees: [], tools: [], calendarsById: {} });
    const container = h.setElement('bh', {});
    h.ctx.renderBookedHoursSummaryView(container, 'machine');
    const cls = (container.innerHTML.match(/class="(capacity-cell day-cell[^"]*)" data-resource-id="M1"/) || [])[1];
    // 10h of 16h = 62.5% -> legend "Medium booked".
    expect(cls).toBe('capacity-cell day-cell medium-utilization');
  });
});
