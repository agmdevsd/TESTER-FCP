'use strict';

/**
 * Unit tests of the framework core (pure modules, no NetSuite): assertions,
 * reporter, runner, registry, baseline and security. Titles intentionally do
 * not start with an FCP test id: these are harness self-tests, not FCP tests.
 */
const { loadFramework } = require('../../lib/netsuite-local');

const fw = loadFramework();
const { assertions: A, reporter: R, runner: Runner, registry: Registry, baseline: B, security: Sec, constants: C } = fw;
const S = C.TEST_STATUS;

describe('assertions', () => {
  test('every assertion required by the specification exists and returns the result shape', () => {
    const names = ['assertEqual', 'assertNotEqual', 'assertDeepEqual', 'assertTrue', 'assertFalse', 'assertNull', 'assertNotNull',
      'assertDefined', 'assertUndefined', 'assertGreaterThan', 'assertGreaterThanOrEqual', 'assertLessThan', 'assertLessThanOrEqual',
      'assertContains', 'assertNotContains', 'assertArrayLength', 'assertThrows', 'assertDateEqual', 'assertDateBefore', 'assertDateAfter',
      'assertWithinTolerance', 'assertNoDuplicates', 'assertRecordExists', 'assertRecordNotExists', 'assertNoCapacityViolation',
      'assertDependenciesRespected', 'assertCalendarRespected', 'assertOperationUnchanged', 'assertNoOverlapping', 'assertGovernanceWithinLimit'];
    const a = A.create();
    names.forEach((n) => expect(typeof a[n]).toBe('function'));
    const r = a.assertEqual(2, 2, 'two');
    expect(Object.keys(r).sort()).toEqual(['actual', 'assertion', 'details', 'expected', 'message', 'status']);
    expect(r).toMatchObject({ assertion: 'assertEqual', status: 'PASSED', expected: 2, actual: 2 });
  });

  test('basic comparisons pass and fail correctly', () => {
    const a = A.create();
    expect(a.assertEqual(1, 2).status).toBe('FAILED');
    expect(a.assertNotEqual(1, 2).status).toBe('PASSED');
    expect(a.assertDeepEqual({ x: [1, { y: 2 }] }, { x: [1, { y: 2 }] }).status).toBe('PASSED');
    expect(a.assertDeepEqual({ x: [1] }, { x: [2] }).status).toBe('FAILED');
    expect(a.assertTrue(false).status).toBe('FAILED');
    expect(a.assertNull(null).status).toBe('PASSED');
    expect(a.assertNotNull(undefined).status).toBe('FAILED');
    expect(a.assertGreaterThan(3, 3).status).toBe('FAILED');
    expect(a.assertGreaterThanOrEqual(3, 3).status).toBe('PASSED');
    expect(a.assertLessThan(2, 3).status).toBe('PASSED');
    expect(a.assertContains([1, 2], 2).status).toBe('PASSED');
    expect(a.assertNotContains('abc', 'b').status).toBe('FAILED');
    expect(a.assertArrayLength([1, 2], 3).status).toBe('FAILED');
    expect(a.assertThrows(() => { throw new Error('boom 42'); }, /boom/).status).toBe('PASSED');
    expect(a.assertThrows(() => 1).status).toBe('FAILED');
    expect(a.assertWithinTolerance(10.04, 10, 0.05).status).toBe('PASSED');
    expect(a.assertNoDuplicates([1, 2, 2]).status).toBe('FAILED');
    expect(a.assertGovernanceWithinLimit(501, 500).status).toBe('FAILED');
    expect(a.failed().length).toBeGreaterThan(0);
  });

  test('date assertions compare instants', () => {
    const a = A.create();
    expect(a.assertDateEqual('2027-03-10T10:00:00Z', new Date(Date.UTC(2027, 2, 10, 10))).status).toBe('PASSED');
    expect(a.assertDateBefore('2027-03-10T09:00:00Z', '2027-03-10T10:00:00Z').status).toBe('PASSED');
    expect(a.assertDateAfter('2027-03-10T09:00:00Z', '2027-03-10T10:00:00Z').status).toBe('FAILED');
  });

  test('overlap is not a failure when the model allows simultaneous capacity', () => {
    const a = A.create();
    const iv = [{ id: 'a', key: 'WC1', start: '2027-03-10T08:00:00Z', end: '2027-03-10T10:00:00Z' },
      { id: 'b', key: 'WC1', start: '2027-03-10T09:00:00Z', end: '2027-03-10T11:00:00Z' }];
    expect(a.assertNoOverlapping(iv, { simultaneousCapacity: { WC1: 2 } }).status).toBe('PASSED');
    expect(a.assertNoOverlapping(iv, { simultaneousCapacity: 1 }).status).toBe('FAILED');
    const back = [{ id: 'a', key: 'K', start: 0, end: 10 }, { id: 'b', key: 'K', start: 10, end: 20 }];
    expect(a.assertNoOverlapping(back, {}).status).toBe('PASSED');
  });

  test('dependencies and calendar assertions detect violations', () => {
    const a = A.create();
    const schedule = { p: { start: '2027-03-10T08:00:00Z', end: '2027-03-10T10:00:00Z' }, s: { start: '2027-03-10T09:00:00Z', end: '2027-03-10T11:00:00Z' } };
    expect(a.assertDependenciesRespected(schedule, [{ predecessor: 'p', successor: 's' }]).status).toBe('FAILED');
    schedule.s = { start: '2027-03-10T10:00:00Z', end: '2027-03-10T12:00:00Z' };
    expect(a.assertDependenciesRespected(schedule, [{ predecessor: 'p', successor: 's' }]).status).toBe('PASSED');
    const windows = [{ start: '2027-03-10T08:00:00Z', end: '2027-03-10T16:00:00Z' }];
    expect(a.assertCalendarRespected([{ id: 'x', start: '2027-03-10T15:00:00Z', end: '2027-03-10T17:00:00Z' }], windows).status).toBe('FAILED');
    expect(a.assertCalendarRespected([{ id: 'x', start: '2027-03-10T09:00:00Z', end: '2027-03-10T10:00:00Z' }], windows).status).toBe('PASSED');
    const arr = [[Date.UTC(2027, 2, 10, 8), Date.UTC(2027, 2, 10, 12)], [Date.UTC(2027, 2, 10, 13), Date.UTC(2027, 2, 10, 17)]];
    expect(a.assertCalendarRespected([{ id: 'y', start: '2027-03-10T11:00:00Z', end: '2027-03-10T14:00:00Z' }], arr).status).toBe('FAILED');
  });

  test('operation unchanged compares only the listed fields', () => {
    const a = A.create();
    expect(a.assertOperationUnchanged({ s: 1, e: 2, n: 'a' }, { s: 1, e: 2, n: 'b' }, ['s', 'e']).status).toBe('PASSED');
    expect(a.assertOperationUnchanged({ s: 1, e: 2 }, { s: 1, e: 3 }, ['s', 'e']).status).toBe('FAILED');
  });
});

describe('reporter', () => {
  test('passRate = passed / (passed + failed + errors) and null when nothing ran', () => {
    const res = [S.PASSED, S.PASSED, S.FAILED, S.ERROR, S.SKIPPED, S.BLOCKED, S.NOT_IMPLEMENTED, S.NOT_APPLICABLE].map((s, i) => ({ testId: 'T' + i, status: s }));
    const s = R.summarise(res);
    expect(s).toMatchObject({ total: 8, passed: 2, failed: 1, errors: 1, skipped: 1, blocked: 1, notImplemented: 1, notApplicable: 1, passRate: 50 });
    expect(R.summarise([{ status: S.SKIPPED }, { status: S.BLOCKED }]).passRate).toBeNull();
    expect(R.summarise([]).passRate).toBeNull();
  });

  test('execution status distinguishes failures, pending external results, timeouts and cancellation', () => {
    expect(R.executionStatus([{ status: S.PASSED }], {})).toBe('COMPLETED');
    expect(R.executionStatus([{ status: S.PASSED }, { status: S.ERROR }], {})).toBe('COMPLETED_WITH_FAILURES');
    expect(R.executionStatus([{ status: S.PASSED }], { pendingExternal: 2 })).toBe('WAITING_EXTERNAL_RUNNER');
    expect(R.executionStatus([], { stopReason: 'TIME_BUDGET' })).toBe('TIMEOUT');
    expect(R.executionStatus([], { stopReason: 'CANCELLED' })).toBe('CANCELLED');
    expect(R.executionStatus([], { fatal: true })).toBe('FAILED');
  });

  test('pagination clamps page and size', () => {
    const list = Array.from({ length: 7 }, (_, i) => i);
    expect(R.paginate(list, 2, 3)).toMatchObject({ page: 2, pageSize: 3, totalItems: 7, totalPages: 3, items: [3, 4, 5] });
    expect(R.paginate(list, 99, 3).page).toBe(3);
    expect(R.paginate(list, 1, 10000).pageSize).toBe(500);
  });

  test('coverage counts a feature only when a test references it, and keeps success separate', () => {
    const tests = [{ id: 'FCP-AAA-001', module: 'M', external: true, sourceRefs: [{ file: 'a.js', function: 'f' }] }];
    const cov = R.coverage(tests, { 'FCP-AAA-001': S.FAILED }, [
      { featureId: 'F1', module: 'M', sourceFile: 'a.js', functionName: 'f' },
      { featureId: 'F2', module: 'M', sourceFile: 'b.js', functionName: 'g' },
      { featureId: 'F3', module: 'M', sourceFile: 'c.js', functionName: 'h', coverageStatus: 'NOT_APPLICABLE' }]);
    expect(cov.features).toMatchObject({ total: 2, covered: 1, coveragePercent: 50 });
    expect(cov.modules[0]).toMatchObject({ tests: 1, implemented: 1, executed: 1, passing: 0 });
  });
});

describe('runner', () => {
  const ctxFactory = () => ({ assert: A.create() });
  function def(id, extra) {
    return Object.assign({ id, module: 'UNITTEST', name: id, priority: 'LOW', type: 'UNIT', executionContext: 'SHARED', readOnly: true,
      execute: () => 1, validate: (o, ctx) => { ctx.assert.assertEqual(o, 1); return {}; } }, extra || {});
  }
  function reg(defs) { return Registry.create([{ module: 'UNITTEST', tests: defs }], []); }

  test('a test without assertions is ERROR, never PASSED', () => {
    const r = reg([def('FCP-UNT-001', { validate: () => ({}) })]);
    const out = Runner.runTests({ tests: r.all(), mode: 'SIMULATION', environment: 'LOCAL', contextFactory: ctxFactory });
    expect(out.results[0].status).toBe(S.ERROR);
  });

  test('exceptions become ERROR with a sanitised error, teardown still runs', () => {
    let torn = false;
    const r = reg([def('FCP-UNT-002', { execute: () => { throw new Error('kaput'); }, teardown: () => { torn = true; } })]);
    const out = Runner.runTests({ tests: r.all(), mode: 'SIMULATION', environment: 'LOCAL', contextFactory: ctxFactory });
    expect(out.results[0]).toMatchObject({ status: S.ERROR, reason: 'Exception during execute.' });
    expect(out.results[0].error.message).toBe('kaput');
    expect(torn).toBe(true);
  });

  test('a failing dependency blocks its dependents', () => {
    const r = reg([def('FCP-UNT-003', { execute: () => 2 }), def('FCP-UNT-004', { dependencies: ['FCP-UNT-003'] })]);
    const out = Runner.runTests({ tests: r.orderByDependencies(r.all()), mode: 'SIMULATION', environment: 'LOCAL', contextFactory: ctxFactory });
    expect(out.results.map((x) => x.status)).toEqual([S.FAILED, S.BLOCKED]);
    expect(out.results[1].reason).toContain('FCP-UNT-003=FAILED');
  });

  test('mode gates: write tests are skipped outside SANDBOX_WRITE, sandbox-only tests are not applicable elsewhere', () => {
    const r = reg([def('FCP-UNT-005', { readOnly: false }), def('FCP-UNT-006', { readOnly: false, requiresSandbox: true })]);
    const ro = Runner.runTests({ tests: r.all(), mode: 'READ_ONLY', environment: 'SANDBOX', contextFactory: ctxFactory });
    expect(ro.results.map((x) => x.status)).toEqual([S.SKIPPED, S.SKIPPED]);
    const prod = Runner.runTests({ tests: r.all(), mode: 'SANDBOX_WRITE', environment: 'PRODUCTION', contextFactory: ctxFactory });
    expect(prod.results[1].status).toBe(S.NOT_APPLICABLE);
  });

  test('cancellation and governance reserve stop before the next test and report the remainder', () => {
    const r = reg([def('FCP-UNT-007'), def('FCP-UNT-008'), def('FCP-UNT-009')]);
    let n = 0;
    const out = Runner.runTests({ tests: r.all(), mode: 'SIMULATION', environment: 'LOCAL', contextFactory: ctxFactory, isCancelled: () => n++ >= 1 });
    expect(out.stopReason).toBe('CANCELLED');
    expect(out.results.length).toBe(1);
    expect(out.remaining).toEqual(['FCP-UNT-008', 'FCP-UNT-009']);
    const gov = Runner.runTests({ tests: r.all(), mode: 'SIMULATION', environment: 'LOCAL', contextFactory: ctxFactory,
      governance: { remaining: () => 120 }, reserveUnits: 100 });
    expect(gov.stopReason).toBe('GOVERNANCE_RESERVE');
    expect(gov.results.length).toBe(0);
  });

  test('external and unimplemented tests are reported as SKIPPED / NOT_IMPLEMENTED by the server runner', () => {
    const r = Registry.create([{ module: 'UNITTEST', tests: [def('FCP-UNT-010', { notImplemented: true, execute: undefined, validate: undefined })] }],
      [{ id: 'FCP-UNT-011', module: 'UNITTEST', name: 'ext', priority: 'LOW', type: 'INTEGRATION', executionContext: 'EXTERNAL_NODE' }]);
    const out = Runner.runTests({ tests: r.all(), mode: 'SIMULATION', environment: 'LOCAL', contextFactory: ctxFactory });
    expect(out.results.map((x) => x.status).sort()).toEqual([S.NOT_IMPLEMENTED, S.SKIPPED].sort());
  });
});

describe('registry', () => {
  test('duplicate or malformed ids are reported as problems', () => {
    const t = { module: 'UNITTEST', name: 'x', priority: 'LOW', type: 'UNIT', executionContext: 'SHARED', readOnly: true, execute() {}, validate() {} };
    const r = Registry.create([{ module: 'UNITTEST', tests: [Object.assign({ id: 'FCP-UNT-001' }, t), Object.assign({ id: 'FCP-UNT-001' }, t), Object.assign({ id: 'bad id' }, t)] }], []);
    const problems = r.problems().map((p) => JSON.stringify(p)).join('\n');
    expect(problems).toMatch(/FCP-UNT-001/);
    expect(problems).toMatch(/bad id/);
  });

  test('the real registry has no problems and unique ids', () => {
    const r = Registry.create(fw.suiteIndex.suites, fw.externalCatalog.tests);
    expect(r.problems()).toEqual([]);
    const ids = r.all().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('baseline comparison', () => {
  const snap = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.assign({ module: 'M', durationMs: 100, governanceUsed: 10 }, typeof v === 'string' ? { status: v } : v)]));

  test('classifies every transition', () => {
    const base = snap({ A: 'PASSED', B: 'FAILED', C: 'FAILED', D: 'PASSED', E: 'PASSED', G: 'PASSED', H: 'PASSED' });
    const cur = snap({ A: 'FAILED', B: 'FAILED', C: 'PASSED', D: 'PASSED', E: 'SKIPPED', F: 'PASSED', H: { status: 'PASSED', durationMs: 400 } });
    const cmp = B.compare(base, cur, { registeredIds: ['A', 'B', 'C', 'D', 'E', 'F', 'H'] });
    const cls = Object.fromEntries(cmp.items.map((i) => [i.testId, i.classifications]));
    expect(cls).toEqual({ A: ['NEW_FAILURE'], B: ['EXISTING_FAILURE'], C: ['FIXED'], D: ['UNCHANGED'], E: ['COVERAGE_REGRESSION'],
      F: ['NEW_TEST'], G: ['REMOVED_TEST'], H: ['PERFORMANCE_REGRESSION'] });
    expect(cmp.regressions.sort()).toEqual(['A', 'E', 'H']);
  });

  test('a failure in the baseline stays a failure (never becomes expected)', () => {
    const cmp = B.compare(snap({ A: 'FAILED' }), snap({ A: 'FAILED' }), {});
    expect(cmp.items[0].classifications).toEqual(['EXISTING_FAILURE']);
    expect(cmp.totals.UNCHANGED).toBe(0);
  });
});

describe('security', () => {
  const cfg = (o) => Object.assign({ allowedRoles: [], writeRoles: ['1001'], allowWrite: true, allowProduction: false, settings: { maxRequestBytes: 1000 } }, o || {});
  const admin = { user: { id: 7, role: 3, roleId: 'administrator' }, environment: 'SANDBOX' };
  const auth = (method, params, facts, c, size) => Sec.authorize({ method, action: params.action, params, bodySize: size || 10 }, facts || admin, c || cfg());

  test('only allow-listed actions per method', () => {
    expect(auth('GET', { action: 'health' }).ok).toBe(true);
    expect(auth('GET', { action: 'runAll' }).error.code).toBe('ACTION_NOT_ALLOWED');
    expect(auth('POST', { action: 'eval' }).error.code).toBe('ACTION_NOT_ALLOWED');
    expect(auth('POST', { action: '__proto__' }).error.code).toBe('ACTION_NOT_ALLOWED');
  });

  test('parameters are validated and unknown parameters rejected', () => {
    expect(auth('GET', { action: 'getTest', testId: 'FCP-OPT-001' }).ok).toBe(true);
    expect(auth('GET', { action: 'getTest', testId: "x'; drop" }).error.code).toBe('INVALID_PARAMETER');
    expect(auth('GET', { action: 'getTest' }).error.code).toBe('MISSING_PARAMETER');
    expect(auth('GET', { action: 'listTests', sql: 'select 1' }).error.code).toBe('INVALID_PARAMETER');
    expect(auth('POST', { action: 'runAll', mode: 'GOD' }).error.code).toBe('INVALID_PARAMETER');
    expect(auth('POST', { action: 'runAll' }, admin, cfg(), 5000).error.code).toBe('REQUEST_TOO_LARGE');
  });

  test('roles: default allows administrator only; configured list is enforced', () => {
    const clerk = { user: { id: 9, role: 1001, roleId: 'customrole_clerk' }, environment: 'SANDBOX' };
    expect(auth('GET', { action: 'health' }, clerk).error.code).toBe('ROLE_NOT_AUTHORIZED');
    expect(auth('GET', { action: 'health' }, clerk, cfg({ allowedRoles: ['customrole_clerk'] })).ok).toBe(true);
  });

  test('a request flag alone never enables writes', () => {
    const write = { action: 'runAll', mode: 'SANDBOX_WRITE', confirmWrite: true, writeReason: 'Sandbox regression run' };
    expect(auth('POST', write, admin, cfg({ allowWrite: false })).error.code).toBe('WRITE_DISABLED');
    expect(auth('POST', write, admin, cfg({ writeRoles: [] })).error.code).toBe('WRITE_ROLE_NOT_AUTHORIZED');
    expect(auth('POST', write, admin, cfg({ writeRoles: ['3'] })).ok).toBe(true);
    expect(auth('POST', Object.assign({}, write, { confirmWrite: false }), admin, cfg({ writeRoles: ['3'] })).error.code).toBe('WRITE_NOT_CONFIRMED');
    expect(auth('POST', { action: 'cleanupTestData' }, admin, cfg({ writeRoles: ['3'] })).error.code).toBe('WRITE_NOT_CONFIRMED');
  });

  test('production: disabled unless allowed, and then read-only', () => {
    const prod = { user: admin.user, environment: 'PRODUCTION' };
    expect(auth('GET', { action: 'health' }, prod).error.code).toBe('PRODUCTION_DISABLED');
    const on = cfg({ allowProduction: true, writeRoles: ['3'] });
    expect(auth('POST', { action: 'runDataIntegrity' }, prod, on).ok).toBe(true);
    expect(auth('POST', { action: 'runAll', mode: 'SANDBOX_WRITE', confirmWrite: true, writeReason: 'try to write in prod' }, prod, on).error.code).toBe('PRODUCTION_READ_ONLY');
    expect(auth('POST', { action: 'runAll', mode: 'E2E' }, prod, on).error.code).toBe('PRODUCTION_READ_ONLY');
    expect(auth('POST', { action: 'approveBaseline', executionId: 'FCP-TEST-20270101-000000-ABCD', note: 'approve' }, prod, on).error.code).toBe('PRODUCTION_READ_ONLY');
  });

  test('error sanitisation removes secrets and e-mail addresses', () => {
    const m = Sec.sanitiseMessage('failed oauth_token=abc123 secret: s3cr3t for someone@example.com');
    expect(m).not.toMatch(/abc123|s3cr3t|someone@example.com/);
    expect(m).toMatch(/\[redacted\]/);
    expect(m).toMatch(/\[email\]/);
  });
});
