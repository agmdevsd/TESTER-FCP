/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * TOOL_ASSIGNMENT suite (read-only, live data).
 *
 * The planner's Tool Assignment list (client/js/modals.js
 * refreshModalToolAssignments) depends on the configurations mounted on each
 * machine: field custrecord_sd_res_machine_profiles of customrecord_sd_res_machine,
 * which points to customrecord_sd_res_machine_profile records. The planner
 * receives them through the read-only Suitelet action get_resources
 * (sd_dfcp_sl_planner.js getResources) as machines[].profileIds / profileNames.
 *
 * These tests check the server side of that chain:
 *  - FCP-TOOL-010: mounted configurations point to existing, active records;
 *  - FCP-TOOL-011: get_resources hands the planner exactly the mounted ids;
 *  - FCP-TOOL-012: optional probes from settings.toolAssignmentProbes
 *    ([{ machineId, configId }]) for a known machine/configuration pair.
 *
 * The browser-side behaviour (which tools the modal lists) is tested in Jest
 * against the real planner bundle (FCP-TOOL-001..006).
 *
 * REQUIRES_VALIDATION: the "Machine Types" field of the configuration record is
 * not read anywhere in the FCP code, so its id is unknown and machine type
 * compatibility is not checked here.
 */
define([], function () {
    var MODULE = 'TOOL_ASSIGNMENT';
    var SL = 'sd_dfcp_sl_planner.js';
    var MACHINE = 'customrecord_sd_res_machine';
    var CONFIG = 'customrecord_sd_res_machine_profile';
    var F_PROFILES = 'custrecord_sd_res_machine_profiles';
    var LIVE_MODES = ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'];

    function splitIds(raw) {
        return raw ? String(raw).split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [];
    }

    /** Active machines with their mounted configuration ids, read directly from the records (independent of the planner). */
    function loadMachines(ctx) {
        return ctx.fcp.searchAll({ type: MACHINE, filters: [['isinactive', 'is', 'F']], columns: ['name', F_PROFILES] }, function (r) {
            return { id: String(r.id), name: r.getValue('name'), profileIds: splitIds(r.getValue(F_PROFILES)) };
        });
    }

    function activeConfigs(ctx, ids) {
        var active = {};
        if (!ids.length) return active;
        ctx.fcp.searchAll({ type: CONFIG, filters: [['internalid', 'anyof', ids], 'AND', ['isinactive', 'is', 'F']], columns: ['name'] }, function (r) {
            active[String(r.id)] = r.getValue('name') || String(r.id);
            return null;
        }, ids.length);
        return active;
    }

    function callResources(ctx) {
        try {
            return ctx.fcp.plannerRequest('get_resources', {});
        } catch (e) {
            if (e.name === 'DFCPT_API_UNAVAILABLE') return { blocked: e.message };
            throw e;
        }
    }

    function sameSet(a, b) {
        var x = a.slice().sort(), y = b.slice().sort();
        return x.length === y.length && x.every(function (v, i) { return v === y[i]; });
    }

    var tests = [
        {
            id: 'FCP-TOOL-010', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Mounted machine configurations exist and are active',
            description: 'Every configuration listed in Available Configurations (custrecord_sd_res_machine_profiles) of an active machine must be an active customrecord_sd_res_machine_profile. A missing or inactive one cannot be offered or assigned in the planner.',
            sourceRefs: [{ file: SL, function: 'getResources' }],
            businessRules: ['BR-TOOL-003'],
            estimatedUnits: 60,
            execute: function (ctx) {
                var res = loadMachines(ctx);
                var ids = [];
                res.rows.forEach(function (m) { m.profileIds.forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); }); });
                return { res: res, ids: ids, active: activeConfigs(ctx, ids) };
            },
            validate: function (out, ctx) {
                var mounted = out.res.rows.filter(function (m) { return m.profileIds.length; });
                if (!mounted.length) return { status: 'NOT_APPLICABLE', reason: 'No active machine has mounted configurations.' };
                var bad = [];
                mounted.forEach(function (m) {
                    m.profileIds.forEach(function (id) { if (!out.active[id]) bad.push({ recordType: MACHINE, id: m.id, machine: m.name, configId: id }); });
                });
                ctx.assert.check('mountedConfigsActive', bad.length === 0, 0, bad.length, 'Mounted configurations that are missing or inactive', { invalid: bad.slice(0, 25) });
                return { actual: { machinesWithConfigs: mounted.length, configurations: out.ids.length, invalid: bad.length, truncated: out.res.truncated }, evidence: bad.slice(0, 25) };
            }
        },
        {
            id: 'FCP-TOOL-011', module: MODULE, priority: 'HIGH', type: ['INTEGRATION', 'REGRESSION'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'get_resources gives the planner the configurations mounted on each machine',
            description: 'Calls the read-only planner action get_resources, as client/js/api.js does, and compares machines[].profileIds with the mounted configurations read directly from each machine record. profileNames must have one name per id.',
            sourceRefs: [{ file: SL, function: 'getResources' }, { file: 'client/js/utils.js', function: 'getMachineProfileIds' }],
            businessRules: ['BR-TOOL-001', 'BR-TOOL-003'],
            estimatedUnits: 80,
            execute: function (ctx) { return { records: loadMachines(ctx), planner: callResources(ctx) }; },
            validate: function (out, ctx) {
                var p = out.planner;
                if (p.blocked) return { status: 'BLOCKED', reason: p.blocked };
                ctx.assert.assertEqual(p.code, 200, 'HTTP 200');
                if (!p.json) return { actual: { bytes: p.bytes } };
                ctx.assert.assertTrue(p.json.success === true, 'success flag', { error: p.json.error });
                var byId = {};
                (p.json.machines || []).forEach(function (m) { byId[String(m.id)] = m; });
                var mounted = out.records.rows.filter(function (m) { return m.profileIds.length; });
                if (!mounted.length) return { status: 'NOT_APPLICABLE', reason: 'No active machine has mounted configurations.' };
                var bad = [];
                mounted.forEach(function (m) {
                    var pm = byId[m.id];
                    var got = pm ? (pm.profileIds || []).map(String) : null;
                    var names = pm ? (pm.profileNames || []) : [];
                    if (!pm || !sameSet(got, m.profileIds) || names.length !== got.length) {
                        bad.push({ recordType: MACHINE, id: m.id, machine: m.name, expected: m.profileIds, received: got, receivedNames: names });
                    }
                });
                ctx.assert.check('plannerReceivesMountedConfigs', bad.length === 0, 0, bad.length, 'Machines whose mounted configurations differ in get_resources', { invalid: bad.slice(0, 25) });
                return { actual: { machinesWithConfigs: mounted.length, mismatched: bad.length, ms: p.ms, bytes: p.bytes }, evidence: bad.slice(0, 25) };
            }
        },
        {
            id: 'FCP-TOOL-012', module: MODULE, priority: 'HIGH', type: ['INTEGRATION', 'REGRESSION'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Configured machine/configuration probes are mounted and reach the planner',
            description: 'For each { machineId, configId } in settings.toolAssignmentProbes (for example the UAT Test Machine with Test Config), the machine must be active, have the configuration mounted, and get_resources must list it in that machine\'s profileIds.',
            sourceRefs: [{ file: SL, function: 'getResources' }],
            businessRules: ['BR-TOOL-001'],
            estimatedUnits: 80,
            execute: function (ctx) {
                var probes = (ctx.config.settings.toolAssignmentProbes || []).filter(function (x) { return x && x.machineId && x.configId; });
                if (!probes.length) return { probes: probes };
                return { probes: probes, records: loadMachines(ctx), planner: callResources(ctx) };
            },
            validate: function (out, ctx) {
                if (!out.probes.length) return { status: 'NOT_APPLICABLE', reason: 'settings.toolAssignmentProbes is empty.' };
                if (out.planner.blocked) return { status: 'BLOCKED', reason: out.planner.blocked };
                var recById = {};
                out.records.rows.forEach(function (m) { recById[m.id] = m; });
                var plannerById = {};
                ((out.planner.json && out.planner.json.machines) || []).forEach(function (m) { plannerById[String(m.id)] = m; });
                var results = out.probes.map(function (pr) {
                    var mid = String(pr.machineId), cid = String(pr.configId);
                    var rec = recById[mid], pm = plannerById[mid];
                    var r = { machineId: mid, configId: cid, machineActive: !!rec, mountedOnRecord: !!(rec && rec.profileIds.indexOf(cid) !== -1),
                        inPlannerResources: !!(pm && (pm.profileIds || []).map(String).indexOf(cid) !== -1) };
                    ctx.assert.check('probe ' + mid + '/' + cid, r.machineActive && r.mountedOnRecord && r.inPlannerResources, true, r,
                        'Machine ' + mid + ' must be active, have configuration ' + cid + ' mounted, and get_resources must include it');
                    return r;
                });
                return { actual: { probes: results }, evidence: results.map(function (r) { return { recordType: MACHINE, id: r.machineId, configId: r.configId }; }) };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
