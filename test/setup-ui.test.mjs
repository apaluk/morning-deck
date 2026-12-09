import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSetupApp, fieldProblems } from '../scripts/setup-ui.mjs';
import { PANELS, buildWorkflow } from '../scripts/build.mjs';
import { ROOT, exampleConfig } from './harness.mjs';

// A fake n8n: the public API calls that the setup page uses, and the health and webhook URLs.
function fakeN8n({ credentials = [], workflows = {} } = {}) {
  const calls = [];
  const created = [];
  const makeApi = ({ apiKey }) => async (method, path, body) => {
    calls.push(`${method} ${path}`);
    const err = (status) => Object.assign(new Error(`HTTP ${status}`), { status, text: '' });
    if (apiKey !== 'good-key') throw err(401);
    if (method === 'GET' && path.startsWith('/workflows?')) return { data: Object.entries(workflows).map(([id, w]) => ({ id, ...w })) };
    if (method === 'GET' && path.startsWith('/credentials')) return { data: credentials };
    if (method === 'POST' && path === '/credentials') {
      const c = { id: `c${credentials.length + 1}`, name: body.name, type: body.type };
      credentials.push(c);
      created.push(body);
      return c;
    }
    const id = /^\/workflows\/([^/]+)/.exec(path)?.[1];
    if (method === 'GET' && id) { if (!workflows[id]) throw err(404); return { id, ...workflows[id] }; }
    if (method === 'PUT' && id) { workflows[id] = body; return { id }; }
    if (method === 'POST' && path === '/workflows') { workflows.w1 = body; return { id: 'w1' }; }
    if (method === 'POST' && path.endsWith('/activate')) { workflows[id].active = true; return {}; }
    throw err(500);
  };
  const fetchImpl = async () => ({ ok: true, status: 200 });
  return { makeApi, fetchImpl, calls, created, credentials, workflows };
}

function setup({ config = null, n8n = fakeN8n(), key = 'good-key', extraEnv = '', env = {}, mode, fetchImpl = n8n.fetchImpl } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  const configFile = join(dir, 'config.json');
  const envFile = join(dir, '.env');
  writeFileSync(envFile, `N8N_URL=http://n8n.test\nN8N_API_KEY=${key}\n${extraEnv}`);
  if (config) writeFileSync(configFile, JSON.stringify(config));
  const app = createSetupApp({ configFile, envFile, env, mode, makeApi: n8n.makeApi, fetchImpl, wait: 0, httpGet: async () => { throw new Error('no network in tests'); } });
  const read = () => JSON.parse(readFileSync(configFile, 'utf8'));
  return { app, n8n, configFile, envFile, read, call: (route, body) => app.routes[route](body) };
}
const base = { n8n: exampleConfig.n8n, credentials: { postgres: { name: 'DB', id: 'db1' } }, page: { ...exampleConfig.page, panels: [] } };
const HC = { mcpUrl: 'https://mcp.eu1.honeycomb.io/mcp', environment: 'prod', 'slos.tags': ['team:demo'], 'slos.nameContains': [], queries: [] };

test('every panel has setup fields, and the example config is valid for them', async () => {
  for (const [name, panel] of Object.entries(PANELS)) {
    const { setup } = panel;
    assert.ok(setup, `${name} has a setup block`);
    assert.ok(panel.credentials[setup.credential.key], `${name}: the credential key is in credentials`);
    const hooks = await import(pathToFileURL(join(ROOT, 'panels', name, 'setup.mjs')).href);
    assert.equal(typeof hooks.credentialData, 'function', `${name} exports credentialData`);
    assert.equal(!!setup.lookup, typeof hooks.lookup === 'function', `${name}: a lookup button needs lookup()`);
    assert.equal(!!setup.link, typeof hooks.fromLink === 'function', `${name}: a link field needs fromLink()`);
    assert.ok(hooks.fromLink(setup.link.placeholder), `${name}: the example link is understood`);
    for (const field of [...setup.fields, ...setup.fields.flatMap((x) => x.columns ?? []), ...setup.credential.fields]) assert.ok(field.help, `${name}: "${field.label}" says where to find the value`);
    const get = (key) => key.split('.').reduce((v, k) => v?.[k], exampleConfig[name]);
    assert.deepEqual(setup.fields.flatMap((f) => fieldProblems(f, get(f.key))), [], `${name}: example values`);
  }
});

test('field problems: empty, type, pattern and rows', () => {
  assert.deepEqual(fieldProblems({ key: 'a', label: 'A' }, ''), ['A: an answer is necessary.']);
  assert.deepEqual(fieldProblems({ key: 'a', label: 'A', required: false }, null), []);
  assert.deepEqual(fieldProblems({ key: 'a', label: 'A', type: 'number' }, '5'), ['A: type a number.']);
  assert.deepEqual(fieldProblems({ key: 'a', label: 'A', pattern: '^x', patternHelp: 'start with x.' }, 'y'), ['A: start with x.']);
  const rows = { key: 'r', label: 'Rows', type: 'rows', columns: [{ key: 'n', label: 'Name' }, { key: 'id', label: 'ID', type: 'number', required: false }] };
  assert.deepEqual(fieldProblems(rows, [{ n: 'ok' }, { id: 1 }]), ['Rows, row 2, Name: an answer is necessary.']);
  assert.deepEqual(fieldProblems(rows, []), ['Rows: an answer is necessary.']);
});

test('state: enabled panels first, in the page order; problems for a panel without settings', async () => {
  const { call } = setup({ config: { ...base, page: { ...base.page, panels: ['incidents', 'prs'] } } });
  const s = await call('GET /api/state');
  assert.deepEqual(s.panels.map((p) => p.name), ['incidents', 'prs', 'crashlytics', 'googleplay', 'honeycomb', 'sprint', 'pipelines']);
  assert.deepEqual(s.panels.map((p) => p.enabled), [true, true, false, false, false, false, false]);
  assert.equal(s.n8n.ok && s.n8n.keyOk && s.database, true);
  assert.equal(s.n8n.workflow, null);
  // the Grafana login: the state says only that there is a password; the password comes from its own request
  assert.deepEqual(s.grafana, { url: 'http://localhost:3000', user: 'admin', hasPassword: false });
  assert.throws(() => call('POST /api/grafana-password'), /GRAFANA_ADMIN_PASSWORD is not in \.env/);
  const withPassword = setup({ config: base, extraEnv: 'GRAFANA_PORT=3100\nGRAFANA_ADMIN_PASSWORD=g-secret\n' });
  const s2 = await withPassword.call('GET /api/state');
  assert.deepEqual(s2.grafana, { url: 'http://localhost:3100', user: 'admin', hasPassword: true });
  assert.ok(!JSON.stringify(s2).includes('g-secret'));
  assert.deepEqual(withPassword.call('POST /api/grafana-password'), { user: 'admin', password: 'g-secret' });
  const hc = s.panels.find((p) => p.name === 'honeycomb');
  assert.equal(hc.problems[0], 'No n8n credential yet.');
  assert.equal(hc.values.mcpUrl, 'https://mcp.eu1.honeycomb.io/mcp', 'the default of the field');
  assert.equal(hc.placeholders.environment, exampleConfig.honeycomb.environment);
});

test('a bad API key: the state says so, and a good key is saved in .env', async () => {
  const { call, envFile } = setup({ config: base, key: 'old-key' });
  assert.equal((await call('GET /api/state')).n8n.keyOk, false);
  await assert.rejects(call('POST /api/apikey', { key: 'wrong' }), /does not accept this key/);
  await call('POST /api/apikey', { key: ' good-key ' });
  assert.match(readFileSync(envFile, 'utf8'), /^N8N_API_KEY=good-key$/m);
  assert.equal((await call('GET /api/state')).n8n.keyOk, true);
});

test('save a panel with a new credential: the token goes only to n8n', async () => {
  const { call, n8n, read, configFile } = setup({ config: base });
  const res = await call('POST /api/panel', { panel: 'honeycomb', values: HC, credential: { mode: 'new', name: '', input: { keyId: 'hcxmk_id', keySecret: 'top-secret' } } });
  assert.deepEqual(res, { ok: true, credentialSet: true });
  assert.deepEqual(n8n.created, [{ name: 'Honeycomb MCP', type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'Bearer hcxmk_id:top-secret' } }]);
  const config = read();
  assert.deepEqual(config.credentials.honeycomb, { id: 'c1', name: 'Honeycomb MCP' });
  assert.deepEqual(config.honeycomb, { mcpUrl: HC.mcpUrl, environment: 'prod', slos: { tags: ['team:demo'], nameContains: [] }, queries: [] });
  assert.ok(!readFileSync(configFile, 'utf8').includes('top-secret'));
  assert.ok(existsSync(configFile + '.bak'), 'the config from before this run is kept');
  const state = await call('GET /api/state');
  assert.ok(!JSON.stringify(state).includes('top-secret'));
  assert.deepEqual(state.panels.find((p) => p.name === 'honeycomb').problems, []);
});

test('save a panel: wrong values and a missing token field are refused, and nothing is written', async () => {
  const { call, n8n, read } = setup({ config: base });
  await assert.rejects(call('POST /api/panel', { panel: 'honeycomb', values: { ...HC, environment: '' } }), /Environment slug: an answer is necessary/);
  await assert.rejects(call('POST /api/panel', { panel: 'honeycomb', values: HC, credential: { mode: 'new', input: { keyId: 'x' } } }), /Key secret: an answer is necessary/);
  await assert.rejects(call('POST /api/panel', { panel: 'nope', values: {} }), /Unknown panel/);
  assert.equal(n8n.created.length, 0);
  assert.equal(read().honeycomb, undefined);
});

test('save a panel without a credential keeps it as a draft; it cannot be turned on', async () => {
  const { call, read } = setup({ config: base });
  assert.deepEqual(await call('POST /api/panel', { panel: 'honeycomb', values: HC }), { ok: true, credentialSet: false });
  assert.equal(read().honeycomb.environment, 'prod');
  await assert.rejects(call('POST /api/panels', { panels: ['honeycomb'] }), /Honeycomb.*save its settings first. No n8n credential yet/);
  assert.deepEqual(read().page.panels, []);
});

test('an existing credential is used by its ID; settings that the form does not show are kept', async () => {
  const n8n = fakeN8n({ credentials: [{ id: 'j1', name: 'My Jira', type: 'jiraSoftwareCloudApi' }, { id: 'x1', name: 'Other', type: 'httpBasicAuth' }] });
  const { call, read } = setup({ config: { ...base, incidents: { extra: 'kept' } }, n8n });
  const values = { jiraUrl: 'https://demo.atlassian.net/', serviceDesk: 'SD', queueId: 7, slaField: 'customfield_10000' };
  await assert.rejects(call('POST /api/panel', { panel: 'incidents', values, credential: { mode: 'existing', id: 'x1' } }), /does not exist/);
  await call('POST /api/panel', { panel: 'incidents', values, credential: { mode: 'existing', id: 'j1' } });
  assert.deepEqual(read().credentials.jira, { name: 'My Jira', id: 'j1' });
  assert.deepEqual(read().incidents, { extra: 'kept', jiraUrl: 'https://demo.atlassian.net', serviceDesk: 'SD', queueId: 7, slaField: 'customfield_10000' });
  await call('POST /api/panels', { panels: ['incidents'] });
  assert.deepEqual(read().page.panels, ['incidents']);
});

test('Crashlytics: the key file becomes the credential, and the project number comes from the App ID', async () => {
  const { call, n8n, read } = setup({ config: base });
  const values = { quotaProject: 'demo-project', days: 7, crashFreeMin: 90, anrMax: 1, apps: [{ label: 'Android', appId: '1:123456789012:android:0123abcd', anr: true }] };
  await assert.rejects(call('POST /api/panel', { panel: 'crashlytics', values, credential: { mode: 'new', input: { keyFile: 'not json' } } }), /not a JSON file/);
  await call('POST /api/panel', { panel: 'crashlytics', values, credential: { mode: 'new', input: { keyFile: JSON.stringify({ client_email: 'sa@demo.example', private_key: 'PRIVATE' }) } } });
  assert.deepEqual(n8n.created[0].data, { email: 'sa@demo.example', privateKey: 'PRIVATE', httpNode: true, scopes: 'https://www.googleapis.com/auth/cloud-platform' });
  assert.deepEqual(read().crashlytics.apps, [{ label: 'Android', appId: '1:123456789012:android:0123abcd', anr: true, projectNumber: '123456789012', console: 'https://console.firebase.google.com/project/demo-project/crashlytics' }]);
});

test('lookup: runs the panel hook with the typed token and saves nothing', async () => {
  const n8n = fakeN8n();
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  writeFileSync(join(dir, '.env'), 'N8N_API_KEY=good-key\n');
  const seen = [];
  const app = createSetupApp({
    configFile: join(dir, 'config.json'), envFile: join(dir, '.env'), env: {}, makeApi: n8n.makeApi, fetchImpl: n8n.fetchImpl,
    httpGet: async (url, auth) => { seen.push([url, auth.password]); return url.includes('connectionData') ? { authenticatedUser: { properties: { Account: { $value: 'me@demo.example' } } } } : { value: [{ name: 'web' }, { name: 'app' }] }; },
  });
  const res = await app.routes['POST /api/lookup']({ panel: 'prs', values: { repos: [{ org: 'demo-org', project: 'Demo Project' }] }, input: { pat: 'pat-1' } });
  assert.deepEqual(res.options, { 'repos.repo': ['app', 'web'] });
  assert.deepEqual(res.values, { me: 'me@demo.example' });
  assert.equal(seen[0][0], 'https://dev.azure.com/demo-org/Demo%20Project/_apis/git/repositories?api-version=7.1');
  assert.ok(!JSON.stringify(res).includes('pat-1'));
  assert.ok(!existsSync(join(dir, 'config.json')));
  await assert.rejects(app.routes['POST /api/lookup']({ panel: 'prs', values: { repos: [{ org: 'o', project: 'p' }] }, input: {} }), /Type the Personal Access Token first/);
  await assert.rejects(app.routes['POST /api/lookup']({ panel: 'honeycomb', values: {}, input: {} }), /no lists to load/);
});

test('deploy: refuses an incomplete panel, then publishes the workflow and saves its ID', async () => {
  const n8n = fakeN8n({ credentials: [{ id: 'h1', name: 'HC', type: 'httpHeaderAuth' }] });
  const { call, envFile } = setup({ config: { ...base, page: { ...base.page, panels: ['honeycomb'] } }, n8n });
  await assert.rejects(call('POST /api/deploy'), /Honeycomb[^\n]*: No n8n credential yet/);
  await call('POST /api/panel', { panel: 'honeycomb', values: HC, credential: { mode: 'existing', id: 'h1' } });
  const res = await call('POST /api/deploy');
  assert.equal(res.dashboard, 'http://localhost:3000');
  assert.deepEqual(res.panels, ['honeycomb']);
  assert.match(readFileSync(envFile, 'utf8'), /^N8N_WORKFLOW_ID=w1$/m);
  const names = n8n.workflows.w1.nodes.map((n) => n.name);
  assert.ok(names.includes('Call Honeycomb') && !names.includes('Config'), 'only the enabled panel is in the workflow');
  assert.deepEqual(n8n.workflows.w1.nodes.find((n) => n.name === 'Call Honeycomb').credentials.httpHeaderAuth, { id: 'h1', name: 'HC' });
  // the next deploy replaces the same workflow
  await call('POST /api/deploy');
  assert.ok(n8n.calls.includes('PUT /workflows/w1'));
});

test('the server answers only this computer and only with the token of this run', async () => {
  const { app } = setup({ config: base });
  let quit = false;
  const server = http.createServer(app.handler(() => { quit = true; }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject);
    req.end();
  });
  try {
    assert.equal((await get('/')).status, 403, 'no token');
    assert.equal((await get(`/?token=${app.token}`)).status, 200);
    assert.match((await get(`/?token=${app.token}`)).body, /<title>Morning Deck setup<\/title>/);
    assert.equal((await get('/api/state')).status, 403);
    assert.equal((await get('/api/state', { 'X-Setup-Token': 'wrong' })).status, 403);
    assert.equal((await get('/api/state', { 'X-Setup-Token': app.token, Host: 'evil.example' })).status, 403, 'another host name');
    const ok = await get('/api/state', { 'X-Setup-Token': app.token });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).panels.length, Object.keys(PANELS).length);
    assert.equal((await get('/api/nope', { 'X-Setup-Token': app.token })).status, 404);
    assert.equal((await get('/api/quit', { 'X-Setup-Token': app.token }, 'POST')).status, 200);
    assert.equal(quit, true);
  } finally {
    server.close();
  }
});

test('the always-on page: no token, but only this computer, only with the header and only from its own origin', async () => {
  const { app } = setup({ config: base, mode: 'open' });
  let quit = false;
  const server = http.createServer(app.handler(() => { quit = true; }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject);
    req.end();
  });
  try {
    assert.equal((await get('/')).status, 200, 'the page opens without a token');
    assert.equal((await get('/', { Host: 'evil.example' })).status, 403, 'another host name');
    assert.deepEqual(JSON.parse((await get('/api/ping')).body), { ok: true, dashboard: false, restart: false }, 'ping tells only if the dashboard is in Grafana');
    assert.equal((await get('/api/state')).status, 403, 'a plain request of another web page has no header');
    assert.equal((await get('/api/state', { 'X-Setup-Token': 'open', Origin: 'http://evil.example' })).status, 403);
    assert.equal((await get('/api/state', { 'X-Setup-Token': 'open', Host: 'evil.example' })).status, 403);
    const ok = await get('/api/state', { 'X-Setup-Token': 'open', Origin: `http://localhost:${port}` });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).mode, 'open');
    assert.equal((await get('/api/quit', { 'X-Setup-Token': 'open' }, 'POST')).status, 200);
    assert.equal(quit, false, 'the always-on page does not stop');
  } finally {
    server.close();
  }
});

test('in Docker: n8n and Grafana are called at their inner addresses, and the links are for the browser', async () => {
  const seen = [];
  const n8n = fakeN8n();
  const { call } = setup({
    config: base, n8n, extraEnv: 'N8N_URL=http://localhost:5679\nGRAFANA_PORT=3100\nGRAFANA_ADMIN_PASSWORD=g-secret\nSETUP_PORT=5700\n',
    env: { N8N_INTERNAL_URL: 'http://n8n:5678', GRAFANA_INTERNAL_URL: 'http://grafana:3000' },
    fetchImpl: async (url, init) => { seen.push(`${init?.method ?? 'GET'} ${url}`); return { ok: false, status: 404, text: async () => '{"message":"Dashboard not found"}' }; },
  });
  const s = await call('GET /api/state');
  assert.equal(s.n8n.url, 'http://localhost:5679');
  assert.equal(s.grafana.url, 'http://localhost:3100');
  assert.ok(seen.includes('GET http://n8n:5678/healthz'));
  assert.ok(seen.includes('GET http://grafana:3000/api/dashboards/uid/morning-deck'));
  assert.ok(seen.every((u) => !u.includes('localhost')), 'nothing is called at localhost from the container');
  // an n8n on another computer has one address
  const far = setup({ config: base, extraEnv: 'N8N_URL=https://n8n.example.com\n', env: { N8N_INTERNAL_URL: 'http://n8n:5678' }, fetchImpl: async (url) => { seen.push(String(url)); return { ok: true, status: 200 }; } });
  await far.call('GET /api/state');
  assert.ok(seen.includes('https://n8n.example.com/healthz'));
});

// A fake Grafana: it keeps one dashboard
function fakeGrafana({ password = 'g-secret' } = {}) {
  const g = { dashboard: null, calls: [] };
  g.fetchImpl = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    if (!path.startsWith('/api/dashboards') && !path.startsWith('/api/org')) return { ok: true, status: 200 };
    g.calls.push(`${init.method} ${path}`);
    const answer = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
    if (init.headers.Authorization !== 'Basic ' + Buffer.from(`admin:${password}`).toString('base64')) return answer(401, { message: 'Invalid username or password' });
    if (init.method === 'GET') return g.dashboard ? answer(200, { dashboard: g.dashboard }) : answer(404, { message: 'Dashboard not found' });
    if (init.method === 'POST') { g.dashboard = { ...JSON.parse(init.body).dashboard, id: 1, version: (g.dashboard?.version ?? 0) + 1 }; return answer(200, {}); }
    return answer(200, {});
  };
  return g;
}

test('the dashboard: the state puts it into Grafana, and saves again only after a change', async () => {
  const g = fakeGrafana();
  const { call } = setup({ config: base, extraEnv: 'GRAFANA_ADMIN_PASSWORD=g-secret\nSETUP_PORT=5700\n', fetchImpl: g.fetchImpl });
  assert.deepEqual((await call('GET /api/state')).sync, { ok: true, saved: true });
  assert.equal(g.dashboard.version, 1);
  assert.equal(g.dashboard.editable, true);
  assert.equal(g.dashboard.templating.list.find((v) => v.name === 'setup_url').query, 'http://localhost:5700', 'the Setup button opens this setup page');
  assert.ok(!JSON.stringify(g.dashboard).includes('"mdk"'));
  // the user removes a card in Grafana
  g.dashboard = { ...g.dashboard, panels: g.dashboard.panels.filter((p) => p.title !== 'Sprint'), version: 2 };
  assert.deepEqual((await call('GET /api/state')).sync, { ok: true, saved: false });
  assert.equal(g.dashboard.version, 2, 'no change of the source: no save over the user');
});

test('the dashboard: without Grafana the page still works and says why', async () => {
  const none = await setup({ config: base }).call('GET /api/state');
  assert.equal(none.sync.ok, false);
  assert.match(none.sync.error, /GRAFANA_ADMIN_PASSWORD is not in \.env/);
  const wrong = setup({ config: base, extraEnv: 'GRAFANA_ADMIN_PASSWORD=old\n', fetchImpl: fakeGrafana().fetchImpl });
  assert.match((await wrong.call('GET /api/state')).sync.error, /does not accept the password of \.env/);
  const down = setup({ config: base, extraEnv: 'GRAFANA_ADMIN_PASSWORD=x\n', fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.match((await down.call('GET /api/state')).sync.error, /Grafana does not answer at http:\/\/localhost:3000/);
  // Grafana runs since before the update: it still has the dashboard from the file, which nobody can save
  const old = setup({ config: base, extraEnv: 'GRAFANA_ADMIN_PASSWORD=x\n', fetchImpl: async (url, init) => (init?.method === 'POST'
    ? { ok: false, status: 400, text: async () => '{"message":"Cannot save provisioned dashboard"}' }
    : { ok: false, status: 404, text: async () => '{}' }) });
  const sync = (await old.call('GET /api/state')).sync;
  assert.match(sync.error, /Restart Grafana one time: run `docker compose restart grafana`/);
  assert.equal(sync.restart, true);
});

test('the morning message: the signature of the webhook address goes only to n8n', async () => {
  const n8n = fakeN8n();
  const { call, read, configFile } = setup({ config: base, n8n });
  const before = await call('GET /api/state');
  assert.deepEqual(before.message, { enabled: false, time: '08:00', skipDates: [], hasWebhook: false, syncFirst: false, skipSyncMinutes: 0 });
  const webhook = 'https://prod-01.example.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=S3cr3t-Sig_Value';
  await assert.rejects(call('POST /api/message', { enabled: true, time: '08:00', skipDates: [] }), /paste the address of your Teams workflow first/);
  await assert.rejects(call('POST /api/message', { enabled: true, time: '08:00', webhook: 'not an address' }), /not a web address/);
  await assert.rejects(call('POST /api/message', { enabled: true, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1' }), /copy the whole address/);
  await assert.rejects(call('POST /api/message', { enabled: true, time: '8', webhook }), /type a time like 08:00/);
  await assert.rejects(call('POST /api/message', { enabled: true, time: '08:00', skipDates: ['24.12.2026'], webhook }), /"24\.12\.2026" is not a date like 2026-12-24/);
  assert.deepEqual(n8n.created, [], 'nothing is saved before the values are right');

  const res = await call('POST /api/message', { enabled: true, time: '07:30', skipDates: ['2026-12-24', ' 2026-05-01 ', '2026-12-24'], webhook });
  assert.deepEqual(res.message, { enabled: true, time: '07:30', skipDates: ['2026-05-01', '2026-12-24'], hasWebhook: true, syncFirst: false, skipSyncMinutes: 0 });
  assert.deepEqual(n8n.created, [{ name: 'Teams webhook', type: 'httpQueryAuth', data: { name: 'sig', value: 'S3cr3t-Sig_Value' } }]);
  assert.equal(read().message.webhookUrl, 'https://prod-01.example.com/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0');
  assert.equal(read().message.dashboardUrl, 'http://localhost:3000');
  assert.deepEqual(read().credentials.teams, { id: 'c1', name: 'Teams webhook' });
  assert.ok(!readFileSync(configFile, 'utf8').includes('S3cr3t'), 'the signature is not in config.json');
  assert.ok(!JSON.stringify(await call('GET /api/state')).includes('S3cr3t'), 'and not in the page');
  assert.ok(!JSON.stringify(await call('GET /api/state')).includes('prod-01'), 'the page does not get the address');
  // a later save without an address keeps the webhook
  await call('POST /api/message', { enabled: false, time: '09:00', skipDates: [] });
  assert.equal(n8n.created.length, 1);
  assert.deepEqual((await call('GET /api/state')).message, { enabled: false, time: '09:00', skipDates: [], hasWebhook: true, syncFirst: false, skipSyncMinutes: 0 });
  // the sync before the message, and the age of the data that makes it unnecessary
  await assert.rejects(call('POST /api/message', { enabled: true, time: '09:00', syncFirst: true, skipSyncMinutes: 'soon' }), /whole number of minutes/);
  const synced = await call('POST /api/message', { enabled: true, time: '09:00', skipDates: [], syncFirst: true, skipSyncMinutes: 30 });
  assert.deepEqual([synced.message.syncFirst, synced.message.skipSyncMinutes], [true, 30]);
  assert.deepEqual([read().message.syncFirst, read().message.skipSyncMinutes], [true, 30]);
});

test('the sync of the data: a period for all panels, a cron expression, or manual only', async () => {
  const { call, read } = setup({ config: base, n8n: fakeN8n() });
  assert.equal((await call('GET /api/state')).schedule, base.n8n.schedule);
  await assert.rejects(call('POST /api/schedule', { schedule: 'every day' }), /cron expression of 5 parts/);
  await assert.rejects(call('POST /api/schedule', { schedule: '* * * *' }), /cron expression of 5 parts/);
  assert.equal((await call('POST /api/schedule', { schedule: ' */15 *  * * * ' })).schedule, '*/15 * * * *');
  assert.equal(read().n8n.schedule, '*/15 * * * *');
  assert.equal(read().n8n.webhookPath, base.n8n.webhookPath, 'the other n8n settings stay');
  await call('POST /api/schedule', { schedule: 'manual' });
  assert.equal((await call('GET /api/state')).schedule, 'manual');
});

test('the morning message: deploy adds its nodes, and "Send a test message" calls the message webhook', async () => {
  const seen = [];
  let status = 404;
  const n8n = fakeN8n();
  const { call } = setup({ config: base, n8n, fetchImpl: async (url, init) => { seen.push(`${init?.method ?? 'GET'} ${url}`); return String(url).endsWith('/message') ? { ok: status < 400, status, text: async () => '' } : { ok: true, status: 200 }; } });
  await assert.rejects(call('POST /api/message/send'), /Turn the morning message on/);
  await call('POST /api/message', { enabled: true, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1&sig=abc' });
  await assert.rejects(call('POST /api/message/send'), (e) => e.status === 409 && /Select Save and deploy, then send again/.test(e.message));
  await call('POST /api/deploy');
  const names = n8n.workflows.w1.nodes.map((n) => n.name);
  assert.ok(['Message time', 'Message webhook', 'Message items', 'Build message', 'Send to Teams'].every((n) => names.includes(n)));
  status = 200;
  assert.deepEqual(await call('POST /api/message/send'), { ok: true });
  assert.ok(seen.includes(`POST http://n8n.test/webhook/${exampleConfig.n8n.webhookPath}/message`));
  status = 500;
  await assert.rejects(call('POST /api/message/send'), /The message was not sent \(HTTP 500\)/);
});

test('a pasted link fills fields and rows; a link for another service is refused with an example', async () => {
  const { call, read } = setup({ config: base });
  assert.deepEqual(await call('POST /api/link', { panel: 'incidents', link: ' https://demo.atlassian.net/jira/servicedesk/projects/SD/queues/custom/42/SD-7 ' }),
    { message: 'Filled the site, the service desk and the queue ID.', values: { jiraUrl: 'https://demo.atlassian.net', serviceDesk: 'SD', queueId: 42 }, row: null });
  const repo = await call('POST /api/link', { panel: 'prs', link: 'https://dev.azure.com/demo-org/Demo%20Project/_git/app-android?version=GBmain' });
  assert.deepEqual(repo.row, { key: 'repos', values: { org: 'demo-org', project: 'Demo Project', repo: 'app-android', label: 'app-android' } });
  const app = await call('POST /api/link', { panel: 'crashlytics', link: 'https://console.firebase.google.com/u/0/project/demo-project/crashlytics/app/ios:com.example.app/issues' });
  assert.deepEqual(app.values, { quotaProject: 'demo-project' });
  assert.deepEqual(app.row.values, { console: 'https://console.firebase.google.com/project/demo-project/crashlytics/app/ios:com.example.app', label: 'iOS', anr: false });
  const hc = await call('POST /api/link', { panel: 'honeycomb', link: 'https://ui.honeycomb.io/team/environments/test/datasets/api/result/abc' });
  assert.deepEqual(hc.values, { mcpUrl: 'https://mcp.honeycomb.io/mcp', environment: 'test' });
  assert.deepEqual(hc.row, { key: 'queries', values: { dataset: 'api', window: '24h' } });
  await assert.rejects(call('POST /api/link', { panel: 'honeycomb', link: 'https://example.com/x' }), /nothing for this panel. Use an address like https:\/\/ui\.eu1\.honeycomb\.io/);
  await assert.rejects(call('POST /api/link', { panel: 'prs', link: 'not a link' }), /not a web address/);
  assert.equal(read().prs, undefined, 'a link saves nothing');
});

test('a workflow with the same webhook address: no second workflow is created; the user selects the one to replace', async () => {
  const hook = (path) => ({ type: 'n8n-nodes-base.webhook', parameters: { path } });
  const path = exampleConfig.n8n.webhookPath;
  const n8n = fakeN8n({
    credentials: [{ id: 'h1', name: 'HC', type: 'httpHeaderAuth' }],
    workflows: { old1: { name: 'Morning Deck', active: true, nodes: [hook(path), hook(path + '/refresh')] }, other: { name: 'Something else', active: true, nodes: [hook('other')] } },
  });
  const { call, envFile } = setup({ config: { ...base, page: { ...base.page, panels: ['honeycomb'] }, honeycomb: { mcpUrl: HC.mcpUrl, environment: 'prod', slos: { tags: [], nameContains: [] }, queries: [] }, credentials: { ...base.credentials, honeycomb: { id: 'h1', name: 'HC' } } }, n8n });
  const before = await call('GET /api/state');
  assert.equal(before.n8n.workflow, null);
  assert.deepEqual(before.n8n.others, [{ id: 'old1', name: 'Morning Deck', active: true }]);
  await assert.rejects(call('POST /api/deploy'), (e) => e.status === 409 && /"Morning Deck" \(old1\) in n8n already uses the webhook address.*Use this workflow/s.test(e.message));
  assert.deepEqual(Object.keys(n8n.workflows), ['old1', 'other'], 'no new workflow');
  await assert.rejects(call('POST /api/workflow', { id: 'gone' }), /does not exist/);
  await call('POST /api/workflow', { id: 'old1' });
  assert.match(readFileSync(envFile, 'utf8'), /^N8N_WORKFLOW_ID=old1$/m);
  const after = await call('GET /api/state');
  assert.deepEqual([after.n8n.workflow, after.n8n.others], [{ id: 'old1', name: 'Morning Deck' }, []]);
  await call('POST /api/deploy');
  assert.ok(n8n.calls.includes('PUT /workflows/old1'));
  // a second published workflow with the address stops the deploy before n8n answers 409
  n8n.workflows.dup = { name: 'Copy', active: true, nodes: [hook(path)] };
  await assert.rejects(call('POST /api/deploy'), /"Copy" \(dup\).*unpublish or delete the other workflow/s);
});

test('a folder without config.json: the settings and credentials come back from the deployed workflow', async () => {
  const full = { ...exampleConfig, credentials: { azureDevOps: { name: 'ADO', id: 'a1' }, google: { name: 'G', id: 'g1' }, jira: { name: 'J', id: 'j1' }, honeycomb: { name: 'HC', id: 'h1' }, postgres: { name: 'DB', id: 'db1' }, googlePlay: { name: 'GP', id: 'gp1' } } };
  const n8n = fakeN8n({ workflows: { live: { ...buildWorkflow(full), active: true }, empty: { name: 'x', nodes: [] } } });
  const { call, read, envFile } = setup({ n8n });
  const before = await call('GET /api/state');
  assert.deepEqual([before.config.exists, before.config.panels], [false, []]);
  assert.deepEqual(before.n8n.others.map((w) => w.id), ['live']);
  assert.equal(before.panels.find((p) => p.name === 'prs').values.me, null, 'nothing to fill the fields with');
  await assert.rejects(call('POST /api/import', { id: 'empty' }), /no Morning Deck settings/);
  const res = await call('POST /api/import', { id: 'live' });
  assert.deepEqual(res.panels, Object.values(PANELS).map((p) => p.title));
  assert.deepEqual(read(), full);
  assert.match(readFileSync(envFile, 'utf8'), /^N8N_WORKFLOW_ID=live$/m);
  const after = await call('GET /api/state');
  assert.equal(after.panels.find((p) => p.name === 'prs').values.me, exampleConfig.prs.me, 'the fields are filled');
  assert.deepEqual(after.panels.find((p) => p.name === 'prs').values.repos, exampleConfig.prs.repos);
  assert.equal(after.n8n.workflow.id, 'live');
});

test('import adds only what config.json does not have', async () => {
  const full = { ...exampleConfig, credentials: { azureDevOps: { name: 'ADO', id: 'a1' }, google: { name: 'G', id: 'g1' }, jira: { name: 'J', id: 'j1' }, honeycomb: { name: 'HC', id: 'h1' }, postgres: { name: 'DB', id: 'db1' }, googlePlay: { name: 'GP', id: 'gp1' } } };
  const n8n = fakeN8n({ workflows: { live: buildWorkflow(full) } });
  const mine = { ...base, prs: { me: 'mine@example.com', repos: [] }, credentials: { postgres: { name: 'Mine', id: 'm1' } } };
  const { call, read } = setup({ config: mine, n8n });
  const res = await call('POST /api/import', { id: 'live' });
  assert.ok(!res.panels.includes(PANELS.prs.title));
  assert.equal(read().prs.me, 'mine@example.com');
  assert.deepEqual(read().credentials.postgres, { name: 'Mine', id: 'm1' });
  assert.deepEqual(read().credentials.jira, { name: 'J', id: 'j1' });
  assert.deepEqual(read().incidents, exampleConfig.incidents);
  assert.deepEqual(read().page.panels, [], 'the page of config.json stays');
});
