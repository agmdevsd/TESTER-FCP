/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Adapter between tests and NetSuite/Dynamic FCP. Tests reach production code
 * and data only through this object, which:
 *  - exposes the real FCP modules (ctx.fcp.libs.*);
 *  - runs read-only searches with fixed record/field ids, bounded by
 *    maxRecordsScanned, and counts them in the test metrics;
 *  - calls read-only Suitelet actions of the real planner (integration tests);
 *  - builds the real planner_lag_context with N/record, N/format, N/log.
 *
 * All NetSuite modules are injected, so the adapter can be exercised under
 * Node with fakes in unit tests.
 */
define([], function () {

    /** Planner Suitelet actions the adapter may call. All are read-only in sd_dfcp_sl_planner.js. */
    var READ_ONLY_PLANNER_ACTIONS = ['get_planning_data', 'get_work_centers', 'get_shifts', 'get_resources',
        'get_constraints', 'get_filter_definitions', 'get_filter_field_catalog', 'get_display_definitions',
        'get_display_field_catalog', 'get_format_config'];

    /**
     * @param {Object} deps
     * @param {Object} deps.libs FCP modules (dfcpt_fcp_modules)
     * @param {Object} deps.search N/search
     * @param {Object} deps.record N/record
     * @param {Object} deps.format N/format
     * @param {Object} deps.runtime N/runtime
     * @param {Object} deps.https N/https
     * @param {Object} deps.log N/log
     * @param {Object} deps.config framework configuration
     * @param {Object} deps.metrics per-test metrics
     */
    function create(deps) {
        var search = deps.search, record = deps.record, format = deps.format, runtime = deps.runtime;
        var https = deps.https, nsLog = deps.log, cfg = deps.config, metrics = deps.metrics;
        var maxScan = (cfg && cfg.maxRecordsScanned) || 1000;
        var lagContext = null;

        function count(name, n) { if (metrics) metrics.count(name, n); }

        function timezone() {
            try {
                return runtime.getCurrentScript().getParameter({ name: 'custscript_timezone' }) ||
                    runtime.getCurrentUser().getPreference({ name: 'TIMEZONE' }) || 'America/Los_Angeles';
            } catch (e) {
                return 'America/Los_Angeles';
            }
        }

        /**
         * Runs a search and maps each row. Stops at `limit` rows (default maxRecordsScanned).
         * @returns {{rows:Array, truncated:boolean, total:number}}
         */
        function searchAll(spec, mapRow, limit) {
            var max = Math.min(limit || maxScan, 20000);
            var s = search.create({ type: spec.type, filters: spec.filters || [], columns: spec.columns || [] });
            var paged = s.runPaged({ pageSize: 1000 });
            count('queries');
            var rows = [];
            for (var i = 0; i < paged.pageRanges.length && rows.length < max; i++) {
                var page = paged.fetch({ index: paged.pageRanges[i].index });
                count('queries');
                for (var j = 0; j < page.data.length && rows.length < max; j++) rows.push(mapRow ? mapRow(page.data[j]) : page.data[j]);
            }
            return { rows: rows, truncated: paged.count > rows.length, total: paged.count };
        }

        /** First `n` rows of a search (summary searches and lookups). */
        function searchFirst(spec, n) {
            count('queries');
            return search.create({ type: spec.type, filters: spec.filters || [], columns: spec.columns || [] })
                .run().getRange({ start: 0, end: Math.min(n || 1, 1000) });
        }

        function recordExists(type, id) {
            count('queries');
            var rows = search.create({ type: type, filters: [['internalid', 'anyof', id]], columns: ['internalid'] })
                .run().getRange({ start: 0, end: 1 });
            return rows.length === 1;
        }

        /** Parses a DATETIMETZ value read from a search (same approach as sd_dfcp_ue_wo_planning.js). */
        function parseDateTime(value) {
            if (!value) return null;
            if (value instanceof Date) return value;
            try {
                var d = format.parse({ value: value, type: format.Type.DATETIMETZ });
                return d instanceof Date && !isNaN(d.getTime()) ? d : null;
            } catch (e) {
                return null;
            }
        }

        function plannerLagContext() {
            if (!lagContext) {
                lagContext = deps.libs.plannerLagContext.create({
                    record: { load: function (o) { count('recordLoads'); return record.load(o); } },
                    format: format, log: nsLog, runtime: runtime, getCompanyTimezone: timezone
                });
            }
            return lagContext;
        }

        /**
         * Calls a read-only action of the planner Suitelet as the current user.
         * Uses N/https.requestSuitelet; reports BLOCKED when that API is not
         * available in the account's NetSuite version.
         */
        function plannerRequest(action, params) {
            if (READ_ONLY_PLANNER_ACTIONS.indexOf(action) === -1) {
                throw new Error('Planner action ' + action + ' is not on the read-only list.');
            }
            if (!https || typeof https.requestSuitelet !== 'function') {
                var e = new Error('N/https.requestSuitelet is not available in this account.');
                e.name = 'DFCPT_API_UNAVAILABLE';
                throw e;
            }
            var body = Object.keys(params || {}).map(function (k) {
                var v = params[k];
                return encodeURIComponent(k) + '=' + encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v));
            }).join('&');
            count('httpCalls');
            var t0 = Date.now();
            var response = https.requestSuitelet({
                scriptId: cfg.settings.plannerScriptId,
                deploymentId: cfg.settings.plannerDeploymentId,
                method: https.Method.POST,
                urlParams: { action: action },
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: body
            });
            var text = response.body || '';
            count('responseBytes', text.length);
            if (metrics) metrics.value('planner.' + action + '.ms', Date.now() - t0);
            var parsed = null;
            try { parsed = JSON.parse(text); } catch (pe) { parsed = null; }
            return { code: response.code, bytes: text.length, json: parsed, ms: Date.now() - t0 };
        }

        return {
            libs: deps.libs,
            searchAll: searchAll,
            searchFirst: searchFirst,
            recordExists: recordExists,
            parseDateTime: parseDateTime,
            timezone: timezone,
            plannerLagContext: plannerLagContext,
            plannerRequest: plannerRequest,
            search: search,
            format: format,
            maxScan: maxScan,
            READ_ONLY_PLANNER_ACTIONS: READ_ONLY_PLANNER_ACTIONS
        };
    }

    return { create: create, READ_ONLY_PLANNER_ACTIONS: READ_ONLY_PLANNER_ACTIONS };
});
