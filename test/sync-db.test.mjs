// The sync service against a throwaway Postgres with the demo data of user `local`: two users, the role board_sync with
// row security, the queue, the API through scripts/engine.mjs and the morning message.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { createSyncStore } from '../scripts/sync/store.mjs';
import { createRequester } from '../scripts/sync/request.mjs';
import { createWorker } from '../scripts/sync/worker.mjs';
import { createEngine } from '../scripts/engine.mjs';
import { syncCron } from '../scripts/sync/schedule.mjs';
import { exampleConfig } from './harness.mjs';
import { fakeService } from './fake-http.mjs';
import { available, startDemoDb, RO_PASSWORD, SYNC_PASSWORD } from './board-db.mjs';

let db;
after(() => db?.stop?.());

test('the sync of two users: each one writes only its own rows', { skip: !available && 'Docker is not available' }, async (t) => {
  db = await startDemoDb();
  if (!db.port) return t.skip(db.why);
  const client = (user, password) => {
    const sql = postgres({ host: '127.0.0.1', port: db.port, user, password, database: 'morning_deck', onnotice: () => {} });
    after(() => sql.end());
    return sql;
  };
  const sql = client('board_sync', SYNC_PASSWORD);
  const readSql = client('board_ro', RO_PASSWORD);
  const key = randomBytes(32).toString('hex');
  const store = createSyncStore({ sql, key });

  const jira = 'https://demo.atlassian.net';
  const config = (cred) => ({
    ...exampleConfig,
    credentials: { jira: cred, teams: undefined },
    incidents: { jiraUrl: jira, slaField: 'customfield_1', queues: [{ serviceDesk: 'SD', queueId: 1 }] },
    message: { enabled: true, time: '08:00', webhookUrl: 'https://teams.demo.example/hook' },
    timezone: 'UTC',
    page: { ...exampleConfig.page, panels: undefined, widgets: [{ id: 'w1', kind: 'incidents', settings: { queues: [{ serviceDesk: 'SD', queueId: 1 }] } }] },
  });
  db.sql("INSERT INTO app_user (id, issuer, subject) VALUES ('demo2', 'test', 'demo2')");
  const saveConfig = (user, value) => db.sql(`INSERT INTO user_config (user_id, config) VALUES ('${user}', '${JSON.stringify(value).replaceAll("'", "''")}')`);
  const teams = await store.saveCredential('demo2', { key: 'teams', type: 'httpQueryAuth', name: 'Teams', data: { name: 'sig', value: 'demo-signature' } });
  const mine = await store.saveCredential('demo2', { key: 'jira', type: 'jiraSoftwareCloudApi', name: 'Jira', data: { email: 'demo@demo.example', apiToken: 'demo-token-2' } });
  const theirs = await store.saveCredential('local', { key: 'jira', type: 'jiraSoftwareCloudApi', name: 'Jira', data: { email: 'demo@demo.example', apiToken: 'demo-token-1' } });
  const demo2 = config(mine);
  demo2.credentials.teams = teams;
  saveConfig('demo2', demo2);
  assert.ok(!db.sql('SELECT encode(secret, \'escape\') FROM user_credential').includes('demo-token'), 'the tokens are encrypted');

  const service = await fakeService(({ url }) => {
    if (url.startsWith('https://teams.demo.example/')) return { status: 202, body: '' };
    if (url.includes('/queue/1')) return { name: 'Queue of demo2', jql: 'project = SD' };
    if (url.endsWith('/myself')) return { accountId: 'me' };
    return { issues: [{ key: 'D-1', fields: { summary: 'Ticket of demo2', created: '2026-01-05T00:00:00.000Z', status: { name: 'New' }, issuetype: { name: 'Incident' }, assignee: null } }], isLast: true };
  });
  const env = { SYNC_TOKEN: 'sync-test-token', TZ: 'UTC', PUBLIC_URL: 'https://board.demo.example' };
  let clock = new Date('2026-01-05T07:58:00Z');
  const worker = createWorker({ store, readSql, env, requester: createRequester({ fetchImpl: service.fetchImpl }), now: () => clock, pollMs: 20, log: () => {} });
  const server = http.createServer(worker.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.close(); server.closeAllConnections?.(); });
  const engine = createEngine({ env: { ...env, SYNC_INTERNAL_URL: `http://localhost:${server.address().port}` } });

  const local = () => db.sql("SELECT panel, data FROM panel_state WHERE user_id = 'local' ORDER BY panel");
  const before = local();
  const run = await engine.refresh('demo2');
  assert.deepEqual([run.ok, run.panels.incidents], [true, { ok: true }]);
  assert.equal(local(), before, 'the sync of demo2 changes no row of local');
  assert.match(db.sql("SELECT data FROM panel_state WHERE user_id = 'demo2' AND panel = 'incidents'"), /Queue of demo2/);
  assert.equal(db.sql("SELECT status FROM sync_run WHERE user_id = 'demo2' AND kind = 'sync'"), 'ok');
  assert.ok(service.requests.every((r) => r.headers.authorization !== `Basic ${Buffer.from('demo@demo.example:demo-token-1').toString('base64')}`), 'no token of local');

  // A user with no saved token keeps the last snapshot: no snapshot of errors, and no call
  db.sql("INSERT INTO app_user (id, issuer, subject) VALUES ('demo3', 'test', 'demo3')");
  db.sql("INSERT INTO panel_state (user_id, panel, data, generated_at) VALUES ('demo3', 'incidents', '{\"old\": true}', now())");
  saveConfig('demo3', config(undefined));
  const calls = service.requests.length;
  const none = await engine.refresh('demo3');
  assert.deepEqual([none.ok, none.panels.incidents.ok], [false, false]);
  assert.match(none.error, /No saved token/);
  assert.equal(service.requests.length, calls, 'no call without a token');
  assert.match(db.sql("SELECT data FROM panel_state WHERE user_id = 'demo3' AND panel = 'incidents'"), /"old": true/);

  // board_sync: no row of another user, not even with a direct write
  const as = (user, fn) => sql.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${user}, true)`;
    return fn(tx);
  });
  await assert.rejects(as('demo2', (tx) => tx`INSERT INTO panel_state (user_id, panel, data, generated_at) VALUES ('local', 'extra', '{}', now())`), /row-level security/);
  assert.equal((await as('demo2', (tx) => tx`UPDATE panel_state SET data = '{}' WHERE user_id = 'local' RETURNING panel`)).length, 0);
  assert.equal((await sql`SELECT count(*)::int AS n FROM user_credential`)[0].n, 0, 'no user id, no tokens');
  await assert.rejects(sql`SELECT * FROM app_user`, /permission denied/);

  // connections: only the own ones, never the token
  assert.deepEqual((await engine.listCredentials('demo2')).map((c) => c.key).sort(), ['jira', 'teams']);
  assert.ok(!JSON.stringify(await engine.listCredentials('demo2')).includes('demo-token'));
  await assert.rejects(engine.callWithCredential('demo2', { id: theirs.id, url: `${jira}/rest/api/3/myself` }), (e) => e.status === 404);
  await assert.rejects(engine.deleteCredential('demo2', theirs.id), (e) => e.status === 404);
  assert.deepEqual(await engine.callWithCredential('demo2', { id: mine.id, url: `${jira}/rest/api/3/myself` }), [{ accountId: 'me' }]);
  await assert.rejects(createEngine({ env: { SYNC_TOKEN: 'wrong', SYNC_INTERNAL_URL: `http://localhost:${server.address().port}` } }).listCredentials('demo2'), (e) => e.status === 401);

  // the email changes and the token stays; the token itself cannot be read or changed this way
  assert.deepEqual(await engine.credentialValues('demo2', mine.id), { email: 'demo@demo.example' });
  const sentAuth = () => Buffer.from(service.requests.at(-1).headers.authorization.replace('Basic ', ''), 'base64').toString();
  await engine.callWithCredential('demo2', { id: mine.id, url: `${jira}/rest/api/3/myself`, changes: { email: 'try@demo.example' } });
  assert.equal(sentAuth(), 'try@demo.example:demo-token-2');
  assert.deepEqual(await engine.credentialValues('demo2', mine.id), { email: 'demo@demo.example' }, 'a test call saves nothing');
  assert.deepEqual(await engine.updateCredential('demo2', mine.id, { email: 'new@demo.example' }), mine);
  await engine.callWithCredential('demo2', { id: mine.id, url: `${jira}/rest/api/3/myself` });
  assert.equal(sentAuth(), 'new@demo.example:demo-token-2');
  await assert.rejects(engine.updateCredential('demo2', mine.id, { apiToken: 'x' }), (e) => e.status === 400);
  await assert.rejects(engine.updateCredential('demo2', theirs.id, { email: 'x@demo.example' }), (e) => e.status === 404);
  await assert.rejects(engine.credentialValues('demo2', theirs.id), (e) => e.status === 404);

  // the test message
  assert.deepEqual(await engine.sendMessage('demo2'), { ok: true, sent: true, items: 1 });
  const post = service.requests.at(-1);
  assert.equal(post.url, 'https://teams.demo.example/hook?sig=demo-signature');
  const card = JSON.stringify(post.body);
  assert.match(card, /1 unassigned incident/);
  assert.ok(card.includes('https://board.demo.example'));

  // the schedule: the message of 08:00 comes due, and the hourly sync in the minute of the user
  clock = new Date(`2026-01-05T08:${String(syncCron('demo2').split(' ')[0]).padStart(2, '0')}:00Z`);
  await worker.tick();
  for (let i = 0; i < 200 && db.sql("SELECT count(*) FROM sync_run WHERE status IN ('queued', 'running')") !== '0'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(db.sql("SELECT string_agg(DISTINCT kind || ':' || status, ',' ORDER BY kind || ':' || status) FROM sync_run WHERE user_id = 'demo2'"), 'message:ok,sync:ok');

  // the board sees only the runs of the signed-in user
  const seen = await readSql.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', 'local', true)`;
    return tx`SELECT * FROM sync_run`;
  });
  assert.equal(seen.length, 0);

  // a removed user keeps no token
  await engine.removeUser('demo2');
  assert.equal(db.sql("SELECT count(*) FROM user_credential WHERE user_id = 'demo2'"), '0');
});
