/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Security manager: explicit action allow-lists, parameter validation,
 * request size limits, role and environment authorization, write gating and
 * error sanitisation.
 *
 * Authentication itself is NetSuite's (Token-Based Authentication or OAuth 2.0
 * on the RESTlet deployment). This module authorizes what an authenticated
 * caller may do.
 *
 * Pure module: the caller passes the user/role/environment facts in.
 */
define(['./dfcpt_constants', './dfcpt_config'], function (C, Config) {

    var GET_ACTIONS = ['health', 'listModules', 'listTests', 'getTest', 'getCoverage', 'getExecutionStatus',
        'getExecutionResults', 'getExecutionHistory', 'getFailedTests', 'getPerformanceMetrics', 'getDependencies',
        'getConfiguration', 'getBusinessRules'];

    var POST_ACTIONS = ['runAll', 'runModule', 'runTest', 'runSuite', 'runRegression', 'runIntegration', 'runPerformance',
        'runDataIntegrity', 'runSmokeTests', 'runFailedTests', 'validateScenario', 'compareExecutions', 'prepareTestData',
        'cleanupTestData', 'cancelExecution', 'registerExternalResults', 'approveBaseline'];

    var RUN_ACTIONS = ['runAll', 'runModule', 'runTest', 'runSuite', 'runRegression', 'runIntegration', 'runPerformance',
        'runDataIntegrity', 'runSmokeTests', 'runFailedTests', 'validateScenario'];

    /** Actions that change functional data. Always need SANDBOX + server switch + write role + explicit request flag. */
    var WRITE_ACTIONS = ['prepareTestData', 'cleanupTestData'];

    /** Actions that change framework state (history, baselines) and need an allowed role. */
    var FRAMEWORK_STATE_ACTIONS = ['registerExternalResults', 'approveBaseline', 'cancelExecution'];

    var EXECUTION_ID = /^FCP-TEST-[0-9]{8}-[0-9]{6}-[A-Z0-9]{4}$/;
    var TEST_ID = /^FCP-[A-Z]{2,6}-\d{3}$/;
    var MODULE = /^[A-Z_]{2,30}$/;
    var SCENARIO = /^[A-Z0-9_]{2,60}$/;

    function err(code, message, details) {
        return { code: code, message: message, details: details || null };
    }

    /**
     * Parameter schema per action. Unknown parameters are rejected so typos do
     * not silently change behaviour.
     */
    var COMMON = ['action', 'format'];
    var RUN_COMMON = ['mode', 'async', 'engine', 'compact', 'page', 'pageSize', 'confirmWrite', 'writeReason', 'commit', 'label', 'targets', 'restore'];

    /**
     * REAL_TRANSACTION targets: ids of real records and the values a scenario
     * needs. Only these keys are accepted; each is validated below. Whether an id
     * may be changed is decided on the server against the allow-list.
     */
    var ID = /^\d{1,12}$/;
    var TARGET_RULES = {
        workOrderId: function (v) { return ID.test(String(v)); },
        planningRecordId: function (v) { return ID.test(String(v)); },
        workCenterId: function (v) { return ID.test(String(v)); },
        machineId: function (v) { return ID.test(String(v)); },
        toolId: function (v) { return ID.test(String(v)); },
        binId: function (v) { return ID.test(String(v)); },
        operationSequence: function (v) { return /^\d{1,6}$/.test(String(v)); },
        invalidOperationSequence: function (v) { return /^\d{1,6}$/.test(String(v)); },
        completedQuantity: function (v) { var n = Number(v); return isFinite(n) && n > 0 && n <= 1e7; },
        shiftMinutes: function (v) { var n = Number(v); return isFinite(n) && Math.round(n) === n && n !== 0 && Math.abs(n) <= 10080; },
        downtimeStart: function (v) { return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(String(v)); },
        downtimeHours: function (v) { var n = Number(v); return isFinite(n) && n > 0 && n <= 72; }
    };
    var TARGET_KEYS = Object.keys(TARGET_RULES);

    function validateTargets(t) {
        if (!t || typeof t !== 'object' || Array.isArray(t)) return 'targets must be an object';
        var keys = Object.keys(t);
        if (!keys.length) return 'targets is empty';
        var unknown = keys.filter(function (k) { return TARGET_KEYS.indexOf(k) === -1; });
        if (unknown.length) return 'Unknown target(s): ' + unknown.join(', ') + '. Allowed: ' + TARGET_KEYS.join(', ');
        var bad = keys.filter(function (k) { return !TARGET_RULES[k](t[k]); });
        if (bad.length) return 'Invalid target value(s): ' + bad.join(', ');
        return null;
    }
    var SCHEMA = {
        health: [], listModules: [], getConfiguration: [], getBusinessRules: ['module'],
        listTests: ['module', 'type', 'tag', 'page', 'pageSize'],
        getTest: ['testId'],
        getCoverage: [],
        getExecutionStatus: ['executionId'],
        getExecutionResults: ['executionId', 'status', 'module', 'page', 'pageSize', 'compact'],
        getExecutionHistory: ['page', 'pageSize', 'status'],
        getFailedTests: ['executionId', 'page', 'pageSize'],
        getPerformanceMetrics: ['executionId'],
        getDependencies: ['testId', 'module'],
        runAll: RUN_COMMON.concat(['includeExternal']),
        runModule: RUN_COMMON.concat(['module']),
        runTest: RUN_COMMON.concat(['testId']),
        runSuite: RUN_COMMON.concat(['testIds', 'modules', 'types', 'tags']),
        runRegression: RUN_COMMON.concat(['module']),
        runIntegration: RUN_COMMON.concat(['module']),
        runPerformance: RUN_COMMON.concat(['module']),
        runDataIntegrity: RUN_COMMON.concat(['module']),
        runSmokeTests: RUN_COMMON,
        runFailedTests: RUN_COMMON.concat(['executionId']),
        validateScenario: RUN_COMMON.concat(['scenarioId']),
        compareExecutions: ['baseExecutionId', 'currentExecutionId', 'useActiveBaseline', 'perfThresholdPct'],
        prepareTestData: ['mode', 'confirmWrite', 'writeReason', 'scenarioId'],
        cleanupTestData: ['mode', 'confirmWrite', 'writeReason', 'executionId'],
        cancelExecution: ['executionId'],
        registerExternalResults: ['executionId', 'runner', 'results', 'commit', 'startedAt', 'finishedAt', 'environment', 'createExecution'],
        approveBaseline: ['executionId', 'note']
    };

    var MODES = Object.keys(C.MODES);

    function validateParams(action, params, limits) {
        var p = params || {};
        var allowed = COMMON.concat(SCHEMA[action] || []);
        var unknown = Object.keys(p).filter(function (k) { return allowed.indexOf(k) === -1; });
        if (unknown.length) return err('INVALID_PARAMETER', 'Unknown parameter(s) for ' + action + ': ' + unknown.join(', '));

        // A client template variable that was never defined arrives literally (Postman sends "{{mode}}").
        var isVar = function (v) { return typeof v === 'string' && /^\{\{\s*[\w.-]+\s*\}\}$/.test(v); };
        var unresolved = Object.keys(p).filter(function (k) { return isVar(p[k]); });
        if (p.targets && typeof p.targets === 'object' && !Array.isArray(p.targets)) {
            Object.keys(p.targets).forEach(function (k) { if (isVar(p.targets[k])) unresolved.push('targets.' + k); });
        }
        if (unresolved.length) {
            return err('INVALID_PARAMETER', 'Unresolved client variable(s): ' + unresolved.map(function (k) { return k + '=' + (k.indexOf('targets.') === 0 ? p.targets[k.slice(8)] : p[k]); }).join(', ') +
                '. Define them in the Postman environment (or the collection variables).', { parameters: unresolved });
        }

        var maxIds = (limits && limits.maxTestIdsPerRequest) || 200;
        var checks = [
            ['testId', function (v) { return TEST_ID.test(v); }, 'testId must match FCP-XXX-000'],
            ['executionId', function (v) { return EXECUTION_ID.test(v); }, 'executionId must match FCP-TEST-YYYYMMDD-HHMMSS-XXXX'],
            ['baseExecutionId', function (v) { return EXECUTION_ID.test(v); }, 'baseExecutionId is not a valid execution id'],
            ['currentExecutionId', function (v) { return EXECUTION_ID.test(v); }, 'currentExecutionId is not a valid execution id'],
            ['module', function (v) { return MODULE.test(String(v).toUpperCase()); }, 'module must be letters and underscores'],
            ['scenarioId', function (v) { return SCENARIO.test(v); }, 'scenarioId must be upper case letters, digits and underscores'],
            ['mode', function (v) { return MODES.indexOf(String(v).toUpperCase()) !== -1; }, 'mode must be one of ' + MODES.join(', ')],
            ['engine', function (v) { return ['SCHEDULED', 'MAP_REDUCE'].indexOf(String(v).toUpperCase()) !== -1; }, 'engine must be SCHEDULED or MAP_REDUCE'],
            ['type', function (v) { return !!C.TEST_TYPES[String(v).toUpperCase()]; }, 'type is not a known test type'],
            ['status', function (v) { return !!C.TEST_STATUS[String(v).toUpperCase()] || !!C.EXECUTION_STATUS[String(v).toUpperCase()]; }, 'status is not a known status'],
            ['page', function (v) { return /^\d{1,5}$/.test(String(v)) && Number(v) >= 1; }, 'page must be a positive integer'],
            ['pageSize', function (v) { return /^\d{1,3}$/.test(String(v)) && Number(v) >= 1 && Number(v) <= 500; }, 'pageSize must be 1-500'],
            ['perfThresholdPct', function (v) { return isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1000; }, 'perfThresholdPct must be 0-1000'],
            ['tag', function (v) { return /^[a-z0-9_-]{1,40}$/.test(v); }, 'tag must be lower case'],
            ['writeReason', function (v) { return typeof v === 'string' && v.length >= 10 && v.length <= 300; }, 'writeReason must be 10-300 characters'],
            ['note', function (v) { return typeof v === 'string' && v.length >= 5 && v.length <= 1000; }, 'note must be 5-1000 characters'],
            ['commit', function (v) { return /^[0-9a-f]{7,40}$/i.test(String(v)); }, 'commit must be a git SHA'],
            ['label', function (v) { return typeof v === 'string' && v.length <= 100; }, 'label must be at most 100 characters'],
            ['runner', function (v) { return /^[A-Za-z0-9_.\- ]{1,60}$/.test(v); }, 'runner must be a short name'],
            ['testIds', function (v) { return Array.isArray(v) && v.length > 0 && v.length <= maxIds && v.every(function (x) { return TEST_ID.test(x); }); }, 'testIds must be 1-' + maxIds + ' valid test ids'],
            ['modules', function (v) { return Array.isArray(v) && v.length <= 50 && v.every(function (x) { return MODULE.test(String(x).toUpperCase()); }); }, 'modules must be a list of module names'],
            ['types', function (v) { return Array.isArray(v) && v.every(function (x) { return !!C.TEST_TYPES[String(x).toUpperCase()]; }); }, 'types must be known test types'],
            ['tags', function (v) { return Array.isArray(v) && v.length <= 20 && v.every(function (x) { return /^[a-z0-9_-]{1,40}$/.test(x); }); }, 'tags must be lower case strings'],
            ['results', function (v) { return Array.isArray(v) && v.length > 0 && v.length <= 2000; }, 'results must be an array of 1-2000 items'],
            ['restore', function (v) { return v === true || v === false || v === 'true' || v === 'false'; }, 'restore must be true or false']
        ];
        for (var i = 0; i < checks.length; i++) {
            var name = checks[i][0];
            if (p[name] !== undefined && p[name] !== '' && !checks[i][1](p[name])) {
                var received = typeof p[name] === 'string' ? p[name].slice(0, 60) : (Array.isArray(p[name]) ? 'array(' + p[name].length + ')' : typeof p[name]);
                return err('INVALID_PARAMETER', checks[i][2], { parameter: name, received: received });
            }
        }
        if (p.targets !== undefined) {
            if (String(p.mode || '').toUpperCase() !== C.MODES.REAL_TRANSACTION) {
                return err('INVALID_PARAMETER', 'targets and restore are only accepted with mode REAL_TRANSACTION.', { parameter: 'targets' });
            }
            var tErr = validateTargets(p.targets);
            if (tErr) return err('INVALID_PARAMETER', tErr, { parameter: 'targets' });
        }
        if (p.restore !== undefined && String(p.mode || '').toUpperCase() !== C.MODES.REAL_TRANSACTION) {
            return err('INVALID_PARAMETER', 'targets and restore are only accepted with mode REAL_TRANSACTION.', { parameter: 'restore' });
        }
        var required = { getTest: ['testId'], runTest: ['testId'], runModule: ['module'], getExecutionStatus: ['executionId'],
            getExecutionResults: ['executionId'], getFailedTests: ['executionId'], getPerformanceMetrics: ['executionId'],
            cancelExecution: ['executionId'], validateScenario: ['scenarioId'], registerExternalResults: ['runner', 'results'],
            approveBaseline: ['executionId', 'note'], runFailedTests: ['executionId'] };
        var missing = (required[action] || []).filter(function (k) { return p[k] === undefined || p[k] === ''; });
        if (missing.length) return err('MISSING_PARAMETER', 'Missing required parameter(s): ' + missing.join(', '));
        if (action === 'compareExecutions' && !p.currentExecutionId) return err('MISSING_PARAMETER', 'currentExecutionId is required');
        if (action === 'compareExecutions' && !p.baseExecutionId && !(p.useActiveBaseline === true || p.useActiveBaseline === 'true')) {
            return err('MISSING_PARAMETER', 'Give baseExecutionId or useActiveBaseline=true');
        }
        return null;
    }

    function roleMatches(list, user) {
        return list.some(function (r) {
            return String(r) === String(user.role) || String(r).toLowerCase() === String(user.roleId || '').toLowerCase();
        });
    }

    /**
     * @param {Object} req { method, action, params, bodySize }
     * @param {Object} facts { user: { id, role, roleId }, environment }
     * @param {Object} cfg configuration from dfcpt_config.load
     * @returns {{ok:boolean, error?:Object, mode?:string, write?:boolean}}
     */
    function authorize(req, facts, cfg) {
        var method = String(req.method || '').toUpperCase();
        var action = req.action;
        var list = method === 'GET' ? GET_ACTIONS : method === 'POST' ? POST_ACTIONS : [];
        if (!action || list.indexOf(action) === -1) {
            return { ok: false, error: err('ACTION_NOT_ALLOWED', 'Action "' + String(action).slice(0, 40) + '" is not available for ' + method + '.') };
        }
        var maxBytes = (cfg.settings && cfg.settings.maxRequestBytes) || 102400;
        if (req.bodySize > maxBytes) return { ok: false, error: err('REQUEST_TOO_LARGE', 'Request exceeds ' + maxBytes + ' bytes.') };

        var paramError = validateParams(action, req.params, cfg.settings);
        if (paramError) return { ok: false, error: paramError };

        var user = facts.user || {};
        var allowedRoles = cfg.allowedRoles && cfg.allowedRoles.length ? cfg.allowedRoles : ['3', 'administrator'];
        if (!roleMatches(allowedRoles, user)) {
            return { ok: false, error: err('ROLE_NOT_AUTHORIZED', 'The current role is not authorized to use the FCP testing framework. Add its internal id or script id to the deployment parameter custscript_sd_dfcpt_roles.', { role: String(user.role || ''), roleId: String(user.roleId || '') }) };
        }

        var env = facts.environment;
        var mode = String((req.params && req.params.mode) || C.MODES.READ_ONLY).toUpperCase();
        var isWriteAction = WRITE_ACTIONS.indexOf(action) !== -1;
        var wantsWrite = isWriteAction || mode === C.MODES.SANDBOX_WRITE;
        var isReal = mode === C.MODES.REAL_TRANSACTION;
        if (isReal && RUN_ACTIONS.indexOf(action) === -1) {
            return { ok: false, error: err('INVALID_PARAMETER', 'REAL_TRANSACTION is only accepted by run actions.', { parameter: 'mode' }) };
        }

        if (env === 'PRODUCTION') {
            if (!cfg.allowProduction) {
                return { ok: false, error: err('PRODUCTION_DISABLED', 'The framework is disabled in Production. An administrator must enable read-only diagnostics on the deployment.') };
            }
            if (isReal) {
                if (!cfg.allowRealProduction) {
                    return { ok: false, error: err('PRODUCTION_READ_ONLY', 'REAL_TRANSACTION is disabled in Production (custscript_sd_dfcpt_allow_real_prod).') };
                }
            } else if (wantsWrite || mode === C.MODES.E2E) {
                return { ok: false, error: err('PRODUCTION_READ_ONLY', 'Only READ_ONLY and SIMULATION runs are allowed in Production.') };
            }
            if (action === 'approveBaseline' || action === 'registerExternalResults') {
                return { ok: false, error: err('PRODUCTION_READ_ONLY', 'Framework state changes are disabled in Production.') };
            }
        }

        if (isReal) {
            if (!Config.realTransactionEnabled(Object.assign({}, cfg, { environment: env }))) {
                return { ok: false, error: err('REAL_TRANSACTION_DISABLED', env === 'SANDBOX'
                    ? 'REAL_TRANSACTION is disabled on this deployment (custscript_sd_dfcpt_allow_real).'
                    : 'REAL_TRANSACTION is not enabled for this environment.') };
            }
            var realRoles = cfg.realRoles || [];
            if (!realRoles.length || !roleMatches(realRoles, user)) {
                return { ok: false, error: err('REAL_ROLE_NOT_AUTHORIZED', 'The current role is not in custscript_sd_dfcpt_real_roles.', { role: String(user.role || ''), roleId: String(user.roleId || '') }) };
            }
            var rp = req.params || {};
            if (rp.confirmWrite !== true && rp.confirmWrite !== 'true') {
                return { ok: false, error: err('WRITE_NOT_CONFIRMED', 'REAL_TRANSACTION requests must send confirmWrite=true.') };
            }
            if (!rp.writeReason) return { ok: false, error: err('WRITE_NOT_CONFIRMED', 'REAL_TRANSACTION requests must send writeReason.') };
            if (!rp.targets) return { ok: false, error: err('MISSING_PARAMETER', 'REAL_TRANSACTION requests must send targets (allow-listed record ids).') };
            return { ok: true, mode: mode, write: true, real: true, restore: !(rp.restore === false || rp.restore === 'false') };
        }

        if (wantsWrite) {
            if (env !== 'SANDBOX') return { ok: false, error: err('WRITE_REQUIRES_SANDBOX', 'Writes are allowed only in a Sandbox account.') };
            if (!cfg.allowWrite) return { ok: false, error: err('WRITE_DISABLED', 'Sandbox writes are disabled on this deployment (server parameter).') };
            var writeRoles = cfg.writeRoles || [];
            if (!writeRoles.length || !roleMatches(writeRoles, user)) {
                return { ok: false, error: err('WRITE_ROLE_NOT_AUTHORIZED', 'The current role is not in the write role list.') };
            }
            var p = req.params || {};
            if (p.confirmWrite !== true && p.confirmWrite !== 'true') {
                return { ok: false, error: err('WRITE_NOT_CONFIRMED', 'Write requests must send confirmWrite=true.') };
            }
            if (!p.writeReason) return { ok: false, error: err('WRITE_NOT_CONFIRMED', 'Write requests must send writeReason.') };
        }

        return { ok: true, mode: mode, write: wantsWrite };
    }

    var SENSITIVE = /(authorization|oauth_[a-z_]+|token|secret|password|consumer_key)\s*[=:]\s*[^\s,;&"]+/gi;

    function sanitiseMessage(message) {
        return String(message || '')
            .replace(SENSITIVE, '$1=[redacted]')
            .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
            .slice(0, 1000);
    }

    function sanitiseError(e, environment) {
        var out = { code: (e && (e.code || e.name)) || 'UNEXPECTED_ERROR', message: sanitiseMessage(e && (e.message || e)) };
        if (environment !== 'PRODUCTION' && e && e.stack) {
            out.stack = String(e.stack).split('\n').slice(0, 5).map(function (l) {
                return sanitiseMessage(l.replace(/\(.*[\\\/]([^\\\/]+:\d+:\d+)\)/, '($1)'));
            });
        }
        return out;
    }

    return {
        GET_ACTIONS: GET_ACTIONS,
        POST_ACTIONS: POST_ACTIONS,
        WRITE_ACTIONS: WRITE_ACTIONS,
        FRAMEWORK_STATE_ACTIONS: FRAMEWORK_STATE_ACTIONS,
        EXECUTION_ID: EXECUTION_ID,
        authorize: authorize,
        validateParams: validateParams,
        sanitiseError: sanitiseError,
        sanitiseMessage: sanitiseMessage
    };
});
