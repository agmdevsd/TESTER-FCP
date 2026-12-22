/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Static fixtures and INDEPENDENT oracles.
 *
 * The oracles compute expected values with a different method from the
 * production code under test:
 *  - workingMinutesOracle samples every real minute of an interval and checks
 *    it against the wall-clock shift windows; FCP code instead builds
 *    intervals (calendar_resolver) or sums per-day hour fractions
 *    (shift_idle_minutes).
 *  - dailyLoadOracle splits intervals at calendar-day boundaries with plain
 *    arithmetic in UTC.
 *  - detectCycles is a plain DFS, unrelated to any FCP traversal.
 *
 * Pure module: runs in NetSuite and under Node.
 */
define([], function () {
    var MINUTE = 60000, HOUR = 3600000, DAY = 86400000;

    /** Calendar fixtures in the shape FCP calendars use (calendar_resolver / work_calendar_reader). */
    var CALENDARS = {
        STANDARD_UTC: { calendarId: 'FX-STD', valid: true, strictValid: true, timeZone: 'UTC', dailyHours: 8, startAtHour: 8,
            shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: [] },
        STANDARD_NY: { calendarId: 'FX-NY', valid: true, strictValid: true, timeZone: 'America/New_York', dailyHours: 8, startAtHour: 8,
            shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: [] },
        HOLIDAY_UTC: { calendarId: 'FX-HOL', valid: true, strictValid: true, timeZone: 'UTC', dailyHours: 8, startAtHour: 8,
            shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: ['2026-01-07'] },
        NIGHT_UTC: { calendarId: 'FX-NIGHT', valid: true, strictValid: true, timeZone: 'UTC', dailyHours: 8, startAtHour: 22,
            shiftStartRef: null, workDays: [0, 1, 2, 3, 4, 5, 6], holidays: [] },
        EARLY_UTC: { calendarId: 'FX-EARLY', valid: true, strictValid: true, timeZone: 'UTC', dailyHours: 6, startAtHour: 6,
            shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: [] },
        ZERO_UTC: { calendarId: 'FX-ZERO', valid: true, strictValid: true, timeZone: 'UTC', dailyHours: 0, startAtHour: 8,
            shiftStartRef: null, workDays: [1, 2, 3, 4, 5], holidays: [] }
    };

    function utc(y, m, d, h, mi) { return Date.UTC(y, m - 1, d, h || 0, mi || 0, 0); }

    var partsCache = {};
    function wallParts(ms, timeZone) {
        var tz = timeZone || 'UTC';
        if (tz === 'UTC') {
            var d = new Date(ms);
            return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay() };
        }
        var fmt = partsCache[tz] || (partsCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric',
            day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short', hour12: false }));
        var out = {};
        fmt.formatToParts(new Date(ms)).forEach(function (p) { out[p.type] = p.value; });
        var dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
        return { y: +out.year, m: +out.month, d: +out.day, h: (+out.hour) % 24, mi: +out.minute, dow: dowMap[out.weekday] };
    }

    function dayKey(y, m, d) { return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0'); }

    /**
     * True when the instant falls inside a shift of the calendar. A shift starts
     * on a working, non-holiday day D at startAtHour and lasts dailyHours (it may
     * cross midnight). Membership is checked in wall-clock minutes.
     */
    function inShift(ms, cal) {
        var p = wallParts(ms, cal.timeZone);
        var wallMin = p.h * 60 + p.mi;
        var startMin = cal.startAtHour * 60, endMin = startMin + cal.dailyHours * 60;
        // Shift that started today.
        var todayKey = dayKey(p.y, p.m, p.d);
        if (cal.workDays.indexOf(p.dow) !== -1 && cal.holidays.indexOf(todayKey) === -1 && wallMin >= startMin && wallMin < endMin) {
            return { owner: todayKey };
        }
        // Tail of a shift that started yesterday and crosses midnight.
        if (endMin > 1440) {
            var y = new Date(Date.UTC(p.y, p.m - 1, p.d) - DAY);
            var yKey = dayKey(y.getUTCFullYear(), y.getUTCMonth() + 1, y.getUTCDate());
            if (cal.workDays.indexOf(y.getUTCDay()) !== -1 && cal.holidays.indexOf(yKey) === -1 && wallMin + 1440 < endMin) {
                return { owner: yKey };
            }
        }
        return null;
    }

    /**
     * Working minutes inside [startMs, endMs), by brute-force sampling of each minute.
     * Returns { total, byOwnerDay } (ownership = day the shift started).
     */
    function workingMinutesOracle(startMs, endMs, cal) {
        var total = 0, byOwnerDay = {};
        for (var t = startMs; t < endMs; t += MINUTE) {
            var hit = inShift(t, cal);
            if (hit) { total++; byOwnerDay[hit.owner] = (byOwnerDay[hit.owner] || 0) + 1; }
        }
        return { total: total, byOwnerDay: byOwnerDay };
    }

    /** Working windows [start, end) between two instants, derived from the minute oracle. */
    function workingWindowsOracle(startMs, endMs, cal) {
        var windows = [], open = null;
        for (var t = startMs; t < endMs; t += MINUTE) {
            var hit = !!inShift(t, cal);
            if (hit && open === null) open = t;
            if (!hit && open !== null) { windows.push([open, t]); open = null; }
        }
        if (open !== null) windows.push([open, endMs]);
        return windows;
    }

    /** Hours per UTC calendar day for intervals keyed by `key` (e.g. work center). */
    function dailyLoadOracle(intervals) {
        var load = {};
        (intervals || []).forEach(function (iv) {
            var s = iv.start, e = iv.end;
            while (s < e) {
                var dayStart = Math.floor(s / DAY) * DAY;
                var sliceEnd = Math.min(e, dayStart + DAY);
                var k = iv.key + '|' + new Date(dayStart).toISOString().slice(0, 10);
                load[k] = (load[k] || 0) + (sliceEnd - s) / HOUR;
                s = sliceEnd;
            }
        });
        return load;
    }

    /** Cycles in a directed graph { node: [successors] } (plain DFS). Returns list of cycles as node arrays. */
    function detectCycles(graph) {
        var color = {}, stack = [], cycles = [];
        function visit(n) {
            color[n] = 1; stack.push(n);
            (graph[n] || []).forEach(function (m) {
                if (color[m] === 1) cycles.push(stack.slice(stack.indexOf(m)).concat(m));
                else if (!color[m]) visit(m);
            });
            stack.pop(); color[n] = 2;
        }
        Object.keys(graph).forEach(function (n) { if (!color[n]) visit(n); });
        return cycles;
    }

    /**
     * Synthetic predecessor chains for performance runs: `count` operations in
     * work orders of `opsPerWo`, in the row shape gap_lag_sync.buildGapSyncPairs reads.
     */
    function syntheticPlanRows(count, opsPerWo) {
        var rows = [];
        var per = opsPerWo || 5;
        var base = utc(2026, 3, 2, 8, 0);
        for (var i = 0; i < count; i++) {
            var seq = (i % per) + 1;
            var start = base + Math.floor(i / per) * DAY + (seq - 1) * 2 * HOUR;
            rows.push({
                planRecordId: String(100000 + i),
                manufacturingTaskId: String(200000 + i),
                predecessorId: seq > 1 ? String(200000 + i - 1) : '',
                sequenceNumber: seq * 10,
                workCenterId: String(1 + (i % 4)),
                operationName: 'Op ' + i,
                startDate: new Date(start).toISOString(),
                endDate: new Date(start + 90 * MINUTE).toISOString(),
                isGap: false
            });
        }
        return rows;
    }

    return {
        MINUTE: MINUTE, HOUR: HOUR, DAY: DAY,
        CALENDARS: CALENDARS,
        utc: utc,
        wallParts: wallParts,
        inShift: inShift,
        workingMinutesOracle: workingMinutesOracle,
        workingWindowsOracle: workingWindowsOracle,
        dailyLoadOracle: dailyLoadOracle,
        detectCycles: detectCycles,
        syntheticPlanRows: syntheticPlanRows,
        clone: function (o) { return JSON.parse(JSON.stringify(o)); }
    };
});
