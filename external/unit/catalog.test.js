'use strict';

/**
 * Keeps the RESTlet registry and the external runner in step:
 *  - every EXTERNAL_NODE test id in the catalog has a Jest test whose title
 *    starts with that id (integration/**), and every BROWSER id a Playwright
 *    test (e2e/**);
 *  - every FCP id used as a Jest/Playwright title prefix is registered as an
 *    external test (otherwise registerExternalResults would reject it);
 *  - the generated catalog data (inventory, rules, docs) is up to date.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadFramework } = require('../lib/netsuite-local');

const ROOT = path.join(__dirname, '..');
const TITLE_ID = /\b(?:test|it)(?:\.each\([^)]*\))?\(\s*['"`](FCP-[A-Z]{2,6}-\d{3})\b/g;

function filesUnder(dir, re) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? filesUnder(p, re) : (re.test(d.name) ? [p] : []);
  });
}
function idsIn(files) {
  const ids = new Set();
  files.forEach((f) => { for (const m of fs.readFileSync(f, 'utf8').matchAll(TITLE_ID)) ids.add(m[1]); });
  return ids;
}

const fw = loadFramework();
const registry = fw.registry.create(fw.suiteIndex.suites, fw.externalCatalog.tests);
const external = registry.all().filter((t) => t.external);
const jestIds = idsIn(filesUnder(path.join(ROOT, 'integration'), /\.test\.js$/));
const pwIds = idsIn(filesUnder(path.join(ROOT, 'e2e'), /\.spec\.js$/));

test('every EXTERNAL_NODE catalog test has a Jest test', () => {
  const missing = external.filter((t) => t.executionContext === 'EXTERNAL_NODE' && !jestIds.has(t.id)).map((t) => t.id);
  expect(missing).toEqual([]);
});

test('every BROWSER catalog test has a Playwright test', () => {
  const missing = external.filter((t) => t.executionContext === 'BROWSER' && !pwIds.has(t.id)).map((t) => t.id);
  expect(missing).toEqual([]);
});

test('every FCP id used by Jest/Playwright is registered as an external test', () => {
  const ext = new Set(external.map((t) => t.id));
  const stray = [...jestIds, ...pwIds].filter((id) => !ext.has(id));
  expect(stray).toEqual([]);
});

test('generated catalog data and docs are up to date (scripts/generate-catalog-data.js --check)', () => {
  let out = '';
  try {
    out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'generate-catalog-data.js'), '--check'], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    throw new Error('Catalog out of date or invalid. Run: node scripts/generate-catalog-data.js\n' + (e.stderr || e.stdout || e.message));
  }
  expect(out).toMatch(/"tests":/);
});
