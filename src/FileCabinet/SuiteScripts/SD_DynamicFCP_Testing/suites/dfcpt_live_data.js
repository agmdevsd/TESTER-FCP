/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Read-only loaders shared by the live suites. Record types, field ids and
 * search column ids are the ones Dynamic FCP itself uses:
 *  - customrecord_sd_dfcp_plan_record fields from
 *    DynamicFCPv2/src/Objects/customrecord_sd_dfcp_plan_record.xml
 *  - manufacturingoperationtask columns from getWorkOrderOperationTasks()
 *    in sd_dfcp_ue_wo_planning.js
 * Every loader is bounded by maxRecordsScanned and reports truncation.
 */
define([], function () {
    var PLAN = 'customrecord_sd_dfcp_plan_record';
    var F = {
        wo: 'custrecord_sd_dfcp_plan_wo', task: 'custrecord_sd_dfcp_plan_task', wc: 'custrecord_sd_dfcp_plan_wc',
        start: 'custrecord_sd_dfcp_plan_start', end: 'custrecord_sd_dfcp_plan_end', setup: 'custrecord_sd_dfcp_plan_setup',
        run: 'custrecord_sd_dfcp_plan_run', expected: 'custrecord_sd_dfcp_plan_expt_hours', status: 'custrecord_sd_dfcp_plan_status',
        sequence: 'custrecord_sd_dfcp_plan_sequence', priority: 'custrecord_sd_dfcp_plan_priority', pred: 'custrecord_sd_dfcp_plan_pred',
        gap: 'custrecord_sd_dfcp_plan_gap', locked: 'custrecord_sd_dfcp_plan_locked', machine: 'custrecord_sd_dfcp_plan_mach'
    };

    /**
     * Operation task status -> planning status internal id, copied from the
     * statusTable in syncExistingPlanningRecords (sd_dfcp_ue_wo_planning.js).
     * The planning list ids 1/2/3 are the order of customlist_sd_dfcp_plan_status
     * values (Not Started, In Progress, Completed). Tests compare the TEXT of the
     * planning status so they do not depend on account-specific internal ids.
     */
    var OPERATION_TO_PLAN_STATUS_TEXT = { COMPLETE: 'Completed', START: 'In Progress', PROGRESS: 'In Progress', NOTSTART: 'Not Started' };
    var PROTECTED_PLAN_STATUSES = ['In Progress', 'Completed'];

    function num(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }

    /**
     * Planning records, newest first.
     * @param {Object} ctx test context
     * @param {Object} [opts] { workOrdersOnly, downtimeOnly, extraFilters, limit }
     */
    function loadPlanRows(ctx, opts) {
        var o = opts || {};
        var S = ctx.fcp.search;
        var filters = [['isinactive', 'is', 'F'], 'AND', [F.gap, 'is', 'F']];
        if (o.workOrdersOnly) filters.push('AND', [F.wo, 'noneof', '@NONE@']);
        if (o.downtimeOnly) filters.push('AND', [F.wo, 'anyof', '@NONE@'], 'AND', ['name', 'startswith', 'Downtime']);
        (o.extraFilters || []).forEach(function (f) { filters.push('AND', f); });
        return ctx.fcp.searchAll({
            type: PLAN,
            filters: filters,
            columns: [S.createColumn({ name: 'internalid', sort: S.Sort.DESC }), 'name', 'lastmodified', F.wo, F.task, F.wc, F.start, F.end,
                F.setup, F.run, F.expected, F.status, F.sequence, F.priority, F.pred, F.locked, F.machine]
        }, function (r) {
            return {
                id: r.id,
                name: r.getValue('name'),
                lastModified: r.getValue('lastmodified'),
                workOrderId: r.getValue(F.wo),
                taskId: r.getValue(F.task),
                workCenterId: r.getValue(F.wc),
                startRaw: r.getValue(F.start),
                endRaw: r.getValue(F.end),
                setup: num(r.getValue(F.setup)),
                run: num(r.getValue(F.run)),
                expected: num(r.getValue(F.expected)),
                statusText: r.getText(F.status) || '',
                sequence: num(r.getValue(F.sequence)),
                priority: num(r.getValue(F.priority)),
                predecessorTaskId: r.getValue(F.pred),
                locked: r.getValue(F.locked) === true || r.getValue(F.locked) === 'T',
                machineId: r.getValue(F.machine)
            };
        }, o.limit);
    }

    /** Manufacturing operation tasks by internal id (chunks of 500 ids per search). */
    function loadTasksByIds(ctx, ids) {
        var unique = [];
        (ids || []).forEach(function (id) { if (id && unique.indexOf(String(id)) === -1) unique.push(String(id)); });
        var byId = {};
        for (var i = 0; i < unique.length; i += 500) {
            var chunk = unique.slice(i, i + 500);
            ctx.fcp.searchAll({
                type: 'manufacturingoperationtask',
                filters: [['internalid', 'anyof', chunk]],
                columns: ['internalid', 'workorder', 'sequence', 'name', 'manufacturingworkcenter', 'startdatetime', 'enddatetime',
                    'status', 'setuptime', 'runtime', 'predecessor']
            }, function (r) {
                byId[String(r.getValue('internalid') || r.id)] = mapTask(r);
                return null;
            }, chunk.length);
        }
        return byId;
    }

    function mapTask(r) {
        return {
            id: String(r.getValue('internalid') || r.id),
            workOrderId: r.getValue('workorder'),
            sequence: num(r.getValue('sequence')),
            name: r.getValue('name'),
            workCenterId: r.getValue('manufacturingworkcenter'),
            startRaw: r.getValue('startdatetime'),
            endRaw: r.getValue('enddatetime'),
            statusId: String(r.getValue('status') || '').trim().toUpperCase(),
            statusText: r.getText('status') || '',
            setup: num(r.getValue('setuptime')),
            run: num(r.getValue('runtime')),
            predecessor: r.getValue('predecessor')
        };
    }

    /** Operation tasks of work orders created in the last `days` days. */
    function loadRecentTasks(ctx, days) {
        return ctx.fcp.searchAll({
            type: 'manufacturingoperationtask',
            filters: [['workorder.datecreated', 'within', 'daysago' + Math.max(1, Math.min(365, days)), 'daysago0']],
            columns: [ctx.fcp.search.createColumn({ name: 'internalid', sort: ctx.fcp.search.Sort.DESC }), 'workorder', 'sequence', 'name',
                'manufacturingworkcenter', 'startdatetime', 'enddatetime', 'status', 'setuptime', 'runtime', 'predecessor']
        }, mapTask);
    }

    /** Planning records (any status) whose manufacturing task is in `taskIds`. */
    function planTaskIdsFor(ctx, taskIds) {
        var found = {};
        for (var i = 0; i < taskIds.length; i += 500) {
            var chunk = taskIds.slice(i, i + 500);
            ctx.fcp.searchAll({ type: PLAN, filters: [[F.task, 'anyof', chunk]], columns: [F.task] }, function (r) {
                var t = String(r.getValue(F.task));
                found[t] = (found[t] || 0) + 1;
                return null;
            }, chunk.length * 3);
        }
        return found;
    }

    /** True when the record changed in the last `minutes` minutes (delayed sync still pending). */
    function recentlyModified(ctx, raw, minutes) {
        var d = ctx.fcp.parseDateTime(raw);
        return !!d && Date.now() - d.getTime() < minutes * 60000;
    }

    return {
        PLAN: PLAN,
        F: F,
        OPERATION_TO_PLAN_STATUS_TEXT: OPERATION_TO_PLAN_STATUS_TEXT,
        PROTECTED_PLAN_STATUSES: PROTECTED_PLAN_STATUSES,
        loadPlanRows: loadPlanRows,
        loadTasksByIds: loadTasksByIds,
        loadRecentTasks: loadRecentTasks,
        planTaskIdsFor: planTaskIdsFor,
        recentlyModified: recentlyModified
    };
});
