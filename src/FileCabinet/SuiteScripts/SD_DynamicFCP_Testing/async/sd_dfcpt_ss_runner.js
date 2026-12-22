/**
 * @NApiVersion 2.1
 * @NScriptType ScheduledScript
 * @NModuleScope SameAccount
 *
 * Asynchronous runner (Scheduled Script). Runs the queued execution whose
 * record id is in custscript_sd_dfcpt_ss_exec, test by test:
 *  - every result is saved as soon as the test ends;
 *  - completed test ids are checkpointed on the execution record, so a
 *    continuation never repeats a test;
 *  - stops before the governance reserve or the slice time budget and
 *    re-queues itself (bounded by settings.maxContinuations);
 *  - checks the cancel flag between tests (cooperative cancellation);
 *  - applies the retention policy with the units left at the end.
 *
 * Without the parameter (e.g. a scheduled deployment) it only applies the
 * retention policy.
 */
define(['N/runtime', 'N/search', 'N/record', 'N/https', 'N/format', 'N/log', 'N/task',
    '../core/dfcpt_constants', '../core/dfcpt_engine', '../core/dfcpt_security'],
function (runtime, search, record, https, format, log, task, C, Engine, Security) {
    var NS = { runtime: runtime, search: search, record: record, https: https, format: format, log: log, task: task };
    var E = C.EXECUTION_STATUS;

    function retention(engine) {
        if (!engine.cfg.persistResults) return null;
        try {
            return engine.history.purge(engine.cfg.retentionDays, 20, function () { return engine.governance.canSpend(100); });
        } catch (e) {
            engine.logger.error('Retention purge failed', Security.sanitiseMessage(e.message));
            return null;
        }
    }

    function execute() {
        var recordId = runtime.getCurrentScript().getParameter({ name: 'custscript_sd_dfcpt_ss_exec' });
        var boot = Engine.create(NS, { scriptKind: 'SCHEDULED' });
        if (!recordId) {
            boot.logger.audit('Retention run', retention(boot));
            return;
        }
        var ex = boot.history.loadExecution(recordId);
        if (C.TERMINAL_EXECUTION_STATUSES.indexOf(ex.status) !== -1) {
            boot.logger.audit('Execution already finished', { executionId: ex.executionId, status: ex.status });
            return;
        }
        var engine = Engine.create(NS, { scriptKind: 'SCHEDULED', configSnapshot: ex.plan.cfg });
        engine.logger.setExecution(ex.executionId);
        try {
            if (ex.cancelRequested) { engine.finalise(ex, 'CANCELLED'); return; }
            engine.history.updateExecution(ex.recordId, { status: E.RUNNING });
            var previous = {};
            engine.history.resultSummaries(ex.executionId).forEach(function (r) { previous[r.testId] = r.status; });
            var slice = engine.runSlice({
                executionId: ex.executionId, executionRecordId: ex.recordId, mode: ex.plan.mode, plan: ex.plan,
                completed: ex.plan.completed || [], previousStatuses: previous, persist: true, source: 'netsuite:scheduled',
                timeBudgetMs: (engine.cfg.settings.asyncSliceMinutes || 45) * 60000
            });
            ex.plan.completed = slice.completed;
            if (slice.stopReason === 'TIME_BUDGET' || slice.stopReason === 'GOVERNANCE_RESERVE') {
                ex.plan.continuations = (ex.plan.continuations || 0) + 1;
                if (ex.plan.continuations > (engine.cfg.settings.maxContinuations || 50)) {
                    engine.history.updateExecution(ex.recordId, { plan: ex.plan });
                    engine.finalise(ex, 'TIME_BUDGET', { error: 'Maximum number of continuations reached.' });
                    return;
                }
                engine.history.updateExecution(ex.recordId, { plan: ex.plan, status: E.QUEUED });
                var q = engine.queue(ex.recordId, 'SCHEDULED');
                engine.logger.audit('Continuation queued', { executionId: ex.executionId, remaining: slice.remainingIds.length, taskId: q.taskId });
                return;
            }
            engine.history.updateExecution(ex.recordId, { plan: ex.plan });
            engine.finalise(ex, slice.stopReason);
            engine.logger.audit('Retention run', retention(engine));
        } catch (e) {
            engine.logger.error('Async run failed', Security.sanitiseMessage(e.message));
            try { engine.finalise(ex, null, { fatal: true, error: Security.sanitiseError(e, engine.cfg.environment) }); } catch (ignored) { /* the original error is already logged */ }
        }
    }

    return { execute: execute };
});
