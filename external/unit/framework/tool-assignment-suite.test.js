'use strict';

/**
 * TOOL_ASSIGNMENT server suite (FCP-TOOL-010..012) run through the real
 * RESTlet controller on the in-memory NetSuite stand-in. Checks that each
 * test's logic detects the faults it is meant to detect and passes on
 * consistent data. The live behaviour still needs a Sandbox run.
 */
const { loadController } = require('../helpers/controller');

const MACHINE = 'customrecord_sd_res_machine';
const CONFIG = 'customrecord_sd_res_machine_profile';

function setup({ machines, configs, plannerMachines, probes }) {
  const settings = probes ? { toolAssignmentProbes: probes } : {};
  const env = loadController({
    params: { settings: JSON.stringify(settings) },
    suitelet: (action) => (action === 'get_resources' ? { json: { success: true, machines: plannerMachines || [] } } : { code: 404, json: {} })
  });
  const ids = {};
  (configs || []).forEach((c) => { ids[c.key] = String(env.fake.insert(CONFIG, { name: c.name, isinactive: c.inactive ? 'T' : 'F' })); });
  const mids = {};
  (machines || []).forEach((m) => {
    mids[m.key] = String(env.fake.insert(MACHINE, { name: m.name, isinactive: 'F', custrecord_sd_res_machine_profiles: m.configs.map((k) => ids[k] || k).join(',') }));
  });
  return Object.assign(env, { ids, mids });
}

function run(env, testId) {
  const out = env.ctrl.post({ action: 'runTest', testId, mode: 'READ_ONLY', compact: false });
  expect(out.success).toBe(true);
  return out.results.items.find((r) => r.testId === testId);
}

describe('TOOL_ASSIGNMENT server suite', () => {
  test('suite logic TOOL-010: passes when mounted configurations are active and fails on an inactive or missing one', () => {
    const ok = setup({ configs: [{ key: 'A', name: 'Test Config' }], machines: [{ key: 'M', name: 'UAT Test Machine', configs: ['A'] }] });
    expect(run(ok, 'FCP-TOOL-010').status).toBe('PASSED');

    const bad = setup({ configs: [{ key: 'A', name: 'Test Config' }, { key: 'B', name: 'Old', inactive: true }],
      machines: [{ key: 'M', name: 'UAT Test Machine', configs: ['A', 'B', '99999'] }] });
    const r = run(bad, 'FCP-TOOL-010');
    expect(r.status).toBe('FAILED');
    expect(r.evidence.map((e) => e.configId).sort()).toEqual([bad.ids.B, '99999'].sort());
  });

  test('suite logic TOOL-010: is NOT_APPLICABLE when no machine has mounted configurations', () => {
    const env = setup({ machines: [{ key: 'M', name: 'Bare', configs: [] }] });
    expect(run(env, 'FCP-TOOL-010').status).toBe('NOT_APPLICABLE');
  });

  test('suite logic TOOL-011: compares get_resources profileIds with the machine records', () => {
    const base = { configs: [{ key: 'A', name: 'Test Config' }], machines: [{ key: 'M', name: 'UAT Test Machine', configs: ['A'] }] };
    const probe = setup(base);
    const good = setup(Object.assign({}, base, { plannerMachines: [{ id: probe.mids.M, profileIds: [probe.ids.A], profileNames: ['Test Config'] }] }));
    expect(run(good, 'FCP-TOOL-011').status).toBe('PASSED');

    const missing = setup(Object.assign({}, base, { plannerMachines: [{ id: probe.mids.M, profileIds: [], profileNames: [] }] }));
    const r = run(missing, 'FCP-TOOL-011');
    expect(r.status).toBe('FAILED');
    expect(r.evidence[0]).toMatchObject({ id: probe.mids.M, expected: [probe.ids.A], received: [] });
  });

  test('suite logic TOOL-012: checks configured probes and is NOT_APPLICABLE without them', () => {
    expect(run(setup({ machines: [] }), 'FCP-TOOL-012').status).toBe('NOT_APPLICABLE');

    const base = { configs: [{ key: 'A', name: 'Test Config' }], machines: [{ key: 'M', name: 'UAT Test Machine', configs: ['A'] }] };
    const ids = setup(base);
    const probes = [{ machineId: ids.mids.M, configId: ids.ids.A }];
    const pass = setup(Object.assign({}, base, { probes, plannerMachines: [{ id: ids.mids.M, profileIds: [ids.ids.A], profileNames: ['Test Config'] }] }));
    expect(run(pass, 'FCP-TOOL-012').status).toBe('PASSED');

    const fail = setup(Object.assign({}, base, { probes: [{ machineId: ids.mids.M, configId: '424242' }], plannerMachines: [{ id: ids.mids.M, profileIds: [ids.ids.A] }] }));
    const r = run(fail, 'FCP-TOOL-012');
    expect(r.status).toBe('FAILED');
    expect(r.actual.probes[0]).toMatchObject({ machineActive: true, mountedOnRecord: false, inPlannerResources: false });
  });
});

describe('Permission errors', () => {
  test('a search denied by role permissions is BLOCKED and names the role, not ERROR', () => {
    const env = loadController({ denySearchTypes: [MACHINE] });
    const r = run(env, 'FCP-TOOL-010');
    expect(r.status).toBe('BLOCKED');
    expect(r.reason).toMatch(/^Missing NetSuite permission for role administrator \(internal id 3\) during execute: Permission Violation/);
    expect(r.blockedBy).toEqual({ type: 'PERMISSION', role: '3', roleId: 'administrator', phase: 'execute', code: 'INSUFFICIENT_PERMISSION' });
  });
});
