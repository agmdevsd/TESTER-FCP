/**
 * @NApiVersion 2.1
 * @NScriptType MapReduceScript
 * @NModuleScope SameAccount
 *
 * Asynchronous runner (Map/Reduce) for large executions. The execution record
 * id arrives in custscript_sd_dfcpt_mr_exec.
 *
 *  getInputData: one entry per module with the pending server test ids
 *                (test dependencies never cross modules, so modules are
 *                independent);
 *  map:          passes each module through to its own reduce;
 *  reduce:       runs the module's tests in dependency order with the reduce
 *                governance budget, saving every result immediately;
 *  summarize:    recomputes the checkpoint from saved results, re-queues the
 *                remainder if a reduce ran out of budget, or finalises.
 *
 * Reduces never write the plan, so parallel reduces cannot overwrite each other.
 */
define(['N/runtime', 'N/search', 'N/record', 'N/https', 'N/format', 'N/log', 'N/task',
    '../core/dfcpt_constants', '../core/dfcpt_engine', '../core/dfcpt_security'],
function (runtime, search, record, https, format, log, task, C, Engine, Security) {
    var NS = { runtime: runtime, search: search, record: record, https: https, format: format, log: log, task: task };
    var E = C.EXECUTION_STATUS;

    function load(kind) {
        var recordId = runtime.getCurrentScript().getParameter({ name: 'custscript_sd_dfcpt_mr_exec' });
        var boot = Engine.create(NS, { scriptKind: kind });
        var ex = boot.history.loadExecution(recordId);
        var engine = Engine.create(NS, { scriptKind: kind, configSnapshot: ex.plan.cfg });
        engine.logger.setExecution(ex.executionId);
        return { ex: ex, engine: engine };
    }

    function getInputData() {
        var s = load('MAPREDUCE_GETINPUTDATA');
        if (C.TERMINAL_EXECUTION_STATUSES.indexOf(s.ex.status) !== -1 || s.ex.cancelRequested) return [];
        s.engine.history.updateExecution(s.ex.recordId, { status: E.RUNNING });
        var done = {};
        s.engine.history.resultSummaries(s.ex.executionId).forEach(function (r) { done[r.testId] = true; });
        // One reduce key per group of modules linked by test dependencies, so a test and the tests it
        // depends on always run in the same reduce invocation, in dependency order.
        var parent = {};
        function find(m) { while (parent[m] !== m) { parent[m] = parent[parent[m]]; m = parent[m]; } return m; }
        function union(a, b) { var ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
        var pending = s.ex.plan.serverIds.filter(function (id) { return !done[id] && s.engine.registry.get(id); });
        pending.forEach(function (id) { var m = s.engine.registry.get(id).module; if (!parent[m]) parent[m] = m; });
        pending.forEach(function (id) {
            var t = s.engine.registry.get(id);
            t.dependencies.forEach(function (d) {
                var dt = s.engine.registry.get(d);
                if (dt && parent[dt.module]) union(t.module, dt.module);
            });
        });
        var byGroup = {}, order = [];
        pending.forEach(function (id) {
            var g = find(s.engine.registry.get(id).module);
            if (!byGroup[g]) { byGroup[g] = []; order.push(g); }
            byGroup[g].push(id);
        });
        return order.map(function (g) { return { module: g, ids: byGroup[g] }; });
    }

    function map(context) {
        var v = JSON.parse(context.value);
        context.write({ key: v.module, value: JSON.stringify(v.ids) });
    }

    function reduce(context) {
        var s = load('MAPREDUCE_REDUCE');
        var ids = [];
        context.values.forEach(function (v) { ids = ids.concat(JSON.parse(v)); });
        var plan = Object.assign({}, s.ex.plan, { serverIds: ids });
        var previous = {};
        s.engine.history.resultSummaries(s.ex.executionId).forEach(function (r) { previous[r.testId] = r.status; });
        var slice = s.engine.runSlice({ executionId: s.ex.executionId, executionRecordId: s.ex.recordId, mode: s.ex.plan.mode, plan: plan,
            completed: Object.keys(previous), previousStatuses: previous, persist: true, source: 'netsuite:mapreduce', timeBudgetMs: 14 * 60000 });
        context.write({ key: context.key, value: JSON.stringify({ stopReason: slice.stopReason, remaining: slice.remainingIds.length, saveErrors: slice.saveErrors.length }) });
    }

    function summarize(summary) {
        var s = load('MAPREDUCE_SUMMARIZE');
        var ex = s.ex, engine = s.engine;
        var stops = [];
        summary.output.iterator().each(function (key, value) { stops.push(Object.assign({ module: key }, JSON.parse(value))); return true; });
        var errors = [];
        summary.reduceSummary.errors.iterator().each(function (key, error) { errors.push({ module: key, error: Security.sanitiseMessage(error) }); return true; });
        if (summary.inputSummary.error) errors.push({ stage: 'getInputData', error: Security.sanitiseMessage(summary.inputSummary.error) });
        try {
            var stored = {};
            engine.history.resultSummaries(ex.executionId).forEach(function (r) { stored[r.testId] = true; });
            ex.plan.completed = ex.plan.serverIds.filter(function (id) { return stored[id]; });
            var cancelled = engine.history.isCancelRequested(ex.recordId);
            var remaining = ex.plan.serverIds.length - ex.plan.completed.length;
            if (!cancelled && remaining > 0 && !errors.length) {
                ex.plan.continuations = (ex.plan.continuations || 0) + 1;
                if (ex.plan.continuations <= (engine.cfg.settings.maxContinuations || 50)) {
                    engine.history.updateExecution(ex.recordId, { plan: ex.plan, status: E.QUEUED });
                    engine.queue(ex.recordId, 'MAP_REDUCE');
                    engine.logger.audit('Continuation queued', { remaining: remaining, stops: stops });
                    return;
                }
            }
            engine.history.updateExecution(ex.recordId, { plan: ex.plan });
            var stopReason = cancelled ? 'CANCELLED' : (remaining > 0 ? 'TIME_BUDGET' : null);
            engine.finalise(ex, stopReason, errors.length ? { fatal: remaining > 0, error: errors } : null);
        } catch (e) {
            engine.logger.error('Map/Reduce summarize failed', Security.sanitiseMessage(e.message));
            try { engine.finalise(ex, null, { fatal: true, error: Security.sanitiseError(e, engine.cfg.environment) }); } catch (ignored) { /* already logged */ }
        }
    }

    return { getInputData: getInputData, map: map, reduce: reduce, summarize: summarize };
});
