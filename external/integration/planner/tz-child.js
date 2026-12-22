'use strict';

/**
 * Child process used by tests that need a specific BROWSER time zone: the
 * parent starts `node tz-child.js <scenario> <json>` with TZ=<zone> in the
 * environment (the only reliable way to set it; Jest sandboxes process.env).
 * Prints one JSON line with the result.
 */
const { S, board } = require('./helpers');

const scenarios = {
  async drops(args) {
    const out = [];
    for (const clientX of args.clientXs) out.push(await scenarios.drop(Object.assign({}, args, { clientX })));
    return out;
  },
  async drop(args) {
    const wc = S.workCenter(1, { dailyHours: 24, startAtHour: 0, capacity: 24, workDays: [0, 1, 2, 3, 4, 5, 6] });
    const h = board({ timezone: args.plannerTimezone, workCenters: [wc], tasks: [S.task(1, { runTime: 60, startDate: S.wall(2027, 3, 1, 8, 0) })], filters: {} });
    h.run('renderPlanningGrid = function () {}; updateMetrics = function () {}; showChangeSummary = function () {};');
    h.set('draggedItem', { id: '1', getAttribute: () => '1' });
    h.set('snapMode', '60');
    const dayRow = { querySelector: (sel) => (sel === '.day-header div div:first-child' ? { textContent: args.date } : null) };
    const dayContent = { closest: (sel) => (sel === '.day-row' ? dayRow : null) };
    const section = { closest: (sel) => (sel === '.day-content' ? dayContent : null), querySelector: (sel) => (sel === '.work-center-header span' ? { textContent: 'WC 1' } : null) };
    const timeline = { getBoundingClientRect: () => ({ left: args.left, width: args.width }), closest: (sel) => (sel === '.work-center-section' ? section : null) };
    await h.ctx.handlePlanningDrop({ preventDefault() {}, clientX: args.clientX, currentTarget: timeline });
    const pc = h.run('pendingChanges').find((c) => String(c.taskId) === '1');
    return { start: pc ? pc.changes.startDate : null, alerts: h.alerts, hostTz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
};

(async () => {
  const [name, json] = process.argv.slice(2);
  const out = await scenarios[name](JSON.parse(json));
  process.stdout.write(JSON.stringify(out) + '\n');
})().catch((e) => { process.stdout.write(JSON.stringify({ error: String(e && e.stack || e) }) + '\n'); process.exitCode = 1; });
