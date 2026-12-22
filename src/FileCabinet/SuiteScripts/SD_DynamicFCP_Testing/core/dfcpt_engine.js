/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Execution engine shared by the RESTlet controller, the Scheduled Script and
 * the Map/Reduce runner, so a test run behaves the same whatever started it.
 *
 * Responsibilities:
 *  - build configuration, registry, logger, history, governance;
 *  - turn a request into an execution plan (ordered server test ids + the
 *    external ids that wait for the external runner);
 *  - detect incompatible concurrent executions;
 *  - run a slice of a plan with checkpoints (completed ids are stored on the
 *    execution record, so a continuation never repeats a test);
 *  - hand the remainder to N/task (Scheduled Script or Map/Reduce);
 *  - compute the final execution status and summary.
 *
 * NetSuite modules are injected by the entry script (ns = { runtime, search,
 * record, https, format, log, task }).
 */
define(['./dfcpt_constants', './dfcpt_config', './dfcpt_registry', './dfcpt_runner', './dfcpt_reporter', './dfcpt_history',
    './dfcpt_logger', './dfcpt_governance', './dfcpt_context', './dfcpt_data_manager', './dfcpt_fcp_adapter', './dfcpt_fcp_modules',
    './dfcpt_security', '../fixtures/dfcpt_fixtures', '../fixtures/dfcpt_scenarios', '../suites/dfcpt_suite_index', '../suites/dfcpt_external_catalog',
    './dfcpt_real_tx'],
function (C, Config, Registry, Runner, Reporter, History, Logger, Governance, Context, DataManager, Adapter, FcpModules,
    Security, Fixtures, Scenarios, SuiteIndex, ExternalCatalog, RealTx) {

    var E = C.EXECUTION_STATUS;
    var PLAN_VERSION = 1;

    /** Selection criteria per run action (fixed map; nothing comes from the request except validated values). */
    function criteriaFor(action, params, registry, history) {
        var p = params || {};
        var mod = p.module ? [String(p.module).toUpperCase()] : [];
        switch (action) {
            case 'runAll': return { criteria: {}, includeExternal: p.includeExternal === true || p.includeExternal === 'true' };
            case 'runModule': return { criteria: { modules: mod }, includeExternal: true };
            case 'runTest': return { criteria: { ids: [p.testId] }, includeExternal: true, withDependencies: true };
            case 'runSuite': return { criteria: { ids: p.testIds, modules: p.modules, types: p.types, tags: p.tags }, includeExternal: true, withDependencies: true };
            case 'runRegression': return { criteria: { types: ['REGRESSION'], modules: mod }, includeExternal: true };
            case 'runIntegration': return { criteria: { types: ['INTEGRATION'], modules: mod }, includeExternal: true };
            case 'runPerformance': return { criteria: { types: ['PERFORMANCE'], modules: mod }, includeExternal: true };
            case 'runDataIntegrity': return { criteria: { types: ['DATA_INTEGRITY'], modules: mod }, includeExternal: false };
            case 'runSmokeTests': return { criteria: { tags: ['smoke'] }, includeExternal: true };
            case 'validateScenario': {
                var sc = Scenarios.SCENARIOS[p.scenarioId];
                if (!sc) return { error: { code: 'UNKNOWN_SCENARIO', message: 'Unknown scenarioId. Known: ' + Object.keys(Scenarios.SCENARIOS).join(', ') } };
                return { criteria: { ids: sc.testIds }, includeExternal: true, withDependencies: true, scenario: p.scenarioId };
            }
            case 'runFailedTests': {
                var failed = history.resultSummaries(p.executionId).filter(function (r) {
                    return r.status === C.TEST_STATUS.FAILED || r.status === C.TEST_STATUS.ERROR;
                }).map(function (r) { return r.testId; }).filter(function (id) { return !!registry.get(id); });
                if (!failed.length) return { error: { code: 'NOTHING_TO_RUN', message: 'The execution has no FAILED or ERROR results.' } };
                return { criteria: { ids: failed }, includeExternal: true, withDependencies: true };
            }
            default: return { error: { code: 'ACTION_NOT_ALLOWED', message: 'Not a run action: ' + action } };
        }
    }

    function create(ns, options) {
        var o = options || {};
        var runtime = ns.runtime;
        var cfg = Config.load(runtime, o.configSnapshot || null);
        var registry = Registry.create(SuiteIndex.suites, ExternalCatalog.tests);
        var logger = Logger.create(ns.log);
        var history = History.create({ record: ns.record, search: ns.search, format: ns.format });
        var scriptKind = o.scriptKind || 'RESTLET';
        var governance = Governance.create(runtime, { reserveUnits: cfg.reserveUnits, scriptKind: scriptKind });

        function facts() {
            var u = runtime.getCurrentUser();
            return { user: { id: u.id, role: u.role, roleId: u.roleId }, environment: cfg.environment };
        }

        /** Builds the execution plan for a run action. */
        function plan(action, params) {
            var c = criteriaFor(action, params, registry, history);
            if (c.error) return { error: c.error };
            var selected = registry.select(c.criteria);
            if (c.withDependencies) {
                var ids = {}, queue = selected.slice();
                selected.forEach(function (t) { ids[t.id] = true; });
                while (queue.length) {
                    var t = queue.shift();
                    t.dependencies.forEach(function (d) {
                        if (!ids[d] && registry.get(d)) { ids[d] = true; selected.push(registry.get(d)); queue.push(registry.get(d)); }
                    });
                }
            }
            if (!selected.length) return { error: { code: 'NOTHING_TO_RUN', message: 'No registered test matches the request.' } };
            var ordered = registry.orderByDependencies(selected);
            var server = ordered.filter(function (t) { return !t.external; });
            var external = c.includeExternal ? ordered.filter(function (t) { return t.external; }) : [];
            var units = server.reduce(function (s, t) { return s + t.estimatedUnits; }, 0);
            return { action: action, scenario: c.scenario || null, serverIds: server.map(function (t) { return t.id; }),
                externalIds: external.map(function (t) { return t.id; }), estimatedUnits: units };
        }

        /** Active executions that would conflict with a new one in `mode`. */
        function conflicts(mode) {
            if (!cfg.persistResults) return [];
            var active = history.listExecutions({ activeOnly: true, pageSize: 20 }).items;
            var staleMs = (cfg.settings.staleExecutionHours || 6) * 3600000;
            var live = active.filter(function (ex) {
                var started = null;
                try { started = ns.format.parse({ value: ex.started, type: ns.format.Type.DATETIME }); } catch (e) { started = null; }
                return !(started instanceof Date) || Date.now() - started.getTime() < staleMs;
            });
            var writeActive = live.filter(function (ex) { return C.WRITE_MODES.indexOf(ex.mode) !== -1; });
            if (C.WRITE_MODES.indexOf(mode) !== -1 && live.length) return live;
            if (writeActive.length) return writeActive;
            var maxReads = cfg.settings.maxConcurrentRuns || 2;
            return live.length >= maxReads ? live : [];
        }

        function contextFactory(executionId, mode, writeAllowed, isCancelled, real) {
            var data = DataManager.create({ record: ns.record, logger: logger, writeAllowed: writeAllowed && mode === C.MODES.SANDBOX_WRITE, executionId: executionId });
            // REAL_TRANSACTION: one helper per test, only for an authorized run with stored targets.
            var realFactory = (mode === C.MODES.REAL_TRANSACTION && writeAllowed && real) ? function (test) {
                return RealTx.create({ record: ns.record, search: ns.search, runtime: runtime, https: ns.https, logger: logger, cfg: cfg,
                    executionId: executionId, testId: test.id, restore: real.restore !== false, targets: real.targets || {}, reason: real.reason,
                    canWait: function () { return governance.canSpend(50) && !isCancelled(); } });
            } : null;
            return {
                data: data,
                factory: Context.createFactory({
                    executionId: executionId, mode: mode, environment: cfg.environment, config: cfg, data: data, user: facts().user,
                    fixtures: Fixtures, governance: governance, logger: logger, isCancelled: isCancelled, realFactory: realFactory,
                    fcpFactory: function (metrics) {
                        return Adapter.create({ libs: FcpModules, search: ns.search, record: ns.record, format: ns.format, runtime: runtime,
                            https: ns.https, log: ns.log, config: cfg, metrics: metrics });
                    }
                })
            };
        }

        function writeAllowedFor(mode) {
            if (mode === C.MODES.REAL_TRANSACTION) return Config.realTransactionEnabled(cfg);
            return mode === C.MODES.SANDBOX_WRITE && cfg.environment === 'SANDBOX' && cfg.allowWrite === true;
        }

        /**
         * Runs (part of) a plan.
         * @param {Object} x { executionId, executionRecordId, mode, plan, completed, timeBudgetMs, persist, source }
         * @returns {{results:Array, stopReason:string|null, remainingIds:Array, completed:Array}}
         */
        function runSlice(x) {
            var done = {};
            (x.completed || []).forEach(function (id) { done[id] = true; });
            var tests = x.plan.serverIds.filter(function (id) { return !done[id]; }).map(function (id) { return registry.get(id); }).filter(Boolean);
            var lastCancelCheck = 0, cancelled = false;
            function isCancelled() {
                if (!x.executionRecordId || !x.persist) return false;
                if (Date.now() - lastCancelCheck < 5000) return cancelled;
                lastCancelCheck = Date.now();
                try { cancelled = history.isCancelRequested(x.executionRecordId); } catch (e) { cancelled = false; }
                return cancelled;
            }
            var ctx = contextFactory(x.executionId, x.mode, writeAllowedFor(x.mode), isCancelled, x.plan && x.plan.real);
            var index = {};
            registry.all().forEach(function (t) { index[t.id] = t; });
            var completed = (x.completed || []).slice();
            var previousResults = x.previousStatuses || {};
            var saveErrors = [];
            var run = Runner.runTests({
                tests: tests, mode: x.mode, environment: cfg.environment, contextFactory: ctx.factory, governance: governance,
                reserveUnits: cfg.reserveUnits, maxDurationMs: x.timeBudgetMs, isCancelled: isCancelled, testIndex: index,
                previousResults: previousResults,
                onResult: function (r) {
                    completed.push(r.testId);
                    if (x.persist && x.executionRecordId) {
                        try { history.saveResult(x.executionRecordId, x.executionId, r, x.source || 'netsuite'); } catch (e) { saveErrors.push({ testId: r.testId, error: Security.sanitiseMessage(e.message) }); }
                    }
                }
            });
            return { results: run.results, stopReason: run.stopReason || null, remainingIds: (run.remaining || []).map(function (t) { return t.id || t; }),
                completed: completed, saveErrors: saveErrors };
        }

        /** Summary of everything stored for an execution (server + external results). */
        function storedSummary(execution) {
            var rows = history.resultSummaries(execution.executionId);
            var latest = {};
            rows.forEach(function (r) { latest[r.testId] = r; });
            var results = Object.keys(latest).map(function (k) { return latest[k]; });
            var planned = (execution.plan && execution.plan.externalIds) || [];
            var pendingExternal = planned.filter(function (id) { return !latest[id]; }).length;
            return { results: results, pendingExternal: pendingExternal };
        }

        function finalise(execution, stopReason, extra) {
            var stored = storedSummary(execution);
            var status = Reporter.executionStatus(stored.results, { stopReason: stopReason, pendingExternal: stored.pendingExternal, fatal: extra && extra.fatal });
            var summary = {
                summary: Reporter.summarise(stored.results), modules: Reporter.byModule(stored.results),
                performance: Reporter.performance(stored.results, governance.remaining()),
                stopReason: stopReason || null, pendingExternal: stored.pendingExternal, finishedAt: new Date().toISOString(),
                error: extra && extra.error ? extra.error : null
            };
            var values = { status: status, summary: summary };
            if (C.TERMINAL_EXECUTION_STATUSES.indexOf(status) !== -1) values.finished = new Date();
            history.updateExecution(execution.recordId, values);
            logger.audit('Execution finalised', { executionId: execution.executionId, status: status, summary: summary.summary });
            return { status: status, summary: summary };
        }

        /** Queues the asynchronous worker for an execution record. */
        function queue(executionRecordId, engineName) {
            var name = String(engineName || cfg.settings.engine || 'SCHEDULED').toUpperCase();
            var isMr = name === 'MAP_REDUCE';
            var def = isMr ? C.SCRIPTS.MAP_REDUCE : C.SCRIPTS.SCHEDULED;
            var params = {};
            params[isMr ? 'custscript_sd_dfcpt_mr_exec' : 'custscript_sd_dfcpt_ss_exec'] = executionRecordId;
            // deploymentId is omitted on purpose: NetSuite then picks a free deployment of the script,
            // so a second execution does not fail while the first deployment is busy.
            var t = ns.task.create({ taskType: isMr ? ns.task.TaskType.MAP_REDUCE : ns.task.TaskType.SCHEDULED_SCRIPT, scriptId: def.scriptId, params: params });
            var taskId = t.submit();
            history.updateExecution(executionRecordId, { taskId: taskId, engine: name });
            return { taskId: taskId, engine: name };
        }

        return {
            cfg: cfg, registry: registry, logger: logger, history: history, governance: governance, facts: facts,
            plan: plan, conflicts: conflicts, runSlice: runSlice, finalise: finalise, queue: queue, storedSummary: storedSummary,
            writeAllowedFor: writeAllowedFor, contextFactory: contextFactory, PLAN_VERSION: PLAN_VERSION
        };
    }

    return { create: create, criteriaFor: criteriaFor };
});
