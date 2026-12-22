/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Per-test metrics: timers around instrumented calls, counters of queries,
 * record loads and writes made through the framework adapter, and sample
 * statistics. Only values measured in the current environment are reported:
 * p95 is null below 20 samples and nothing is estimated.
 *
 * Pure module: no NetSuite APIs.
 */
define([], function () {

    function stats(samples) {
        var xs = (samples || []).filter(function (x) { return typeof x === 'number' && isFinite(x); }).slice().sort(function (a, b) { return a - b; });
        if (!xs.length) return { count: 0, min: null, max: null, mean: null, median: null, p95: null };
        var sum = xs.reduce(function (a, b) { return a + b; }, 0);
        var mid = Math.floor(xs.length / 2);
        var median = xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
        var p95 = xs.length >= 20 ? xs[Math.min(xs.length - 1, Math.ceil(0.95 * xs.length) - 1)] : null;
        return {
            count: xs.length,
            min: xs[0],
            max: xs[xs.length - 1],
            mean: Math.round(sum / xs.length * 1000) / 1000,
            median: median,
            p95: p95
        };
    }

    function percentChange(baseline, current) {
        if (typeof baseline !== 'number' || typeof current !== 'number' || baseline === 0) return null;
        return Math.round((current - baseline) / baseline * 10000) / 100;
    }

    /**
     * @param {function():number} [clock]
     * @param {function():number|null} [usage] remaining governance units
     */
    function create(clock, usage) {
        var now = clock || function () { return Date.now(); };
        var timings = {};
        var counters = { queries: 0, recordLoads: 0, recordWrites: 0, recordDeletes: 0, httpCalls: 0, responseBytes: 0 };
        var values = {};

        function time(name, fn) {
            var t0 = now();
            var u0 = usage ? usage() : null;
            try {
                return fn();
            } finally {
                var entry = timings[name] = timings[name] || { samples: [], governance: [] };
                entry.samples.push(now() - t0);
                if (u0 !== null && usage) entry.governance.push(u0 - usage());
            }
        }

        return {
            time: time,
            count: function (counter, n) { counters[counter] = (counters[counter] || 0) + (n === undefined ? 1 : n); },
            value: function (name, v) { values[name] = v; },
            snapshot: function () {
                var t = {};
                Object.keys(timings).forEach(function (k) {
                    t[k] = { durationMs: stats(timings[k].samples), governanceUnits: stats(timings[k].governance) };
                });
                return { timings: t, counters: Object.assign({}, counters), values: Object.assign({}, values) };
            }
        };
    }

    return { create: create, stats: stats, percentChange: percentChange };
});
