'use strict';

/**
 * Deterministic synthetic planner data in the shape get_planning_data returns
 * (task DTO keys copied from getPlanningData in sd_dfcp_sl_planner.js and work
 * center keys from getActiveWorkCenters). No NetSuite access.
 *
 * Units follow the client bundle: setupTime and runTime are MINUTES
 * (utils.js getTaskWorkHours divides them by 60). Dates are wall-clock strings
 * "YYYY-MM-DDTHH:mm:ss" in NETSUITE_TIMEZONE, the format
 * formatDateTimeForNetSuite() produces and parseTaskDate() accepts.
 */

/** Small seeded PRNG (mulberry32) so every run produces identical data. */
function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad(n) { return String(n).padStart(2, '0'); }

/** Wall-clock string for y-m-d h:mi (no timezone suffix). */
function wall(y, m, d, h, mi) {
  const dt = new Date(Date.UTC(y, m - 1, d, h || 0, mi || 0, 0));
  return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate()) +
    'T' + pad(dt.getUTCHours()) + ':' + pad(dt.getUTCMinutes()) + ':00';
}

/** Adds minutes to a wall string with plain arithmetic (no timezone involved). */
function addMinutesWall(wallStr, minutes) {
  const m = wallStr.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) + minutes * 60000);
  return wall(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), dt.getUTCHours(), dt.getUTCMinutes());
}

function workCenter(id, overrides) {
  return Object.assign({
    id: String(id),
    name: 'WC ' + id,
    machineResources: 1,
    laborResources: 1,
    effectiveResources: 1,
    workCalendarId: null,
    dailyHours: 8,
    startAtHour: 8,
    shiftStartRef: null,
    capacity: 8,
    alternateWorkCenterIds: [],
    workDays: [1, 2, 3, 4, 5],
    holidays: []
  }, overrides || {});
}

function task(id, overrides) {
  const base = {
    id: String(id),
    workOrder: 'WO-' + id,
    workOrderId: String(1000 + Number(id)),
    workCenter: 'WC 1',
    workCenterId: '1',
    sequenceNumber: 10,
    operation: 'Op ' + id,
    manufacturingTask: 'Op ' + id,
    manufacturingTaskId: String(5000 + Number(id)),
    setupTime: 0,
    runTime: 60,
    expectedHours: 1,
    startDate: wall(2026, 1, 5, 8, 0),
    endDate: wall(2026, 1, 5, 9, 0),
    status: 'Not Started',
    statusId: '1',
    workOrderStatus: 'A',
    isLocked: false,
    priority: null,
    predecessorId: '',
    connectionType: '',
    lagMinutes: 0,
    schedulingMethod: 'forward',
    dueDate: '',
    locationId: '1',
    locationText: 'Main',
    isDowntime: false,
    assignedMachineIds: [],
    assignedTaskAssignmentIds: [],
    assignedToolIds: [],
    constraintIds: []
  };
  const t = Object.assign(base, overrides || {});
  if (overrides && overrides.startDate && !overrides.endDate) {
    t.endDate = addMinutesWall(t.startDate, (t.setupTime || 0) + (t.runTime || 0));
  }
  return t;
}

/**
 * Generates `count` tasks across `workCenters` work centers and work orders of
 * `opsPerWo` sequential operations (predecessor links by manufacturing task).
 */
function generatePlan(count, options) {
  const opts = Object.assign({ seed: 42, workCenters: 5, opsPerWo: 4, startDay: 5, year: 2026, month: 1, lockedRatio: 0.1, inProgressRatio: 0.05 }, options || {});
  const rand = rng(opts.seed);
  const wcs = [];
  for (let w = 1; w <= opts.workCenters; w++) wcs.push(workCenter(w, { machineResources: 1 + (w % 2), effectiveResources: 1, capacity: 8 }));
  const tasks = [];
  let woIndex = 0;
  while (tasks.length < count) {
    woIndex++;
    const day = opts.startDay + (woIndex % 10);
    let cursorHour = 8 + Math.floor(rand() * 4);
    let prevMot = '';
    for (let s = 1; s <= opts.opsPerWo && tasks.length < count; s++) {
      const id = tasks.length + 1;
      const runTime = 30 + Math.floor(rand() * 180);
      const wcId = String(1 + Math.floor(rand() * opts.workCenters));
      const start = wall(opts.year, opts.month, day, cursorHour, 0);
      const roll = rand();
      const t = task(id, {
        workOrder: 'WO-' + woIndex,
        workOrderId: String(10000 + woIndex),
        workCenterId: wcId,
        workCenter: 'WC ' + wcId,
        sequenceNumber: s * 10,
        manufacturingTaskId: String(50000 + id),
        predecessorId: prevMot,
        connectionType: prevMot ? 'FS' : '',
        runTime,
        setupTime: 0,
        startDate: start,
        endDate: addMinutesWall(start, runTime),
        isLocked: roll < opts.lockedRatio,
        status: roll > 1 - opts.inProgressRatio ? 'In Progress' : 'Not Started'
      });
      tasks.push(t);
      prevMot = t.manufacturingTaskId;
      cursorHour = Math.min(16, cursorHour + Math.ceil(runTime / 60));
    }
  }
  return { tasks, workCenters: wcs };
}

module.exports = { rng, wall, addMinutesWall, workCenter, task, generatePlan };
