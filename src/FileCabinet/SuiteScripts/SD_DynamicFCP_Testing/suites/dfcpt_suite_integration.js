/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * INTEGRATION suite: calls the real planner Suitelet (sd_dfcp_sl_planner.js)
 * with read-only actions through N/https.requestSuitelet, the way the planner
 * page does, and checks the response contract the browser code depends on.
 *
 * REQUIRES_VALIDATION: N/https.requestSuitelet must be available in the
 * account's NetSuite version, and the Suitelet deployment must allow the role
 * that runs the RESTlet. When the API is missing the tests report BLOCKED.
 */
define([], function () {
    var MODULE = 'INTEGRATION';
    var SL = 'sd_dfcp_sl_planner.js';
    var LIVE_MODES = ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'];

    /** Task fields read by the planner bundle (views.js, scheduling.js, filters.js); names from getPlanningData. */
    var REQUIRED_TASK_KEYS = ['id', 'workOrderId', 'workCenterId', 'sequenceNumber', 'manufacturingTaskId', 'setupTime', 'runTime',
        'startDate', 'endDate', 'statusId', 'predecessorId', 'isDowntime', 'isLocked', 'priority', 'locationId'];
    var REQUIRED_WC_KEYS = ['id', 'name', 'machineResources', 'laborResources', 'effectiveResources', 'dailyHours', 'startAtHour', 'capacity', 'workDays'];

    function call(ctx, action, params) {
        try {
            return ctx.fcp.plannerRequest(action, params || {});
        } catch (e) {
            if (e.name === 'DFCPT_API_UNAVAILABLE') return { blocked: e.message };
            throw e;
        }
    }

    function isoDay(offsetDays) {
        return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
    }

    function blockedOrBad(res) {
        if (res.blocked) return { status: 'BLOCKED', reason: res.blocked };
        return null;
    }

    function missingKeys(obj, keys) { return keys.filter(function (k) { return !Object.prototype.hasOwnProperty.call(obj, k); }); }

    var tests = [
        {
            id: 'FCP-INT-001', module: MODULE, priority: 'CRITICAL', type: ['INTEGRATION', 'SMOKE', 'BUSINESS_RULE'], tags: ['smoke'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'get_work_centers contract and capacity = min(machine, labor) x daily hours',
            sourceRefs: [{ file: SL, function: 'getActiveWorkCenters' }],
            businessRules: ['BR-CAP-001'],
            estimatedUnits: 40,
            execute: function (ctx) { return call(ctx, 'get_work_centers'); },
            validate: function (res, ctx) {
                var b = blockedOrBad(res); if (b) return b;
                ctx.assert.assertEqual(res.code, 200, 'HTTP 200');
                ctx.assert.assertNotNull(res.json, 'JSON body');
                if (!res.json) return { actual: { bytes: res.bytes } };
                ctx.assert.assertTrue(res.json.success === true, 'success flag', { error: res.json.error });
                var wcs = res.json.workCenters || [];
                if (!wcs.length) return { status: 'NOT_APPLICABLE', reason: 'No active manufacturing work centers.' };
                var bad = [];
                wcs.forEach(function (wc) {
                    var miss = missingKeys(wc, REQUIRED_WC_KEYS);
                    var eff = Math.min(Number(wc.machineResources), Number(wc.laborResources));
                    var capOk = Math.abs(Number(wc.capacity) - eff * Number(wc.dailyHours)) < 1e-6;
                    if (miss.length || eff !== Number(wc.effectiveResources) || !capOk || !(Number(wc.dailyHours) >= 0 && Number(wc.dailyHours) <= 24)) {
                        bad.push({ id: wc.id, missingKeys: miss, effectiveResources: wc.effectiveResources, expectedEffective: eff, capacity: wc.capacity, dailyHours: wc.dailyHours });
                    }
                });
                ctx.assert.check('workCenterContract', bad.length === 0, 0, bad.length, 'Work centers breaking the contract or the capacity rule', { invalid: bad.slice(0, 20) });
                ctx.metrics.value('workCenters', wcs.length);
                return { actual: { workCenters: wcs.length, invalid: bad.length, ms: res.ms, bytes: res.bytes } };
            }
        },
        {
            id: 'FCP-INT-002', module: MODULE, priority: 'CRITICAL', type: ['INTEGRATION', 'SMOKE', 'PERFORMANCE'], tags: ['smoke'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'get_planning_data contract for the next 30 days',
            description: 'Calls get_planning_data with startDate/endDate (today-7 .. today+30) like loadOperationTasks() in client/js/api.js. Checks success, the task fields the planner reads, unique ids, non-negative setup/run minutes and downtime flags. Response time and size are recorded.',
            sourceRefs: [{ file: SL, function: 'getPlanningData' }, { file: 'client/js/api.js', function: 'loadOperationTasks' }],
            businessRules: ['BR-PLN-008'],
            estimatedUnits: 60,
            execute: function (ctx) { return call(ctx, 'get_planning_data', { startDate: isoDay(-7), endDate: isoDay(30), filters: '{}' }); },
            validate: function (res, ctx) {
                var b = blockedOrBad(res); if (b) return b;
                ctx.assert.assertEqual(res.code, 200, 'HTTP 200');
                if (!res.json) { ctx.assert.assertNotNull(res.json, 'JSON body'); return { actual: { bytes: res.bytes } }; }
                ctx.assert.assertTrue(res.json.success === true, 'success flag', { error: res.json.error });
                var tasks = res.json.operationTasks || [];
                ctx.assert.assertTrue(Array.isArray(res.json.operationTasks), 'operationTasks is an array');
                ['calendarsById', 'workOrders', 'locations'].forEach(function (k) { ctx.assert.assertDefined(res.json[k], 'Response has ' + k); });
                if (!tasks.length) return { status: 'NOT_APPLICABLE', reason: 'No planning tasks in the window.', actual: { ms: res.ms, bytes: res.bytes } };
                var missing = {}, negative = [], badDowntime = [];
                tasks.forEach(function (t) {
                    missingKeys(t, REQUIRED_TASK_KEYS).forEach(function (k) { missing[k] = (missing[k] || 0) + 1; });
                    if (Number(t.setupTime) < 0 || Number(t.runTime) < 0) negative.push(t.id);
                    if (t.isDowntime && t.workOrderId) badDowntime.push(t.id);
                });
                ctx.assert.check('taskFieldsPresent', Object.keys(missing).length === 0, {}, missing, 'Task fields missing from the DTO (count of tasks)');
                ctx.assert.assertNoDuplicates(tasks.map(function (t) { return String(t.id); }), 'Task ids are unique');
                ctx.assert.assertArrayLength(negative, 0, 'No negative setup/run time');
                ctx.assert.assertArrayLength(badDowntime, 0, 'Downtime tasks have no work order');
                var limit = (ctx.config.settings.performance.endpointLimitsMs || {}).get_planning_data;
                if (limit) ctx.assert.assertLessThanOrEqual(res.ms, limit, 'get_planning_data responds within ' + limit + ' ms');
                ctx.metrics.value('tasks', tasks.length);
                return { actual: { tasks: tasks.length, ms: res.ms, bytes: res.bytes } };
            }
        },
        {
            id: 'FCP-INT-003', module: MODULE, priority: 'HIGH', type: ['INTEGRATION', 'BUSINESS_RULE'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Active filter definitions target task attributes present in planning data',
            description: 'getFilteredTasks() (client/js/filters.js) compares task[def.taskAttr]. A definition whose taskAttr is missing from every task can never match, so the planner shows nothing when it is used.',
            sourceRefs: [{ file: SL, function: 'getFilterDefinitionsAction' }, { file: 'client/js/filters.js', function: 'getFilteredTasks' }],
            businessRules: ['BR-FLT-001'],
            estimatedUnits: 80,
            execute: function (ctx) {
                var defs = call(ctx, 'get_filter_definitions');
                if (defs.blocked) return defs;
                return { defs: defs, data: call(ctx, 'get_planning_data', { startDate: isoDay(-7), endDate: isoDay(30), filters: '{}' }) };
            },
            validate: function (out, ctx) {
                var b = blockedOrBad(out); if (b) return b;
                var defs = (out.defs.json && out.defs.json.filterDefinitions) || [];
                var tasks = (out.data.json && out.data.json.operationTasks) || [];
                ctx.assert.assertTrue(out.defs.json && out.defs.json.success === true, 'get_filter_definitions success');
                var active = defs.filter(function (d) { return d.active !== false && d.taskAttr; });
                if (!active.length || !tasks.length) return { status: 'NOT_APPLICABLE', reason: 'No active filter definitions or no tasks in the window.' };
                var unmatched = active.filter(function (d) {
                    return !tasks.some(function (t) { return Object.prototype.hasOwnProperty.call(t, d.taskAttr); });
                }).map(function (d) { return { id: d.id, label: d.label, taskAttr: d.taskAttr }; });
                ctx.assert.check('filterAttributesPresent', unmatched.length === 0, 0, unmatched.length, 'Active filters whose taskAttr is not on any task', { unmatched: unmatched });
                return { actual: { activeFilters: active.length, tasks: tasks.length, unmatched: unmatched } };
            }
        },
        {
            id: 'FCP-INT-004', module: MODULE, priority: 'MEDIUM', type: ['INTEGRATION', 'DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Planning tasks reference work centers returned by get_work_centers',
            description: 'Rows of the planner grid are built from get_work_centers; a task on a work center that is not in that list is not rendered on any row.',
            sourceRefs: [{ file: SL, function: 'getActiveWorkCenters' }, { file: SL, function: 'getPlanningData' }],
            businessRules: ['BR-CAP-001'],
            estimatedUnits: 90,
            execute: function (ctx) {
                var wcs = call(ctx, 'get_work_centers');
                if (wcs.blocked) return wcs;
                return { wcs: wcs, data: call(ctx, 'get_planning_data', { startDate: isoDay(-7), endDate: isoDay(30), filters: '{}' }) };
            },
            validate: function (out, ctx) {
                var b = blockedOrBad(out); if (b) return b;
                var ids = ((out.wcs.json && out.wcs.json.workCenters) || []).map(function (w) { return String(w.id); });
                var tasks = (out.data.json && out.data.json.operationTasks) || [];
                if (!tasks.length) return { status: 'NOT_APPLICABLE', reason: 'No tasks in the window.' };
                var orphan = tasks.filter(function (t) { return t.workCenterId && ids.indexOf(String(t.workCenterId)) === -1; });
                ctx.assert.check('tasksOnKnownWorkCenters', orphan.length === 0, 0, orphan.length, 'Tasks on work centers missing from get_work_centers',
                    { sample: orphan.slice(0, 20).map(function (t) { return { id: t.id, workCenterId: t.workCenterId }; }) });
                return { actual: { tasks: tasks.length, workCenters: ids.length, orphanTasks: orphan.length } };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
