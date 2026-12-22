'use strict';

/**
 * DRAG_AND_DROP: handlePlanningDrop (client/js/dragdrop.js) driven with a fake
 * drop event: dropX = clientX - rect.left, hour = clamp(round(dropX / width * 24), 0, 23).
 * A 24h, 7-day work center is used so calendar validation does not shift the
 * dropped time, and snapMode is '60' (the hourly interval option of the
 * planner's snap selector) because the default 'previous' snaps to the
 * preceding task instead of the dropped hour.
 *
 * The browser time zone is set per child process (tz-child.js); Jest workers run in UTC.
 * Real pointer drag, scroll and zoom are covered by Playwright.
 */
const path = require('path');
const { execFileSync } = require('child_process');
const { S, board } = require('./helpers');

function dropIn(browserTz, plannerTimezone, clientX) {
  const many = Array.isArray(clientX);
  const out = execFileSync(process.execPath, [path.join(__dirname, 'tz-child.js'), many ? 'drops' : 'drop',
    JSON.stringify({ plannerTimezone, clientX, clientXs: many ? clientX : undefined, left: 100, width: 240, date: '3/3/2027' })],
  { env: Object.assign({}, process.env, { TZ: browserTz }), encoding: 'utf8' });
  const res = JSON.parse(out.trim().split('\n').pop());
  if (res.error) throw new Error(res.error);
  return res;
}

describe('Drag and drop', () => {
  test('FCP-DND-001 pixel position converts to the nearest hour, clamped to 0..23', () => {
    const cases = [[100, '00'], [105, '01'], [212, '11'], [334, '23'], [340, '23'], [90, '00']];
    const results = dropIn('UTC', 'UTC', cases.map((c) => c[0]));
    cases.forEach(([x, hour], i) => expect({ x, start: results[i].start }).toEqual({ x, start: '2027-03-03T' + hour + ':00:00' }));
  });

  test('FCP-DND-002 the dropped hour is the NetSuite wall-clock hour when the browser time zone differs', () => {
    // Control: browser and NetSuite user both in New York.
    expect(dropIn('America/New_York', 'America/New_York', 200).start).toBe('2027-03-03T10:00:00');
    // Browser in UTC, NetSuite user in New York: the grid is drawn in New York hours, so 10:00 is expected.
    expect(dropIn('UTC', 'America/New_York', 200).start).toBe('2027-03-03T10:00:00');
    // Browser in Madrid, NetSuite user in Los Angeles.
    expect(dropIn('Europe/Madrid', 'America/Los_Angeles', 200).start).toBe('2027-03-03T10:00:00');
  });

  test('FCP-DND-003 dropping a profile-change tile is refused and records nothing', async () => {
    const wc = S.workCenter(1, { dailyHours: 24, startAtHour: 0, capacity: 24, workDays: [0, 1, 2, 3, 4, 5, 6] });
    const h = board({ workCenters: [wc], tasks: [S.task(1, { isProfileChange: true, startDate: S.wall(2027, 3, 1, 8, 0) })], filters: {} });
    h.run('renderPlanningGrid = function () {}; updateMetrics = function () {}; showChangeSummary = function () {};');
    h.set('draggedItem', { id: '1', getAttribute: () => '1' });
    h.set('snapMode', '60');
    const timeline = { getBoundingClientRect: () => ({ left: 0, width: 240 }), closest: () => null };
    await h.ctx.handlePlanningDrop({ preventDefault() {}, clientX: 100, currentTarget: timeline });
    expect(h.run('pendingChanges')).toEqual([]);
  });

  test('FCP-DND-004 default snap mode "previous" without a preceding task alerts and records nothing', async () => {
    const h = board({ tasks: [S.task(1, { startDate: S.wall(2027, 3, 1, 8, 0) })], filters: {} });
    h.set('draggedItem', { id: '1', getAttribute: () => '1' });
    const dayRow = { querySelector: () => ({ textContent: '3/3/2027' }) };
    const section = { closest: (s) => (s === '.day-content' ? { closest: () => dayRow } : null), querySelector: () => ({ textContent: 'WC 1' }) };
    await h.ctx.handlePlanningDrop({ preventDefault() {}, clientX: 100, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 240 }), closest: () => section } });
    expect(h.alerts[0]).toMatch(/^Cannot snap to previous/);
    expect(h.run('pendingChanges')).toEqual([]);
  });
});
