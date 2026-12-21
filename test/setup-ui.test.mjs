import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSetupApp, startSetupApi, fieldProblems } from '../scripts/setup-ui.mjs';
import { PANELS } from '../scripts/build.mjs';
import { ROOT, exampleConfig } from './harness.mjs';
import { createFakeStore, createFakeStores } from './fake-store.mjs';

// A fake n8n: the public API calls that the setup service uses, and the health and webhook URLs.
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

function setup({ config = null, n8n = fakeN8n(), key = 'good-key', extraEnv = '', env = {}, fetchImpl = n8n.fetchImpl } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  const configFile = join(dir, 'config.json');
  const envFile = join(dir, '.env');
  writeFileSync(envFile, `N8N_URL=http://n8n.test\nN8N_API_KEY=${key}\n${extraEnv}`);
  // The mirror file: the store writes it after each save, like the local mode of the real store
  const store = createFakeStore({ config, mirrorFile: configFile });
  const app = createSetupApp({ store, envFile, env: { SETUP_TOKEN: 'test-token', ...env }, makeApi: n8n.makeApi, fetchImpl, wait: 0, httpGet: async () => { throw new Error('no network in tests'); } });
  const read = () => store.state.config;
  const call = (route, body) => {
    const [method, path] = route.split(' ');
    const fn = app.findRoute(method, path);
    if (!fn) throw new Error(`no route ${route}`);
    return fn(body ?? {});
  };
  return { app, n8n, store, configFile, envFile, read, call };
}
const base = { n8n: exampleConfig.n8n, credentials: { postgres: { name: 'DB', id: 'db1' } }, page: { ...exampleConfig.page, widgets: [] } };
const HC_SECRET = { mode: 'new', name: '', input: { keyId: 'hcxmk_id', keySecret: 'top-secret' } };
const HC_SHARED = { mcpUrl: 'https://mcp.eu1.honeycomb.io/mcp', environment: 'prod' };

test('every panel has setup fields, and the example config is valid for them', async () => {
  for (const [name, panel] of Object.entries(PANELS)) {
    const { setup } = panel;
    assert.ok(setup, `${name} has a setup block`);
    assert.ok(panel.credentials[setup.credential.key], `${name}: the credential key is in credentials`);
    const hooks = await import(pathToFileURL(join(ROOT, 'integrations', name, 'setup.mjs')).href);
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


test('the picker: every kind with the number of widgets on the board; no secret in it', async () => {
  const n8n = fakeN8n({ credentials: [{ id: 'h1', name: 'HC', type: 'httpHeaderAuth' }] });
  const { call } = setup({ config: { ...base, credentials: { ...base.credentials, honeycomb: { id: 'h1', name: 'HC' } }, page: { ...base.page, widgets: [{ id: 'a1', kind: 'hc-slos', settings: {} }] } }, n8n });
  const { kinds } = await call('GET /api/kinds');
  assert.deepEqual(kinds.map((k) => k.kind).sort(), ['crash', 'gh-actions', 'gh-prs', 'hc-queries', 'hc-slos', 'incidents', 'pipelines', 'play', 'prs', 'sprint']);
  const slos = kinds.find((k) => k.kind === 'hc-slos');
  assert.equal(slos.onBoard, 1);
  assert.equal(slos.connected, true);
  assert.equal(kinds.find((k) => k.kind === 'prs').connected, false);
  assert.deepEqual((await call('GET /api/widgets')).widgets, [{ id: 'a1', kind: 'hc-slos', tab: 'main', title: null, settings: {} }]);
  const detail = await call('GET /api/kinds/prs');
  assert.equal(detail.connection.set, false);
  assert.deepEqual(detail.connection.fields.map((f) => f.key), ['pat']);
  assert.deepEqual(detail.list.columns.map((c) => c.key).slice(0, 3), ['org', 'project', 'repo']);
  assert.deepEqual(detail.shared.map((f) => f.key), ['me']);
  await assert.rejects(call('GET /api/kinds/nope'), /Unknown widget kind/);
});

test('add a widget with a new connection: the token goes only to n8n, and the workflow is deployed', async () => {
  const { call, n8n, read, store, configFile, envFile } = setup({ config: base });
  const res = await call('POST /api/widgets', { kind: 'hc-slos', title: ' Prod SLOs ', settings: {}, shared: HC_SHARED, credential: HC_SECRET });
  assert.equal(res.ok, true);
  assert.equal(res.widget.title, 'Prod SLOs');
  assert.match(res.widget.id, /^w[0-9a-f]{8}$/);
  assert.equal(res.deploy.ok, true);
  assert.deepEqual(n8n.created, [{ name: 'Honeycomb MCP', type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'Bearer hcxmk_id:top-secret' } }]);
  const config = read();
  assert.deepEqual(config.credentials.honeycomb, { id: 'c1', name: 'Honeycomb MCP' });
  assert.equal(config.honeycomb.environment, 'prod');
  assert.deepEqual(config.page.panels, ['honeycomb'], 'the integration is on because a widget uses it');
  assert.equal(config.page.widgets[0].id, res.widget.id);
  assert.ok(!JSON.stringify(store.state).includes('top-secret'), 'no token in the store');
  assert.ok(!readFileSync(configFile, 'utf8').includes('top-secret'), 'no token in the mirror file');
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), config, 'the mirror file is the saved config');
  assert.equal(store.state.history.length, 1, 'each save is in the history');
  assert.equal(store.state.workflowId, 'w1', 'the workflow id is in the store');
  assert.match(readFileSync(envFile, 'utf8'), /^N8N_WORKFLOW_ID=w1$/m, '.env keeps it for npm run deploy');
  assert.ok(n8n.workflows.w1.nodes.some((n) => n.name === 'Call Honeycomb'));
  for (const out of [await call('GET /api/widgets'), await call('GET /api/kinds'), await call('GET /api/kinds/hc-slos'), res]) assert.ok(!JSON.stringify(out).includes('top-secret'));
  assert.equal((await call('GET /api/kinds/hc-slos')).connection.set, true);
});

test('add a widget: wrong values and a missing token field are refused, and nothing is written', async () => {
  const { call, n8n, read } = setup({ config: base });
  await assert.rejects(call('POST /api/widgets', { kind: 'hc-slos', settings: {}, shared: { ...HC_SHARED, environment: '' }, credential: HC_SECRET }), /Environment slug: an answer is necessary/);
  await assert.rejects(call('POST /api/widgets', { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'new', input: { keyId: 'x' } } }), /Key secret: an answer is necessary/);
  await assert.rejects(call('POST /api/widgets', { kind: 'hc-slos', settings: {}, shared: HC_SHARED }), /Connect .* first/);
  await assert.rejects(call('POST /api/widgets', { kind: 'pipelines', settings: { definitions: [] } }), /Choose at least one/);
  await assert.rejects(call('POST /api/widgets', { kind: 'nope', settings: {} }), /Unknown widget kind/);
  assert.equal(n8n.created.length, 0);
  assert.deepEqual(read().page.widgets, []);
});

test('two widgets of one kind with their own rows and limits; a change of limits needs no deploy, a change of rows does', async () => {
  const n8n = fakeN8n({ credentials: [{ id: 'p1', name: 'My PAT', type: 'httpBasicAuth' }] });
  const { call, read } = setup({ config: base, n8n });
  const row = (id) => ({ org: 'demo-org', project: 'Demo', definitionId: id, label: `Pipeline ${id}` });
  const first = await call('POST /api/widgets', { kind: 'pipelines', title: 'Mobile', settings: { definitions: [row(1)], limits: { failWarn: 0.2, failBad: 0.4 } }, credential: { mode: 'existing', id: 'p1' } });
  assert.equal(first.deploy.ok, true);
  const putsAfterFirst = n8n.calls.filter((c) => c.startsWith('PUT') || c === 'POST /workflows').length;
  const second = await call('POST /api/widgets', { kind: 'pipelines', title: 'Backend', settings: { definitions: [row(2)] } });
  assert.notEqual(first.widget.id, second.widget.id);
  const saved = read();
  assert.deepEqual(saved.pipelines.definitions.map((d) => d.definitionId), [1, 2], 'the integration holds the union of the rows');
  assert.equal(saved.page.widgets[0].settings.limits.failWarn, 0.2, 'each widget keeps its own limits');
  assert.equal(saved.page.widgets[1].settings.limits.failWarn, 0.1, 'the default for the new widget');
  assert.ok(n8n.calls.filter((c) => c.startsWith('PUT') || c === 'POST /workflows').length > putsAfterFirst, 'a new row changes what n8n fetches');
  const puts = () => n8n.calls.filter((c) => c.startsWith('PUT')).length;
  const before = puts();
  const edited = await call('PUT /api/widgets/' + first.widget.id, { settings: { definitions: [row(1)], limits: { failWarn: 0.3, failBad: 0.5 } }, title: 'Mobile' });
  assert.equal(edited.deploy, null, 'the limits are only in the board: no deploy');
  assert.equal(puts(), before);
  assert.equal(read().page.widgets[0].settings.limits.failWarn, 0.3);
  await call('PUT /api/widgets/' + second.widget.id, { settings: { definitions: [row(2), row(3)] } });
  assert.equal(puts(), before + 1);
  await assert.rejects(call('PUT /api/widgets/wnone', { settings: {} }), /does not exist/);
});

test('delete a widget: the rows that only it used go away; the last widget of an integration turns the integration off', async () => {
  const n8n = fakeN8n({ credentials: [{ id: 'p1', name: 'My PAT', type: 'httpBasicAuth' }] });
  const { call, read } = setup({ config: base, n8n });
  const row = (id) => ({ org: 'demo-org', project: 'Demo', definitionId: id, label: `Pipeline ${id}` });
  const a = await call('POST /api/widgets', { kind: 'pipelines', settings: { definitions: [row(1)] }, credential: { mode: 'existing', id: 'p1' } });
  const b = await call('POST /api/widgets', { kind: 'pipelines', settings: { definitions: [row(2)] } });
  await call('DELETE /api/widgets/' + a.widget.id);
  assert.deepEqual(read().pipelines.definitions.map((d) => d.definitionId), [2]);
  const last = await call('DELETE /api/widgets/' + b.widget.id);
  assert.equal(last.deploy.ok, true);
  assert.deepEqual([read().page.widgets, read().page.panels], [[], []]);
  await assert.rejects(call('DELETE /api/widgets/' + b.widget.id), /does not exist/);
});

test('a config from before the widgets is migrated when the first widget is saved', async () => {
  const legacy = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'legacy-config.json'), 'utf8'));
  const { call, read } = setup({ config: legacy });
  const { widgets } = await call('GET /api/widgets');
  assert.ok(widgets.length > 0 && widgets.every((w) => w.id));
  await call('DELETE /api/widgets/' + widgets[0].id);
  assert.equal(read().page.widgets.length, widgets.length - 1);
  assert.equal(read().page.panels === undefined, false);
});

test('lookup: runs the integration hook with the typed token, saves nothing, and a saved connection needs a credential', async () => {
  const n8n = fakeN8n();
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  writeFileSync(join(dir, '.env'), 'N8N_API_KEY=good-key\n');
  const seen = [];
  const store = createFakeStore();
  const app = createSetupApp({
    store, envFile: join(dir, '.env'), env: { SETUP_TOKEN: 't' }, makeApi: n8n.makeApi, fetchImpl: n8n.fetchImpl,
    httpGet: async (url, auth) => { seen.push([url, auth.password]); return url.includes('connectionData') ? { authenticatedUser: { properties: { Account: { $value: 'me@demo.example' } } } } : { value: [{ name: 'web' }, { name: 'app' }] }; },
  });
  const run = (body) => app.findRoute('POST', '/api/lookup')(body);
  await assert.rejects(run({ kind: 'prs', values: { repos: [{}] }, input: { pat: 'tok' } }), /organization and project first/);
  const res = await run({ kind: 'prs', values: { repos: [{ org: 'demo-org', project: 'Demo' }] }, input: { pat: 'tok' } });
  assert.deepEqual(res.items.map((i) => i.repo), ['app', 'web']);
  assert.deepEqual(res.values, { me: 'me@demo.example' });
  assert.deepEqual(seen[0], ['https://dev.azure.com/demo-org/Demo/_apis/git/repositories?api-version=7.1', 'tok']);
  await assert.rejects(run({ kind: 'prs', values: { repos: [{ org: 'a', project: 'b' }] }, input: {} }), /Type the Personal Access Token first/);
  await assert.rejects(run({ kind: 'prs', values: { repos: [{ org: 'a', project: 'b' }] }, input: {}, saved: true }), /connection is not saved yet/);
  assert.equal(store.state.config, null, 'a lookup saves nothing');
});

test('the service answers only the board: the token, this computer and its own origin', async () => {
  const { app } = setup({ config: base });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const get = (path, { headers = {}, method = 'GET' } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { 'x-user-id': 'local', ...headers } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); });
    req.on('error', reject);
    req.end();
  });
  try {
    assert.equal((await get('/api/widgets')).status, 403, 'no token');
    assert.equal((await get('/api/widgets', { headers: { 'x-setup-token': 'wrong' } })).status, 403);
    assert.equal((await get('/api/widgets', { headers: { 'x-setup-token': 'test-token', host: 'evil.example' } })).status, 403, 'wrong host');
    assert.equal((await get('/api/widgets', { headers: { 'x-setup-token': 'test-token', origin: 'http://evil.example' } })).status, 403, 'wrong origin');
    assert.equal((await get('/', { headers: { 'x-setup-token': 'test-token' } })).status, 404, 'there is no page');
    const ok = await get('/api/widgets', { headers: { 'x-setup-token': 'test-token' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.text), { widgets: [] });
    assert.equal((await get('/api/widgets/w1', { method: 'DELETE', headers: { 'x-setup-token': 'test-token' } })).status, 404);
  } finally { server.close(); }
  // an empty SETUP_TOKEN: the token is random, so every request fails
  const closed = createSetupApp({ env: { SETUP_TOKEN: '' }, store: createFakeStore() });
  assert.notEqual(closed.token, '');
});

test('startSetupApi starts the service in this process on a free port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  writeFileSync(join(dir, '.env'), 'N8N_API_KEY=good-key\n');
  const { server, url, token } = await startSetupApi({ env: { SETUP_TOKEN: 'abc' }, store: createFakeStore(), envFile: join(dir, '.env') });
  try {
    assert.equal(token, 'abc');
    const res = await fetch(`${url}/api/ping`, { headers: { 'X-Setup-Token': token, 'X-User-Id': 'local' } });
    assert.deepEqual(await res.json(), { ok: true });
  } finally { server.close(); }
});

test('the morning message: the signature of the webhook address goes only to n8n', async () => {
  const n8n = fakeN8n();
  const { call, read, configFile } = setup({ config: base, n8n });
  const save = (message) => call('POST /api/settings', { message });
  assert.deepEqual((await call('GET /api/settings')).message, { enabled: false, time: '08:00', skipDates: [], hasWebhook: false, syncFirst: false, skipSyncMinutes: 0 });
  const webhook = 'https://prod-01.example.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=S3cr3t-Sig_Value';
  await assert.rejects(save({ enabled: true, time: '08:00', skipDates: [] }), /paste the address of your Teams workflow first/);
  await assert.rejects(save({ enabled: true, time: '08:00', webhook: 'not an address' }), /not a web address/);
  await assert.rejects(save({ enabled: true, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1' }), /copy the whole address/);
  await assert.rejects(save({ enabled: true, time: '8', webhook }), /type a time like 08:00/);
  await assert.rejects(save({ enabled: true, time: '08:00', skipDates: ['24.12.2026'], webhook }), /"24\.12\.2026" is not a date like 2026-12-24/);
  assert.deepEqual(n8n.created, [], 'nothing is saved before the values are right');

  const res = await save({ enabled: true, time: '07:30', skipDates: ['2026-12-24', ' 2026-05-01 ', '2026-12-24'], webhook });
  assert.deepEqual(res.message, { enabled: true, time: '07:30', skipDates: ['2026-05-01', '2026-12-24'], hasWebhook: true, syncFirst: false, skipSyncMinutes: 0 });
  assert.deepEqual(n8n.created, [{ name: 'Teams webhook', type: 'httpQueryAuth', data: { name: 'sig', value: 'S3cr3t-Sig_Value' } }]);
  assert.equal(read().message.webhookUrl, 'https://prod-01.example.com/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0');
  assert.deepEqual(read().credentials.teams, { id: 'c1', name: 'Teams webhook' });
  assert.ok(!readFileSync(configFile, 'utf8').includes('S3cr3t'), 'the signature is not in the mirror file');
  const shown = JSON.stringify(await call('GET /api/settings'));
  assert.ok(!shown.includes('S3cr3t') && !shown.includes('prod-01'), 'the board does not get the address');
  // a later save without an address keeps the webhook
  await save({ enabled: false, time: '09:00', skipDates: [] });
  assert.equal(n8n.created.length, 1);
  assert.equal((await call('GET /api/settings')).message.hasWebhook, true);
  await assert.rejects(save({ enabled: true, time: '09:00', syncFirst: true, skipSyncMinutes: 'soon' }), /whole number of minutes/);
  const synced = await save({ enabled: true, time: '09:00', skipDates: [], syncFirst: true, skipSyncMinutes: 30 });
  assert.deepEqual([synced.message.syncFirst, synced.message.skipSyncMinutes], [true, 30]);
});

test('the sync of the data: a cron expression, or manual only', async () => {
  const { call, read } = setup({ config: base, n8n: fakeN8n() });
  assert.equal((await call('GET /api/settings')).schedule, base.n8n.schedule);
  await assert.rejects(call('POST /api/settings', { schedule: 'every day' }), /cron expression of 5 parts/);
  await assert.rejects(call('POST /api/settings', { schedule: '* * * *' }), /cron expression of 5 parts/);
  assert.equal((await call('POST /api/settings', { schedule: ' */15 *  * * * ' })).schedule, '*/15 * * * *');
  assert.equal(read().n8n.schedule, '*/15 * * * *');
  assert.equal(read().n8n.webhookPath, base.n8n.webhookPath, 'the other n8n settings stay');
  await call('POST /api/settings', { schedule: 'manual' });
  assert.equal((await call('GET /api/settings')).schedule, 'manual');
});

test('"Send a test message" calls the message webhook of the deployed workflow', async () => {
  const seen = [];
  let status = 404;
  const n8n = fakeN8n({ credentials: [{ id: 'h1', name: 'HC', type: 'httpHeaderAuth' }] });
  const { call } = setup({ config: { ...base, credentials: { ...base.credentials, honeycomb: { id: 'h1', name: 'HC' } }, honeycomb: { ...HC_SHARED, slos: { tags: [], nameContains: [] }, queries: [] }, page: { ...base.page, widgets: [{ id: 'a1', kind: 'hc-slos', settings: {} }] } }, n8n,
    fetchImpl: async (url, init) => { seen.push(`${init?.method ?? 'GET'} ${url}`); return String(url).endsWith('/message') ? { ok: status < 400, status, text: async () => '' } : { ok: true, status: 200 }; } });
  await assert.rejects(call('POST /api/message/send'), /Turn the morning message on/);
  const saved = await call('POST /api/settings', { message: { enabled: true, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1&sig=abc' } });
  assert.equal(saved.deploy.ok, true, 'the message nodes need a deploy');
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
  assert.deepEqual(await call('POST /api/link', { kind: 'incidents', link: ' https://demo.atlassian.net/jira/servicedesk/projects/SD/queues/custom/42/SD-7 ' }),
    { message: 'Filled the site, the service desk and the queue ID.', values: { jiraUrl: 'https://demo.atlassian.net' }, row: { key: 'queues', values: { serviceDesk: 'SD', queueId: 42 } } });
  const repo = await call('POST /api/link', { kind: 'prs', link: 'https://dev.azure.com/demo-org/Demo%20Project/_git/app-android?version=GBmain' });
  assert.deepEqual(repo.row, { key: 'repos', values: { org: 'demo-org', project: 'Demo Project', repo: 'app-android', label: 'app-android' } });
  await assert.rejects(call('POST /api/link', { kind: 'hc-slos', link: 'https://example.com/x' }), /nothing for this integration. Use an address like https:\/\/ui\.eu1\.honeycomb\.io/);
  await assert.rejects(call('POST /api/link', { kind: 'prs', link: 'not a link' }), /not a web address/);
  assert.equal(read().prs, undefined, 'a link saves nothing');
});

// ---- The tabs: one tab is one project; they save at once ----------------------------------------------------------------
const hcCredentials = { ...base.credentials, honeycomb: { id: 'h1', name: 'HC' } };
const hcN8n = () => fakeN8n({ credentials: [{ id: 'h1', name: 'HC', type: 'httpHeaderAuth' }] });

test('tabs: a config without tabs shows one tab; add, rename and order save at once and check the name', async () => {
  const { call, read, app } = setup({ config: { ...base, page: { ...base.page, tabs: undefined, widgets: [] } } });
  assert.deepEqual((await call('GET /api/tabs')).tabs, [{ id: 'main', name: 'My board', widgets: 0 }]);
  const a = (await call('POST /api/tabs', { name: '  Alpha ' })).tab;
  assert.deepEqual([a.name, /^t[0-9a-f]{8}$/.test(a.id)], ['Alpha', true]);
  const b = (await call('POST /api/tabs', { name: 'Beta' })).tab;
  assert.deepEqual(read().page.tabs.map((t) => t.name), ['My board', 'Alpha', 'Beta'], 'saved in the file, at the end');
  for (const name of ['', '   ', 'x'.repeat(41), 'alpha', ' BETA ', 'my board']) await assert.rejects(call('POST /api/tabs', { name }), (e) => e.status === 400, JSON.stringify(name));
  assert.equal(read().page.tabs.length, 3, 'a refused name saves nothing');
  // rename: the own name may change its case; another tab's name may not be taken
  assert.equal((await call(`PUT /api/tabs/${a.id}`, { name: 'ALPHA' })).tab.name, 'ALPHA');
  await assert.rejects(call(`PUT /api/tabs/${a.id}`, { name: 'beta' }), (e) => e.status === 400);
  await assert.rejects(call('PUT /api/tabs/nope', { name: 'X' }), (e) => e.status === 404);
  // order: a permutation of all the ids
  const ids = read().page.tabs.map((t) => t.id);
  assert.deepEqual((await call('PUT /api/tabs/order', { ids: [b.id, 'main', a.id] })).tabs.map((t) => t.id), [b.id, 'main', a.id]);
  assert.deepEqual(read().page.tabs.map((t) => t.id), [b.id, 'main', a.id]);
  for (const bad of [[], ['main'], ['main', a.id, a.id], ['main', a.id, 'nope'], [...ids, 'extra'], 'main', null]) await assert.rejects(call('PUT /api/tabs/order', { ids: bad }), (e) => e.status === 400, JSON.stringify(bad));
  // the route /api/tabs/order is not the route of a tab with the id "order"
  assert.ok(app.findRoute('PUT', '/api/tabs/order') !== app.findRoute('PUT', '/api/tabs/other'));
  assert.equal(JSON.stringify(read()).includes('undefined'), false);
});

test('tabs: a new widget goes to the given tab, or the first one; an edit keeps its tab; an unknown tab is refused', async () => {
  const n8n = hcN8n();
  const { call, read } = setup({ config: { ...base, credentials: hcCredentials, page: { ...base.page, widgets: [] } }, n8n });
  const second = (await call('POST /api/tabs', { name: 'Second' })).tab;
  const body = { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'keep' } };
  const a = (await call('POST /api/widgets', body)).widget;
  const b = (await call('POST /api/widgets', { ...body, tab: second.id })).widget;
  assert.deepEqual([a.tab, b.tab], ['main', second.id]);
  await assert.rejects(call('POST /api/widgets', { ...body, tab: 'nope' }), (e) => e.status === 400 && /tab/i.test(e.message));
  assert.equal((await call(`PUT /api/widgets/${b.id}`, body)).widget.tab, second.id, 'an edit without a tab keeps the tab');
  assert.equal((await call(`PUT /api/widgets/${b.id}`, { ...body, tab: 'main' })).widget.tab, 'main', 'a valid new tab moves it');
  await assert.rejects(call(`PUT /api/widgets/${b.id}`, { ...body, tab: 'nope' }), (e) => e.status === 400);
  assert.deepEqual((await call('GET /api/widgets')).widgets.map((w) => w.tab), ['main', 'main']);
  assert.deepEqual((await call('GET /api/tabs')).tabs.map((t) => [t.id, t.widgets]), [['main', 2], [second.id, 0]]);
});

test('tabs: Delete removes the tab and its widgets and deploys when the workflow changes; the last tab is refused', async () => {
  const n8n = hcN8n();
  const { call, read } = setup({ config: { ...base, credentials: hcCredentials, page: { ...base.page, widgets: [] } }, n8n });
  const second = (await call('POST /api/tabs', { name: 'Second' })).tab;
  const body = { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'keep' } };
  await call('POST /api/widgets', { ...body, tab: second.id });
  const calls = n8n.calls.length;
  const out = await call(`DELETE /api/tabs/${second.id}`);
  assert.equal(out.ok, true);
  assert.deepEqual(read().page.tabs.map((t) => t.id), ['main']);
  assert.deepEqual(read().page.widgets, [], 'the widgets of the tab are gone');
  assert.deepEqual(read().page.panels, [], 'so is the integration that only they used');
  assert.ok(out.deploy, 'the workflow changed: deployed');
  assert.ok(n8n.calls.length > calls);
  await assert.rejects(call('DELETE /api/tabs/main'), (e) => e.status === 400 && /last tab/.test(e.message));
  await assert.rejects(call('DELETE /api/tabs/nope'), (e) => e.status === 404);
  assert.equal(read().page.tabs.length, 1);
  // a tab without widgets: nothing changes in the workflow, so no deploy
  const empty = (await call('POST /api/tabs', { name: 'Empty' })).tab;
  assert.equal((await call(`DELETE /api/tabs/${empty.id}`)).deploy, null);
});

test('tabs: the tab routes work through the request handler (the board proxies /api/setup/tabs/*)', async () => {
  const { app, read } = setup({ config: { ...base, page: { ...base.page, widgets: [] } } });
  assert.ok(app.findRoute('GET', '/api/tabs') && app.findRoute('POST', '/api/tabs') && app.findRoute('PUT', '/api/tabs/order'));
  assert.ok(app.findRoute('PUT', '/api/tabs/t1') && app.findRoute('DELETE', '/api/tabs/t1'));
  assert.equal(app.findRoute('DELETE', '/api/tabs'), null);
  assert.equal(read().page.tabs[0].id, 'main');
});

// ---- More than one connection: one for each owner (GitHub) ----
const GH_ROWS = { repos: [{ owner: 'octo-org', repo: 'demo-repo' }], limits: {} };

test('connections: add one for each owner; the token goes only into a new n8n credential', async () => {
  const n8n = fakeN8n();
  const { call, read, configFile } = setup({ config: base, n8n });
  const first = await call('POST /api/connections/github', { owner: 'octo-org', input: { token: 'github_pat_SECRET1' } });
  assert.deepEqual(first.connections, [{ owner: 'octo-org', name: 'GitHub · octo-org', inN8n: true }]);
  await call('POST /api/connections/github', { owner: 'acme', name: 'Acme token', input: { token: 'github_pat_SECRET2' } });
  assert.deepEqual(n8n.created.map((c) => [c.type, c.name, c.data.accessToken, c.data.server]), [
    ['githubApi', 'GitHub · octo-org', 'github_pat_SECRET1', 'https://api.github.com'], ['githubApi', 'Acme token', 'github_pat_SECRET2', 'https://api.github.com']]);
  assert.deepEqual(read().credentials.github, [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'c1' }, { owner: 'acme', name: 'Acme token', id: 'c2' }]);
  assert.ok(!readFileSync(configFile, 'utf8').includes('SECRET'), 'no token in the mirror file');
  assert.ok(!JSON.stringify(await call('GET /api/connections/github')).includes('SECRET'));
  // the same owner again replaces its connection
  await call('POST /api/connections/github', { owner: 'acme', input: { token: 'github_pat_SECRET3' } });
  assert.deepEqual(read().credentials.github.map((c) => c.owner), ['octo-org', 'acme']);
  await assert.rejects(call('POST /api/connections/github', { owner: 'a b', input: { token: 'x' } }), /Owner/);
  await assert.rejects(call('POST /api/connections/github', { owner: 'x', input: {} }), /Fine-grained token: an answer is necessary/);
  await assert.rejects(call('POST /api/connections/prs', { owner: 'x' }), /one connection only/);
});

test('connections: remove one only from the config; the n8n credential stays, and the answer says so', async () => {
  const n8n = fakeN8n({ credentials: [{ id: 'g1', name: 'GitHub · octo-org', type: 'githubApi' }, { id: 'g2', name: 'GitHub · acme', type: 'githubApi' }] });
  const { call, read } = setup({ config: { ...base, credentials: { ...base.credentials, github: [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'g1' }, { owner: 'acme', name: 'GitHub · acme', id: 'g2' }] } }, n8n });
  const res = await call('DELETE /api/connections/github/acme');
  assert.match(res.note, /"GitHub · acme" stays in n8n/);
  assert.deepEqual(res.connections.map((c) => c.owner), ['octo-org']);
  assert.deepEqual(read().credentials.github.map((c) => c.owner), ['octo-org']);
  assert.equal(n8n.credentials.length, 2, 'n8n keeps both credentials');
  await assert.rejects(call('DELETE /api/connections/github/acme'), /does not exist any more/);
});

test('connections: the kind detail lists them; a widget needs a connection for each owner of its rows', async () => {
  const github = [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'g1' }];
  const n8n = fakeN8n({ credentials: [{ id: 'g1', name: 'GitHub · octo-org', type: 'githubApi' }] });
  const { call, read } = setup({ config: { ...base, credentials: { ...base.credentials, github } }, n8n });
  const detail = await call('GET /api/kinds/gh-prs');
  assert.deepEqual([detail.connection.multiple, detail.connection.by, detail.connection.set], [true, 'owner', true]);
  assert.deepEqual(detail.connection.connections, [{ owner: 'octo-org', name: 'GitHub · octo-org', inN8n: true }]);
  assert.equal((await call('GET /api/kinds')).kinds.find((k) => k.kind === 'gh-prs').connected, true);
  await assert.rejects(call('POST /api/widgets', { kind: 'gh-prs', settings: { repos: [{ owner: 'other-org', repo: 'x' }], limits: {} } }), /No GitHub connection for other-org/);
  const saved = await call('POST /api/widgets', { kind: 'gh-prs', settings: GH_ROWS });
  assert.equal(saved.ok, true);
  assert.deepEqual(read().github.repos, GH_ROWS.repos, 'the list of the widget is in the integration section');
  assert.deepEqual(read().credentials.github, github, 'saving a widget keeps the connections');
  // without any connection: connect first
  const none = setup({ config: base, n8n: fakeN8n() });
  await assert.rejects(none.call('POST /api/widgets', { kind: 'gh-prs', settings: GH_ROWS }), /Connect GitHub first/);
});

test('connections: a connection whose n8n credential is gone does not count; the deploy names it and the owner without a connection', async () => {
  const github = [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'gone' }];
  const widgets = [{ id: 'w1', kind: 'gh-prs', settings: GH_ROWS }];
  const n8n = fakeN8n({ credentials: [{ id: 'db1', name: 'DB', type: 'postgres' }] });
  const { call } = setup({ config: { ...base, credentials: { ...base.credentials, github }, page: { ...base.page, widgets } }, n8n });
  assert.equal((await call('GET /api/kinds/gh-prs')).connection.set, false);
  const { deploy } = await call('POST /api/settings', { schedule: '*/20 * * * *' });
  assert.equal(deploy.ok, false);
  assert.match(deploy.error, /GitHub \(pull requests and Actions\): no n8n credential yet/);
  assert.match(deploy.error, /the n8n credential "GitHub · octo-org" of octo-org does not exist any more/);
});

test('the mirror file: each save writes it, and the commit check finds a personal value in it', async () => {
  const { personalValues } = await import('../scripts/check-staged.mjs');
  const { call, configFile } = setup({ config: base });
  await call('POST /api/tabs', { name: 'Work' });
  const mirror = JSON.parse(readFileSync(configFile, 'utf8'));
  assert.ok(mirror.page.tabs.some((t) => t.name === 'Work'), 'the mirror is the saved config');
  const withValue = { ...mirror, azure: { org: 'contoso-private' } };
  assert.ok(personalValues(withValue, exampleConfig).some(([, v]) => v === 'contoso-private'));
});

// ---- The user of a request (plan step 2.3) ---------------------------------------------------------------------------
test('X-User-Id: needed after the token check; each user has their own store; a user other than local gets no n8n work', async () => {
  const n8n = fakeN8n();
  const { storeFor, stores } = createFakeStores({ configs: { local: base } });
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  const envFile = join(dir, '.env');
  writeFileSync(envFile, 'N8N_URL=http://n8n.test\nN8N_API_KEY=good-key\n');
  const fetched = [];
  const app = createSetupApp({ store: storeFor('local'), storeFor, envFile, env: { SETUP_TOKEN: 'test-token' }, makeApi: n8n.makeApi, fetchImpl: async (url) => { fetched.push(url); return { ok: true, status: 200 }; }, wait: 0, httpGet: async () => { throw new Error('no network in tests'); } });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  after(() => server.close());
  const call = (method, path, { user, token = 'test-token', body } = {}) => new Promise((resolve, reject) => {
    const headers = { ...(token ? { 'x-setup-token': token } : {}), ...(user ? { 'x-user-id': user } : {}) };
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) })); });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

  // the token comes first; then the user id must be there and well formed
  assert.equal((await call('GET', '/api/widgets', { token: null })).status, 403);
  assert.equal((await call('GET', '/api/widgets', { token: 'wrong', user: 'local' })).status, 403);
  for (const user of [undefined, '', 'Local', 'a b', '../x', 'x'.repeat(65)]) assert.equal((await call('GET', '/api/widgets', { user })).status, 400, `user id ${JSON.stringify(user)}`);

  // the user `local` works as before: it has its own config and the n8n work
  assert.deepEqual((await call('GET', '/api/widgets', { user: 'local' })).json, { widgets: [] });
  const calls = n8n.calls.length;

  // another user: the widget and the tab are saved in their store, and n8n is not asked
  const widget = await call('POST', '/api/widgets', { user: 'demo2', body: { kind: 'hc-slos', title: 'Mine', settings: {}, shared: HC_SHARED } });
  assert.equal(widget.status, 200);
  assert.deepEqual([widget.json.deploy.ok, widget.json.deploy.skipped, widget.json.deploy.note], [false, true, 'The sync for your account comes in a later version.']);
  assert.equal(stores.get('demo2').state.config.page.widgets[0].title, 'Mine');
  assert.deepEqual(stores.get('local').state.config.page.widgets, [], 'the widget of demo2 is not in the store of local');
  assert.equal((await call('POST', '/api/tabs', { user: 'demo2', body: { name: 'Second' } })).status, 200);
  assert.equal((await call('GET', '/api/kinds', { user: 'demo2' })).status, 200);
  assert.equal((await call('GET', '/api/kinds/hc-slos', { user: 'demo2' })).json.connection.existing.length, 0, 'the credential list stays hidden');
  assert.equal((await call('GET', '/api/settings', { user: 'demo2' })).status, 200);
  assert.deepEqual((await call('GET', '/api/widgets', { user: 'local' })).json, { widgets: [] });
  assert.equal((await call('GET', '/api/widgets', { user: 'demo2' })).json.widgets.length, 1);
  assert.equal((await call('DELETE', `/api/widgets/${widget.json.widget.id}`, { user: 'demo2' })).json.deploy.skipped, true);

  // what needs n8n answers 409 with the reason, and saves nothing
  const note = /comes in a later version/;
  for (const [method, path, body] of [
    ['POST', '/api/widgets', { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: HC_SECRET }],
    ['POST', '/api/widgets', { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'existing', id: 'c1' } }],
    ['POST', '/api/connections/github', { owner: 'octo-org', input: { token: 'x' } }],
    ['POST', '/api/lookup', { kind: 'prs', saved: true }],
    ['POST', '/api/message/send', {}],
    ['POST', '/api/settings', { message: { enabled: false, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1&sig=abc' } }],
  ]) {
    const res = await call(method, path, { user: 'demo2', body });
    assert.equal(res.status, 409, `${method} ${path}`);
    assert.match(res.json.error, note);
  }
  assert.equal(stores.get('demo2').state.config.page.widgets.length, 0, 'a refused request saved no widget');
  assert.equal(n8n.calls.length, calls, 'no call to n8n for demo2');
  assert.deepEqual([n8n.created, fetched], [[], []], 'no credential and no webhook call');
});
