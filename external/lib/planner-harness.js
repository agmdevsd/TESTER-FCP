'use strict';

/**
 * Loads the REAL Dynamic FCP planner browser bundle into one Node vm context.
 *
 * The files and their order come from getPlanningInterfaceHTML() in
 * sd_dfcp_sl_planner.js, so the functions under test interact exactly as they
 * do in the browser (utils.js timezone math, filters.js, scheduling.js,
 * changes.js ...). Nothing from the bundle is stubbed. Only the browser
 * platform is faked: a small DOM element registry, localStorage, alert/confirm
 * and a fetch that always rejects (no network from unit/integration tests).
 *
 * Use this for SHARED/BROWSER-context logic that cannot run inside SuiteScript.
 * Real interaction (drag events, layout, rendering) is covered by Playwright.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { resolveFcpRoot } = require('./fcp-source');

/** Script order copied from getPlanningInterfaceHTML() (sd_dfcp_sl_planner.js). */
const BUNDLE_ORDER = [
  'calendar_resolver', 'work_calendar', 'utils', 'groups', 'api', 'filters', 'filter_settings',
  'display_settings', 'tile_formatting', 'child_wo_deps', 'scheduling', 'views', 'rough_cut',
  'hourly', 'dragdrop', 'modals', 'changes', 'metrics', 'app'
];

function readBundleOrderFromSuitelet(fcpRoot) {
  const src = fs.readFileSync(path.join(fcpRoot, 'sd_dfcp_sl_planner.js'), 'utf8');
  const block = src.match(/var jsFiles = \[([\s\S]*?)\];/);
  if (!block) return null;
  return (block[1].match(/'js\/([a-z_]+)\.js'/g) || []).map((s) => s.replace(/'js\/|\.js'/g, ''));
}

function createElement(id, props) {
  const listeners = {};
  const el = {
    id: id || '',
    value: '',
    checked: false,
    disabled: false,
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    children: [],
    attributes: {},
    classList: {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      toggle(c, force) { const on = force === undefined ? !this._set.has(c) : force; if (on) this._set.add(c); else this._set.delete(c); return on; },
      contains(c) { return this._set.has(c); }
    },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    dispatch(type, evt) { (listeners[type] || []).forEach((fn) => fn(evt || {})); },
    appendChild(child) { this.children.push(child); return child; },
    removeChild() {},
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; },
    focus() {},
    scrollIntoView() {}
  };
  return Object.assign(el, props || {});
}

/**
 * @param {Object} [options]
 * @param {string} [options.timezone='America/New_York'] window.NETSUITE_TIMEZONE
 * @param {string} [options.dateFormat='M/D/YYYY'] window.NETSUITE_DATE_FORMAT
 * @param {Object} [options.elements] id -> element props registered before load
 * @param {boolean} [options.quiet=true] silence console.log/warn from the bundle
 * @param {boolean} [options.autoElements=false] getElementById creates a blank element for unknown ids,
 *   standing in for the static markup the Suitelet page provides (getPlanningInterfaceHTML)
 * @param {Function} [options.onConsoleError] receives console.error arguments even when quiet
 */
function loadPlanner(options) {
  const opts = Object.assign({ timezone: 'America/New_York', dateFormat: 'M/D/YYYY', quiet: true, autoElements: false }, options || {});
  const fcpRoot = resolveFcpRoot();
  const jsDir = path.join(fcpRoot, 'client', 'js');
  const order = readBundleOrderFromSuitelet(fcpRoot) || BUNDLE_ORDER;

  const elements = new Map();
  const doc = {
    readyState: 'complete',
    getElementById: (id) => {
      if (!elements.has(id) && opts.autoElements) elements.set(id, createElement(id));
      return elements.get(id) || null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => createElement('', { tagName: String(tag).toUpperCase() }),
    createTextNode: (t) => ({ textContent: t }),
    body: createElement('body'),
    documentElement: createElement('html')
  };
  const store = {};
  const alerts = [];
  const confirms = [];
  const consoleProxy = opts.quiet
    ? { log() {}, info() {}, debug() {}, warn() {}, error(...a) { if (opts.onConsoleError) opts.onConsoleError(a); }, table() {}, group() {}, groupEnd() {} }
    : console;
  const ctx = {
    console: consoleProxy,
    Date, Intl, Math, JSON, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    document: doc,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    navigator: { userAgent: 'node-planner-harness' },
    location: { href: 'https://example.invalid/app/site/hosting/scriptlet.nl' },
    NETSUITE_TIMEZONE: opts.timezone,
    NETSUITE_DATE_FORMAT: opts.dateFormat,
    fetch: () => Promise.reject(new Error('Network access is disabled in the planner harness')),
    alert: (m) => { alerts.push(String(m)); },
    confirm: (m) => { confirms.push(String(m)); return true; },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    getComputedStyle: () => ({ getPropertyValue: () => '' })
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.addEventListener = () => {};
  ctx.removeEventListener = () => {};
  vm.createContext(ctx);

  Object.entries(opts.elements || {}).forEach(([id, props]) => elements.set(id, createElement(id, props)));

  const loaded = [];
  for (const name of order) {
    const file = path.join(jsDir, name + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
    loaded.push(name);
  }

  return {
    ctx,
    loaded,
    alerts,
    confirms,
    fcpRoot,
    setElement(id, props) { const el = createElement(id, props); elements.set(id, el); return el; },
    getElement(id) { return elements.get(id) || null; },
    /** Run code inside the bundle realm so `let`/`const` globals are reachable. */
    run(code) { return vm.runInContext(code, ctx); },
    /** Assign a bundle global (works for `var` globals; `let` globals need run()). */
    set(name, value) { ctx.__harnessValue = value; vm.runInContext(name + ' = __harnessValue;', ctx); delete ctx.__harnessValue; }
  };
}

module.exports = { loadPlanner, createElement, BUNDLE_ORDER, readBundleOrderFromSuitelet };
