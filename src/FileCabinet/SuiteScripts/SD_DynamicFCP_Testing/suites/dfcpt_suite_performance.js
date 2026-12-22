/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * PERFORMANCE suite (server side): runs real FCP server algorithms on
 * synthetic data generated in memory. Sizes come from settings.performance.sizes,
 * capped at settings.performance.maxSizeInNetSuite; limits per size come from
 * settings.performance.limitsMs. Nothing is read from or written to records.
 *
 * Planner (browser) algorithms at 5,000 and 10,000 operations are measured by
 * the external runner (external/integration/planner/performance.test.js),
 * outside NetSuite.
 */
define([], function () {
    var MODULE = 'PERFORMANCE';

    function sizes(ctx) {
        var p = ctx.config.settings.performance;
        return (p.sizes || []).filter(function (n) { return n > 0 && n <= p.maxSizeInNetSuite; });
    }

    function isoParse(v) { var t = Date.parse(v); return isFinite(t) ? new Date(t) : null; }

    /** N rows: work orders of 5 operations, each op 1h after its predecessor. */
    function gapRows(n) {
        var rows = [], base = Date.UTC(2026, 2, 2, 8);
        for (var i = 0; i < n; i++) {
            var wo = Math.floor(i / 5), seq = (i % 5 + 1) * 10;
            var s = base + i * 2 * 3600000, e = s + 3600000;
            rows.push({ planRecordId: 'P' + i, manufacturingTaskId: 'M' + i, predecessorId: i % 5 ? 'M' + (i - 1) : '', sequenceNumber: seq,
                startDate: new Date(s).toISOString(), endDate: new Date(e).toISOString(), workCenterId: String(wo % 7), operationName: 'Op ' + i, isGap: false });
        }
        return rows;
    }

    function timeIt(ctx, label, fn) {
        var t0 = Date.now();
        var out = fn();
        var ms = Date.now() - t0;
        ctx.metrics.value(label, ms);
        return { out: out, ms: ms };
    }

    function checkLimits(ctx, rows) {
        var limits = ctx.config.settings.performance.limitsMs || {};
        rows.forEach(function (r) {
            if (limits[r.size] !== undefined) ctx.assert.assertLessThanOrEqual(r.ms, limits[r.size], r.size + ' operations within ' + limits[r.size] + ' ms');
        });
    }

    var tests = [
        {
            id: 'FCP-PERF-001', module: MODULE, priority: 'MEDIUM', type: ['PERFORMANCE'], executionContext: 'SHARED',
            name: 'Lag pair building scales with the number of planning rows',
            description: 'buildGapSyncPairs on synthetic work orders of 5 chained operations. Invariant: one pair per operation with a predecessor (4 per work order) and no errors.',
            sourceRefs: [{ file: 'lib/gap_lag_sync.js', function: 'buildGapSyncPairs' }],
            estimatedUnits: 10,
            execute: function (ctx) {
                return sizes(ctx).map(function (n) {
                    var rows = gapRows(n);
                    var t = timeIt(ctx, 'buildGapSyncPairs.' + n + '.ms', function () { return ctx.fcp.libs.gapLagSync.buildGapSyncPairs(rows, { parsePlanDate: isoParse }); });
                    var expectedPairs = n - Math.ceil(n / 5);
                    return { size: n, ms: t.ms, pairs: t.out.length, expectedPairs: expectedPairs, errors: t.out.filter(function (p) { return p.error; }).length };
                });
            },
            validate: function (rows, ctx) {
                if (!rows.length) return { status: 'NOT_APPLICABLE', reason: 'No performance size within maxSizeInNetSuite.' };
                rows.forEach(function (r) {
                    ctx.assert.assertEqual(r.pairs, r.expectedPairs, r.size + ' rows: one pair per successor');
                    ctx.assert.assertEqual(r.errors, 0, r.size + ' rows: no pairing errors');
                });
                checkLimits(ctx, rows);
                return { actual: rows };
            }
        },
        {
            id: 'FCP-PERF-002', module: MODULE, priority: 'MEDIUM', type: ['PERFORMANCE'], executionContext: 'SHARED',
            name: 'ATP placement scales with the number of operations',
            description: 'placeOperations with N operations of 1-4 hours over 5 work centers (8h, Mon-Fri). Invariants: every operation is returned exactly once (operation_name) and no operation starts on a non-working day. The daily-capacity invariant is checked by FCP-ATP-002 on a hand-computed case.',
            sourceRefs: [{ file: 'lib/atp_scheduler.js', function: 'placeOperations' }],
            businessRules: ['BR-ATP-001'],
            estimatedUnits: 10,
            execute: function (ctx) {
                var S = ctx.fcp.libs.atpScheduler;
                var calendars = {};
                for (var w = 0; w < 5; w++) calendars['WC' + w] = { dailyHours: 8, workDays: [1, 2, 3, 4, 5], holidays: [] };
                return sizes(ctx).map(function (n) {
                    var ops = [];
                    for (var i = 0; i < n; i++) ops.push({ operationName: 'O' + i, workCenterId: 'WC' + (i % 5), workCenterName: 'WC' + (i % 5), hours: 1 + (i % 4) });
                    var t = timeIt(ctx, 'placeOperations.' + n + '.ms', function () { return S.placeOperations(ops, '2026-01-05', calendars, {}, { horizonDays: 3650 }); });
                    var placed = (t.out && t.out.operations) || [];
                    return { size: n, ms: t.ms, returned: placed.length,
                        names: placed.map(function (o) { return o.operation_name; }),
                        weekendStarts: placed.filter(function (o) { var d = new Date(o.start_date + 'T00:00:00Z').getUTCDay(); return d === 0 || d === 6; }).length };
                });
            },
            validate: function (rows, ctx) {
                if (!rows.length) return { status: 'NOT_APPLICABLE', reason: 'No performance size within maxSizeInNetSuite.' };
                rows.forEach(function (r) {
                    ctx.assert.assertEqual(r.returned, r.size, r.size + ' operations: all returned');
                    ctx.assert.assertNoDuplicates(r.names, r.size + ' operations: none duplicated');
                    ctx.assert.assertEqual(r.weekendStarts, 0, r.size + ' operations: none starts on a non-working day');
                });
                checkLimits(ctx, rows);
                return { actual: rows.map(function (r) { return { size: r.size, ms: r.ms, returned: r.returned }; }) };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
