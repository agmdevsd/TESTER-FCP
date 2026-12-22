/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Execution history and baselines on the framework's own custom records
 * (customrecord_sd_dfcpt_exec / _result / _baseline). These records hold only
 * technical test output; they are the only records the framework writes in
 * READ_ONLY mode, and only when the persist parameter is on.
 *
 * N/record and N/search are injected through create(deps).
 */
define(['./dfcpt_constants'], function (C) {
    var EX = C.RECORDS.EXECUTION, RS = C.RECORDS.RESULT, BL = C.RECORDS.BASELINE;

    function pad(n, w) { return String(n).padStart(w || 2, '0'); }

    function newExecutionId(clock, random) {
        var d = new Date(clock ? clock() : Date.now());
        var rnd = random || Math.random;
        var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        var suffix = '';
        for (var i = 0; i < 4; i++) suffix += chars.charAt(Math.floor(rnd() * chars.length));
        return 'FCP-TEST-' + d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + '-' +
            pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + '-' + suffix;
    }

    function clip(text) {
        var s = typeof text === 'string' ? text : JSON.stringify(text === undefined ? null : text);
        return s.length > C.MAX_CLOB_CHARS ? s.slice(0, C.MAX_CLOB_CHARS) + '…[truncated]' : s;
    }

    function parse(text, dflt) {
        if (!text) return dflt;
        try { return JSON.parse(text); } catch (e) { return dflt; }
    }

    function create(deps) {
        var record = deps.record, search = deps.search, format = deps.format;

        function createExecution(meta) {
            var rec = record.create({ type: EX.type });
            rec.setValue({ fieldId: 'name', value: meta.executionId });
            rec.setValue({ fieldId: EX.fields.executionId, value: meta.executionId });
            rec.setValue({ fieldId: EX.fields.status, value: meta.status });
            rec.setValue({ fieldId: EX.fields.mode, value: meta.mode });
            rec.setValue({ fieldId: EX.fields.environment, value: meta.environment });
            if (meta.userId && Number(meta.userId) > 0) rec.setValue({ fieldId: EX.fields.user, value: meta.userId });
            rec.setValue({ fieldId: EX.fields.role, value: String(meta.role || '') });
            rec.setValue({ fieldId: EX.fields.started, value: new Date() });
            rec.setValue({ fieldId: EX.fields.frameworkVersion, value: C.FRAMEWORK_VERSION });
            rec.setValue({ fieldId: EX.fields.commit, value: meta.commit || '' });
            rec.setValue({ fieldId: EX.fields.engine, value: meta.engine || 'SYNC' });
            rec.setValue({ fieldId: EX.fields.request, value: clip(meta.request || {}) });
            rec.setValue({ fieldId: EX.fields.plan, value: clip(meta.plan || {}) });
            return rec.save({ ignoreMandatoryFields: true });
        }

        function updateExecution(recordId, values) {
            var map = {};
            Object.keys(values).forEach(function (k) {
                if (!EX.fields[k]) return;
                var v = values[k];
                if (k === 'summary' || k === 'plan' || k === 'request') v = clip(v);
                map[EX.fields[k]] = v;
            });
            if (Object.keys(map).length) record.submitFields({ type: EX.type, id: recordId, values: map, options: { ignoreMandatoryFields: true } });
        }

        function rowToExecution(r) {
            return {
                recordId: r.id,
                executionId: r.getValue(EX.fields.executionId),
                status: r.getValue(EX.fields.status),
                mode: r.getValue(EX.fields.mode),
                environment: r.getValue(EX.fields.environment),
                role: r.getValue(EX.fields.role),
                started: r.getValue(EX.fields.started),
                finished: r.getValue(EX.fields.finished),
                engine: r.getValue(EX.fields.engine),
                taskId: r.getValue(EX.fields.taskId),
                commit: r.getValue(EX.fields.commit),
                frameworkVersion: r.getValue(EX.fields.frameworkVersion)
            };
        }

        var EXEC_COLUMNS = [EX.fields.executionId, EX.fields.status, EX.fields.mode, EX.fields.environment, EX.fields.role,
            EX.fields.started, EX.fields.finished, EX.fields.engine, EX.fields.taskId, EX.fields.commit, EX.fields.frameworkVersion];

        function findExecution(executionId) {
            var rows = search.create({ type: EX.type, filters: [[EX.fields.executionId, 'is', executionId]], columns: EXEC_COLUMNS })
                .run().getRange({ start: 0, end: 1 });
            if (!rows.length) return null;
            var ex = rowToExecution(rows[0]);
            var full = record.load({ type: EX.type, id: rows[0].id });
            ex.request = parse(full.getValue(EX.fields.request), {});
            ex.plan = parse(full.getValue(EX.fields.plan), {});
            ex.summary = parse(full.getValue(EX.fields.summary), null);
            ex.cancelRequested = full.getValue(EX.fields.cancel) === true || full.getValue(EX.fields.cancel) === 'T';
            return ex;
        }

        /** Loads an execution by record internal id (async workers receive the record id as a script parameter). */
        function loadExecution(recordId) {
            var full = record.load({ type: EX.type, id: recordId });
            return {
                recordId: String(recordId),
                executionId: full.getValue(EX.fields.executionId),
                status: full.getValue(EX.fields.status),
                mode: full.getValue(EX.fields.mode),
                environment: full.getValue(EX.fields.environment),
                engine: full.getValue(EX.fields.engine),
                taskId: full.getValue(EX.fields.taskId),
                request: parse(full.getValue(EX.fields.request), {}),
                plan: parse(full.getValue(EX.fields.plan), {}),
                summary: parse(full.getValue(EX.fields.summary), null),
                cancelRequested: full.getValue(EX.fields.cancel) === true || full.getValue(EX.fields.cancel) === 'T'
            };
        }

        function listExecutions(options) {
            var o = options || {};
            var filters = o.status ? [[EX.fields.status, 'is', o.status]] : [];
            if (o.activeOnly) filters = [[EX.fields.status, 'is', 'QUEUED'], 'OR', [EX.fields.status, 'is', 'RUNNING'], 'OR', [EX.fields.status, 'is', 'CANCEL_REQUESTED']];
            var cols = EXEC_COLUMNS.map(function (c) { return c; });
            cols.unshift(search.createColumn({ name: 'internalid', sort: search.Sort.DESC }));
            var paged = search.create({ type: EX.type, filters: filters, columns: cols }).runPaged({ pageSize: Math.max(5, Math.min(1000, o.pageSize || 50)) });
            var pageIndex = Math.max(0, (o.page || 1) - 1);
            var items = [];
            if (paged.count > 0 && pageIndex < paged.pageRanges.length) {
                paged.fetch({ index: pageIndex }).data.forEach(function (r) { items.push(rowToExecution(r)); });
            }
            return { totalItems: paged.count, page: pageIndex + 1, pageSize: o.pageSize || 50, items: items };
        }

        function findResultId(executionId, testId) {
            var rows = search.create({ type: RS.type, filters: [[RS.fields.executionId, 'is', executionId], 'AND', [RS.fields.testId, 'is', testId]],
                columns: ['internalid'] }).run().getRange({ start: 0, end: 1 });
            return rows.length ? rows[0].id : null;
        }

        /** Saves one result. Re-saving the same test in the same execution updates the existing row (idempotent). */
        function saveResult(executionRecordId, executionId, result, source) {
            var existing = findResultId(executionId, result.testId);
            var rec = existing ? record.load({ type: RS.type, id: existing }) : record.create({ type: RS.type });
            rec.setValue({ fieldId: 'name', value: (executionId + ' ' + result.testId).slice(0, 99) });
            if (executionRecordId) rec.setValue({ fieldId: RS.fields.execution, value: executionRecordId });
            rec.setValue({ fieldId: RS.fields.executionId, value: executionId });
            rec.setValue({ fieldId: RS.fields.testId, value: result.testId });
            rec.setValue({ fieldId: RS.fields.module, value: result.module || '' });
            rec.setValue({ fieldId: RS.fields.status, value: result.status });
            rec.setValue({ fieldId: RS.fields.priority, value: result.priority || '' });
            rec.setValue({ fieldId: RS.fields.durationMs, value: Math.round(result.durationMs || 0) });
            if (typeof result.governanceUsed === 'number') rec.setValue({ fieldId: RS.fields.governanceUsed, value: result.governanceUsed });
            rec.setValue({ fieldId: RS.fields.source, value: source || 'netsuite' });
            rec.setValue({ fieldId: RS.fields.payload, value: clip(result) });
            rec.setValue({ fieldId: RS.fields.cleanup, value: result.cleanup ? clip(result.cleanup).slice(0, 3900) : '' });
            return rec.save({ ignoreMandatoryFields: true });
        }

        function resultSummaries(executionId) {
            var out = [];
            var paged = search.create({ type: RS.type, filters: [[RS.fields.executionId, 'is', executionId]],
                columns: [search.createColumn({ name: 'internalid', sort: search.Sort.ASC }), RS.fields.testId, RS.fields.module,
                    RS.fields.status, RS.fields.priority, RS.fields.durationMs, RS.fields.governanceUsed, RS.fields.source] }).runPaged({ pageSize: 1000 });
            paged.pageRanges.forEach(function (range) {
                paged.fetch({ index: range.index }).data.forEach(function (r) {
                    out.push({
                        recordId: r.id,
                        testId: r.getValue(RS.fields.testId),
                        module: r.getValue(RS.fields.module),
                        status: r.getValue(RS.fields.status),
                        priority: r.getValue(RS.fields.priority),
                        durationMs: Number(r.getValue(RS.fields.durationMs)) || 0,
                        governanceUsed: r.getValue(RS.fields.governanceUsed) === '' ? null : Number(r.getValue(RS.fields.governanceUsed)),
                        source: r.getValue(RS.fields.source)
                    });
                });
            });
            return out;
        }

        function loadResultPayload(recordId) {
            var rec = record.load({ type: RS.type, id: recordId });
            return parse(rec.getValue(RS.fields.payload), null);
        }

        function requestCancel(recordId) {
            record.submitFields({ type: EX.type, id: recordId, values: (function () {
                var v = {}; v[EX.fields.cancel] = true; v[EX.fields.status] = C.EXECUTION_STATUS.CANCEL_REQUESTED; return v;
            }()), options: { ignoreMandatoryFields: true } });
        }

        function isCancelRequested(recordId) {
            var v = search.lookupFields({ type: EX.type, id: recordId, columns: [EX.fields.cancel] });
            return v[EX.fields.cancel] === true || v[EX.fields.cancel] === 'T';
        }

        function approveBaseline(execution, snapshot, approverId, note) {
            var active = search.create({ type: BL.type, filters: [[BL.fields.active, 'is', 'T']], columns: ['internalid'] }).run().getRange({ start: 0, end: 100 });
            active.forEach(function (r) {
                var v = {}; v[BL.fields.active] = false;
                record.submitFields({ type: BL.type, id: r.id, values: v });
            });
            var rec = record.create({ type: BL.type });
            rec.setValue({ fieldId: 'name', value: 'Baseline ' + execution.executionId });
            rec.setValue({ fieldId: BL.fields.execution, value: execution.recordId });
            rec.setValue({ fieldId: BL.fields.executionId, value: execution.executionId });
            if (approverId && Number(approverId) > 0) rec.setValue({ fieldId: BL.fields.approvedBy, value: approverId });
            rec.setValue({ fieldId: BL.fields.approvedOn, value: new Date() });
            rec.setValue({ fieldId: BL.fields.note, value: note });
            rec.setValue({ fieldId: BL.fields.snapshot, value: clip(snapshot) });
            rec.setValue({ fieldId: BL.fields.active, value: true });
            return { baselineRecordId: rec.save({ ignoreMandatoryFields: true }), deactivated: active.length };
        }

        function activeBaseline() {
            var rows = search.create({ type: BL.type, filters: [[BL.fields.active, 'is', 'T']],
                columns: [search.createColumn({ name: 'internalid', sort: search.Sort.DESC }), BL.fields.executionId] }).run().getRange({ start: 0, end: 1 });
            if (!rows.length) return null;
            var rec = record.load({ type: BL.type, id: rows[0].id });
            return { recordId: rows[0].id, executionId: rec.getValue(BL.fields.executionId), note: rec.getValue(BL.fields.note),
                approvedOn: rec.getValue(BL.fields.approvedOn), snapshot: parse(rec.getValue(BL.fields.snapshot), {}) };
        }

        /** Deletes executions (and their results) that finished before the retention window. Bounded per call. */
        function purge(retentionDays, maxExecutions, canContinue) {
            var cutoff = new Date(Date.now() - retentionDays * 86400000);
            var cutoffText = format.format({ value: cutoff, type: format.Type.DATE });
            var rows = search.create({ type: EX.type, filters: [[EX.fields.finished, 'before', cutoffText]],
                columns: [EX.fields.executionId] }).run().getRange({ start: 0, end: Math.min(maxExecutions || 20, 100) });
            var report = { executions: 0, results: 0, errors: [] };
            for (var i = 0; i < rows.length; i++) {
                if (canContinue && !canContinue()) break;
                var execId = rows[i].getValue(EX.fields.executionId);
                try {
                    search.create({ type: RS.type, filters: [[RS.fields.executionId, 'is', execId]], columns: ['internalid'] }).run().each(function (r) {
                        record.delete({ type: RS.type, id: r.id });
                        report.results++;
                        return !canContinue || canContinue();
                    });
                    record.delete({ type: EX.type, id: rows[i].id });
                    report.executions++;
                } catch (e) {
                    report.errors.push({ executionId: execId, error: e.message });
                }
            }
            return report;
        }

        return {
            createExecution: createExecution,
            updateExecution: updateExecution,
            findExecution: findExecution,
            loadExecution: loadExecution,
            listExecutions: listExecutions,
            saveResult: saveResult,
            findResultId: findResultId,
            resultSummaries: resultSummaries,
            loadResultPayload: loadResultPayload,
            requestCancel: requestCancel,
            isCancelRequested: isCancelRequested,
            approveBaseline: approveBaseline,
            activeBaseline: activeBaseline,
            purge: purge
        };
    }

    return { create: create, newExecutionId: newExecutionId, clip: clip };
});
