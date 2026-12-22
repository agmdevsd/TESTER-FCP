'use strict';

/**
 * Tool Assignment in the task details modal (client/js/modals.js
 * refreshModalToolAssignments), run on the REAL planner bundle.
 *
 * Origin: UAT defect. Machine "UAT Test Machine" (type Cutter) has the
 * configuration "Test Config" in Available Configurations
 * (custrecord_sd_res_machine_profiles). With that machine selected under
 * Machine Assignment, Tool Assignment shows "No tools mounted on the selected
 * machine(s)". Expected: Tool Assignment lists the tooling mounted on the
 * selected machine(s), including Test Config (BR-TOOL-001).
 *
 * Oracle: the expected tools are the configurations mounted on the selected
 * machines, taken straight from the fixture below. No planner function is
 * used to compute them.
 */
const { loadPlanner } = require('../../lib/planner-harness');

const NO_TOOLS_MOUNTED = 'No tools mounted on the selected machine(s)';
const NO_COMPATIBLE = 'No compatible tools';

const UAT_MACHINE = { id: '11', name: 'UAT Test Machine', machineTypeId: '3', machineTypeText: 'Cutter', profileIds: ['501'], profileNames: ['Test Config'] };
const SECOND_MACHINE = { id: '12', name: 'Cutter 2', machineTypeId: '3', machineTypeText: 'Cutter', profileIds: ['503'], profileNames: ['Blade Set B'] };
// Task WO-WO19 - 63 on ASSY. The routing context makes the planner read only this step's requirements.
const TASK = { id: 'T63', workOrderId: '19', workOrderNumber: 'WO19', sequenceNumber: '63', routingId: 'R1', workCenterId: 'ASSY' };

/**
 * Loads the planner, installs machines and routing requirements, selects
 * machines in the modal and runs refreshModalToolAssignments.
 * @returns {{ options: Array<{value:string,text:string,disabled:boolean,selected:boolean}>, errors: Array }}
 */
function toolOptions({ machines, requirements = [], selectedMachines, task = TASK, previouslySelectedTools = [] }) {
  const errors = [];
  const h = loadPlanner({ timezone: 'UTC', quiet: true, autoElements: true, onConsoleError: (a) => errors.push(a) });
  h.run('allResources.machines = ' + JSON.stringify(machines));
  h.run('constraintCache.requirements = ' + JSON.stringify(requirements));
  h.setElement('modalMachineAssignments', { options: selectedMachines.map((value) => ({ value, selected: true })) });
  const toolSelect = h.setElement('modalToolAssignments', { options: previouslySelectedTools.map((value) => ({ value, selected: true })) });
  h.ctx.__task = task;
  h.run('refreshModalToolAssignments(__task)');
  delete h.ctx.__task;
  return {
    options: toolSelect.children.map((o) => ({ value: String(o.value), text: o.textContent, disabled: !!o.disabled, selected: !!o.selected })),
    errors
  };
}

/** Configurations mounted on the given machines, in fixture order, without duplicates (the oracle). */
function mountedOn(machines, ids) {
  const out = [];
  machines.filter((m) => ids.includes(m.id)).forEach((m) => m.profileIds.forEach((cid, i) => {
    if (!out.some((t) => t.value === cid)) out.push({ value: cid, text: m.profileNames[i] });
  }));
  return out;
}

const selectable = (options) => options.filter((o) => !o.disabled).map((o) => ({ value: o.value, text: o.text }));

describe('Tool assignment', () => {
  test('FCP-TOOL-001 tools mounted on the selected machine are listed when the routing step names no tool (UAT defect: Test Config on UAT Test Machine)', () => {
    const r = toolOptions({ machines: [UAT_MACHINE], selectedMachines: ['11'] });
    expect(r.errors).toEqual([]);
    expect(r.options.map((o) => o.text)).not.toContain(NO_TOOLS_MOUNTED);
    expect(selectable(r.options)).toEqual(mountedOn([UAT_MACHINE], ['11']));
  });

  test('FCP-TOOL-002 a routing tool requirement that is mounted on the selected machine is listed', () => {
    const r = toolOptions({
      machines: [UAT_MACHINE], selectedMachines: ['11'],
      requirements: [{ id: 'RQ1', routingId: 'R1', routingStep: 63, configId: '501', configName: 'Test Config' }]
    });
    expect(r.errors).toEqual([]);
    expect(selectable(r.options)).toEqual([{ value: '501', text: 'Test Config' }]);
  });

  test('FCP-TOOL-003 mounted tools are listed and an unmounted routing tool is not offered', () => {
    const r = toolOptions({
      machines: [UAT_MACHINE], selectedMachines: ['11'],
      requirements: [{ id: 'RQ2', routingId: 'R1', routingStep: 63, configId: '502', configName: 'Fixture X' }]
    });
    expect(r.errors).toEqual([]);
    const values = selectable(r.options).map((o) => o.value);
    expect(values).toContain('501');
    expect(values).not.toContain('502');
  });

  test('FCP-TOOL-004 with several machines selected the list is the union of their mounted tools without duplicates', () => {
    const machines = [UAT_MACHINE, Object.assign({}, SECOND_MACHINE, { profileIds: ['503', '501'], profileNames: ['Blade Set B', 'Test Config'] })];
    const r = toolOptions({ machines, selectedMachines: ['11', '12'] });
    expect(r.errors).toEqual([]);
    const got = selectable(r.options);
    expect(got.map((o) => o.value).sort()).toEqual(mountedOn(machines, ['11', '12']).map((o) => o.value).sort());
    expect(new Set(got.map((o) => o.value)).size).toBe(got.length);
  });

  test('FCP-TOOL-005 a tool already assigned to the task stays selected while it is mounted on the selected machine', () => {
    const task = Object.assign({}, TASK, { assignedToolId: '501', assignedToolText: 'Test Config' });
    const r = toolOptions({ machines: [UAT_MACHINE], selectedMachines: ['11'], task, previouslySelectedTools: ['501'] });
    expect(r.errors).toEqual([]);
    const opt = r.options.find((o) => o.value === '501');
    expect(opt).toBeDefined();
    expect(opt.selected).toBe(true);
  });

  test('FCP-TOOL-006 without a selected machine and no routing tools the list shows the no-compatible-tools placeholder', () => {
    const r = toolOptions({ machines: [UAT_MACHINE], selectedMachines: [] });
    expect(r.errors).toEqual([]);
    expect(r.options).toEqual([{ value: '', text: NO_COMPATIBLE, disabled: true, selected: false }]);
  });
});
