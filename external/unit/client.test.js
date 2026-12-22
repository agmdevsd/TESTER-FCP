'use strict';

/**
 * External runner client: OAuth 1.0a signing (checked against the published
 * Twitter HMAC-SHA1 example of RFC 5849 signing), configuration, retry policy,
 * and an end-to-end CLI flow where fetch is routed to the REAL controller
 * loaded with fake N modules.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { oauthHeader, readConfig, createClient } = require('../lib/netsuite-client');
const { loadController } = require('./helpers/controller');
const reportWriter = require('../lib/report-writer');

const BASE_ENV = { NS_ACCOUNT_ID: '1234567_SB1', NS_SCRIPT_ID: 'customscript_sd_dfcpt_rl_controller', NS_DEPLOY_ID: 'customdeploy_sd_dfcpt_rl_controller',
  NS_CONSUMER_KEY: 'ck', NS_CONSUMER_SECRET: 'cs', NS_TOKEN_ID: 'tk', NS_TOKEN_SECRET: 'ts', NS_RETRIES: '2' };

test('OAuth 1.0a signature matches the published HMAC-SHA1 example', () => {
  const r = oauthHeader({
    method: 'POST', url: 'https://api.twitter.com/1.1/statuses/update.json?include_entities=true', signatureMethod: 'HMAC-SHA1',
    consumerKey: 'xvz1evFS4wEEPTGEFPHBog', consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', // public-test-vector
    token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE', // public-test-vector
    nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', timestamp: 1318622958,
    extraParams: { status: 'Hello Ladies + Gentlemen, a signed OAuth request!' }
  });
  expect(r.signature).toBe('hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
});

test('NetSuite TBA header uses HMAC-SHA256, the account realm and signs the script/deploy query', () => {
  const r = oauthHeader({ method: 'GET', url: 'https://1234567-sb1.restlets.api.netsuite.com/app/site/hosting/restlet.nl?script=1&deploy=1&action=health',
    consumerKey: 'ck', consumerSecret: 'cs', token: 'tk', tokenSecret: 'ts', realm: '1234567_SB1', nonce: 'n', timestamp: 1 });
  expect(r.header).toMatch(/^OAuth realm="1234567_SB1", /);
  expect(r.header).toMatch(/oauth_signature_method="HMAC-SHA256"/);
  expect(r.baseString).toContain(encodeURIComponent('action=health&deploy=1&oauth_consumer_key=ck'));
});

test('configuration: missing values are listed, production needs an explicit opt-in', () => {
  expect(readConfig({}).missing).toEqual(expect.arrayContaining(['NS_ACCOUNT_ID', 'NS_CONSUMER_KEY']));
  const sb = readConfig(BASE_ENV);
  expect(sb).toMatchObject({ ok: true, realm: '1234567_SB1', isSandbox: true });
  expect(sb.url).toBe('https://1234567-sb1.restlets.api.netsuite.com/app/site/hosting/restlet.nl?script=customscript_sd_dfcpt_rl_controller&deploy=customdeploy_sd_dfcpt_rl_controller');
  expect(() => createClient(readConfig(Object.assign({}, BASE_ENV, { NS_ACCOUNT_ID: '1234567' })))).toThrow(/does not look like a Sandbox/);
  expect(() => createClient(readConfig({}))).toThrow(/not configured/);
});

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}

test('GET is retried on 5xx; POST is not retried on 5xx (a run is never started twice)', async () => {
  let gets = 0, posts = 0;
  const fetch = async (url, o) => {
    if (o.method === 'GET') { gets++; return gets < 2 ? response(502, {}) : response(200, { success: true }); }
    posts++; return response(500, { error: 'boom' });
  };
  const client = createClient(Object.assign(readConfig(BASE_ENV), { retries: 2 }), { fetch });
  await expect(client.get('health')).resolves.toEqual({ success: true });
  expect(gets).toBe(2);
  await expect(client.post('runAll', {})).rejects.toThrow(/HTTP 500/);
  expect(posts).toBe(1);
});

describe('CLI against the real controller', () => {
  const { ctrl } = loadController({});
  const fetch = async (url, o) => {
    expect(o.headers.Authorization).toMatch(/^OAuth realm="1234567_SB1"/);
    const params = Object.fromEntries(new URL(url).searchParams.entries());
    delete params.script; delete params.deploy;
    const body = o.method === 'GET' ? ctrl.get(params) : ctrl.post(o.body);
    return response(200, body);
  };

  test('run, poll, fetch results, write JSON/HTML/JUnit and compute the exit code', async () => {
    const client = createClient(readConfig(BASE_ENV), { fetch });
    const res = await client.post('runModule', { module: 'COMMIT', mode: 'SIMULATION' });
    expect(res.success).toBe(true);
    const status = await client.get('getExecutionStatus', { executionId: res.executionId });
    expect(status.status).toBe('COMPLETED');
    const page = await client.get('getExecutionResults', { executionId: res.executionId, pageSize: 500 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfcpt-'));
    fs.writeFileSync(path.join(dir, 'netsuite-results.json'), JSON.stringify({ executionId: res.executionId, environment: res.environment, status: status.status, results: page.results.items }));
    const report = reportWriter.write(dir);
    expect(report.summary.total).toBe(page.results.items.length);
    expect(report.sources.find((s) => s.source === 'jest').present).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'fcp-junit.xml'), 'utf8')).toMatch(/<testsuites name="Dynamic FCP" tests="3"/);
    expect(fs.readFileSync(path.join(dir, 'fcp-report.html'), 'utf8')).toMatch(/FCP-COM-001/);
  });
});

test('exit code policy: --fail-on filters by priority; FAILED/TIMEOUT executions always fail', () => {
  const { exitCodeFor } = require('../run-tests');
  const res = [{ status: 'FAILED', priority: 'MEDIUM' }, { status: 'PASSED', priority: 'CRITICAL' }];
  expect(exitCodeFor('COMPLETED_WITH_FAILURES', res, {})).toBe(1);
  expect(exitCodeFor('COMPLETED_WITH_FAILURES', res, { failOn: 'CRITICAL,HIGH' })).toBe(0);
  expect(exitCodeFor('TIMEOUT', [], {})).toBe(1);
  expect(exitCodeFor('COMPLETED', [], {})).toBe(0);
});

test('report writer: passRate null when nothing executed; Playwright skips keep their reason', () => {
  const pw = { suites: [{ title: 'planner.spec.js', specs: [{ title: 'FCP-UI-001 loads', tests: [{ status: 'skipped', annotations: [{ type: 'skip', description: 'NS_E2E_PLANNER_URL is not set' }], results: [] }] }] }] };
  const r = reportWriter.fromPlaywright(pw);
  expect(r).toEqual([expect.objectContaining({ testId: 'FCP-UI-001', status: 'SKIPPED', reason: 'NS_E2E_PLANNER_URL is not set' })]);
  expect(reportWriter.summarise(r).passRate).toBeNull();
});
