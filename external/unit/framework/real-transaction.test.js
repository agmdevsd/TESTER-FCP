'use strict';

/**
 * REAL_TRANSACTION mode run through the real RESTlet controller and the real
 * Scheduled Script runner on the in-memory NetSuite stand-in.
 *
 * NetSuite itself is faked here, including a small stand-in for the planner
 * Suitelet action commit_changes and for the work order completion side
 * effects. These tests prove the framework's gates, allow-list, oracles and
 * restore logic; the live behaviour still needs a Sandbox run.
 */
const path = require('path');
const { loadController } = require('../helpers/controller');
const { createLoader } = require('../../lib/amd-loader');
const { nsModules } = require('../../lib/netsuite-local');
const { resolveFrameworkRoot } = require('../../lib/fcp-source');

const PLAN = 'customrecord_sd_dfcp_plan_record';
const EXEC = 'customrecord_sd_dfcpt_exec';
const WOC = 'workordercompletion';
const OPTASK = 'manufacturingoperationtask';
const STATUS = { 1: 'Not Started', 2: 'In Progress', 3: 'Completed' };

function wallToDate(s) { return new Date(s.length === 16 ? s + ':00Z' : s + 'Z'); } // stand-in user time zone is UTC

/** Minimal stand-in for the planner Suitelet action commit_changes (UTC user). */
function plannerStandIn(fakeRef, opts) {
  const o = opts || {};
  return (action, request) => {
    if (action !== 'commit_changes') return { code: 404, json: {} };
    const fake = fakeRef.fake;
    const changes = JSON.parse(decodeURIComponent(String(request.body).replace(/^changes=/, '')));
    const results = changes.map((c) => {
      if (c.isDeletedDowntime) {
        try { fake.modules['N/record'].delete({ type: PLAN, id: c.taskId }); return { taskId: c.taskId, success: true }; } catch (e) { return { taskId: c.taskId, success: false, error: e.message }; }
      }
      const ch = c.changes || {};
      if (c.isNewDowntime) {
        const max = Math.max(0, ...fake.rows(PLAN).filter((r) => String(r.custrecord_sd_dfcp_plan_wc) === String(ch.workCenterId)).map((r) => Number(r.custrecord_sd_dfcp_plan_priority) || 0));
        const id = fake.insert(PLAN, { name: 'Downtime - ' + ch.downtimeReason, custrecord_sd_dfcp_plan_wc: ch.workCenterId, custrecord_sd_dfcp_plan_start: wallToDate(ch.startDate),
          custrecord_sd_dfcp_plan_end: wallToDate(ch.endDate), custrecord_sd_dfcp_plan_expt_hours: ch.downtimeDuration / 60, custrecord_sd_dfcp_plan_priority: max + (o.priorityOffset || 1) });
        return { taskId: c.taskId, success: true, savedId: Number(id) };
      }
      const row = fake.store.get(PLAN).get(String(c.taskId));
      if (ch.startDate) row.custrecord_sd_dfcp_plan_start = new Date(wallToDate(ch.startDate).getTime() + (o.startErrorMs || 0));
      if (ch.endDate) row.custrecord_sd_dfcp_plan_end = wallToDate(ch.endDate);
      if (ch.assignedMachineIds !== undefined) row.custrecord_sd_dfcp_plan_mach = ch.assignedMachineIds[0] || '';
      if (ch.assignedToolId !== undefined) row.custrecord_sd_dfcp_plan_profile = ch.assignedToolId || '';
      return { taskId: c.taskId, success: true, savedId: c.taskId, operationTaskSkipped: true, operationTaskSkipReason: 'write-back not saved' };
    });
    return { json: { success: results.every((r) => r.success), results } };
  };
}

/** Work order 100 with operations 10 and 20 (input 5), their planning records, and NetSuite-like completion effects. */
function seedWorkOrder(env, opts) {
  const o = opts || {};
  const f = env.fake;
  f.store.set('workorder', new Map([['100', { tranid: 'WO-100' }]]));
  const op10 = f.insert(OPTASK, { workorder: '100', sequence: '10', status: 'NOTSTART', status__text: 'Not Started', inputquantity: 5, completedquantity: 0 });
  const op20 = f.insert(OPTASK, { workorder: '100', sequence: '20', status: 'NOTSTART', status__text: 'Not Started', inputquantity: 5, completedquantity: 0 });
  const p10 = f.insert(PLAN, { name: 'WO-100 op 10', custrecord_sd_dfcp_plan_wo: '100', custrecord_sd_dfcp_plan_task: op10, custrecord_sd_dfcp_plan_wc: '5',
    custrecord_sd_dfcp_plan_status: '1', custrecord_sd_dfcp_plan_status__text: 'Not Started',
    custrecord_sd_dfcp_plan_start: new Date('2026-12-28T14:00:00Z'), custrecord_sd_dfcp_plan_end: new Date('2026-12-28T16:30:00Z'),
    custrecord_sd_dfcp_plan_mach: '41', custrecord_sd_dfcp_plan_profile: '' });
  f.insert(PLAN, { name: 'WO-100 op 20', custrecord_sd_dfcp_plan_wo: '100', custrecord_sd_dfcp_plan_task: op20, custrecord_sd_dfcp_plan_wc: '5',
    custrecord_sd_dfcp_plan_status: '1', custrecord_sd_dfcp_plan_status__text: 'Not Started' });

  const opBySeq = { 10: op10, 20: op20 };
  const sync = (taskId) => {
    if (o.noSync) return;
    const t = f.store.get(OPTASK).get(taskId);
    const planning = f.rows(PLAN).find((r) => r.custrecord_sd_dfcp_plan_task === taskId);
    const code = t.status === 'COMPLETE' ? '3' : t.status === 'PROGRESS' ? '2' : '1';
    const row = f.store.get(PLAN).get(planning.id);
    row.custrecord_sd_dfcp_plan_status = code;
    row.custrecord_sd_dfcp_plan_status__text = STATUS[code];
  };
  env.hooks.beforeSave = (type, values) => {
    if (type === WOC && !opBySeq[values.startoperation]) throw Object.assign(new Error('The step is not on the routing.'), { name: 'STEP_NOT_ON_ROUTING' });
  };
  env.hooks.afterSave = (type, id, values) => {
    if (type !== WOC) return;
    f.store.get(WOC).get(id).mainline = 'T';
    const taskId = opBySeq[values.startoperation];
    const t = f.store.get(OPTASK).get(taskId);
    t.completedquantity += Number(values.completedquantity);
    t.status = t.completedquantity >= t.inputquantity ? 'COMPLETE' : 'PROGRESS';
    t.status__text = t.status === 'COMPLETE' ? 'Completed' : 'In Progress';
    sync(taskId);
  };
  env.hooks.afterDelete = (type, id, before) => {
    if (type !== WOC) return;
    const t = f.store.get(OPTASK).get(opBySeq[before.startoperation]);
    t.completedquantity -= Number(before.completedquantity);
    t.status = t.completedquantity <= 0 ? 'NOTSTART' : 'PROGRESS';
  };
  return { op10, op20, p10 };
}

function setup(options) {
  const o = options || {};
  const hooks = {};
  const ref = {};
  const settings = Object.assign({ realTransaction: { workOrderIds: ['100'], workCenterIds: ['5'], completionWaitSeconds: 1, pollSeconds: 0.2 } }, o.settings || {});
  const env = loadController(Object.assign({
    timeZone: 'UTC',
    params: Object.assign({ allowReal: 'T', realRoles: '3', settings: JSON.stringify(settings) }, o.params || {}),
    suitelet: plannerStandIn(ref, o.planner),
    selectOptions: { [WOC]: { startoperation: [{ value: '10', text: '10' }, { value: '20', text: '20' }], endoperation: [{ value: '10', text: '10' }, { value: '20', text: '20' }] } },
    beforeSave: (t, v) => hooks.beforeSave && hooks.beforeSave(t, v),
    afterSave: (t, i, v) => hooks.afterSave && hooks.afterSave(t, i, v),
    afterDelete: (t, i, b) => hooks.afterDelete && hooks.afterDelete(t, i, b),
    failDelete: o.failDelete
  }, o.env || {}));
  ref.fake = env.fake;
  env.hooks = hooks;
  return env;
}

const REAL = { mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: 'Unit test of REAL_TRANSACTION mode' };

/** Starts a real run (always queued) and executes it with the Scheduled Script runner on the same store. */
function runReal(env, body) {
  const res = env.ctrl.post(Object.assign({ action: 'runTest' }, REAL, body));
  if (!res.success) return { res };
  const execRow = env.fake.rows(EXEC).find((r) => JSON.stringify(r).includes(res.executionId));
  env.fake.params.custscript_sd_dfcpt_ss_exec = execRow.id;
  createLoader(Object.assign(nsModules(), env.fake.modules)).load(path.join(resolveFrameworkRoot(), 'async/sd_dfcpt_ss_runner.js')).execute();
  const out = env.ctrl.get({ action: 'getExecutionResults', executionId: res.executionId, compact: 'false' });
  const item = out.results.items.find((r) => r.testId === body.testId);
  return { res, item, detail: item && (item.detail || item) };
}

describe('REAL_TRANSACTION security gates', () => {
  const body = Object.assign({ action: 'runTest', testId: 'FCP-RTX-001', targets: { planningRecordId: '1' } }, REAL);

  test('is refused while the server switch is off', () => {
    const env = setup({ params: { allowReal: 'F' } });
    expect(env.ctrl.post(body).error.code).toBe('REAL_TRANSACTION_DISABLED');
  });

  test('is refused for a role that is not a real-transaction role, and nobody is allowed when the list is empty', () => {
    expect(setup({ params: { realRoles: '1304' } }).ctrl.post(body).error.code).toBe('REAL_ROLE_NOT_AUTHORIZED');
    expect(setup({ params: { realRoles: '' } }).ctrl.post(body).error.code).toBe('REAL_ROLE_NOT_AUTHORIZED');
  });

  test('needs confirmWrite and a writeReason in the request', () => {
    const env = setup();
    expect(env.ctrl.post(Object.assign({}, body, { confirmWrite: false })).error.code).toBe('WRITE_NOT_CONFIRMED');
    expect(env.ctrl.post(Object.assign({}, body, { writeReason: undefined })).error.code).toBe('WRITE_NOT_CONFIRMED');
    expect(env.ctrl.post(Object.assign({}, body, { writeReason: 'short' })).error.code).toBe('INVALID_PARAMETER');
  });

  test('needs valid targets, and targets/restore are rejected in other modes', () => {
    const env = setup();
    expect(env.ctrl.post(Object.assign({}, body, { targets: undefined })).error.code).toBe('MISSING_PARAMETER');
    expect(env.ctrl.post(Object.assign({}, body, { targets: { planningRecordId: 'abc' } })).error.code).toBe('INVALID_PARAMETER');
    expect(env.ctrl.post(Object.assign({}, body, { targets: { unknownKey: '1' } })).error.code).toBe('INVALID_PARAMETER');
    expect(env.ctrl.post({ action: 'runTest', testId: 'FCP-RTX-001', mode: 'READ_ONLY', targets: { planningRecordId: '1' } }).error.code).toBe('INVALID_PARAMETER');
    expect(env.ctrl.post({ action: 'runTest', testId: 'FCP-CAL-001', mode: 'SIMULATION', restore: false }).error.code).toBe('INVALID_PARAMETER');
  });

  test('an undefined Postman variable inside targets is named in the error', () => {
    const res = setup().ctrl.post(Object.assign({}, body, { targets: { planningRecordId: '{{rt_planning_record_id}}' } }));
    expect(res.error.code).toBe('INVALID_PARAMETER');
    expect(res.error.message).toContain('targets.planningRecordId={{rt_planning_record_id}}');
  });

  test('in Production it needs both the Production switch and the real-transaction Production switch', () => {
    const prod = { envType: 'PRODUCTION' };
    expect(setup({ env: prod, params: { allowProd: 'T' } }).ctrl.post(body).error.code).toBe('PRODUCTION_READ_ONLY');
    const both = setup({ env: prod, params: { allowProd: 'T', allowRealProd: 'T' } });
    seedWorkOrder(both);
    expect(both.ctrl.post(body).success).toBe(true);
  });

  test('work order / work center targets outside the server allow-list are refused before anything is queued', () => {
    const env = setup();
    const res = env.ctrl.post(Object.assign({}, body, { testId: 'FCP-RTX-010', targets: { workOrderId: '999', operationSequence: '10' } }));
    expect(res.error.code).toBe('REAL_TARGET_NOT_ALLOWED');
    expect(res.error.details).toEqual([{ target: 'workOrderId', value: '999' }]);
    expect(env.fake.submitted).toHaveLength(0);
  });

  test('always runs asynchronously on the Scheduled Script and is not available for read-only actions', () => {
    const env = setup();
    seedWorkOrder(env);
    const res = env.ctrl.post(body);
    expect(res).toMatchObject({ success: true, status: 'QUEUED', async: true, engine: 'SCHEDULED' });
    expect(env.fake.submitted[0].scriptId).toBe('customscript_sd_dfcpt_ss_runner');
    expect(env.ctrl.post(Object.assign({}, REAL, { action: 'cleanupTestData', targets: { planningRecordId: '1' } })).success).toBe(false);
  });

  test('real-transaction tests are SKIPPED in every other mode', () => {
    const env = setup();
    const out = env.ctrl.post({ action: 'runTest', testId: 'FCP-RTX-020', mode: 'READ_ONLY', compact: false });
    expect(out.results.items[0].status).toBe('SKIPPED');
  });
});

describe('REAL_TRANSACTION scenarios', () => {
  test('scenario RTX-001 moves the planning record through commit_changes, checks the dates and restores them', () => {
    const env = setup();
    const { p10 } = seedWorkOrder(env);
    const { item, detail } = runReal(env, { testId: 'FCP-RTX-001', targets: { planningRecordId: p10, shiftMinutes: 90 } });
    expect(item.status).toBe('PASSED');
    expect(detail.actual.start).toBe('2026-12-28T15:30:00.000Z');
    expect(detail.restore.outcomes).toEqual([expect.objectContaining({ outcome: 'RESTORED' })]);
    const row = env.fake.store.get(PLAN).get(p10);
    expect(row.custrecord_sd_dfcp_plan_start.toISOString()).toBe('2026-12-28T14:00:00.000Z');
    expect(row.custrecord_sd_dfcp_plan_end.toISOString()).toBe('2026-12-28T16:30:00.000Z');
  });

  test('scenario RTX-001 fails when the saved start is not original + shift (independent oracle)', () => {
    const env = setup({ planner: { startErrorMs: 3600000 } });
    const { p10 } = seedWorkOrder(env);
    const { item } = runReal(env, { testId: 'FCP-RTX-001', targets: { planningRecordId: p10 } });
    expect(item.status).toBe('FAILED');
  });

  test('restore=false keeps the change and reports it as KEPT', () => {
    const env = setup();
    const { p10 } = seedWorkOrder(env);
    const { item, detail } = runReal(env, { testId: 'FCP-RTX-001', restore: false, targets: { planningRecordId: p10 } });
    expect(item.status).toBe('PASSED');
    expect(detail.restore.outcomes[0].outcome).toBe('KEPT');
    expect(env.fake.store.get(PLAN).get(p10).custrecord_sd_dfcp_plan_start.toISOString()).toBe('2026-12-28T15:00:00.000Z');
  });

  test('a planning record whose work order is not allow-listed is BLOCKED and nothing changes', () => {
    const env = setup({ settings: { realTransaction: { workOrderIds: ['555'], workCenterIds: [] } } });
    const { p10 } = seedWorkOrder(env);
    const { item } = runReal(env, { testId: 'FCP-RTX-001', targets: { planningRecordId: p10 } });
    expect(item.status).toBe('BLOCKED');
    expect(env.fake.store.get(PLAN).get(p10).custrecord_sd_dfcp_plan_start.toISOString()).toBe('2026-12-28T14:00:00.000Z');
  });

  test('scenario RTX-002 assigns machine and tool, reports whether the tool is mounted, and restores the originals', () => {
    const env = setup();
    const { p10 } = seedWorkOrder(env);
    env.fake.store.set('customrecord_sd_res_machine', new Map([['77', { name: 'UAT Test Machine', custrecord_sd_res_machine_profiles: '501' }]]));
    const { item, detail } = runReal(env, { testId: 'FCP-RTX-002', targets: { planningRecordId: p10, machineId: '77', toolId: '501' } });
    expect(item.status).toBe('PASSED');
    expect(detail.evidence[1].toolMountedOnMachine).toBe(true);
    const row = env.fake.store.get(PLAN).get(p10);
    expect([row.custrecord_sd_dfcp_plan_mach, row.custrecord_sd_dfcp_plan_profile]).toEqual(['41', '']);
  });

  test('scenario RTX-010 partial completion: planning becomes In Progress; the completion is deleted on restore', () => {
    const env = setup();
    const { op10 } = seedWorkOrder(env);
    const { item, detail } = runReal(env, { testId: 'FCP-RTX-010', targets: { workOrderId: '100', operationSequence: '10', completedQuantity: '2' } });
    expect(item.status).toBe('PASSED');
    expect(detail.expected.planningStatus).toBe('In Progress');
    expect(env.fake.rows(WOC)).toHaveLength(0);
    expect(env.fake.store.get(OPTASK).get(op10).completedquantity).toBe(0);
    expect(env.fake.rows(PLAN).find((r) => r.custrecord_sd_dfcp_plan_task === op10).custrecord_sd_dfcp_plan_status).toBe('1');
  });

  test('scenario RTX-011 full completion expects Completed and FAILS when the planning sync never happens', () => {
    const ok = setup();
    seedWorkOrder(ok);
    expect(runReal(ok, { testId: 'FCP-RTX-011', targets: { workOrderId: '100', operationSequence: '20' } }).item.status).toBe('PASSED');

    const stuck = setup();
    seedWorkOrder(stuck, { noSync: true });
    const { item, detail } = runReal(stuck, { testId: 'FCP-RTX-011', targets: { workOrderId: '100', operationSequence: '20' } });
    expect(item.status).toBe('FAILED');
    expect(detail.expected.planningStatus).toBe('Completed');
  });

  test('a completion that NetSuite cannot delete is reported as a leftover (no fictitious rollback)', () => {
    const env = setup({ failDelete: (type) => type === WOC });
    seedWorkOrder(env);
    const { detail } = runReal(env, { testId: 'FCP-RTX-010', targets: { workOrderId: '100', operationSequence: '10' } });
    expect(detail.restore.leftovers).toEqual([expect.objectContaining({ outcome: 'NOT_RESTORABLE' })]);
    expect(env.fake.rows(WOC)).toHaveLength(1);
  });

  test('scenario RTX-012 expects NetSuite to reject an operation that is not on the routing', () => {
    const env = setup();
    seedWorkOrder(env);
    const { item, detail } = runReal(env, { testId: 'FCP-RTX-012', targets: { workOrderId: '100', invalidOperationSequence: '30' } });
    expect(item.status).toBe('PASSED');
    expect(detail.evidence[0].netsuiteError.name).toBe('STEP_NOT_ON_ROUTING');
    expect(env.fake.rows(WOC)).toHaveLength(0);
  });

  test('scenario RTX-020 creates real downtime through commit, checks priority = max + 1 and deletes it', () => {
    const env = setup();
    seedWorkOrder(env);
    env.fake.store.get(PLAN).forEach((row) => { row.custrecord_sd_dfcp_plan_priority = 4; });
    const { item, detail } = runReal(env, { testId: 'FCP-RTX-020', targets: { workCenterId: '5', downtimeStart: '2027-01-04T22:00', downtimeHours: '3' } });
    expect(item.status).toBe('PASSED');
    expect(detail.actual).toMatchObject({ start: '2027-01-04T22:00:00', end: '2027-01-05T01:00:00', priority: 5, expectedHours: 3 });
    expect(env.fake.rows(PLAN).some((r) => /^Downtime - /.test(r.name))).toBe(false);

    const wrong = setup({ planner: { priorityOffset: 2 } });
    seedWorkOrder(wrong);
    expect(runReal(wrong, { testId: 'FCP-RTX-020', targets: { workCenterId: '5', downtimeStart: '2027-01-04T22:00' } }).item.status).toBe('FAILED');
  });
});

describe('wall clock conversion used for commit_changes', () => {
  test('toWallClock renders the instant in the user time zone, across DST', () => {
    const { loader } = loadController({});
    const RealTx = loader.load(path.join(resolveFrameworkRoot(), 'core/dfcpt_real_tx.js'));
    expect(RealTx.toWallClock(new Date('2026-07-01T16:00:00Z'), 'America/New_York')).toBe('2026-07-01T12:00:00');
    expect(RealTx.toWallClock(new Date('2026-12-01T16:00:00Z'), 'America/New_York')).toBe('2026-12-01T11:00:00');
    expect(RealTx.toWallClock(new Date('2026-12-01T00:30:00Z'), 'UTC')).toBe('2026-12-01T00:30:00');
  });
});

describe('settings diagnostics for the allow-list', () => {
  test('ids outside "realTransaction" are reported as ignored, and lists accept strings or numbers', () => {
    const wrong = loadController({ params: { settings: JSON.stringify({ workOrderIds: ['13662'] }) } });
    const cfg = wrong.ctrl.get({ action: 'getConfiguration' }).configuration;
    expect(cfg.realTransactionAllowList.workOrders).toBe(0);
    expect(cfg.settingsWarnings[0]).toContain('Put it inside "realTransaction"');

    const ok = loadController({ params: { settings: JSON.stringify({ realTransaction: { workOrderIds: '13662, 13663', workCenterIds: [5] } }) } });
    const c2 = ok.ctrl.get({ action: 'getConfiguration' }).configuration;
    expect(c2.realTransactionAllowList).toEqual({ workOrders: 2, workCenters: 1 });
    expect(c2.settingsProvided).toBe(true);
    expect(loadController({}).ctrl.get({ action: 'getConfiguration' }).configuration.settingsProvided).toBe(false);
  });
});
