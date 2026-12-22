'use strict';

/**
 * In-memory stand-ins for the N modules the FRAMEWORK uses (N/record,
 * N/search, N/runtime, N/task, N/format, N/log), for unit tests of the
 * controller, engine, history and async scripts.
 *
 * Scope is deliberately narrow: only the API surface the framework calls
 * (record create/load/submitFields/delete; search create/run/getRange/each/
 * runPaged/lookupFields with 'is', 'anyof', 'startswith', 'before',
 * 'onorafter', 'within' filters joined by AND/OR). It is NOT a NetSuite
 * emulator and is never used for FCP integration tests: those run against a
 * real account through the RESTlet.
 */

function createFakeNetSuite(options) {
  const o = options || {};
  const store = new Map(); // type -> Map(id -> fields)
  let nextId = 1000;
  const submitted = [];
  const logs = [];
  let usage = o.usage !== undefined ? o.usage : 5000;
  const params = Object.assign({}, o.params || {});
  const user = Object.assign({ id: 7, role: 3, roleId: 'administrator' }, o.user || {});

  function table(type) {
    if (!store.has(type)) store.set(type, new Map());
    return store.get(type);
  }
  function spend(n) { usage -= n; }

  function wrap(type, id, fields) {
    const values = Object.assign({}, fields);
    return {
      type,
      get id() { return id; },
      setValue({ fieldId, value }) { values[fieldId] = value; return this; },
      getValue(arg) { const k = typeof arg === 'string' ? arg : arg.fieldId; return values[k] === undefined ? '' : values[k]; },
      setText({ fieldId, text }) { values[fieldId] = text; return this; },
      getText(arg) { const k = typeof arg === 'string' ? arg : arg.fieldId; const t = values[k + '__text']; if (t !== undefined) return String(t); return values[k] === undefined ? '' : String(values[k]); },
      // Select options of a field (o.selectOptions[type][fieldId]) and a minimal subrecord (inventory detail lines).
      getField({ fieldId }) {
        const list = (o.selectOptions && o.selectOptions[type] && o.selectOptions[type][fieldId]) || [];
        return { id: fieldId, getSelectOptions: () => list.map((x) => Object.assign({}, x)) };
      },
      getSubrecord({ fieldId }) {
        const sub = values[fieldId] || (values[fieldId] = { lines: [] });
        let current = null;
        return {
          selectNewLine() { current = {}; return this; },
          setCurrentSublistValue({ fieldId: f, value }) { current[f] = value; return this; },
          commitLine() { sub.lines.push(current); current = null; return this; }
        };
      },
      save() {
        spend(4);
        if (o.failSave && o.failSave(type, values)) throw Object.assign(new Error('Simulated save failure'), { name: 'SSS_SIMULATED' });
        // o.beforeSave(type, values) may throw a NetSuite-like error to reject the record.
        if (o.beforeSave) o.beforeSave(type, values);
        if (!id) id = String(nextId++);
        table(type).set(String(id), Object.assign({}, values));
        if (o.afterSave) o.afterSave(type, String(id), Object.assign({}, values));
        return String(id);
      }
    };
  }

  const record = {
    Type: { WORK_ORDER: 'workorder', WORK_ORDER_COMPLETION: 'workordercompletion' },
    create({ type }) { spend(2); return wrap(type, null, {}); },
    // record.transform: a new record of toType created from fromId (o.transformDefaults(fromType, fromId, toType) adds sourced values).
    transform({ fromType, fromId, toType }) {
      spend(10);
      if (!table(fromType).get(String(fromId))) throw Object.assign(new Error('Record ' + fromType + ' ' + fromId + ' does not exist'), { name: 'RCRD_DSNT_EXIST' });
      const defaults = o.transformDefaults ? o.transformDefaults(fromType, String(fromId), toType) : {};
      return wrap(toType, null, Object.assign({ createdfrom: String(fromId) }, defaults));
    },
    load({ type, id }) {
      spend(2);
      const row = table(type).get(String(id));
      if (!row) throw Object.assign(new Error('Record ' + type + ' ' + id + ' does not exist'), { name: 'RCRD_DSNT_EXIST' });
      return wrap(type, String(id), row);
    },
    submitFields({ type, id, values }) {
      spend(2);
      const row = table(type).get(String(id));
      if (!row) throw Object.assign(new Error('Record ' + type + ' ' + id + ' does not exist'), { name: 'RCRD_DSNT_EXIST' });
      Object.assign(row, values);
      return String(id);
    },
    delete({ type, id }) {
      spend(4);
      if (o.failDelete && o.failDelete(type, id)) throw Object.assign(new Error('Simulated delete failure'), { name: 'SSS_SIMULATED' });
      const before = table(type).get(String(id));
      if (!table(type).delete(String(id))) throw Object.assign(new Error('Record ' + type + ' ' + id + ' does not exist'), { name: 'RCRD_DSNT_EXIST' });
      if (o.afterDelete) o.afterDelete(type, String(id), before);
      return String(id);
    }
  };

  function toDate(v) {
    if (v instanceof Date) return v;
    if (typeof v === 'string') {
      const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (m) return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
      const d = new Date(v);
      return isNaN(d) ? null : d;
    }
    return null;
  }
  function truthy(v) { return v === true || v === 'T'; }

  function matchOne(row, id, [field, op, ...vals]) {
    const actual = field === 'internalid' ? id : row[field];
    const v = vals.length === 1 ? vals[0] : vals;
    switch (String(op).toLowerCase()) {
      case 'is':
        if (v === 'T' || v === 'F' || typeof actual === 'boolean') return truthy(actual) === truthy(v);
        return String(actual === undefined ? '' : actual) === String(v);
      case 'isnot': return String(actual) !== String(v);
      case 'anyof': {
        const list = [].concat(v).map(String);
        if (list.includes('@NONE@')) return actual === undefined || actual === '' || actual === null;
        return list.includes(String(actual));
      }
      case 'startswith': return String(actual || '').startsWith(String(v));
      case 'before': { const a = toDate(actual), b = toDate(v); return !!(a && b && a < b); }
      case 'onorafter': { const a = toDate(actual), b = toDate(v); return !!(a && b && a >= b); }
      case 'within': { const a = toDate(actual), lo = toDate(v[0]), hi = toDate(v[1]); return !!(a && lo && hi && a >= lo && a <= hi); }
      default: throw new Error('fake N/search: unsupported operator ' + op);
    }
  }

  function isSingle(f) {
    return Array.isArray(f) && typeof f[0] === 'string' && typeof f[1] === 'string' && f.length >= 3 && !/^(AND|OR)$/i.test(f[0]);
  }

  function matches(row, id, filters) {
    if (!filters || !filters.length) return true;
    if (isSingle(filters)) return matchOne(row, id, filters);
    let result = null;
    let joiner = 'AND';
    for (const part of filters) {
      if (typeof part === 'string') { joiner = part.toUpperCase(); continue; }
      const ok = matches(row, id, part);
      result = result === null ? ok : (joiner === 'OR' ? (result || ok) : (result && ok));
    }
    return result === null ? true : result;
  }

  function columnName(c) { return typeof c === 'string' ? c : c.name; }

  const search = {
    Sort: { ASC: 'ASC', DESC: 'DESC', NONE: 'NONE' },
    Summary: { COUNT: 'COUNT', GROUP: 'GROUP', MAX: 'MAX' },
    Operator: {},
    createColumn(def) { return Object.assign({}, def); },
    lookupFields({ type, id, columns }) {
      spend(1);
      const row = table(type).get(String(id)) || {};
      const out = {};
      [].concat(columns).forEach((c) => { out[c] = row[c] === undefined ? '' : row[c]; });
      return out;
    },
    create({ type, filters, columns }) {
      if ((o.denySearchTypes || []).includes(type)) {
        throw Object.assign(new Error('Permission Violation: You need a higher permission for custom record type ' + type + ' to access this page. Please contact your account administrator.'), { name: 'INSUFFICIENT_PERMISSION' });
      }
      const cols = (columns || []).map((c) => (typeof c === 'string' ? { name: c } : c));
      function rows() {
        spend(10);
        let list = [...table(type).entries()].filter(([id, row]) => matches(row, id, filters || []));
        const sorted = cols.find((c) => c.sort && c.sort !== 'NONE');
        if (sorted) {
          const key = sorted.name;
          list.sort((a, b) => {
            const av = key === 'internalid' ? Number(a[0]) : a[1][key];
            const bv = key === 'internalid' ? Number(b[0]) : b[1][key];
            return (av > bv ? 1 : av < bv ? -1 : 0) * (sorted.sort === 'DESC' ? -1 : 1);
          });
        } else {
          list.sort((a, b) => Number(a[0]) - Number(b[0]));
        }
        // Summary MAX without GROUP columns: one row holding the maxima (like a summary search).
        const maxCols = cols.filter((c) => c.summary === 'MAX');
        if (maxCols.length && !cols.some((c) => c.summary === 'GROUP')) {
          const agg = {};
          maxCols.forEach((c) => {
            const nums = list.map(([, row]) => parseFloat(row[c.name])).filter((n) => !isNaN(n));
            agg[c.name] = nums.length ? String(Math.max(...nums)) : '';
          });
          return list.length ? [{ id: null, recordType: type, getValue(arg) { return agg[columnName(arg)] === undefined ? '' : agg[columnName(arg)]; }, getText(arg) { return String(agg[columnName(arg)] || ''); } }] : [];
        }
        return list.map(([id, row]) => ({
          id, recordType: type,
          getValue(arg) { const k = typeof arg === 'string' ? arg : columnName(arg); if (k === 'internalid') return id; return row[k] === undefined ? '' : row[k]; },
          getText(arg) { const k = typeof arg === 'string' ? arg : columnName(arg); if (row[k + '__text'] !== undefined) return String(row[k + '__text']); return row[k] === undefined ? '' : String(row[k]); }
        }));
      }
      return {
        run() {
          return {
            getRange({ start, end }) { return rows().slice(start, end); },
            each(cb) { for (const r of rows()) { if (cb(r) === false) break; } }
          };
        },
        runPaged({ pageSize }) {
          const all = rows();
          const size = pageSize || 50;
          const ranges = [];
          for (let i = 0; i * size < all.length; i++) ranges.push({ index: i });
          return { count: all.length, pageRanges: ranges, fetch({ index }) { return { data: all.slice(index * size, (index + 1) * size) }; } };
        }
      };
    }
  };

  const runtime = {
    envType: o.envType || 'SANDBOX',
    accountId: o.accountId || 'TSTDRV_FAKE',
    executionContext: 'RESTLET',
    EnvType: { PRODUCTION: 'PRODUCTION', SANDBOX: 'SANDBOX', BETA: 'BETA', INTERNAL: 'INTERNAL' },
    getCurrentUser() { return Object.assign({ getPreference: () => o.timeZone || 'America/New_York' }, user); },
    getCurrentScript() {
      return {
        id: o.scriptId || 'customscript_sd_dfcpt_rl_controller',
        deploymentId: o.deploymentId || 'customdeploy_sd_dfcpt_rl_controller',
        getRemainingUsage: () => usage,
        getParameter: ({ name }) => (params[name] === undefined ? null : params[name])
      };
    }
  };

  const task = {
    TaskType: { SCHEDULED_SCRIPT: 'SCHEDULED_SCRIPT', MAP_REDUCE: 'MAP_REDUCE' },
    TaskStatus: { PENDING: 'PENDING', PROCESSING: 'PROCESSING', COMPLETE: 'COMPLETE', FAILED: 'FAILED' },
    create(def) {
      return Object.assign({}, def, {
        submit() {
          if (o.failSubmit) throw Object.assign(new Error('No available deployment'), { name: 'NO_DEPLOYMENTS_AVAILABLE' });
          const id = 'TASK-' + (submitted.length + 1);
          submitted.push(Object.assign({ id }, def));
          return id;
        }
      });
    },
    checkStatus({ taskId }) { return { taskId, status: submitted.some((s) => s.id === taskId) ? 'PENDING' : 'FAILED' }; }
  };

  const pad = (n) => String(n).padStart(2, '0');
  const format = {
    Type: { DATE: 'DATE', DATETIME: 'DATETIME', DATETIMETZ: 'DATETIMETZ' },
    format({ value, type }) {
      const d = value instanceof Date ? value : new Date(value);
      const date = (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear();
      return type === 'DATE' ? date : date + ' ' + d.getHours() + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    },
    parse({ value }) { return value instanceof Date ? value : toDate(value); }
  };

  const log = {
    debug: (a) => logs.push(['debug', a]), audit: (a) => logs.push(['audit', a]),
    error: (a) => logs.push(['error', a]), emergency: (a) => logs.push(['emergency', a])
  };

  // N/https: unavailable unless the test supplies o.suitelet(action, options) -> { code, json }
  // standing in for the planner Suitelet behind https.requestSuitelet.
  const https = new Proxy({}, { get(t, prop) {
    if (prop === 'Method') return { GET: 'GET', POST: 'POST' };
    if (prop === 'requestSuitelet' && typeof o.suitelet === 'function') {
      return (opts) => { const r = o.suitelet(opts.urlParams && opts.urlParams.action, opts) || {}; return { code: r.code || 200, body: JSON.stringify(r.json) }; };
    }
    return () => { throw Object.assign(new Error('N/https not available in unit tests'), { name: 'NETSUITE_UNAVAILABLE_LOCALLY' }); };
  } });

  // N/scriptTypes/restlet: same validation as NetSuite (both arguments are required strings).
  const restlet = {
    createResponse(o) {
      ['content', 'contentType'].forEach((k) => {
        if (!o || o[k] === undefined) throw Object.assign(new Error('createResponse: Missing a required argument: ' + k), { name: 'SSS_MISSING_REQD_ARGUMENT' });
        if (typeof o[k] !== 'string') throw Object.assign(new Error('You have entered an invalid type argument: ' + k), { name: 'SSS_INVALID_TYPE_ARG' });
      });
      return Object.freeze({ content: o.content, contentType: o.contentType });
    }
  };

  return {
    modules: { 'N/scriptTypes/restlet': restlet, 'N/record': record, 'N/search': search, 'N/runtime': runtime, 'N/task': task, 'N/format': format, 'N/log': log, 'N/https': https },
    store, submitted, logs, params,
    setUsage(n) { usage = n; },
    usage: () => usage,
    rows(type) { return [...table(type).entries()].map(([id, row]) => Object.assign({ id }, row)); },
    insert(type, fields) { const id = String(nextId++); table(type).set(id, Object.assign({}, fields)); return id; }
  };
}

module.exports = { createFakeNetSuite };
