/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Builds summaries, module breakdowns, execution status and paginated
 * responses. Success metrics and coverage metrics are kept apart:
 *   passRate = passed / (passed + failed + errors) * 100, null when nothing ran.
 *   coverage is computed separately from the registry (see coverage()).
 *
 * Pure module: no NetSuite APIs.
 */
define(['./dfcpt_constants'], function (C) {
    var S = C.TEST_STATUS;
    var E = C.EXECUTION_STATUS;

    function round2(n) { return Math.round(n * 100) / 100; }

    function summarise(results) {
        var s = { total: 0, passed: 0, failed: 0, errors: 0, skipped: 0, blocked: 0, notImplemented: 0, notApplicable: 0, passRate: null };
        (results || []).forEach(function (r) {
            s.total++;
            switch (r.status) {
                case S.PASSED: s.passed++; break;
                case S.FAILED: s.failed++; break;
                case S.ERROR: s.errors++; break;
                case S.SKIPPED: s.skipped++; break;
                case S.BLOCKED: s.blocked++; break;
                case S.NOT_IMPLEMENTED: s.notImplemented++; break;
                case S.NOT_APPLICABLE: s.notApplicable++; break;
                default: break;
            }
        });
        var executed = s.passed + s.failed + s.errors;
        s.passRate = executed > 0 ? round2(s.passed / executed * 100) : null;
        return s;
    }

    function byModule(results) {
        var map = {};
        (results || []).forEach(function (r) {
            var m = map[r.module] = map[r.module] || [];
            m.push(r);
        });
        return Object.keys(map).sort().map(function (module) {
            var s = summarise(map[module]);
            s.module = module;
            return s;
        });
    }

    function performance(results, governanceRemaining) {
        var duration = 0, gov = 0, govKnown = false;
        (results || []).forEach(function (r) {
            duration += r.durationMs || 0;
            if (typeof r.governanceUsed === 'number') { gov += r.governanceUsed; govKnown = true; }
        });
        return {
            durationMs: duration,
            governanceUsed: govKnown ? gov : null,
            governanceRemaining: typeof governanceRemaining === 'number' ? governanceRemaining : null
        };
    }

    /**
     * Final status of an execution from its results and how it stopped.
     * @param {Array} results
     * @param {Object} info { stopReason, pendingExternal:number, fatal:boolean }
     */
    function executionStatus(results, info) {
        var i = info || {};
        if (i.fatal) return E.FAILED;
        if (i.stopReason === 'CANCELLED') return E.CANCELLED;
        if (i.stopReason === 'TIME_BUDGET' || i.stopReason === 'GOVERNANCE_RESERVE') return E.TIMEOUT;
        if (i.pendingExternal > 0) return E.WAITING_EXTERNAL_RUNNER;
        var s = summarise(results);
        return (s.failed + s.errors) > 0 ? E.COMPLETED_WITH_FAILURES : E.COMPLETED;
    }

    function paginate(list, page, pageSize) {
        var size = Math.max(1, Math.min(500, Number(pageSize) || 100));
        var total = (list || []).length;
        var pages = Math.max(1, Math.ceil(total / size));
        var p = Math.max(1, Math.min(pages, Number(page) || 1));
        return { page: p, pageSize: size, totalItems: total, totalPages: pages, items: (list || []).slice((p - 1) * size, p * size) };
    }

    /**
     * Coverage from the registry plus the latest status per test. A test counts
     * as covered only when it is implemented; "executed" needs a recorded run.
     */
    function coverage(registryTests, latestStatusById, featureInventory) {
        var latest = latestStatusById || {};
        var modules = {};
        registryTests.forEach(function (t) {
            var m = modules[t.module] = modules[t.module] || { module: t.module, tests: 0, implemented: 0, executed: 0, passing: 0 };
            m.tests++;
            if (t.external || t.execute) m.implemented++;
            var st = latest[t.id];
            if (st === S.PASSED || st === S.FAILED || st === S.ERROR) m.executed++;
            if (st === S.PASSED) m.passing++;
        });
        var features = (featureInventory || []).map(function (f) {
            var listed = f.testIds || [];
            var tests = registryTests.filter(function (t) {
                if (listed.indexOf(t.id) !== -1) return true;
                return (t.sourceRefs || []).some(function (ref) {
                    return ref.feature === f.featureId || (ref.file === f.sourceFile && (!f.functionName || ref.function === f.functionName));
                });
            }).map(function (t) { return t.id; });
            return { featureId: f.featureId, module: f.module, riskLevel: f.riskLevel, tests: tests, covered: tests.length > 0, notApplicable: f.coverageStatus === 'NOT_APPLICABLE' };
        });
        features = features.filter(function (f) { return !f.notApplicable; });
        var uncovered = features.filter(function (f) { return !f.covered; });
        return {
            modules: Object.keys(modules).sort().map(function (k) { return modules[k]; }),
            features: {
                total: features.length,
                covered: features.length - uncovered.length,
                uncovered: uncovered.map(function (f) { return { featureId: f.featureId, module: f.module, riskLevel: f.riskLevel }; }),
                coveragePercent: features.length ? round2((features.length - uncovered.length) / features.length * 100) : null
            },
            note: 'Feature coverage means at least one registered test references the feature. It does not measure line coverage.'
        };
    }

    /** Strips heavy fields when the caller asks for a compact response. */
    function compact(result) {
        return {
            testId: result.testId, module: result.module, name: result.name, status: result.status,
            priority: result.priority, reason: result.reason, durationMs: result.durationMs,
            governanceUsed: result.governanceUsed
        };
    }

    return {
        summarise: summarise,
        byModule: byModule,
        performance: performance,
        executionStatus: executionStatus,
        paginate: paginate,
        coverage: coverage,
        compact: compact
    };
});
