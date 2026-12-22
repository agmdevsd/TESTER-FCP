'use strict';

/**
 * Loads a framework entry script (RESTlet, Scheduled, Map/Reduce) with the
 * in-memory fake N modules. The real framework and the real FCP libraries are
 * loaded; only NetSuite itself is faked.
 */
const path = require('path');
const { createLoader } = require('../../lib/amd-loader');
const { nsModules } = require('../../lib/netsuite-local');
const { resolveFrameworkRoot } = require('../../lib/fcp-source');
const { createFakeNetSuite } = require('../../lib/fake-netsuite');

const P = {
  roles: 'custscript_sd_dfcpt_roles', writeRoles: 'custscript_sd_dfcpt_write_roles', allowWrite: 'custscript_sd_dfcpt_allow_write',
  allowProd: 'custscript_sd_dfcpt_allow_prod', persist: 'custscript_sd_dfcpt_persist', syncMax: 'custscript_sd_dfcpt_sync_max',
  settings: 'custscript_sd_dfcpt_settings', reserve: 'custscript_sd_dfcpt_reserve',
  allowReal: 'custscript_sd_dfcpt_allow_real', allowRealProd: 'custscript_sd_dfcpt_allow_real_prod', realRoles: 'custscript_sd_dfcpt_real_roles'
};

function load(entry, options) {
  const o = options || {};
  const params = {};
  Object.entries(o.params || {}).forEach(([k, v]) => { params[P[k] || k] = v; });
  const fake = createFakeNetSuite(Object.assign({}, o, { params }));
  const loader = createLoader(Object.assign(nsModules(), fake.modules));
  const mod = loader.load(path.join(resolveFrameworkRoot(), entry));
  return { mod, fake, loader };
}

function loadController(options) {
  const r = load('sd_dfcpt_rl_controller.js', options);
  // The RESTlet returns a restlet.Response with a JSON body; decode it like an HTTP client would.
  const decode = (out) => { expect(out.contentType).toBe('application/json'); return JSON.parse(out.content); };
  const ctrl = { get: (p) => decode(r.mod.get(p)), post: (b) => decode(r.mod.post(b)), raw: r.mod };
  return { ctrl, fake: r.fake, loader: r.loader };
}

module.exports = { load, loadController, PARAM_NAMES: P };
