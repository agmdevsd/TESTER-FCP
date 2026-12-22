'use strict';

/**
 * Locates the Dynamic FCP source tree that the tests run against.
 *
 * The framework never copies production code. Every local test loads the real
 * files from the DynamicFCPv2 working copy. Resolution order:
 *   1. FCP_SOURCE_DIR environment variable (absolute or relative to cwd)
 *   2. ../../DynamicFCPv2/src/FileCabinet/SuiteScripts/SD_DynamicFCP (sibling repo)
 *   3. ./fcp-src/src/FileCabinet/SuiteScripts/SD_DynamicFCP (CI checkout location)
 */
const fs = require('fs');
const path = require('path');

const SUFFIX = path.join('src', 'FileCabinet', 'SuiteScripts', 'SD_DynamicFCP');
const TESTER_ROOT = path.resolve(__dirname, '..', '..');

function candidates() {
  const list = [];
  if (process.env.FCP_SOURCE_DIR) {
    const raw = path.resolve(process.cwd(), process.env.FCP_SOURCE_DIR);
    list.push(raw, path.join(raw, SUFFIX));
  }
  list.push(path.resolve(TESTER_ROOT, '..', 'DynamicFCPv2', SUFFIX));
  list.push(path.resolve(TESTER_ROOT, 'fcp-src', SUFFIX));
  return list;
}

function resolveFcpRoot() {
  const tried = candidates();
  for (const dir of tried) {
    if (fs.existsSync(path.join(dir, 'sd_dfcp_sl_planner.js'))) return dir;
  }
  const err = new Error('Dynamic FCP source not found. Set FCP_SOURCE_DIR to the DynamicFCPv2 repository ' +
    '(or to its SD_DynamicFCP folder). Tried:\n  ' + tried.join('\n  '));
  err.code = 'FCP_SOURCE_NOT_FOUND';
  throw err;
}

/** Root of the TESTER-FCP SuiteScript framework (deployed to /SuiteScripts/SD_DynamicFCP_Testing). */
function resolveFrameworkRoot() {
  return path.join(TESTER_ROOT, 'src', 'FileCabinet', 'SuiteScripts', 'SD_DynamicFCP_Testing');
}

/**
 * Maps a NetSuite absolute module path ("/SuiteScripts/...") to a local file.
 * /SuiteScripts/SD_DynamicFCP/...         -> FCP source tree
 * /SuiteScripts/SD_DynamicFCP_Testing/... -> this repository
 */
function mapSuiteScriptsPath(absModulePath) {
  const clean = absModulePath.replace(/^\/SuiteScripts\//, '');
  if (clean.startsWith('SD_DynamicFCP_Testing/')) {
    return path.join(resolveFrameworkRoot(), clean.slice('SD_DynamicFCP_Testing/'.length));
  }
  if (clean.startsWith('SD_DynamicFCP/')) {
    return path.join(resolveFcpRoot(), clean.slice('SD_DynamicFCP/'.length));
  }
  throw new Error('No local mapping for NetSuite module path ' + absModulePath);
}

/** Git commit of the FCP working copy, when it is a git checkout. */
function fcpCommit() {
  try {
    const root = path.resolve(resolveFcpRoot(), '..', '..', '..', '..');
    const head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head;
    const ref = head.slice(5).trim();
    const refFile = path.join(root, '.git', ref);
    if (fs.existsSync(refFile)) return fs.readFileSync(refFile, 'utf8').trim();
    const packed = path.join(root, '.git', 'packed-refs');
    if (fs.existsSync(packed)) {
      const line = fs.readFileSync(packed, 'utf8').split('\n').find((l) => l.endsWith(' ' + ref));
      if (line) return line.split(' ')[0];
    }
  } catch (e) { /* not a git checkout */ }
  return null;
}

module.exports = { resolveFcpRoot, resolveFrameworkRoot, mapSuiteScriptsPath, fcpCommit, TESTER_ROOT };
