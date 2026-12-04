// Runs the built Postgres queries against a throwaway postgres:16-alpine container (docker exec ... psql).
// Skipped when Docker is not installed or not running. The repo has no npm dependencies, so there is no `pg`.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { buildWorkflow } from '../scripts/build.mjs';
import { exampleConfig } from './harness.mjs';

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
const available = docker(['info']).status === 0;
const name = `morning-deck-test-${randomBytes(4).toString('hex')}`;
let started = false;

after(() => {
  if (started) docker(['rm', '-f', '-v', name]);
});

const sql = (text) => {
  const r = docker(['exec', '-i', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A', '-F', '|'], text);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const queries = () => Object.fromEntries(buildWorkflow(exampleConfig).nodes
  .filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
// n8n fills $1 with the JSON text. Here it is a quoted SQL literal.
const withData = (query, data) => query.replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);

test('store and load queries keep latest panel data and the newest 30 crash rows per app', { skip: !available && 'Docker is not available' }, async (t) => {
  const run = docker(['run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=morning_deck', '-e', 'POSTGRES_DB=morning_deck', 'postgres:16-alpine']);
  if (run.status !== 0) return t.skip(`cannot start postgres:16-alpine: ${run.stderr.trim()}`);
  started = true;
  // The image restarts the server once after it creates the database: wait for a real query to work twice.
  let ready = 0;
  for (let i = 0; i < 60 && ready < 2; i++) {
    ready = docker(['exec', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-c', 'select 1']).status === 0 ? ready + 1 : 0;
    if (ready < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(ready, 2, 'postgres did not start');

  const q = queries();
  const app = (appId, i) => ({ appId, label: `App's ${appId}`, crashFreeUsers: 99 - i / 100, crashFreeSessions: 99.5, crashRate: 1 + i / 100, anrRate: null, users: 1000 + i, sessions: 5000, latest: { version: '2.0.0', crashFreeUsers: 99.9, anrRate: 0.5 } });
  let last;
  for (let i = 0; i < 35; i++) {
    last = { generatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), apps: [app('a1', i), app('a2', i)] };
    sql(withData(q['Store Crashlytics'], last));
  }
  sql(withData(q['Store PRs'], { generatedAt: '2026-01-01T00:00:00Z', repos: [] }));
  sql(withData(q['Store incidents'], { generatedAt: '2026-01-01T00:00:00Z', mine: [] }));
  sql(withData(q['Store PRs'], { generatedAt: '2026-01-02T00:00:00Z', repos: [] }));

  assert.equal(sql('select app_id || \':\' || count(*) from crash_metrics group by app_id order by app_id'), 'a1:30\na2:30');
  assert.equal(sql("select min(users) || ':' || max(users) from crash_metrics where app_id = 'a1'"), '1005:1034', 'the newest 30 stay');
  assert.equal(sql("select label from crash_metrics where app_id = 'a1' limit 1"), "App's a1");
  assert.equal(sql('select panel from panel_state order by panel'), 'crash\nincidents\nprs');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'prs'"), '2026-01-02 00:00:00', 'prs keeps only the latest');

  const rows = sql(`${q['Load snapshots']}`).split('\n').filter(Boolean);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.split('|')[0]).sort(), ['crash', 'incidents', 'prs']);
  assert.equal(JSON.parse(sql("select data from panel_state where panel = 'crash'")).generatedAt, last.generatedAt);
});
