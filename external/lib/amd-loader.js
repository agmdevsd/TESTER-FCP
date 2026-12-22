'use strict';

/**
 * Minimal AMD loader for SuiteScript 2.x modules under Node.
 *
 * - Runs the real module source in a vm context that exposes `define`.
 * - Resolves './x' and '../x' against the importing file (like NetSuite).
 * - Resolves '/SuiteScripts/...' through fcp-source.mapSuiteScriptsPath.
 * - 'N/...' modules must be supplied in `nsModules`. A missing one throws, so
 *   no test silently runs against an undefined NetSuite API.
 * - One loader instance caches each file once (AMD singleton semantics).
 *
 * This loader is used for unit tests and SIMULATION runs only. Integration
 * runs against NetSuite go through the deployed RESTlet.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { mapSuiteScriptsPath } = require('./fcp-source');

function createLoader(nsModules, options) {
  const opts = options || {};
  const cache = new Map();
  const globals = opts.globals || {};

  function resolvePath(fromFile, name) {
    let target;
    if (name.startsWith('/SuiteScripts/')) target = mapSuiteScriptsPath(name);
    else if (name.startsWith('.')) target = path.resolve(path.dirname(fromFile), name);
    else return null;
    return target.endsWith('.js') ? target : target + '.js';
  }

  function load(absPath) {
    const file = absPath.endsWith('.js') ? absPath : absPath + '.js';
    if (cache.has(file)) return cache.get(file);
    const code = fs.readFileSync(file, 'utf8');
    let captured;
    let defined = false;
    const sandbox = Object.assign({ console, Intl, Date, Math, JSON }, globals);
    sandbox.define = function define(deps, factory) {
      if (typeof deps === 'function') { factory = deps; deps = []; }
      defined = true;
      const args = deps.map((name) => {
        if (Object.prototype.hasOwnProperty.call(nsModules || {}, name)) return nsModules[name];
        const resolved = resolvePath(file, name);
        if (resolved) return load(resolved);
        throw new Error("Unmocked NetSuite module '" + name + "' required by " + file);
      });
      captured = factory.apply(null, args);
    };
    sandbox.define.amd = true;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: file });
    if (!defined) throw new Error('No define() call found in ' + file);
    cache.set(file, captured);
    return captured;
  }

  return { load, resolvePath };
}

module.exports = { createLoader };
