// Runs the built Postgres queries against a throwaway postgres:16-alpine container (docker exec ... psql).
// Skipped when Docker is not installed or not running. The repo has no npm dependencies, so there is no `pg`.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkflow } from '../scripts/build.mjs';
import { boardSql } from '../scripts/db-views.mjs';
import { ROOT, exampleConfig } from './harness.mjs';
import { migrate } from './migrate.mjs';

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
const available = docker(['info']).status === 0;
const name = `morning-deck-test-${randomBytes(4).toString('hex')}`;
let started = false;

after(() => {
  if (started) docker(['rm', '-f', '-v', name]);
});

const sql = (text, vars = []) => {
  const r = docker(['exec', '-i', '-e', 'PGOPTIONS=-c app.user_id=local', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', ...vars, '-q', '-t', '-A', '-F', '|'], text);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const queries = () => Object.fromEntries(buildWorkflow(exampleConfig).nodes
  .filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
// n8n fills $1 with the JSON text. Here it is a quoted SQL literal.
const withData = (query, data) => query.replaceAll('$2', "'local'").replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);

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

  migrate(name);
  const q = queries();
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
  sql(withData(q['Store incidents'], { generatedAt: '2026-01-01T00:00:00Z', queues: [] }));
  sql(withData(q['Store PRs'], { generatedAt: '2026-01-02T00:00:00Z', repos: [] }));
  sql(withData(q['Store pipelines'], { generatedAt: '2026-01-01T00:00:00Z', truncated: false, errors: ['org/proj: HTTP 401'],
    pipelines: [{ id: 3, label: "Pipe's CI", url: '#', org: 'org', project: 'My Proj' }],
    runs: [
      { id: 1, pipelineId: 3, pipeline: "Pipe's CI", number: '1', result: 'partial', branch: 'main', by: null, startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:02:30Z', url: '#' },
      { id: 2, pipelineId: 3, pipeline: "Pipe's CI", number: '2', result: 'failed', branch: 'dev', by: 'A', startedAt: null, finishedAt: '2026-01-01T01:00:00Z', url: '#' },
    ] }));

  assert.equal(sql('select panel from panel_state order by panel'), 'crash\nincidents\npipelines\nprs');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'prs'"), '2026-01-02 00:00:00', 'prs keeps only the latest');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'crash'"), '2026-01-01 00:34:00', 'crash keeps only the latest, with the history inside');

  const rows = sql(`${q['Load snapshots']}`).split('\n').filter(Boolean);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.split('|')[0]).sort(), ['crash', 'incidents', 'pipelines', 'prs']);
  assert.equal(JSON.parse(sql("select data from panel_state where panel = 'crash'")).generatedAt, last.generatedAt);

  // The view board_crash_history (db/board.sql, after the migrations): one row per point
  sql(boardSql(), ['-v', 'board_password=ro-test', '-v', 'board_rw_password=rw-test', '-v', 'board_sync_password=sync-test']);
  assert.equal(sql("select scope || ':' || granularity || ':' || young || ':' || count(*) from board_crash_history where app = $$App's a1$$ group by scope, granularity, young order by scope, granularity"),
    'all:day:false:3\nall:hour:false:2\nrelease:day:true:1\nrelease:hour:true:1');
  assert.equal(sql('show jit'), 'off', 'JIT is off in the database (a new connection gets the setting)');
  assert.equal(sql("select count(*) from board_crash_history where app = $$App's a2$$"), '0', 'an app without history has no rows');
  assert.equal(sql("select string_agg(coalesce(version, '-'), ',' order by scope) from (select distinct scope, version from board_crash_history) v"), '-,2.0.0');
  assert.equal(sql("select concat_ws('|', t at time zone 'utc', crash_free_users, crash_free_sessions, anr_rate, users, sessions) from board_crash_history where scope = 'all' and granularity = 'hour' order by t limit 1"),
    '2026-01-01 10:00:00|99|99.5|0.5|10|50');
  assert.equal(sql("select count(*) from board_crash_history where scope = 'all' and granularity = 'day' and anr_rate is null"), '1', 'a missing ANR rate stays empty');

  // The views board_pipeline_runs and board_pipelines: partial is succeeded, a missing start time gives no duration
  assert.equal(sql("select string_agg(result || ':' || partial || ':' || coalesce(duration_s::text, 'none'), ',' order by run_id) from board_pipeline_runs"), 'succeeded:true:150,failed:false:none');
  assert.equal(sql("select concat_ws('|', pipeline, org, project, project_url) from board_pipelines"), "Pipe's CI|org|My Proj|https://dev.azure.com/org/My%20Proj/_build");
  assert.equal(sql("select panel || ': ' || message from board_errors where panel = 'Pipelines'"), 'Pipelines: org/proj: HTTP 401');

  // The view board_crash_totals: one row per scope and range, for the card numbers
  assert.equal(sql("select string_agg(scope || ':' || range || ':' || users, ',' order by scope, users) from board_crash_totals where app = $$App's a1$$"),
    'all:24h:300,all:7d:1500,all:30d:4000,all:90d:9000,release:7d:40');
  assert.equal(sql("select concat_ws('|', crash_free_users, crash_free_sessions, anr_rate, sessions) from board_crash_totals where scope = 'all' and range = '90d'"), '99.4|99.6|0.3|54000');
  assert.equal(sql("select coalesce(anr_rate::text, 'null') from board_crash_totals where scope = 'all' and range = '30d'"), 'null');
  assert.equal(sql("select count(*) from board_crash_totals where app = $$App's a2$$"), '0', 'an app without totals has no rows');
});

// Runs after the test above, in the same container (db/board.sql is already loaded). Asserts as board_ro.
test('the view board_play_releases has one row per release; Play errors and updates are listed', { skip: !available && 'Docker is not available' }, (t) => {
  if (!started) return t.skip('postgres did not start');
  const asRo = (text) => sql(text, ['-U', 'board_ro']);
  assert.equal(asRo('select current_user'), 'board_ro');
  sql(withData(queries()['Store Play'], {
    generatedAt: '2026-01-03T08:00:00Z',
    apps: [
      { label: "App's prod", packageName: 'com.example.app', consoleUrl: 'https://example.com/console', errors: [], tracks: [
        { track: 'production', releases: [
          { name: '3.4.1', versionCodes: [341], status: 'inProgress', rolloutPct: 20 },
          { name: '3.4.0', versionCodes: [340], status: 'completed', rolloutPct: 100 },
        ] },
        { track: 'internal', releases: [{ name: null, versionCodes: [352, 353], status: 'draft', rolloutPct: null }] },
        { track: 'closed' }, // no releases key
      ] },
      { label: 'Broken', packageName: 'com.example.broken', consoleUrl: '#', errors: ['HTTP 403 (open edit)'] }, // no tracks key
      { label: 'Empty', packageName: 'com.example.empty', consoleUrl: '#', tracks: [], errors: [] },
    ],
    errors: ['googleplay: no apps configured'],
  }));

  assert.equal(asRo('select count(*) from board_play_releases'), '3', 'one row per release');
  assert.equal(asRo("select concat_ws('|', app, package_name, track, version_name, version_codes, status, rollout_pct, console_url, generated_at at time zone 'utc') from board_play_releases where status = 'inProgress'"),
    "App's prod|com.example.app|production|3.4.1|341|inProgress|20|https://example.com/console|2026-01-03 08:00:00");
  assert.equal(asRo("select concat_ws('|', version_name, version_codes, coalesce(rollout_pct::text, 'null')) from board_play_releases where status = 'draft'"),
    '352|352, 353|null', 'a draft without a name shows its first code and no rollout');
  assert.equal(asRo("select count(*) from board_play_releases where app in ('Broken', 'Empty')"), '0', 'an app without tracks has no rows');
  assert.equal(asRo("select string_agg(panel || ':' || coalesce(source, 'null') || ':' || message, ',' order by source nulls first) from board_errors where panel = 'Google Play'"),
    'Google Play:null:googleplay: no apps configured,Google Play:Broken:HTTP 403 (open edit)');
  assert.equal(asRo("select count(*) from board_updates where panel = 'Google Play'"), '1');
});

// The release log (play_release_log): Store Play adds each release the first time it is seen. Other packages than the
// test above, so the two tests do not depend on each other. Runs in the same container.
test('Store Play logs each release once: baseline on the first run of a package, the first-seen time of a later release', { skip: !available && 'Docker is not available' }, (t) => {
  if (!started) return t.skip('postgres did not start');
  const asRo = (text) => sql(text, ['-U', 'board_ro']);
  const store = (generatedAt, apps) => sql(withData(queries()['Store Play'], { generatedAt, apps, errors: [] }));
  const app = (packageName, tracks) => ({ label: `Log ${packageName}`, packageName, consoleUrl: '#', errors: [], tracks });
  const prod = (...releases) => ({ track: 'production', releases });
  const r = (name, code, status, rolloutPct) => ({ name, versionCodes: [code], status, rolloutPct });
  const log = (pkg) => sql(`select string_agg(concat_ws(':', track, version_code, version_name, baseline, to_char(first_seen at time zone 'utc', 'MM-DD HH24')), ',' order by track, version_code)
                            from play_release_log where package_name = '${pkg}'`);

  // the first run: every release that is out is a baseline; a draft and a release without a version code are not logged
  const first = [app('com.example.log', [prod(r('1.0.0', 100, 'completed', 100)), { track: 'internal', releases: [r(null, 110, 'draft', null), { name: 'x', status: 'completed' }] }])];
  store('2026-02-01T08:00:00Z', first);
  assert.equal(log('com.example.log'), 'production:100:1.0.0:t:02-01 08');
  // the same snapshot again: nothing changes (idempotent), and the panel_state upsert still works
  store('2026-02-01T09:00:00Z', first);
  assert.equal(log('com.example.log'), 'production:100:1.0.0:t:02-01 08');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'play'"), '2026-02-01 09:00:00');
  assert.equal(sql("select count(*) from panel_state where panel = 'play'"), '1');

  // a later run: a new release is not a baseline and keeps the time it was first seen; a status change adds nothing;
  // the draft that went out is logged now; a new package is a baseline (its first run)
  store('2026-02-02T10:00:00Z', [
    app('com.example.log', [prod(r('1.1.0', 110, 'inProgress', 20), r('1.0.0', 100, 'completed', 100))]),
    app('com.example.other', [prod(r('5.0.0', 500, 'completed', 100))]),
  ]);
  store('2026-02-02T11:00:00Z', [app('com.example.log', [prod(r('1.1.0', 110, 'completed', 100)), { track: 'beta', releases: [r('1.1.0', 110, 'completed', 100)] }])]);
  assert.equal(log('com.example.log'), 'beta:110:1.1.0:f:02-02 11,production:100:1.0.0:t:02-01 08,production:110:1.1.0:f:02-02 10');
  assert.equal(log('com.example.other'), 'production:500:5.0.0:t:02-02 10');

  // the views, as board_ro: board_play_releases has first_seen and baseline; board_play_log is newest first
  assert.equal(asRo("select string_agg(concat_ws(':', track, version_name, version_code, baseline, to_char(first_seen at time zone 'utc', 'MM-DD HH24')), ',') from board_play_releases"),
    'production:1.1.0:110:f:02-02 10,beta:1.1.0:110:f:02-02 11');
  // app: the label in the latest snapshot, else the package name (com.example.other is not in the latest snapshot)
  assert.equal(asRo("select string_agg(concat_ws(':', app, track, version_code, baseline), ',' order by first_seen desc, package_name, track, version_code desc) from board_play_log where package_name in ('com.example.log', 'com.example.other')"),
    'Log com.example.log:beta:110:f,Log com.example.log:production:110:f,com.example.other:production:500:t,Log com.example.log:production:100:t');
  const tableRead = docker(['exec', '-i', name, 'psql', '-U', 'board_ro', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', 'select count(*) from play_release_log']);
  assert.equal(tableRead.stdout.trim(), '0', 'board_ro reads no row of the table without a user id (row security)');
  // a release that is not logged (a draft) has no first_seen and no baseline
  store('2026-02-03T08:00:00Z', [app('com.example.log', [prod(r(null, 120, 'draft', null))])]);
  assert.equal(asRo("select concat_ws(':', version_name, coalesce(first_seen::text, 'none'), coalesce(baseline::text, 'none')) from board_play_releases"), '120:none:none');
  assert.equal(sql('select count(*) from play_release_log where version_code = 120'), '0', 'a draft is not logged');
});

// The rollout log (play_rollout_log): Store Play adds a row when a release is new or its status or rollout percent
// changed, so `since` is when the release reached its current state. Same container, other packages.
test('Store Play logs rollout changes: baseline on the first run of a package, a row per status or percent change, idempotent', { skip: !available && 'Docker is not available' }, (t) => {
  if (!started) return t.skip('postgres did not start');
  const store = (generatedAt, apps) => sql(withData(queries()['Store Play'], { generatedAt, apps, errors: [] }));
  const app = (packageName, tracks) => ({ label: `Roll ${packageName}`, packageName, consoleUrl: '#', errors: [], tracks });
  const prod = (...releases) => ({ track: 'production', releases });
  const r = (name, code, status, rolloutPct) => ({ name, versionCodes: [code], status, rolloutPct });
  const log = (pkg) => sql(`select string_agg(concat_ws(':', track, version_code, status, coalesce(rollout_pct::text, '-'), baseline, to_char(since at time zone 'utc', 'MM-DD HH24')), ',' order by since, track, version_code)
                            from play_rollout_log where package_name = '${pkg}'`);
  const pkg = 'com.example.roll';
  const first = [app(pkg, [prod(r('2.0.0', 200, 'inProgress', 10), r('1.9.0', 190, 'completed', 100)), { track: 'internal', releases: [r(null, 210, 'draft', null)] }])];
  store('2026-03-01T08:00:00Z', first);
  assert.equal(log(pkg), 'production:190:completed:100:t:03-01 08,production:200:inProgress:10:t:03-01 08', 'the first run is a baseline; a draft is not logged');
  // the same snapshot again (and the very same run twice): nothing new, the panel_state upsert and the release log still work
  store('2026-03-01T09:00:00Z', first);
  store('2026-03-01T09:00:00Z', first);
  assert.equal(log(pkg), 'production:190:completed:100:t:03-01 08,production:200:inProgress:10:t:03-01 08');
  assert.equal(sql("select generated_at at time zone 'utc' from panel_state where panel = 'play'"), '2026-03-01 09:00:00');
  assert.equal(sql(`select count(*) from play_release_log where package_name = '${pkg}'`), '2');
  // the percent changes, then the status, then nothing: one row per change, not a baseline
  store('2026-03-02T10:00:00Z', [app(pkg, [prod(r('2.0.0', 200, 'inProgress', 20), r('1.9.0', 190, 'completed', 100))])]);
  store('2026-03-03T10:00:00Z', [app(pkg, [prod(r('2.0.0', 200, 'halted', 20), r('1.9.0', 190, 'completed', 100))])]);
  store('2026-03-04T10:00:00Z', [app(pkg, [prod(r('2.0.0', 200, 'halted', 20), r('1.9.0', 190, 'completed', 100))])]);
  // back to a state it had before: a new row (it compares with the latest row only)
  store('2026-03-05T10:00:00Z', [app(pkg, [prod(r('2.0.0', 200, 'inProgress', 20), r('1.9.0', 190, 'completed', 100))])]);
  assert.equal(log(pkg), [
    'production:190:completed:100:t:03-01 08', 'production:200:inProgress:10:t:03-01 08', 'production:200:inProgress:20:f:03-02 10',
    'production:200:halted:20:f:03-03 10', 'production:200:inProgress:20:f:03-05 10',
  ].join(','));
  // the same release on another track is a release of its own; a new package is a baseline
  store('2026-03-06T10:00:00Z', [app(pkg, [{ track: 'beta', releases: [r('2.0.0', 200, 'completed', 100)] }]), app('com.example.roll2', [prod(r('1.0.0', 100, 'completed', 100))])]);
  assert.match(log(pkg), /,beta:200:completed:100:f:03-06 10$/);
  assert.equal(log('com.example.roll2'), 'production:100:completed:100:t:03-06 10');
  const tableRead = docker(['exec', '-i', name, 'psql', '-U', 'board_ro', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', 'select count(*) from play_rollout_log']);
  assert.equal(tableRead.stdout.trim(), '0', 'board_ro reads no row of the table without a user id (row security)');
});

// The view board_play_process: lead time, days since the last production release and the rollout state, one row per
// app of the latest snapshot. Times relative to now, because the view counts days up to now().
test('the view board_play_process: lead time, time since the last production release, halted rollouts', { skip: !available && 'Docker is not available' }, (t) => {
  if (!started) return t.skip('postgres did not start');
  const DAY = 86400000;
  // one hour earlier than whole days, so a small clock difference between the host and the container moves no day
  const at = (days) => new Date(Date.now() - days * DAY - 3600000).toISOString();
  const store = (generatedAt, apps) => sql(withData(queries()['Store Play'], { generatedAt, apps, errors: [] }));
  const app = (packageName, tracks, extra = {}) => ({ label: `Proc ${packageName}`, packageName, consoleUrl: 'https://example.com/play', errors: [], tracks, ...extra });
  const track = (name, ...releases) => ({ track: name, releases });
  const r = (name, code, status, rolloutPct = status === 'completed' ? 100 : null) => ({ name, versionCodes: [code], status, rolloutPct });
  const asRo = (text) => sql(text, ['-U', 'board_ro']);
  const cols = "concat_ws('|', app, coalesce(round(extract(epoch FROM lead_time_last) / 86400, 2)::text, '-'), coalesce(round(extract(epoch FROM lead_time_median5) / 86400, 2)::text, '-'), "
    + "coalesce(last_release_version, '-'), coalesce(last_release_baseline::text, '-'), coalesce(days_since_release::text, '-'), "
    + "coalesce(rollout_version, '-'), coalesce(rollout_pct::text, '-'), coalesce(rollout_status, '-'), coalesce(rollout_days::text, '-'), "
    + "coalesce(rollout_baseline::text, '-'))";
  const proc = (pkg) => asRo(`select ${cols} from board_play_process where package_name = '${pkg}'`);

  // com.example.proc: 1.0.0 and 1.1.0 were out at the first run (baseline); 1.1.0 reaches production later, but its first
  // sight is unknown, so it has no lead time. 1.2.0: internal -> production in 2 days; 1.3.0: 1 day; 1.4.0: 4 days.
  const pkg = 'com.example.proc';
  store(at(40), [app(pkg, [track('production', r('1.0.0', 100, 'completed')), track('internal', r('1.1.0', 110, 'completed'))])]);
  store(at(35), [app(pkg, [track('production', r('1.1.0', 110, 'completed'))])]);
  store(at(30), [app(pkg, [track('internal', r('1.2.0', 120, 'completed'))])]);
  store(at(28), [app(pkg, [track('production', r('1.2.0', 120, 'inProgress', 10))])]);
  store(at(27), [app(pkg, [track('production', r('1.2.0', 120, 'completed'))])]);
  store(at(20), [app(pkg, [track('internal', r('1.3.0', 130, 'completed'))])]);
  store(at(19), [app(pkg, [track('production', r('1.3.0', 130, 'completed'))])]);
  store(at(10), [app(pkg, [track('internal', r('1.4.0', 140, 'completed'))])]);
  store(at(6), [app(pkg, [track('production', r('1.4.0', 140, 'inProgress', 20), r('1.3.0', 130, 'completed'))])]);
  // now: 1.4.0 is still at 20% after 6 days (the widgets decide with their own limit if it is stalled). The last stable release (1.3.0) came out 19 days ago.
  const now = [app(pkg, [track('internal', r('1.4.0', 140, 'completed')), track('production', r('1.4.0', 140, 'inProgress', 20), r('1.3.0', 130, 'completed'))])];
  store(at(0), now);
  assert.equal(proc(pkg), `Proc ${pkg}|4.00|2.00|1.3.0|false|19|1.4.0|20|inProgress|6|false`,
    'lead time of the last release and the median of 3; 19 days since 1.3.0; 1.4.0 stalled at 20% for 6 days');
  assert.equal(asRo(`select concat_ws('|', console_url, to_char(last_release_at at time zone 'utc', 'YYYY-MM-DD'), to_char(rollout_since at time zone 'utc', 'YYYY-MM-DD')) from board_play_process where package_name = '${pkg}'`),
    `https://example.com/play|${at(19).slice(0, 10)}|${at(6).slice(0, 10)}`);
  // the same run again changes nothing (idempotent)
  store(at(0), now);
  assert.equal(proc(pkg), `Proc ${pkg}|4.00|2.00|1.3.0|false|19|1.4.0|20|inProgress|6|false`);
  // halted now: red, not stalled; the days count from the halt
  store(at(0), [app(pkg, [track('production', r('1.4.0', 140, 'halted', 20), r('1.3.0', 130, 'completed'))])]);
  assert.match(proc(pkg), /\|1\.4\.0\|20\|halted\|0\|false$/, 'halted: the days count from the halt');
  // completed: no rollout; it is the newest production release now, first seen 6 days ago; the stall limit defaults to 3
  store(at(0), [app(pkg, [track('production', r('1.4.0', 140, 'completed'))])]);
  assert.equal(proc(pkg), `Proc ${pkg}|4.00|2.00|1.4.0|false|6|-|-|-|-|-`, 'no rollout in progress');

  // several releases: the median of the last 5 only (lead times 1, 2, 3, 4, 5, 6 days; the oldest drops out)
  const many = 'com.example.many';
  store(at(100), [app(many, [track('production', r('0.9.0', 90, 'completed'))])]);
  for (let i = 1; i <= 6; i++) {
    store(at(90 - i * 10), [app(many, [track('internal', r(`1.${i}.0`, 100 + i, 'completed'))])]);
    store(at(90 - i * 10 - i), [app(many, [track('production', r(`1.${i}.0`, 100 + i, 'completed'))])]);
  }
  assert.match(proc(many), new RegExp(`^Proc ${many}\\|6\\.00\\|4\\.00\\|1\\.6\\.0\\|false\\|24\\|`), 'last 6 days, median of 2..6 = 4 days');

  // a single release with a known lead time: no median
  const single = 'com.example.single';
  store(at(9), [app(single, [track('production', r('1.0.0', 100, 'completed'))])]);
  store(at(5), [app(single, [track('alpha', r('2.0.0', 200, 'completed'))])]);
  store(at(3), [app(single, [track('production', r('2.0.0', 200, 'completed'))])]);
  // only a baseline: no lead time, and the days since the release are only "at least"
  const base = 'com.example.base';
  store(at(12), [app(base, [track('production', r('3.0.0', 300, 'completed'), r('3.1.0', 310, 'inProgress', 5))])]);
  // the latest snapshot has these apps, plus one with an error (all NULL, never invented numbers)
  store(at(0), [
    app(single, [track('production', r('2.0.0', 200, 'completed'))]),
    app(base, [track('production', r('3.1.0', 310, 'inProgress', 5), r('3.0.0', 300, 'completed'))]),
    { label: 'Broken', packageName: 'com.example.broken', consoleUrl: null, errors: ['HTTP 403'], tracks: [] },
  ]);
  assert.equal(proc(single), `Proc ${single}|2.00|-|2.0.0|false|3|-|-|-|-|-`, 'a single release: no median');
  assert.equal(proc(base), `Proc ${base}|-|-|3.0.0|true|12|3.1.0|5|inProgress|12|true`, 'baseline: at least 12 days');
  assert.equal(proc('com.example.broken'), 'Broken|-|-|-|-|-|-|-|-|-|-');
  assert.equal(asRo("select string_agg(app, ',' order by app) from board_play_process"), `Broken,Proc ${base},Proc ${single}`, 'one row per app of the latest snapshot');
  // the halted release of the releases view knows since when it is halted (for the brief)
  assert.equal(asRo(`select concat_ws('|', status, status_baseline::text, to_char(status_since at time zone 'utc', 'YYYY-MM-DD')) from board_play_releases where package_name = '${base}' and version_code = 310`),
    `inProgress|true|${at(12).slice(0, 10)}`);
});

// Runs last, in the same container. Each Store query writes only the rows of the user in $2.
test('the Store queries keep the data of each user apart; a missing user is refused', { skip: !available && 'Docker is not available' }, (t) => {
  if (!started) return t.skip('postgres did not start');
  const q = queries();
  const forUser = (query, data, user) => query.replaceAll('$2', `'${user}'`).replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);
  sql("INSERT INTO app_user (id, issuer, subject) VALUES ('u2', 'test', 'u2')");
  const play = (code) => ({ generatedAt: '2026-01-05T00:00:00Z', apps: [{ label: 'A', packageName: 'com.example.two', consoleUrl: '#', errors: [], tracks: [{ track: 'production', releases: [{ name: 'x', versionCodes: [code], status: 'completed', rolloutPct: 100 }] }] }], errors: [] });
  sql(forUser(q['Store PRs'], { generatedAt: '2026-01-05T00:00:00Z', repos: [] }, 'u2'));
  sql(forUser(q['Store Play'], play(1), 'u2'));
  sql(forUser(q['Store Play'], play(1), 'local'));
  sql(forUser(q['Store Play'], play(2), 'u2'));
  assert.equal(sql("select count(*) from panel_state where panel = 'prs'"), '2', 'the same panel, one row for each user');
  assert.equal(sql("select count(*) from panel_state where panel = 'prs' and user_id = 'u2'"), '1');
  assert.equal(sql("select string_agg(user_id || ':' || baseline, ',' order by user_id, version_code) from play_release_log where package_name = 'com.example.two'"),
    'local:true,u2:true,u2:false', 'the baseline flag counts the rows of the same user only');
  const r = docker(['exec', '-i', name, 'psql', '-U', 'morning_deck', '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', '-q'], q['Store PRs'].replaceAll('$2', 'NULL').replaceAll('$1', "'{}'"));
  assert.notEqual(r.status, 0, 'no user id: the insert fails');
});
