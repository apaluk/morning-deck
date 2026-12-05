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
    [['Pull request details', true], ['Crash details', true], ['Incident details', true], ['Data health', true]]);
  const top = d.panels.filter((p) => p.type !== 'row');
  const brief = top[0].gridPos;
  assert.deepEqual([brief.x, brief.y], [0, 0], 'the brief is the column on the left');
  assert.equal(d.timepicker.hidden, true, 'no control bar');
  for (const c of [top[0].options.content, top[0].options.defaultContent]) assert.match(c, /class="refresh"/, 'the brief has the refresh button');
  assert.match(top[0].options.afterRender, /context\.grafana\?\.refresh/);
  assert.equal(brief.h, rows[0].gridPos.y, 'the brief is as high as the screen part');
  for (const p of top.slice(1)) assert.ok(p.gridPos.x >= brief.w, `${p.title} is right of the brief`);
  assert.deepEqual(top.map((p) => p.title).filter(Boolean), ['Crashlytics · all versions', 'Crashlytics · latest release', 'Pull requests', 'Incidents']);
  // the 2 crash cards share one line, half each; they draw their graphs and link to their own panel view
  const crash = top.filter((p) => p.title.startsWith('Crashlytics'));
  assert.deepEqual(crash.map((c) => [c.gridPos.x, c.gridPos.y, c.gridPos.w]), [[brief.w, 0, (24 - brief.w) / 2], [brief.w + (24 - brief.w) / 2, 0, (24 - brief.w) / 2]]);
  for (const c of crash) {
    assert.ok(c.options.content.includes(`(expanded ${c.id})`) && c.options.content.includes(`{{viewUrl ${c.id} true}}`), c.title);
    assert.match(c.options.afterRender, /querySelectorAll\('\.mdk \.chart'\)/, c.title);
    assert.match(c.targets[0].rawSql, /AS users_series,[\s\S]*AS anr_series/, c.title);
    assert.match(c.targets[0].rawSql, /98\.91 AS users_limit, 0\.47 AS anr_limit/, c.title);
  }
  assert.ok(!top.some((p) => p.type === 'timeseries'), 'no Grafana graphs on the screen part: they zoom');
  // pull requests and incidents share the next line; the PR card opens its own panel view with the tables
  const [prs, sla] = top.slice(3);
  assert.deepEqual([prs.gridPos.x, sla.gridPos.x, prs.gridPos.y], [brief.w, brief.w + (24 - brief.w) / 2, crash[0].gridPos.h]);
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

test('the dashboard reads only the Grafana views and crash_metrics', () => {
  for (const [title, sql] of queries()) {
    assert.doesNotMatch(sql, /panel_state/, title);
    assert.match(sql, /\b(grafana_\w+|crash_metrics)\b/, title);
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

  const brief = () => buildDashboard().panels[0].targets[0].rawSql;
  assert.match(sql(brief(), 'grafana_ro'), /^\?\|No data yet\|/, 'before the first run the brief says so');

  const store = Object.fromEntries(buildWorkflow(exampleConfig).nodes
    .filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
  const withData = (query, data) => query.replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);
  const now = new Date().toISOString();
  const { crash, incidents, ...prs } = demo;
  sql(withData(store['Store PRs'], { ...prs, generatedAt: now, repos: [...prs.repos, { label: 'Broken', error: 'HTTP 401', mine: [], review: [] }] }));
  sql(withData(store['Store incidents'], { ...incidents, generatedAt: now }));
  // demo apps have no appId; crash_metrics needs one
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a) => ({ appId: 'app-1', ...a })) }));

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

  assert.deepEqual(sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|')[1]), [
    'SD-1210 breached its SLA', 'Build failed: Fix crash when the route has no waypoints', 'No fresh data: Pull requests', 'ANR rate is 1.17%, above 1%',
    'SD-1201 is due in 5h 10m', '3 pull requests wait for your review', 'Merge “Offline map download for selected regions”', '2 unassigned incidents',
  ], 'the brief: most urgent first, at most 8');
  assert.equal(sql(brief(), 'grafana_ro').split('\n')[0].split('|')[5], '8', 'the brief counts all items');

  for (const [title, query] of queries()) {
    const text = query.replaceAll(/\$__timeFilter\(([\w.]+)\)/g, "$1 > now() - interval '2 days'");
    const r = psql('grafana_ro', text);
    assert.equal(r.status, 0, `${title}: ${r.stderr}`);
    assert.notEqual(r.stdout.trim(), '', `${title} returns no rows with demo data`);
  }

  for (const write of ["insert into panel_state values ('x', '{}', now())", 'delete from crash_metrics', 'select * from panel_state']) {
    assert.notEqual(psql('grafana_ro', write).status, 0, `grafana_ro must not run: ${write}`);
  }
});
