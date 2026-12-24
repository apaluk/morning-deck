import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSetupApp, startSetupApi, fieldProblems } from '../scripts/setup-ui.mjs';
import { PANELS } from '../scripts/panels.mjs';
import { ROOT, exampleConfig } from './harness.mjs';
import { createFakeStore, createFakeStores } from './fake-store.mjs';
import { createFakeEngine } from './fake-engine.mjs';

function setup({ config = null, engine = createFakeEngine(), env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  const configFile = join(dir, 'config.json');
  const envFile = join(dir, '.env');
  writeFileSync(envFile, '');
  // The mirror file: the store writes it after each save, like the local mode of the real store
  const store = createFakeStore({ config, mirrorFile: configFile });
  const app = createSetupApp({ store, envFile, env: { SETUP_TOKEN: 'test-token', ...env }, engine, httpGet: async () => { throw new Error('no network in tests'); } });
  const read = () => store.state.config;
  const call = (route, body) => {
    const [method, path] = route.split(' ');
    const fn = app.findRoute(method, path);
    if (!fn) throw new Error(`no route ${route}`);
    return fn(body ?? {});
  };
  return { app, engine, store, configFile, envFile, read, call };
}
const cred = (id, name, key, type) => ({ id, name, key, type });
const hcCred = cred('h1', 'HC', 'honeycomb', 'httpHeaderAuth');
const patCred = cred('p1', 'My PAT', 'azureDevOps', 'httpBasicAuth');
const base = { schedule: exampleConfig.schedule, credentials: {}, page: { ...exampleConfig.page, widgets: [] } };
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
  const engine = createFakeEngine({ credentials: [hcCred] });
  const { call } = setup({ config: { ...base, credentials: { ...base.credentials, honeycomb: { id: 'h1', name: 'HC' } }, page: { ...base.page, widgets: [{ id: 'a1', kind: 'hc-slos', settings: {} }] } }, engine });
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

test('add a widget with a new connection: the token goes only to the sync service, and the data is synced', async () => {
  const { call, engine, read, store, configFile } = setup({ config: base });
  const res = await call('POST /api/widgets', { kind: 'hc-slos', title: ' Prod SLOs ', settings: {}, shared: HC_SHARED, credential: HC_SECRET, timezone: 'Europe/Prague' });
  assert.equal(res.ok, true);
  assert.equal(res.widget.title, 'Prod SLOs');
  assert.match(res.widget.id, /^w[0-9a-f]{8}$/);
  assert.deepEqual(res.sync, { ok: true });
  assert.deepEqual(engine.created, [{ name: 'Honeycomb MCP', type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'Bearer hcxmk_id:top-secret' } }]);
  assert.deepEqual(engine.calls, ['refresh local'], 'no deploy: a sync of the user');
  const config = read();
  assert.deepEqual(config.credentials.honeycomb, { id: 'c1', name: 'Honeycomb MCP' });
  assert.equal(config.honeycomb.environment, 'prod');
  assert.equal(config.timezone, 'Europe/Prague', 'the zone of the browser');
  assert.deepEqual(config.page.panels, ['honeycomb'], 'the integration is on because a widget uses it');
  assert.equal(config.page.widgets[0].id, res.widget.id);
  assert.ok(!JSON.stringify(store.state).includes('top-secret'), 'no token in the store');
  assert.ok(!readFileSync(configFile, 'utf8').includes('top-secret'), 'no token in the mirror file');
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), config, 'the mirror file is the saved config');
  assert.equal(store.state.history.length, 1, 'each save is in the history');
  for (const out of [await call('GET /api/widgets'), await call('GET /api/kinds'), await call('GET /api/kinds/hc-slos'), res]) assert.ok(!JSON.stringify(out).includes('top-secret'));
  assert.equal((await call('GET /api/kinds/hc-slos')).connection.set, true);
});

test('edit a widget: the email of a saved connection shows and changes, and the token stays (issue #40)', async () => {
  const saved = { ...cred('j1', 'Jira', 'jira', 'jiraSoftwareCloudApi'), data: { email: 'old@demo.example', apiToken: 'top-secret' } };
  const engine = createFakeEngine({ credentials: [saved], items: () => [{ displayName: 'Demo' }] });
  const { call, read } = setup({ config: { ...base, credentials: { ...base.credentials, jira: { id: 'j1', name: 'Jira' } } }, engine });
  const { jiraUrl, storyPointsField, sprintField } = exampleConfig.sprint;
  const body = { kind: 'sprint', settings: { boards: [{ project: 'ABC' }] }, shared: { jiraUrl, storyPointsField, sprintField } };
  const { widget } = await call('POST /api/widgets', { ...body, credential: { mode: 'keep' } });

  const { connection } = await call('GET /api/kinds/sprint');
  assert.deepEqual(connection.values, { email: 'old@demo.example' });
  assert.equal(connection.usedBy.length, 1, 'Incidents uses the same connection');
  assert.equal((await call('GET /api/kinds/hc-slos')).connection.values, null);

  engine.calls.length = 0;
  const save = (credential) => call(`PUT /api/widgets/${widget.id}`, { ...body, credential });
  const res = await save({ mode: 'keep', input: { email: ' new@demo.example ' } });
  assert.deepEqual(engine.calls, ['update local j1', 'refresh local'], 'the config is the same, but the data is synced');
  assert.deepEqual(engine.rows[0].data, { email: 'new@demo.example', apiToken: 'top-secret' });
  assert.deepEqual(read().credentials.jira, { id: 'j1', name: 'Jira' });
  assert.ok(!JSON.stringify([res, connection, read()]).includes('top-secret'));

  await assert.rejects(save({ mode: 'keep', input: { email: ' ' } }), (e) => e.status === 400 && /email: an answer is necessary/.test(e.message));
  engine.calls.length = 0;
  await save({ mode: 'keep' });
  assert.deepEqual(engine.calls, [], 'no change: no update and no sync');
});

test('lookup with a saved Jira connection reads the whole lists, not only the first item', async () => {
  const saved = { ...cred('j1', 'Jira', 'jira', 'jiraSoftwareCloudApi'), data: { email: 'me@demo.example', apiToken: 'top-secret' } };
  const fields = [
    { id: 'summary', name: 'Summary' },
    { id: 'customfield_1', name: 'Story Points' },
    { id: 'customfield_2', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
    { id: 'customfield_3', name: 'Time to resolution', schema: { custom: 'com.atlassian.servicedesk:sd-sla-field' } },
  ];
  // As the sync service: a list gives its elements, an object gives one item
  const items = (_user, { url }) => (url.endsWith('/field') ? fields : url.endsWith('/components') ? [{ name: 'App' }, { name: 'Web' }] : url.endsWith('/myself') ? [{ displayName: 'Demo' }] : [{ values: [] }]);
  const { call } = setup({ config: { ...base, credentials: { ...base.credentials, jira: { id: 'j1', name: 'Jira' } } }, engine: createFakeEngine({ credentials: [saved], items }) });
  const jiraUrl = 'https://demo.atlassian.net';
  const sprint = await call('POST /api/lookup', { kind: 'sprint', values: { jiraUrl, boards: [{ project: 'ABC' }] }, saved: true });
  assert.deepEqual(sprint.values, { storyPointsField: 'customfield_1', sprintField: 'customfield_2' });
  assert.deepEqual(sprint.options['boards.components'].map((o) => o.value), ['App', 'Web']);
  const incidents = await call('POST /api/lookup', { kind: 'incidents', values: { jiraUrl, queues: [] }, saved: true });
  assert.deepEqual(incidents.values, { slaField: 'customfield_3' });
});

test('add a widget: wrong values and a missing token field are refused, and nothing is written', async () => {
  const { call, engine, read } = setup({ config: base });
  await assert.rejects(call('POST /api/widgets', { kind: 'hc-slos', settings: {}, shared: { ...HC_SHARED, environment: '' }, credential: HC_SECRET }), /Environment slug: an answer is necessary/);
  await assert.rejects(call('POST /api/widgets', { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'new', input: { keyId: 'x' } } }), /Key secret: an answer is necessary/);
  await assert.rejects(call('POST /api/widgets', { kind: 'hc-slos', settings: {}, shared: HC_SHARED }), /Connect .* first/);
  await assert.rejects(call('POST /api/widgets', { kind: 'pipelines', settings: { definitions: [] } }), /Choose at least one/);
  await assert.rejects(call('POST /api/widgets', { kind: 'nope', settings: {} }), /Unknown widget kind/);
  assert.equal(engine.created.length, 0);
  assert.deepEqual(read().page.widgets, []);
});

test('two widgets of one kind with their own rows and limits; a change of limits needs no sync, a change of rows does', async () => {
  const engine = createFakeEngine({ credentials: [patCred] });
  const { call, read } = setup({ config: base, engine });
  const row = (id) => ({ org: 'demo-org', project: 'Demo', definitionId: id, label: `Pipeline ${id}` });
  const first = await call('POST /api/widgets', { kind: 'pipelines', title: 'Mobile', settings: { definitions: [row(1)], limits: { failWarn: 0.2, failBad: 0.4 } }, credential: { mode: 'existing', id: 'p1' } });
  assert.equal(first.sync.ok, true);
  const syncs = () => engine.calls.filter((c) => c.startsWith('refresh')).length;
  const second = await call('POST /api/widgets', { kind: 'pipelines', title: 'Backend', settings: { definitions: [row(2)] } });
  assert.notEqual(first.widget.id, second.widget.id);
  const saved = read();
  assert.deepEqual(saved.pipelines.definitions.map((d) => d.definitionId), [1, 2], 'the integration holds the union of the rows');
  assert.equal(saved.page.widgets[0].settings.limits.failWarn, 0.2, 'each widget keeps its own limits');
  assert.equal(saved.page.widgets[1].settings.limits.failWarn, 0.1, 'the default for the new widget');
  assert.equal(syncs(), 2, 'a new row changes what the sync fetches');
  const edited = await call('PUT /api/widgets/' + first.widget.id, { settings: { definitions: [row(1)], limits: { failWarn: 0.3, failBad: 0.5 } }, title: 'Mobile' });
  assert.equal(edited.sync, null, 'the limits are only in the board: no sync');
  assert.equal(syncs(), 2);
  assert.equal(read().page.widgets[0].settings.limits.failWarn, 0.3);
  await call('PUT /api/widgets/' + second.widget.id, { settings: { definitions: [row(2), row(3)] } });
  assert.equal(syncs(), 3);
  await assert.rejects(call('PUT /api/widgets/wnone', { settings: {} }), /does not exist/);
});

test('delete a widget: the rows that only it used go away; the last widget of an integration turns the integration off', async () => {
  const engine = createFakeEngine({ credentials: [patCred] });
  const { call, read } = setup({ config: base, engine });
  const row = (id) => ({ org: 'demo-org', project: 'Demo', definitionId: id, label: `Pipeline ${id}` });
  const a = await call('POST /api/widgets', { kind: 'pipelines', settings: { definitions: [row(1)] }, credential: { mode: 'existing', id: 'p1' } });
  const b = await call('POST /api/widgets', { kind: 'pipelines', settings: { definitions: [row(2)] } });
  await call('DELETE /api/widgets/' + a.widget.id);
  assert.deepEqual(read().pipelines.definitions.map((d) => d.definitionId), [2]);
  const last = await call('DELETE /api/widgets/' + b.widget.id);
  assert.equal(last.sync.ok, true);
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
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  writeFileSync(join(dir, '.env'), '');
  const seen = [];
  const store = createFakeStore();
  const app = createSetupApp({
    store, envFile: join(dir, '.env'), env: { SETUP_TOKEN: 't' }, engine: createFakeEngine(),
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
  writeFileSync(join(dir, '.env'), '');
  const { server, url, token } = await startSetupApi({ env: { SETUP_TOKEN: 'abc' }, store: createFakeStore(), envFile: join(dir, '.env') });
  try {
    assert.equal(token, 'abc');
    const res = await fetch(`${url}/api/ping`, { headers: { 'X-Setup-Token': token, 'X-User-Id': 'local' } });
    assert.deepEqual(await res.json(), { ok: true });
  } finally { server.close(); }
});

test('the morning message: the signature of the webhook address goes only to the sync service', async () => {
  const { call, read, engine, configFile } = setup({ config: base });
  const save = (message) => call('POST /api/settings', { message });
  assert.deepEqual((await call('GET /api/settings')).message, { enabled: false, time: '08:00', skipDates: [], hasWebhook: false, syncFirst: false, skipSyncMinutes: 0 });
  const webhook = 'https://prod-01.example.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=S3cr3t-Sig_Value';
  await assert.rejects(save({ enabled: true, time: '08:00', skipDates: [] }), /paste the address of your Teams workflow first/);
  await assert.rejects(save({ enabled: true, time: '08:00', webhook: 'not an address' }), /not a web address/);
  await assert.rejects(save({ enabled: true, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1' }), /copy the whole address/);
  await assert.rejects(save({ enabled: true, time: '8', webhook }), /type a time like 08:00/);
  await assert.rejects(save({ enabled: true, time: '08:00', skipDates: ['24.12.2026'], webhook }), /"24\.12\.2026" is not a date like 2026-12-24/);
  assert.deepEqual(engine.created, [], 'nothing is saved before the values are right');

  const res = await save({ enabled: true, time: '07:30', skipDates: ['2026-12-24', ' 2026-05-01 ', '2026-12-24'], webhook });
  assert.deepEqual(res.message, { enabled: true, time: '07:30', skipDates: ['2026-05-01', '2026-12-24'], hasWebhook: true, syncFirst: false, skipSyncMinutes: 0 });
  assert.deepEqual(engine.created, [{ name: 'Teams webhook', type: 'httpQueryAuth', data: { name: 'sig', value: 'S3cr3t-Sig_Value' } }]);
  assert.equal(read().message.webhookUrl, 'https://prod-01.example.com/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0');
  assert.deepEqual(read().credentials.teams, { id: 'c1', name: 'Teams webhook' });
  assert.ok(!readFileSync(configFile, 'utf8').includes('S3cr3t'), 'the signature is not in the mirror file');
  const shown = JSON.stringify(await call('GET /api/settings'));
  assert.ok(!shown.includes('S3cr3t') && !shown.includes('prod-01'), 'the board does not get the address');
  // a later save without an address keeps the webhook
  await save({ enabled: false, time: '09:00', skipDates: [] });
  assert.equal(engine.created.length, 1);
  assert.equal((await call('GET /api/settings')).message.hasWebhook, true);
  await assert.rejects(save({ enabled: true, time: '09:00', syncFirst: true, skipSyncMinutes: 'soon' }), /whole number of minutes/);
  const synced = await save({ enabled: true, time: '09:00', skipDates: [], syncFirst: true, skipSyncMinutes: 30 });
  assert.deepEqual([synced.message.syncFirst, synced.message.skipSyncMinutes], [true, 30]);
});

test('the sync of the data: a cron expression, or manual only', async () => {
  const { call, read } = setup({ config: base });
  assert.equal((await call('GET /api/settings')).schedule, base.schedule);
  assert.match((await call('GET /api/settings')).cron, /^\d{1,2} \* \* \* \*$/, 'the hourly sync has a minute of its own');
  await assert.rejects(call('POST /api/settings', { schedule: 'every day' }), /cron expression of 5 parts/);
  await assert.rejects(call('POST /api/settings', { schedule: '* * * *' }), /cron expression of 5 parts/);
  assert.equal((await call('POST /api/settings', { schedule: ' */15 *  * * * ' })).schedule, '*/15 * * * *');
  assert.equal(read().schedule, '*/15 * * * *');
  await call('POST /api/settings', { schedule: 'manual' });
  assert.equal((await call('GET /api/settings')).schedule, 'manual');
  assert.equal((await call('GET /api/settings')).cron, null);
});

test('the time zone: a real one is saved', async () => {
  const { call, read } = setup({ config: base });
  assert.equal((await call('GET /api/settings')).timezone, null);
  await assert.rejects(call('POST /api/settings', { timezone: 'Nowhere/City' }), /Time zone/);
  assert.equal((await call('POST /api/settings', { timezone: 'Asia/Tokyo' })).timezone, 'Asia/Tokyo');
  assert.equal(read().timezone, 'Asia/Tokyo');
});

test('"Send a test message" asks the sync service', async () => {
  const engine = createFakeEngine({ credentials: [hcCred] });
  const { call } = setup({ config: base, engine });
  await assert.rejects(call('POST /api/message/send'), /Turn the morning message on/);
  await call('POST /api/settings', { message: { enabled: true, time: '08:00', webhook: 'https://prod-01.example.com/invoke?api-version=1&sig=abc' } });
  assert.deepEqual(await call('POST /api/message/send'), { ok: true });
  assert.ok(engine.calls.includes('message local'));
  engine.message = { ok: false, error: '401 - "no"' };
  await assert.rejects(call('POST /api/message/send'), (e) => e.status === 502 && /The message was not sent .*Teams did not accept/.test(e.message));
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
const hcEngine = () => createFakeEngine({ credentials: [hcCred] });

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
  const engine = hcEngine();
  const { call, read } = setup({ config: { ...base, credentials: hcCredentials, page: { ...base.page, widgets: [] } }, engine });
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

test('tabs: Delete removes the tab and its widgets and syncs when the fetch changes; the last tab is refused', async () => {
  const engine = hcEngine();
  const { call, read } = setup({ config: { ...base, credentials: hcCredentials, page: { ...base.page, widgets: [] } }, engine });
  const second = (await call('POST /api/tabs', { name: 'Second' })).tab;
  const body = { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'keep' } };
  await call('POST /api/widgets', { ...body, tab: second.id });
  const calls = engine.calls.length;
  const out = await call(`DELETE /api/tabs/${second.id}`);
  assert.equal(out.ok, true);
  assert.deepEqual(read().page.tabs.map((t) => t.id), ['main']);
  assert.deepEqual(read().page.widgets, [], 'the widgets of the tab are gone');
  assert.deepEqual(read().page.panels, [], 'so is the integration that only they used');
  assert.ok(out.sync, 'the fetch changed: synced');
  assert.ok(engine.calls.length > calls);
  await assert.rejects(call('DELETE /api/tabs/main'), (e) => e.status === 400 && /last tab/.test(e.message));
  await assert.rejects(call('DELETE /api/tabs/nope'), (e) => e.status === 404);
  assert.equal(read().page.tabs.length, 1);
  // a tab without widgets: nothing changes in what is fetched, so no sync
  const empty = (await call('POST /api/tabs', { name: 'Empty' })).tab;
  assert.equal((await call(`DELETE /api/tabs/${empty.id}`)).sync, null);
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

test('connections: add one for each owner; the token goes only into a new saved token', async () => {
  const { call, read, engine, configFile } = setup({ config: base });
  const first = await call('POST /api/connections/github', { owner: 'octo-org', input: { token: 'github_pat_SECRET1' } });
  assert.deepEqual(first.connections, [{ owner: 'octo-org', name: 'GitHub · octo-org', saved: true }]);
  await call('POST /api/connections/github', { owner: 'acme', name: 'Acme token', input: { token: 'github_pat_SECRET2' } });
  assert.deepEqual(engine.created.map((c) => [c.type, c.name, c.data.accessToken, c.data.server]), [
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

test('connections: remove one deletes its saved token', async () => {
  const engine = createFakeEngine({ credentials: [cred('g1', 'GitHub · octo-org', 'github', 'githubApi'), cred('g2', 'GitHub · acme', 'github', 'githubApi')] });
  const { call, read } = setup({ config: { ...base, credentials: { ...base.credentials, github: [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'g1' }, { owner: 'acme', name: 'GitHub · acme', id: 'g2' }] } }, engine });
  const res = await call('DELETE /api/connections/github/acme');
  assert.deepEqual(res.connections.map((c) => c.owner), ['octo-org']);
  assert.deepEqual(read().credentials.github.map((c) => c.owner), ['octo-org']);
  assert.deepEqual(engine.rows.map((r) => r.id), ['g1']);
  await assert.rejects(call('DELETE /api/connections/github/acme'), /does not exist any more/);
});

test('connections: the kind detail lists them; a widget needs a connection for each owner of its rows', async () => {
  const github = [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'g1' }];
  const engine = createFakeEngine({ credentials: [cred('g1', 'GitHub · octo-org', 'github', 'githubApi')] });
  const { call, read } = setup({ config: { ...base, credentials: { ...base.credentials, github } }, engine });
  const detail = await call('GET /api/kinds/gh-prs');
  assert.deepEqual([detail.connection.multiple, detail.connection.by, detail.connection.set], [true, 'owner', true]);
  assert.deepEqual(detail.connection.connections, [{ owner: 'octo-org', name: 'GitHub · octo-org', saved: true }]);
  assert.equal((await call('GET /api/kinds')).kinds.find((k) => k.kind === 'gh-prs').connected, true);
  await assert.rejects(call('POST /api/widgets', { kind: 'gh-prs', settings: { repos: [{ owner: 'other-org', repo: 'x' }], limits: {} } }), /No GitHub connection for other-org/);
  const saved = await call('POST /api/widgets', { kind: 'gh-prs', settings: GH_ROWS });
  assert.equal(saved.ok, true);
  assert.deepEqual(read().github.repos, GH_ROWS.repos, 'the list of the widget is in the integration section');
  assert.deepEqual(read().credentials.github, github, 'saving a widget keeps the connections');
  // without any connection: connect first
  const none = setup({ config: base });
  await assert.rejects(none.call('POST /api/widgets', { kind: 'gh-prs', settings: GH_ROWS }), /Connect GitHub first/);
});

test('connections: a connection whose saved token is gone does not count', async () => {
  const github = [{ owner: 'octo-org', name: 'GitHub · octo-org', id: 'gone' }];
  const widgets = [{ id: 'w1', kind: 'gh-prs', settings: GH_ROWS }];
  const { call } = setup({ config: { ...base, credentials: { ...base.credentials, github }, page: { ...base.page, widgets } } });
  const detail = await call('GET /api/kinds/gh-prs');
  assert.equal(detail.connection.set, false);
  assert.deepEqual(detail.connection.connections, [{ owner: 'octo-org', name: 'GitHub · octo-org', saved: false }]);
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
test('X-User-Id: needed after the token check; each user has their own store and connections', async () => {
  const engine = createFakeEngine({ credentials: [hcCred] });
  const { storeFor, stores } = createFakeStores({ configs: { local: base } });
  const dir = mkdtempSync(join(tmpdir(), 'md-setup-'));
  const envFile = join(dir, '.env');
  writeFileSync(envFile, '');
  const app = createSetupApp({ store: storeFor('local'), storeFor, envFile, env: { SETUP_TOKEN: 'test-token' }, engine, httpGet: async () => { throw new Error('no network in tests'); } });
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
  assert.deepEqual((await call('GET', '/api/widgets', { user: 'local' })).json, { widgets: [] });

  // another user: their own store and their own connections
  assert.equal((await call('GET', '/api/kinds/hc-slos', { user: 'demo2' })).json.connection.existing.length, 0, 'the connections of local stay hidden');
  const stolen = await call('POST', '/api/widgets', { user: 'demo2', body: { kind: 'hc-slos', settings: {}, shared: HC_SHARED, credential: { mode: 'existing', id: 'h1' } } });
  assert.equal(stolen.status, 404, 'the id of another user is not found');
  const widget = await call('POST', '/api/widgets', { user: 'demo2', body: { kind: 'hc-slos', title: 'Mine', settings: {}, shared: HC_SHARED, credential: HC_SECRET } });
  assert.equal(widget.status, 200);
  assert.deepEqual(widget.json.sync, { ok: true });
  assert.ok(engine.calls.includes('refresh demo2'));
  assert.equal(stores.get('demo2').state.config.page.widgets[0].title, 'Mine');
  assert.deepEqual(stores.get('local').state.config.page.widgets, [], 'the widget of demo2 is not in the store of local');
  assert.deepEqual(engine.rows.filter((r) => r.userId === 'demo2').map((r) => r.key), ['honeycomb']);
  assert.equal((await call('GET', '/api/settings', { user: 'demo2' })).status, 200);
});
