/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Automated diagnostics for failed, errored or blocked results.
 *
 * Everything reported comes from the test definition (sourceRefs,
 * businessRules, diagnosticHints written by the test author after reading the
 * code) or from the run itself (assertions, error, stack). The module never
 * invents a line number or a cause: line numbers come only from a captured
 * stack frame or an explicit sourceRef, and every cause is labelled HYPOTHESIS
 * unless the test marks it CONFIRMED.
 *
 * Pure module: no NetSuite APIs.
 */
define([], function () {

    var SEVERITY_BY_PRIORITY = { CRITICAL: 'CRITICAL', HIGH: 'HIGH', MEDIUM: 'MEDIUM', LOW: 'LOW' };

    function severity(result, test) {
        if (result.status === 'BLOCKED' || result.status === 'NOT_IMPLEMENTED') return 'INFORMATIONAL';
        var base = SEVERITY_BY_PRIORITY[(test && test.priority) || result.priority] || 'MEDIUM';
        if (test && test.diagnosticHints && test.diagnosticHints.severity) return test.diagnosticHints.severity;
        return base;
    }

    function stackLocation(error) {
        if (!error || !error.stack) return null;
        var frames = String(error.stack).split('\n');
        for (var i = 0; i < frames.length; i++) {
            var m = frames[i].match(/([A-Za-z0-9_\-.]+\.js):(\d+):(\d+)/);
            if (m) return { file: m[1], line: Number(m[2]), column: Number(m[3]), source: 'stack' };
        }
        return null;
    }

    function build(result, test, run) {
        var hints = (test && test.diagnosticHints) || {};
        var refs = (test && test.sourceRefs) || [];
        var primary = refs[0] || {};
        var loc = stackLocation(result.error);
        var failedAssertions = (result.assertions || []).filter(function (a) { return a.status !== 'PASSED'; });
        var difference = failedAssertions.slice(0, 10).map(function (a) {
            return { assertion: a.assertion, message: a.message, expected: a.expected, actual: a.actual, details: a.details };
        });

        var possibleCause = hints.possibleCause || null;
        var causeStatus = hints.causeConfirmed === true ? 'CONFIRMED' : (possibleCause ? 'HYPOTHESIS' : 'UNKNOWN');
        if (!possibleCause && result.status === 'ERROR' && result.error) {
            possibleCause = 'The test raised ' + result.error.name + ': ' + result.error.message;
            causeStatus = 'OBSERVED_ERROR';
        }
        if (result.status === 'BLOCKED') {
            possibleCause = result.reason;
            causeStatus = 'OBSERVED';
        }

        return {
            module: result.module,
            severity: severity(result, test),
            sourceFile: primary.file || (loc && loc.file) || null,
            functionName: primary.function || null,
            lineNumber: (loc && loc.line) || primary.line || null,
            lineSource: loc ? 'stack' : (primary.line ? 'sourceRef' : null),
            relatedFunctions: refs.slice(1).map(function (r) { return (r.file || '') + (r.function ? '#' + r.function : ''); }),
            relatedRecords: (result.evidence || []).filter(function (e) { return e && e.recordType; }).slice(0, 25),
            businessRules: (test && test.businessRules) || [],
            difference: difference,
            possibleCause: possibleCause,
            causeStatus: causeStatus,
            suggestedCorrection: hints.suggestedCorrection || null,
            reproduction: {
                restlet: { method: 'POST', body: { action: 'runTest', testId: result.testId, mode: run && run.mode } },
                environment: run && run.environment,
                steps: hints.reproductionSteps || null
            },
            evidence: (result.evidence || []).slice(0, 25)
        };
    }

    return { build: build, severity: severity, stackLocation: stackLocation };
});
