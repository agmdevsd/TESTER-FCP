/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Dynamic FCP Automated Testing Framework - shared constants.
 * Pure module: no NetSuite APIs, loadable under Node for local verification.
 */
define([], function () {
    var FRAMEWORK_VERSION = '1.1.1';

    var EXECUTION_STATUS = Object.freeze({
        QUEUED: 'QUEUED',
        RUNNING: 'RUNNING',
        WAITING_EXTERNAL_RUNNER: 'WAITING_EXTERNAL_RUNNER',
        COMPLETED: 'COMPLETED',
        COMPLETED_WITH_FAILURES: 'COMPLETED_WITH_FAILURES',
        FAILED: 'FAILED',
        CANCEL_REQUESTED: 'CANCEL_REQUESTED',
        CANCELLED: 'CANCELLED',
        TIMEOUT: 'TIMEOUT'
    });

    var TERMINAL_EXECUTION_STATUSES = ['COMPLETED', 'COMPLETED_WITH_FAILURES', 'FAILED', 'CANCELLED', 'TIMEOUT'];

    var TEST_STATUS = Object.freeze({
        PASSED: 'PASSED',
        FAILED: 'FAILED',
        ERROR: 'ERROR',
        SKIPPED: 'SKIPPED',
        BLOCKED: 'BLOCKED',
        NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
        NOT_APPLICABLE: 'NOT_APPLICABLE'
    });

    var MODES = Object.freeze({
        READ_ONLY: 'READ_ONLY',
        SIMULATION: 'SIMULATION',
        SANDBOX_WRITE: 'SANDBOX_WRITE',
        E2E: 'E2E',
        // Changes REAL records (allow-listed work orders / work centers) through the
        // same FCP paths the planner uses. Server switches, a real-transaction role,
        // confirmWrite and writeReason are all required (dfcpt_security).
        REAL_TRANSACTION: 'REAL_TRANSACTION'
    });

    /** Modes that write functional records. They always run alone. */
    var WRITE_MODES = ['SANDBOX_WRITE', 'REAL_TRANSACTION'];

    var TEST_TYPES = Object.freeze({
        UNIT: 'UNIT',
        INTEGRATION: 'INTEGRATION',
        REGRESSION: 'REGRESSION',
        PERFORMANCE: 'PERFORMANCE',
        DATA_INTEGRITY: 'DATA_INTEGRITY',
        BUSINESS_RULE: 'BUSINESS_RULE',
        SMOKE: 'SMOKE',
        E2E: 'E2E'
    });

    /** Where a test runs. SERVER/SHARED run inside NetSuite; the others run in the external runner. */
    var CONTEXTS = Object.freeze({
        SERVER: 'SERVER',
        SHARED: 'SHARED',
        BROWSER: 'BROWSER',
        EXTERNAL_NODE: 'EXTERNAL_NODE'
    });

    var PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
    var SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'];

    var COMPARISON = Object.freeze({
        NEW_FAILURE: 'NEW_FAILURE',
        EXISTING_FAILURE: 'EXISTING_FAILURE',
        FIXED: 'FIXED',
        UNCHANGED: 'UNCHANGED',
        PERFORMANCE_REGRESSION: 'PERFORMANCE_REGRESSION',
        NEW_TEST: 'NEW_TEST',
        REMOVED_TEST: 'REMOVED_TEST',
        COVERAGE_REGRESSION: 'COVERAGE_REGRESSION'
    });

    /** Framework-owned custom records (src/Objects). */
    var RECORDS = Object.freeze({
        EXECUTION: {
            type: 'customrecord_sd_dfcpt_exec',
            fields: {
                executionId: 'custrecord_sd_dfcpt_ex_id',
                status: 'custrecord_sd_dfcpt_ex_status',
                mode: 'custrecord_sd_dfcpt_ex_mode',
                environment: 'custrecord_sd_dfcpt_ex_env',
                user: 'custrecord_sd_dfcpt_ex_user',
                role: 'custrecord_sd_dfcpt_ex_role',
                started: 'custrecord_sd_dfcpt_ex_started',
                finished: 'custrecord_sd_dfcpt_ex_finished',
                frameworkVersion: 'custrecord_sd_dfcpt_ex_fw_version',
                commit: 'custrecord_sd_dfcpt_ex_commit',
                request: 'custrecord_sd_dfcpt_ex_request',
                plan: 'custrecord_sd_dfcpt_ex_plan',
                summary: 'custrecord_sd_dfcpt_ex_summary',
                cancel: 'custrecord_sd_dfcpt_ex_cancel',
                taskId: 'custrecord_sd_dfcpt_ex_task',
                engine: 'custrecord_sd_dfcpt_ex_engine'
            }
        },
        RESULT: {
            type: 'customrecord_sd_dfcpt_result',
            fields: {
                execution: 'custrecord_sd_dfcpt_rs_exec',
                executionId: 'custrecord_sd_dfcpt_rs_exec_id',
                testId: 'custrecord_sd_dfcpt_rs_test_id',
                module: 'custrecord_sd_dfcpt_rs_module',
                status: 'custrecord_sd_dfcpt_rs_status',
                priority: 'custrecord_sd_dfcpt_rs_priority',
                durationMs: 'custrecord_sd_dfcpt_rs_duration',
                governanceUsed: 'custrecord_sd_dfcpt_rs_gov_used',
                source: 'custrecord_sd_dfcpt_rs_source',
                payload: 'custrecord_sd_dfcpt_rs_payload',
                cleanup: 'custrecord_sd_dfcpt_rs_cleanup'
            }
        },
        BASELINE: {
            type: 'customrecord_sd_dfcpt_baseline',
            fields: {
                execution: 'custrecord_sd_dfcpt_bl_exec',
                executionId: 'custrecord_sd_dfcpt_bl_exec_id',
                approvedBy: 'custrecord_sd_dfcpt_bl_approver',
                approvedOn: 'custrecord_sd_dfcpt_bl_approved_on',
                note: 'custrecord_sd_dfcpt_bl_note',
                snapshot: 'custrecord_sd_dfcpt_bl_snapshot',
                active: 'custrecord_sd_dfcpt_bl_active'
            }
        }
    });

    /** Framework scripts (src/Objects). */
    var SCRIPTS = Object.freeze({
        RESTLET: { scriptId: 'customscript_sd_dfcpt_rl_controller', deploymentId: 'customdeploy_sd_dfcpt_rl_controller' },
        SCHEDULED: { scriptId: 'customscript_sd_dfcpt_ss_runner', deploymentId: 'customdeploy_sd_dfcpt_ss_runner' },
        MAP_REDUCE: { scriptId: 'customscript_sd_dfcpt_mr_runner', deploymentId: 'customdeploy_sd_dfcpt_mr_runner' }
    });

    /** Prefix used on every record the framework creates, so cleanup can find it. */
    var TEST_DATA_MARKER = 'FCPTEST';

    /** Maximum characters written to a CLOBTEXT field (NetSuite limit is 1,000,000). */
    var MAX_CLOB_CHARS = 900000;

    return {
        FRAMEWORK_VERSION: FRAMEWORK_VERSION,
        EXECUTION_STATUS: EXECUTION_STATUS,
        TERMINAL_EXECUTION_STATUSES: TERMINAL_EXECUTION_STATUSES,
        TEST_STATUS: TEST_STATUS,
        MODES: MODES,
        TEST_TYPES: TEST_TYPES,
        CONTEXTS: CONTEXTS,
        PRIORITIES: PRIORITIES,
        SEVERITIES: SEVERITIES,
        COMPARISON: COMPARISON,
        RECORDS: RECORDS,
        SCRIPTS: SCRIPTS,
        TEST_DATA_MARKER: TEST_DATA_MARKER,
        WRITE_MODES: WRITE_MODES,
        MAX_CLOB_CHARS: MAX_CLOB_CHARS
    };
});
