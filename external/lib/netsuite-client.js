'use strict';

/**
 * RESTlet client for the sd_dfcpt controller.
 *
 * Authentication (NetSuite-supported for RESTlets):
 *  - NS_AUTH=tba (default): Token-Based Authentication, OAuth 1.0a header,
 *    HMAC-SHA256, realm = account id. Needs NS_CONSUMER_KEY, NS_CONSUMER_SECRET,
 *    NS_TOKEN_ID, NS_TOKEN_SECRET.
 *  - NS_AUTH=oauth2: an OAuth 2.0 access token obtained outside this tool
 *    (NS_OAUTH2_ACCESS_TOKEN), sent as a Bearer token.
 *
 * Credentials come only from environment variables (CI secrets or a local
 * .env that is git-ignored). Nothing is logged except the account id.
 *
 * Retries: GET requests are retried on network errors, 429 and 5xx. POST
 * requests are retried only when the request never reached NetSuite
 * (connection refused / DNS) or on 429, so a run is never started twice.
 */
const crypto = require('crypto');

class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'NS_NOT_CONFIGURED'; }
}

function rfc3986(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * OAuth 1.0a Authorization header (RFC 5849). Exported for tests.
 * @param {Object} o { method, url, consumerKey, consumerSecret, token, tokenSecret, realm, nonce, timestamp, signatureMethod, extraParams }
 */
function oauthHeader(o) {
  const sigMethod = o.signatureMethod || 'HMAC-SHA256';
  const oauth = {
    oauth_consumer_key: o.consumerKey,
    oauth_nonce: o.nonce || crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: sigMethod,
    oauth_timestamp: String(o.timestamp || Math.floor(Date.now() / 1000)),
    oauth_token: o.token,
    oauth_version: '1.0'
  };
  const u = new URL(o.url);
  const params = [];
  u.searchParams.forEach((v, k) => params.push([rfc3986(k), rfc3986(v)]));
  Object.entries(o.extraParams || {}).forEach(([k, v]) => params.push([rfc3986(k), rfc3986(v)]));
  Object.entries(oauth).forEach(([k, v]) => params.push([rfc3986(k), rfc3986(v)]));
  params.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1)));
  const paramString = params.map(([k, v]) => k + '=' + v).join('&');
  const baseUrl = u.protocol + '//' + u.host.toLowerCase() + u.pathname;
  const base = [o.method.toUpperCase(), rfc3986(baseUrl), rfc3986(paramString)].join('&');
  const key = rfc3986(o.consumerSecret) + '&' + rfc3986(o.tokenSecret);
  const algo = sigMethod === 'HMAC-SHA1' ? 'sha1' : 'sha256';
  const signature = crypto.createHmac(algo, key).update(base).digest('base64');
  const header = Object.assign({}, oauth, { oauth_signature: signature });
  const parts = (o.realm ? ['realm="' + o.realm + '"'] : []).concat(Object.entries(header).map(([k, v]) => k + '="' + rfc3986(v) + '"'));
  return { header: 'OAuth ' + parts.join(', '), baseString: base, signature };
}

function readConfig(env) {
  const e = env || process.env;
  const account = (e.NS_ACCOUNT_ID || '').trim();
  const auth = (e.NS_AUTH || 'tba').toLowerCase();
  const missing = [];
  if (!account) missing.push('NS_ACCOUNT_ID');
  if (!e.NS_RESTLET_URL && (!e.NS_SCRIPT_ID || !e.NS_DEPLOY_ID)) missing.push('NS_RESTLET_URL (or NS_SCRIPT_ID + NS_DEPLOY_ID)');
  if (auth === 'tba') ['NS_CONSUMER_KEY', 'NS_CONSUMER_SECRET', 'NS_TOKEN_ID', 'NS_TOKEN_SECRET'].forEach((k) => { if (!e[k]) missing.push(k); });
  else if (auth === 'oauth2') { if (!e.NS_OAUTH2_ACCESS_TOKEN) missing.push('NS_OAUTH2_ACCESS_TOKEN'); }
  else missing.push('NS_AUTH must be tba or oauth2');
  if (missing.length) return { ok: false, missing };
  const host = account.toLowerCase().replace(/_/g, '-');
  const url = e.NS_RESTLET_URL || ('https://' + host + '.restlets.api.netsuite.com/app/site/hosting/restlet.nl?script=' +
    encodeURIComponent(e.NS_SCRIPT_ID) + '&deploy=' + encodeURIComponent(e.NS_DEPLOY_ID));
  const isSandbox = /_SB\d*$/i.test(account) || /-sb\d*\./i.test(url);
  return {
    ok: true, account, realm: account.toUpperCase().replace(/-/g, '_'), url, auth, isSandbox,
    consumerKey: e.NS_CONSUMER_KEY, consumerSecret: e.NS_CONSUMER_SECRET, token: e.NS_TOKEN_ID, tokenSecret: e.NS_TOKEN_SECRET,
    accessToken: e.NS_OAUTH2_ACCESS_TOKEN,
    timeoutMs: Number(e.NS_TIMEOUT_MS) || 300000,
    retries: Math.max(0, Math.min(5, Number(e.NS_RETRIES === undefined ? 3 : e.NS_RETRIES))),
    allowProduction: e.NS_ALLOW_PRODUCTION === 'true'
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOT_REACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

function createClient(cfg, options) {
  const o = options || {};
  const fetchImpl = o.fetch || globalThis.fetch;
  if (!cfg || !cfg.ok) throw new ConfigError('NetSuite connection is not configured. Missing: ' + ((cfg && cfg.missing) || []).join(', '));
  if (!cfg.isSandbox && !cfg.allowProduction) {
    throw new ConfigError('The account does not look like a Sandbox (_SB / -sb). Set NS_ALLOW_PRODUCTION=true only for read-only diagnostics that an administrator enabled on the deployment.');
  }

  function authHeader(method, url) {
    if (cfg.auth === 'oauth2') return 'Bearer ' + cfg.accessToken;
    return oauthHeader({ method, url, consumerKey: cfg.consumerKey, consumerSecret: cfg.consumerSecret, token: cfg.token, tokenSecret: cfg.tokenSecret, realm: cfg.realm }).header;
  }

  async function request(method, params, body) {
    const u = new URL(cfg.url);
    Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== null) u.searchParams.set(k, String(v)); });
    const url = u.toString();
    let attempt = 0;
    for (;;) {
      attempt++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
      let res, text;
      try {
        res = await fetchImpl(url, {
          method, signal: controller.signal,
          headers: { Authorization: authHeader(method, url), 'Content-Type': 'application/json', Accept: 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
        text = await res.text();
      } catch (err) {
        clearTimeout(timer);
        const code = (err.cause && err.cause.code) || err.code;
        const neverReached = NOT_REACHED.has(code);
        if (attempt <= cfg.retries && (method === 'GET' || neverReached)) { await sleep(1000 * 2 ** (attempt - 1)); continue; }
        const e = new Error(err.name === 'AbortError' ? 'Request timed out after ' + cfg.timeoutMs + ' ms' : 'Network error: ' + (code || err.message));
        e.name = 'NS_NETWORK';
        throw e;
      }
      clearTimeout(timer);
      const retryable = res.status === 429 || (method === 'GET' && res.status >= 500);
      if (retryable && attempt <= cfg.retries) {
        const after = Number(res.headers.get && res.headers.get('retry-after'));
        await sleep(after > 0 ? after * 1000 : 1000 * 2 ** (attempt - 1));
        continue;
      }
      let json = null;
      try { json = JSON.parse(text); } catch (e) { json = null; }
      if (!res.ok) {
        const e = new Error('HTTP ' + res.status + ': ' + (json && json.error ? JSON.stringify(json.error) : String(text).slice(0, 500)));
        e.name = 'NS_HTTP'; e.status = res.status; e.body = json;
        throw e;
      }
      if (!json) { const e = new Error('Response is not JSON: ' + String(text).slice(0, 300)); e.name = 'NS_BAD_RESPONSE'; throw e; }
      return json;
    }
  }

  return {
    config: { account: cfg.account, url: cfg.url, auth: cfg.auth, isSandbox: cfg.isSandbox },
    get: (action, params) => request('GET', Object.assign({ action }, params || {})),
    post: (action, body) => request('POST', null, Object.assign({ action }, body || {}))
  };
}

module.exports = { createClient, readConfig, oauthHeader, rfc3986, ConfigError };
