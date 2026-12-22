'use strict';

/**
 * Runs the SuiteScript framework (core + server suites) under Node.
 *
 * Purpose: verify the framework engine and every SIMULATION test locally,
 * against the REAL Dynamic FCP libraries, before deploying to NetSuite.
 *
 * NetSuite modules are replaced by explicit local stand-ins:
 *  - N/runtime reports envType 'LOCAL' and a large usage budget;
 *  - N/search, N/record, N/https, N/task throw NETSUITE_UNAVAILABLE_LOCALLY,
 *    so a test that needs live data can never pass locally by accident.
 *    Live tests are gated to READ_ONLY/SANDBOX_WRITE and are SKIPPED in
 *    SIMULATION mode before they get that far.
 */
const path = require('path');
const { createLoader } = require('./amd-loader');
const { resolveFrameworkRoot } = require('./fcp-source');

function unavailable(moduleName) {
  return new Proxy({}, {
    get(target, prop) {
      if (prop === 'Type' || prop === 'Method' || prop === 'Sort' || prop === 'Summary' || prop === 'Operator' || prop === 'TaskType') return {};
      return function () {
        const e = new Error(moduleName + '.' + String(prop) + ' is not available in the local runner (needs a NetSuite account).');
        e.name = 'NETSUITE_UNAVAILABLE_LOCALLY';
        throw e;
      };
    }
  });
}

function localRuntime(overrides) {
  let usage = 100000;
  return Object.assign({
    envType: 'LOCAL',
    accountId: 'LOCAL',
    executionContext: 'LOCAL',
    getCurrentScript: () => ({ getRemainingUsage: () => usage, getParameter: () => null, id: 'local', deploymentId: 'local' }),
    getCurrentUser: () => ({ id: -1, role: 3, roleId: 'administrator', getPreference: () => 'UTC' }),
    __spend: (n) => { usage -= n; }
  }, overrides || {});
}

const consoleLog = { debug() {}, audit() {}, error() {}, emergency() {} };

function nsModules(extra) {
  return Object.assign({
    'N/runtime': localRuntime(),
    'N/log': consoleLog,
    'N/search': unavailable('N/search'),
    'N/record': unavailable('N/record'),
    'N/query': unavailable('N/query'),
    'N/https': unavailable('N/https'),
    'N/task': unavailable('N/task'),
    'N/format': unavailable('N/format'),
    'N/config': unavailable('N/config'),
    'N/url': unavailable('N/url')
  }, extra || {});
}

/** Loads every framework module through one loader (shared singletons). */
function loadFramework(extraModules) {
  const loader = createLoader(nsModules(extraModules));
  const root = resolveFrameworkRoot();
  const load = (rel) => loader.load(path.join(root, rel));
  return {
    loader,
    root,
    load,
    constants: load('core/dfcpt_constants.js'),
    assertions: load('core/dfcpt_assertions.js'),
    registry: load('core/dfcpt_registry.js'),
    runner: load('core/dfcpt_runner.js'),
    reporter: load('core/dfcpt_reporter.js'),
    baseline: load('core/dfcpt_baseline.js'),
    security: load('core/dfcpt_security.js'),
    config: load('core/dfcpt_config.js'),
    metrics: load('core/dfcpt_metrics.js'),
    governance: load('core/dfcpt_governance.js'),
    context: load('core/dfcpt_context.js'),
    dataManager: load('core/dfcpt_data_manager.js'),
    history: load('core/dfcpt_history.js'),
    diagnostics: load('core/dfcpt_diagnostics.js'),
    fixtures: load('fixtures/dfcpt_fixtures.js'),
    suiteIndex: load('suites/dfcpt_suite_index.js'),
    externalCatalog: load('suites/dfcpt_external_catalog.js'),
    fcpModules: load('core/dfcpt_fcp_modules.js')
  };
}

/**
 * Runs the server suites locally in SIMULATION mode against the real FCP libs.
 * @param {Object} [criteria] registry selection criteria
 */
function runLocal(criteria, options) {
  const fw = loadFramework();
  const registry = fw.registry.create(fw.suiteIndex.suites, fw.externalCatalog.tests);
  const selected = registry.orderByDependencies(registry.select(Object.assign({ serverOnly: true }, criteria || {})));
  const index = {};
  registry.all().forEach((t) => { index[t.id] = t; });
  const runtime = localRuntime();
  const governance = fw.governance.create(runtime, { reserveUnits: 100, scriptKind: 'SCHEDULED' });
  const executionId = fw.history.newExecutionId();
  const cfg = { environment: 'LOCAL', maxRecordsScanned: 1000, settings: JSON.parse(JSON.stringify(fw.config.DEFAULT_SETTINGS)) };
  const data = fw.dataManager.create({ record: null, writeAllowed: false, executionId });
  const factory = fw.context.createFactory({
    executionId, mode: 'SIMULATION', environment: 'LOCAL', config: cfg, data, fixtures: fw.fixtures, governance,
    fcp: { libs: fw.fcpModules }, logger: { debug() {}, audit() {}, error() {} }
  });
  const run = fw.runner.runTests({
    tests: selected, mode: 'SIMULATION', environment: 'LOCAL', contextFactory: factory, governance,
    testIndex: index, reserveUnits: 0
  });
  return {
    executionId,
    registry,
    results: run.results,
    summary: fw.reporter.summarise(run.results),
    modules: fw.reporter.byModule(run.results),
    problems: registry.problems(),
    framework: fw,
    options
  };
}

module.exports = { loadFramework, runLocal, localRuntime, nsModules, unavailable };
