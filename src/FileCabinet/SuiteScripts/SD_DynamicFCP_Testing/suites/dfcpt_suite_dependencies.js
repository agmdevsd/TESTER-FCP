/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * DEPENDENCIES suite: predecessor pairing and idle-time (Time lag) rules of
 * lib/gap_lag_sync.js and lib/shift_idle_minutes.js, plus a live check of the
 * predecessor graph stored on planning records.
 *
 * Rules (from code and CHANGELOG [Unreleased] > Changed):
 *  - The pair is the successor and its routing predecessor in sequence order,
 *    not the next operation by start time.
 *  - Idle minutes run from predecessor plan end to successor plan start;
 *    overlap or equal times give 0.
 *  - With a work center calendar and time zone the idle time counts shift time
 *    only; otherwise wall-clock time.
 */
define([], function () {
    var MODULE = 'DEPENDENCIES';
    function ref(fn, file) { return { file: file || 'lib/gap_lag_sync.js', function: fn }; }

    /** ISO parser injected as gapCalcCtx.parsePlanDate, the same hook the planner Suitelet fills with parseClientDateForNetSuite. */
    function isoParse(v) { var t = Date.parse(v); return isFinite(t) ? new Date(t) : null; }

    function row(id, mot, pred, seq, start, end, wc) {
        return { planRecordId: id, manufacturingTaskId: mot, predecessorId: pred, sequenceNumber: seq,
            startDate: start, endDate: end, workCenterId: wc || '1', operationName: 'Op ' + id, isGap: false };
    }

    var tests = [
        {
            id: 'FCP-DEP-001', module: MODULE, priority: 'CRITICAL', type: ['UNIT', 'BUSINESS_RULE', 'SMOKE'], tags: ['smoke'], executionContext: 'SHARED',
            name: 'Lag pairs follow routing predecessors by sequence, not start time',
            description: 'buildGapSyncPairs pairs each successor with its predecessor manufacturing task, reports a missing predecessor plan and a predecessor with a higher sequence as errors, and ignores gap rows.',
            sourceRefs: [ref('buildGapSyncPairs')],
            businessRules: ['BR-DEP-001', 'BR-DEP-002'],
            execute: function (ctx) {
                var G = ctx.fcp.libs.gapLagSync;
                var rows = [
                    // Op 20 starts BEFORE op 10 ends: still paired with 10 (overlap -> 0 minutes).
                    row('P10', 'M10', '', 10, '2026-03-02T08:00:00Z', '2026-03-02T10:00:00Z'),
                    row('P20', 'M20', 'M10', 20, '2026-03-02T09:00:00Z', '2026-03-02T11:00:00Z'),
                    row('P30', 'M30', 'M20', 30, '2026-03-02T12:30:00Z', '2026-03-02T13:00:00Z'),
                    row('P40', 'M40', 'M99', 40, '2026-03-02T14:00:00Z', '2026-03-02T15:00:00Z'),
                    row('P05', 'M05', 'M30', 5, '2026-03-02T16:00:00Z', '2026-03-02T17:00:00Z'),
                    { planRecordId: 'GAP', manufacturingTaskId: 'MG', predecessorId: 'M10', sequenceNumber: 15, isGap: true }
                ];
                return G.buildGapSyncPairs(rows, { parsePlanDate: isoParse });
            },
            validate: function (pairs, ctx) {
                function find(id) { return pairs.filter(function (p) { return p.successorPlanId === id; })[0]; }
                ctx.assert.assertEqual(pairs.length, 4, 'One entry per successor that has a predecessor (gap row ignored)');
                ctx.assert.assertDeepEqual({ err: find('P20').error, min: find('P20').gapMinutes }, { err: false, min: 0 }, 'Overlap with predecessor gives 0 minutes');
                ctx.assert.assertDeepEqual({ err: find('P30').error, min: find('P30').gapMinutes }, { err: false, min: 90 }, '11:00 -> 12:30 wall clock gives 90 minutes');
                ctx.assert.assertTrue(find('P40').error === true && /was not found/.test(find('P40').message), 'Missing predecessor plan is an error');
                ctx.assert.assertTrue(find('P05').error === true && /lower sequence/.test(find('P05').message), 'Predecessor with higher sequence is an error');
                return { actual: pairs };
            }
        },
        {
            id: 'FCP-DEP-002', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Idle time uses shift time on a day-shift calendar',
            description: 'Predecessor ends Mon 15:00, successor starts Tue 10:00, calendar Mon-Fri 08:00-16:00 UTC: 60 + 120 = 180 shift minutes (wall clock would be 1140).',
            sourceRefs: [ref('computeIdleGapMinutes'), ref('computeShiftAwareIdleMinutes', 'lib/shift_idle_minutes.js')],
            businessRules: ['BR-DEP-003'],
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.STANDARD_UTC, U = ctx.fixtures.utc;
                var gapCtx = { timezone: 'UTC', parsePlanDate: isoParse, getWorkCenterCapacity: function () { return cal; } };
                return {
                    actual: ctx.fcp.libs.gapLagSync.computeIdleGapMinutes('2026-01-05T15:00:00Z', '2026-01-06T10:00:00Z', { workCenterId: '1' }, gapCtx),
                    wallClock: ctx.fcp.libs.gapLagSync.computeIdleGapMinutes('2026-01-05T15:00:00Z', '2026-01-06T10:00:00Z', { workCenterId: '1' }, { parsePlanDate: isoParse }),
                    oracle: ctx.fixtures.workingMinutesOracle(U(2026, 1, 5, 15), U(2026, 1, 6, 10), cal).total
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertEqual(out.actual, out.oracle, 'Shift-aware idle minutes equal the minute oracle');
                ctx.assert.assertEqual(out.oracle, 180, 'Oracle sanity check');
                ctx.assert.assertEqual(out.wallClock, 1140, 'Without calendar context the wall-clock minutes are used');
                return { expected: { idleMinutes: out.oracle }, actual: { idleMinutes: out.actual, wallClock: out.wallClock } };
            }
        },
        {
            id: 'FCP-DEP-003', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE', 'REGRESSION'], executionContext: 'SHARED',
            name: 'Idle time on a night shift that crosses midnight',
            description: 'Shift 22:00 + 8h every day (UTC). Predecessor ends 23:00, successor starts 02:00 next day. All 180 minutes are inside the shift, so the shift-aware idle time must be 180.',
            sourceRefs: [ref('computeShiftAwareIdleMinutes', 'lib/shift_idle_minutes.js'), ref('getShiftAwareDayHours', 'lib/shift_idle_minutes.js'), ref('computeIdleGapMinutes')],
            businessRules: ['BR-DEP-003', 'BR-CAL-004'],
            diagnosticHints: {
                possibleCause: 'getShiftAwareDayHours computes the first day as min(shiftEnd - start, shiftHours) without clamping to the interval end when the interval ends on the next calendar day, so a shift that crosses midnight can count hours after the successor start.',
                suggestedCorrection: 'Compute per-day overlap against absolute shift windows (as client/js/calendar_resolver.js getDayHours does) before writing Time lag. Confirm the expected rule with the product owner first.',
                reproductionSteps: ['Night-shift work center calendar 22:00 + 8h', 'Predecessor plan end 23:00', 'Successor plan start 02:00 next day', 'Commit from the planner and read the successor Time lag']
            },
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.NIGHT_UTC, U = ctx.fixtures.utc;
                var S = ctx.fcp.libs.shiftIdleMinutes;
                return {
                    actual: S.computeShiftAwareIdleMinutes(new Date(U(2026, 1, 6, 23)), new Date(U(2026, 1, 7, 2)), cal, 'UTC'),
                    oracle: ctx.fixtures.workingMinutesOracle(U(2026, 1, 6, 23), U(2026, 1, 7, 2), cal).total,
                    resolverHours: ctx.fcp.libs.calendarResolver.getDayHours(cal, U(2026, 1, 6, 23), U(2026, 1, 7, 2))
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertEqual(out.oracle, 180, 'Oracle: 180 working minutes');
                ctx.assert.assertEqual(out.actual, out.oracle, 'shift_idle_minutes agrees with the oracle');
                return { expected: { idleMinutes: out.oracle }, actual: { idleMinutes: out.actual, calendarResolverDayHours: out.resolverHours } };
            }
        },
        {
            id: 'FCP-DEP-004', module: MODULE, priority: 'MEDIUM', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Lag sublist update decision',
            description: 'lagValuesNeedUpdate: a 0 gap clears any existing amount/type/units; an equal amount with a Time type needs no write; any other change needs a write.',
            sourceRefs: [ref('lagValuesNeedUpdate'), ref('isTimeLagType'), ref('isTimeLagLabel')],
            businessRules: ['BR-DEP-004'],
            execute: function (ctx) {
                var G = ctx.fcp.libs.gapLagSync;
                return {
                    zeroClearsExisting: !!G.lagValuesNeedUpdate({ lagamount: '30', lagtype: '_time' }, 0),
                    zeroOnEmpty: !!G.lagValuesNeedUpdate({ lagamount: '', lagtype: '', lagunits: '' }, 0),
                    sameTime: !!G.lagValuesNeedUpdate({ lagamount: '45', lagtype: '_time', lagtypeText: 'Time' }, 45),
                    sameButPercent: !!G.lagValuesNeedUpdate({ lagamount: '45', lagtype: '_percent', lagtypeText: 'Percent' }, 45),
                    different: !!G.lagValuesNeedUpdate({ lagamount: '45', lagtype: '_time' }, 50),
                    labels: [G.isTimeLagLabel('Time'), G.isTimeLagLabel('Time (minutes)'), G.isTimeLagLabel('Percent of time'), G.isTimeLagLabel('')]
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertTrue(out.zeroClearsExisting, '0 minutes with an existing lag -> update');
                ctx.assert.assertFalse(out.zeroOnEmpty, '0 minutes with no lag -> no update');
                ctx.assert.assertFalse(out.sameTime, 'Same minutes and Time type -> no update');
                ctx.assert.assertTrue(out.sameButPercent, 'Same minutes but non-time type -> update');
                ctx.assert.assertTrue(out.different, 'Different minutes -> update');
                ctx.assert.assertDeepEqual(out.labels, [true, true, false, false], 'Time lag label recognition');
                return { actual: out };
            }
        },
        {
            id: 'FCP-DEP-005', module: MODULE, priority: 'MEDIUM', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Fallback plan date parser accepts only M/D/YYYY H:mm:ss',
            description: 'Without an injected parsePlanDate, gap_lag_sync parses "M/D/YYYY H:mm:ss" with the server local clock and returns null for any other format, so the idle time silently becomes 0. The planner Suitelet always injects parseClientDateForNetSuite; this test documents the fallback.',
            sourceRefs: [ref('parsePlanDateTime'), ref('computeIdleGapMinutes')],
            businessRules: ['BR-DEP-006'],
            execute: function (ctx) {
                var G = ctx.fcp.libs.gapLagSync;
                var d = G.parsePlanDateTime('1/5/2026 15:30:00');
                return {
                    slashParsed: d ? { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes() } : null,
                    isoParsed: G.parsePlanDateTime('2026-01-05T15:30:00Z'),
                    idleWithIsoNoParser: G.computeIdleGapMinutes('2026-01-05T15:00:00Z', '2026-01-05T16:00:00Z', {}, null)
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertDeepEqual(out.slashParsed, { y: 2026, m: 1, d: 5, h: 15, mi: 30 }, 'M/D/YYYY H:mm:ss is read as local wall time');
                ctx.assert.assertNull(out.isoParsed, 'ISO strings are not understood by the fallback parser');
                ctx.assert.assertEqual(out.idleWithIsoNoParser, 0, 'Unparseable dates give 0 idle minutes (no error is raised)');
                return { actual: out };
            }
        },
        {
            id: 'FCP-DEP-010', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY', 'BUSINESS_RULE'], executionContext: 'SERVER',
            allowedModes: ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'],
            name: 'Planning predecessor links have no cycles and point to a lower sequence',
            description: 'Reads custrecord_sd_dfcp_plan_pred (predecessor manufacturing task) for recent planning records, builds the graph per work order and checks for cycles (independent DFS) and for predecessors with an equal or higher sequence (rejected by buildGapSyncPairs at commit).',
            sourceRefs: [ref('buildGapSyncPairs'), ref('createPlanningRecordForOperation', 'sd_dfcp_ue_wo_planning.js')],
            businessRules: ['BR-DEP-002', 'BR-DEP-005'],
            estimatedUnits: 200,
            execute: function (ctx) {
                var res = ctx.fcp.searchAll({
                    type: 'customrecord_sd_dfcp_plan_record',
                    filters: [['custrecord_sd_dfcp_plan_wo', 'noneof', '@NONE@'], 'AND', ['custrecord_sd_dfcp_plan_gap', 'is', 'F'],
                        'AND', ['isinactive', 'is', 'F']],
                    columns: [ctx.fcp.search.createColumn({ name: 'internalid', sort: ctx.fcp.search.Sort.DESC }),
                        'custrecord_sd_dfcp_plan_wo', 'custrecord_sd_dfcp_plan_task', 'custrecord_sd_dfcp_plan_pred', 'custrecord_sd_dfcp_plan_sequence']
                }, function (r) {
                    return { id: r.id, wo: r.getValue('custrecord_sd_dfcp_plan_wo'), task: r.getValue('custrecord_sd_dfcp_plan_task'),
                        pred: r.getValue('custrecord_sd_dfcp_plan_pred'), seq: Number(r.getValue('custrecord_sd_dfcp_plan_sequence')) };
                });
                return res;
            },
            validate: function (res, ctx) {
                if (!res.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No work-order planning records found.' };
                var byTask = {}, graph = {};
                res.rows.forEach(function (r) { if (r.task) byTask[r.task] = r; });
                var badSeq = [];
                res.rows.forEach(function (r) {
                    if (!r.pred || !r.task) return;
                    (graph[r.pred] = graph[r.pred] || []).push(r.task);
                    var p = byTask[r.pred];
                    if (p && p.wo === r.wo && !(p.seq < r.seq)) badSeq.push({ planId: r.id, workOrderId: r.wo, sequence: r.seq, predecessorSequence: p.seq });
                });
                var cycles = ctx.fixtures.detectCycles(graph);
                ctx.assert.check('noPredecessorCycles', cycles.length === 0, 0, cycles.length, 'Predecessor graph has no cycles', { cycles: cycles.slice(0, 20) });
                ctx.assert.check('predecessorLowerSequence', badSeq.length === 0, 0, badSeq.length,
                    'Every predecessor has a lower sequence than its successor', { violations: badSeq.slice(0, 50) });
                return { actual: { scanned: res.rows.length, truncated: res.truncated, cycles: cycles.length, sequenceViolations: badSeq.length },
                    evidence: badSeq.slice(0, 25).map(function (b) { return { recordType: 'customrecord_sd_dfcp_plan_record', id: b.planId, workOrderId: b.workOrderId }; }) };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
