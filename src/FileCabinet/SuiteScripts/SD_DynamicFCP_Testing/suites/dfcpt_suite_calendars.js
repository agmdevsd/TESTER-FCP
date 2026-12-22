/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * WORK_CALENDARS suite.
 *
 * Simulation tests run the real calendar code (client/js/calendar_resolver.js,
 * lib/work_calendar_reader.js) on fixture calendars and compare with the
 * minute-sampling oracle in dfcpt_fixtures. Live tests (FCP-CAL-02x) read the
 * account's work calendars through the real reader, read-only.
 *
 * Browser-side wrappers (utils.js isWorkDay / isWorkDayForWorkCenter /
 * isWorkDayForMachine) depend on planner globals and are covered by the
 * external suite (FCP-CALC-*).
 */
define([], function () {
    var MODULE = 'WORK_CALENDARS';
    var RESOLVER = { file: 'client/js/calendar_resolver.js' };

    function ref(fn, file) { return { file: file || RESOLVER.file, function: fn }; }
    function iso(ms) { return new Date(ms).toISOString(); }
    function windowsToIso(ws) { return ws.map(function (w) { return [iso(w[0]), iso(w[1])]; }); }

    var tests = [
        {
            id: 'FCP-CAL-001', module: MODULE, priority: 'CRITICAL', type: ['UNIT', 'BUSINESS_RULE', 'SMOKE'], tags: ['smoke'],
            executionContext: 'SHARED',
            name: 'Standard Mon-Fri calendar produces one 8h window per working day',
            description: 'getWorkingIntervals over one week of a Mon-Fri 08:00-16:00 UTC calendar equals the oracle windows (5 windows, 40h).',
            sourceRefs: [ref('getWorkingIntervals')],
            businessRules: ['BR-CAL-001', 'BR-CAL-002'],
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.STANDARD_UTC;
                var from = ctx.fixtures.utc(2026, 1, 5), to = ctx.fixtures.utc(2026, 1, 12);
                return {
                    actual: ctx.fcp.libs.calendarResolver.getWorkingIntervals(cal, from, to),
                    oracle: ctx.fixtures.workingWindowsOracle(from, to, cal)
                };
            },
            validate: function (out, ctx) {
                var hours = out.actual.reduce(function (s, w) { return s + (w[1] - w[0]) / 3600000; }, 0);
                ctx.assert.assertArrayLength(out.actual, 5, 'Five working days in the week');
                ctx.assert.assertEqual(hours, 40, 'Total working hours in the week');
                ctx.assert.assertDeepEqual(windowsToIso(out.actual), windowsToIso(out.oracle), 'Windows equal the minute oracle');
                return { expected: windowsToIso(out.oracle), actual: windowsToIso(out.actual) };
            }
        },
        {
            id: 'FCP-CAL-002', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Holiday removes the working window of that date',
            description: 'A calendar holiday on Wednesday 2026-01-07 leaves four windows in the week.',
            sourceRefs: [ref('getWorkingIntervals')],
            businessRules: ['BR-CAL-003'],
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.HOLIDAY_UTC;
                var from = ctx.fixtures.utc(2026, 1, 5), to = ctx.fixtures.utc(2026, 1, 10);
                return { actual: ctx.fcp.libs.calendarResolver.getWorkingIntervals(cal, from, to), oracle: ctx.fixtures.workingWindowsOracle(from, to, cal) };
            },
            validate: function (out, ctx) {
                var days = out.actual.map(function (w) { return iso(w[0]).slice(0, 10); });
                ctx.assert.assertNotContains(days, '2026-01-07', 'No window on the holiday');
                ctx.assert.assertArrayLength(out.actual, 4, 'Four working windows remain');
                ctx.assert.assertDeepEqual(windowsToIso(out.actual), windowsToIso(out.oracle), 'Windows equal the minute oracle');
                return { expected: windowsToIso(out.oracle), actual: windowsToIso(out.actual) };
            }
        },
        {
            id: 'FCP-CAL-003', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Weekend is non-working and an interval on Saturday is outside the calendar',
            sourceRefs: [ref('getWorkingIntervals'), ref('isIntervalWithinCalendar')],
            businessRules: ['BR-CAL-002'],
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.STANDARD_UTC, R = ctx.fcp.libs.calendarResolver, U = ctx.fixtures.utc;
                return {
                    saturdayWindows: R.getWorkingIntervals(cal, U(2026, 1, 10), U(2026, 1, 11)),
                    saturdayWithin: R.isIntervalWithinCalendar(cal, U(2026, 1, 10, 9), U(2026, 1, 10, 10)),
                    mondayWithin: R.isIntervalWithinCalendar(cal, U(2026, 1, 5, 9), U(2026, 1, 5, 10)),
                    crossesEndOfShift: R.isIntervalWithinCalendar(cal, U(2026, 1, 5, 15), U(2026, 1, 5, 17))
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertArrayLength(out.saturdayWindows, 0, 'Saturday has no working window');
                ctx.assert.assertFalse(out.saturdayWithin, 'Saturday 09:00-10:00 is outside the calendar');
                ctx.assert.assertTrue(out.mondayWithin, 'Monday 09:00-10:00 is inside the calendar');
                ctx.assert.assertFalse(out.crossesEndOfShift, 'Monday 15:00-17:00 runs past the 16:00 shift end');
                return { actual: out };
            }
        },
        {
            id: 'FCP-CAL-004', module: MODULE, priority: 'CRITICAL', type: ['UNIT', 'BUSINESS_RULE', 'REGRESSION'], executionContext: 'SHARED',
            name: 'Night shift crossing midnight: hours belong to the day the shift started',
            description: 'Shift 22:00 + 8h every day. Work 23:00 Tue -> 02:00 Wed counts 3h owned by Tuesday (comment in getDayHours: ledger ownership is the originating shift day).',
            sourceRefs: [ref('getDayHours'), ref('getWorkingIntervals')],
            businessRules: ['BR-CAL-004'],
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.NIGHT_UTC, U = ctx.fixtures.utc;
                var s = U(2026, 1, 6, 23), e = U(2026, 1, 7, 2);
                return { actual: ctx.fcp.libs.calendarResolver.getDayHours(cal, s, e), oracle: ctx.fixtures.workingMinutesOracle(s, e, cal) };
            },
            validate: function (out, ctx) {
                var expected = Object.keys(out.oracle.byOwnerDay).sort().map(function (k) { return { dayKey: k, hours: out.oracle.byOwnerDay[k] / 60 }; });
                ctx.assert.assertDeepEqual(out.actual, expected, 'Day hours equal the oracle (3h owned by 2026-01-06)');
                ctx.assert.assertDeepEqual(expected, [{ dayKey: '2026-01-06', hours: 3 }], 'Oracle sanity check');
                return { expected: expected, actual: out.actual };
            }
        },
        {
            id: 'FCP-CAL-005', module: MODULE, priority: 'HIGH', type: ['UNIT', 'REGRESSION'], executionContext: 'SHARED',
            name: 'Consuming hours across month and year change',
            description: '3h starting Thu 2026-12-31 15:00 on a Mon-Fri 08-16 calendar: 1h on Dec 31, 2h on Fri 2027-01-01, ending 10:00.',
            sourceRefs: [ref('consume')],
            businessRules: ['BR-CAL-001', 'BR-CAL-005'],
            execute: function (ctx) {
                var R = ctx.fcp.libs.calendarResolver, U = ctx.fixtures.utc, cal = ctx.fixtures.CALENDARS.STANDARD_UTC;
                var end = R.consume(cal, U(2026, 12, 31, 15), 3, false);
                var back = R.consume(cal, U(2027, 1, 1, 10), 3, true);
                return { forwardEnd: end && end.getTime(), backwardStart: back && back.getTime() };
            },
            validate: function (out, ctx) {
                var U = ctx.fixtures.utc;
                ctx.assert.assertDateEqual(out.forwardEnd, U(2027, 1, 1, 10), 'Forward consume ends Fri 2027-01-01 10:00');
                ctx.assert.assertDateEqual(out.backwardStart, U(2026, 12, 31, 15), 'Backward consume from 2027-01-01 10:00 starts Dec 31 15:00');
                return { expected: { forwardEnd: iso(U(2027, 1, 1, 10)) }, actual: { forwardEnd: out.forwardEnd ? iso(out.forwardEnd) : null } };
            }
        },
        {
            id: 'FCP-CAL-006', module: MODULE, priority: 'MEDIUM', type: ['UNIT', 'REGRESSION'], executionContext: 'SHARED',
            name: 'Leap day is a normal working day',
            description: '2h from Mon 2028-02-28 15:00 ends Tue 2028-02-29 09:00.',
            sourceRefs: [ref('consume')],
            execute: function (ctx) {
                var end = ctx.fcp.libs.calendarResolver.consume(ctx.fixtures.CALENDARS.STANDARD_UTC, ctx.fixtures.utc(2028, 2, 28, 15), 2, false);
                return { end: end && end.getTime() };
            },
            validate: function (out, ctx) {
                ctx.assert.assertDateEqual(out.end, ctx.fixtures.utc(2028, 2, 29, 9), 'Ends on 2028-02-29 09:00');
                return { actual: { end: out.end ? iso(out.end) : null } };
            }
        },
        {
            id: 'FCP-CAL-007', module: MODULE, priority: 'HIGH', type: ['UNIT'], executionContext: 'SHARED',
            name: 'Invalid inputs are rejected without throwing',
            description: 'Reversed or non-numeric ranges give no intervals; negative or non-finite hours give null.',
            sourceRefs: [ref('getWorkingIntervals'), ref('consume'), ref('isIntervalWithinCalendar')],
            execute: function (ctx) {
                var R = ctx.fcp.libs.calendarResolver, cal = ctx.fixtures.CALENDARS.STANDARD_UTC, U = ctx.fixtures.utc;
                return {
                    reversed: R.getWorkingIntervals(cal, U(2026, 1, 6), U(2026, 1, 5)),
                    nanRange: R.getWorkingIntervals(cal, 'x', U(2026, 1, 5)),
                    nullCalendar: R.getWorkingIntervals(null, U(2026, 1, 5), U(2026, 1, 6)),
                    negativeHours: R.consume(cal, U(2026, 1, 5, 9), -1),
                    nanStart: R.consume(cal, NaN, 1),
                    reversedWithin: R.isIntervalWithinCalendar(cal, U(2026, 1, 5, 10), U(2026, 1, 5, 9))
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertArrayLength(out.reversed, 0, 'Reversed range -> []');
                ctx.assert.assertArrayLength(out.nanRange, 0, 'Non-numeric range -> []');
                ctx.assert.assertArrayLength(out.nullCalendar, 0, 'Null calendar -> []');
                ctx.assert.assertNull(out.negativeHours, 'Negative hours -> null');
                ctx.assert.assertNull(out.nanStart, 'NaN start -> null');
                ctx.assert.assertFalse(out.reversedWithin, 'Reversed interval is not within the calendar');
                return { actual: out };
            }
        },
        {
            id: 'FCP-CAL-008', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Zero-hour calendar and non-overlapping machine/employee calendars are flagged',
            description: 'dailyHours 0 has no windows. A night-shift machine with an early-shift employee share no time: resolveTaskCalendar sets zeroOverlap.',
            sourceRefs: [ref('resolveTaskCalendar'), ref('intersectCalendars')],
            businessRules: ['BR-CAL-006'],
            execute: function (ctx) {
                var R = ctx.fcp.libs.calendarResolver, C = ctx.fixtures.CALENDARS, U = ctx.fixtures.utc;
                var res = R.resolveTaskCalendar({
                    wcCalendar: C.STANDARD_UTC, machineId: 'M1', employeeId: 'E1',
                    machineCalendars: { M1: 'FX-NIGHT' }, employeeCalendars: { E1: 'FX-STD' },
                    calendarProfiles: { 'FX-NIGHT': C.NIGHT_UTC, 'FX-STD': C.STANDARD_UTC }, fromMs: U(2026, 1, 5)
                });
                return { zeroWindows: R.getWorkingIntervals(C.ZERO_UTC, U(2026, 1, 5), U(2026, 1, 10)), zeroOverlap: res.zeroOverlap,
                    machineSource: res.machine && res.machine.source, employeeSource: res.employee && res.employee.source };
            },
            validate: function (out, ctx) {
                ctx.assert.assertArrayLength(out.zeroWindows, 0, 'Zero-hour calendar has no windows');
                ctx.assert.assertTrue(out.zeroOverlap, 'Night machine + day employee have zero overlap');
                ctx.assert.assertEqual(out.machineSource, 'resource', 'Machine calendar resolved from the resource');
                ctx.assert.assertEqual(out.employeeSource, 'resource', 'Employee calendar resolved from the resource');
                return { actual: out };
            }
        },
        {
            id: 'FCP-CAL-009', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Calendar resolution priority: resource calendar first, work center otherwise',
            description: 'Without resource calendars resolveTaskCalendar returns the work center calendar object itself; with a machine calendar it returns a single-part effective calendar.',
            sourceRefs: [ref('resolveTaskCalendar')],
            businessRules: ['BR-CAL-007'],
            execute: function (ctx) {
                var R = ctx.fcp.libs.calendarResolver, C = ctx.fixtures.CALENDARS, U = ctx.fixtures.utc;
                var wc = ctx.fixtures.clone(C.STANDARD_UTC);
                var none = R.resolveTaskCalendar({ wcCalendar: wc, machineId: 'M9', machineCalendars: {}, calendarProfiles: {}, fromMs: U(2026, 1, 5) });
                var withMachine = R.resolveTaskCalendar({ wcCalendar: wc, machineId: 'M1', machineCalendars: { M1: 'FX-EARLY' },
                    calendarProfiles: { 'FX-EARLY': C.EARLY_UTC }, fromMs: U(2026, 1, 5) });
                var effectiveWindows = R.getWorkingIntervals(withMachine.effective, U(2026, 1, 5), U(2026, 1, 6));
                return { fallsBackToWc: none === wc, kind: withMachine.effective && withMachine.effective.kind, effectiveWindows: effectiveWindows };
            },
            validate: function (out, ctx) {
                var U = ctx.fixtures.utc;
                ctx.assert.assertTrue(out.fallsBackToWc, 'No resource calendar -> work center calendar');
                ctx.assert.assertEqual(out.kind, 'single', 'Machine calendar -> single effective calendar');
                ctx.assert.assertDeepEqual(windowsToIso(out.effectiveWindows), [[iso(U(2026, 1, 5, 6)), iso(U(2026, 1, 5, 12))]],
                    'Effective window follows the machine calendar (06:00-12:00)');
                return { actual: { fallsBackToWc: out.fallsBackToWc, kind: out.kind, effectiveWindows: windowsToIso(out.effectiveWindows) } };
            }
        },
        {
            id: 'FCP-CAL-010', module: MODULE, priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Calendar time zone shifts the absolute window',
            description: 'A 08:00-16:00 America/New_York calendar on Mon 2026-01-05 (EST, UTC-5) is 13:00-21:00 UTC.',
            sourceRefs: [ref('getWorkingIntervals')],
            businessRules: ['BR-CAL-008'],
            execute: function (ctx) {
                var cal = ctx.fixtures.CALENDARS.STANDARD_NY, U = ctx.fixtures.utc;
                var from = U(2026, 1, 5), to = U(2026, 1, 6, 12);
                return { actual: ctx.fcp.libs.calendarResolver.getWorkingIntervals(cal, from, to), oracle: ctx.fixtures.workingWindowsOracle(from, to, cal) };
            },
            validate: function (out, ctx) {
                var U = ctx.fixtures.utc;
                ctx.assert.assertDeepEqual(windowsToIso(out.actual).slice(0, 1), [[iso(U(2026, 1, 5, 13)), iso(U(2026, 1, 5, 21))]], 'Monday window in UTC');
                ctx.assert.assertDeepEqual(windowsToIso(out.actual), windowsToIso(out.oracle), 'Windows equal the minute oracle');
                return { expected: windowsToIso(out.oracle), actual: windowsToIso(out.actual) };
            }
        },
        {
            id: 'FCP-CAL-011', module: MODULE, priority: 'MEDIUM', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Work center calendar projection keeps historical defaults',
            description: 'projectWorkCenterCalendar: hours/start not supplied -> 8h / 09:00; empty work days -> Mon-Fri.',
            sourceRefs: [ref('projectWorkCenterCalendar', 'lib/work_calendar_reader.js'), ref('readWorkCalendarData', 'lib/work_calendar_reader.js')],
            businessRules: ['BR-CAL-009'],
            execute: function (ctx) {
                var W = ctx.fcp.libs.workCalendarReader;
                return {
                    projected: W.projectWorkCenterCalendar({ wcHoursSupplied: false, dailyHours: 3, wcStartSupplied: false, startAtHour: 5, workDays: [], holidays: null }),
                    supplied: W.projectWorkCenterCalendar({ wcHoursSupplied: true, dailyHours: 10, wcStartSupplied: true, startAtHour: 6, workDays: [1, 2], holidays: ['2026-01-01'] }),
                    noId: W.readWorkCalendarData(null, { cache: {} })
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertDeepEqual(out.projected, { dailyHours: 8, startAtHour: 9, shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: [] }, 'Defaults applied');
                ctx.assert.assertDeepEqual(out.supplied, { dailyHours: 10, startAtHour: 6, shiftStartRef: null, workDays: [1, 2], holidays: ['2026-01-01'] }, 'Supplied values kept');
                ctx.assert.assertDeepEqual(out.noId, { dailyHours: 8, startAtHour: 9, shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: [] }, 'No calendar id -> defaults');
                return { actual: out };
            }
        },
        {
            id: 'FCP-CAL-020', module: MODULE, priority: 'HIGH', type: ['DATA_INTEGRITY', 'INTEGRATION'], executionContext: 'SERVER',
            allowedModes: ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'],
            name: 'Every active manufacturing work center has a valid work calendar',
            description: 'Reads each active work center (entitygroup, ismanufacturingworkcenter) and its calendar through the real planner_lag_context reader. A missing, inactive or non-strict calendar is reported.',
            sourceRefs: [ref('readWorkCalendarData', 'lib/work_calendar_reader.js'), ref('getActiveWorkCenters', 'sd_dfcp_sl_planner.js')],
            businessRules: ['BR-CAL-009', 'BR-CAP-001'],
            estimatedUnits: 400,
            execute: function (ctx) {
                var wcs = ctx.fcp.searchAll({
                    type: 'entitygroup',
                    filters: [['isinactive', 'is', 'F'], 'AND', ['ismanufacturingworkcenter', 'is', 'T']],
                    columns: ['groupname', 'workcalendar', 'machineresources', 'laborresources']
                }, function (r) {
                    return { id: r.id, name: r.getValue('groupname'), calendarId: r.getValue('workcalendar'),
                        machineResources: r.getValue('machineresources'), laborResources: r.getValue('laborresources') };
                }, 200);
                var lag = ctx.fcp.plannerLagContext();
                var checked = wcs.rows.map(function (wc) {
                    var raw = wc.calendarId ? lag.readWorkCalendarData(wc.calendarId) : null;
                    return { workCenterId: wc.id, workCenter: wc.name, calendarId: wc.calendarId || null,
                        valid: !!(raw && raw.valid), strictValid: !!(raw && raw.strictValid), inactive: !!(raw && raw.inactive),
                        dailyHours: raw ? raw.dailyHours : null, workDays: raw ? raw.workDays : [], startAtHour: raw ? raw.startAtHour : null };
                });
                return { checked: checked, truncated: wcs.truncated };
            },
            validate: function (out, ctx) {
                if (!out.checked.length) return { status: 'NOT_APPLICABLE', reason: 'No active manufacturing work centers in this account.' };
                var bad = out.checked.filter(function (c) {
                    return !c.calendarId || !c.valid || !c.strictValid || !(c.dailyHours > 0 && c.dailyHours <= 24) || !c.workDays.length;
                });
                ctx.assert.check('validWorkCenterCalendars', bad.length === 0, 'all calendars valid', { invalid: bad.length, checked: out.checked.length },
                    'Work centers with a missing/inactive/invalid calendar fall back to planner defaults (8h, Mon-Fri)', { invalid: bad.slice(0, 50) });
                return { actual: { checked: out.checked.length, invalid: bad.length },
                    evidence: bad.slice(0, 25).map(function (b) { return { recordType: 'entitygroup', id: b.workCenterId, name: b.workCenter, calendarId: b.calendarId }; }) };
            }
        },
        {
            id: 'FCP-CAL-021', module: MODULE, priority: 'MEDIUM', type: ['DATA_INTEGRITY'], executionContext: 'SERVER',
            allowedModes: ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'],
            name: 'Machine work calendars referenced by active machines are valid',
            description: 'customrecord_sd_res_machine.custrecord_sd_res_mach_work_calendar must point to an active, strictly valid calendar (readWorkCalendarStrict), otherwise the machine silently uses the work center calendar.',
            sourceRefs: [ref('readWorkCalendarStrict', 'lib/work_calendar_reader.js'), ref('resolveResourceCalendar', 'client/js/work_calendar.js')],
            businessRules: ['BR-CAL-007'],
            estimatedUnits: 400,
            execute: function (ctx) {
                var machines = ctx.fcp.searchAll({
                    type: 'customrecord_sd_res_machine',
                    filters: [['isinactive', 'is', 'F'], 'AND', ['custrecord_sd_res_mach_work_calendar', 'noneof', '@NONE@']],
                    columns: ['name', 'custrecord_sd_res_mach_work_calendar']
                }, function (r) { return { id: r.id, name: r.getValue('name'), calendarId: r.getValue('custrecord_sd_res_mach_work_calendar') }; }, 200);
                var lag = ctx.fcp.plannerLagContext();
                return { machines: machines.rows.map(function (m) { m.strict = !!lag.readWorkCalendarStrict(m.calendarId); return m; }) };
            },
            validate: function (out, ctx) {
                if (!out.machines.length) return { status: 'NOT_APPLICABLE', reason: 'No active machine has a work calendar.' };
                var bad = out.machines.filter(function (m) { return !m.strict; });
                ctx.assert.check('validMachineCalendars', bad.length === 0, 'all machine calendars strictly valid', { invalid: bad.length, checked: out.machines.length },
                    'Invalid machine calendars are ignored and the work center calendar is used instead', { invalid: bad.slice(0, 50) });
                return { actual: { checked: out.machines.length, invalid: bad.length },
                    evidence: bad.slice(0, 25).map(function (b) { return { recordType: 'customrecord_sd_res_machine', id: b.id, calendarId: b.calendarId }; }) };
            }
        }
    ];

    return { module: MODULE, tests: tests };
});
