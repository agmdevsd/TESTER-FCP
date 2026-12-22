/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Test runner. Executes setup -> execute -> validate -> teardown for each test
 * with isolation (a failure never stops the run), dependency blocking, mode and
 * environment gating, governance reserve, time budget and cooperative
 * cancellation. Results are handed to onResult as soon as each test ends, so
 * a later crash cannot lose earlier results.
 *
 * Status rules:
 *  - PASSED only when validate recorded at least one assertion and none failed.
 *  - A test that records no assertions is an ERROR, never a pass.
 *  - Tests that never ran are SKIPPED/BLOCKED/NOT_APPLICABLE/NOT_IMPLEMENTED,
 *    each with a reason.
 *
 * Pure module: NetSuite access arrives through the injected context factory
 * and governance object.
 */
define(['./dfcpt_constants', './dfcpt_assertions', './dfcpt_diagnostics'], function (C, Assertions, Diagnostics) {
    var S = C.TEST_STATUS;

    function now(clock) { return clock ? clock() : Date.now(); }

    function sanitiseError(e) {
        if (!e) return null;
        var message = String(e.message || e).slice(0, 2000);
        var stack = String(e.stack || '').split('\n').slice(0, 8)
            .map(function (line) { return line.replace(/\(.*[\\\/]([^\\\/]+:\d+:\d+)\)/, '($1)'); })
            .join('\n');
        return { name: e.name || 'Error', message: message, stack: stack };
    }

    function baseResult(test) {
        return {
            testId: test.id,
            module: test.module,
            name: test.name,
            type: test.types,
            priority: test.priority,
            executionContext: test.executionContext,
            status: null,
            reason: null,
            startedAt: null,
            finishedAt: null,
            durationMs: 0,
            governanceUsed: null,
            governanceRemaining: null,
            expected: null,
            actual: null,
            assertions: [],
            metrics: {},
            evidence: [],
            createdRecords: [],
            cleanup: null,
            error: null,
            diagnostics: null
        };
    }

    function skipped(test, status, reason) {
        var r = baseResult(test);
        r.status = status;
        r.reason = reason;
        return r;
    }

    /** Returns a reason string when the test must not run in this mode/environment, else null. */
    function gate(test, run) {
        if (test.external) {
            return { status: S.SKIPPED, reason: 'Executed by the external runner (' + test.executionContext + '); results arrive through registerExternalResults.' };
        }
        if (!test.execute) return { status: S.NOT_IMPLEMENTED, reason: 'No execute() implementation is registered.' };
        if (test.allowedModes.length && test.allowedModes.indexOf(run.mode) === -1) {
            return { status: S.SKIPPED, reason: 'Test runs only in modes: ' + test.allowedModes.join(', ') + '.' };
        }
        if (!test.readOnly && C.WRITE_MODES.indexOf(run.mode) === -1) {
            return { status: S.SKIPPED, reason: 'Test writes data and requires ' + (test.allowedModes.length ? test.allowedModes.join(' or ') : 'SANDBOX_WRITE') + ' mode.' };
        }
        if (test.requiresSandbox && run.environment !== 'SANDBOX') {
            return { status: S.NOT_APPLICABLE, reason: 'Test requires a Sandbox account (current: ' + run.environment + ').' };
        }
        return null;
    }

    /**
     * @param {Object} run
     * @param {Array} run.tests ordered normalised definitions
     * @param {string} run.mode
     * @param {string} run.environment
     * @param {function(test):Object} run.contextFactory builds the per-test context
     * @param {Object} [run.governance] { remaining():number }
     * @param {number} [run.reserveUnits] stop when remaining usage drops below this
     * @param {number} [run.maxDurationMs] stop when the run exceeds this wall time
     * @param {function():boolean} [run.isCancelled]
     * @param {function(result)} [run.onResult]
     * @param {Object} [run.previousResults] testId -> status from earlier slices (checkpoint resume)
     * @param {function():number} [run.clock]
     * @returns {{results:Array, stopReason:(string|null), remaining:Array<string>}}
     */
    function runTests(run) {
        var results = [];
        var statusById = Object.assign({}, run.previousResults || {});
        var startedAt = now(run.clock);
        var stopReason = null;
        var remaining = [];

        function emit(r) {
            if (r.status !== S.PASSED && r.status !== S.SKIPPED && r.status !== S.NOT_APPLICABLE) {
                r.diagnostics = Diagnostics.build(r, run.testIndex ? run.testIndex[r.testId] : null, run);
            }
            results.push(r);
            statusById[r.testId] = r.status;
            if (run.onResult) {
                try { run.onResult(r); } catch (e) { r.persistError = sanitiseError(e); }
            }
        }

        for (var i = 0; i < run.tests.length; i++) {
            var test = run.tests[i];
            if (stopReason) { remaining.push(test.id); continue; }

            if (run.isCancelled && run.isCancelled()) { stopReason = 'CANCELLED'; remaining.push(test.id); continue; }
            if (run.maxDurationMs && now(run.clock) - startedAt > run.maxDurationMs) { stopReason = 'TIME_BUDGET'; remaining.push(test.id); continue; }
            if (run.governance && run.reserveUnits) {
                var left = run.governance.remaining();
                if (left - test.estimatedUnits < run.reserveUnits) { stopReason = 'GOVERNANCE_RESERVE'; remaining.push(test.id); continue; }
            }

            var g = gate(test, run);
            if (g) { emit(skipped(test, g.status, g.reason)); continue; }

            var blockedBy = test.dependencies.filter(function (dep) { return statusById[dep] !== S.PASSED; });
            if (blockedBy.length) {
                emit(skipped(test, S.BLOCKED, 'Dependencies did not pass: ' + blockedBy.map(function (d) {
                    return d + '=' + (statusById[d] || 'NOT_RUN');
                }).join(', ')));
                continue;
            }

            emit(executeOne(test, run));
        }

        return { results: results, stopReason: stopReason, remaining: remaining };
    }

    /** NetSuite permission errors (role or custom record access), as opposed to defects. */
    function isPermissionError(e) {
        var name = String((e && (e.name || e.code)) || '');
        return name === 'INSUFFICIENT_PERMISSION' || name === 'SSS_INSUFFICIENT_PERMISSION' ||
            /^Permission Violation/i.test(String((e && e.message) || ''));
    }

    function executeOne(test, run) {
        var r = baseResult(test);
        var ctx = null;
        var t0 = now(run.clock);
        var g0 = run.governance ? run.governance.remaining() : null;
        r.startedAt = new Date(t0).toISOString();
        var phase = 'context';
        try {
            ctx = run.contextFactory(test);
            ctx.assert = ctx.assert || Assertions.create();
            phase = 'setup';
            if (test.setup) test.setup(ctx);
            phase = 'execute';
            var output = test.execute(ctx);
            phase = 'validate';
            var verdict = test.validate(output, ctx) || {};
            r.expected = Assertions.safeClone(verdict.expected === undefined ? null : verdict.expected);
            r.actual = Assertions.safeClone(verdict.actual === undefined ? null : verdict.actual);
            if (verdict.evidence) r.evidence = Assertions.safeClone(verdict.evidence);
            r.assertions = ctx.assert.results();
            var failed = ctx.assert.failed();
            if (verdict.status === S.NOT_APPLICABLE || verdict.status === S.BLOCKED || verdict.status === S.SKIPPED) {
                r.status = verdict.status;
                r.reason = verdict.reason || 'Reported by the test.';
            } else if (failed.length) {
                r.status = S.FAILED;
                r.reason = failed.length + ' of ' + r.assertions.length + ' assertions failed.';
            } else if (!r.assertions.length) {
                r.status = S.ERROR;
                r.reason = 'The test recorded no assertions, so it cannot pass.';
            } else {
                r.status = S.PASSED;
            }
        } catch (e) {
            r.error = sanitiseError(e);
            if (e && e.name === 'DFCPT_BLOCKED_TARGET') {
                // REAL_TRANSACTION target missing or not on the server allow-list: nothing was changed.
                r.status = S.BLOCKED;
                r.reason = r.error.message;
                r.blockedBy = { type: 'REAL_TARGET', phase: phase, details: e.details || null };
            } else if (isPermissionError(e)) {
                // The account configuration, not the code under test, stopped the test:
                // report which role was used so an administrator can grant the permission.
                var u = (ctx && ctx.user) || {};
                r.status = S.BLOCKED;
                r.reason = 'Missing NetSuite permission for role ' + (u.roleId || u.role || 'unknown') + (u.role ? ' (internal id ' + u.role + ')' : '') +
                    ' during ' + phase + ': ' + r.error.message;
                r.blockedBy = { type: 'PERMISSION', role: u.role ? String(u.role) : null, roleId: u.roleId || null, phase: phase, code: e.name };
            } else {
                r.status = S.ERROR;
                r.reason = 'Exception during ' + phase + '.';
            }
            if (ctx && ctx.assert) r.assertions = ctx.assert.results();
        }
        // Teardown always runs once setup was attempted, and never hides the result.
        if (ctx && test.teardown && phase !== 'context') {
            try { test.teardown(ctx); } catch (te) { r.teardownError = sanitiseError(te); }
        }
        if (ctx && ctx.real) {
            // Real changes are listed, and undone when restore=true, even if the test failed.
            try { r.restore = ctx.real.finish(); } catch (re) { r.restoreError = sanitiseError(re); }
            r.realChanges = ctx.real.changes();
            if (r.restore && r.restore.leftovers.length && r.restore.restore) {
                r.reason = (r.reason ? r.reason + ' ' : '') + r.restore.leftovers.length + ' change(s) could not be restored (see restore.leftovers).';
            }
        }
        if (ctx) {
            r.metrics = ctx.metrics ? ctx.metrics.snapshot() : {};
            if (ctx.data) {
                // Records the test created and did not clean in teardown are deleted
                // here (newest first). Failures are reported, never hidden.
                try { ctx.data.cleanupTest(test.id); } catch (ce) { r.cleanupError = sanitiseError(ce); }
                r.createdRecords = ctx.data.createdBy(test.id);
                r.cleanup = ctx.data.cleanupReport(test.id);
            }
        }
        var t1 = now(run.clock);
        r.finishedAt = new Date(t1).toISOString();
        r.durationMs = t1 - t0;
        if (run.governance) {
            var g1 = run.governance.remaining();
            r.governanceUsed = g0 - g1;
            r.governanceRemaining = g1;
        }
        return r;
    }

    return { runTests: runTests, executeOne: executeOne, gate: gate, sanitiseError: sanitiseError, skipped: skipped };
});
