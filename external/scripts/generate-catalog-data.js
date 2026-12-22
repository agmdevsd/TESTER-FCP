#!/usr/bin/env node
'use strict';

/**
 * Builds the catalog data shipped with the framework from the hand-written
 * sources in docs/data and the live test registry:
 *
 *   docs/FCP_FEATURE_INVENTORY.json                          (full schema)
 *   docs/FCP_BUSINESS_RULES.md
 *   docs/FCP_TEST_COVERAGE_MATRIX.md
 *   documentation/TEST_CATALOG.md
 *   src/.../SD_DynamicFCP_Testing/fixtures/dfcpt_feature_inventory.js  (AMD)
 *   src/.../SD_DynamicFCP_Testing/fixtures/dfcpt_business_rules.js     (AMD)
 *
 * It also verifies that every functionName in the inventory and every test
 * sourceRef exists in the Dynamic FCP source, so no invented name reaches the
 * docs. Exit code 1 when a check fails. Use --check to verify without writing.
 */
const fs = require('fs');
const path = require('path');
const { resolveFcpRoot, fcpCommit, TESTER_ROOT } = require('../lib/fcp-source');
const { loadFramework } = require('../lib/netsuite-local');

const CHECK_ONLY = process.argv.includes('--check');
const DOCS = path.join(TESTER_ROOT, 'docs');
const DOCUMENTATION = path.join(TESTER_ROOT, 'documentation');
const FIXTURES = path.join(TESTER_ROOT, 'src', 'FileCabinet', 'SuiteScripts', 'SD_DynamicFCP_Testing', 'fixtures');

const LOCAL_CONTEXTS = ['SHARED', 'EXTERNAL_NODE'];

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

const sourceCache = new Map();
function sourceOf(fcpRoot, rel) {
  if (!sourceCache.has(rel)) {
    const p = path.join(fcpRoot, rel);
    sourceCache.set(rel, fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  }
  return sourceCache.get(rel);
}

function definesFunction(src, name) {
  const n = name.replace(/[$]/g, '\\$');
  const patterns = [
    new RegExp('function\\s+' + n + '\\s*\\('),
    new RegExp('\\b(var|let|const)\\s+' + n + '\\s*=\\s*(async\\s*)?(function|\\()'),
    new RegExp('[{,\\s]' + n + '\\s*:\\s*(async\\s*)?(function|\\()'),
    new RegExp('\\b' + n + '\\s*=\\s*(async\\s*)?(function|\\()')
  ];
  return patterns.some((re) => re.test(src));
}

function line(cells) { return '| ' + cells.map((c) => String(c === undefined || c === null ? '' : c).replace(/\|/g, '\\|')).join(' | ') + ' |'; }

function main() {
  const fcpRoot = resolveFcpRoot();
  const commit = fcpCommit();
  const rulesDoc = readJson(path.join(DOCS, 'data', 'business_rules.json'));
  const featDoc = readJson(path.join(DOCS, 'data', 'features.source.json'));
  const fw = loadFramework();
  const registry = fw.registry.create(fw.suiteIndex.suites, fw.externalCatalog.tests);
  const tests = registry.all();
  const errors = [];

  // 1. Every test sourceRef exists in FCP.
  tests.forEach((t) => (t.sourceRefs || []).forEach((ref) => {
    const src = sourceOf(fcpRoot, ref.file);
    if (src === null) errors.push(t.id + ': sourceRef file not found: ' + ref.file);
    else if (ref.function && !definesFunction(src, ref.function)) errors.push(t.id + ': function ' + ref.function + ' not found in ' + ref.file);
  }));

  // 2. Every rule referenced by a test is documented, and vice versa reported.
  const ruleIds = new Set(rulesDoc.rules.map((r) => r.id));
  const dupRules = rulesDoc.rules.map((r) => r.id).filter((id, i, a) => a.indexOf(id) !== i);
  dupRules.forEach((id) => errors.push('duplicate rule id ' + id));
  tests.forEach((t) => t.businessRules.forEach((b) => { if (!ruleIds.has(b)) errors.push(t.id + ': undocumented business rule ' + b); }));

  // 3. Features: files and functions exist; compute tests and coverage.
  const featIds = new Set();
  const features = featDoc.features.map((f) => {
    if (featIds.has(f.featureId)) errors.push('duplicate feature id ' + f.featureId);
    featIds.add(f.featureId);
    const src = sourceOf(fcpRoot, f.sourceFile);
    if (src === null) errors.push(f.featureId + ': file not found ' + f.sourceFile);
    else if (f.functionName && f.functionName !== 'REQUIRES_VALIDATION' && !definesFunction(src, f.functionName)) {
      errors.push(f.featureId + ': function ' + f.functionName + ' not found in ' + f.sourceFile);
    }
    (f.businessRules || []).forEach((b) => { if (!ruleIds.has(b)) errors.push(f.featureId + ': unknown rule ' + b); });
    const extra = f.extraTests || [];
    extra.forEach((id) => { if (!tests.some((t) => t.id === id)) errors.push(f.featureId + ': extraTests id not registered ' + id); });
    const covering = tests.filter((t) => extra.includes(t.id) || (t.sourceRefs || []).some((r) => r.file === f.sourceFile && r.function === f.functionName));
    const testIds = covering.map((t) => t.id);
    const local = covering.filter((t) => LOCAL_CONTEXTS.includes(t.executionContext) && !t.notImplemented);
    let coverageStatus;
    if (f.notApplicableReason) coverageStatus = 'NOT_APPLICABLE';
    else if (!covering.length) coverageStatus = 'NOT_COVERED';
    else if (local.length) coverageStatus = 'COVERED';
    else coverageStatus = 'COVERED_PENDING_NETSUITE';
    const server = /^SERVER_/.test(f.executionContext) || f.executionContext === 'SHARED';
    return {
      featureId: f.featureId,
      module: f.module,
      featureName: f.featureName,
      sourceFile: f.sourceFile,
      functionName: f.functionName,
      executionContext: f.executionContext,
      entryPoint: f.entryPoint,
      dependencies: f.dependencies || [],
      inputParameters: f.inputParameters || [],
      expectedOutput: f.expectedOutput || {},
      businessRules: f.businessRules || [],
      recordsAffected: f.recordsAffected || [],
      sideEffects: f.sideEffects || [],
      testType: f.testType || [],
      testableFromRestlet: f.testableFromRestlet !== undefined ? f.testableFromRestlet : server,
      requiresBrowser: f.requiresBrowser !== undefined ? f.requiresBrowser : f.executionContext === 'CLIENT_BROWSER',
      requiresTestData: f.requiresTestData === true,
      riskLevel: f.riskLevel,
      coverageStatus,
      testIds,
      notApplicableReason: f.notApplicableReason
    };
  });

  // 4. Rules: sources (from tests) and test ids.
  const rules = rulesDoc.rules.map((r) => {
    const ts = tests.filter((t) => t.businessRules.includes(r.id));
    const sources = [];
    ts.forEach((t) => (t.sourceRefs || []).forEach((s) => { const k = s.file + '#' + s.function; if (!sources.includes(k)) sources.push(k); }));
    return Object.assign({}, r, { sources, testIds: ts.map((t) => t.id) });
  });

  if (errors.length) {
    console.error('Catalog check failed:\n  ' + errors.join('\n  '));
    process.exit(1);
  }

  const generated = 'Generated by external/scripts/generate-catalog-data.js from docs/data and the test registry. FCP commit: ' + (commit || 'unknown') + '.';
  const outputs = {};

  outputs[path.join(DOCS, 'FCP_FEATURE_INVENTORY.json')] = JSON.stringify({ generated, fcpCommit: commit, features }, null, 2) + '\n';

  const slimFeatures = features.map((f) => ({
    featureId: f.featureId, module: f.module, featureName: f.featureName, sourceFile: f.sourceFile, functionName: f.functionName,
    executionContext: f.executionContext, riskLevel: f.riskLevel, businessRules: f.businessRules, testIds: f.testIds, coverageStatus: f.coverageStatus
  }));
  const amd = (name, body) => '/**\n * @NApiVersion 2.1\n * @NModuleScope SameAccount\n *\n * ' + generated + '\n * Do not edit by hand.\n */\ndefine([], function () {\n    \'use strict\';\n    return ' +
    JSON.stringify(body, null, 1).replace(/\n/g, '\n    ') + ';\n});\n';
  outputs[path.join(FIXTURES, 'dfcpt_feature_inventory.js')] = amd('features', { fcpCommit: commit, features: slimFeatures });
  outputs[path.join(FIXTURES, 'dfcpt_business_rules.js')] = amd('rules', { fcpCommit: commit, rules });

  // Business rules markdown.
  const br = ['# FCP Business Rules', '', generated, '',
    'Status values: **CONFIRMED_IN_CODE** (behaviour read in the FCP code), **DOCUMENTATION_CONFLICT** (code and FCP docs disagree; tests follow the code), **REQUIRES_VALIDATION** (intent cannot be decided from the code alone; a product decision is needed).', '',
    '| Status | Count |', '|---|---|'];
  ['CONFIRMED_IN_CODE', 'DOCUMENTATION_CONFLICT', 'REQUIRES_VALIDATION'].forEach((s) => br.push(line([s, rules.filter((r) => r.status === s).length])));
  const modules = [...new Set(rules.map((r) => r.module))].sort();
  modules.forEach((m) => {
    br.push('', '## ' + m, '');
    rules.filter((r) => r.module === m).forEach((r) => {
      br.push('### ' + r.id + ' (' + r.status + ')', '', r.rule, '', '- Evidence: ' + r.evidence,
        '- Sources: ' + (r.sources.length ? r.sources.map((s) => '`' + s + '`').join(', ') : '(none referenced by a test)'),
        '- Tests: ' + (r.testIds.length ? r.testIds.join(', ') : '**none (not covered)**'), '');
    });
  });
  outputs[path.join(DOCS, 'FCP_BUSINESS_RULES.md')] = br.join('\n') + '\n';

  // Coverage matrix.
  const cm = ['# FCP Test Coverage Matrix', '', generated, '',
    'A feature is **COVERED** when at least one implemented test that runs locally (Jest or SIMULATION) references it, **COVERED_PENDING_NETSUITE** when every referencing test needs a NetSuite account (live READ_ONLY, SANDBOX_WRITE or browser E2E), **NOT_COVERED** when no test references it, and **NOT_APPLICABLE** when it is deprecated. This is feature coverage, not line coverage. Execution results are in COVERAGE_REPORT.md.', ''];
  const statuses = ['COVERED', 'COVERED_PENDING_NETSUITE', 'NOT_COVERED', 'NOT_APPLICABLE'];
  cm.push(line(['Module', 'Features', ...statuses]), '|---|---|---|---|---|---|');
  const fmods = [...new Set(features.map((f) => f.module))].sort();
  fmods.forEach((m) => {
    const fs_ = features.filter((f) => f.module === m);
    cm.push(line([m, fs_.length, ...statuses.map((s) => fs_.filter((f) => f.coverageStatus === s).length)]));
  });
  cm.push(line(['**Total**', features.length, ...statuses.map((s) => features.filter((f) => f.coverageStatus === s).length)]));
  cm.push('', '## Features', '', line(['Feature', 'Module', 'Name', 'Source', 'Risk', 'Coverage', 'Tests']), '|---|---|---|---|---|---|---|');
  features.forEach((f) => cm.push(line([f.featureId, f.module, f.featureName, '`' + f.sourceFile + '#' + f.functionName + '`', f.riskLevel, f.coverageStatus, f.testIds.join(', ')])));
  const gaps = features.filter((f) => f.coverageStatus === 'NOT_COVERED');
  cm.push('', '## Gaps by risk', '');
  ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].forEach((risk) => {
    const g = gaps.filter((f) => f.riskLevel === risk);
    if (g.length) cm.push('- **' + risk + '**: ' + g.map((f) => f.featureId + ' ' + f.featureName).join('; '));
  });
  const ruleGaps = rules.filter((r) => !r.testIds.length);
  cm.push('', '## Business rules without tests', '', ruleGaps.length ? ruleGaps.map((r) => '- ' + r.id + ': ' + r.rule).join('\n') : '- none');
  outputs[path.join(DOCS, 'FCP_TEST_COVERAGE_MATRIX.md')] = cm.join('\n') + '\n';

  // Test catalog.
  const tc = ['# Test Catalog', '', generated, '',
    'Execution context: **SHARED** runs in NetSuite and locally (SIMULATION); **SERVER** needs a NetSuite account (live data); **EXTERNAL_NODE** runs in Jest against the real FCP client bundle; **BROWSER** runs in Playwright against a real planner page.', '',
    line(['Context', 'Tests']), '|---|---|'];
  ['SHARED', 'SERVER', 'EXTERNAL_NODE', 'BROWSER'].forEach((c) => tc.push(line([c, tests.filter((t) => t.executionContext === c).length])));
  tc.push(line(['**Total**', tests.length]));
  [...new Set(tests.map((t) => t.module))].sort().forEach((m) => {
    tc.push('', '## ' + m, '', line(['Id', 'Name', 'Priority', 'Types', 'Context', 'Modes', 'Read-only', 'Rules', 'Source']), '|---|---|---|---|---|---|---|---|---|');
    tests.filter((t) => t.module === m).forEach((t) => tc.push(line([
      t.id + (t.notImplemented ? ' (manual)' : ''), t.name, t.priority, t.types.join(', '), t.executionContext,
      (t.allowedModes && t.allowedModes.length ? t.allowedModes.join(', ') : 'any'), t.readOnly ? 'yes' : '**no**',
      t.businessRules.join(', '), (t.sourceRefs || []).map((s) => '`' + s.file + '#' + s.function + '`').join(', ')
    ])));
  });
  outputs[path.join(DOCUMENTATION, 'TEST_CATALOG.md')] = tc.join('\n') + '\n';

  let changed = 0;
  Object.entries(outputs).forEach(([file, content]) => {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current === content) return;
    changed++;
    if (CHECK_ONLY) console.error('out of date: ' + path.relative(TESTER_ROOT, file));
    else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); console.log('wrote ' + path.relative(TESTER_ROOT, file)); }
  });
  const summary = { tests: tests.length, features: features.length, rules: rules.length,
    coverage: statuses.reduce((o, s) => { o[s] = features.filter((f) => f.coverageStatus === s).length; return o; }, {}),
    rulesWithoutTests: ruleGaps.map((r) => r.id) };
  console.log(JSON.stringify(summary));
  if (CHECK_ONLY && changed) process.exit(1);
}

main();
