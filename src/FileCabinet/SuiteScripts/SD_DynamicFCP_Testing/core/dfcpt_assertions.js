/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Assertion library. Assertions are "soft": each one records a result object
 * ({ assertion, status, expected, actual, message, details }) and returns it,
 * so a single test reports every violated expectation, not only the first.
 *
 * Business assertions (capacity, dependencies, calendars, overlap) take the
 * model's rules as explicit parameters (capacity per bucket, simultaneous
 * capacity, dependency type). They never call the production function under
 * test to work out what is expected.
 *
 * Pure module: no NetSuite APIs.
 */
define([], function () {

    function isDateLike(v) {
        return v !== null && typeof v === 'object' && typeof v.getTime === 'function';
    }

    function toMs(v) {
        if (v === null || v === undefined || v === '') return NaN;
        if (isDateLike(v)) return v.getTime();
        if (typeof v === 'number') return v;
        return Date.parse(v);
    }

    function safeClone(value, depth) {
        var d = depth === undefined ? 6 : depth;
        if (value === undefined) return null;
        if (value === null || typeof value !== 'object') {
            if (typeof value === 'number' && !isFinite(value)) return String(value);
            if (typeof value === 'function') return '[function]';
            return value;
        }
        if (isDateLike(value)) return isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
        if (d <= 0) return '[truncated]';
        if (Array.isArray(value)) {
            var arr = value.slice(0, 200).map(function (v) { return safeClone(v, d - 1); });
            if (value.length > 200) arr.push('[+' + (value.length - 200) + ' more]');
            return arr;
        }
        var out = {};
        Object.keys(value).slice(0, 200).forEach(function (k) { out[k] = safeClone(value[k], d - 1); });
        return out;
    }

    function deepEqual(a, b) {
        if (a === b) return true;
        if (isDateLike(a) && isDateLike(b)) return a.getTime() === b.getTime();
        if (typeof a === 'number' && typeof b === 'number' && isNaN(a) && isNaN(b)) return true;
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        var ka = Object.keys(a), kb = Object.keys(b);
        if (ka.length !== kb.length) return false;
        for (var i = 0; i < ka.length; i++) {
            if (!Object.prototype.hasOwnProperty.call(b, ka[i])) return false;
            if (!deepEqual(a[ka[i]], b[ka[i]])) return false;
        }
        return true;
    }

    function firstDifference(a, b, path) {
        var p = path || '$';
        if (deepEqual(a, b)) return null;
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || isDateLike(a) || isDateLike(b)) {
            return { path: p, expected: safeClone(a, 2), actual: safeClone(b, 2) };
        }
        var keys = Object.keys(a).concat(Object.keys(b).filter(function (k) { return !Object.prototype.hasOwnProperty.call(a, k); }));
        for (var i = 0; i < keys.length; i++) {
            var diff = firstDifference(a[keys[i]], b[keys[i]], p + '.' + keys[i]);
            if (diff) return diff;
        }
        return { path: p, expected: safeClone(a, 2), actual: safeClone(b, 2) };
    }

    /**
     * Interval helpers for the business assertions. An interval is
     * { id, start, end, key? } with start/end as Date, ISO string or epoch ms.
     */
    function normaliseIntervals(intervals) {
        return (intervals || []).map(function (iv) {
            return { id: iv.id, key: iv.key === undefined ? '' : String(iv.key), start: toMs(iv.start), end: toMs(iv.end), raw: iv };
        });
    }

    /** Maximum number of intervals active at the same instant, per key (sweep line). */
    function peakConcurrency(intervals) {
        var byKey = {};
        intervals.forEach(function (iv) {
            (byKey[iv.key] = byKey[iv.key] || []).push(iv);
        });
        var result = {};
        Object.keys(byKey).forEach(function (key) {
            var events = [];
            byKey[key].forEach(function (iv) {
                events.push({ t: iv.start, d: 1, id: iv.id });
                events.push({ t: iv.end, d: -1, id: iv.id });
            });
            // Ends sort before starts at the same instant: back-to-back is not an overlap.
            events.sort(function (x, y) { return x.t - y.t || x.d - y.d; });
            var active = {}, current = 0, peak = 0, peakIds = [];
            events.forEach(function (e) {
                if (e.d > 0) { active[e.id] = true; current++; } else { delete active[e.id]; current--; }
                if (current > peak) { peak = current; peakIds = Object.keys(active); }
            });
            result[key] = { peak: peak, ids: peakIds };
        });
        return result;
    }

    function create() {
        var results = [];

        function record(name, passed, expected, actual, message, details) {
            var r = {
                assertion: name,
                status: passed ? 'PASSED' : 'FAILED',
                expected: safeClone(expected),
                actual: safeClone(actual),
                message: message || '',
                details: safeClone(details || {})
            };
            results.push(r);
            return r;
        }

        var api = {
            results: function () { return results.slice(); },
            failed: function () { return results.filter(function (r) { return r.status !== 'PASSED'; }); },
            count: function () { return results.length; },

            assertEqual: function (actual, expected, message) {
                return record('assertEqual', actual === expected, expected, actual, message);
            },
            assertNotEqual: function (actual, unexpected, message) {
                return record('assertNotEqual', actual !== unexpected, { not: unexpected }, actual, message);
            },
            assertDeepEqual: function (actual, expected, message) {
                var diff = firstDifference(expected, actual);
                return record('assertDeepEqual', !diff, expected, actual, message, diff ? { firstDifference: diff } : {});
            },
            assertTrue: function (value, message, details) {
                return record('assertTrue', value === true, true, value, message, details);
            },
            assertFalse: function (value, message, details) {
                return record('assertFalse', value === false, false, value, message, details);
            },
            assertNull: function (value, message) {
                return record('assertNull', value === null, null, value, message);
            },
            assertNotNull: function (value, message) {
                return record('assertNotNull', value !== null && value !== undefined, 'not null', value, message);
            },
            assertDefined: function (value, message) {
                return record('assertDefined', value !== undefined, 'defined', value === undefined ? '[undefined]' : value, message);
            },
            assertUndefined: function (value, message) {
                return record('assertUndefined', value === undefined, '[undefined]', value, message);
            },
            assertGreaterThan: function (actual, limit, message) {
                return record('assertGreaterThan', typeof actual === 'number' && actual > limit, '> ' + limit, actual, message);
            },
            assertGreaterThanOrEqual: function (actual, limit, message) {
                return record('assertGreaterThanOrEqual', typeof actual === 'number' && actual >= limit, '>= ' + limit, actual, message);
            },
            assertLessThan: function (actual, limit, message) {
                return record('assertLessThan', typeof actual === 'number' && actual < limit, '< ' + limit, actual, message);
            },
            assertLessThanOrEqual: function (actual, limit, message) {
                return record('assertLessThanOrEqual', typeof actual === 'number' && actual <= limit, '<= ' + limit, actual, message);
            },
            assertContains: function (container, item, message) {
                var ok = typeof container === 'string' ? container.indexOf(item) !== -1
                    : Array.isArray(container) ? container.some(function (c) { return deepEqual(c, item); }) : false;
                return record('assertContains', ok, { contains: item }, container, message);
            },
            assertNotContains: function (container, item, message) {
                var has = typeof container === 'string' ? container.indexOf(item) !== -1
                    : Array.isArray(container) ? container.some(function (c) { return deepEqual(c, item); }) : false;
                return record('assertNotContains', !has, { notContains: item }, container, message);
            },
            assertArrayLength: function (arr, length, message) {
                var ok = Array.isArray(arr) && arr.length === length;
                return record('assertArrayLength', ok, length, Array.isArray(arr) ? arr.length : '[not an array]', message);
            },
            assertThrows: function (fn, expectedPattern, message) {
                var thrown = null;
                try { fn(); } catch (e) { thrown = e; }
                var text = thrown ? String((thrown.name || '') + ': ' + (thrown.message || thrown)) : null;
                var ok = !!thrown && (!expectedPattern || new RegExp(expectedPattern).test(text));
                return record('assertThrows', ok, expectedPattern ? { throwsMatching: String(expectedPattern) } : 'throws', text || '[did not throw]', message);
            },
            assertDateEqual: function (actual, expected, message, toleranceMs) {
                var a = toMs(actual), e = toMs(expected), tol = toleranceMs || 0;
                return record('assertDateEqual', isFinite(a) && isFinite(e) && Math.abs(a - e) <= tol,
                    isFinite(e) ? new Date(e) : expected, isFinite(a) ? new Date(a) : actual, message, { toleranceMs: tol });
            },
            assertDateBefore: function (actual, limit, message) {
                var a = toMs(actual), l = toMs(limit);
                return record('assertDateBefore', isFinite(a) && isFinite(l) && a < l,
                    { before: isFinite(l) ? new Date(l) : limit }, isFinite(a) ? new Date(a) : actual, message);
            },
            assertDateAfter: function (actual, limit, message) {
                var a = toMs(actual), l = toMs(limit);
                return record('assertDateAfter', isFinite(a) && isFinite(l) && a > l,
                    { after: isFinite(l) ? new Date(l) : limit }, isFinite(a) ? new Date(a) : actual, message);
            },
            assertWithinTolerance: function (actual, expected, tolerance, message) {
                var ok = typeof actual === 'number' && typeof expected === 'number' && Math.abs(actual - expected) <= tolerance;
                return record('assertWithinTolerance', ok, expected, actual, message, { tolerance: tolerance });
            },
            assertNoDuplicates: function (values, message) {
                var seen = {}, dups = [];
                (values || []).forEach(function (v) {
                    var k = typeof v === 'object' ? JSON.stringify(v) : String(v);
                    if (seen[k]) { if (dups.indexOf(k) === -1) dups.push(k); } else seen[k] = true;
                });
                return record('assertNoDuplicates', dups.length === 0, [], dups, message, { checked: (values || []).length });
            },
            /** existsFn(type, id) -> boolean, supplied by the test context (read-only lookup). */
            assertRecordExists: function (type, id, existsFn, message) {
                var exists = false, err = null;
                try { exists = existsFn(type, id) === true; } catch (e) { err = e.message; }
                return record('assertRecordExists', exists, { type: type, id: id, exists: true }, { exists: exists }, message, err ? { error: err } : {});
            },
            assertRecordNotExists: function (type, id, existsFn, message) {
                var exists = true, err = null;
                try { exists = existsFn(type, id) === true; } catch (e) { err = e.message; }
                return record('assertRecordNotExists', !exists && !err, { type: type, id: id, exists: false }, { exists: exists }, message, err ? { error: err } : {});
            },
            /**
             * loads: { bucketKey: hours }, capacity: { bucketKey: hours } or a number for every bucket.
             * Fails for every bucket whose load exceeds capacity by more than tolerance.
             */
            assertNoCapacityViolation: function (loads, capacity, options, message) {
                var tol = (options && options.tolerance) || 0.001;
                var violations = [];
                Object.keys(loads || {}).forEach(function (key) {
                    var cap = typeof capacity === 'number' ? capacity : (capacity || {})[key];
                    if (cap === undefined || cap === null) return;
                    if (loads[key] - cap > tol) violations.push({ bucket: key, load: loads[key], capacity: cap, excess: loads[key] - cap });
                });
                return record('assertNoCapacityViolation', violations.length === 0, 'load <= capacity in every bucket',
                    { violations: violations.length }, message, { violations: violations.slice(0, 50), checkedBuckets: Object.keys(loads || {}).length });
            },
            /**
             * schedule: { id: { start, end } }, links: [{ predecessor, successor, type: 'FS'|'SS', lagMinutes }].
             * FS: successor.start >= predecessor.end + lag. SS: successor.start >= predecessor.start + lag.
             */
            assertDependenciesRespected: function (schedule, links, message) {
                var violations = [];
                (links || []).forEach(function (l) {
                    var p = schedule[l.predecessor], s = schedule[l.successor];
                    if (!p || !s) return;
                    var lagMs = (l.lagMinutes || 0) * 60000;
                    var type = (l.type || 'FS').toUpperCase();
                    var anchor = type === 'SS' ? toMs(p.start) : toMs(p.end);
                    var sStart = toMs(s.start);
                    if (isFinite(anchor) && isFinite(sStart) && sStart + 1000 < anchor + lagMs) {
                        violations.push({ predecessor: l.predecessor, successor: l.successor, type: type,
                            requiredStart: new Date(anchor + lagMs).toISOString(), actualStart: new Date(sStart).toISOString() });
                    }
                });
                return record('assertDependenciesRespected', violations.length === 0, 'every successor starts after its predecessor',
                    { violations: violations.length }, message, { violations: violations.slice(0, 50), checkedLinks: (links || []).length });
            },
            /**
             * intervals: [{ id, start, end }]; workingWindows: array of [start, end] or { start, end } or
             * function(interval) -> windows. Fails when any part of an interval is outside the windows.
             */
            assertCalendarRespected: function (intervals, workingWindows, message) {
                var violations = [];
                normaliseIntervals(intervals).forEach(function (iv) {
                    if (!isFinite(iv.start) || !isFinite(iv.end) || iv.end <= iv.start) return;
                    var windows = (typeof workingWindows === 'function' ? workingWindows(iv.raw) : workingWindows || []).map(function (w) {
                        // Accepts [startMs, endMs] or { start, end } (Date, ISO string or epoch ms).
                        return Array.isArray(w) ? [toMs(w[0]), toMs(w[1])] : [toMs(w.start), toMs(w.end)];
                    }).sort(function (x, y) { return x[0] - y[0]; });
                    var cursor = iv.start;
                    (windows || []).forEach(function (w) {
                        if (w[1] <= cursor || w[0] >= iv.end) return;
                        if (w[0] > cursor) return;
                        cursor = Math.max(cursor, Math.min(w[1], iv.end));
                    });
                    if (cursor < iv.end) violations.push({ id: iv.id, start: new Date(iv.start).toISOString(),
                        end: new Date(iv.end).toISOString(), outsideFrom: new Date(cursor).toISOString() });
                });
                return record('assertCalendarRespected', violations.length === 0, 'every interval inside working time',
                    { violations: violations.length }, message, { violations: violations.slice(0, 50) });
            },
            assertOperationUnchanged: function (before, after, fields, message) {
                var changed = [];
                (fields || Object.keys(before || {})).forEach(function (f) {
                    var b = before ? before[f] : undefined, a = after ? after[f] : undefined;
                    if (!deepEqual(b, a)) changed.push({ field: f, before: safeClone(b, 2), after: safeClone(a, 2) });
                });
                return record('assertOperationUnchanged', changed.length === 0, 'no field changed', { changed: changed.length },
                    message, { changes: changed, operationId: before && before.id });
            },
            /**
             * intervals: [{ id, key, start, end }] grouped by key (e.g. machine).
             * options.simultaneousCapacity: number of operations allowed at once per key
             * (a number, or { key: n }). Default 1. Back-to-back intervals are not overlaps.
             */
            assertNoOverlapping: function (intervals, options, message) {
                var capOpt = options && options.simultaneousCapacity;
                var peaks = peakConcurrency(normaliseIntervals(intervals).filter(function (iv) {
                    return isFinite(iv.start) && isFinite(iv.end) && iv.end > iv.start;
                }));
                var violations = [];
                Object.keys(peaks).forEach(function (key) {
                    var cap = typeof capOpt === 'number' ? capOpt : (capOpt && capOpt[key]) || 1;
                    if (peaks[key].peak > cap) violations.push({ key: key, peak: peaks[key].peak, allowed: cap, ids: peaks[key].ids });
                });
                return record('assertNoOverlapping', violations.length === 0, 'concurrency within the allowed capacity',
                    { violations: violations.length }, message, { violations: violations.slice(0, 50) });
            },
            assertGovernanceWithinLimit: function (used, limit, message) {
                return record('assertGovernanceWithinLimit', typeof used === 'number' && used <= limit, '<= ' + limit + ' units', used, message);
            },
            /** Records a check that the test evaluated itself (for example a loop over records). */
            check: function (name, passed, expected, actual, message, details) {
                return record(name, passed === true, expected, actual, message, details);
            }
        };
        return api;
    }

    return {
        create: create,
        deepEqual: deepEqual,
        safeClone: safeClone,
        peakConcurrency: function (intervals) { return peakConcurrency(normaliseIntervals(intervals)); },
        toMs: toMs
    };
});
