/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Regression comparison between a baseline (or a previous execution) and a
 * current execution. A baseline is a snapshot { testId: { status, durationMs,
 * governanceUsed } } that a person approved explicitly. Nothing here turns a
 * failing result into an expected one: a failure present in both runs is
 * reported as EXISTING_FAILURE, never as UNCHANGED.
 *
 * Pure module: no NetSuite APIs.
 */
define(['./dfcpt_constants'], function (C) {
    var K = C.COMPARISON;
    var EXECUTED = ['PASSED', 'FAILED', 'ERROR'];
    var FAILING = ['FAILED', 'ERROR'];

    function snapshot(results) {
        var snap = {};
        (results || []).forEach(function (r) {
            snap[r.testId] = {
                status: r.status,
                module: r.module,
                durationMs: typeof r.durationMs === 'number' ? r.durationMs : null,
                governanceUsed: typeof r.governanceUsed === 'number' ? r.governanceUsed : null
            };
        });
        return snap;
    }

    /**
     * @param {Object} base snapshot (approved baseline or previous execution)
     * @param {Object} current snapshot
     * @param {Object} [options] { perfThresholdPct=25, perfMinDeltaMs=50, govThresholdPct=25, registeredIds }
     */
    function compare(base, current, options) {
        var o = Object.assign({ perfThresholdPct: 25, perfMinDeltaMs: 50, govThresholdPct: 25 }, options || {});
        var ids = {};
        Object.keys(base || {}).forEach(function (k) { ids[k] = true; });
        Object.keys(current || {}).forEach(function (k) { ids[k] = true; });
        var items = [];
        Object.keys(ids).sort().forEach(function (id) {
            var b = base ? base[id] : null, c = current ? current[id] : null;
            var item = { testId: id, module: (c || b).module || null, baseStatus: b ? b.status : null, currentStatus: c ? c.status : null, classifications: [] };
            if (!b) {
                item.classifications.push(K.NEW_TEST);
                if (c && FAILING.indexOf(c.status) !== -1) item.classifications.push(K.NEW_FAILURE);
            } else if (!c) {
                var stillRegistered = o.registeredIds ? o.registeredIds.indexOf(id) !== -1 : false;
                item.classifications.push(stillRegistered ? K.COVERAGE_REGRESSION : K.REMOVED_TEST);
            } else {
                var bExec = EXECUTED.indexOf(b.status) !== -1, cExec = EXECUTED.indexOf(c.status) !== -1;
                var bFail = FAILING.indexOf(b.status) !== -1, cFail = FAILING.indexOf(c.status) !== -1;
                if (bExec && !cExec) item.classifications.push(K.COVERAGE_REGRESSION);
                else if (!bFail && cFail) item.classifications.push(K.NEW_FAILURE);
                else if (bFail && cFail) item.classifications.push(K.EXISTING_FAILURE);
                else if (bFail && c.status === 'PASSED') item.classifications.push(K.FIXED);
                else item.classifications.push(K.UNCHANGED);

                if (b.status === 'PASSED' && c.status === 'PASSED') {
                    var perf = [];
                    if (b.durationMs > 0 && typeof c.durationMs === 'number') {
                        var dPct = (c.durationMs - b.durationMs) / b.durationMs * 100;
                        item.durationDeltaPct = Math.round(dPct * 100) / 100;
                        if (dPct > o.perfThresholdPct && c.durationMs - b.durationMs >= o.perfMinDeltaMs) perf.push('duration');
                    }
                    if (b.governanceUsed > 0 && typeof c.governanceUsed === 'number') {
                        var gPct = (c.governanceUsed - b.governanceUsed) / b.governanceUsed * 100;
                        item.governanceDeltaPct = Math.round(gPct * 100) / 100;
                        if (gPct > o.govThresholdPct) perf.push('governance');
                    }
                    if (perf.length) {
                        item.classifications = [K.PERFORMANCE_REGRESSION];
                        item.performanceDimensions = perf;
                    }
                }
            }
            items.push(item);
        });
        var totals = {};
        Object.keys(K).forEach(function (k) { totals[k] = 0; });
        items.forEach(function (it) { it.classifications.forEach(function (cl) { totals[cl]++; }); });
        return {
            totals: totals,
            regressions: items.filter(function (it) {
                return it.classifications.some(function (cl) {
                    return cl === K.NEW_FAILURE || cl === K.PERFORMANCE_REGRESSION || cl === K.COVERAGE_REGRESSION;
                });
            }).map(function (it) { return it.testId; }),
            items: items
        };
    }

    return { snapshot: snapshot, compare: compare };
});
