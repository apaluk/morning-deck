// The Grafana dashboard: the JSON is up to date, and every query runs as the read-only role grafana_ro against
// demo data in a throwaway postgres:16-alpine container. The container part is skipped without Docker.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { buildWorkflow } from '../scripts/build.mjs';
import { buildDashboard, dashboardJson, DASHBOARD_FILE } from '../scripts/grafana.mjs';
import { ROOT, exampleConfig } from './harness.mjs';

const HOUR = 3600000;
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
// Moves the history of a demo app in time so that its last hourly point is the current hour and its last daily point is
// today. With `sizes`, it makes longer series: all versions (hours, days) and the release (young: { hours, days }).
function retime(app, clock, sizes) {
  const hourEnd = Math.floor(clock / HOUR) * HOUR;
  const dayEnd = Math.floor(clock / DAY) * DAY;
  const shift = (points, end, step) => points.map((p, i) => ({ ...p, t: iso(end - (points.length - 1 - i) * step) }));
  const make = (n, end, step, from) => shift(Array.from({ length: n }, (_, i) => ({ ...from[i % from.length] })), end, step);
  const { history, latest } = app;
  if (!sizes) return { ...app, history: { hour: shift(history.hour, hourEnd, HOUR), day: shift(history.day, dayEnd, DAY) }, latest: { ...latest, history: { ...latest.history, hour: shift(latest.history.hour, hourEnd, HOUR), day: shift(latest.history.day, dayEnd, DAY) } } };
  const r = sizes.young;
  return {
    ...app,
    history: { hour: make(sizes.hours, hourEnd, HOUR, history.hour), day: make(sizes.days, dayEnd, DAY, history.day) },
    latest: { ...latest, history: { hour: make(r.hours, hourEnd, HOUR, latest.history.hour), day: make(r.days, dayEnd, DAY, latest.history.day), young: r.days < 7 } },
  };
}

const demo = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'demo-data.json'), 'utf8'));
const allPanels = (d) => d.panels.flatMap((p) => [p, ...(p.panels ?? [])]);
const queries = () => allPanels(buildDashboard()).filter((p) => p.targets).map((p) => [p.title || p.fieldConfig.defaults.displayName || `panel ${p.id}`, p.targets[0].rawSql]);

test('grafana/dashboards/morning-deck.json is up to date (run `npm run grafana`)', () => {
  assert.equal(readFileSync(DASHBOARD_FILE, 'utf8'), dashboardJson());
});

test('the dashboard: the brief on the left, the sections on the right, collapsed detail rows, unique ids and no overlaps', () => {
  const d = buildDashboard();
  const rows = d.panels.filter((p) => p.type === 'row');
  assert.deepEqual(rows.map((r) => [r.title, r.collapsed]),
    [['Pull request details', true], ['Crash details', true], ['Incident details', true], ['Honeycomb details', true], ['Pipeline details', true], ['Data health', true]]);
  const top = d.panels.filter((p) => p.type !== 'row');
  const brief = top[0].gridPos;
  assert.deepEqual([brief.x, brief.y], [0, 0], 'the brief is the column on the left');
  assert.equal(d.timepicker.hidden, true, 'no control bar');
  for (const c of [top[0].options.content, top[0].options.defaultContent]) assert.match(c, /class="refresh"/, 'the brief has the refresh button');
  assert.match(top[0].options.afterRender, /context\.grafana\?\.refresh/);
  assert.equal(brief.h, rows[0].gridPos.y, 'the brief is as high as the screen part');
  for (const p of top.slice(1)) assert.ok(p.gridPos.x >= brief.w, `${p.title} is right of the brief`);
  assert.deepEqual(top.map((p) => p.title).filter(Boolean), ['Crashlytics · all versions', 'Crashlytics · latest release', 'Pull requests', 'Pipelines', 'Incidents', 'Honeycomb · SLOs', 'Honeycomb · queries']);
  // the range chooser is the first card of the right column, as wide as the column, above the Crashlytics cards
  const chooser = top[1];
  assert.equal(chooser.title, '');
  assert.deepEqual([chooser.gridPos.x, chooser.gridPos.y, chooser.gridPos.w], [brief.w, 0, 24 - brief.w]);
  // the 2 crash cards share one line, half each, under the chooser; they draw their graphs and link to their own panel view
  const crash = top.filter((p) => p.title.startsWith('Crashlytics'));
  const crashY = chooser.gridPos.y + chooser.gridPos.h;
  assert.deepEqual(crash.map((c) => [c.gridPos.x, c.gridPos.y, c.gridPos.w]), [[brief.w, crashY, (24 - brief.w) / 2], [brief.w + (24 - brief.w) / 2, crashY, (24 - brief.w) / 2]]);
  for (const c of crash) {
    assert.ok(c.options.content.includes(`(expanded ${c.id})`) && c.options.content.includes(`{{viewUrl ${c.id} true}}`), c.title);
    assert.match(c.options.afterRender, /querySelectorAll\('\.mdk \.chart'\)/, c.title);
    assert.match(c.targets[0].rawSql, /AS users_series,[\s\S]*AS anr_series/, c.title);
    // one threshold from config.json (through the snapshot) for the colors and the red line
    assert.match(c.targets[0].rawSql, /COALESCE\(a\.crash_free_min, 90\) AS users_limit, COALESCE\(a\.anr_max, 1\) AS anr_limit/, c.title);
    assert.match(c.targets[0].rawSql, /t\.crash_free_users > COALESCE\(a\.crash_free_min, 90\)/, c.title);
    assert.match(c.targets[0].rawSql, /t\.anr_rate <= COALESCE\(a\.anr_max, 1\)/, c.title);
  }
  assert.ok(!top.some((p) => p.type === 'timeseries'), 'no Grafana graphs on the screen part: they zoom');
  // pull requests, pipelines and incidents share the next line; the PR card opens its own panel view with the tables
  const [prs, pipes, sla] = top.slice(4);
  assert.deepEqual([prs.gridPos.x, sla.gridPos.x, prs.gridPos.y], [brief.w, brief.w + (24 - brief.w) / 2, crashY + crash[0].gridPos.h]);
  // Honeycomb: the SLOs and the queries share the last line of the screen part
  const [slos, hcQueries] = top.slice(7);
  assert.deepEqual([slos.gridPos.x, hcQueries.gridPos.x, slos.gridPos.y], [brief.w, brief.w + (24 - brief.w) / 2, prs.gridPos.y + prs.gridPos.h]);
  assert.equal(slos.gridPos.y + slos.gridPos.h, brief.h, 'the Honeycomb cards end with the screen part');
  assert.match(slos.targets[0].rawSql, /FROM grafana_honeycomb_slos ORDER BY rank/);
  assert.match(hcQueries.targets[0].rawSql, /FROM grafana_honeycomb_queries q ORDER BY q\.rank/);
  // pipelines: right of the PR card, the 2 share the left half (pipelines: half of it, rounded up); ring, chips, run list
  const halfW = (24 - brief.w) / 2;
  assert.deepEqual([prs.gridPos.w, pipes.gridPos.x, pipes.gridPos.y, pipes.gridPos.w], [halfW - Math.ceil(halfW / 2), brief.w + prs.gridPos.w, prs.gridPos.y, Math.ceil(halfW / 2)]);
  assert.match(pipes.options.content, /class="ring"[^>]*data-runs="\{\{ring\}\}"/);
  assert.match(pipes.options.afterRender, /createElementNS/, 'the afterRender draws the ring');
  assert.ok(pipes.options.content.includes(`(expanded ${pipes.id})`) && pipes.options.content.includes(`{{viewUrl ${pipes.id} true}}`));
  assert.deepEqual([...pipes.options.content.matchAll(/data-filter="(\w+)" aria-pressed="(\w+)"/g)].map((m) => [m[1], m[2]]), [['all', 'true'], ['succeeded', 'false'], ['failed', 'false']], 'chips are buttons with aria-pressed');
  assert.match(pipes.options.content, /<button type="button" class="chip none pf"/);
  assert.match(pipes.options.afterRender, /aria-pressed/);
  assert.match(pipes.options.content, /Azure DevOps/);
  assert.match(pipes.targets[0].rawSql, /finished_at > now\(\) - interval '\$\{range\}'/, 'the card follows the range variable');
  assert.match(top[0].targets[0].rawSql, /interval '\$\{range\}'/, 'so does the brief');
  // no panel of the screen part overlaps another one
  const rects = top.map((p) => p.gridPos);
  rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => {
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `panels overlap: ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
  }));
  assert.ok(prs.options.content.includes(`(expanded ${prs.id})`) && prs.options.content.includes(`{{viewUrl ${prs.id} true}}`));
  assert.match(prs.targets[0].rawSql, /reviewer_votes, action/);
  // the build buttons: in my rows only, with a click handler and the webhook URL as a hidden dashboard variable
  const mine = prs.options.content.match(/<div class="prt mine[\s\S]*?<div class="prt review/)[0];
  assert.match(mine, /\{\{#with \(act action\)\}\}<span class="act"/);
  assert.equal(prs.options.content.split('(act action)').length, 2, 'only my PRs have a build button');
  assert.match(prs.options.afterRender, /querySelectorAll\('\.mdk \.act'\)/);
  assert.match(prs.options.afterRender, /replaceVariables\('\$\{action_url\}'\)/);
  const v = buildDashboard().templating.list.find((x) => x.name === 'action_url');
  assert.deepEqual([v.type, v.hide, v.query], ['constant', 2, 'http://localhost:5678/webhook/morning-deck/action']);
});

test('the range variable and the range chooser card', () => {
  const d = buildDashboard();
  const range = d.templating.list.find((x) => x.name === 'range');
  assert.deepEqual([range.type, range.hide, range.multi, range.current.value], ['custom', 2, false, '7d'], 'hidden, with the default 7 days');
  assert.deepEqual(range.options.map((o) => [o.value, o.text]), [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']]);
  assert.equal(range.query, 'Last 24 hours : 24h, Last 7 days : 7d, Last 30 days : 30d, Last 90 days : 90d');
  assert.deepEqual(range.options.filter((o) => o.selected).map((o) => o.value), ['7d']);
  assert.equal(d.timepicker.hidden, true, 'the time picker stays hidden');
  const chooser = d.panels[1];
  assert.equal(chooser.targets[0].rawSql, "SELECT '${range}' AS range", 'the card reads the current value from its query');
  assert.match(chooser.options.content, /role="radiogroup"/);
  assert.equal(chooser.options.content.match(/role="radio"/g).length, 4);
  assert.deepEqual([...chooser.options.content.matchAll(/data-value="(\w+)"/g)].map((m) => m[1]), ['24h', '7d', '30d', '90d'], 'the segments are the variable values');
  assert.deepEqual([...chooser.options.content.matchAll(/<span>(\w+)<\/span>/g)].map((m) => m[1]), ['hourly', 'hourly', 'daily', 'daily']);
  assert.match(chooser.options.afterRender, /locationService/);
  assert.match(chooser.options.afterRender, /'var-range'/);
  assert.match(chooser.options.styles, /prefers-reduced-motion/);
  // the users and sessions graph follows the variable: its relative time is the variable
  const users = allPanels(d).find((p) => p.title === 'Users and sessions');
  assert.equal(users.timeFrom, '${range}');
});

test('the card helpers are valid JavaScript and every card template has a root with the theme class', () => {
  const cards = allPanels(buildDashboard()).filter((p) => p.type === 'marcusolsson-dynamictext-panel');
  assert.ok(cards.length >= 5);
  for (const c of cards) {
    assert.doesNotThrow(() => new Function('context', c.options.helpers));
    if (c.options.afterRender) assert.doesNotThrow(() => new Function('context', c.options.afterRender));
    assert.match(c.options.content, /^<div class="mdk [a-z]+ \{\{mode\}\}[^"]*">/);
    assert.doesNotMatch(c.options.content, /\n/, 'templates are one line, so Markdown does not change them');
  }
});

test('every expanded card view has the back link at the top, before the content', () => {
  const cards = allPanels(buildDashboard()).filter((p) => p.type === 'marcusolsson-dynamictext-panel' && /\(expanded \d+\)/.test(p.options.content));
  assert.ok(cards.length >= 3);
  for (const c of cards) {
    const html = c.options.content;
    const back = html.search(/\{\{viewUrl \d+ false\}\}/);
    assert.ok(back > 0, `${c.title}: no back link`);
    const content = html.indexOf('{{#each', html.search(/\(expanded \d+\)/));
    assert.ok(content === -1 || back < content, `${c.title}: the back link is not at the top`);
  }
});

test('the dashboard reads only the Grafana views', () => {
  for (const [title, sql] of queries()) {
    assert.doesNotMatch(sql, /panel_state|crash_metrics/, title);
    // the range chooser reads no table: it only returns the value of the variable
    if (sql !== "SELECT '${range}' AS range") assert.match(sql, /\bgrafana_\w+\b/, title);
  }
});

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
const available = docker(['info']).status === 0;
const name = `morning-deck-grafana-test-${randomBytes(4).toString('hex')}`;
let started = false;
after(() => {
  if (started) docker(['rm', '-f', '-v', name]);
});

const psql = (user, text, vars = []) => docker(['exec', '-i', '-e', 'PGPASSWORD=ro-test', name, 'psql', '-h', '127.0.0.1', '-U', user, '-d', 'morning_deck',
  '-v', 'ON_ERROR_STOP=1', ...vars, '-q', '-t', '-A', '-F', '|'], text);
const sql = (text, user = 'morning_deck', vars) => {
  const r = psql(user, text, vars);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('every dashboard query runs as grafana_ro, and grafana_ro cannot write', { skip: !available && 'Docker is not available' }, async (t) => {
  const run = docker(['run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=morning_deck', '-e', 'POSTGRES_DB=morning_deck', 'postgres:16-alpine']);
  if (run.status !== 0) return t.skip(`cannot start postgres:16-alpine: ${run.stderr.trim()}`);
  started = true;
  let ready = 0;
  for (let i = 0; i < 60 && ready < 2; i++) {
    ready = psql('morning_deck', 'select 1').status === 0 ? ready + 1 : 0;
    if (ready < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(ready, 2, 'postgres did not start');

  // Like the grafana-init service: schema, then views and role. Twice, because it runs at each start.
  const init = readFileSync(join(ROOT, 'db', 'schema.sql'), 'utf8') + '\n' + readFileSync(join(ROOT, 'db', 'grafana.sql'), 'utf8');
  sql(init, 'morning_deck', ['-v', 'grafana_password=ro-test']);
  sql(init, 'morning_deck', ['-v', 'grafana_password=ro-test']);

  const rawBrief = () => buildDashboard().panels[0].targets[0].rawSql;
  const brief = () => rawBrief().replaceAll('${range}', '7d'); // the default range
  assert.match(sql(brief(), 'grafana_ro'), /^\?\|No data yet\|/, 'before the first run the brief says so');

  const store = Object.fromEntries(buildWorkflow(exampleConfig).nodes
    .filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
  const withData = (query, data) => query.replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);
  const now = new Date().toISOString();
  const { crash, incidents, honeycomb, pipelines, ...prs } = demo;
  sql(withData(store['Store PRs'], { ...prs, generatedAt: now, repos: [...prs.repos, { label: 'Broken', error: 'HTTP 401', mine: [], review: [] }] }));
  sql(withData(store['Store incidents'], { ...incidents, generatedAt: now }));
  sql(withData(store['Store honeycomb'], { ...honeycomb, generatedAt: now }));
  // the demo runs are from the past: move them so that the newest run finished 2 hours ago
  const shift = Date.now() - Date.parse('2026-11-22T10:00:00Z');
  const move = (t) => (t ? iso(Date.parse(t) + shift) : t);
  sql(withData(store['Store pipelines'], { ...pipelines, generatedAt: now, runs: pipelines.runs.map((r) => ({ ...r, startedAt: move(r.startedAt), finishedAt: move(r.finishedAt) })) }));
  // the demo history is from the past: move it so that its last point is now
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a) => retime(a, Date.now())) }));

  const counts = (q) => sql(q, 'grafana_ro');
  assert.equal(counts("select count(*) from grafana_prs where list = 'mine'"), '3');
  assert.equal(counts("select count(*) from grafana_prs where list = 'review'"), '3');
  assert.equal(counts("select string_agg(key || ':' || sla_state, ',' order by key) from grafana_incidents"), 'SD-1188:paused,SD-1201:due soon,SD-1210:breached,SD-1214:ok');
  assert.equal(counts("select count(*) from grafana_crash_issues where kind = 'top'"), '2');
  assert.equal(counts("select count(*) from grafana_crash_issues where kind = 'all' and version is null"), '3');
  assert.equal(counts("select reviewer_votes::text from grafana_prs where pr_id = 102"), '[{"name": "Sam Lee", "vote": -5}]');
  // the build button: Rerun a failed build, Run build when there is none, nothing when the build is OK or in review
  assert.equal(counts("select string_agg(pr_id || ':' || coalesce(action->>'label', '-'), ',' order by pr_id) from grafana_prs where list = 'mine'"),
    '101:-,102:Rerun,103:Run build');
  assert.equal(counts("select action->'params'->>'action' || '|' || (action->'params'->>'buildId') || '|' || (action->'params'->>'org') from grafana_prs where pr_id = 102"),
    'rerun|9|example');
  assert.equal(counts("select concat_ws('|', action->'params'->>'definitionId', action->'params'->>'prId') from grafana_prs where pr_id = 103"), '1|103');
  assert.equal(counts("select count(*) from grafana_prs where list = 'review' and action is not null"), '0');
  assert.equal(counts("select concat_ws('|', users, release_users, release_crash_free_sessions, version) from grafana_crash_apps where app = 'Android PROD'"),
    '52000|8100|99.92|3.4.0-1a2b3c4d');
  assert.equal(counts('select string_agg(person || \':\' || incidents, \',\' order by person) from grafana_incident_others'), 'Kim Novak:2,Sam Lee:1');
  assert.equal(counts('select source || \': \' || message from grafana_errors'), 'Broken: HTTP 401');
  // Honeycomb: the SLOs in the order of the snapshot (worst first), and the queries with their groups
  assert.equal(counts("select string_agg(state || ':' || budget_remaining, ',' order by rank) from grafana_honeycomb_slos"), 'triggered:-95.3,ok:-64.5,ok:18.3,ok:98.6');
  assert.equal(counts("select string_agg(label || ':' || time_window || ':' || total, ',' order by rank) from grafana_honeycomb_queries"), 'Android failing requests:24h:186,iOS failing requests:24h:1013');
  assert.equal(counts("select string_agg(query_rank || '.' || rank || ':' || value, ',' order by query_rank, rank) from grafana_honeycomb_rows"), '1.1:84,1.2:58,1.3:44,2.1:997,2.2:16');

  // pipelines: partial counts as succeeded, canceled is kept, the duration is in seconds
  assert.equal(counts("select string_agg(pipeline || ':' || result || ':' || n, ',' order by pipeline, result) from (select pipeline, result, count(*) n from grafana_pipeline_runs group by 1, 2) c"),
    'Android CI:canceled:1,Android CI:failed:4,Android CI:succeeded:6,iOS CI:failed:1,iOS CI:succeeded:9');
  assert.equal(counts("select count(*) from grafana_pipeline_runs where partial"), '1');
  assert.equal(counts("select concat_ws('|', duration_s, requested_by, branch) from grafana_pipeline_runs where run_id = 5001"), '840|Alex Demo|develop');
  assert.equal(counts("select string_agg(pipeline || ':' || fail_warn || ':' || fail_bad, ',' order by pipeline) from grafana_pipelines"), 'Android CI:0.1:0.25,iOS CI:0.1:0.25');
  assert.equal(counts("select count(*) from grafana_updates where panel = 'Pipelines'"), '1');

  assert.deepEqual(sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|')[1]), [
    'SD-1210 breached its SLA', 'Android CI: 33% of runs failed', 'Build failed: Fix crash when the route has no waypoints', 'No fresh data: Pull requests',
    'SLO burn alert: Shop: Payment endpoints available and fast', 'iOS CI: 10% of runs failed', 'ANR rate is 1.17%, above 1%', 'SD-1201 is due in 5h 10m',
  ], 'the brief: most urgent first, at most 8; pipelines by failure rate (7 days: Android 3 of 9, iOS 1 of 10)');
  assert.equal(sql(brief(), 'grafana_ro').split('\n')[0].split('|')[5], '11', 'the brief counts all items');
  assert.match(sql(brief(), 'grafana_ro'), /\|3 of 9 runs · last 7 days\|/);
  assert.match(sql(brief(), 'grafana_ro'), /\|1 of 10 runs · last 7 days\|/);

  for (const [title, query] of queries()) {
    const text = query.replaceAll('${range}', '7d').replaceAll(/\$__timeFilter\(([\w.]+)\)/g, "$1 > now() - interval '2 days'");
    const r = psql('grafana_ro', text);
    assert.equal(r.status, 0, `${title}: ${r.stderr}`);
    assert.notEqual(r.stdout.trim(), '', `${title} returns no rows with demo data`);
  }

  // The pipelines card and the brief per range: the run of 40 days ago counts only in 90 days
  const pipelineCounts = (range) => {
    const rows = asJsonRange(card('Pipelines'), range).filter((r) => r.run_id !== null);
    return ['failed', 'succeeded', 'canceled'].map((x) => rows.filter((r) => r.result === x).length);
  };
  const briefAt = (range) => sql(rawBrief().replaceAll('${range}', range), 'grafana_ro').split('\n').map((l) => l.split('|')[1]);
  const asJsonRange = (query, range) => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${query.replaceAll('${range}', range)}) q`, 'grafana_ro'));
  const card = (title) => allPanels(buildDashboard()).find((p) => p.title === title).targets[0].rawSql;
  // [failed, succeeded, canceled] of both pipelines
  assert.deepEqual(pipelineCounts('24h'), [2, 8, 1], '24 hours');
  assert.deepEqual(pipelineCounts('7d'), [4, 15, 1], '7 days');
  assert.deepEqual(pipelineCounts('90d'), [5, 15, 1], '90 days: the old failed run is in');
  assert.ok(briefAt('90d').includes('Android CI: 40% of runs failed'), '90 days: Android CI 4 of 10');
  assert.ok(briefAt('24h').includes('Android CI: 33% of runs failed') && !briefAt('24h').includes('iOS CI: 10% of runs failed'), '24 hours: only Android CI, 2 of 6');

  // Every crash query once per range value: the points and the step (hour or day) that the graphs get.
  // Android: all versions with 90 days, and a release of 3 days (young). iOS: a release of 40 days (not young).
  const clock = Date.now();
  const android = retime(crash.apps[0], clock, { hours: 168, days: 90, young: { hours: 72, days: 3 } });
  const ios = { ...retime(crash.apps[0], clock, { hours: 168, days: 90, young: { hours: 168, days: 40 } }), label: 'iOS PROD' };
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: new Date().toISOString(), apps: [android, ios] }));
  const dashboard = buildDashboard();
  const cardSql = (title) => allPanels(dashboard).find((p) => p.title === title).targets[0].rawSql;
  const asJson = (query, range) => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${query.replaceAll('${range}', range)}) q`, 'grafana_ro'));
  const stepOf = (series) => (series.length < 2 ? null : (series[1][0] - series[0][0]) / 3600000 === 1 ? 'hour' : (series[1][0] - series[0][0]) / 86400000 === 1 ? 'day' : 'other');
  const expected = {
    // range: [all versions: points, step], [young release: points, step], [old release: points, step]
    '24h': [[24, 'hour'], [24, 'hour'], [24, 'hour']],
    '7d': [[168, 'hour'], [72, 'hour'], [168, 'hour']],
    '30d': [[30, 'day'], [72, 'hour'], [30, 'day']],
    '90d': [[90, 'day'], [72, 'hour'], [40, 'day']],
  };
  for (const [range, [all, young, old]] of Object.entries(expected)) {
    const everything = asJson(cardSql('Crashlytics · all versions'), range).find((r) => r.app === 'Android PROD');
    const release = asJson(cardSql('Crashlytics · latest release'), range);
    for (const [series, want, what] of [
      [everything.users_series, all, `all versions, ${range}`],
      [everything.anr_series, all, `all versions ANR, ${range}`],
      [release.find((r) => r.app === 'Android PROD').users_series, young, `young release, ${range}`],
      [release.find((r) => r.app === 'Android PROD').anr_series, young, `young release ANR, ${range}`],
      [release.find((r) => r.app === 'iOS PROD').users_series, old, `old release, ${range}`],
    ]) assert.deepEqual([series.length, stepOf(series)], want, what);
    assert.deepEqual(asJson("SELECT '${range}' AS range", range), [{ range }]);
    // the subtitle names the range and the step
    const text = (r) => r.range_text;
    assert.equal(text(everything), { '24h': 'last 24 hours, hourly', '7d': 'last 7 days, hourly', '30d': 'last 30 days, daily', '90d': 'last 90 days, daily' }[range]);
    assert.equal(text(release.find((r) => r.app === 'Android PROD')), { '24h': 'last 24 hours, hourly', '7d': 'last 7 days, hourly', '30d': 'last 30 days, hourly', '90d': 'last 90 days, hourly' }[range]);
    assert.equal(text(release.find((r) => r.app === 'iOS PROD')), { '24h': 'last 24 hours, hourly', '7d': 'last 7 days, hourly', '30d': 'last 30 days, daily', '90d': 'last 90 days, daily' }[range]);
    // the graph "Users and sessions": the same points and step, for each app
    const graph = asJson(cardSql('Users and sessions'), range);
    const users = graph.filter((r) => r.metric === 'Android PROD · users');
    assert.deepEqual([users.length, graph.filter((r) => r.metric === 'iOS PROD · sessions').length], [all[0], all[0]], `users and sessions, ${range}`);
    assert.equal(stepOf(users.map((r) => [Date.parse(r.time), 0])), all[1], `users and sessions step, ${range}`);
  }
  assert.equal(sql("select count(*) from pg_class where relname = 'crash_metrics'"), '0');

  for (const write of ["insert into panel_state values ('x', '{}', now())", 'select * from panel_state']) {
    assert.notEqual(psql('grafana_ro', write).status, 0, `grafana_ro must not run: ${write}`);
  }
});
