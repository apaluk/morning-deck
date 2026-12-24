// db/migrate.sh on throwaway postgres:16-alpine containers. Skipped when Docker is not available.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrationFiles } from '../scripts/db-views.mjs';
import { ROOT } from './harness.mjs';
import { migrate } from './migrate.mjs';

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
const available = docker(['info']).status === 0;
const names = [];
after(() => names.forEach((n) => docker(['rm', '-f', '-v', n])));

async function start(t) {
  const name = `morning-deck-migr-${randomBytes(4).toString('hex')}`;
  const run = docker(['run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=morning_deck', '-e', 'POSTGRES_DB=morning_deck', 'postgres:16-alpine']);
  if (run.status !== 0) { t.skip(`cannot start postgres:16-alpine: ${run.stderr.trim()}`); return null; }
  names.push(name);
  let ready = 0;
  for (let i = 0; i < 60 && ready < 2; i++) {
    ready = docker(['exec', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-c', 'select 1']).status === 0 ? ready + 1 : 0;
    if (ready < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(ready, 2, 'postgres did not start');
  const sql = (text) => {
    const r = docker(['exec', '-i', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'], text);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  return { name, sql };
}

const files = () => migrationFiles().map((f) => f.split('/').pop());

test('migrations run twice on an empty database: no error, each file is recorded once', { skip: !available && 'Docker is not available' }, async (t) => {
  const db = await start(t);
  if (!db) return;
  migrate(db.name);
  migrate(db.name);
  assert.equal(db.sql('select string_agg(name, \',\' order by name) from schema_migrations'), files().join(','));
  assert.equal(db.sql("select count(*) from pg_class where relname in ('panel_state', 'play_release_log', 'play_rollout_log') and relkind = 'r'"), '3');
});

test('004 (sessions) runs twice without an error; deleting a user deletes the sessions', { skip: !available && 'Docker is not available' }, async (t) => {
  const db = await start(t);
  if (!db) return;
  migrate(db.name);
  const text = readFileSync(join(ROOT, 'db', 'migrations', '004-sessions.sql'), 'utf8');
  db.sql(text);
  db.sql(text);
  db.sql("INSERT INTO app_user (id, issuer, subject) VALUES ('u1', 'test', 'u1')");
  db.sql("INSERT INTO user_session (id_hash, user_id, expires_at) VALUES ('h1', 'u1', now() + interval '1 day')");
  db.sql("DELETE FROM app_user WHERE id = 'u1'");
  assert.equal(db.sql('select count(*) from user_session'), '0');
});

test('migrations on a database made before they existed (the baseline tables, with rows): no error, rows stay', { skip: !available && 'Docker is not available' }, async (t) => {
  const db = await start(t);
  if (!db) return;
  db.sql(readFileSync(join(ROOT, 'db', 'migrations', '001-baseline.sql'), 'utf8'));
  db.sql("INSERT INTO panel_state (panel, data, generated_at) VALUES ('prs', '{}', now())");
  migrate(db.name);
  migrate(db.name);
  assert.equal(db.sql('select count(*) from schema_migrations'), String(files().length));
  assert.equal(db.sql("select count(*) from panel_state where panel = 'prs'"), '1');
});

test('a failing migration is rolled back and not recorded', { skip: !available && 'Docker is not available' }, async (t) => {
  const db = await start(t);
  if (!db) return;
  migrate(db.name);
  assert.throws(() => migrate(db.name, { folder: 'test/fixtures/bad-migrations' }));
  assert.equal(db.sql("select count(*) from pg_class where relname = 'half_done'"), '0');
  assert.equal(db.sql("select count(*) from schema_migrations where name like '900-%'"), '0');
});

test('006 (no n8n): engine_ref is gone; a saved config gets `schedule` and loses the n8n section and the postgres credential', { skip: !available && 'Docker is not available' }, async (t) => {
  const db = await start(t);
  if (!db) return;
  migrate(db.name, { upTo: '005-sync.sql' });
  db.sql("INSERT INTO app_user (id, issuer, subject) VALUES ('u1', 'test', 'u1'), ('u2', 'test', 'u2')");
  db.sql(`INSERT INTO user_config (user_id, config) VALUES
    ('u1', '{"n8n": {"workflowName": "M", "schedule": "manual"}, "credentials": {"postgres": "DB", "jira": "Jira"}}'),
    ('u2', '{"schedule": "0 * * * *", "credentials": {}}')`);
  migrate(db.name);
  assert.equal(db.sql("select count(*) from pg_class where relname = 'engine_ref'"), '0');
  assert.deepEqual(JSON.parse(db.sql("select config from user_config where user_id = 'u1'")), { schedule: 'manual', credentials: { jira: 'Jira' } });
  assert.deepEqual(JSON.parse(db.sql("select config from user_config where user_id = 'u2'")), { schedule: '0 * * * *', credentials: {} });
});
