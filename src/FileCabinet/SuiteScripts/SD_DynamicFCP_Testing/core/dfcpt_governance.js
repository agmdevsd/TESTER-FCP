/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Governance manager over N/runtime getRemainingUsage().
 *
 * Per-script usage limits as published in the Oracle NetSuite Help Center
 * topic "Script Type Usage Unit Limits" (SuiteScript 2.x). They are used only
 * to report the limit next to the measured remaining usage. Decisions use the
 * measured remaining usage from runtime, never these constants.
 *
 * The runtime module is injected so the logic can be verified under Node.
 */
define([], function () {

    var DOCUMENTED_LIMITS = Object.freeze({
        RESTLET: 5000,
        SUITELET: 1000,
        SCHEDULED: 10000,
        USEREVENT: 1000,
        CLIENT: 1000,
        MAPREDUCE_GETINPUTDATA: 10000,
        MAPREDUCE_MAP: 1000,
        MAPREDUCE_REDUCE: 5000,
        MAPREDUCE_SUMMARIZE: 10000
    });

    /**
     * @param {Object} runtime N/runtime (or a compatible object)
     * @param {Object} [options] { reserveUnits, scriptKind }
     */
    function create(runtime, options) {
        var o = options || {};
        var reserve = typeof o.reserveUnits === 'number' ? o.reserveUnits : 300;
        var kind = o.scriptKind || 'RESTLET';
        var initial = null;

        function remaining() {
            try {
                var v = runtime.getCurrentScript().getRemainingUsage();
                if (initial === null) initial = v;
                return v;
            } catch (e) {
                return null;
            }
        }
        remaining();

        return {
            remaining: remaining,
            reserve: reserve,
            limit: DOCUMENTED_LIMITS[kind] || null,
            scriptKind: kind,
            used: function () { var r = remaining(); return initial === null || r === null ? null : initial - r; },
            canSpend: function (units) { var r = remaining(); return r === null ? true : r - (units || 0) >= reserve; },
            snapshot: function () {
                var r = remaining();
                return { scriptKind: kind, documentedLimit: DOCUMENTED_LIMITS[kind] || null, initial: initial, remaining: r,
                    used: initial === null || r === null ? null : initial - r, reserve: reserve };
            }
        };
    }

    return { create: create, DOCUMENTED_LIMITS: DOCUMENTED_LIMITS };
});
