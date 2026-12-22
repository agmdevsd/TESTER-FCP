/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * REAL_TRANSACTION support: the only path through which a test may change REAL
 * records. One instance per test. It exists only when the run was authorized
 * (dfcpt_security: server switch, real-transaction role, confirmWrite,
 * writeReason) and the engine created it for that run.
 *
 *  - every target is checked against the server allow-list
 *    (settings.realTransaction.workOrderIds / workCenterIds) before any write;
 *  - planning changes go through the planner Suitelet action commit_changes,
 *    the same path the planner page uses (sd_dfcp_sl_planner.commitPlanningChanges);
 *  - every change is recorded with its before/after values and audited (N/log);
 *  - with restore=true, registered restorers run after the test, newest first,
 *    and each one verifies its result. Anything that could not be put back is
 *    reported as a leftover. There is no fictitious rollback: a NetSuite
 *    transaction that cannot be deleted stays and is reported.
 *
 * N modules are injected.
 */
define(['./dfcpt_constants'], function (C) {
    var PLAN = 'customrecord_sd_dfcp_plan_record';
    var PF = {
        name: 'name', wo: 'custrecord_sd_dfcp_plan_wo', task: 'custrecord_sd_dfcp_plan_task', wc: 'custrecord_sd_dfcp_plan_wc',
        start: 'custrecord_sd_dfcp_plan_start', end: 'custrecord_sd_dfcp_plan_end', setup: 'custrecord_sd_dfcp_plan_setup',
        run: 'custrecord_sd_dfcp_plan_run', expected: 'custrecord_sd_dfcp_plan_expt_hours', status: 'custrecord_sd_dfcp_plan_status',
        priority: 'custrecord_sd_dfcp_plan_priority', locked: 'custrecord_sd_dfcp_plan_locked', machine: 'custrecord_sd_dfcp_plan_mach',
        tool: 'custrecord_sd_dfcp_plan_profile'
    };
    var MAX_SYNC_COMMIT = 10; // above this commitPlanningChanges queues a background job (BR-COM-004)

    function blocked(message, details) {
        var e = new Error(message);
        e.name = 'DFCPT_BLOCKED_TARGET';
        e.details = details || null;
        return e;
    }

    function str(v) { return v === null || v === undefined ? '' : String(v); }

    /** Wall clock "YYYY-MM-DDTHH:mm:ss" of a Date in an IANA time zone (the format the planner sends). */
    function toWallClock(date, timeZone) {
        var parts = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit'
        }).formatToParts(date);
        var m = {};
        parts.forEach(function (p) { if (p.type !== 'literal') m[p.type] = p.value; });
        if (m.hour === '24') m.hour = '00';
        return m.year + '-' + m.month + '-' + m.day + 'T' + m.hour + ':' + m.minute + ':' + m.second;
    }

    /**
     * @param {Object} deps { record, search, runtime, https, logger, cfg, executionId, testId, restore, targets, reason, clock }
     */
    function create(deps) {
        var record = deps.record, search = deps.search, runtime = deps.runtime, https = deps.https, log = deps.logger;
        var cfg = deps.cfg;
        var allow = (cfg.settings && cfg.settings.realTransaction) || {};
        var targets = deps.targets || {};
        var restore = deps.restore !== false;
        var changes = [];
        var restorers = [];
        var finished = null;

        function audit(title, details) {
            var entry = Object.assign({ executionId: deps.executionId, testId: deps.testId, reason: deps.reason }, details);
            if (log) log.audit(title, entry);
        }

        function listed(list, id) { return (list || []).map(String).indexOf(String(id)) !== -1; }

        function requireTarget(key) {
            if (targets[key] === undefined || targets[key] === '') throw blocked('REAL_TRANSACTION target "' + key + '" is required by this test.', { target: key });
            return targets[key];
        }

        function assertWorkOrderAllowed(id) {
            if (!listed(allow.workOrderIds, id)) {
                throw blocked('Work order ' + id + ' is not in settings.realTransaction.workOrderIds.', { workOrderId: String(id) });
            }
        }

        function assertWorkCenterAllowed(id) {
            if (!listed(allow.workCenterIds, id)) {
                throw blocked('Work center ' + id + ' is not in settings.realTransaction.workCenterIds.', { workCenterId: String(id) });
            }
        }

        /** Planning record values the scenarios read, change and restore. */
        function snapshotPlanning(id) {
            var rec = record.load({ type: PLAN, id: id });
            var out = { id: String(id) };
            Object.keys(PF).forEach(function (k) { out[k] = rec.getValue(PF[k]); });
            out.statusText = rec.getText(PF.status);
            return out;
        }

        /** Loads a planning record and checks it may be changed: its work order is allow-listed, or (downtime) its work center. */
        function allowedPlanningRecord(id) {
            var snap;
            try { snap = snapshotPlanning(id); } catch (e) { throw blocked('Planning record ' + id + ' cannot be read: ' + e.message, { planningRecordId: String(id) }); }
            if (snap.wo) assertWorkOrderAllowed(snap.wo);
            else assertWorkCenterAllowed(snap.wc);
            return snap;
        }

        function userTimeZone() {
            var tz = null;
            try { tz = runtime.getCurrentUser().getPreference({ name: 'TIMEZONE' }); } catch (e) { tz = null; }
            return tz || 'America/Los_Angeles';
        }

        function recordChange(entry) {
            var e = Object.assign({ at: new Date().toISOString() }, entry);
            changes.push(e);
            audit('REAL_TRANSACTION change', e);
            return e;
        }

        /**
         * Calls commit_changes on the planner Suitelet (POST action=commit_changes&changes=<json>), like
         * client/js/changes.js. At most 10 changes so the commit is applied synchronously.
         */
        function commit(changeList, label) {
            if (!Array.isArray(changeList) || !changeList.length || changeList.length > MAX_SYNC_COMMIT) {
                throw new Error('commit expects 1-' + MAX_SYNC_COMMIT + ' changes.');
            }
            if (!https || typeof https.requestSuitelet !== 'function') {
                var u = new Error('N/https.requestSuitelet is not available in this account.');
                u.name = 'DFCPT_API_UNAVAILABLE';
                throw u;
            }
            var t0 = Date.now();
            var response = https.requestSuitelet({
                scriptId: cfg.settings.plannerScriptId,
                deploymentId: cfg.settings.plannerDeploymentId,
                method: https.Method.POST,
                urlParams: { action: 'commit_changes' },
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'changes=' + encodeURIComponent(JSON.stringify(changeList))
            });
            var json = null;
            try { json = JSON.parse(response.body || ''); } catch (e) { json = null; }
            var out = { code: response.code, json: json, ms: Date.now() - t0 };
            audit('REAL_TRANSACTION commit', { label: label || null, changes: changeList, code: out.code, success: json && json.success, results: json && json.results });
            return out;
        }

        /** Registers how to undo a change. fn() returns { outcome: 'RESTORED'|'RESTORE_FAILED'|'NOT_RESTORABLE', reason?, details? }. */
        function onRestore(target, fn) {
            restorers.push({ target: target, fn: fn });
        }

        /**
         * Polls `condition` until it returns a truthy value or the time runs out. Used for effects that
         * NetSuite applies in the background (the delayed planning sync after a work order completion).
         * Waits by checking the clock between polls; each poll's own searches count against governance.
         */
        function waitFor(condition, opts) {
            var o = opts || {};
            var timeoutMs = (o.timeoutSeconds !== undefined ? o.timeoutSeconds : (allow.completionWaitSeconds || 180)) * 1000;
            var intervalMs = (o.pollSeconds !== undefined ? o.pollSeconds : (allow.pollSeconds || 10)) * 1000;
            var start = Date.now(), polls = 0, value = null;
            while (true) {
                polls++;
                value = condition();
                if (value) return { ok: true, value: value, waitedMs: Date.now() - start, polls: polls };
                if (Date.now() - start + intervalMs > timeoutMs) return { ok: false, value: value, waitedMs: Date.now() - start, polls: polls };
                if (deps.canWait && !deps.canWait()) return { ok: false, value: value, waitedMs: Date.now() - start, polls: polls, stoppedBy: 'GOVERNANCE_OR_CANCEL' };
                var until = Date.now() + intervalMs;
                while (Date.now() < until) { /* wait for the next poll */ }
            }
        }

        /** Runs the restorers (newest first) when restore=true. Called once by the runner after teardown. */
        function finish() {
            if (finished) return finished;
            var outcomes = [];
            if (restore) {
                for (var i = restorers.length - 1; i >= 0; i--) {
                    var r = restorers[i], res;
                    try { res = r.fn() || { outcome: 'RESTORED' }; } catch (e) { res = { outcome: 'RESTORE_FAILED', reason: String(e.message || e).slice(0, 500) }; }
                    var o = Object.assign({ target: r.target }, res);
                    outcomes.push(o);
                    audit('REAL_TRANSACTION restore', o);
                }
            } else {
                restorers.forEach(function (r) { outcomes.push({ target: r.target, outcome: 'KEPT', reason: 'restore=false: the change stays in the account.' }); });
            }
            finished = {
                restore: restore,
                changes: changes.length,
                outcomes: outcomes,
                leftovers: outcomes.filter(function (o) { return o.outcome !== 'RESTORED'; })
            };
            return finished;
        }

        return {
            PLAN: PLAN, PF: PF,
            targets: targets,
            restore: restore,
            requireTarget: requireTarget,
            assertWorkOrderAllowed: assertWorkOrderAllowed,
            assertWorkCenterAllowed: assertWorkCenterAllowed,
            allowedPlanningRecord: allowedPlanningRecord,
            snapshotPlanning: snapshotPlanning,
            userTimeZone: userTimeZone,
            toWallClock: toWallClock,
            commit: commit,
            recordChange: recordChange,
            onRestore: onRestore,
            waitFor: waitFor,
            finish: finish,
            changes: function () { return changes.slice(); },
            record: record,
            search: search,
            str: str
        };
    }

    return { create: create, toWallClock: toWallClock, MAX_SYNC_COMMIT: MAX_SYNC_COMMIT, PLAN: PLAN, PF: PF, MODE: C.MODES.REAL_TRANSACTION };
});
