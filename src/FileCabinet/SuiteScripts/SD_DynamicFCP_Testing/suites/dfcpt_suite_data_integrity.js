/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * DATA_INTEGRITY suite. Read-only by design: every test searches and reports.
 * Nothing here corrects data. Each finding lists the record ids as evidence.
 *
 * Scope: the newest `maxRecordsScanned` planning records (deployment
 * parameter), so a run stays inside RESTlet governance. Results say when the
 * scan was truncated.
 */
define(['./dfcpt_live_data'], function (Live) {
    var MODULE = 'DATA_INTEGRITY';
    var UE = 'sd_dfcp_ue_wo_planning.js';
    function ref(fn, file) { return { file: file || UE, function: fn }; }
    var LIVE_MODES = ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'];

    function evidence(rows, extra) {
        return rows.slice(0, 25).map(function (r) {
            return Object.assign({ recordType: Live.PLAN, id: r.id, workOrderId: r.workOrderId, taskId: r.taskId }, extra ? extra(r) : {});
        });
    }

    function notApplicableIfEmpty(rows) {
        return rows.length ? null : { status: 'NOT_APPLICABLE', reason: 'No matching planning records in this account.' };
    }

    var tests = [
        {
            id: 'FCP-DI-001', module: MODULE, priority: 'CRITICAL', type: ['DATA_INTEGRITY', 'SMOKE'], tags: ['smoke'], executionContext: 'SERVER',
            allowedModes: LIVE_MODES,
            name: 'No duplicate planning records for one manufacturing task',
            description: 'Planning records mirror operation tasks 1:1. A summary search groups planning records by manufacturing task and reports groups with more than one record.',
            sourceRefs: [ref('getExistingPlanningTaskIds'), ref('processWorkOrderOperations')],
            businessRules: ['BR-PLN-001'],
            diagnosticHints: { possibleCause: 'Concurrent runs of the delayed planning sync (sd_dfcp_ss_plan_delayed) for the same work order, or a create that ran before getExistingPlanningTaskIds saw the earlier record.' },
            estimatedUnits: 30,
            execute: function (ctx) {
                var S = ctx.fcp.search;
                var rows = ctx.fcp.searchFirst({
                    type: Live.PLAN,
                    filters: [S.createFilter({ name: Live.F.task, operator: S.Operator.NONEOF, values: ['@NONE@'] }),
                        S.createFilter({ name: 'isinactive', operator: S.Operator.IS, values: ['F'] }),
                        S.createFilter({ name: 'internalid', summary: S.Summary.COUNT, operator: S.Operator.GREATERTHAN, values: [1] })],
                    columns: [S.createColumn({ name: Live.F.task, summary: S.Summary.GROUP }),
                        S.createColumn({ name: 'internalid', summary: S.Summary.COUNT })]
                }, 1000);
                return rows.map(function (r) {
                    return { taskId: r.getValue({ name: Live.F.task, summary: S.Summary.GROUP }), count: Number(r.getValue({ name: 'internalid', summary: S.Summary.COUNT })) };
                });
            },
            validate: function (dups, ctx) {
                ctx.assert.check('noDuplicatePlanningRecords', dups.length === 0, 0, dups.length, 'Manufacturing tasks with more than one planning record', { duplicates: dups.slice(0, 50) });
                return { expected: { duplicateTasks: 0 }, actual: { duplicateTasks: dups.length },
                    evidence: dups.slice(0, 25).map(function (d) { return { recordType: 'manufacturingoperationtask', id: d.taskId, planningRecords: d.count }; }) };
            }
        },
        {
            id: 'FCP-DI-002', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Planning end date/time is not before the start',
            sourceRefs: [ref('createPlanningRecordForOperation'), ref('applyChanges', 'lib/planner_commit_processor.js')],
            businessRules: ['BR-PLN-002'],
            estimatedUnits: 60,
            execute: function (ctx) { return Live.loadPlanRows(ctx); },
            validate: function (res, ctx) {
                var na = notApplicableIfEmpty(res.rows); if (na) return na;
                var bad = res.rows.filter(function (r) {
                    var s = ctx.fcp.parseDateTime(r.startRaw), e = ctx.fcp.parseDateTime(r.endRaw);
                    return s && e && e.getTime() < s.getTime();
                });
                ctx.assert.check('endNotBeforeStart', bad.length === 0, 0, bad.length, 'Planning records whose end is before the start', { scanned: res.rows.length, truncated: res.truncated });
                return { actual: { scanned: res.rows.length, invalid: bad.length }, evidence: evidence(bad, function (r) { return { start: r.startRaw, end: r.endRaw }; }) };
            }
        },
        {
            id: 'FCP-DI-003', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'No negative setup, run or expected hours',
            sourceRefs: [ref('syncExistingPlanningRecords'), ref('createPlanningRecordForOperation')],
            businessRules: ['BR-PLN-003'],
            estimatedUnits: 60,
            execute: function (ctx) { return Live.loadPlanRows(ctx); },
            validate: function (res, ctx) {
                var na = notApplicableIfEmpty(res.rows); if (na) return na;
                var bad = res.rows.filter(function (r) { return (r.setup !== null && r.setup < 0) || (r.run !== null && r.run < 0) || (r.expected !== null && r.expected < 0); });
                ctx.assert.check('nonNegativeDurations', bad.length === 0, 0, bad.length, 'Planning records with negative durations', { scanned: res.rows.length });
                return { actual: { scanned: res.rows.length, invalid: bad.length }, evidence: evidence(bad, function (r) { return { setup: r.setup, run: r.run, expected: r.expected }; }) };
            }
        },
        {
            id: 'FCP-DI-004', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY', 'BUSINESS_RULE'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Orphan planning records exist only when In Progress or Completed',
            description: 'A planning record whose manufacturing task no longer exists is deleted by the sync unless it is In Progress or Completed (removeOrphanedPlanningRecords). Orphans in any other status mean the cleanup did not run.',
            sourceRefs: [ref('removeOrphanedPlanningRecords'), ref('syncExistingPlanningRecords')],
            businessRules: ['BR-PLN-004'],
            estimatedUnits: 150,
            execute: function (ctx) {
                var res = Live.loadPlanRows(ctx, { workOrdersOnly: true, extraFilters: [[Live.F.task, 'noneof', '@NONE@']] });
                var tasks = Live.loadTasksByIds(ctx, res.rows.map(function (r) { return r.taskId; }));
                return { res: res, tasks: tasks };
            },
            validate: function (out, ctx) {
                var na = notApplicableIfEmpty(out.res.rows); if (na) return na;
                var orphans = out.res.rows.filter(function (r) { return !out.tasks[String(r.taskId)]; });
                var unprotected = orphans.filter(function (r) { return Live.PROTECTED_PLAN_STATUSES.indexOf(r.statusText) === -1; });
                ctx.assert.check('noUnprotectedOrphans', unprotected.length === 0, 0, unprotected.length,
                    'Orphan planning records that are not In Progress/Completed', { protectedOrphans: orphans.length - unprotected.length });
                return { actual: { scanned: out.res.rows.length, orphans: orphans.length, unprotectedOrphans: unprotected.length },
                    evidence: evidence(unprotected, function (r) { return { status: r.statusText }; }) };
            }
        },
        {
            id: 'FCP-DI-005', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Planning work order and sequence match the manufacturing task',
            sourceRefs: [ref('createPlanningRecordForOperation')],
            businessRules: ['BR-PLN-001', 'BR-PLN-005'],
            estimatedUnits: 150,
            execute: function (ctx) {
                var res = Live.loadPlanRows(ctx, { workOrdersOnly: true, extraFilters: [[Live.F.task, 'noneof', '@NONE@']] });
                return { res: res, tasks: Live.loadTasksByIds(ctx, res.rows.map(function (r) { return r.taskId; })) };
            },
            validate: function (out, ctx) {
                var na = notApplicableIfEmpty(out.res.rows); if (na) return na;
                var woMismatch = [], seqMismatch = [];
                out.res.rows.forEach(function (r) {
                    var t = out.tasks[String(r.taskId)];
                    if (!t) return;
                    if (String(t.workOrderId) !== String(r.workOrderId)) woMismatch.push(r);
                    if (t.sequence !== null && r.sequence !== null && t.sequence !== r.sequence) seqMismatch.push(r);
                });
                ctx.assert.check('workOrderMatchesTask', woMismatch.length === 0, 0, woMismatch.length, 'Planning work order differs from the task work order');
                ctx.assert.check('sequenceMatchesTask', seqMismatch.length === 0, 0, seqMismatch.length, 'Planning sequence differs from the task sequence');
                return { actual: { scanned: out.res.rows.length, workOrderMismatch: woMismatch.length, sequenceMismatch: seqMismatch.length },
                    evidence: evidence(woMismatch.concat(seqMismatch)) };
            }
        },
        {
            id: 'FCP-DI-006', module: MODULE, priority: 'CRITICAL', type: ['DATA_INTEGRITY', 'BUSINESS_RULE', 'REGRESSION'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Planning status follows the operation task status',
            description: 'Sync rule (statusTable in syncExistingPlanningRecords): COMPLETE -> Completed, START/PROGRESS -> In Progress, NOTSTART -> Not Started. Records changed within syncGraceMinutes are skipped because the delayed sync may still be pending.',
            sourceRefs: [ref('syncExistingPlanningRecords')],
            businessRules: ['BR-PLN-006'],
            diagnosticHints: { possibleCause: 'Historical issue "In Progress / Completed states not updated": the planning sync only runs after a work order save or a completion (UE -> delayed scheduled script); an operation status change without either leaves the planning status behind.' },
            estimatedUnits: 150,
            execute: function (ctx) {
                var res = Live.loadPlanRows(ctx, { workOrdersOnly: true, extraFilters: [[Live.F.task, 'noneof', '@NONE@']] });
                return { res: res, tasks: Live.loadTasksByIds(ctx, res.rows.map(function (r) { return r.taskId; })) };
            },
            validate: function (out, ctx) {
                var na = notApplicableIfEmpty(out.res.rows); if (na) return na;
                var grace = ctx.config.settings.syncGraceMinutes;
                var compared = 0, skippedRecent = 0, unknownStatus = 0, mismatch = [];
                out.res.rows.forEach(function (r) {
                    var t = out.tasks[String(r.taskId)];
                    if (!t) return;
                    var expected = Live.OPERATION_TO_PLAN_STATUS_TEXT[t.statusId];
                    if (!expected) { unknownStatus++; return; }
                    if (Live.recentlyModified(ctx, r.lastModified, grace)) { skippedRecent++; return; }
                    compared++;
                    if (r.statusText !== expected) mismatch.push({ row: r, task: t, expected: expected });
                });
                if (!compared) return { status: 'NOT_APPLICABLE', reason: 'No planning record could be compared (all recent or unknown task statuses).' };
                ctx.assert.check('planningStatusSynced', mismatch.length === 0, 0, mismatch.length, 'Planning status differs from the mapped operation status',
                    { compared: compared, skippedRecent: skippedRecent, unknownOperationStatus: unknownStatus });
                return { expected: { mismatches: 0 }, actual: { compared: compared, mismatches: mismatch.length },
                    evidence: mismatch.slice(0, 25).map(function (m) {
                        return { recordType: Live.PLAN, id: m.row.id, workOrderId: m.row.workOrderId, taskId: m.task.id,
                            planningStatus: m.row.statusText, operationStatus: m.task.statusId, expectedPlanningStatus: m.expected };
                    }) };
            }
        },
        {
            id: 'FCP-DI-007', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY', 'BUSINESS_RULE'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Recent work order operations all have a planning record',
            description: 'The delayed sync creates one planning record per operation task that does not have one. Checks operation tasks of work orders created in the last lookbackDays days.',
            sourceRefs: [ref('processWorkOrderOperations'), ref('afterSubmit'), ref('execute', 'sd_dfcp_ss_plan_delayed.js')],
            businessRules: ['BR-PLN-007'],
            diagnosticHints: { possibleCause: 'The delayed scheduled script could not be queued (FAILED_TO_SUBMIT_JOB_REQUEST_1) or failed. Check sd_dfcp_ss_plan_delayed and sd_dfcp_ue_wo_planning execution logs for the work order.' },
            estimatedUnits: 150,
            execute: function (ctx) {
                var tasks = Live.loadRecentTasks(ctx, ctx.config.settings.lookbackDays);
                var ids = tasks.rows.map(function (t) { return t.id; });
                return { tasks: tasks, planned: Live.planTaskIdsFor(ctx, ids) };
            },
            validate: function (out, ctx) {
                if (!out.tasks.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No work orders created in the lookback window.' };
                var missing = out.tasks.rows.filter(function (t) { return !out.planned[t.id]; });
                ctx.assert.check('everyOperationPlanned', missing.length === 0, 0, missing.length, 'Operation tasks without a planning record',
                    { checked: out.tasks.rows.length, truncated: out.tasks.truncated });
                return { actual: { checked: out.tasks.rows.length, missing: missing.length },
                    evidence: missing.slice(0, 25).map(function (t) { return { recordType: 'manufacturingoperationtask', id: t.id, workOrderId: t.workOrderId, sequence: t.sequence }; }) };
            }
        },
        {
            id: 'FCP-DI-008', module: MODULE, priority: 'MEDIUM', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Downtime records have a work center and a positive time window',
            description: 'Downtime planning records (no work order, name starting with "Downtime") block capacity; without a work center or with end <= start they cannot.',
            sourceRefs: [ref('getPlanningData', 'sd_dfcp_sl_planner.js'), ref('deleteDowntimeRecord', 'lib/planner_commit_processor.js')],
            businessRules: ['BR-PLN-008'],
            estimatedUnits: 60,
            execute: function (ctx) { return Live.loadPlanRows(ctx, { downtimeOnly: true }); },
            validate: function (res, ctx) {
                if (!res.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No downtime records.' };
                var bad = res.rows.filter(function (r) {
                    var s = ctx.fcp.parseDateTime(r.startRaw), e = ctx.fcp.parseDateTime(r.endRaw);
                    return !r.workCenterId || !s || !e || e.getTime() <= s.getTime();
                });
                ctx.assert.check('downtimeComplete', bad.length === 0, 0, bad.length, 'Downtime records missing a work center or a valid window');
                return { actual: { scanned: res.rows.length, invalid: bad.length }, evidence: evidence(bad, function (r) { return { name: r.name, workCenterId: r.workCenterId }; }) };
            }
        },
        {
            id: 'FCP-DI-009', module: MODULE, priority: 'LOW', type: ['DATA_INTEGRITY', 'BUSINESS_RULE'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Planning records with a work center have a priority',
            description: 'sd_dfcp_ue_default_priority sets priority = max(priority in the work center) + 1 on create when a work center is set; sd_dfcp_mr_seed_priorities seeds older empty rows.',
            sourceRefs: [ref('beforeSubmit', 'sd_dfcp_ue_default_priority.js'), ref('map', 'sd_dfcp_mr_seed_priorities.js')],
            businessRules: ['BR-PLN-009'],
            estimatedUnits: 60,
            execute: function (ctx) { return Live.loadPlanRows(ctx, { workOrdersOnly: true, extraFilters: [[Live.F.wc, 'noneof', '@NONE@']] }); },
            validate: function (res, ctx) {
                var na = notApplicableIfEmpty(res.rows); if (na) return na;
                var bad = res.rows.filter(function (r) { return r.priority === null; });
                ctx.assert.check('priorityPresent', bad.length === 0, 0, bad.length, 'Planning records without priority (run sd_dfcp_mr_seed_priorities if legacy)');
                return { actual: { scanned: res.rows.length, missingPriority: bad.length }, evidence: evidence(bad) };
            }
        },
        {
            id: 'FCP-DI-010', module: MODULE, priority: 'MEDIUM', type: ['DATA_INTEGRITY'], executionContext: 'SERVER', allowedModes: LIVE_MODES,
            name: 'Planning work centers exist and are active manufacturing work centers',
            sourceRefs: [ref('getActiveWorkCenters', 'sd_dfcp_sl_planner.js')],
            businessRules: ['BR-CAP-001'],
            estimatedUnits: 90,
            execute: function (ctx) {
                var res = Live.loadPlanRows(ctx, { extraFilters: [[Live.F.wc, 'noneof', '@NONE@']] });
                var ids = [];
                res.rows.forEach(function (r) { if (ids.indexOf(String(r.workCenterId)) === -1) ids.push(String(r.workCenterId)); });
                var active = {};
                if (ids.length) {
                    ctx.fcp.searchAll({ type: 'entitygroup', filters: [['internalid', 'anyof', ids], 'AND', ['isinactive', 'is', 'F'],
                        'AND', ['ismanufacturingworkcenter', 'is', 'T']], columns: ['internalid'] }, function (r) { active[String(r.id)] = true; return null; }, ids.length);
                }
                return { res: res, ids: ids, active: active };
            },
            validate: function (out, ctx) {
                var na = notApplicableIfEmpty(out.res.rows); if (na) return na;
                var missingWc = out.ids.filter(function (id) { return !out.active[id]; });
                var affected = out.res.rows.filter(function (r) { return missingWc.indexOf(String(r.workCenterId)) !== -1; });
                ctx.assert.check('workCentersActive', missingWc.length === 0, 0, missingWc.length, 'Work centers referenced by planning records that are missing, inactive or not manufacturing work centers',
                    { workCenters: missingWc, affectedRecords: affected.length });
                return { actual: { workCenters: out.ids.length, invalid: missingWc.length }, evidence: evidence(affected, function (r) { return { workCenterId: r.workCenterId }; }) };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
