/**
 * @NApiVersion 2.1
 * @NScriptType Restlet
 * @NModuleScope SameAccount
 *
 * Dynamic FCP Automated Testing Framework - RESTlet controller.
 *
 * GET  ?action=<GET action>&...           discovery, status, results, history
 * POST { "action": "<POST action>", ... } runs and framework administration
 *
 * Every call:
 *  1. is matched against an explicit allow-list per HTTP method;
 *  2. has its parameters validated against a per-action schema (unknown
 *     parameters are rejected);
 *  3. is authorized by role, environment and server switches (dfcpt_security);
 *  4. is answered in one response envelope (success, action, environment,
 *     frameworkVersion, timestamp, data or error).
 *
 * A REST call that succeeds returns success=true even when tests failed; the
 * test outcome is in status/summary. success=false means the request itself
 * was rejected or failed.
 *
 * Long runs never keep the request open: above syncMaxTests tests, above the
 * remaining governance, or with async=true, the run is queued (Scheduled
 * Script or Map/Reduce) and the response carries the executionId.
 *
 * No eval, no Function, no caller-supplied SQL, no module loaded from a
 * request value.
 */
define(['N/runtime', 'N/search', 'N/record', 'N/https', 'N/format', 'N/log', 'N/task', 'N/scriptTypes/restlet',
    './core/dfcpt_constants', './core/dfcpt_engine', './core/dfcpt_security', './core/dfcpt_config', './core/dfcpt_reporter',
    './core/dfcpt_baseline', './core/dfcpt_metrics', './core/dfcpt_data_manager', './core/dfcpt_history',
    './fixtures/dfcpt_scenarios', './fixtures/dfcpt_feature_inventory', './fixtures/dfcpt_business_rules'],
function (runtime, search, record, https, format, log, task, restlet, C, Engine, Security, Config, Reporter, Baseline, Metrics,
    DataManager, History, Scenarios, FeatureInventory, BusinessRules) {

    var NS = { runtime: runtime, search: search, record: record, https: https, format: format, log: log, task: task };
    var S = C.TEST_STATUS;
    var E = C.EXECUTION_STATUS;

    // ---------------------------------------------------------------- envelope

    function envelope(engine, action, ok, body) {
        return Object.assign({
            success: ok,
            action: action || null,
            environment: engine ? engine.cfg.environment : null,
            frameworkVersion: C.FRAMEWORK_VERSION,
            timestamp: new Date().toISOString()
        }, body || {});
    }

    function fail(engine, action, error) {
        return envelope(engine, action, false, { error: error });
    }

    function pageArgs(engine, p) {
        return { page: Number(p.page) || 1, pageSize: Number(p.pageSize) || engine.cfg.settings.defaultPageSize || 100 };
    }

    function requirePersistence(engine) {
        return engine.cfg.persistResults ? null : { code: 'PERSISTENCE_DISABLED', message: 'Result persistence is disabled on this deployment (custscript_sd_dfcpt_persist).' };
    }

    function findExecutionOrFail(engine, executionId) {
        var ex = engine.history.findExecution(executionId);
        return ex ? { execution: ex } : { error: { code: 'EXECUTION_NOT_FOUND', message: 'No execution ' + executionId + '.' } };
    }

    // --------------------------------------------------------------- GET

    var GET = {
        health: function (engine) {
            var problems = engine.registry.problems();
            var persistence = { enabled: engine.cfg.persistResults, recordsAvailable: null };
            if (engine.cfg.persistResults) {
                try { search.create({ type: C.RECORDS.EXECUTION.type, columns: ['internalid'] }).run().getRange({ start: 0, end: 1 }); persistence.recordsAvailable = true; } catch (e) { persistence.recordsAvailable = false; persistence.error = Security.sanitiseMessage(e.message); }
            }
            var all = engine.registry.all();
            var degraded = problems.length > 0 || persistence.recordsAvailable === false || !!engine.cfg.settingsError;
            return {
                status: degraded ? 'DEGRADED' : 'OK',
                account: { environment: engine.cfg.environment, accountId: engine.cfg.accountId },
                registry: { tests: all.length, server: all.filter(function (t) { return !t.external; }).length,
                    external: all.filter(function (t) { return t.external; }).length, problems: problems },
                persistence: persistence,
                governance: engine.governance.snapshot(),
                settingsError: engine.cfg.settingsError || null,
                settingsWarnings: engine.cfg.settingsWarnings || [],
                modes: Object.keys(C.MODES),
                fcpModulesLoaded: true
            };
        },

        listModules: function (engine) { return { modules: engine.registry.modules() }; },

        listTests: function (engine, p) {
            var list = engine.registry.select({ modules: p.module ? [p.module] : [], types: p.type ? [p.type] : [], tags: p.tag ? [p.tag] : [] })
                .map(engine.registry.describe);
            var pg = pageArgs(engine, p);
            return { tests: Reporter.paginate(list, pg.page, pg.pageSize) };
        },

        getTest: function (engine, p) {
            var t = engine.registry.get(p.testId);
            if (!t) return { error: { code: 'TEST_NOT_FOUND', message: 'No test ' + p.testId + '.' } };
            var dependents = engine.registry.all().filter(function (x) { return x.dependencies.indexOf(t.id) !== -1; }).map(function (x) { return x.id; });
            var rules = BusinessRules.rules.filter(function (r) { return t.businessRules.indexOf(r.id) !== -1; });
            return { test: Object.assign(engine.registry.describe(t), { dependents: dependents, businessRuleDetails: rules, diagnosticHints: t.diagnosticHints }) };
        },

        getCoverage: function (engine) {
            var latest = {};
            var sources = [];
            if (engine.cfg.persistResults) {
                var recent = engine.history.listExecutions({ pageSize: 10 }).items;
                recent.forEach(function (ex) {
                    if (!engine.governance.canSpend(30)) return;
                    sources.push(ex.executionId);
                    engine.history.resultSummaries(ex.executionId).forEach(function (r) { if (!latest[r.testId]) latest[r.testId] = r.status; });
                });
            }
            var cov = Reporter.coverage(engine.registry.all(), latest, FeatureInventory.features);
            cov.statusSources = sources;
            return { coverage: cov };
        },

        getExecutionStatus: function (engine, p) {
            var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
            var ex = f.execution;
            var total = ((ex.plan && ex.plan.serverIds) || []).length;
            var done = ((ex.plan && ex.plan.completed) || []).length;
            var taskStatus = null;
            if (ex.taskId) { try { taskStatus = task.checkStatus({ taskId: ex.taskId }).status; } catch (e) { taskStatus = 'UNKNOWN'; } }
            return {
                executionId: ex.executionId, status: ex.status, mode: ex.mode, engine: ex.engine, taskId: ex.taskId || null, taskStatus: taskStatus,
                cancelRequested: ex.cancelRequested, started: ex.started, finished: ex.finished,
                progress: { serverTests: total, completed: done, externalPending: ex.summary ? ex.summary.pendingExternal : ((ex.plan && ex.plan.externalIds) || []).length },
                summary: ex.summary ? ex.summary.summary : null
            };
        },

        getExecutionResults: function (engine, p) {
            var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
            var rows = engine.history.resultSummaries(p.executionId).filter(function (r) {
                return (!p.status || r.status === String(p.status).toUpperCase()) && (!p.module || r.module === String(p.module).toUpperCase());
            });
            var compact = !(p.compact === false || p.compact === 'false');
            var pg = pageArgs(engine, p);
            if (!compact) pg.pageSize = Math.min(pg.pageSize, 50);
            var page = Reporter.paginate(rows, pg.page, pg.pageSize);
            if (!compact) {
                page.items = page.items.map(function (r) {
                    if (!engine.governance.canSpend(10)) return Object.assign({ payloadOmitted: 'governance' }, r);
                    return Object.assign({}, r, { detail: engine.history.loadResultPayload(r.recordId) });
                });
            }
            return { executionId: p.executionId, status: f.execution.status, summary: f.execution.summary, results: page };
        },

        getExecutionHistory: function (engine, p) {
            var e = requirePersistence(engine); if (e) return { error: e };
            var pg = pageArgs(engine, p);
            return { executions: engine.history.listExecutions({ page: pg.page, pageSize: pg.pageSize, status: p.status ? String(p.status).toUpperCase() : null }) };
        },

        getFailedTests: function (engine, p) {
            var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
            var rows = engine.history.resultSummaries(p.executionId).filter(function (r) { return r.status === S.FAILED || r.status === S.ERROR; });
            var pg = pageArgs(engine, p);
            var page = Reporter.paginate(rows, pg.page, Math.min(pg.pageSize, 50));
            page.items = page.items.map(function (r) {
                if (!engine.governance.canSpend(10)) return Object.assign({ payloadOmitted: 'governance' }, r);
                var d = engine.history.loadResultPayload(r.recordId) || {};
                return { testId: r.testId, module: r.module, status: r.status, priority: r.priority, reason: d.reason, expected: d.expected,
                    actual: d.actual, failedAssertions: (d.assertions || []).filter(function (a) { return a.status !== 'PASSED'; }),
                    error: d.error, diagnostics: d.diagnostics || null, source: r.source };
            });
            return { executionId: p.executionId, failed: page };
        },

        getPerformanceMetrics: function (engine, p) {
            var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
            var rows = engine.history.resultSummaries(p.executionId).filter(function (r) { return r.status === S.PASSED || r.status === S.FAILED || r.status === S.ERROR; });
            var byModule = {};
            rows.forEach(function (r) { (byModule[r.module] = byModule[r.module] || []).push(r); });
            function statsOf(list) {
                return { durationMs: Metrics.stats(list.map(function (r) { return r.durationMs; })),
                    governanceUnits: Metrics.stats(list.filter(function (r) { return typeof r.governanceUsed === 'number'; }).map(function (r) { return r.governanceUsed; })) };
            }
            return {
                executionId: p.executionId,
                overall: statsOf(rows),
                modules: Object.keys(byModule).sort().map(function (m) { return Object.assign({ module: m, tests: byModule[m].length }, statsOf(byModule[m])); }),
                slowest: rows.slice().sort(function (a, b) { return b.durationMs - a.durationMs; }).slice(0, 10)
                    .map(function (r) { return { testId: r.testId, durationMs: r.durationMs, governanceUsed: r.governanceUsed, source: r.source }; }),
                note: 'Durations and governance units are the values measured per test. p95 is reported only with at least 20 samples.'
            };
        },

        getDependencies: function (engine, p) {
            var list = p.testId ? [engine.registry.get(p.testId)].filter(Boolean) : engine.registry.select({ modules: p.module ? [p.module] : [] });
            if (!list.length) return { error: { code: 'TEST_NOT_FOUND', message: 'Nothing matches the request.' } };
            return {
                tests: list.map(function (t) {
                    return { id: t.id, module: t.module, dependsOn: t.dependencies,
                        dependents: engine.registry.all().filter(function (x) { return x.dependencies.indexOf(t.id) !== -1; }).map(function (x) { return x.id; }),
                        sourceRefs: t.sourceRefs, businessRules: t.businessRules };
                })
            };
        },

        getConfiguration: function (engine) {
            return { configuration: Config.publicView(engine.cfg), scenarios: Object.keys(Scenarios.SCENARIOS).map(function (k) {
                return { scenarioId: k, description: Scenarios.SCENARIOS[k].description, tests: Scenarios.SCENARIOS[k].testIds.length };
            }), dataSets: Object.keys(Scenarios.DATA_SETS).map(function (k) { return { scenarioId: k, description: Scenarios.DATA_SETS[k].description }; }) };
        },

        getBusinessRules: function (engine, p) {
            var m = p.module ? String(p.module).toUpperCase() : null;
            return { rules: BusinessRules.rules.filter(function (r) { return !m || r.module === m; }) };
        }
    };

    // --------------------------------------------------------------- runs

    /** Allow-list pre-check of REAL_TRANSACTION targets (work orders and work centers). Planning records are checked per test. */
    function realTargetsNotAllowed(cfg, targets) {
        var rt = (cfg.settings && cfg.settings.realTransaction) || {};
        var wos = (rt.workOrderIds || []).map(String);
        var wcs = (rt.workCenterIds || []).map(String);
        var bad = [];
        if (targets.workOrderId != null && wos.indexOf(String(targets.workOrderId)) === -1) bad.push({ target: 'workOrderId', value: String(targets.workOrderId) });
        if (targets.workCenterId != null && wcs.indexOf(String(targets.workCenterId)) === -1) bad.push({ target: 'workCenterId', value: String(targets.workCenterId) });
        return bad;
    }

    function startRun(engine, action, p, auth) {
        var mode = auth.mode;
        var plan = engine.plan(action, p);
        if (plan.error) return { error: plan.error };
        if (mode === C.MODES.E2E && !plan.externalIds.length) {
            // E2E: nothing runs in NetSuite; the execution only waits for external (Node/Playwright) results.
            return { error: { code: 'NOTHING_TO_RUN', message: 'E2E mode needs at least one external test in the selection.' } };
        }
        var real = mode === C.MODES.REAL_TRANSACTION;
        if (real) {
            if (!plan.serverIds.length) {
                return { error: { code: 'NOTHING_TO_RUN', message: 'REAL_TRANSACTION mode needs at least one server test in the selection.' } };
            }
            var notAllowed = realTargetsNotAllowed(engine.cfg, p.targets || {});
            if (notAllowed.length) {
                return { error: { code: 'REAL_TARGET_NOT_ALLOWED', message: 'Target record(s) are not in the server allow-list (settings.realTransaction).', details: notAllowed } };
            }
        }
        var f = engine.facts();
        // REAL_TRANSACTION always runs asynchronously: completions and planning sync need waits that a RESTlet request must not hold.
        var wantAsync = real || p.async === true || p.async === 'true' || plan.serverIds.length > engine.cfg.syncMaxTests ||
            !engine.governance.canSpend(plan.estimatedUnits + 200);
        var needsRecord = engine.cfg.persistResults;
        if ((wantAsync || mode === C.MODES.E2E) && !needsRecord) {
            return { error: { code: 'PERSISTENCE_DISABLED', message: 'Asynchronous and E2E runs need result persistence (custscript_sd_dfcpt_persist).' } };
        }
        var conflicts = engine.conflicts(mode);
        if (conflicts.length) {
            return { error: { code: 'CONCURRENT_EXECUTION', message: 'An incompatible execution is active.', details: conflicts.map(function (c) { return { executionId: c.executionId, status: c.status, mode: c.mode }; }) } };
        }

        var executionId = History.newExecutionId();
        engine.logger.setExecution(executionId);
        var storedPlan = {
            version: engine.PLAN_VERSION, action: action, scenario: plan.scenario, mode: mode,
            serverIds: mode === C.MODES.E2E ? [] : plan.serverIds, externalIds: plan.externalIds, completed: [],
            cfg: engine.cfg, userId: f.user.id, role: f.user.roleId || f.user.role, continuations: 0,
            request: { action: action, module: p.module || null, testId: p.testId || null, scenarioId: p.scenarioId || null, label: p.label || null }
        };
        if (real) {
            storedPlan.real = { targets: p.targets || {}, restore: auth.restore !== false, reason: String(p.writeReason || '').slice(0, 300) };
            storedPlan.request.targets = storedPlan.real.targets;
            storedPlan.request.restore = storedPlan.real.restore;
        }
        var recordId = null;
        if (needsRecord) {
            recordId = engine.history.createExecution({
                executionId: executionId, status: wantAsync ? E.QUEUED : E.RUNNING, mode: mode, environment: engine.cfg.environment,
                userId: f.user.id, role: f.user.roleId || f.user.role, commit: p.commit || '', engine: wantAsync ? (real ? 'SCHEDULED' : String(p.engine || engine.cfg.settings.engine).toUpperCase()) : 'SYNC',
                request: storedPlan.request, plan: storedPlan
            });
        }
        engine.logger.audit('Execution created', { executionId: executionId, action: action, mode: mode, serverTests: storedPlan.serverIds.length, externalTests: storedPlan.externalIds.length, async: wantAsync,
            real: real ? { targets: storedPlan.real.targets, restore: storedPlan.real.restore, reason: storedPlan.real.reason, userId: f.user.id, role: f.user.roleId || f.user.role } : undefined });

        if (mode === C.MODES.E2E || (!storedPlan.serverIds.length && storedPlan.externalIds.length)) {
            var ex0 = { recordId: recordId, executionId: executionId, plan: storedPlan };
            var fin0 = engine.finalise(ex0, null);
            return { executionId: executionId, mode: mode, status: fin0.status, async: false, plan: { serverTests: 0, externalTests: storedPlan.externalIds.length, externalIds: storedPlan.externalIds },
                summary: fin0.summary.summary, message: 'Waiting for the external runner to send results with registerExternalResults.' };
        }

        if (wantAsync) {
            try {
                var q = engine.queue(recordId, real ? 'SCHEDULED' : p.engine);
                return { executionId: executionId, mode: mode, status: E.QUEUED, async: true, engine: q.engine, taskId: q.taskId,
                    plan: { serverTests: storedPlan.serverIds.length, externalTests: storedPlan.externalIds.length, estimatedUnits: plan.estimatedUnits },
                    next: 'GET action=getExecutionStatus&executionId=' + executionId };
            } catch (qe) {
                engine.history.updateExecution(recordId, { status: E.FAILED, finished: new Date(), summary: { error: Security.sanitiseError(qe, engine.cfg.environment) } });
                return { error: { code: 'QUEUE_FAILED', message: 'Could not queue the asynchronous run: ' + Security.sanitiseMessage(qe.message) }, executionId: executionId };
            }
        }

        // Synchronous slice within the request budget.
        var slice = engine.runSlice({ executionId: executionId, executionRecordId: recordId, mode: mode, plan: storedPlan, completed: [],
            timeBudgetMs: engine.cfg.syncMaxMs, persist: needsRecord });
        var out = {
            executionId: executionId, mode: mode, async: false,
            plan: { serverTests: storedPlan.serverIds.length, externalTests: storedPlan.externalIds.length, externalIds: storedPlan.externalIds },
            saveErrors: slice.saveErrors
        };
        if (slice.stopReason === 'TIME_BUDGET' || slice.stopReason === 'GOVERNANCE_RESERVE') {
            storedPlan.completed = slice.completed;
            if (needsRecord) {
                engine.history.updateExecution(recordId, { plan: storedPlan, status: E.QUEUED });
                try {
                    var q2 = engine.queue(recordId, real ? 'SCHEDULED' : p.engine);
                    out.status = E.QUEUED; out.async = true; out.continuation = { reason: slice.stopReason, remaining: slice.remainingIds.length, taskId: q2.taskId, engine: q2.engine };
                } catch (qe2) {
                    var finT = engine.finalise({ recordId: recordId, executionId: executionId, plan: storedPlan }, slice.stopReason, { error: Security.sanitiseMessage(qe2.message) });
                    out.status = finT.status; out.continuationError = Security.sanitiseMessage(qe2.message);
                }
            } else {
                out.status = E.TIMEOUT;
            }
        } else if (needsRecord) {
            storedPlan.completed = slice.completed;
            engine.history.updateExecution(recordId, { plan: storedPlan });
            var fin = engine.finalise({ recordId: recordId, executionId: executionId, plan: storedPlan }, slice.stopReason);
            out.status = fin.status;
        } else {
            out.status = Reporter.executionStatus(slice.results, { stopReason: slice.stopReason, pendingExternal: storedPlan.externalIds.length });
        }
        out.summary = Reporter.summarise(slice.results);
        out.performance = Reporter.performance(slice.results, engine.governance.remaining());
        out.modules = Reporter.byModule(slice.results);
        var compact = p.compact === true || p.compact === 'true';
        var pg = pageArgs(engine, p);
        out.results = Reporter.paginate(compact ? slice.results.map(Reporter.compact) : slice.results, pg.page, pg.pageSize);
        return out;
    }

    // --------------------------------------------------------------- POST

    var RUN_ACTIONS = ['runAll', 'runModule', 'runTest', 'runSuite', 'runRegression', 'runIntegration', 'runPerformance',
        'runDataIntegrity', 'runSmokeTests', 'runFailedTests', 'validateScenario'];

    var POST = {
        compareExecutions: function (engine, p) {
            var e = requirePersistence(engine); if (e) return { error: e };
            var current = findExecutionOrFail(engine, p.currentExecutionId); if (current.error) return current;
            var baseSnap, baseId;
            if (p.useActiveBaseline === true || p.useActiveBaseline === 'true') {
                var bl = engine.history.activeBaseline();
                if (!bl) return { error: { code: 'NO_BASELINE', message: 'No approved baseline. Approve one with approveBaseline.' } };
                baseSnap = bl.snapshot; baseId = bl.executionId;
            } else {
                var base = findExecutionOrFail(engine, p.baseExecutionId); if (base.error) return base;
                baseSnap = Baseline.snapshot(engine.history.resultSummaries(p.baseExecutionId)); baseId = p.baseExecutionId;
            }
            var curSnap = Baseline.snapshot(engine.history.resultSummaries(p.currentExecutionId));
            var cmp = Baseline.compare(baseSnap, curSnap, {
                perfThresholdPct: p.perfThresholdPct !== undefined ? Number(p.perfThresholdPct) : engine.cfg.settings.performance.regressionThresholdPct,
                registeredIds: engine.registry.all().map(function (t) { return t.id; })
            });
            return { baseExecutionId: baseId, currentExecutionId: p.currentExecutionId, usedActiveBaseline: !!(p.useActiveBaseline === true || p.useActiveBaseline === 'true'), comparison: cmp };
        },

        approveBaseline: function (engine, p) {
            var e = requirePersistence(engine); if (e) return { error: e };
            var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
            if (C.TERMINAL_EXECUTION_STATUSES.indexOf(f.execution.status) === -1 && f.execution.status !== E.WAITING_EXTERNAL_RUNNER) {
                return { error: { code: 'EXECUTION_NOT_FINISHED', message: 'Only a finished execution can become the baseline (status ' + f.execution.status + ').' } };
            }
            var snap = Baseline.snapshot(engine.history.resultSummaries(p.executionId));
            var res = engine.history.approveBaseline(f.execution, snap, engine.facts().user.id, p.note);
            engine.logger.audit('Baseline approved', { executionId: p.executionId, note: p.note });
            return { baseline: { executionId: p.executionId, tests: Object.keys(snap || {}).length, recordId: res.baselineRecordId, previousDeactivated: res.deactivated },
                note: 'Failures in the baseline remain failures: comparisons report them as EXISTING_FAILURE, never as expected results.' };
        },

        cancelExecution: function (engine, p) {
            var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
            if (C.TERMINAL_EXECUTION_STATUSES.indexOf(f.execution.status) !== -1) {
                return { error: { code: 'NOT_CANCELLABLE', message: 'Execution already finished with status ' + f.execution.status + '.' } };
            }
            engine.history.requestCancel(f.execution.recordId);
            engine.logger.audit('Cancellation requested', { executionId: p.executionId });
            return { executionId: p.executionId, status: E.CANCEL_REQUESTED,
                note: 'Cancellation is cooperative: the worker stops before its next test. Results already saved are kept.' };
        },

        registerExternalResults: function (engine, p) {
            var e = requirePersistence(engine); if (e) return { error: e };
            var invalid = [], accepted = [];
            p.results.forEach(function (r, i) {
                var t = r && engine.registry.get(r.testId);
                var status = r && String(r.status || '').toUpperCase();
                if (!t) invalid.push({ index: i, testId: r && r.testId, problem: 'Unknown test id' });
                else if (!t.external) invalid.push({ index: i, testId: r.testId, problem: 'Server test: results come from NetSuite, not from the runner' });
                else if (!S[status]) invalid.push({ index: i, testId: r.testId, problem: 'Unknown status' });
                else accepted.push({ testId: t.id, module: t.module, name: t.name, priority: t.priority, status: status,
                    durationMs: Math.max(0, Number(r.durationMs) || 0), reason: r.reason ? Security.sanitiseMessage(r.reason).slice(0, 500) : null,
                    cases: Array.isArray(r.cases) ? r.cases.slice(0, 50).map(function (c) {
                        return { title: Security.sanitiseMessage(c.title).slice(0, 300), status: String(c.status || ''), failure: c.failure ? Security.sanitiseMessage(c.failure).slice(0, 2000) : null };
                    }) : [],
                    evidence: Array.isArray(r.evidence) ? r.evidence.slice(0, 20).map(function (x) { return Security.sanitiseMessage(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 500); }) : [],
                    governanceUsed: null, source: p.runner, diagnostics: t.diagnosticHints && (status === S.FAILED || status === S.ERROR)
                        ? { possibleCause: t.diagnosticHints.possibleCause, causeStatus: 'HYPOTHESIS', sourceRefs: t.sourceRefs } : null });
            });
            if (!accepted.length) return { error: { code: 'INVALID_RESULTS', message: 'No valid result in the request.', details: invalid.slice(0, 50) } };

            var ex;
            if (p.executionId) {
                var f = findExecutionOrFail(engine, p.executionId); if (f.error) return f;
                ex = f.execution;
                if (C.TERMINAL_EXECUTION_STATUSES.indexOf(ex.status) !== -1 && ex.status !== E.COMPLETED && ex.status !== E.COMPLETED_WITH_FAILURES) {
                    return { error: { code: 'EXECUTION_CLOSED', message: 'Execution ended with status ' + ex.status + '.' } };
                }
            } else {
                var fa = engine.facts();
                var newId = History.newExecutionId();
                var planEx = { version: engine.PLAN_VERSION, action: 'registerExternalResults', mode: C.MODES.E2E, serverIds: [], completed: [],
                    externalIds: accepted.map(function (a) { return a.testId; }), userId: fa.user.id, role: fa.user.roleId, request: { runner: p.runner } };
                var recId = engine.history.createExecution({ executionId: newId, status: E.RUNNING, mode: C.MODES.E2E, environment: engine.cfg.environment,
                    userId: fa.user.id, role: fa.user.roleId || fa.user.role, commit: p.commit || '', engine: 'EXTERNAL', request: planEx.request, plan: planEx });
                ex = { recordId: recId, executionId: newId, plan: planEx };
            }
            var saved = 0, saveErrors = [];
            accepted.forEach(function (r) {
                if (!engine.governance.canSpend(15)) { saveErrors.push({ testId: r.testId, error: 'governance reserve reached' }); return; }
                try { engine.history.saveResult(ex.recordId, ex.executionId, r, 'external:' + p.runner); saved++; } catch (se) { saveErrors.push({ testId: r.testId, error: Security.sanitiseMessage(se.message) }); }
            });
            var fin = engine.finalise(ex, null);
            engine.logger.audit('External results registered', { executionId: ex.executionId, runner: p.runner, saved: saved, invalid: invalid.length });
            return { executionId: ex.executionId, status: fin.status, saved: saved, invalid: invalid, saveErrors: saveErrors, summary: fin.summary.summary };
        },

        prepareTestData: function (engine, p, auth) {
            var id = p.scenarioId || 'DOWNTIME_PROBE';
            var ds = Scenarios.DATA_SETS[id];
            if (!ds) return { error: { code: 'UNKNOWN_SCENARIO', message: 'Known data sets: ' + Object.keys(Scenarios.DATA_SETS).join(', ') } };
            var wc = engine.cfg.settings.testWorkCenterId;
            if (!wc) return { error: { code: 'TEST_DATA_NOT_CONFIGURED', message: 'settings.testWorkCenterId is not configured.' } };
            var executionId = History.newExecutionId();
            var data = DataManager.create({ record: record, logger: engine.logger, writeAllowed: engine.writeAllowedFor(C.MODES.SANDBOX_WRITE) && auth.write, executionId: executionId });
            var start = new Date(Date.now() + 365 * 86400000); start.setUTCHours(2, 0, 0, 0);
            var entry = data.createRecord('prepareTestData', 'customrecord_sd_dfcp_plan_record', {
                name: 'Downtime - ' + data.marker(id), custrecord_sd_dfcp_plan_wc: wc, custrecord_sd_dfcp_plan_start: start,
                custrecord_sd_dfcp_plan_end: new Date(start.getTime() + 3600000), custrecord_sd_dfcp_plan_expt_hours: 1
            });
            engine.logger.audit('Test data created', { executionId: executionId, dataSet: id, reason: p.writeReason, record: entry });
            return { executionId: executionId, dataSet: id, created: [entry], cleanup: 'POST cleanupTestData with executionId=' + executionId };
        },

        cleanupTestData: function (engine, p, auth) {
            if (!(engine.writeAllowedFor(C.MODES.SANDBOX_WRITE) && auth.write)) return { error: { code: 'WRITE_DISABLED', message: 'Cleanup needs SANDBOX_WRITE authorization.' } };
            var marker = 'Downtime - ' + C.TEST_DATA_MARKER + '-' + (p.executionId || '');
            var rows = search.create({ type: 'customrecord_sd_dfcp_plan_record',
                filters: [['name', 'startswith', marker], 'AND', ['custrecord_sd_dfcp_plan_wo', 'anyof', '@NONE@']], columns: ['name'] })
                .run().getRange({ start: 0, end: 200 });
            var report = rows.map(function (r) {
                if (!engine.governance.canSpend(10)) return { id: r.id, outcome: 'NOT_ATTEMPTED', reason: 'governance reserve' };
                try { record.delete({ type: 'customrecord_sd_dfcp_plan_record', id: r.id }); return { id: r.id, name: r.getValue('name'), outcome: 'DELETED' }; } catch (de) { return { id: r.id, outcome: 'DELETE_FAILED', reason: Security.sanitiseMessage(de.message) }; }
            });
            engine.logger.audit('Test data cleanup', { marker: marker, reason: p.writeReason, results: report.length });
            return { marker: marker, found: rows.length, results: report, leftovers: report.filter(function (r) { return r.outcome !== 'DELETED'; }),
                note: 'Only planning records named "Downtime - FCPTEST-..." without a work order are touched.' };
        }
    };

    // --------------------------------------------------------------- dispatch

    function handle(method, params, bodySize) {
        var engine = null;
        var action = params && params.action;
        try {
            engine = Engine.create(NS, { scriptKind: 'RESTLET' });
            var auth = Security.authorize({ method: method, action: action, params: params, bodySize: bodySize }, engine.facts(), engine.cfg);
            if (!auth.ok) {
                engine.logger.audit('Request rejected', { action: String(action).slice(0, 40), code: auth.error.code });
                return fail(engine, action, auth.error);
            }
            var out;
            if (method === 'GET') out = GET[action](engine, params, auth);
            else if (RUN_ACTIONS.indexOf(action) !== -1) out = startRun(engine, action, params, auth);
            else out = POST[action](engine, params, auth);
            if (out && out.error) return fail(engine, action, out.error);
            return envelope(engine, action, true, Object.assign(out || {}, { governance: engine.governance.snapshot(), audit: engine.logger.auditTrail() }));
        } catch (e) {
            try { log.error({ title: '[DFCPT] Unhandled error in ' + String(action).slice(0, 40), details: Security.sanitiseMessage(e.message) }); } catch (ignored) { /* logging must not mask the error */ }
            return fail(engine, action, Object.assign({ code: 'UNEXPECTED_ERROR' }, Security.sanitiseError(e, engine ? engine.cfg.environment : 'PRODUCTION')));
        }
    }

    /**
     * Every response is a JSON document with Content-Type: application/json.
     *
     * By default NetSuite uses the request's Content-Type for the response and
     * rejects an object return value when that type is not JSON
     * (INVALID_RETURN_DATA_FORMAT, typical for GET requests without a
     * Content-Type header). restlet.createResponse (N/scriptTypes/restlet,
     * since 2024.1) sets the response Content-Type explicitly, so the caller
     * always receives JSON whatever headers it sent.
     */
    var JSON_CONTENT_TYPE = 'application/json';

    function respond(response) {
        return restlet.createResponse({ content: JSON.stringify(response), contentType: JSON_CONTENT_TYPE });
    }

    function get(requestParams) {
        var params = Object.assign({}, requestParams || {});
        return respond(handle('GET', params, JSON.stringify(params).length));
    }

    function post(requestBody) {
        var body = requestBody;
        var size = typeof body === 'string' ? body.length : JSON.stringify(body || {}).length;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) { return respond(fail(null, null, { code: 'INVALID_JSON', message: 'Body must be JSON (Content-Type: application/json).' })); }
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return respond(fail(null, null, { code: 'INVALID_JSON', message: 'Body must be a JSON object.' }));
        return respond(handle('POST', body, size));
    }

    return { get: get, post: post };
});
