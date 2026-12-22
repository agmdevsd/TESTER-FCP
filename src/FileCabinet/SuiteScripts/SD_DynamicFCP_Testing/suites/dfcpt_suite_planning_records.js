/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * PLANNING_RECORDS suite.
 *  - FCP-PLN-001 is the only test of the framework that writes. It creates ONE
 *    downtime planning record (no work order, so no work order User Event and
 *    no operation task is touched), checks the default-priority rule of
 *    sd_dfcp_ue_default_priority.js, deletes the record and checks that it
 *    is gone. It runs only in SANDBOX_WRITE mode, in a Sandbox account, with
 *    the write switches of the deployment and an explicit request
 *    confirmation (see dfcpt_security.js).
 *  - The other tests are read-only.
 *
 * Side effects of FCP-PLN-001 checked in the FCP source:
 *  - sd_dfcp_ue_default_priority (beforeSubmit, CREATE): sets the priority.
 *  - sd_ue_dfcp_update_plan_rec (afterSubmit): returns unless type is EDIT.
 *  - sd_dfcp_cs_war_pl: client script, does not run on server saves.
 */
define(['./dfcpt_live_data'], function (Live) {
    var MODULE = 'PLANNING_RECORDS';

    function maxPriority(ctx, wcId) {
        var S = ctx.fcp.search;
        var rows = ctx.fcp.searchFirst({
            type: Live.PLAN,
            filters: [[Live.F.wc, 'anyof', wcId]],
            columns: [S.createColumn({ name: Live.F.priority, summary: S.Summary.MAX })]
        }, 1);
        if (!rows.length) return 0;
        var v = parseFloat(rows[0].getValue({ name: Live.F.priority, summary: S.Summary.MAX }));
        return isNaN(v) ? 0 : v;
    }

    function readBack(ctx, id) {
        var rows = ctx.fcp.searchFirst({
            type: Live.PLAN,
            filters: [['internalid', 'anyof', id]],
            columns: ['name', Live.F.wc, Live.F.priority, Live.F.wo, Live.F.expected]
        }, 1);
        if (!rows.length) return null;
        var r = rows[0];
        return { name: r.getValue('name'), workCenterId: String(r.getValue(Live.F.wc) || ''), priority: parseFloat(r.getValue(Live.F.priority)),
            workOrderId: r.getValue(Live.F.wo), expectedHours: parseFloat(r.getValue(Live.F.expected)) };
    }

    var tests = [
        {
            id: 'FCP-PLN-001', module: MODULE, priority: 'HIGH', type: ['INTEGRATION', 'BUSINESS_RULE'], executionContext: 'SERVER',
            readOnly: false, requiresSandbox: true, allowedModes: ['SANDBOX_WRITE'],
            name: 'Downtime planning record: create, default priority = max + 1, delete',
            description: 'Creates "Downtime - FCPTEST-<execution>" on settings.testWorkCenterId one year ahead (outside any planning horizon), checks that sd_dfcp_ue_default_priority set priority = MAX(priority of the work center) + 1, deletes it through the test data manager and checks that it no longer exists.',
            sourceRefs: [{ file: 'sd_dfcp_ue_default_priority.js', function: 'beforeSubmit' },
                { file: 'lib/planner_commit_processor.js', function: 'applyChanges' }],
            businessRules: ['BR-PLN-009', 'BR-PLN-008'],
            diagnosticHints: { possibleCause: 'If the priority differs: sd_dfcp_ue_default_priority is not deployed/released on customrecord_sd_dfcp_plan_record, or another planning record was created on the same work center during the test (the rule is not atomic).' },
            estimatedUnits: 60,
            execute: function (ctx) {
                var wc = ctx.config.settings.testWorkCenterId;
                if (!wc) return { blocked: 'settings.testWorkCenterId is not configured (deployment parameter custscript_sd_dfcpt_settings).' };
                var before = maxPriority(ctx, wc);
                var start = new Date(Date.now() + 365 * 86400000);
                start.setUTCHours(2, 0, 0, 0);
                var end = new Date(start.getTime() + 60 * 60000);
                var name = 'Downtime - ' + ctx.data.marker(ctx.test.id);
                var entry = ctx.data.createRecord(ctx.test.id, Live.PLAN, {
                    name: name, custrecord_sd_dfcp_plan_wc: wc,
                    custrecord_sd_dfcp_plan_start: start, custrecord_sd_dfcp_plan_end: end,
                    custrecord_sd_dfcp_plan_expt_hours: 1
                });
                var saved = readBack(ctx, entry.id);
                var cleanup = ctx.data.cleanupTest(ctx.test.id);
                var existsAfter = ctx.fcp.recordExists(Live.PLAN, entry.id);
                return { wc: String(wc), name: name, id: entry.id, maxBefore: before, saved: saved, cleanup: cleanup, existsAfter: existsAfter };
            },
            validate: function (out, ctx) {
                if (out.blocked) return { status: 'BLOCKED', reason: out.blocked };
                ctx.assert.assertNotNull(out.saved, 'Created record can be read back');
                if (out.saved) {
                    ctx.assert.assertEqual(out.saved.name, out.name, 'Name keeps the Downtime prefix and the test marker');
                    ctx.assert.assertEqual(out.saved.workCenterId, out.wc, 'Work center saved');
                    ctx.assert.assertEqual(out.saved.priority, out.maxBefore + 1, 'Default priority = max(work center) + 1');
                    ctx.assert.assertTrue(!out.saved.workOrderId, 'Downtime record has no work order');
                }
                ctx.assert.assertEqual(out.cleanup.length ? out.cleanup[0].outcome : 'NONE', 'DELETED', 'Test record deleted');
                ctx.assert.assertFalse(out.existsAfter, 'Record no longer exists after cleanup');
                return { expected: { priority: out.maxBefore + 1, existsAfter: false },
                    actual: { priority: out.saved && out.saved.priority, existsAfter: out.existsAfter },
                    evidence: [{ recordType: Live.PLAN, id: out.id, workCenterId: out.wc }] };
            }
        },
        {
            id: 'FCP-PLN-002', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'],
            name: 'Planning records reference existing work orders',
            description: 'Every work order referenced by a scanned planning record exists as a work order transaction.',
            sourceRefs: [{ file: 'sd_dfcp_sl_planner.js', function: 'getPlanningData' }],
            businessRules: ['BR-PLN-001'],
            estimatedUnits: 90,
            execute: function (ctx) {
                var res = Live.loadPlanRows(ctx, { workOrdersOnly: true });
                var ids = [];
                res.rows.forEach(function (r) { if (ids.indexOf(String(r.workOrderId)) === -1) ids.push(String(r.workOrderId)); });
                var found = {};
                for (var i = 0; i < ids.length; i += 500) {
                    ctx.fcp.searchAll({ type: 'workorder', filters: [['internalid', 'anyof', ids.slice(i, i + 500)], 'AND', ['mainline', 'is', 'T']],
                        columns: ['internalid'] }, function (r) { found[String(r.id)] = true; return null; }, 500);
                }
                return { res: res, ids: ids, found: found };
            },
            validate: function (out, ctx) {
                if (!out.res.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No planning records with a work order.' };
                var missing = out.ids.filter(function (id) { return !out.found[id]; });
                ctx.assert.check('workOrdersExist', missing.length === 0, 0, missing.length, 'Work orders referenced by planning records that do not exist', { missing: missing.slice(0, 50) });
                return { actual: { workOrders: out.ids.length, missing: missing.length },
                    evidence: missing.slice(0, 25).map(function (id) { return { recordType: 'workorder', id: id }; }) };
            }
        },
        {
            id: 'FCP-PLN-003', module: MODULE, priority: 'MEDIUM', type: ['DATA_INTEGRITY', 'BUSINESS_RULE'], executionContext: 'SERVER', allowedModes: ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'],
            name: 'Predecessor references point to a task of the same work order',
            description: 'custrecord_sd_dfcp_plan_pred holds the predecessor manufacturing task (createPlanningRecordForOperation). A predecessor from another work order breaks precedence in the planner.',
            sourceRefs: [{ file: 'sd_dfcp_ue_wo_planning.js', function: 'createPlanningRecordForOperation' }],
            businessRules: ['BR-DEP-002'],
            estimatedUnits: 150,
            execute: function (ctx) {
                var res = Live.loadPlanRows(ctx, { workOrdersOnly: true, extraFilters: [[Live.F.pred, 'noneof', '@NONE@']] });
                return { res: res, tasks: Live.loadTasksByIds(ctx, res.rows.map(function (r) { return r.predecessorTaskId; })) };
            },
            validate: function (out, ctx) {
                if (!out.res.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No planning records with a predecessor.' };
                var missing = [], crossWo = [];
                out.res.rows.forEach(function (r) {
                    var p = out.tasks[String(r.predecessorTaskId)];
                    if (!p) missing.push(r);
                    else if (String(p.workOrderId) !== String(r.workOrderId)) crossWo.push(r);
                });
                ctx.assert.check('predecessorExists', missing.length === 0, 0, missing.length, 'Predecessor task does not exist');
                ctx.assert.check('predecessorSameWorkOrder', crossWo.length === 0, 0, crossWo.length, 'Predecessor task belongs to another work order');
                return { actual: { scanned: out.res.rows.length, missing: missing.length, crossWorkOrder: crossWo.length },
                    evidence: missing.concat(crossWo).slice(0, 25).map(function (r) { return { recordType: Live.PLAN, id: r.id, predecessorTaskId: r.predecessorTaskId, workOrderId: r.workOrderId }; }) };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
