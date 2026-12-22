'use strict';

/**
 * RESTlet controller, Scheduled and Map/Reduce runners, loaded with the real
 * framework + real FCP libraries and in-memory fake N modules
 * (lib/fake-netsuite.js). Verifies dispatch, the response envelope, async
 * hand-off, persistence, conflicts, cancellation, baselines, external results
 * and write protection.
 */
const { loadController, load } = require('../helpers/controller');

const EXEC = 'customrecord_sd_dfcpt_exec';
const RESULT = 'customrecord_sd_dfcpt_result';
const PLAN = 'customrecord_sd_dfcp_plan_record';

function expectEnvelope(res, action, success) {
  expect(res).toMatchObject({ success, action, frameworkVersion: expect.any(String), timestamp: expect.any(String) });
}

describe('RESTlet GET actions', () => {
  const { ctrl } = loadController({});

  test.each(['health', 'listModules', 'listTests', 'getCoverage', 'getConfiguration', 'getBusinessRules', 'getDependencies', 'getExecutionHistory'])(
    '%s answers in the envelope', (action) => {
      const res = ctrl.get({ action });
      expectEnvelope(res, action, true);
      expect(res.error).toBeUndefined();
    });

  test('health reports registry and persistence', () => {
    const res = ctrl.get({ action: 'health' });
    expect(res.status).toBe('OK');
    expect(res.registry.problems).toEqual([]);
    expect(res.persistence).toEqual({ enabled: true, recordsAvailable: true });
  });

  test('getTest returns rule details and diagnostic hints; unknown test fails cleanly', () => {
    const res = ctrl.get({ action: 'getTest', testId: 'FCP-OPT-004' });
    expect(res.test.id).toBe('FCP-OPT-004');
    expect(res.test.businessRuleDetails.map((r) => r.id)).toEqual(expect.arrayContaining(['BR-DEP-001', 'BR-OPT-003']));
    const missing = ctrl.get({ action: 'getTest', testId: 'FCP-ZZZ-999' });
    expectEnvelope(missing, 'getTest', false);
    expect(missing.error.code).toBe('TEST_NOT_FOUND');
  });

  test('listTests paginates and filters by module', () => {
    const res = ctrl.get({ action: 'listTests', module: 'OPTIMIZER', pageSize: '5' });
    expect(res.tests.totalItems).toBe(12);
    expect(res.tests.items).toHaveLength(5);
    expect(res.tests.items.every((t) => t.module === 'OPTIMIZER')).toBe(true);
  });

  test('getCoverage returns feature coverage from the generated inventory', () => {
    const res = ctrl.get({ action: 'getCoverage' });
    expect(res.coverage.features.total).toBeGreaterThan(50);
    expect(res.coverage.features.uncovered.length).toBeGreaterThan(0);
    expect(res.coverage.note).toMatch(/not measure line coverage/);
  });

  test('getBusinessRules filters by module', () => {
    const res = ctrl.get({ action: 'getBusinessRules', module: 'commit' });
    expect(res.rules.length).toBeGreaterThan(0);
    expect(res.rules.every((r) => r.module === 'COMMIT')).toBe(true);
  });

  test('unknown action, unknown parameter and wrong method are rejected', () => {
    expect(ctrl.get({ action: 'runAll' }).error.code).toBe('ACTION_NOT_ALLOWED');
    expect(ctrl.get({ action: 'listTests', where: '1=1' }).error.code).toBe('INVALID_PARAMETER');
    expect(ctrl.post('not json').error.code).toBe('INVALID_JSON');
    expect(ctrl.post([1, 2]).error.code).toBe('INVALID_JSON');
  });
});

describe('RESTlet run actions (synchronous)', () => {
  test('runModule in SIMULATION runs real FCP code, persists results, and waits for external tests', () => {
    const { ctrl, fake } = loadController({});
    const res = ctrl.post({ action: 'runModule', module: 'WORK_CALENDARS', mode: 'SIMULATION' });
    expectEnvelope(res, 'runModule', true);
    expect(res.async).toBe(false);
    expect(res.status).toBe('WAITING_EXTERNAL_RUNNER');
    expect(res.summary.failed + res.summary.errors).toBe(0);
    expect(res.summary.passed).toBeGreaterThan(5);
    expect(res.results.items.find((r) => r.testId === 'FCP-CAL-020').status).toBe('SKIPPED');
    expect(fake.rows(RESULT)).toHaveLength(res.summary.total);
    expect(fake.rows(EXEC)[0].custrecord_sd_dfcpt_ex_status).toBe('WAITING_EXTERNAL_RUNNER');
  });

  test('a REST success with failing tests keeps success=true and reports COMPLETED_WITH_FAILURES', () => {
    const { ctrl } = loadController({});
    const res = ctrl.post({ action: 'runTest', testId: 'FCP-DEP-003', mode: 'SIMULATION' });
    expect(res.success).toBe(true);
    const r = res.results.items.find((x) => x.testId === 'FCP-DEP-003');
    expect(['FAILED', 'PASSED']).toContain(r.status);
    expect(res.status).toBe(r.status === 'FAILED' ? 'COMPLETED_WITH_FAILURES' : 'COMPLETED');
    if (r.status === 'FAILED') expect(res.summary.passRate).toBe(0);
  });

  test('getExecutionStatus / Results / FailedTests / PerformanceMetrics read the stored execution', () => {
    const { ctrl } = loadController({});
    const run = ctrl.post({ action: 'runModule', module: 'DEPENDENCIES', mode: 'SIMULATION' });
    const id = run.executionId;
    const st = ctrl.get({ action: 'getExecutionStatus', executionId: id });
    expect(st).toMatchObject({ success: true, executionId: id, mode: 'SIMULATION', engine: 'SYNC' });
    expect(st.progress.completed).toBe(st.progress.serverTests);
    const results = ctrl.get({ action: 'getExecutionResults', executionId: id, pageSize: '2' });
    expect(results.results.items).toHaveLength(2);
    const full = ctrl.get({ action: 'getExecutionResults', executionId: id, compact: 'false' });
    expect(full.results.items[0].detail).toBeTruthy();
    const failed = ctrl.get({ action: 'getFailedTests', executionId: id });
    expect(failed.failed.items.every((f) => f.status === 'FAILED' || f.status === 'ERROR')).toBe(true);
    const perf = ctrl.get({ action: 'getPerformanceMetrics', executionId: id });
    expect(perf.overall.durationMs.count).toBeGreaterThan(0);
    expect(ctrl.get({ action: 'getExecutionStatus', executionId: 'FCP-TEST-20000101-000000-AAAA' }).error.code).toBe('EXECUTION_NOT_FOUND');
  });

  test('without persistence a sync run still answers, async and history are refused', () => {
    const { ctrl, fake } = loadController({ params: { persist: 'F' } });
    const res = ctrl.post({ action: 'runTest', testId: 'FCP-CAL-001', mode: 'SIMULATION' });
    expect(res.success).toBe(true);
    expect(res.status).toBe('COMPLETED');
    expect(fake.rows(EXEC)).toHaveLength(0);
    expect(ctrl.post({ action: 'runAll', async: true }).error.code).toBe('PERSISTENCE_DISABLED');
    expect(ctrl.get({ action: 'getExecutionHistory' }).error.code).toBe('PERSISTENCE_DISABLED');
  });

  test('validateScenario runs the scenario test list; unknown scenario is refused', () => {
    const { ctrl } = loadController({});
    const res = ctrl.post({ action: 'validateScenario', scenarioId: 'CALENDAR_EDGE_CASES', mode: 'SIMULATION' });
    expect(res.success).toBe(true);
    expect(res.plan.serverTests + res.plan.externalTests).toBeGreaterThan(0);
    expect(ctrl.post({ action: 'validateScenario', scenarioId: 'NOPE' }).error.code).toBe('UNKNOWN_SCENARIO');
  });

  test('runFailedTests re-runs only FAILED/ERROR tests of an execution', () => {
    const { ctrl } = loadController({});
    const first = ctrl.post({ action: 'runModule', module: 'DEPENDENCIES', mode: 'SIMULATION' });
    const failedIds = first.results.items.filter((r) => r.status === 'FAILED' || r.status === 'ERROR').map((r) => r.testId);
    const again = ctrl.post({ action: 'runFailedTests', executionId: first.executionId, mode: 'SIMULATION' });
    if (!failedIds.length) {
      expect(again.error.code).toBe('NOTHING_TO_RUN');
    } else {
      expect(again.success).toBe(true);
      failedIds.forEach((id) => expect(again.results.items.map((r) => r.testId)).toContain(id));
    }
  });
});

describe('asynchronous execution', () => {
  test('async=true queues a Scheduled Script without deploymentId and returns the executionId', () => {
    const { ctrl, fake } = loadController({});
    const res = ctrl.post({ action: 'runModule', module: 'WORK_CALENDARS', mode: 'SIMULATION', async: true });
    expect(res).toMatchObject({ success: true, status: 'QUEUED', async: true, engine: 'SCHEDULED', taskId: 'TASK-1' });
    expect(res.executionId).toMatch(/^FCP-TEST-/);
    expect(fake.submitted[0]).toMatchObject({ taskType: 'SCHEDULED_SCRIPT', scriptId: 'customscript_sd_dfcpt_ss_runner' });
    expect(fake.submitted[0].deploymentId).toBeUndefined();
    const st = ctrl.get({ action: 'getExecutionStatus', executionId: res.executionId });
    expect(st.status).toBe('QUEUED');
    expect(st.taskStatus).toBe('PENDING');
  });

  test('more tests than syncMaxTests goes async automatically', () => {
    const { ctrl } = loadController({ params: { syncMax: '3' } });
    const res = ctrl.post({ action: 'runModule', module: 'WORK_CALENDARS', mode: 'SIMULATION' });
    expect(res.async).toBe(true);
  });

  test('queue failure marks the execution FAILED and reports QUEUE_FAILED', () => {
    const { ctrl, fake } = loadController({ failSubmit: true });
    const res = ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true });
    expect(res.error.code).toBe('QUEUE_FAILED');
    expect(fake.rows(EXEC)[0].custrecord_sd_dfcpt_ex_status).toBe('FAILED');
  });

  test('the Scheduled Script runs the queued plan with the same stores and finalises', () => {
    const { ctrl, fake } = loadController({});
    const res = ctrl.post({ action: 'runModule', module: 'WORK_CALENDARS', mode: 'SIMULATION', async: true });
    const recordId = fake.rows(EXEC)[0].id;
    // Load the Scheduled Script against the SAME fake store.
    const { createLoader } = require('../../lib/amd-loader');
    const { nsModules } = require('../../lib/netsuite-local');
    const { resolveFrameworkRoot } = require('../../lib/fcp-source');
    const path = require('path');
    fake.params.custscript_sd_dfcpt_ss_exec = recordId;
    const ss = createLoader(Object.assign(nsModules(), fake.modules)).load(path.join(resolveFrameworkRoot(), 'async/sd_dfcpt_ss_runner.js'));
    ss.execute();
    const st = ctrl.get({ action: 'getExecutionStatus', executionId: res.executionId });
    expect(st.status).toBe('WAITING_EXTERNAL_RUNNER');
    expect(st.progress.completed).toBe(st.progress.serverTests);
    expect(fake.rows(RESULT).length).toBe(st.progress.serverTests);
  });

  test('the Scheduled Script honours a cancellation requested before it starts', () => {
    const { ctrl, fake } = loadController({});
    const res = ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true });
    const cancel = ctrl.post({ action: 'cancelExecution', executionId: res.executionId });
    expect(cancel.status).toBe('CANCEL_REQUESTED');
    const { createLoader } = require('../../lib/amd-loader');
    const { nsModules } = require('../../lib/netsuite-local');
    const { resolveFrameworkRoot } = require('../../lib/fcp-source');
    fake.params.custscript_sd_dfcpt_ss_exec = fake.rows(EXEC)[0].id;
    createLoader(Object.assign(nsModules(), fake.modules)).load(require('path').join(resolveFrameworkRoot(), 'async/sd_dfcpt_ss_runner.js')).execute();
    expect(ctrl.get({ action: 'getExecutionStatus', executionId: res.executionId }).status).toBe('CANCELLED');
    expect(fake.rows(RESULT)).toHaveLength(0);
    expect(ctrl.post({ action: 'cancelExecution', executionId: res.executionId }).error.code).toBe('NOT_CANCELLABLE');
  });

  test('the Map/Reduce runner groups by module, runs every test once and finalises', () => {
    const { ctrl, fake } = loadController({});
    const res = ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true, engine: 'MAP_REDUCE' });
    expect(res.engine).toBe('MAP_REDUCE');
    fake.params.custscript_sd_dfcpt_mr_exec = fake.rows(EXEC)[0].id;
    const { createLoader } = require('../../lib/amd-loader');
    const { nsModules } = require('../../lib/netsuite-local');
    const { resolveFrameworkRoot } = require('../../lib/fcp-source');
    const mr = createLoader(Object.assign(nsModules(), fake.modules)).load(require('path').join(resolveFrameworkRoot(), 'async/sd_dfcpt_mr_runner.js'));
    const input = mr.getInputData();
    expect(input.length).toBeGreaterThan(1);
    const groups = {};
    input.forEach((item) => mr.map({ value: JSON.stringify(item), write: ({ key, value }) => { (groups[key] = groups[key] || []).push(value); } }));
    const outputs = [];
    Object.entries(groups).forEach(([key, values]) => mr.reduce({ key, values, write: ({ key: k, value }) => outputs.push([k, value]) }));
    const iter = (pairs) => ({ iterator: () => ({ each: (cb) => { for (const [k, v] of pairs) { if (cb(k, v) === false) break; } } }) });
    mr.summarize({ output: iter(outputs), reduceSummary: { errors: iter([]) }, inputSummary: { error: null } });
    const st = ctrl.get({ action: 'getExecutionStatus', executionId: res.executionId });
    expect(st.progress.completed).toBe(st.progress.serverTests);
    const ids = fake.rows(RESULT).map((r) => r.custrecord_sd_dfcpt_rs_test_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(st.progress.serverTests);
  });
});

describe('concurrency, baselines and comparisons', () => {
  test('a third concurrent read run is refused; a SANDBOX_WRITE run is refused while any run is active', () => {
    const { ctrl } = loadController({ params: { allowWrite: 'T', writeRoles: '3' } });
    ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true });
    ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true });
    expect(ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true }).error.code).toBe('CONCURRENT_EXECUTION');
    const w = ctrl.post({ action: 'runModule', module: 'PLANNING_RECORDS', mode: 'SANDBOX_WRITE', confirmWrite: true, writeReason: 'Downtime probe in Sandbox' });
    expect(w.error.code).toBe('CONCURRENT_EXECUTION');
  });

  test('compareExecutions classifies, approveBaseline needs a finished execution and the active baseline is used', () => {
    const { ctrl } = loadController({});
    const a = ctrl.post({ action: 'runModule', module: 'FORMATTING', mode: 'SIMULATION' });
    const b = ctrl.post({ action: 'runModule', module: 'FORMATTING', mode: 'SIMULATION' });
    const cmp = ctrl.post({ action: 'compareExecutions', baseExecutionId: a.executionId, currentExecutionId: b.executionId });
    expect(cmp.success).toBe(true);
    expect(cmp.comparison.items.length).toBeGreaterThan(0);
    expect(ctrl.post({ action: 'compareExecutions', currentExecutionId: b.executionId, useActiveBaseline: true }).error.code).toBe('NO_BASELINE');
    const ok = ctrl.post({ action: 'approveBaseline', executionId: a.executionId, note: 'First approved baseline' });
    expect(ok.baseline.tests).toBe(a.summary.total);
    const viaBaseline = ctrl.post({ action: 'compareExecutions', currentExecutionId: b.executionId, useActiveBaseline: true });
    expect(viaBaseline.baseExecutionId).toBe(a.executionId);
    const queued = ctrl.post({ action: 'runAll', mode: 'SIMULATION', async: true });
    expect(ctrl.post({ action: 'approveBaseline', executionId: queued.executionId, note: 'not finished yet' }).error.code).toBe('EXECUTION_NOT_FINISHED');
  });
});

describe('external results', () => {
  test('registerExternalResults accepts only external tests and known statuses, completes the waiting execution', () => {
    const { ctrl } = loadController({});
    const run = ctrl.post({ action: 'runModule', module: 'PENDING_CHANGES', mode: 'E2E' });
    expect(run.status).toBe('WAITING_EXTERNAL_RUNNER');
    const ids = run.plan.externalIds;
    const res = ctrl.post({ action: 'registerExternalResults', executionId: run.executionId, runner: 'jest',
      results: ids.map((id, i) => ({ testId: id, status: i === 0 ? 'FAILED' : 'PASSED', durationMs: 12, reason: 'token=abc123 leaked' }))
        .concat([{ testId: 'FCP-CAL-001', status: 'PASSED' }, { testId: 'FCP-ZZZ-001', status: 'PASSED' }, { testId: ids[0], status: 'GREAT' }]) });
    expect(res.success).toBe(true);
    expect(res.saved).toBe(ids.length);
    expect(res.invalid.map((x) => x.problem)).toEqual(expect.arrayContaining(['Server test: results come from NetSuite, not from the runner', 'Unknown test id', 'Unknown status']));
    expect(res.status).toBe('COMPLETED_WITH_FAILURES');
    const failed = ctrl.get({ action: 'getFailedTests', executionId: run.executionId });
    expect(JSON.stringify(failed)).not.toMatch(/abc123/);
  });

  test('without executionId a new E2E execution is created', () => {
    const { ctrl } = loadController({});
    const res = ctrl.post({ action: 'registerExternalResults', runner: 'playwright', results: [{ testId: 'FCP-UI-001', status: 'SKIPPED', reason: 'no NS_E2E_PLANNER_URL' }] });
    expect(res.success).toBe(true);
    expect(res.status).toBe('COMPLETED');
    expect(res.summary.passRate).toBeNull();
  });

  test('E2E mode with no external test in the selection is refused', () => {
    const { ctrl } = loadController({});
    expect(ctrl.post({ action: 'runModule', module: 'COMMIT', mode: 'E2E' }).error.code).toBe('NOTHING_TO_RUN');
  });
});

describe('write protection and test data', () => {
  test('writes are refused by default even with confirmWrite from the request', () => {
    const { ctrl, fake } = loadController({ params: { settings: JSON.stringify({ testWorkCenterId: '5' }) } });
    const res = ctrl.post({ action: 'prepareTestData', confirmWrite: true, writeReason: 'Prepare downtime probe' });
    expect(res.error.code).toBe('WRITE_DISABLED');
    expect(fake.rows(PLAN)).toHaveLength(0);
  });

  test('production refuses everything unless enabled, then allows only read-only runs', () => {
    const off = loadController({ envType: 'PRODUCTION' }).ctrl;
    expect(off.get({ action: 'health' }).error.code).toBe('PRODUCTION_DISABLED');
    const on = loadController({ envType: 'PRODUCTION', params: { allowProd: 'T', allowWrite: 'T', writeRoles: '3' } });
    expect(on.ctrl.post({ action: 'runTest', testId: 'FCP-CAL-001', mode: 'SIMULATION' }).success).toBe(true);
    expect(on.ctrl.post({ action: 'cleanupTestData', confirmWrite: true, writeReason: 'should never run in prod' }).error.code).toBe('PRODUCTION_READ_ONLY');
    expect(on.fake.rows(PLAN)).toHaveLength(0);
  });

  test('in an authorized Sandbox, prepareTestData creates one marked downtime record and cleanup deletes only marked records', () => {
    const { ctrl, fake } = loadController({ params: { allowWrite: 'T', writeRoles: '3', settings: JSON.stringify({ testWorkCenterId: '5' }) } });
    const realId = fake.insert(PLAN, { name: 'Downtime - real maintenance', custrecord_sd_dfcp_plan_wc: '5' });
    const woId = fake.insert(PLAN, { name: 'Downtime - FCPTEST-but has WO', custrecord_sd_dfcp_plan_wo: '77' });
    const prep = ctrl.post({ action: 'prepareTestData', confirmWrite: true, writeReason: 'Prepare downtime probe' });
    expect(prep.success).toBe(true);
    const created = fake.rows(PLAN).filter((r) => r.id !== realId && r.id !== woId);
    expect(created).toHaveLength(1);
    expect(created[0].name).toMatch(/^Downtime - FCPTEST-/);
    const clean = ctrl.post({ action: 'cleanupTestData', confirmWrite: true, writeReason: 'Remove downtime probe', executionId: prep.executionId });
    expect(clean.success).toBe(true);
    expect(clean.results.map((r) => r.outcome)).toEqual(['DELETED']);
    expect(fake.rows(PLAN).map((r) => r.id).sort()).toEqual([realId, woId].sort());
  });

  test('cleanup reports records it could not delete instead of hiding them', () => {
    const { ctrl, fake } = loadController({ params: { allowWrite: 'T', writeRoles: '3' }, failDelete: (type) => type === PLAN });
    fake.insert(PLAN, { name: 'Downtime - FCPTEST-FCP-TEST-20270101-000000-ABCD x' });
    const clean = ctrl.post({ action: 'cleanupTestData', confirmWrite: true, writeReason: 'Remove downtime probe' });
    expect(clean.leftovers).toHaveLength(1);
    expect(clean.leftovers[0].outcome).toBe('DELETE_FAILED');
  });
});

describe('Scheduled Script without parameter', () => {
  test('runs the retention purge only and deletes executions older than the retention window', () => {
    const { mod, fake } = load('async/sd_dfcpt_ss_runner.js', { params: { custscript_sd_dfcpt_retention: '30' } });
    const old = new Date(Date.now() - 60 * 86400000);
    const oldId = fake.insert(EXEC, { custrecord_sd_dfcpt_ex_id: 'FCP-TEST-20200101-000000-AAAA', custrecord_sd_dfcpt_ex_finished: old });
    fake.insert(RESULT, { custrecord_sd_dfcpt_rs_exec_id: 'FCP-TEST-20200101-000000-AAAA' });
    const keepId = fake.insert(EXEC, { custrecord_sd_dfcpt_ex_id: 'FCP-TEST-20991231-000000-BBBB', custrecord_sd_dfcpt_ex_finished: new Date() });
    mod.execute();
    expect(fake.rows(EXEC).map((r) => r.id)).toEqual([keepId]);
    expect(fake.rows(RESULT)).toHaveLength(0);
    expect(oldId).toBeDefined();
  });
});

describe('Response format (restlet.createResponse)', () => {
  test('GET, POST and rejected requests all answer application/json with the standard envelope', () => {
    const { ctrl } = loadController({ params: { persist: true } });
    const outputs = [
      ctrl.raw.get({ action: 'health' }),
      ctrl.raw.get({ action: 'noSuchAction' }),
      ctrl.raw.post({ action: 'runModule', module: 'COMMIT', mode: 'SIMULATION' }),
      ctrl.raw.post('{not json'),
      ctrl.raw.post('[]')
    ];
    outputs.forEach((out) => {
      expect(out.contentType).toBe('application/json');
      expect(typeof out.content).toBe('string');
      const body = JSON.parse(out.content);
      expect(typeof body.success).toBe('boolean');
      if (!body.success) expect(typeof body.error.code).toBe('string');
    });
    expect(JSON.parse(outputs[0].content).success).toBe(true);
    expect(JSON.parse(outputs[1].content).error.code).toBe('ACTION_NOT_ALLOWED');
    expect(JSON.parse(outputs[3].content).error.code).toBe('INVALID_JSON');
  });
});

describe('Parameter errors name the problem', () => {
  test('an unresolved Postman variable is reported as such; other invalid values echo what was received', () => {
    const { ctrl } = loadController({});
    const a = ctrl.post({ action: 'runAll', mode: '{{mode}}' });
    expect(a.success).toBe(false);
    expect(a.error.code).toBe('INVALID_PARAMETER');
    expect(a.error.message).toMatch(/Unresolved client variable\(s\): mode=\{\{mode\}\}/);
    expect(a.error.details.parameters).toEqual(['mode']);
    const b = ctrl.post({ action: 'runAll', mode: 'FAST' });
    expect(b.error.details).toEqual({ parameter: 'mode', received: 'FAST' });
    const c = ctrl.post({ action: 'runAll', mode: '' });
    expect(c.success).toBe(true);
    expect(c.mode).toBe('READ_ONLY');
  });
});
