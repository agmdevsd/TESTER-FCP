/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * WORK_ORDERS and WO_COMPLETION suite (read-only).
 *
 * The transactional Work Order Completion scenario (FCP-WOC-010) is registered
 * without an execute function, so the runner reports NOT_IMPLEMENTED: a real
 * completion consumes inventory, may need inventory detail / bins that are
 * specific to each account, and cannot be reversed by deleting it in every
 * configuration. It needs a work order prepared for the purpose and a manual
 * procedure (documentation/TEST_DATA_GUIDE.md).
 */
define(['./dfcpt_live_data'], function (Live) {
    var UE = 'sd_dfcp_ue_wo_planning.js';
    var LIVE_MODES = ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'];

    /** Work orders to inspect: configured ids, otherwise the newest work orders that have planning records. */
    function sampleWorkOrders(ctx, n) {
        var configured = ctx.config.settings.testWorkOrderIds || [];
        if (configured.length) return { ids: configured.map(String), source: 'settings.testWorkOrderIds' };
        var res = Live.loadPlanRows(ctx, { workOrdersOnly: true, limit: 500 });
        var ids = [];
        res.rows.forEach(function (r) { if (ids.length < n && ids.indexOf(String(r.workOrderId)) === -1) ids.push(String(r.workOrderId)); });
        return { ids: ids, source: 'newest planning records' };
    }

    var tests = [
        {
            id: 'FCP-WO-001', module: 'WORK_ORDERS', priority: 'MEDIUM', type: ['INTEGRATION', 'SMOKE'], tags: ['smoke'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Work order lookup by internal id and by tranid return the same record',
            description: 'For sample work orders, a search by internalid gives the tranid and a search by that tranid (type WorkOrd) gives back the same internal id.',
            sourceRefs: [{ file: UE, function: 'processWorkOrderOperations' }],
            estimatedUnits: 60,
            execute: function (ctx) {
                var sample = sampleWorkOrders(ctx, 5);
                var rows = sample.ids.map(function (id) {
                    var byId = ctx.fcp.searchFirst({ type: 'workorder', filters: [['internalid', 'anyof', id], 'AND', ['mainline', 'is', 'T']], columns: ['tranid', 'status'] }, 1);
                    if (!byId.length) return { id: id, found: false };
                    var tranid = byId[0].getValue('tranid');
                    var byTran = ctx.fcp.searchFirst({ type: 'workorder', filters: [['tranid', 'is', tranid], 'AND', ['mainline', 'is', 'T']], columns: ['internalid'] }, 10);
                    return { id: id, found: true, tranid: tranid, status: byId[0].getText('status'), byTranIds: byTran.map(function (r) { return String(r.id); }) };
                });
                return { source: sample.source, rows: rows };
            },
            validate: function (out, ctx) {
                if (!out.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No work orders with planning records and no settings.testWorkOrderIds.' };
                out.rows.forEach(function (r) {
                    ctx.assert.assertTrue(r.found, 'Work order ' + r.id + ' found by internal id');
                    if (r.found) {
                        ctx.assert.assertContains(r.byTranIds, r.id, 'Search by tranid ' + r.tranid + ' returns work order ' + r.id);
                        ctx.assert.assertArrayLength(r.byTranIds, 1, 'tranid ' + r.tranid + ' is unique among work orders');
                    }
                });
                return { actual: out };
            }
        },
        {
            id: 'FCP-WO-002', module: 'WORK_ORDERS', priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Operation tasks and planning records agree per work order',
            description: 'For sample work orders: number of operation tasks = number of task-linked planning records, and every task-linked planning record points to an operation of that work order. A work order with planning records and no operations (no routing) is reported.',
            sourceRefs: [{ file: UE, function: 'getWorkOrderOperationTasks' }, { file: UE, function: 'processWorkOrderOperations' }],
            businessRules: ['BR-PLN-001', 'BR-PLN-007'],
            estimatedUnits: 120,
            execute: function (ctx) {
                var sample = sampleWorkOrders(ctx, 10);
                if (!sample.ids.length) return { rows: [] };
                var tasks = ctx.fcp.searchAll({ type: 'manufacturingoperationtask', filters: [['workorder', 'anyof', sample.ids]], columns: ['internalid', 'workorder'] },
                    function (r) { return { id: String(r.id), wo: String(r.getValue('workorder')) }; });
                var plans = Live.loadPlanRows(ctx, { extraFilters: [[Live.F.wo, 'anyof', sample.ids]] });
                var rows = sample.ids.map(function (wo) {
                    var t = tasks.rows.filter(function (x) { return x.wo === wo; }).map(function (x) { return x.id; });
                    var p = plans.rows.filter(function (x) { return String(x.workOrderId) === wo && x.taskId; });
                    return { workOrderId: wo, operations: t.length, planningRecords: p.length,
                        foreign: p.filter(function (x) { return t.indexOf(String(x.taskId)) === -1; }).map(function (x) { return x.id; }) };
                });
                return { source: sample.source, rows: rows };
            },
            validate: function (out, ctx) {
                if (!out.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No sample work orders.' };
                out.rows.forEach(function (r) {
                    ctx.assert.assertGreaterThan(r.operations, 0, 'Work order ' + r.workOrderId + ' has operation tasks (routing present)');
                    ctx.assert.assertEqual(r.planningRecords, r.operations, 'Work order ' + r.workOrderId + ': planning records = operation tasks');
                    ctx.assert.assertArrayLength(r.foreign, 0, 'Work order ' + r.workOrderId + ': no planning record points to a task outside the work order');
                });
                return { actual: out.rows, evidence: out.rows.map(function (r) { return { recordType: 'workorder', id: r.workOrderId }; }) };
            }
        },
        {
            id: 'FCP-WOC-001', module: 'WO_COMPLETION', priority: 'CRITICAL', type: ['INTEGRATION', 'SMOKE'], tags: ['smoke'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Dynamic FCP script deployments are present and deployed',
            description: 'The planning sync depends on the work order and work order completion User Events and the delayed scheduled script. Checks every deployment declared in DynamicFCPv2/src/Objects. Also settles the CHANGELOG/XML discrepancy on the completion deployment id (customdeploy_sd_dfcp_ue_woc_planning in XML, customdeploy_sd_ue_manufac_op in CHANGELOG).',
            sourceRefs: [{ file: UE, function: 'afterSubmit' }, { file: 'sd_dfcp_ss_plan_delayed.js', function: 'execute' }],
            businessRules: ['BR-WOC-001'],
            estimatedUnits: 20,
            execute: function (ctx) {
                var expected = ['customdeploy_sd_dfcp_ue_wo_planning', 'customdeploy_sd_dfcp_ue_woc_planning', 'customdeploy_sd_dfcp_ss_plan_delayed',
                    'customdeploy_sd_dfcp_ue_default_priority', 'customdeploy_sd_ue_dfcp_update_plan_rec', 'customdeploy_sd_dfcp_sl_planner',
                    'customdeploy_sd_dfcp_mr_lag_sync'];
                var rows = ctx.fcp.searchFirst({ type: 'scriptdeployment', filters: [['scriptid', 'startswith', 'customdeploy_sd_']],
                    columns: ['scriptid', 'isdeployed', 'status'] }, 1000);
                var found = {};
                rows.forEach(function (r) {
                    var id = String(r.getValue('scriptid') || '').toLowerCase();
                    if (expected.indexOf(id) !== -1) found[id] = { isDeployed: r.getValue('isdeployed') === true || r.getValue('isdeployed') === 'T', status: r.getText('status') || r.getValue('status') };
                });
                var legacy = rows.some(function (r) { return String(r.getValue('scriptid') || '').toLowerCase() === 'customdeploy_sd_ue_manufac_op'; });
                return { expected: expected, found: found, legacyChangelogIdPresent: legacy };
            },
            validate: function (out, ctx) {
                out.expected.forEach(function (id) {
                    ctx.assert.assertDefined(out.found[id], 'Deployment ' + id + ' exists');
                    if (out.found[id]) ctx.assert.assertTrue(out.found[id].isDeployed, 'Deployment ' + id + ' is deployed');
                });
                return { actual: out };
            }
        },
        {
            id: 'FCP-WOC-002', module: 'WO_COMPLETION', priority: 'HIGH', type: ['DATA_INTEGRITY', 'REGRESSION'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Recent completions left their completed operations as Completed in planning',
            description: 'For work order completions created in the lookback window (older than syncGraceMinutes), planning records whose operation task status is COMPLETE must be Completed (statusTable in syncExistingPlanningRecords, run by sd_dfcp_ss_plan_delayed scheduled from the completion User Event).',
            sourceRefs: [{ file: UE, function: 'syncExistingPlanningRecords' }, { file: 'sd_dfcp_ss_plan_delayed.js', function: 'execute' }],
            businessRules: ['BR-PLN-006', 'BR-WOC-001'],
            diagnosticHints: { possibleCause: 'Historical issue "Completed state not updated": the delayed sync was not queued or failed for the work order. Check the sd_dfcp_ss_plan_delayed execution log for the createdfrom work order.' },
            estimatedUnits: 150,
            execute: function (ctx) {
                var days = ctx.config.settings.lookbackDays;
                var woc = ctx.fcp.searchAll({ type: 'workordercompletion',
                    filters: [['mainline', 'is', 'T'], 'AND', ['datecreated', 'within', 'daysago' + Math.max(1, Math.min(365, days)), 'daysago0']],
                    columns: ['createdfrom', 'datecreated'] }, function (r) { return { id: String(r.id), wo: String(r.getValue('createdfrom')), created: r.getValue('datecreated') }; }, 200);
                var grace = ctx.config.settings.syncGraceMinutes;
                var settled = woc.rows.filter(function (w) { return w.wo && !Live.recentlyModified(ctx, w.created, grace); });
                var wos = [];
                settled.forEach(function (w) { if (wos.indexOf(w.wo) === -1) wos.push(w.wo); });
                if (!wos.length) return { completions: woc.rows.length, workOrders: [] };
                var plans = Live.loadPlanRows(ctx, { extraFilters: [[Live.F.wo, 'anyof', wos.slice(0, 500)], 'AND', [Live.F.task, 'noneof', '@NONE@']] });
                var tasks = Live.loadTasksByIds(ctx, plans.rows.map(function (r) { return r.taskId; }));
                return { completions: woc.rows.length, workOrders: wos, plans: plans.rows, tasks: tasks };
            },
            validate: function (out, ctx) {
                if (!out.workOrders.length) return { status: 'NOT_APPLICABLE', reason: 'No settled work order completions in the lookback window.' };
                var completedOps = out.plans.filter(function (p) { var t = out.tasks[String(p.taskId)]; return t && t.statusId === 'COMPLETE'; });
                var stale = completedOps.filter(function (p) { return p.statusText !== 'Completed'; });
                ctx.assert.check('completedOperationsCompletedInPlanning', stale.length === 0, 0, stale.length,
                    'Completed operations whose planning record is not Completed', { completedOperations: completedOps.length, workOrders: out.workOrders.length });
                return { actual: { completions: out.completions, completedOperations: completedOps.length, stale: stale.length },
                    evidence: stale.slice(0, 25).map(function (p) { return { recordType: Live.PLAN, id: p.id, workOrderId: p.workOrderId, taskId: p.taskId, planningStatus: p.statusText }; }) };
            }
        },
        {
            id: 'FCP-WOC-010', module: 'WO_COMPLETION', priority: 'CRITICAL', type: ['INTEGRATION'], executionContext: 'SERVER',
            readOnly: false, requiresSandbox: true, allowedModes: ['SANDBOX_WRITE'], notImplemented: true,
            name: 'Transactional work order completion updates planning (manual procedure)',
            description: 'Not automated: see the module header. Procedure and expected results in documentation/TEST_DATA_GUIDE.md (covers STEP_NOT_ON_ROUTING, BIN_NOT_ASSOCIATED_WITH_ITEM and inventory detail quantity cases). Reported as NOT_IMPLEMENTED until automated.',
            sourceRefs: [{ file: UE, function: 'afterSubmit' }, { file: UE, function: 'syncExistingPlanningRecords' }],
            businessRules: ['BR-WOC-001']
        }
    ];

    return { module: 'WORK_ORDERS', tests: tests };
});
