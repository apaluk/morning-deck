// scripts/store.mjs against a real Postgres (a throwaway container, the role board_rw). Skipped without Docker.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { createStore, connectStore } from '../scripts/store.mjs';
import { ROOT } from './harness.mjs';
import { available, startDemoDb } from './board-db.mjs';

let db;
const dirs = [];
after(() => { db?.stop?.(); dirs.forEach((d) => rmSync(d, { recursive: true, force: true })); });

test('store: import of the files once, versions, history of 20, mirror file, workflow id; board_rw reads no panel data', { skip: !available && 'Docker is not available' }, async (t) => {
  db = await startDemoDb();
  if (!db.port) return t.skip(db.why);
  const dir = mkdtempSync(join(tmpdir(), 'md-store-'));
  dirs.push(dir);
  const sql = postgres({ host: '127.0.0.1', port: db.port, user: 'board_rw', password: 'rw-test', database: 'morning_deck', onnotice: () => {} });
  after(() => sql.end());
  const mirrorFile = join(dir, 'config.json');
  const store = createStore({ sql, mirrorFile });

  assert.deepEqual([await store.getConfig(), await store.getConfigVersion(), await store.getLayout(), await store.getWorkflowId()], [null, 0, null, '']);

  // import with config.example.json and a layout file; a second import changes nothing
  const layoutFile = join(dir, 'layout.json');
  const layout = { tabs: { main: { places: { a: { x: 0, y: 0, w: 1, h: 1 } }, defaults: {} } } };
  writeFileSync(layoutFile, JSON.stringify(layout));
  const configFile = join(ROOT, 'config.example.json');
  const example = JSON.parse(readFileSync(configFile, 'utf8'));
  assert.deepEqual(await store.importLocal({ configFile, layoutFile }), { config: true, layout: true });
  assert.deepEqual(await store.getConfig(), example);
  assert.deepEqual(await store.getLayout(), layout);
  assert.equal(await store.getConfigVersion(), 1);
  writeFileSync(layoutFile, JSON.stringify({ tabs: {} }));
  assert.deepEqual(await store.importLocal({ configFile: join(dir, 'missing.json'), layoutFile }), { config: false, layout: false }, 'a missing file is skipped; a layout that exists is kept');
  assert.deepEqual(await store.importLocal({ configFile, layoutFile }), { config: false, layout: false });
  assert.deepEqual(await store.getLayout(), layout);
  assert.equal(await store.getConfigVersion(), 1);

  // each save: a new version, the history keeps the last 20, the mirror file is the config
  for (let i = 1; i <= 25; i++) assert.equal(await store.saveConfig({ ...example, saved: i }), i + 1);
  assert.equal(await store.getConfigVersion(), 26);
  assert.equal((await store.getConfig()).saved, 25);
  const [{ n, first }] = await sql`SELECT count(*)::int AS n, min(version)::int AS first FROM user_config_history WHERE user_id = 'local'`;
  assert.deepEqual([n, first], [20, 7]);
  assert.equal(JSON.parse(readFileSync(mirrorFile, 'utf8')).saved, 25);

  await store.saveLayout({ tabs: { main: { places: {}, defaults: {} } } });
  assert.deepEqual(await store.getLayout(), { tabs: { main: { places: {}, defaults: {} } } });
  await store.saveWorkflowId('');
  assert.equal(await store.getWorkflowId(), '', 'an empty id saves nothing');
  await store.saveWorkflowId('w1');
  await store.saveWorkflowId('w2');
  assert.equal(await store.getWorkflowId(), 'w2');

  // another user has its own rows
  await db.sql("INSERT INTO app_user (id, issuer, subject) VALUES ('u2', 'test', 'u2')");
  const other = createStore({ sql, userId: 'u2' });
  assert.equal(await other.getConfig(), null);
  await other.saveConfig({ x: 1 });
  assert.equal((await store.getConfig()).saved, 25);

  // connectStore: one client, one store object for each user; only `local` in local mode has the mirror file
  const env = { PGHOST: '127.0.0.1', PGPORT: String(db.port), PGUSER_RW: 'board_rw', PGPASSWORD_RW: 'rw-test', PGDATABASE: 'morning_deck' };
  const mirror = join(dir, 'mirror.json');
  const local = await connectStore(env, { mirrorFile: mirror });
  after(() => local.sql.end());
  assert.equal(local.storeFor('u2'), local.storeFor('u2'));
  assert.equal(local.storeFor('u2').userId, 'u2');
  await local.storeFor('u2').saveConfig({ y: 1 });
  assert.equal((await local.storeFor('local').getConfig()).saved, 25, 'the stores of two users do not mix');
  assert.equal(existsSync(mirror), false, 'a user other than local has no mirror file');
  await local.storeFor('local').saveConfig({ z: 1 });
  assert.equal(JSON.parse(readFileSync(mirror, 'utf8')).z, 1);
  rmSync(mirror);
  const signed = await connectStore({ ...env, AUTH_MODE: 'oidc' }, { mirrorFile: mirror });
  after(() => signed.sql.end());
  await signed.storeFor('local').saveConfig({ z: 2 });
  assert.equal(existsSync(mirror), false, 'with sign-in there is no mirror file');

  // the role board_rw: the settings, the users and the sessions only
  await assert.rejects(sql`SELECT * FROM panel_state`, /permission denied/);
  await assert.rejects(sql`SELECT * FROM play_release_log`, /permission denied/);
  await sql`INSERT INTO app_user (id, issuer, subject) VALUES ('u3', 'x', 'x')`;
  await sql`UPDATE app_user SET name = 'Three' WHERE id = 'u3'`;
  await sql`INSERT INTO user_session (id_hash, user_id, expires_at) VALUES ('h', 'u3', now())`;
  await sql`DELETE FROM user_session WHERE id_hash = 'h'`;
  await assert.rejects(sql`DELETE FROM app_user WHERE id = 'u3'`, /permission denied/);
});
