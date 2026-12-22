'use strict';

/**
 * WORK_CALENDARS (client): isWorkDay, isWorkDayForWorkCenter, isWorkDayForMachine
 * (client/js/utils.js). Expected days are written by hand.
 */
const { S, board } = require('./helpers');

const noon = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12));

describe('Client work calendars', () => {
  test('FCP-CALC-001 work center calendar: work days, holidays, and Mon-Fri fallback without calendar data', () => {
    const wc = S.workCenter(1, { workDays: [1, 2, 3, 4, 6], holidays: ['2027-03-03'] });
    const h = board({ tasks: [], workCenters: [wc] });
    const days = [1, 2, 3, 4, 5, 6, 7].map((d) => h.ctx.isWorkDayForWorkCenter(noon(2027, 3, d), '1'));
    // Mon..Sun 2027-03-01..07: Wed is a holiday, Fri not a work day, Sat is.
    expect(days).toEqual([true, true, false, true, false, true, false]);
    const fallback = [1, 2, 3, 4, 5, 6, 7].map((d) => h.ctx.isWorkDayForWorkCenter(noon(2027, 3, d), '999'));
    expect(fallback).toEqual([true, true, true, true, true, false, false]);
  });

  test('FCP-CALC-002 machine calendar wins when valid; otherwise the row work center calendar is used', () => {
    const wc = S.workCenter(1, { workDays: [1, 2, 3, 4, 5], holidays: [] });
    const h = board({ tasks: [], workCenters: [wc] });
    h.set('allResources', {
      machines: [{ id: 'M1', workCalendarId: 'C1' }, { id: 'M2', workCalendarId: 'C2' }, { id: 'M3' }],
      calendarsById: { C1: { valid: true, workDays: [6, 0], holidays: [] }, C2: { valid: false, workDays: [3] } }
    });
    const week = (m) => [1, 2, 3, 4, 5, 6, 7].map((d) => h.ctx.isWorkDayForMachine(noon(2027, 3, d), m, { workCenterId: '1' }));
    expect(week('M1')).toEqual([false, false, false, false, false, true, true]);
    expect(week('M2')).toEqual([true, true, true, true, true, false, false]);
    expect(week('M3')).toEqual([true, true, true, true, true, false, false]);
  });

  test('FCP-CALC-003 the work day is evaluated in the NetSuite time zone, not UTC', () => {
    const wc = S.workCenter(1, { workDays: [1, 2, 3, 4, 5], holidays: [] });
    const h = board({ tasks: [], workCenters: [wc], timezone: 'America/Los_Angeles' });
    // Sat 2027-03-06 03:00 UTC is still Friday 19:00 in Los Angeles.
    expect(h.ctx.isWorkDayForWorkCenter(new Date(Date.UTC(2027, 2, 6, 3)), '1')).toBe(true);
    // Mon 2027-03-01 05:00 UTC is Sunday 21:00 in Los Angeles.
    expect(h.ctx.isWorkDayForWorkCenter(new Date(Date.UTC(2027, 2, 1, 5)), '1')).toBe(false);
  });
});
