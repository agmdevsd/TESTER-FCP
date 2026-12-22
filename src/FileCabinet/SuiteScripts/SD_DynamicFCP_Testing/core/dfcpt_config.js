/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Server-side configuration. Every switch that widens what the framework may
 * do (production access, writes, roles) comes from script deployment
 * parameters, set by an administrator in NetSuite. No request parameter can
 * change these values.
 *
 * Environment comes from runtime.envType, so the same deployment XML behaves
 * differently in Sandbox and Production without code changes.
 */
define([], function () {

    var PARAMS = Object.freeze({
        allowedRoles: 'custscript_sd_dfcpt_roles',
        writeRoles: 'custscript_sd_dfcpt_write_roles',
        allowWrite: 'custscript_sd_dfcpt_allow_write',
        allowProduction: 'custscript_sd_dfcpt_allow_prod',
        allowReal: 'custscript_sd_dfcpt_allow_real',
        allowRealProduction: 'custscript_sd_dfcpt_allow_real_prod',
        realRoles: 'custscript_sd_dfcpt_real_roles',
        persistResults: 'custscript_sd_dfcpt_persist',
        retentionDays: 'custscript_sd_dfcpt_retention',
        reserveUnits: 'custscript_sd_dfcpt_reserve',
        syncMaxTests: 'custscript_sd_dfcpt_sync_max',
        syncMaxMs: 'custscript_sd_dfcpt_sync_ms',
        maxRecordsScanned: 'custscript_sd_dfcpt_max_scan',
        settingsJson: 'custscript_sd_dfcpt_settings'
    });

    /** Defaults for keys inside the settings JSON parameter. */
    var DEFAULT_SETTINGS = Object.freeze({
        plannerScriptId: 'customscript_sd_dfcp_sl_planner',
        plannerDeploymentId: 'customdeploy_sd_dfcp_sl_planner',
        lookbackDays: 30,
        syncGraceMinutes: 10,
        maxRequestBytes: 102400,
        maxTestIdsPerRequest: 200,
        defaultPageSize: 100,
        testWorkCenterId: null,
        testWorkOrderIds: [],
        // [{ machineId, configId }]: machine/configuration pairs FCP-TOOL-012 checks (mounted and sent to the planner).
        toolAssignmentProbes: [],
        // REAL_TRANSACTION allow-list: the only real records that mode may change.
        // A planning record is allowed when its work order (or, for downtime, its
        // work center) is listed. Empty lists = nothing can be changed.
        realTransaction: {
            workOrderIds: [],
            workCenterIds: [],
            completionWaitSeconds: 180,
            pollSeconds: 10,
            maxShiftMinutes: 1440
        },
        performance: {
            sizes: [10, 100, 500, 1000],
            maxSizeInNetSuite: 1000,
            limitsMs: { 10: 200, 100: 1000, 500: 4000, 1000: 8000 },
            endpointLimitsMs: { get_planning_data: 15000, get_work_centers: 5000 },
            governanceLimitPerTest: 500,
            regressionThresholdPct: 25
        },
        engine: 'SCHEDULED',
        staleExecutionHours: 6,
        asyncSliceMinutes: 45,
        maxContinuations: 50,
        maxConcurrentRuns: 2
    });

    var ENV_MAP = { PRODUCTION: 'PRODUCTION', SANDBOX: 'SANDBOX', BETA: 'RELEASE_PREVIEW', INTERNAL: 'INTERNAL' };

    function parseList(raw) {
        return String(raw || '').split(/[,;\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    }

    function toBool(v, dflt) {
        if (v === true || v === 'T' || v === 'true') return true;
        if (v === false || v === 'F' || v === 'false') return false;
        return dflt;
    }

    function toInt(v, dflt, min, max) {
        var n = parseInt(v, 10);
        if (!isFinite(n)) n = dflt;
        if (typeof min === 'number') n = Math.max(min, n);
        if (typeof max === 'number') n = Math.min(max, n);
        return n;
    }

    /** Id list from an array, a number or a comma-separated string ("123, 456"). */
    function idList(v) {
        var list = Array.isArray(v) ? v : (v === null || v === undefined || v === '' ? [] : String(v).split(','));
        return list.map(function (x) { return String(x).trim(); }).filter(Boolean);
    }

    function mergeSettings(raw) {
        var parsed = {};
        var error = null;
        var warnings = [];
        var provided = !!(raw && String(raw).trim());
        if (provided) {
            try { parsed = JSON.parse(raw) || {}; } catch (e) { error = 'Settings JSON parameter is not valid JSON: ' + e.message; }
            if (!error && (typeof parsed !== 'object' || Array.isArray(parsed))) { error = 'Settings JSON must be an object ({ ... }).'; parsed = {}; }
        }
        var merged = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
        Object.keys(parsed).forEach(function (k) {
            if ((k === 'performance' || k === 'realTransaction') && parsed[k] && typeof parsed[k] === 'object' && !Array.isArray(parsed[k])) {
                Object.keys(parsed[k]).forEach(function (pk) {
                    if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS[k], pk)) warnings.push('Unknown key ' + k + '.' + pk + ' (ignored).');
                    merged[k][pk] = parsed[k][pk];
                });
            } else if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) {
                merged[k] = parsed[k];
            } else {
                var hint = (k === 'workOrderIds' || k === 'workCenterIds') ? ' Put it inside "realTransaction": { "' + k + '": [...] }.' : '';
                warnings.push('Unknown key ' + k + ' (ignored).' + hint);
            }
        });
        // Allow-lists accept ["1","2"], [1,2] or "1,2".
        merged.realTransaction.workOrderIds = idList(merged.realTransaction.workOrderIds);
        merged.realTransaction.workCenterIds = idList(merged.realTransaction.workCenterIds);
        return { settings: merged, error: error, warnings: warnings, provided: provided };
    }

    /**
     * Reads configuration from the current script deployment.
     * @param {Object} runtime N/runtime
     * @param {Object} [snapshot] config captured by the RESTlet for async workers
     */
    function load(runtime, snapshot) {
        var envType = String(runtime.envType || '').toUpperCase();
        var environment = ENV_MAP[envType] || envType || 'UNKNOWN';
        if (snapshot) {
            var copy = JSON.parse(JSON.stringify(snapshot));
            copy.environment = environment;
            copy.accountId = runtime.accountId;
            return copy;
        }
        var script = runtime.getCurrentScript();
        function p(name) { try { return script.getParameter({ name: PARAMS[name] }); } catch (e) { return null; } }
        var s = mergeSettings(p('settingsJson'));
        return {
            environment: environment,
            accountId: runtime.accountId,
            allowedRoles: parseList(p('allowedRoles')),
            writeRoles: parseList(p('writeRoles')),
            allowWrite: toBool(p('allowWrite'), false),
            allowProduction: toBool(p('allowProduction'), false),
            allowReal: toBool(p('allowReal'), false),
            allowRealProduction: toBool(p('allowRealProduction'), false),
            realRoles: parseList(p('realRoles')),
            persistResults: toBool(p('persistResults'), true),
            retentionDays: toInt(p('retentionDays'), 30, 1, 3650),
            reserveUnits: toInt(p('reserveUnits'), 500, 100, 4000),
            syncMaxTests: toInt(p('syncMaxTests'), 40, 1, 500),
            syncMaxMs: toInt(p('syncMaxMs'), 120000, 5000, 280000),
            maxRecordsScanned: toInt(p('maxRecordsScanned'), 1000, 50, 20000),
            settings: s.settings,
            settingsError: s.error,
            settingsWarnings: s.warnings,
            settingsProvided: s.provided
        };
    }

    /** Whether the server switches allow REAL_TRANSACTION in this account. */
    function realTransactionEnabled(cfg) {
        if (cfg.environment === 'SANDBOX') return cfg.allowReal === true;
        if (cfg.environment === 'PRODUCTION') return cfg.allowProduction === true && cfg.allowRealProduction === true;
        return false;
    }

    /** Configuration safe to return to callers (no internal role lists beyond counts). */
    function publicView(cfg) {
        return {
            environment: cfg.environment,
            persistResults: cfg.persistResults,
            retentionDays: cfg.retentionDays,
            reserveUnits: cfg.reserveUnits,
            syncMaxTests: cfg.syncMaxTests,
            syncMaxMs: cfg.syncMaxMs,
            maxRecordsScanned: cfg.maxRecordsScanned,
            sandboxWriteEnabled: cfg.environment === 'SANDBOX' && cfg.allowWrite === true,
            productionDiagnosticsEnabled: cfg.environment === 'PRODUCTION' && cfg.allowProduction === true,
            realTransactionEnabled: realTransactionEnabled(cfg),
            realRoleCount: (cfg.realRoles || []).length,
            realTransactionAllowList: {
                workOrders: ((cfg.settings.realTransaction || {}).workOrderIds || []).length,
                workCenters: ((cfg.settings.realTransaction || {}).workCenterIds || []).length
            },
            allowedRoleCount: cfg.allowedRoles.length,
            writeRoleCount: cfg.writeRoles.length,
            settings: {
                plannerScriptId: cfg.settings.plannerScriptId,
                plannerDeploymentId: cfg.settings.plannerDeploymentId,
                lookbackDays: cfg.settings.lookbackDays,
                syncGraceMinutes: cfg.settings.syncGraceMinutes,
                maxRequestBytes: cfg.settings.maxRequestBytes,
                maxTestIdsPerRequest: cfg.settings.maxTestIdsPerRequest,
                defaultPageSize: cfg.settings.defaultPageSize,
                testWorkCenterConfigured: !!cfg.settings.testWorkCenterId,
                testWorkOrderCount: (cfg.settings.testWorkOrderIds || []).length,
                performance: cfg.settings.performance,
                engine: cfg.settings.engine
            },
            settingsError: cfg.settingsError || null,
            settingsWarnings: cfg.settingsWarnings || [],
            settingsProvided: cfg.settingsProvided === true
        };
    }

    return { load: load, publicView: publicView, realTransactionEnabled: realTransactionEnabled, PARAMS: PARAMS, DEFAULT_SETTINGS: DEFAULT_SETTINGS, mergeSettings: mergeSettings, parseList: parseList };
});
