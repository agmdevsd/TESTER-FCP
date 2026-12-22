'use strict';

/**
 * Shared setup and INDEPENDENT oracles for planner integration tests.
 *
 * The oracles below never call planner code: they work on the wall-clock
 * strings ("YYYY-MM-DDTHH:mm:ss" in NETSUITE_TIMEZONE) with plain arithmetic,
 * so they can disagree with the planner and expose a defect.
 */
const { loadPlanner } = require('../../lib/planner-harness');
const S = require('../../lib/synthetic');

/**
 * Loads the real bundle and installs a board.
 * @param {Object} o { tasks, workCenters, filterDefinitions, filters, timezone, currentDate }
 * Without date filters the planner shows the month of `currentDate`
 * (getActivePlannerDateRangeBounds); the default is 2027-03-10, the month of the synthetic boards.
 */
function board(o) {
  const errors = [];
  const h = loadPlanner({ timezone: o.timezone || 'UTC', quiet: true, autoElements: true, onConsoleError: (a) => errors.push(a) });
  const wcs = o.workCenters || [S.workCenter(1)];
  const caps = {};
  wcs.forEach((w) => { caps[w.id] = w; });
  h.set('activeWorkCenters', wcs);
  h.set('workCenterCapacities', caps);
  h.set('operationTasks', o.tasks);
  h.set('originalData', JSON.parse(JSON.stringify(o.tasks)));
  h.set('filterDefinitions', o.filterDefinitions || [{ taskAttr: 'workOrderId', label: 'Work Order', multi: false }]);
  h.set('filters', o.filters || {});
  h.set('currentDate', o.currentDate || new Date(Date.UTC(2027, 2, 10, 12)));
  h.consoleErrors = errors;
  return h;
}

/** Runs the optimizer exactly as optimizeSchedule() prepares it, without the confirm/alert UI. */
async function optimize(h, range, extraOptions) {
  const scope = h.ctx.getOptimizationScope();
  const opts = Object.assign(h.ctx.getDefaultOptimizationOptions(), extraOptions || {});
  if (scope.activeFilters.length) opts.reschedulableTaskIds = scope.tasks.map((t) => String(t.id));
  const input = h.ctx.getFilteredTasks().filter((t) => !t.isProfileChange);
  const before = JSON.parse(JSON.stringify(h.run('operationTasks')));
  const result = await h.ctx.optimizeScheduleForDateRange(input, range[0], range[1], opts);
  const merged = h.ctx.mergeFilteredOptimizationResults(result.tasks).filter((t) => !t.isProfileChange);
  return { scope, opts, before, result, merged, report: h.run('lastOptimizationReport') };
}

function minutesOfWall(w) {
  const m = String(w).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000;
}

/** Hours per work center per wall day, splitting tasks at midnight. */
function dailyLoad(tasks) {
  const load = {};
  tasks.forEach((t) => {
    if (!t.startDate || !t.endDate || t.isProfileChange) return;
    let a = minutesOfWall(t.startDate);
    const b = minutesOfWall(t.endDate);
    while (a < b) {
      const dayStart = Math.floor(a / 1440) * 1440;
      const end = Math.min(b, dayStart + 1440);
      const key = new Date(dayStart * 60000).toISOString().slice(0, 10);
      const wc = String(t.workCenterId);
      load[wc] = load[wc] || {};
      load[wc][key] = (load[wc][key] || 0) + (end - a) / 60;
      a = end;
    }
  });
  return load;
}

/** Precedence violations: successor starts before its routing predecessor ends (finish-to-start). */
function precedenceViolations(tasks) {
  const byMot = {};
  tasks.forEach((t) => { if (t.manufacturingTaskId) byMot[String(t.manufacturingTaskId)] = t; });
  return tasks.filter((t) => t.predecessorId && byMot[String(t.predecessorId)]).map((t) => {
    const p = byMot[String(t.predecessorId)];
    return { task: t.id, predecessor: p.id, predecessorEnd: p.endDate, start: t.startDate, ok: minutesOfWall(p.endDate) <= minutesOfWall(t.startDate) };
  }).filter((x) => !x.ok);
}

/** Pairwise overlap of tasks on the same work center (single-resource work centers). */
function overlaps(tasks, wcId) {
  const list = tasks.filter((t) => String(t.workCenterId) === String(wcId) && t.startDate && t.endDate)
    .map((t) => ({ id: t.id, a: minutesOfWall(t.startDate), b: minutesOfWall(t.endDate) }))
    .sort((x, y) => x.a - y.a);
  const out = [];
  for (let i = 1; i < list.length; i++) if (list[i].a < list[i - 1].b) out.push([list[i - 1].id, list[i].id]);
  return out;
}

function byId(tasks) { const m = {}; tasks.forEach((t) => { m[String(t.id)] = t; }); return m; }

module.exports = { S, board, optimize, dailyLoad, precedenceViolations, overlaps, minutesOfWall, byId };
