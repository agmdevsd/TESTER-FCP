#!/usr/bin/env node
'use strict';

/**
 * Generates the Postman collection and environments in ../postman.
 * Collection auth: OAuth 1.0 (NetSuite TBA, HMAC-SHA256, realm) from
 * environment variables. No credential values are written.
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', '..', 'postman');
const EXEC_RE = '^FCP-TEST-\\\\d{8}-\\\\d{6}-[A-Z0-9]{4}$';
const EXEC_STATUSES = ['QUEUED', 'RUNNING', 'WAITING_EXTERNAL_RUNNER', 'COMPLETED', 'COMPLETED_WITH_FAILURES', 'FAILED', 'CANCEL_REQUESTED', 'CANCELLED', 'TIMEOUT'];

const common = [
  "pm.test('HTTP 200', function () { pm.response.to.have.status(200); });",
  "var j = {}; try { j = pm.response.json(); } catch (e) { j = {}; }",
  "pm.test('Response envelope', function () {",
  "  pm.expect(j).to.be.an('object');",
  "  pm.expect(j).to.have.property('success');",
  "  pm.expect(j).to.have.property('frameworkVersion');",
  "  pm.expect(j).to.have.property('timestamp');",
  "});"
];
const ok = ["pm.test('Request succeeded (success = true)', function () { pm.expect(j.success, JSON.stringify(j.error)).to.eql(true); });"];
const runChecks = [
  "var when = j.success === true ? pm.test : pm.test.skip; // execution checks only when the request itself succeeded",
  "when('Execution id', function () { pm.expect(j.executionId).to.match(new RegExp('" + EXEC_RE + "')); });",
  "when('Execution status is a known status', function () { pm.expect(" + JSON.stringify(EXEC_STATUSES) + ").to.include(j.status); });",
  "if (j.executionId) { pm.collectionVariables.set('execution_id', j.executionId); if (pm.environment.name) pm.environment.set('execution_id', j.executionId); }",
  "var s = j.summary;",
  "if (s) {",
  "  pm.test('passRate = passed / (passed + failed + errors)', function () {",
  "    var ex = s.passed + s.failed + s.errors;",
  "    if (ex === 0) pm.expect(s.passRate).to.eql(null); else pm.expect(s.passRate).to.be.closeTo(s.passed / ex * 100, 0.01);",
  "  });",
  "  // Separate from the REST success: this one fails when the EXECUTION has failing tests.",
  "  pm.test('Execution has no FAILED or ERROR tests', function () { pm.expect(s.failed + s.errors, j.status).to.eql(0); });",
  "}"
];
const expectError = (code) => [
  "pm.test('Request rejected (success = false)', function () { pm.expect(j.success).to.eql(false); });",
  "pm.test('Error code " + code + "', function () { pm.expect(j.error && j.error.code).to.eql('" + code + "'); });",
  "pm.test('Error message has no secrets', function () { pm.expect(JSON.stringify(j.error)).to.not.match(/oauth_|token=|secret/i); });"
];

function get(name, action, params, tests, description) {
  const query = [{ key: 'script', value: '{{script_id}}' }, { key: 'deploy', value: '{{deploy_id}}' }, { key: 'action', value: action }]
    .concat(Object.entries(params || {}).map(([k, v]) => ({ key: k, value: String(v) })));
  return {
    name, event: [{ listen: 'test', script: { type: 'text/javascript', exec: common.concat(tests || ok) } }],
    request: {
      method: 'GET', description: description || '', header: [{ key: 'Content-Type', value: 'application/json' }, { key: 'Accept', value: 'application/json' }],
      url: { raw: '{{base_url}}?' + query.map((q) => q.key + '=' + q.value).join('&'), host: ['{{base_url}}'], query }
    }
  };
}
function post(name, body, tests, description) {
  return {
    name, event: [{ listen: 'test', script: { type: 'text/javascript', exec: common.concat(tests || ok) } }],
    request: {
      method: 'POST', description: description || '',
      header: [{ key: 'Content-Type', value: 'application/json' }, { key: 'Accept', value: 'application/json' }],
      body: { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } },
      url: { raw: '{{base_url}}?script={{script_id}}&deploy={{deploy_id}}', host: ['{{base_url}}'], query: [{ key: 'script', value: '{{script_id}}' }, { key: 'deploy', value: '{{deploy_id}}' }] }
    }
  };
}

const run = ok.concat(runChecks);
const realRun = ok.concat(runChecks.slice(0, 4), [
  "when('Real transactions are always queued', function () { pm.expect(j.async).to.eql(true); pm.expect(j.status).to.eql('QUEUED'); pm.expect(j.engine).to.eql('SCHEDULED'); });"]);
const collection = {
  info: {
    name: 'Dynamic FCP Testing Framework',
    description: 'RESTlet customscript_sd_dfcpt_rl_controller. Authentication: NetSuite Token-Based Authentication (OAuth 1.0, HMAC-SHA256) from environment variables. success=true means the REQUEST succeeded; the test outcome is in status and summary. Writes need a Sandbox deployment with custscript_sd_dfcpt_allow_write, a write role, confirmWrite and writeReason; no request parameter alone enables them.',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
  },
  auth: {
    type: 'oauth1',
    oauth1: [['consumerKey', '{{consumer_key}}'], ['consumerSecret', '{{consumer_secret}}'], ['token', '{{token_id}}'], ['tokenSecret', '{{token_secret}}'],
      ['signatureMethod', 'HMAC-SHA256'], ['realm', '{{realm}}'], ['version', '1.0'], ['addParamsToHeader', true], ['addEmptyParamsToSign', false]]
      .map(([key, value]) => ({ key, value, type: typeof value === 'boolean' ? 'boolean' : 'string' }))
  },
  item: [
    { name: 'Discovery', item: [
      get('Health Check', 'health', {}, ok.concat(["pm.test('Health status', function () { pm.expect(['OK', 'DEGRADED']).to.include(j.status); });"])),
      get('List Modules', 'listModules', {}, ok.concat(["pm.test('Modules listed', function () { pm.expect(j.modules).to.be.an('array').that.is.not.empty; });"])),
      get('List Tests', 'listTests', { module: '{{module}}', pageSize: 50 }, ok.concat(["pm.test('Paged list', function () { pm.expect(j.tests).to.have.property('totalItems'); pm.expect(j.tests.items).to.be.an('array'); });"])),
      get('Get Test', 'getTest', { testId: '{{test_id}}' }),
      get('Get Coverage', 'getCoverage', {}),
      get('Get Dependencies', 'getDependencies', { testId: '{{test_id}}' }),
      get('Get Configuration', 'getConfiguration', {}),
      get('Get Business Rules', 'getBusinessRules', { module: '{{module}}' })
    ] },
    { name: 'Runs', item: [
      post('Run All Tests', { action: 'runAll', mode: 'READ_ONLY', compact: true }, run),
      post('Run Single Test', { action: 'runTest', testId: '{{test_id}}', mode: 'READ_ONLY' }, run),
      post('Run Module', { action: 'runModule', module: '{{module}}', mode: 'READ_ONLY', compact: true }, run),
      post('Run Regression', { action: 'runRegression', mode: 'READ_ONLY', compact: true }, run),
      post('Run Integration', { action: 'runIntegration', mode: 'READ_ONLY', compact: true }, run),
      post('Run Performance', { action: 'runPerformance', mode: 'READ_ONLY', compact: true }, run),
      post('Run Data Integrity', { action: 'runDataIntegrity', mode: 'READ_ONLY', compact: true }, run),
      post('Run Smoke Tests', { action: 'runSmokeTests', mode: 'READ_ONLY', compact: true }, run),
      post('Run All Tests (async)', { action: 'runAll', mode: 'READ_ONLY', async: true }, ok.concat(runChecks.slice(0, 4), ["when('Queued asynchronously', function () { pm.expect(j.async).to.eql(true); pm.expect(j.status).to.eql('QUEUED'); });"])),
      post('Run Failed Tests', { action: 'runFailedTests', executionId: '{{execution_id}}', mode: 'READ_ONLY' }, run),
      post('Validate Scenario', { action: 'validateScenario', scenarioId: '{{scenario_id}}', mode: 'READ_ONLY' }, run)
    ] },
    { name: 'Executions', item: [
      get('Get Execution Status', 'getExecutionStatus', { executionId: '{{execution_id}}' }, ok.concat(["pm.test('Known execution status', function () { pm.expect(" + JSON.stringify(EXEC_STATUSES) + ").to.include(j.status); });"])),
      get('Get Execution Results', 'getExecutionResults', { executionId: '{{execution_id}}', page: 1, pageSize: 100 }, ok.concat(["pm.test('Results page', function () { pm.expect(j.results.items).to.be.an('array'); });"])),
      get('Get Failed Tests', 'getFailedTests', { executionId: '{{execution_id}}' }, ok.concat(["pm.test('Only FAILED/ERROR', function () { j.failed.items.forEach(function (r) { pm.expect(['FAILED', 'ERROR']).to.include(r.status); }); });"])),
      get('Get Performance Metrics', 'getPerformanceMetrics', { executionId: '{{execution_id}}' }),
      get('Get Execution History', 'getExecutionHistory', { page: 1, pageSize: 20 }),
      post('Compare Executions', { action: 'compareExecutions', baseExecutionId: '{{base_execution_id}}', currentExecutionId: '{{execution_id}}' },
        ok.concat(["(j.success === true ? pm.test : pm.test.skip)('Comparison totals', function () { pm.expect(j.comparison.totals).to.have.property('NEW_FAILURE'); });"])),
      post('Compare With Active Baseline', { action: 'compareExecutions', currentExecutionId: '{{execution_id}}', useActiveBaseline: true }),
      post('Approve Baseline', { action: 'approveBaseline', executionId: '{{execution_id}}', note: 'Reviewed and approved as reference' }),
      post('Cancel Execution', { action: 'cancelExecution', executionId: '{{execution_id}}' })
    ] },
    { name: 'Test Data (Sandbox write)', description: 'Only effective in a Sandbox deployment with custscript_sd_dfcpt_allow_write = T and a role listed in custscript_sd_dfcpt_write_roles.', item: [
      post('Prepare Test Data', { action: 'prepareTestData', scenarioId: 'DOWNTIME_PROBE', confirmWrite: true, writeReason: 'Prepare isolated downtime probe for planning tests' }),
      post('Cleanup Test Data', { action: 'cleanupTestData', executionId: '{{execution_id}}', confirmWrite: true, writeReason: 'Remove isolated downtime probe records' })
    ] },
    { name: 'Real transactions (REAL_TRANSACTION)', description: 'CHANGES REAL RECORDS. Needs custscript_sd_dfcpt_allow_real = T (Sandbox) or custscript_sd_dfcpt_allow_prod + custscript_sd_dfcpt_allow_real_prod = T (Production), the caller role in custscript_sd_dfcpt_real_roles, and every work order / work center in settings.realTransaction. Always queued: poll Get Execution Status, then Get Execution Results (compact=false shows restore outcomes). restore=true (default) undoes the changes after each test; restore=false keeps them.', item: [
      post('Real - Move planning record (FCP-RTX-001)', { action: 'runTest', testId: 'FCP-RTX-001', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}', restore: true,
        targets: { planningRecordId: '{{rt_planning_record_id}}', shiftMinutes: 60 } }, realRun),
      post('Real - Assign machine and tool (FCP-RTX-002)', { action: 'runTest', testId: 'FCP-RTX-002', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}', restore: true,
        targets: { planningRecordId: '{{rt_planning_record_id}}', machineId: '{{rt_machine_id}}', toolId: '{{rt_tool_id}}' } }, realRun),
      post('Real - Partial work order completion (FCP-RTX-010)', { action: 'runTest', testId: 'FCP-RTX-010', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}', restore: true,
        targets: { workOrderId: '{{rt_work_order_id}}', operationSequence: '{{rt_operation_sequence}}', completedQuantity: 1 } }, realRun),
      post('Real - Full operation completion (FCP-RTX-011)', { action: 'runTest', testId: 'FCP-RTX-011', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}', restore: true,
        targets: { workOrderId: '{{rt_work_order_id}}', operationSequence: '{{rt_operation_sequence}}' } }, realRun),
      post('Real - Completion on an operation not on the routing (FCP-RTX-012)', { action: 'runTest', testId: 'FCP-RTX-012', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}', restore: true,
        targets: { workOrderId: '{{rt_work_order_id}}', invalidOperationSequence: '{{rt_invalid_operation_sequence}}' } }, realRun),
      post('Real - Downtime on a work center (FCP-RTX-020)', { action: 'runTest', testId: 'FCP-RTX-020', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}', restore: true,
        targets: { workCenterId: '{{rt_work_center_id}}', downtimeStart: '{{rt_downtime_start}}', downtimeHours: 1 } }, realRun),
      post('Real - Read-only suites in REAL_TRANSACTION mode', { action: 'runModule', module: 'WORK_ORDERS', mode: 'REAL_TRANSACTION', confirmWrite: true, writeReason: '{{rt_reason}}',
        targets: { workOrderId: '{{rt_work_order_id}}' } }, realRun)
    ] },
    { name: 'Error handling', item: [
      get('Error - Unknown action', 'dropTables', {}, expectError('ACTION_NOT_ALLOWED')),
      get('Error - Unknown parameter', 'listTests', { sql: 'select 1' }, expectError('INVALID_PARAMETER')),
      get('Error - Invalid execution id', 'getExecutionStatus', { executionId: 'abc' }, expectError('INVALID_PARAMETER')),
      post('Error - Write without confirmation', { action: 'runAll', mode: 'SANDBOX_WRITE' }, [
        "pm.test('Request rejected (success = false)', function () { pm.expect(j.success).to.eql(false); });",
        "pm.test('Write refused', function () { pm.expect(j.error.code).to.match(/^(WRITE_|PRODUCTION_)/); });"])
    ] }
  ]
};

function env(name, values) {
  return {
    name, _postman_variable_scope: 'environment',
    values: Object.entries(values).map(([key, value]) => ({ key, value, type: /secret|token|key/i.test(key) ? 'secret' : 'default', enabled: true }))
  };
}
const shared = { script_id: 'customscript_sd_dfcpt_rl_controller', deploy_id: 'customdeploy_sd_dfcpt_rl_controller',
  consumer_key: '', consumer_secret: '', token_id: '', token_secret: '', module: 'WORK_CALENDARS', test_id: 'FCP-DI-001',
  scenario_id: 'PLANNING_SYNC_HEALTH', execution_id: '', base_execution_id: '' };

// REAL_TRANSACTION targets (Sandbox environment only). Fill them with ids that are ALSO in
// settings.realTransaction on the deployment; the server refuses any other record.
const realVars = { rt_reason: 'Validate FCP behaviour on allow-listed records', rt_planning_record_id: '', rt_work_order_id: '', rt_operation_sequence: '',
  rt_invalid_operation_sequence: '', rt_work_center_id: '', rt_machine_id: '', rt_tool_id: '', rt_downtime_start: '' };

// Collection-level defaults for the non-secret parameters, so every request
// resolves even when the selected environment lacks them. Environment values,
// when present, take precedence. Credentials and URLs stay environment-only.
collection.variable = Object.entries({ mode: 'READ_ONLY', script_id: shared.script_id, deploy_id: shared.deploy_id,
  module: shared.module, test_id: shared.test_id, scenario_id: shared.scenario_id, execution_id: '', base_execution_id: '' })
  .map(([key, value]) => ({ key, value, type: 'string' }));

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'FCP_Testing.postman_collection.json'), JSON.stringify(collection, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'FCP_Sandbox.postman_environment.json'), JSON.stringify(env('FCP Sandbox', Object.assign({
  base_url: 'https://<ACCOUNT>-sb1.restlets.api.netsuite.com/app/site/hosting/restlet.nl', realm: '<ACCOUNT>_SB1', mode: 'READ_ONLY' }, shared, realVars)), null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'FCP_Production_ReadOnly.postman_environment.json'), JSON.stringify(env('FCP Production (read-only)', Object.assign({
  base_url: 'https://<ACCOUNT>.restlets.api.netsuite.com/app/site/hosting/restlet.nl', realm: '<ACCOUNT>', mode: 'READ_ONLY' }, shared)), null, 2) + '\n');
console.log('Postman files written to ' + OUT + ' (' + collection.item.reduce((n, f) => n + f.item.length, 0) + ' requests)');
