// Runs the built Postgres queries against a throwaway postgres:16-alpine container (docker exec ... psql).
// Skipped when Docker is not installed or not running. The repo has no npm dependencies, so there is no `pg`.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkflow } from '../scripts/build.mjs';
import { ROOT, exampleConfig } from './harness.mjs';

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
const available = docker(['info']).status === 0;
const name = `morning-deck-test-${randomBytes(4).toString('hex')}`;
let started = false;

after(() => {
  if (started) docker(['rm', '-f', '-v', name]);
});

const sql = (text, vars = []) => {
  const r = docker(['exec', '-i', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', ...vars, '-q', '-t', '-A', '-F', '|'], text);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const queries = () => Object.fromEntries(buildWorkflow(exampleConfig).nodes
  .filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
// n8n fills $1 with the JSON text. Here it is a quoted SQL literal.
const withData = (query, data) => query.replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);

test('store and load queries keep the latest panel data; the old crash_metrics table is dropped; the history view has the points', { skip: !available && 'Docker is not available' }, async (t) => {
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
  // A database from before the history moved into the snapshot still has the table and its rows
  sql('CREATE TABLE crash_metrics (id int); INSERT INTO crash_metrics VALUES (1)');
  const point = (t, users, extra = {}) => ({ t, crashFreeUsers: 99, crashFreeSessions: 99.5, users, sessions: users * 5, anrRate: 0.5, ...extra });
  const total = (users, extra = {}) => ({ crashFreeUsers: 99.4, crashFreeSessions: 99.6, users, sessions: users * 6, anrRate: 0.3, ...extra });
  const app = (appId, i, history) => ({
    appId, label: `App's ${appId}`, crashFreeUsers: 99 - i / 100, crashFreeSessions: 99.5, crashRate: 1 + i / 100, anrRate: null, users: 1000 + i, sessions: 5000, ...history,
  });
  const withHistory = (i) => app('a1', i, {
    history: { hour: [point('2026-01-01T10:00:00Z', 10), point('2026-01-01T11:00:00Z', 20)], day: [point('2025-12-30T00:00:00Z', 100), point('2025-12-31T00:00:00Z', 110), point('2026-01-01T00:00:00Z', 120, { anrRate: null })] },
    totals: { '24h': total(300), '7d': total(1500), '30d': total(4000, { anrRate: null }), '90d': total(9000) },
    latest: { version: '2.0.0', crashFreeUsers: 99.9, anrRate: 0.5, history: { hour: [point('2026-01-01T11:00:00Z', 5)], day: [point('2026-01-01T00:00:00Z', 5)], young: true }, totals: { '7d': total(40) } },
  });
  let last;
  for (let i = 0; i < 35; i++) {
    last = { generatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), apps: [withHistory(i), app('a2', i)] };
    sql(withData(q['Store Crashlytics'], last));
  }
  sql(withData(q['Store PRs'], { generatedAt: '2026-01-01T00:00:00Z', repos: [] }));
  sql(withData(q['Store incidents'], { generatedAt: '2026-01-01T00:00:00Z', mine: [] }));
  sql(withData(q['Store PRs'], { generatedAt: '2026-01-02T00:00:00Z', repos: [] }));
  sql(withData(q['Store pipelines'], { generatedAt: '2026-01-01T00:00:00Z', failWarn: 0.2, failBad: 0.5, truncated: false, errors: ['org/proj: HTTP 401'],
    pipelines: [{ id: 3, label: "Pipe's CI", url: '#', org: 'org', project: 'My Proj' }],
    runs: [
      { id: 1, pipelineId: 3, pipeline: "Pipe's CI", number: '1', result: 'partial', branch: 'main', by: null, startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:02:30Z', url: '#' },
      { id: 2, pipelineId: 3, pipeline: "Pipe's CI", number: '2', result: 'failed', branch: 'dev', by: 'A', startedAt: null, finishedAt: '2026-01-01T01:00:00Z', url: '#' },
    ] }));

  assert.equal(sql("select coalesce(to_regclass('crash_metrics')::text, 'none')"), 'none', 'the Crashlytics store drops the old table');
  assert.equal(sql('select panel from panel_state order by panel'), 'crash\nincidents\npipelines\nprs');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'prs'"), '2026-01-02 00:00:00', 'prs keeps only the latest');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'crash'"), '2026-01-01 00:34:00', 'crash keeps only the latest, with the history inside');

  const rows = sql(`${q['Load snapshots']}`).split('\n').filter(Boolean);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.split('|')[0]).sort(), ['crash', 'incidents', 'pipelines', 'prs']);
  assert.equal(JSON.parse(sql("select data from panel_state where panel = 'crash'")).generatedAt, last.generatedAt);

  // The view grafana_crash_history (db/grafana.sql, after db/schema.sql): one row per point
  sql(readFileSync(join(ROOT, 'db', 'schema.sql'), 'utf8') + '\n' + readFileSync(join(ROOT, 'db', 'grafana.sql'), 'utf8'), ['-v', 'grafana_password=ro-test']);
  assert.equal(sql("select scope || ':' || granularity || ':' || young || ':' || count(*) from grafana_crash_history where app = $$App's a1$$ group by scope, granularity, young order by scope, granularity"),
    'all:day:false:3\nall:hour:false:2\nrelease:day:true:1\nrelease:hour:true:1');
  assert.equal(sql("select count(*) from grafana_crash_history where app = $$App's a2$$"), '0', 'an app without history has no rows');
  assert.equal(sql("select string_agg(coalesce(version, '-'), ',' order by scope) from (select distinct scope, version from grafana_crash_history) v"), '-,2.0.0');
  assert.equal(sql("select concat_ws('|', t at time zone 'utc', crash_free_users, crash_free_sessions, anr_rate, users, sessions) from grafana_crash_history where scope = 'all' and granularity = 'hour' order by t limit 1"),
    '2026-01-01 10:00:00|99|99.5|0.5|10|50');
  assert.equal(sql("select count(*) from grafana_crash_history where scope = 'all' and granularity = 'day' and anr_rate is null"), '1', 'a missing ANR rate stays empty');

  // The views grafana_pipeline_runs and grafana_pipelines: partial is succeeded, a missing start time gives no duration
  assert.equal(sql("select string_agg(result || ':' || partial || ':' || coalesce(duration_s::text, 'none'), ',' order by run_id) from grafana_pipeline_runs"), 'succeeded:true:150,failed:false:none');
  assert.equal(sql("select concat_ws('|', pipeline, fail_warn, fail_bad, project_url) from grafana_pipelines"), "Pipe's CI|0.2|0.5|https://dev.azure.com/org/My%20Proj/_build");
  assert.equal(sql("select panel || ': ' || message from grafana_errors where panel = 'Pipelines'"), 'Pipelines: org/proj: HTTP 401');

  // The view grafana_crash_totals: one row per scope and range, for the card numbers
  assert.equal(sql("select string_agg(scope || ':' || range || ':' || users, ',' order by scope, users) from grafana_crash_totals where app = $$App's a1$$"),
    'all:24h:300,all:7d:1500,all:30d:4000,all:90d:9000,release:7d:40');
  assert.equal(sql("select concat_ws('|', crash_free_users, crash_free_sessions, anr_rate, sessions) from grafana_crash_totals where scope = 'all' and range = '90d'"), '99.4|99.6|0.3|54000');
  assert.equal(sql("select coalesce(anr_rate::text, 'null') from grafana_crash_totals where scope = 'all' and range = '30d'"), 'null');
  assert.equal(sql("select count(*) from grafana_crash_totals where app = $$App's a2$$"), '0', 'an app without totals has no rows');
});
