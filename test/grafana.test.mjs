// The Grafana dashboard: the JSON is up to date, and every query runs as the read-only role grafana_ro against
// demo data in a throwaway postgres:16-alpine container. The container part is skipped without Docker.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { buildWorkflow } from '../scripts/build.mjs';
import { briefIcons, buildDashboard, dashboardJson, DASHBOARD_FILE } from '../scripts/grafana.mjs';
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
// The Google Play cards have no Grafana title: their title is the first text of the card
const rolloutCard = (d = buildDashboard()) => allPanels(d).find((p) => p.options?.content?.startsWith('<div class="mdk play '));
// The cards have no Grafana title: the title is in the title bar of the card (class ttl). It can have Handlebars.
const cardName = (p) => p.options?.content?.match(/<span class="ttl one">([^<]+)</)?.[1] || '';
const byName = (name, d = buildDashboard()) => allPanels(d).find((p) => cardName(p) === name);
const CRASH_ALL = 'Crashlytics · All versions';
const CRASH_RELEASE = 'Crashlytics · Release {{version}}';
const PIPES = 'Pipelines{{#if names}} · {{names}}{{/if}}';
const SPRINT = 'Sprint · {{sprint}}';
const queries = () => [
  ...allPanels(buildDashboard()).filter((p) => p.targets).map((p) => [cardName(p) || p.fieldConfig.defaults.displayName || `panel ${p.id}`, p.targets[0].rawSql]),
  ...buildDashboard().templating.list.filter((v) => v.type === 'query').map((v) => [`variable ${v.name}`, v.query]),
];

test('grafana/dashboards/morning-deck.json is up to date (run `npm run grafana`)', () => {
  assert.equal(readFileSync(DASHBOARD_FILE, 'utf8'), dashboardJson());
});

test('the dashboard description names all panels, also Google Play', () => {
  assert.match(buildDashboard().description, /Pull requests, pipelines, Crashlytics, incidents, Google Play, Honeycomb and the sprint/);
});

test('the dashboard JSON has no carriage returns (a CRLF working tree does not leak into it)', () => {
  assert.doesNotMatch(dashboardJson(), /\r|\\r/);
});

test('the dashboard: the brief on the left, the sections on the right, no rows, unique ids and no overlaps', () => {
  const d = buildDashboard();
  const rows = d.panels.filter((p) => p.type === 'row');
  assert.deepEqual(rows, [], 'no detail rows: the dashboard is one screen of cards');
  assert.ok(d.panels.every((p) => p.type === 'marcusolsson-dynamictext-panel'), 'only cards');
  const top = d.panels.filter((p) => p.type !== 'row');
  const brief = top[0].gridPos;
  assert.deepEqual([brief.x, brief.y], [0, 0], 'the brief is the column on the left');
  assert.equal(d.timepicker.hidden, true, 'no control bar');
  for (const c of [top[0].options.content, top[0].options.defaultContent]) assert.match(c, /class="refresh"/, 'the brief has the refresh button');
  // the Setup button of the brief opens the always-on setup page: its address is a hidden variable
  for (const c of [top[0].options.content, top[0].options.defaultContent]) assert.match(c, /<a class="setup" target="_blank"/, 'the brief has the Setup button');
  assert.match(top[0].options.afterRender, /replaceVariables\('\$\{setup_url\}'\)/);
  assert.deepEqual(d.templating.list.filter((v) => v.name === 'setup_url').map((v) => [v.type, v.hide, v.query]), [['constant', 2, 'http://localhost:5680']]);
  // the user can move, resize and remove cards in Grafana; Grafana does not load the dashboard from the file
  assert.equal(d.editable, true);
  const provider = readFileSync(join(ROOT, 'grafana', 'provisioning', 'dashboards', 'morning-deck.yml'), 'utf8');
  assert.match(provider, /path: \/etc\/grafana\/provisioning\/dashboards\/none\n/, 'the provider reads an empty folder');
  assert.match(provider, /disableDeletion: false/, 'so Grafana deletes the dashboard that an earlier version loaded from the file');
  const compose = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /\n  setup:\n[\s\S]*?"127\.0\.0\.1:\$\{SETUP_PORT:-5680\}:\$\{SETUP_PORT:-5680\}"/, 'the setup page is published on this computer only');
  assert.match(top[0].options.afterRender, /context\.grafana\?\.refresh/);
  assert.equal(brief.h, Math.max(...top.map((p) => p.gridPos.y + p.gridPos.h)), 'the brief is as high as the right side');
  for (const p of top.slice(1)) assert.ok(p.gridPos.x >= brief.w, `${cardName(p)} is right of the brief`);
  // no card has a Grafana title; every card except the brief and the range chooser has the title bar
  assert.ok(top.every((p) => p.title === ''), 'no Grafana titles');
  for (const p of top.slice(2)) {
    assert.match(p.options.content, /<div class="ttl-bar">/, `${cardName(p)}: the title bar`);
    assert.match(p.options.defaultContent, /<div class="ttl-bar">(<span class="pl-logo" aria-hidden="true"><\/span>)?<span class="ttl one">[^<{]+<\/span>/, `${cardName(p)}: the empty card has the title bar`);
    // the links are in the title bar, not in the card
    assert.doesNotMatch(p.options.content, /class="(cc-foot|ring-foot|inc-head|pl-top|cc-head)"|Open in Jira/, cardName(p));
  }
  // the Play card has no Grafana title: its title is in the card (with the Play logo), as in the mock-up
  assert.deepEqual(top.map(cardName).filter(Boolean), [CRASH_ALL, CRASH_RELEASE, 'Pull requests', PIPES, 'Incidents',
    'Release Rollout – Google Play', SPRINT, 'Honeycomb · SLOs', 'Honeycomb · queries']);
  // the range chooser is the first card of the right column, as wide as the column, above the Crashlytics cards
  const chooser = top[1];
  assert.equal(chooser.title, '');
  assert.deepEqual([chooser.gridPos.x, chooser.gridPos.y, chooser.gridPos.w], [brief.w, 0, 24 - brief.w]);
  // the 2 crash cards share one line, half each, under the chooser; they draw their graphs and link to the Firebase console
  const crash = top.filter((p) => cardName(p).startsWith('Crashlytics'));
  const crashY = chooser.gridPos.y + chooser.gridPos.h;
  assert.deepEqual(crash.map((c) => [c.gridPos.x, c.gridPos.y, c.gridPos.w]), [[brief.w, crashY, (24 - brief.w) / 2], [brief.w + (24 - brief.w) / 2, crashY, (24 - brief.w) / 2]]);
  for (const c of crash) {
    assert.ok(c.options.content.includes('<a class="ttl-link" href="{{link}}"') && !c.options.content.includes(`{{viewUrl ${c.id} true}}`), cardName(c));
    assert.ok(!/Top crashes|Numbers:/.test(c.options.content), cardName(c));
    assert.match(c.targets[0].rawSql, /AS link/, cardName(c));
    assert.match(c.options.afterRender, /querySelectorAll\('\.mdk \.chart'\)/, cardName(c));
    assert.match(c.targets[0].rawSql, /AS users_series,[\s\S]*AS anr_series/, cardName(c));
    // one threshold from config.json (through the snapshot) for the colors and the red line
    assert.match(c.targets[0].rawSql, /COALESCE\(a\.crash_free_min, 90\) AS users_limit, COALESCE\(a\.anr_max, 1\) AS anr_limit/, cardName(c));
    assert.match(c.targets[0].rawSql, /t\.crash_free_users > COALESCE\(a\.crash_free_min, 90\)/, cardName(c));
    assert.match(c.targets[0].rawSql, /t\.anr_rate <= COALESCE\(a\.anr_max, 1\)/, cardName(c));
  }
  assert.ok(!top.some((p) => p.type === 'timeseries'), 'no Grafana graphs on the screen part: they zoom');
  // pull requests, pipelines and incidents share the next line; the PR card opens its own panel view with the tables
  const [prs, pipes, sla] = top.slice(4);
  assert.deepEqual([prs.gridPos.x, prs.gridPos.y], [brief.w, crashY + crash[0].gridPos.h]);
  // Google Play Release Rollout and Sprint share the line under pull requests and incidents, half each (1 to 1)
  const playY = sla.gridPos.y + sla.gridPos.h;
  const halfW = (24 - brief.w) / 2;
  const [, sprint, slos, hcQueries] = top.slice(7);
  assert.deepEqual(rolloutCard(d).gridPos, { x: brief.w, y: playY, w: halfW, h: 6 });
  assert.deepEqual(sprint.gridPos, { x: brief.w + halfW, y: playY, w: halfW, h: 6 });
  assert.deepEqual(rolloutCard(d).gridPos, { x: 6, y: 13, w: 9, h: 6 });
  assert.equal(top.length, 11, 'the brief, the chooser, 2 crash cards, pull requests, pipelines, incidents, the Play card, the sprint and 2 Honeycomb cards');
  // Honeycomb: the SLOs and the queries share the last line, under Google Play and Sprint, and end with the screen part
  assert.deepEqual([slos.gridPos.x, hcQueries.gridPos.x, slos.gridPos.y, hcQueries.gridPos.y], [brief.w, brief.w + halfW, playY + 6, playY + 6]);
  assert.equal(slos.gridPos.y + slos.gridPos.h, brief.h, 'the Honeycomb cards end at the bottom of the screen part');
  assert.equal(brief.h, 24, 'the screen part: 1 + 7 + 5 + 6 (Play and Sprint) + 5 (Honeycomb)');
  assert.equal(sprint.targets[0].rawSql.includes("platform = '${platform}'"), true, 'the card follows the variable');
  assert.match(sprint.options.afterRender, /'var-platform'/);
  assert.deepEqual([...sprint.options.content.matchAll(/data-value="(\w+)"/g)].map((m) => m[1]), ['all', 'android', 'ios', 'bff', 'mine'], 'the chips are the variable values');
  assert.match(sprint.options.content, /data-value="mine"[^>]*>Mine <i>\{\{mine_tickets\}\}<\/i>/, 'the Mine chip has its count');
  assert.match(sprint.targets[0].rawSql, /WHERE platform = 'mine'\) AS mine_tickets/);
  assert.match(slos.targets[0].rawSql, /FROM grafana_honeycomb_slos ORDER BY rank/);
  assert.match(hcQueries.targets[0].rawSql, /FROM grafana_honeycomb_queries q ORDER BY q\.rank/);
  // pipelines: right of the PR card; ring, chips, run list
  // pull requests and pipelines are the same width (half of the half, rounded up); the incidents take the rest of the row
  assert.deepEqual([prs.gridPos.w, pipes.gridPos.x, pipes.gridPos.y, pipes.gridPos.w], [Math.ceil(halfW / 2), brief.w + prs.gridPos.w, prs.gridPos.y, prs.gridPos.w]);
  assert.deepEqual([sla.gridPos.x, sla.gridPos.x + sla.gridPos.w, sla.gridPos.y], [pipes.gridPos.x + pipes.gridPos.w, 24, prs.gridPos.y]);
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

// The helpers of the PR card
const prHelpers = () => cardHelpers(byName('Pull requests').options.helpers);

test('the PR card: my PRs, their problems and my reviews; 6 filter chips; the filter classes of each row', () => {
  const h = prHelpers();
  const row = (over) => ({ repo: 'A', list: 'mine', is_draft: false, unresolved_comments: 0, changes_requested: false, build_state: 'succeeded', ready: false, to_review: false, ...over });
  const rows = [
    row({ unresolved_comments: 2, changes_requested: true, build_state: 'failed' }),
    row({ repo: 'B', ready: 't' }),
    row({ is_draft: true, unresolved_comments: 1, build_state: 'failed' }),
    row({ list: 'review', to_review: true }),
    row({ list: 'review', is_draft: true }),
  ];
  const kinds = h.prKinds(rows, {});
  assert.deepEqual(kinds.map((k) => [k.key, k.n, k.tone]), [
    ['mine', 3, 'info'], ['review', 1, 'warn'], ['comments', 1, 'warn'], ['author', 1, 'warn'], ['build', 1, 'bad'], ['ready', 1, 'good'],
  ], 'drafts count only as mine');
  assert.equal(kinds[0].sub, 'in 2 repos');
  assert.equal(h.prKinds([row({ repo: 'A' }), row({ repo: 'A', list: 'review' })], {})[0].sub, '', 'one repo: no repo count');
  assert.equal(h.prKinds([], {})[1].tone, 'none', 'a count of 0 is grey');
  assert.equal(h.prTags(rows[0]), ' f-mine f-comments f-author f-build');
  assert.equal(h.prTags(rows[2]), ' f-mine');
  assert.equal(h.prTags(rows[3]), ' f-review');
  const prs = byName('Pull requests');
  assert.match(prs.options.content, /\{\{#with \(prCard data\)\}\}/);
  assert.match(prs.options.content, /<a class="pt pt-\{\{key\}\} pb-row \{\{tone\}\}" href="\{\{viewUrl \d+ true\}\}"/);
  assert.match(prs.options.afterRender, /querySelectorAll\('\.mdk \.pr-b \.pt'\)/);
  // a click anywhere else on the card opens the panel view with all PRs
  assert.match(prs.options.afterRender, /querySelector\('\.mdk\.prs:not\(\.open\)'\)[\s\S]*open\.click\(\);\s*window\.__mdkPrFilter = \[\];/);
  assert.match(prs.options.content, /<span class="chip flt flt-\{\{key\}\} \{\{tone\}\}"/);
  assert.match(prs.options.content, /<div class="prt mine\{\{#if is_draft\}\} draft\{\{\/if\}\}\{\{prTags this\}\}">/);
  assert.match(prs.options.afterRender, /window\.__mdkPrFilter/);
  // "my PRs" on the board opens all PRs: the "my PRs" chip is not selected
  assert.match(prs.options.afterRender, /k && k !== 'mine' && !el\.classList\.contains\('none'\) \? \[k\] : \[\]/);
  // the repos are in the order of config.json, not sorted by name
  assert.match(prs.targets[0].rawSql, /ORDER BY repo_pos, list,/);
  assert.match(prs.targets[0].rawSql, /changes_requested/);
});

test('the PR card counts: open comments, not PRs; the oldest review request; calm texts for 0', () => {
  const h = prHelpers();
  const now = Date.now();
  const row = (over) => ({ repo: 'A', list: 'mine', is_draft: false, unresolved_comments: 0, changes_requested: false, build_state: 'succeeded', ready: false, to_review: false, ...over });
  const c = h.prCard([
    row({ unresolved_comments: 5, build_state: 'failed' }),
    row({ repo: 'B', unresolved_comments: 3, changes_requested: true }),
    row({ is_draft: true, unresolved_comments: 9 }),
    row({ list: 'review', to_review: true, title: 'New', author: 'Ann', created_ms: now - 3600000 }),
    row({ list: 'review', to_review: true, title: 'Old', author: 'Bob', created_ms: now - 4 * 86400000 }),
    row({ list: 'review', to_review: true, title: 'No date', author: 'Cy' }),
    row({ list: 'review', is_draft: true, created_ms: now - 9 * 86400000 }),
  ]);
  assert.deepEqual([c.mine, c.repos], [3, 'in 2 repos']);
  assert.deepEqual(c.problems.map((p) => [p.key, p.n, p.tone]), [['build', 1, 'bad'], ['author', 1, 'warn'], ['comments', 8, 'warn']], 'drafts do not count');
  assert.equal(c.review, 3);
  assert.deepEqual(c.oldest, { title: 'Old', author: 'Bob', age: '4 days', late: true }, 'the oldest review request, late from 2 days');
  const fresh = h.prCard([row({ list: 'review', to_review: true, title: 'New', author: 'Ann', created_ms: now - 3600000 })]).oldest;
  assert.deepEqual([fresh.age, fresh.late], ['1 h', false]);
  const calm = h.prCard([row({})]);
  assert.deepEqual(calm.problems.map((p) => [p.n, p.label, p.tone]), [[0, 'no failed builds', 'none'], [0, 'no PR waits for you', 'none'], [0, 'no open comments', 'none']]);
  assert.deepEqual([calm.repos, calm.review, calm.oldest], ['', 0, null]);
});

const incPanel = () => byName('Incidents');
test('the Incidents card: my count, a bar by status, the time limit rows, the unassigned tile; a click opens the panel view', () => {
  const inc = incPanel();
  assert.match(inc.options.content, /\{\{#with \(incCard data\)\}\}/);
  assert.ok(inc.options.content.includes(`<a class="ia-h" href="{{viewUrl ${inc.id} true}}"`), 'my count opens the panel view');
  assert.ok(inc.options.content.includes(`(expanded ${inc.id})`) && inc.options.content.includes('{{#with (incLists data)}}'));
  // a click anywhere else on the card opens the panel view
  assert.match(inc.options.afterRender, /querySelector\('\.mdk\.sla:not\(\.open\)'\)[\s\S]*open\.click\(\)/);
  assert.match(inc.targets[0].rawSql, /FROM grafana_incident_queue q LEFT JOIN grafana_incidents i ON true/, 'the total also without incidents');
  // the title bar has the Jira link on the right, which opens the queue in a new tab (on the board and in the panel view)
  assert.equal(inc.options.content.split('<div class="ttl-bar"><span class="ttl one">Incidents</span>{{#if queueUrl}}<a class="ttl-link" href="{{queueUrl}}" target="_blank" rel="noopener"').length, 3);
  assert.match(inc.options.defaultContent, /class="ttl one">Incidents</, 'the empty card has the title too');

  const h = cardHelpers(inc.options.helpers);
  const q = { total: 41, others: 35, queue: 'Q', queue_url: '#', updated_ms: 1 };
  const row = (over) => ({ ...q, bucket: 'mine', key: 'SD-' + Math.random(), status: 'In Progress', status_category: 'indeterminate', state: 'ok', time_left: '2d', ...over });
  const rows = [
    row({ key: 'SD-1', state: 'breached', time_left: '3h over', status: 'Waiting for customer' }),
    row({ key: 'SD-2', state: 'breached', time_left: '1h over' }),
    row({ key: 'SD-3', state: 'soon', time_left: '2h 10m', status: 'Open', status_category: 'new' }),
    row({ key: 'SD-4', state: 'paused' }),
    row({ key: 'SD-5', bucket: 'unassigned', state: 'soon', status: 'New', status_category: 'new' }),
    row({ key: 'SD-6', bucket: 'unassigned', status: 'New', status_category: 'new' }),
  ];
  const c = h.incCard(rows);
  assert.deepEqual([c.mine, c.unassigned, c.unDue, c.unTone, c.total], [4, 2, 1, 'warn', 41]);
  assert.equal(c.queueUrl, '#');
  assert.equal(h.incCard([{ total: 1, key: null }]).queueUrl, '', 'no link without a queue URL');
  assert.deepEqual(c.groups.map((g) => [g.label, g.n, g.cls]), [['in progress', 2, 'ip'], ['open', 1, 'todo'], ['waiting for customer', 1, 'wait']], 'in progress first, then to do, then the other states');
  assert.equal(c.tip, '2 in progress, 1 open, 1 waiting for customer');
  assert.deepEqual(c.limit.map((l) => [l.n, l.tone, l.label, l.time]), [[2, 'bad', 'breached · SD-1', '3h over'], [1, 'warn', 'due in < 24 h · next SD-3', '2h 10m']]);
  // no incident is mine or unassigned: the query returns one row without a key, with the queue numbers
  const none = h.incCard([{ ...q, bucket: null, key: null }]);
  assert.deepEqual([none.mine, none.groups, none.limit, none.calm, none.unassigned, none.unTone, none.total], [0, [], [], '', 0, 'none', 41]);
  assert.equal(h.incCard([row({})]).calm, 'nothing near the time limit');
  const l = h.incLists(rows);
  assert.deepEqual([l.queue, l.total, l.others, l.mine.length, l.unassigned.length, l.truncated], ['Q', 41, 35, 4, 2, false]);
  assert.deepEqual(l.mine.map((i) => i.cls), ['wait', 'ip', 'todo', 'ip']);
  assert.deepEqual(h.incLists([{ ...q, key: null }]).mine, []);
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
  assert.doesNotMatch(chooser.options.content, /hourly|daily/, 'no granularity: the range is also for the pipelines');
  assert.match(chooser.options.afterRender, /locationService/);
  assert.match(chooser.options.afterRender, /'var-range'/);
  assert.match(chooser.options.styles, /prefers-reduced-motion/);
});

test('the platform variable', () => {
  const platform = buildDashboard().templating.list.find((x) => x.name === 'platform');
  assert.deepEqual([platform.type, platform.hide, platform.multi, platform.current.value], ['custom', 2, false, 'all'], 'hidden, with All as the default');
  assert.equal(platform.query, 'All : all, Android : android, iOS : ios, BFF : bff, Mine : mine');
  assert.deepEqual(platform.options.filter((o) => o.selected).map((o) => o.value), ['all']);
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
    assert.ok(back > 0, `${cardName(c)}: no back link`);
    const content = html.indexOf('{{#each', html.search(/\(expanded \d+\)/));
    assert.ok(content === -1 || back < content, `${cardName(c)}: the back link is not at the top`);
  }
});

test('the dashboard reads only the Grafana views', () => {
  for (const [title, sql] of queries()) {
    assert.doesNotMatch(sql, /panel_state|crash_metrics/, title);
    // the range chooser reads no table: it only returns the value of the variable
    if (sql !== "SELECT '${range}' AS range") assert.match(sql, /\bgrafana_\w+\b/, title);
  }
});

// The helpers of the cards (grafana/cards/helpers.js) with a stub of the Business Text context
test('the brief top line: the date and the time of the data, and an older source', () => {
  const brief = buildDashboard().panels[0];
  assert.match(brief.options.content, /<span class="muted" title="The time of the last n8n run">\{\{dataTime data\}\}<\/span>/);
  const { dataTime } = cardHelpers(brief.options.helpers);
  const date = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const at = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const now = Date.now();
  const row = (upd, oldPanel, old) => ({ upd_ms: String(upd), old_panel: oldPanel, old_ms: String(old) });
  assert.equal(dataTime([row(now - 4 * 60000, 'Crashlytics', now - 5 * 60000)]), `${date} · data from ${at(now - 4 * 60000)} (4 min ago)`);
  assert.equal(dataTime([row(now - 10000, 'Crashlytics', now - 10000)]), `${date} · data from ${at(now - 10000)} (just now)`);
  // a source more than 10 minutes older than the newest is named
  assert.equal(dataTime([row(now - 60000, 'Google Play', now - 3 * 3600000)]), `${date} · data from ${at(now - 60000)} (1 min ago) · Google Play from ${at(now - 3 * 3600000)}`);
  // no data time (no rows, or no runs yet): the date and the clock, never NaN
  for (const r of [[], undefined, [{ upd_ms: null }]]) {
    const t = dataTime(r);
    assert.ok(t.startsWith(date + ' · ') && !/NaN|undefined|null/.test(t), t);
  }
});

test('the Refresh button runs n8n (webhook <path>/refresh), then the queries of the board', async () => {
  const brief = buildDashboard().panels[0];
  const script = readFileSync(join(ROOT, 'grafana', 'cards', 'refresh.js'), 'utf8');
  assert.ok(brief.options.afterRender.includes(script));
  for (const c of [brief.options.content, brief.options.defaultContent]) assert.match(c, /<span class="refresh" title="Fetch new data with n8n and refresh the board">↻ Refresh<\/span>/);
  const run = async (fetchImpl) => {
    const classes = new Set();
    const button = { textContent: '↻ Refresh', title: '', classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      addEventListener: (e, f) => { button.click = f; }, removeEventListener: () => {} };
    const root = { querySelector: (q) => (q === '.mdk .refresh' ? button : null) };
    const calls = [];
    let refreshed = 0;
    const vars = { '${action_url}': 'http://n8n.test/webhook/demo/action', '${setup_url}': 'http://setup.test' };
    const g = { fetch: globalThis.fetch, console: globalThis.console };
    globalThis.fetch = (url, opts) => { calls.push([url, opts.method, String(opts.body)]); return fetchImpl(); };
    globalThis.console = { ...console, error: () => {} };
    try {
      const cleanup = new Function('context', script)({ element: root, grafana: { replaceVariables: (v) => vars[v] ?? v, refresh: () => { refreshed += 1; } } });
      assert.equal(typeof cleanup, 'function');
      const p = button.click();
      assert.ok(classes.has('busy'));
      assert.equal(button.textContent, '↻ Fetching new data…');
      await button.click(); // a second click while busy does nothing
      await p;
    } finally { Object.assign(globalThis, g); }
    return { calls, refreshed, classes, button };
  };
  const ok = await run(async () => ({ ok: true, status: 200 }));
  assert.deepEqual(ok.calls, [['http://n8n.test/webhook/demo/refresh', 'POST', 'from=board']]);
  assert.equal(ok.refreshed, 1);
  assert.deepEqual([...ok.classes], []);
  assert.equal(ok.button.textContent, '↻ Refresh');
  // n8n fails: the board still runs its queries, and the button says what failed
  const bad = await run(async () => ({ ok: false, status: 500 }));
  assert.equal(bad.refreshed, 1);
  assert.deepEqual([...bad.classes], ['fail']);
  assert.equal(bad.button.textContent, '↻ Refresh failed');
  assert.match(bad.button.title, /http:\/\/n8n\.test\/webhook\/demo\/refresh failed \(HTTP 500\)/);
});

test('no card HTML has <svg>: Grafana sanitizes it away, so SVG must come from an afterRender script', () => {
  // Grafana (textUtil.sanitize) removes every <svg> from the HTML of a Business Text card, with no error. The brief icons
  // (brief-icons.js), the Play logo (play-logo.js) and the graphs (charts.js) are drawn after the render.
  for (const p of buildDashboard().panels.filter((x) => x.type === 'marcusolsson-dynamictext-panel')) {
    for (const part of ['content', 'defaultContent', 'helpers']) assert.doesNotMatch(p.options[part] ?? '', /<svg/i, `${p.title || p.mdk?.key}: ${part}`);
  }
  const play = buildDashboard().panels.find((p) => p.mdk?.key === 'play');
  assert.match(play.options.content, /<span class="pl-logo" aria-hidden="true"><\/span>/);
  assert.match(play.options.defaultContent, /<span class="pl-logo" aria-hidden="true"><\/span>/);
  assert.ok(play.options.afterRender.includes(readFileSync(join(ROOT, 'grafana', 'cards', 'play-logo.js'), 'utf8')));
  // run the logo script: 4 coloured paths, once only
  const node = (tag) => ({ tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.kids.push(c); } });
  const span = { firstChild: null, kids: [], appendChild(c) { this.kids.push(c); this.firstChild = c; } };
  const run = () => new Function('context', 'document', readFileSync(join(ROOT, 'grafana', 'cards', 'play-logo.js'), 'utf8'))(
    { element: { querySelectorAll: () => [span] } }, { createElementNS: (ns, tag) => node(tag) });
  run(); run();
  assert.equal(span.kids.length, 1);
  assert.deepEqual(span.kids[0].kids.map((k) => k.attrs.fill), ['#2196f3', '#34a853', '#fbbc04', '#ea4335']);
});

test('the brief icons: a Lucide SVG for each item (column ico), inline, with the text icon as fallback', () => {
  const brief = buildDashboard().panels[0];
  const icons = briefIcons();
  const used = [...brief.targets[0].rawSql.matchAll(/'[^']+'(?: AS icon)?, '([a-z-]+)'(?: AS ico)?,/g)].map((m) => m[1]);
  assert.equal(used.length, 26, 'each brief item has an icon');
  for (const n of used) assert.ok(icons[n], `grafana/cards/icons/${n}.svg exists`);
  assert.deepEqual(Object.keys(icons).sort(), [...new Set(used)].sort(), 'no unused icon files');
  assert.ok(readFileSync(join(ROOT, 'grafana', 'cards', 'icons', 'LICENSE'), 'utf8').startsWith('ISC License'));
  // Grafana sanitizes card HTML: only <svg viewBox> and <path d> are safe (as the Google Play logo), the stroke is in CSS
  for (const [n, paths] of Object.entries(icons)) {
    assert.ok(paths.length > 0, n);
    for (const d of paths) assert.match(d, /^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/, `${n}: path data only`);
  }
  // a circle becomes 2 arcs, a line M L, a rounded rect a closed path
  assert.ok(icons['circle-x'].includes('M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0'));
  assert.ok(icons['circle-pause'].includes('M10 15L10 9'));
  assert.ok(icons['battery-low'].some((d) => d.startsWith('M4 6h12a2 2 0 0 1 2 2v8') && d.endsWith('z')));
  // Grafana removes every <svg> from the card HTML: the template keeps the text icon and the name (data-ico), and the
  // afterRender script brief-icons.js (before refresh.js, which can return early) draws the SVG
  assert.match(brief.options.content, /<span class="ico \{\{tone\}\}" data-ico="\{\{ico\}\}">\{\{icon\}\}<\/span>/);
  assert.doesNotMatch(brief.options.content + brief.options.helpers, /briefIcon|BRIEF_ICONS|<svg/);
  const script = readFileSync(join(ROOT, 'grafana', 'cards', 'brief-icons.js'), 'utf8').replace('__BRIEF_ICONS__', JSON.stringify(icons));
  const after = brief.options.afterRender;
  assert.ok(after.includes(script) && after.indexOf(script) < after.indexOf('const button'), 'the icon script runs before the refresh button');
  assert.ok(!buildDashboard().panels.slice(1).some((p) => p.options?.afterRender?.includes('__BRIEF_ICONS__') || p.options?.afterRender?.includes('"circle-pause"')));
  // run the script on 2 items: one with a known icon, one without
  const node = (tag) => ({ tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.kids.push(c); } });
  const known = { dataset: { ico: 'circle-pause' }, kids: ['‖'], replaceChildren(...c) { this.kids = c; } };
  const unknown = { dataset: { ico: 'nope' }, kids: ['?'], replaceChildren(...c) { this.kids = c; } };
  const element = { querySelectorAll: (q) => { assert.equal(q, '.mdk.brief .ico[data-ico]'); return [known, unknown]; } };
  new Function('context', 'document', script)({ element }, { createElementNS: (ns, tag) => node(tag) });
  const [svg] = known.kids;
  assert.equal(svg.tag, 'svg');
  assert.equal(svg.attrs.viewBox, '0 0 24 24');
  assert.deepEqual(svg.kids.map((k) => [k.tag, k.attrs.d]), icons['circle-pause'].map((d) => ['path', d]));
  assert.deepEqual(unknown.kids, ['?'], 'no icon file: the text icon stays');
  assert.ok(brief.options.styles.includes('.mdk .ico svg { width: 16px; height: 16px; display: block; fill: none; stroke: currentColor; stroke-width: 2;'));
});

function cardHelpers(source) {
  const helpers = {};
  new Function('context', source)({ grafana: { theme: { isDark: false } }, handlebars: { registerHelper: (n, f) => { helpers[n] = f; } } });
  return helpers;
}
// Every text the Play card shows comes from playApps and playHead: none of them may be null, NaN or undefined
const shown = (apps) => apps.flatMap((a) => [a.app, a.url, ...a.errors, a.version, a.codes, a.tone, a.pill, a.caption,
  ...a.steps.flatMap((s) => [s.name, s.tone, s.share]), a.tile.text, a.tile.codes, a.tile.tone, a.tile.caption]);
const H = 3600000;
// A row of the Play card query
const rel = (app, track, name, code, status, pct, extra = {}) => ({
  app, track, version_name: name, version_codes: code === null ? null : String(code), version_code: code, status, rollout_pct: pct,
  console_url: '#', seen_ms: Date.now() - 2 * H, baseline: false, message: null, ...extra,
});
const playHelpers = () => cardHelpers(rolloutCard().options.helpers);

test('the Google Play card: the query, the track order, the empty card and the template', () => {
  const c = rolloutCard();
  const q = c.targets[0].rawSql;
  assert.match(q, /SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url, seen_ms, baseline, message\b/);
  assert.match(q, /round\(extract\(epoch FROM first_seen\) \* 1000\) AS seen_ms, baseline/);
  assert.match(q, /FROM grafana_play_releases/);
  // the errors of the Play panel are rows of the card too, so a failing app does not vanish
  assert.match(q, /FROM grafana_errors WHERE panel = 'Google Play'/);
  assert.match(c.options.content, /\{\{#each errors\}\}[^]*class="play-err"[^]*\{\{this\}\}[^]*\{\{\/each\}\}/);
  assert.match(c.options.styles, /\.play-err/);
  assert.match(q, /ORDER BY app, CASE track WHEN 'internal' THEN 0 WHEN 'alpha' THEN 1 WHEN 'closed' THEN 1 WHEN 'beta' THEN 2 WHEN 'open' THEN 2 WHEN 'production' THEN 3 ELSE 4 END/);
  // no Grafana title: the title bar has the Play logo (inline SVG), the title and the console link, also when empty
  assert.equal(c.title, '');
  for (const t of [c.options.content, c.options.defaultContent]) {
    assert.match(t, /^<div class="mdk play \{\{mode\}\}">/);
    // the Play logo: an empty span that play-logo.js fills (Grafana removes <svg> from the card HTML)
    assert.match(t, /<span class="pl-logo" aria-hidden="true"><\/span>/, 'the Play logo');
    assert.match(t, /<div class="ttl-bar"><span class="pl-logo" aria-hidden="true"><\/span>\n?<span class="ttl one">Release Rollout – Google Play<\/span>/);
  }
  assert.match(c.options.defaultContent, /No Google Play data yet\./);
  assert.match(c.options.content, /\{\{#with \(playHead data\)\}\}[^]*\{\{#if url\}\}<a class="ttl-link" href="\{\{url\}\}"[^>]*>Play Console ↗<\/a>\{\{\/if\}\}/);
  assert.match(c.options.content, /\{\{#each \(playApps data\)\}\}/);
  // the band: version, pill, caption on the left; the 4 steps on the right
  assert.match(c.options.content, /class="pl-ver one" title="\{\{codes\}\}">\{\{version\}\}<[^]*class="pl-pill \{\{tone\}\}">\{\{pill\}\}<[^]*class="pl-cap one">\{\{caption\}\}</);
  assert.match(c.options.content, /\{\{#each steps\}\}<div class="pl-step \{\{tone\}\}"><i><\/i><b>\{\{name\}\}<\/b><span>\{\{share\}\}<\/span><\/div>\{\{\/each\}\}/);
  for (const t of [c.options.content, c.options.defaultContent]) {
    // only the prepared texts of the helpers; `pct` is a helper of its own, so a field of that name would call it
    assert.doesNotMatch(t, /\{\{(rollout_pct|version_name|version_codes|version_code|status|seen_ms|baseline|pct)\}\}/);
    assert.doesNotMatch(t, /<img|<link|<script|https?:\/\//, 'inline SVG only, no external images, fonts or scripts');
  }
  assert.doesNotMatch(c.options.styles, /@import|url\(/, 'no external fonts or images');
  for (const cls of ['.mdk.play', '.pl-step', '.pl-pill.good', '.pl-pill.warn', '.pl-pill.bad', '.mdk.light { --on-tone', '.mdk.dark { --on-tone']) assert.ok(c.options.styles.includes(cls), cls);
});

test('the Google Play helper: stable and in rollout (a staged rollout on production)', () => {
  const { playApps, playHead } = playHelpers();
  const one = (rows) => playApps(rows)[0];
  // stable 2.8.1 (completed) and 2.9.0 at 20%: the tile shows the stable release, the rollout card the new one
  let a = one([rel('D', 'production', '2.9.0', 290, 'inProgress', 20, { seen_ms: Date.now() - 3 * H }), rel('D', 'production', '2.8.1', 281, 'completed', 100, { seen_ms: Date.now() - 2 * 24 * H })]);
  assert.deepEqual([a.version, a.pill, a.tone, a.caption], ['2.9.0', 'Rolling out', 'warn', 'Released 3h ago']);
  assert.deepEqual(a.tile, { text: '2.8.1 (100%)', codes: 'Version code 281', tone: 'good', caption: '2d ago' });
  // the same with the rollout halted: a red pill; the tile keeps the stable release
  a = one([rel('D', 'production', '2.9.0', 290, 'halted', 20), rel('D', 'production', '2.8.1', 281, 'completed', 100)]);
  assert.deepEqual([a.version, a.pill, a.tone, a.tile.text], ['2.9.0', 'Halted', 'bad', '2.8.1 (100%)']);
  // only a completed release: both show it, with the green pill
  a = one([rel('D', 'production', '2.8.1', 281, 'completed', 100)]);
  assert.deepEqual([a.version, a.pill, a.tone, a.caption, a.tile.text, a.tile.caption], ['2.8.1', 'Live', 'good', 'Released 2h ago', '2.8.1 (100%)', '2h ago']);
  // a release in rollout that is older than the stable one is not "in rollout"; nor is a newer draft
  a = one([rel('D', 'production', '2.7.0', 270, 'halted', 10), rel('D', 'production', '3.0.0', 300, 'draft', null, { seen_ms: null }), rel('D', 'production', '2.8.1', 281, 'completed', 100)]);
  assert.deepEqual([a.version, a.pill, a.tile.text], ['2.8.1', 'Live', '2.8.1 (100%)']);
  // the stable release is the completed one with the highest version code
  a = one([rel('D', 'production', '2.8.0', 280, 'completed', 100), rel('D', 'production', '2.8.1', 281, 'completed', 100)]);
  assert.equal(a.tile.text, '2.8.1 (100%)');
  // a first rollout on production (no stable release yet): the card shows it, the tile the newest release of any track
  a = one([rel('D', 'internal', '1.0.1', 101, 'completed', 100), rel('D', 'production', '1.0.0', 100, 'inProgress', 5)]);
  assert.deepEqual([a.version, a.pill, a.tile.text, a.tile.caption], ['1.0.0', 'Rolling out', '1.0.1 (100%)', '2h ago']);
  // production with only a draft: both fall back to the newest release of another track (the card says where it is)
  a = one([rel('D', 'internal', '3.0.0', 300, 'completed', 100), rel('D', 'production', '3.1.0', 310, 'draft', null, { seen_ms: null, baseline: null })]);
  assert.deepEqual([a.version, a.pill, a.caption, a.tile.text, a.tile.caption], ['3.0.0', 'Live', 'Internal · Released 2h ago', '3.0.0 (100%)', '2h ago']);
  // nothing but a draft: the draft, without a time
  a = one([rel('D', 'production', '3.1.0', 310, 'draft', null, { seen_ms: null, baseline: null })]);
  assert.deepEqual([a.version, a.pill, a.tile.text, a.tile.tone, a.tile.caption], ['3.1.0', 'Draft', '3.1.0 (Draft)', 'none', 'Not released yet']);
  // a stable release of the first run: 'Tracked since <date>' on the tile too
  const seen = new Date(new Date().getFullYear(), 11, 8, 9).getTime();
  assert.equal(one([rel('D', 'production', '2.8.1', 281, 'completed', 100, { seen_ms: seen, baseline: 't' })]).tile.caption, 'Tracked since 8 Dec');
  // the head of the tile: several apps (names shown), any release (else 'No release yet.')
  assert.deepEqual(playHead([rel('A', 'production', '1.0.0', 100, 'completed', 100)]), { url: '#', many: false, anyRelease: true });
  assert.deepEqual(playHead([rel('A', null, null, null, 'error', null, { message: 'HTTP 403', console_url: null }), rel('B', 'production', '1.0.0', 100, 'completed', 100)]), { url: '', many: true, anyRelease: true });
  assert.deepEqual(playHead([rel('A', null, null, null, 'error', null, { message: 'HTTP 403', console_url: null })]), { url: '', many: false, anyRelease: false });
  const empty = one([rel('A', null, null, null, 'error', null, { message: 'HTTP 403' })]);
  assert.deepEqual(empty.tile, { text: '', codes: '', tone: 'none', caption: '' });
});

test('the Google Play helper: the stepper maps the tracks and shows the newest release of each', () => {
  const { playApps } = playHelpers();
  const [app] = playApps([
    rel('Demo', 'internal', '2.1.0', 210, 'completed', 100),
    rel('Demo', 'internal', '2.0.0', 200, 'completed', 100),
    rel('Demo', 'alpha', '2.0.5', 205, 'halted', 20),
    rel('Demo', 'qa-team', '2.0.6', 206, 'inProgress', 12.5), // a custom closed track: newer than alpha
    rel('Demo', 'production', '1.9.0', 190, 'inProgress', 20),
    rel('Demo', 'production', '1.8.0', 180, 'completed', 100),
  ]);
  assert.deepEqual(app.steps.map((s) => [s.name, s.tone, s.share]), [
    ['Internal', 'good', '100%'], ['Closed', 'warn', '12.5%'], ['Open', 'empty', '–'], ['Production', 'warn', '20%'],
  ]);
  const [beta] = playApps([rel('B', 'beta', '3.0.0', 300, 'halted', 0.5), rel('B', 'alpha', '3.0.1', 301, 'draft', null), rel('B', 'internal', '3.0.2', 302, 'halted', null)]);
  assert.deepEqual(beta.steps.map((s) => [s.name, s.tone, s.share]), [
    ['Internal', 'bad', 'Halted'], ['Closed', 'none', 'Draft'], ['Open', 'bad', '0.5%'], ['Production', 'empty', '–'],
  ]);
  assert.deepEqual(playApps(undefined), []);
});

test('the Google Play helper: the latest release and its pill', () => {
  const { playApps } = playHelpers();
  const one = (rows) => playApps(rows)[0];
  // the newest production release, also when a test track has a newer one
  let a = one([rel('D', 'internal', '2.9.2', 292, 'completed', 100), rel('D', 'production', '2.8.1', 281, 'completed', 100), rel('D', 'production', '2.8.0', 280, 'completed', 100)]);
  assert.deepEqual([a.version, a.pill, a.tone, a.codes], ['2.8.1', 'Live', 'good', 'Version code 281']);
  a = one([rel('D', 'production', '2.9.0', 290, 'inProgress', 20), rel('D', 'production', '2.8.1', 281, 'completed', 100)]);
  assert.deepEqual([a.version, a.pill, a.tone], ['2.9.0', 'Rolling out', 'warn']);
  a = one([rel('D', 'production', '2.9.0', 290, 'halted', 20)]);
  assert.deepEqual([a.pill, a.tone], ['Halted', 'bad']);
  a = one([rel('D', 'production', '2.9.0', 290, 'draft', null, { seen_ms: null, baseline: null })]);
  assert.deepEqual([a.version, a.pill, a.tone, a.caption], ['2.9.0', 'Draft', 'none', 'Not released yet']);
  // no production release: the newest release of any track, and the caption says where it is
  a = one([rel('D', 'internal', '3.0.0', 300, 'completed', 100), rel('D', 'alpha', '3.0.1', 301, 'inProgress', 50)]);
  assert.deepEqual([a.version, a.pill, a.caption], ['3.0.1', 'Rolling out', 'Closed (alpha) · Released 2h ago']);
  a = one([rel('D', 'internal', '3.0.0', 300, 'completed', 100)]);
  assert.equal(a.caption, 'Internal · Released 2h ago');
  // a release without a name shows its version code
  a = one([rel('D', 'production', null, 400, 'completed', 100)]);
  assert.equal(a.version, '400');
});

test('the Google Play helper: the caption is "Released <ago>", or "Tracked since <date>" for a release seen at the first run', () => {
  const { playApps } = playHelpers();
  const caption = (extra) => playApps([rel('D', 'production', '2.8.1', 281, 'completed', 100, extra)])[0];
  assert.equal(caption({}).caption, 'Released 2h ago');
  assert.equal(caption({ seen_ms: Date.now() - 20000 }).caption, 'Released just now');
  assert.equal(caption({ seen_ms: Date.now() - 25 * 60000 }).caption, 'Released 25 min ago');
  assert.equal(caption({ seen_ms: Date.now() - 3 * 24 * H }).caption, 'Released 3d ago');
  assert.equal(caption({ seen_ms: Date.now() - 21 * 24 * H }).caption, 'Released 3w ago');
  // Postgres booleans can come as true or 't'; the date is local, '8 Dec' (with the year when it is not this year)
  const seen = new Date(new Date().getFullYear(), 11, 8, 9).getTime();
  for (const baseline of [true, 't']) {
    assert.equal(caption({ seen_ms: seen, baseline }).caption, 'Tracked since 8 Dec');
  }
  assert.equal(caption({ seen_ms: new Date(2020, 0, 5).getTime(), baseline: true }).caption, 'Tracked since 5 Jan 2020');
  assert.equal(caption({ baseline: false, seen_ms: String(Date.now() - 2 * H) }).caption, 'Released 2h ago', 'a number as text');
  assert.equal(caption({ seen_ms: null, baseline: null }).caption, 'Not tracked yet', 'a release that is not in the log');
});

test('the Google Play helper: one band per app, errors as red lines, the console link of the header, no null/NaN/undefined', () => {
  const { playApps, playHead } = playHelpers();
  const rows = [
    rel('Bad', null, null, null, 'error', null, { message: 'Forbidden: The caller does not have permission', console_url: null, seen_ms: null, baseline: null }),
    rel('Both', 'internal', '2.0.0', 200, 'completed', 100),
    rel('Both', 'production', '1.9.0', 190, 'inProgress', 0.5),
    rel('Both', null, null, null, 'error', null, { message: 'HTTP 500', console_url: null }),
    rel(null, null, null, null, 'error', null, { message: null, console_url: null, seen_ms: null, baseline: null }),
    rel('Other', 'custom', null, null, null, null, { console_url: undefined, seen_ms: undefined, baseline: undefined }),
  ];
  const apps = playApps(rows);
  assert.deepEqual(apps.map((a) => [a.app, a.url, a.errors, a.hasRelease, a.many]), [
    ['Bad', '', ['Forbidden: The caller does not have permission'], false, true],
    ['Both', '#', ['HTTP 500'], true, true],
    ['Google Play', '', ['Unknown error'], false, true],
    ['Other', '', [], true, true],
  ]);
  assert.deepEqual([apps[1].version, apps[1].pill], ['1.9.0', 'Rolling out']);
  assert.deepEqual([apps[3].version, apps[3].pill, apps[3].steps[1].share], ['–', 'Unknown', '–']);
  for (const text of shown(apps)) {
    assert.equal(typeof text, 'string');
    assert.doesNotMatch(text, /null|NaN|undefined/);
  }
  assert.equal(playHead(rows).url, '', 'several links: none in the header');
  assert.equal(playHead([rel('One', 'production', '1.0.0', 100, 'completed', 100)]).url, '#');
  assert.equal(playApps([rel('One', 'production', '1.0.0', 100, 'completed', 100)])[0].many, false, 'one app: no app name');
  assert.deepEqual(playHead([]), { url: '', many: false, anyRelease: false });
});

test('the brief has no health banner; the query still gives the verdict over all items (for the Teams message)', () => {
  const brief = buildDashboard().panels[0];
  assert.match(brief.targets[0].rawSql, /count\(\*\) OVER \(\) AS total, CASE WHEN bool_or\(tone = 'bad'\) OVER \(\) THEN 'bad' WHEN bool_or\(tone = 'warn'\) OVER \(\) THEN 'warn' ELSE 'good' END AS verdict, view, ico,\n/);
  assert.match(brief.targets[0].rawSql, /\n  \(SELECT round\(extract\(epoch FROM max\(generated_at\)\) \* 1000\) FROM grafana_updates\) AS upd_ms,\n  \(SELECT panel FROM grafana_updates ORDER BY generated_at LIMIT 1\) AS old_panel,\n  \(SELECT round\(extract\(epoch FROM min\(generated_at\)\) \* 1000\) FROM grafana_updates\) AS old_ms\nFROM items ORDER BY sev, ord, title LIMIT 8$/);
  assert.equal(cardHelpers(brief.options.helpers).health, undefined, 'no health helper');
  const c = brief.options.content;
  const e = brief.options.defaultContent;
  for (const t of [c, e]) {
    assert.doesNotMatch(t, /class="health|hl-ico|hl-word|Healthy/, 'no health banner');
    assert.match(t, /class="refresh"/, 'the refresh button stays');
    assert.match(t, /\{\{greeting\}\}/, 'the greeting stays');
    assert.doesNotMatch(t, /<img|<link|<script|https?:\/\//);
  }
  assert.doesNotMatch(brief.options.styles, /\.health|\.hl-/, 'no health styles');
  // an item title has the ink of its tone, also as a link; an item with a URL has the ↗ button to its console
  for (const t of ['bad', 'warn', 'good', 'info']) assert.ok(brief.options.styles.includes(`.mdk .todo.${t} .todo-t { color: var(--`), t);
  assert.match(c, /\{\{#if url\}\}<a class="todo-go" href="\{\{url\}\}" target="_blank" rel="noopener" title="Open in the console">↗<\/a>\{\{\/if\}\}/);
});

test('the brief title opens the panel view of its card (column view), else the console URL', () => {
  const d = buildDashboard();
  const brief = d.panels[0];
  const c = brief.options.content;
  // the map from card keys to panel ids replaces __VIEWS__: the 5 cards with a panel view
  assert.doesNotMatch(c, /__VIEWS__/);
  const map = JSON.parse(/\{\{#if \(briefView view '([^']+)'\)\}\}/.exec(c)[1]);
  const idOf = (key) => d.panels.find((p) => p.mdk?.key === key).id;
  assert.deepEqual(map, Object.fromEntries(['prs', 'pipelines', 'incidents', 'crash-all', 'crash-release'].map((k) => [k, idOf(k)])));
  assert.match(c, /\{\{#if \(briefView view '[^']+'\)\}\}<a class="todo-t" href="\{\{briefView view '[^']+'\}\}" title="Open the card">\{\{title\}\}<\/a>\{\{else if url\}\}<a class="todo-t" href="\{\{url\}\}" target="_blank" rel="noopener">/);
  // a board with only some panels on: only their cards are in the map
  const live = buildDashboard({ enabled: ['prs', 'incidents'] });
  assert.deepEqual(Object.keys(JSON.parse(/briefView view '([^']+)'/.exec(live.panels[0].options.content)[1])).sort(), ['incidents', 'prs']);
  // the helper: the panel view URL of the card, '' without a view or for a card that is not on the board
  const { briefView } = cardHelpers(brief.options.helpers);
  const saved = globalThis.window;
  globalThis.window = { location: { pathname: '/d/morning-deck', search: '?orgId=1&var-range=7d' } };
  try {
    assert.equal(briefView('prs', JSON.stringify(map)), `/d/morning-deck?orgId=1&var-range=7d&viewPanel=panel-${idOf('prs')}`);
    assert.equal(briefView(null, JSON.stringify(map)), '');
    assert.equal(briefView('sprint', JSON.stringify(map)), '');
    assert.equal(briefView('prs', '{}'), '');
  } finally {
    globalThis.window = saved;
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
  const { crash, incidents, honeycomb, sprint, play, pipelines, ...prs } = demo;
  sql(withData(store['Store PRs'], { ...prs, generatedAt: now, repos: [...prs.repos, { label: 'Broken', error: 'HTTP 401', mine: [], review: [] }] }));
  sql(withData(store['Store incidents'], { ...incidents, generatedAt: now }));
  sql(withData(store['Store honeycomb'], { ...honeycomb, generatedAt: now }));
  sql(withData(store['Store sprint'], { ...sprint, generatedAt: now }));
  // the demo runs are from the past: move them so that the newest run finished 2 hours ago
  const shift = Date.now() - Date.parse('2026-11-22T10:00:00Z');
  const move = (t) => (t ? iso(Date.parse(t) + shift) : t);
  sql(withData(store['Store pipelines'], { ...pipelines, generatedAt: now, runs: pipelines.runs.map((r) => ({ ...r, startedAt: move(r.startedAt), finishedAt: move(r.finishedAt) })) }));
  // the demo history is from the past: move it so that its last point is now
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a) => retime(a, Date.now())) }));
  sql(withData(store['Store Play'], { ...play, generatedAt: now }));
  assert.equal(sql("select string_agg(panel, ',' order by panel) from panel_state"), 'crash,honeycomb,incidents,pipelines,play,prs,sprint', 'one row per panel');
  assert.equal(sql("select data ? 'play' from panel_state where panel = 'prs'"), 'f', 'the PR row has no Play data');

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
  // the DevOps links of the card: the page of each pipeline, not the list of all pipelines of the project
  const pipesCard = byName(PIPES);
  const pipeRows = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${pipesCard.targets[0].rawSql.replaceAll('${range}', '7d')}) q`, 'grafana_ro'));
  const { links, manyLinks } = cardHelpers(pipesCard.options.helpers).pipeStats(pipeRows);
  assert.deepEqual(links.map((l) => l.name), ['Android CI', 'iOS CI']);
  assert.deepEqual(links.map((l) => l.url), ['Android CI', 'iOS CI'].map((n) => pipeRows.find((r) => r.pipeline === n).url), 'the url of the pipeline');
  for (const l of links) assert.match(l.url, /\/_build\?definitionId=\d+$/, 'the page of the pipeline, not the list of the project');
  assert.equal(manyLinks, true, 'with 2 pipelines each link has its name');
  // the Incidents card on the demo data: 2 mine (1 in progress and due soon, 1 waiting), 2 unassigned (1 breached), 7 in all teams
  const incRows = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${incPanel().targets[0].rawSql}) q`, 'grafana_ro'));
  const ic = cardHelpers(incPanel().options.helpers).incCard(incRows);
  assert.deepEqual([ic.mine, ic.unassigned, ic.unDue, ic.total], [2, 2, 1, 7]);
  assert.deepEqual(ic.groups.map((g) => [g.label, g.n, g.cls]), [['in progress', 1, 'ip'], ['waiting for reporter', 1, 'wait']]);
  assert.deepEqual(ic.limit.map((x) => [x.n, x.tone, x.label, x.time]), [[1, 'warn', 'due in < 24 h · next SD-1201', '5h 10m']]);


  assert.equal(counts("select string_agg(panel, ',' order by panel) from grafana_updates"), 'Crashlytics,Google Play,Honeycomb,Incidents,Pipelines,Pull requests,Sprint');
  // the sprint: a row per ticket, a row per platform filter, and the numbers of the card
  assert.equal(counts('select count(*) from grafana_sprint'), '15');
  assert.equal(counts("select string_agg(stage || ':' || n, ',' order by o) from (select stage, min(stage_order) o, count(*) n from grafana_sprint group by stage) q"), 'open:4,progress:3,review:4,test:1,done:3');
  assert.equal(counts("select count(*) from grafana_sprint where is_android and is_ios"), '1', 'a ticket of 2 platforms is in both filters');
  assert.equal(counts("select string_agg(platform || ':' || tickets || '/' || sp_planned || '/' || sp_done, ',' order by platform) from grafana_sprint_summary"), 'all:15/41/5,android:6/18/2,bff:3/8/2,ios:6/16/1,mine:3/8/0');
  const sprintCard = (platform) => JSON.parse(counts(`select row_to_json(q) from (${byName(SPRINT).targets[0].rawSql.replaceAll('${platform}', platform)}) q`));
  const all = sprintCard('all');
  assert.deepEqual([all.sprint, all.tickets, all.sp_planned, all.sp_done, all.sp_in_progress, all.sp_open, all.done_pct, all.progress_pct, all.unestimated], ['Sprint 25', 15, 41, 5, 30, 6, 12, 73, 1]);
  assert.deepEqual([all.open_tickets, all.progress_tickets, all.review_tickets, all.test_tickets, all.done_tickets], [4, 3, 4, 1, 3]);
  assert.deepEqual([all.all_tickets, all.android_tickets, all.ios_tickets, all.bff_tickets], [15, 6, 6, 3], 'the chips show the count of each platform');
  assert.equal(sprintCard('ios').sp_planned, 16, 'the card follows the platform');
  assert.match(all.end_text, /^16 Dec$/);
  // the brief has a sprint item from 2 days before the end: move the end far away, so that the brief below does not
  // depend on today's date
  const sprintEnding = (endDate) => sql(withData(store['Store sprint'], { ...sprint, generatedAt: now, sprint: { ...sprint.sprint, endDate } }));
  sprintEnding(iso(Date.now() + 90 * 86400000));

  assert.deepEqual(sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|')[1]), [
    'SD-1210 breached its SLA', 'Android CI: 33% of runs failed', 'Build failed: Fix crash when the route has no waypoints', 'No fresh data: Pull requests',
    'Rollout halted: Android BETA closed 3.5.1', 'SLO burn alert: Shop: Payment endpoints available and fast', 'iOS CI: 10% of runs failed', '1 pull request has unresolved comments',
  ], 'the brief: most urgent first, at most 8; pipelines by failure rate (7 days: Android 3 of 9, iOS 1 of 10)');
  assert.match(sql(brief(), 'grafana_ro'), /\|3 of 9 runs · last 7 days\|/);
  assert.match(sql(brief(), 'grafana_ro'), /\|1 of 10 runs · last 7 days\|/);
  assert.equal(sql(brief(), 'grafana_ro').split('\n')[0].split('|')[5], '17', 'the brief counts all items');
  // total and verdict (for the Teams message): the same on every row, over all items (also the ones not shown)
  assert.deepEqual(sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|').slice(5, 7)),
    Array(8).fill(['17', 'bad']), 'the same verdict columns on every row');
  // the card of each item (column view): the SLA, Android CI, the build, the broken repo, the Play halt and the SLO
  // (no panel view), iOS CI, the comments
  assert.deepEqual(sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|')[7]),
    ['incidents', 'pipelines', 'prs', 'prs', '', '', 'pipelines', 'prs']);
  // the icon of each item (column ico, a Lucide SVG of grafana/cards/icons)
  assert.deepEqual(sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|')[8]),
    ['siren', 'circle-x', 'package-x', 'refresh-cw-off', 'circle-pause', 'flame', 'circle-x', 'message-square-more']);
  // the time of the data (columns upd_ms, old_panel, old_ms): the same on every row, newest >= oldest
  const times = sql(brief(), 'grafana_ro').split('\n').map((l) => l.split('|').slice(9, 12));
  assert.ok(times.every((t) => t.join() === times[0].join()), 'the same data time on every row');
  assert.match(times[0][0], /^\d{13}$/);
  assert.match(times[0][2], /^\d{13}$/);
  assert.ok(Number(times[0][0]) >= Number(times[0][2]));
  assert.ok(['Pull requests', 'Crashlytics', 'Incidents', 'Google Play', 'Honeycomb', 'Sprint', 'Pipelines'].includes(times[0][1]), times[0][1]);

  // ---- Google Play: the card and the brief -------------------------------------------------------------------
  const playSql = rolloutCard().targets[0].rawSql;
  const playRows = () => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${playSql}) q`, 'grafana_ro'));
  const helpers = cardHelpers(rolloutCard().options.helpers);
  assert.deepEqual(playRows().map((r) => [r.app, r.track, r.version_name, r.version_codes, r.status, r.rollout_pct]), [
    ['Android BETA', 'internal', '352', '352', 'draft', null],
    ['Android BETA', 'closed', '3.5.1', '351', 'halted', 50],
    ['Android BETA', 'production', '3.4.0', '340', 'completed', 100],
    ['Android PROD', 'internal', '3.5.0', '350', 'completed', 100],
    ['Android PROD', 'closed', '3.5.0', '350', 'completed', 100],
    ['Android PROD', 'production', '3.4.1', '341', 'inProgress', 20],
    ['Android PROD', 'production', '3.4.0', '340', 'completed', 100],
  ], 'the Play card: apps, then tracks in order, releases in API order');
  // the release log: the demo is the first run of both packages, so every release that is out is a baseline
  // (date unknown); a draft is not logged
  assert.deepEqual(playRows().map((r) => [r.app, r.track, r.version_code, r.baseline, r.seen_ms === null ? null : r.seen_ms === Date.parse(now)]), [
    ['Android BETA', 'internal', 352, null, null],
    ['Android BETA', 'closed', 351, true, true],
    ['Android BETA', 'production', 340, true, true],
    ['Android PROD', 'internal', 350, true, true],
    ['Android PROD', 'closed', 350, true, true],
    ['Android PROD', 'production', 341, true, true],
    ['Android PROD', 'production', 340, true, true],
  ], 'first_seen (as ms) and baseline from the release log');
  const playApps = helpers.playApps(playRows());
  assert.deepEqual(playApps.map((a) => [a.app, a.version, a.pill, a.steps.map((s) => s.share).join(' ')]), [
    ['Android BETA', '3.4.0', 'Live', 'Draft 50% – 100%'],
    ['Android PROD', '3.4.1', 'Rolling out', '100% 100% – 20%'],
  ]);
  // the tile: the stable release of each app (Android PROD rolls 3.4.1 out on top of the stable 3.4.0)
  assert.deepEqual(playApps.map((a) => [a.app, a.tile.text, a.tile.codes]), [['Android BETA', '3.4.0 (100%)', 'Version code 340'], ['Android PROD', '3.4.0 (100%)', 'Version code 340']]);
  for (const a of playApps) assert.match(a.tile.caption, /^Tracked since \d{1,2} [A-Z][a-z]{2}$/);
  for (const a of playApps) assert.match(a.caption, /^Tracked since \d{1,2} [A-Z][a-z]{2}$/, 'a release of the first run has no known date');
  for (const text of shown(playApps)) assert.doesNotMatch(text, /null|NaN|undefined/);
  // the release log view, as grafana_ro
  assert.equal(sql('select count(*) from grafana_play_log', 'grafana_ro'), '6', 'one row per logged release (no draft)');

  // Review Focus 5: a halted release on a closed track (no rollout), a rollout on production and one on internal
  const fullBrief = () => sql(brief().replace(/LIMIT \d+$/, ''), 'grafana_ro').split('\n').map((l) => l.split('|'));
  assert.deepEqual(fullBrief().find((r) => r[1].startsWith('Rollout halted')).slice(0, 5), ['‖', 'Rollout halted: Android BETA closed 3.5.1', '50% · Google Play', '#', 'bad']);
  sql(withData(store['Store Play'], { generatedAt: now, errors: [], apps: [{ label: 'Demo', packageName: 'com.example.app', consoleUrl: 'https://example.com/play', errors: [], tracks: [
    { track: 'internal', releases: [{ name: '2.1.0', versionCodes: [210], status: 'inProgress', rolloutPct: 30 }] },
    { track: 'closed', releases: [{ name: '2.0.0', versionCodes: [200], status: 'halted', rolloutPct: null }] },
    { track: 'production', releases: [{ name: '1.9.0', versionCodes: [190], status: 'inProgress', rolloutPct: 10 }, { name: '1.8.0', versionCodes: [180], status: 'completed', rolloutPct: 100 }] },
  ] }] }));
  const items = fullBrief().filter((r) => /Rollout|Rolling|2\.1\.0|1\.8\.0/.test(r[1] + r[2]));
  assert.deepEqual(items.map((r) => r.slice(0, 5)), [
    ['‖', 'Rollout halted: Demo closed 2.0.0', 'Google Play', 'https://example.com/play', 'bad'],
    ['↗', 'Rolling out 1.9.0 at 10%', 'Demo · production', 'https://example.com/play', 'info'],
  ], 'the halted release (red) and the production rollout (blue); no item for the internal rollout');
  // com.example.app is already in the log: a new release is not a baseline, and the card says when it came out
  const demo1 = helpers.playApps(playRows())[0];
  assert.deepEqual([demo1.app, demo1.version, demo1.pill, demo1.caption], ['Demo', '1.9.0', 'Rolling out', 'Released just now']);
  assert.deepEqual([demo1.tile.text, demo1.tile.caption], ['1.8.0 (100%)', 'just now'], 'the tile: the stable release under the rollout');
  assert.deepEqual(demo1.steps.map((s) => [s.name, s.tone, s.share]), [['Internal', 'warn', '30%'], ['Closed', 'bad', 'Halted'], ['Open', 'empty', '–'], ['Production', 'warn', '10%']]);
  assert.equal(sql("select string_agg(version_code || ':' || baseline, ',' order by version_code) from grafana_play_log where package_name = 'com.example.app' and version_code < 300", 'grafana_ro'),
    '180:false,190:false,200:false,210:false');
  // a rollout below 1% keeps its decimal in the brief
  sql(withData(store['Store Play'], { generatedAt: now, errors: [], apps: [{ label: 'Demo', packageName: 'com.example.app', consoleUrl: null, errors: [], tracks: [
    { track: 'production', releases: [{ name: '1.9.0', versionCodes: [190], status: 'inProgress', rolloutPct: 0.5 }] },
  ] }] }));
  assert.ok(fullBrief().some((r) => r[1] === 'Rolling out 1.9.0 at 0.5%'), 'the brief shows 0.5%');
  // a stalled rollout (5 days at 20%, limit 3) and a release halted 4 days ago: the brief
  const daysAgo = (d) => new Date(Date.now() - d * 86400000 - 3600000).toISOString();
  const stall = (generatedAt, tracks) => sql(withData(store['Store Play'], { generatedAt, errors: [], apps: [{ label: 'Stall', packageName: 'com.example.stall', consoleUrl: 'https://example.com/stall', stalledDays: 3, errors: [], tracks }] }));
  const stable = { name: '1.0.0', versionCodes: [100], status: 'completed', rolloutPct: 100 };
  const rolling = { name: '1.1.0', versionCodes: [110], status: 'inProgress', rolloutPct: 20 };
  const halted = { track: 'closed', releases: [{ name: '1.2.0', versionCodes: [120], status: 'halted', rolloutPct: 30 }] };
  stall(daysAgo(10), [{ track: 'production', releases: [stable] }]);
  stall(daysAgo(5), [{ track: 'production', releases: [rolling, stable] }]);
  stall(daysAgo(4), [{ track: 'production', releases: [rolling, stable] }, halted]);
  stall(now, [{ track: 'production', releases: [rolling, stable] }, halted]);
  assert.deepEqual(fullBrief().filter((r) => /Stall|1\.1\.0/.test(r[1])).map((r) => r.slice(0, 5)), [
    ['‖', 'Rollout halted: Stall closed 1.2.0', '30% · halted for 4 days · Google Play', 'https://example.com/stall', 'bad'],
    ['⧗', 'Rollout stalled: Stall 1.1.0 at 20%', '5 days at 20% · Google Play', 'https://example.com/stall', 'warn'],
  ], 'the halted release says for how long; the stalled rollout replaces its "Rolling out" item');
  // the verdict (for the Teams message) over all items
  const verdict = (limit) => sql(brief().replace(/LIMIT \d+$/, `LIMIT ${limit}`), 'grafana_ro').split('\n').map((l) => l.split('|').slice(5, 7));
  // (6 bad and 8 warn items: the SLA, Android CI, the build, the broken repo, the halt, the SLO burn alert; iOS CI, ANR,
  // the due SLA, the reviews, the stall, the unresolved comments, the changes asked by a reviewer, the SLO out of budget;
  // and 3 blue items: the unassigned incidents, the old draft, the rollout)
  assert.deepEqual(verdict(1), [['17', 'bad']], 'one row shown, all 17 items counted');
  assert.deepEqual(verdict(8)[0], ['17', 'bad']);
  // the new items of the demo data: an SLO out of budget (not the one that burns), a draft older than 14 days
  const newItems = fullBrief().filter((r) => /out of budget|older than/.test(r[1])).map((r) => r.slice(0, 5));
  assert.deepEqual(newItems[0], ['▽', 'SLO out of budget: Shop: Catalog endpoints available and fast', 'Budget left: -64.5% · Honeycomb', '#', 'warn']);
  assert.deepEqual([newItems[1][0], newItems[1][1], newItems[1][4]], ['✎', '1 draft older than 14 days', 'info']);
  assert.match(newItems[1][2], /^Experiment: new trip summary screen · \d+ days old$/, 'the demo PRs are from Nov 2026');

  // ---- the other brief items: each with its own stored data, then the demo data again ------------------------
  const only = (re) => fullBrief().filter((r) => re.test(r[1])).map((r) => r.slice(0, 5));
  const storePrs = (edit) => sql(withData(store['Store PRs'], { ...prs, generatedAt: now, repos: [...prs.repos.map((repo) => ({ ...repo, mine: repo.mine.map(edit) })), { label: 'Broken', error: 'HTTP 401', mine: [], review: [] }] }));
  const storeCrash = (edit) => sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a, i) => retime(i === 0 ? edit(a) : a, Date.now())) }));
  const storePipes = (runs) => sql(withData(store['Store pipelines'], { ...pipelines, generatedAt: now, runs: runs.map((r) => ({ ...r, startedAt: move(r.startedAt), finishedAt: move(r.finishedAt) })) }));
  // a merge conflict: red, only for my PRs that are not drafts
  const pr101 = prs.repos[0].mine.find((p) => p.prId === 101);
  storePrs((p) => ({ ...p, hasConflicts: true, targetBranch: 'develop' }));
  assert.deepEqual(only(/^Merge conflict/).map((r) => [r[0], r[1], r[2], r[4]]), [
    ['⚠', 'Merge conflict: Fix crash when the route has no waypoints', 'Android · develop', 'bad'],
    ['⚠', `Merge conflict: ${pr101.title}`, 'Android · develop', 'bad'],
  ]);
  assert.ok(!only(/^Merge conflict/).some((r) => /Experiment/.test(r[1])), 'the draft PR 103 has no conflict item');
  // a stale PR: no approval, no changes asked, no push for 5 days. A draft, an approved PR and a PR with asked changes are not stale.
  const longAgo = iso(Date.now() - 10 * 86400000);
  const stale = (fn) => storePrs((p) => fn({ ...p, lastPushAt: longAgo }));
  const staleItem = () => only(/no push for/).map((r) => [r[1], r[2], r[4]]);
  stale((p) => (p.prId === 101 ? { ...p, reviewers: [] } : p));
  assert.deepEqual(staleItem(), [['1 pull request has had no push for 5 days', `Oldest: ${pr101.title}`, 'warn']], 'approved (101), changes asked (102) and draft (103) are not stale');
  stale((p) => p);
  assert.deepEqual(staleItem(), [], 'all PRs approved, with asked changes or drafts');
  storePrs((p) => (p.prId === 101 ? { ...p, reviewers: [], lastPushAt: iso(Date.now() - 86400000) } : p));
  assert.deepEqual(staleItem(), [], 'a push yesterday');
  // a new crash: 5 users no item, 50 users amber, 150 users red; the version without the hash and the code
  const newCrash = (users) => { storeCrash((a) => ({ ...a, issuesVersion: '3.4.0-1a2b3c4d (30400)', fresh: [{ title: 'Boom.run', subtitle: 'x', users, events: users, url: 'https://example.com/boom' }] })); return only(/^New crash/); };
  assert.deepEqual(newCrash(5), []);
  assert.deepEqual(newCrash(50), [['↯', 'New crash in 3.4.0: Boom.run', 'Android PROD · 50 users', 'https://example.com/boom', 'warn']]);
  assert.deepEqual(newCrash(150), [['↯', 'New crash in 3.4.0: Boom.run', 'Android PROD · 150 users', 'https://example.com/boom', 'bad']]);
  // crash-free users within 0.1 points above the minimum (90): only with 1000 users or more
  const near = (users, crashFreeUsers = 90.05) => { storeCrash((a) => ({ ...a, users, crashFreeUsers })); return only(/^Crash-free users at/); };
  assert.deepEqual(near(500), []);
  assert.deepEqual(near(5000), [['↯', 'Crash-free users at 90.05%, near 90%', 'Android PROD · 5000 users', '', 'warn']]);
  assert.deepEqual(near(5000, 90.3), [], 'not near');
  assert.deepEqual(near(5000, 89.9)[0].slice(1, 3), ['Crash-free users at 89.90%', 'Android PROD · below 90%'], 'at or below the minimum is the red item');
  // a pipeline without finished runs in the range; a canceled run is a run
  const noRuns = () => only(/: no runs$/).map((r) => [r[1], r[2], r[4]]);
  storePipes([]);
  assert.deepEqual(noRuns(), [['Android CI: no runs', 'No finished run in the last 7 days', 'warn'], ['iOS CI: no runs', 'No finished run in the last 7 days', 'warn']]);
  storePipes(pipelines.runs.filter((r) => r.pipeline === 'Android CI' && r.result === 'canceled'));
  assert.deepEqual(noRuns(), [['iOS CI: no runs', 'No finished run in the last 7 days', 'warn']], 'a canceled run counts as a run');
  // the sprint ends in 20 hours, in 2 days, and later or earlier (no item)
  const sprintItem = (ms) => { sprintEnding(iso(Date.now() + ms)); return only(/^Sprint ends/).map((r) => [r[1], r[2], r[4]]); };
  assert.deepEqual(sprintItem(20 * 3600000), [['Sprint ends in 20 hours: 36 SP not done', 'Sprint 25 · 12 tickets not done', 'info']]);
  assert.deepEqual(sprintItem(30 * 3600000)[0][0], 'Sprint ends in 2 days: 36 SP not done');
  assert.deepEqual(sprintItem(3 * 86400000), [], 'more than 2 days left');
  assert.deepEqual(sprintItem(-3600000), [], 'the sprint is over');
  // the demo data again
  sprintEnding(iso(Date.now() + 90 * 86400000));
  storePrs((p) => p);
  storePipes(pipelines.runs);
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a) => retime(a, Date.now())) }));
  assert.equal(sql(brief(), 'grafana_ro').split('\n')[0].split('|')[5], '17', 'the demo brief is back');
  // a staged rollout through the query: stable 2.8.1 with 2.9.0 at 20%, then only 2.9.0 (completed), then production
  // with only a draft (the internal release instead)
  const stage = (releases, others = []) => sql(withData(store['Store Play'], { generatedAt: now, errors: [], apps: [{ label: 'Stage', packageName: 'com.example.stage', consoleUrl: '#', errors: [],
    tracks: [...others, { track: 'production', releases }] }] }));
  stage([{ name: '2.9.0', versionCodes: [290], status: 'inProgress', rolloutPct: 20 }, { name: '2.8.1', versionCodes: [281], status: 'completed', rolloutPct: 100 }]);
  let st = helpers.playApps(playRows())[0];
  assert.deepEqual([st.version, st.pill, st.tone, st.tile.text, st.tile.tone], ['2.9.0', 'Rolling out', 'warn', '2.8.1 (100%)', 'good'], 'stable and in rollout');
  stage([{ name: '2.9.0', versionCodes: [290], status: 'completed', rolloutPct: null }]);
  st = helpers.playApps(playRows())[0];
  assert.deepEqual([st.version, st.pill, st.tone, st.tile.text], ['2.9.0', 'Live', 'good', '2.9.0 (100%)'], 'only a completed release: both show it');
  stage([{ name: '3.0.0', versionCodes: [300], status: 'draft', rolloutPct: null }], [{ track: 'internal', releases: [{ name: '3.0.0', versionCodes: [300], status: 'completed', rolloutPct: null }] }]);
  st = helpers.playApps(playRows())[0];
  assert.deepEqual([st.version, st.pill, st.caption, st.tile.text, st.tile.caption], ['3.0.0', 'Live', 'Internal · Released just now', '3.0.0 (100%)', 'just now'],
    'production with only a draft: the internal release');
  for (const text of shown([st])) assert.doesNotMatch(text, /null|NaN|undefined/);
  // an erroring app and a fine app: the card shows both, the error as a red line
  sql(withData(store['Store Play'], { generatedAt: now, errors: [], apps: [
    { label: 'Bad', packageName: 'com.example.bad', consoleUrl: null, errors: ['Forbidden - perhaps check your credentials?: The caller does not have permission'], tracks: [] },
    { label: 'Good', packageName: 'com.example.app', consoleUrl: '#', errors: [], tracks: [{ track: 'production', releases: [{ name: '1.0.0', versionCodes: [100], status: 'completed', rolloutPct: 100 }] }] },
  ] }));
  assert.deepEqual(playRows().map((r) => [r.app, r.track, r.status, r.message]), [
    ['Bad', null, 'error', 'Forbidden - perhaps check your credentials?: The caller does not have permission'],
    ['Good', 'production', 'completed', null],
  ], 'the Play card: the error row of the failing app and the release of the fine app');
  const withError = helpers.playApps(playRows());
  assert.deepEqual(withError.map((a) => [a.app, a.errors, a.hasRelease]), [
    ['Bad', ['Forbidden - perhaps check your credentials?: The caller does not have permission'], false], ['Good', [], true],
  ]);
  // every app fails, plus a top-level error: the card has rows, so it does not say "No Google Play data yet."
  sql(withData(store['Store Play'], { generatedAt: now, errors: ['No apps in the config'], apps: [
    { label: 'Bad', packageName: 'com.example.bad', consoleUrl: null, errors: ['HTTP 403'], tracks: [] },
  ] }));
  assert.deepEqual(playRows().map((r) => [r.app, r.status, r.message]), [['Bad', 'error', 'HTTP 403'], ['Google Play', 'error', 'No apps in the config']]);
  sql(withData(store['Store Play'], { ...play, generatedAt: now }));
  assert.equal(counts("select string_agg(pr_id || ':' || changes_requested, ',' order by pr_id) from grafana_prs where list = 'mine'"),
    '101:false,102:true,103:false', 'a vote of -5 or -10 asks the author for changes');

  for (const [title, query] of queries()) {
    const text = query.replaceAll('${range}', '7d').replaceAll('${platform}', 'all').replaceAll(/\$__timeFilter\(([\w.]+)\)/g, "$1 > now() - interval '2 days'");
    const r = psql('grafana_ro', text);
    assert.equal(r.status, 0, `${title}: ${r.stderr}`);
    assert.notEqual(r.stdout.trim(), '', `${title} returns no rows with demo data`);
  }
  const pipesPanel = byName(PIPES);
  const pipesRows = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${pipesPanel.targets[0].rawSql.replaceAll('${range}', '7d')}) q`, 'grafana_ro'));
  assert.equal(cardHelpers(pipesPanel.options.helpers).pipeStats(pipesRows).names, 'Android CI · iOS CI', 'the Pipelines card title has the pipeline names');

  // The pipelines card and the brief per range: the run of 40 days ago counts only in 90 days
  const pipelineCounts = (range) => {
    const rows = asJsonRange(card(PIPES), range).filter((r) => r.run_id !== null);
    return ['failed', 'succeeded', 'canceled'].map((x) => rows.filter((r) => r.result === x).length);
  };
  const briefAt = (range) => sql(rawBrief().replaceAll('${range}', range), 'grafana_ro').split('\n').map((l) => l.split('|')[1]);
  const asJsonRange = (query, range) => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${query.replaceAll('${range}', range)}) q`, 'grafana_ro'));
  const card = (title) => byName(title).targets[0].rawSql;
  // [failed, succeeded, canceled] of both pipelines
  assert.deepEqual(pipelineCounts('24h'), [2, 8, 1], '24 hours');
  assert.deepEqual(pipelineCounts('7d'), [4, 15, 1], '7 days');
  assert.deepEqual(pipelineCounts('90d'), [5, 15, 1], '90 days: the old failed run is in');
  assert.ok(briefAt('90d').includes('Android CI: 40% of runs failed'), '90 days: Android CI 4 of 10');
  assert.ok(briefAt('24h').includes('Android CI: 33% of runs failed') && !briefAt('24h').includes('iOS CI: 10% of runs failed'), '24 hours: only Android CI, 2 of 6');

  // Every crash query once per range value: the points and the step (hour or day) that the graphs get.
  // Android: all versions with 90 days, and a release of 3 days (young). iOS: a release of 40 days (not young).
  const clock = Date.now();
  const consoleUrl = 'https://console.firebase.google.com/project/demo/crashlytics/app/android:com.example.app/issues';
  const android = { ...retime(crash.apps[0], clock, { hours: 168, days: 90, young: { hours: 72, days: 3 } }), console: consoleUrl };
  const ios = { ...retime(crash.apps[0], clock, { hours: 168, days: 90, young: { hours: 168, days: 40 } }), label: 'iOS PROD' };
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: new Date().toISOString(), apps: [android, ios] }));
  const dashboard = buildDashboard();
  const cardSql = (title) => byName(title, dashboard).targets[0].rawSql;
  const asJson = (query, range) => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${query.replaceAll('${range}', range)}) q`, 'grafana_ro'));
  const stepOf = (series) => (series.length < 2 ? null : (series[1][0] - series[0][0]) / 3600000 === 1 ? 'hour' : (series[1][0] - series[0][0]) / 86400000 === 1 ? 'day' : 'other');
  const expected = {
    // range: [all versions: points, step], [young release: points, step], [old release: points, step]
    '24h': [[24, 'hour'], [24, 'hour'], [24, 'hour']],
    '7d': [[7, 'day'], [3, 'day'], [7, 'day']],
    '30d': [[30, 'day'], [72, 'hour'], [30, 'day']],
    '90d': [[90, 'day'], [72, 'hour'], [40, 'day']],
  };
  for (const [range, [all, young, old]] of Object.entries(expected)) {
    const everything = asJson(cardSql(CRASH_ALL), range).find((r) => r.app === 'Android PROD');
    const release = asJson(cardSql(CRASH_RELEASE), range);
    for (const [series, want, what] of [
      [everything.users_series, all, `all versions, ${range}`],
      [everything.anr_series, all, `all versions ANR, ${range}`],
      [release.find((r) => r.app === 'Android PROD').users_series, young, `young release, ${range}`],
      [release.find((r) => r.app === 'Android PROD').anr_series, young, `young release ANR, ${range}`],
      [release.find((r) => r.app === 'iOS PROD').users_series, old, `old release, ${range}`],
    ]) assert.deepEqual([series.length, stepOf(series)], want, what);
    assert.deepEqual(asJson("SELECT '${range}' AS range", range), [{ range }]);
    // the links open the issues in the Firebase console for the range; the release card filters to the release
    const time = { '24h': 'last-twenty-four-hours', '7d': 'last-seven-days', '30d': 'last-thirty-days', '90d': 'last-ninety-days' }[range];
    const app = 'https://console.firebase.google.com/project/demo/crashlytics/app/android:com.example.app';
    assert.equal(everything.link, `${app}/issues?state=open&time=${time}&types=crash`, `all versions link, ${range}`);
    const rel = release.find((r) => r.app === 'Android PROD');
    assert.equal(rel.link, `${app}/issues?state=open&time=${time}&types=crash&versions=${encodeURIComponent(`${android.latest.version} (${android.latest.build})`)}`, `release link, ${range}`);
    // the caption names the step (the range is on the chooser)
    const text = (r) => r.range_text;
    assert.equal(text(everything), { '24h': 'hourly', '7d': 'daily', '30d': 'daily', '90d': 'daily' }[range]);
    assert.equal(text(release.find((r) => r.app === 'Android PROD')), { '24h': 'hourly', '7d': 'daily', '30d': 'hourly', '90d': 'hourly' }[range]);
    assert.equal(text(release.find((r) => r.app === 'iOS PROD')), { '24h': 'hourly', '7d': 'daily', '30d': 'daily', '90d': 'daily' }[range]);
  }
  assert.equal(sql("select count(*) from pg_class where relname = 'crash_metrics'"), '0');

  for (const write of ["insert into panel_state values ('x', '{}', now())", 'select * from panel_state']) {
    assert.notEqual(psql('grafana_ro', write).status, 0, `grafana_ro must not run: ${write}`);
  }
});

test('phone and tablet: every card runs layout.js first, and the cards adapt to their width', () => {
  const cards = buildDashboard().panels.filter((p) => p.type === 'marcusolsson-dynamictext-panel');
  const layout = readFileSync(join(import.meta.dirname, '..', 'grafana', 'cards', 'layout.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const c of cards) assert.ok(c.options.afterRender.startsWith(layout), `${cardName(c) || c.id}: layout.js first`);
  // phone: the stacked panels get the height of their card; tablet: two columns; the desktop grid is not changed
  assert.match(layout, /@media \(max-width: 768\.98px\) \{\s*\.react-grid-item\[style\*="--mdk-h"\] \{ height: var\(--mdk-h\) !important; \}/);
  assert.match(layout, /@media \(min-width: 769px\) and \(max-width: 1099\.98px\)[^]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(layout, /min-width: 1100px/);
  assert.match(layout, /\.mdk\.brief, \.mdk\.rng, \.mdk\.sla\) \{ grid-column: 1 \/ -1; \}/, 'brief, range and incidents span the tablet');
  // the script ends with its block: the card's own script can still return its cleanup
  assert.match(layout.trim(), /^\/\/[^]*\n\{[^]*\}$/);
  const css = cards[0].options.styles;
  for (const q of ['@container (min-width: 640px)', '@container (max-width: 440px)', '@container (max-width: 760px)', '@media (pointer: coarse)']) assert.ok(css.includes(q), q);
  // the Crashlytics graphs: below each other in a card up to 560 px on a phone and a tablet (the card grows there),
  // side by side on the desktop; a column never stays wider than its share (minmax(0, 1fr))
  assert.match(css, /\.mdk \.cc-charts \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(max-width: 1099\.98px\) \{\s*@container \(max-width: 560px\) \{ \.mdk \.cc-charts \{ grid-template-columns: minmax\(0, 1fr\);/);
  // the graphs are drawn again when their box changes width (a resize of the window)
  const crash = cards.find((c) => cardName(c) === CRASH_ALL);
  assert.match(crash.options.afterRender, /new ResizeObserver\(\(\) => \{[^]*requestAnimationFrame\(\(\) => draw\(el\)\)/);
});

test('a panel that is off is not on the board, and the cards that stay fill its place', () => {
  const all = buildDashboard();
  const ids = (d) => d.panels.map((p) => p.id);
  // without a list: all panels (the reference board in git)
  assert.deepEqual(buildDashboard({ enabled: ['prs', 'crashlytics', 'incidents', 'googleplay', 'honeycomb', 'sprint', 'pipelines'] }).panels.map((p) => p.gridPos), all.panels.map((p) => p.gridPos));
  // Honeycomb off: its line goes, the brief is 5 rows shorter
  const noHc = buildDashboard({ enabled: ['prs', 'crashlytics', 'incidents', 'googleplay', 'sprint', 'pipelines'] });
  assert.ok(!noHc.panels.some((p) => /Honeycomb/.test(cardName(p))));
  assert.equal(noHc.panels[0].gridPos.h, all.panels[0].gridPos.h - 5);
  // Pipelines off: the PR card and the incidents card share the line, from x 6 to 24
  const line = (d, y) => d.panels.filter((p) => p.gridPos.x >= 6 && p.gridPos.y === y).map((p) => [p.gridPos.x, p.gridPos.w]);
  const noPipes = buildDashboard({ enabled: ['prs', 'crashlytics', 'incidents'] });
  const prs = noPipes.panels.find((p) => cardName(p) === 'Pull requests');
  const row = line(noPipes, prs.gridPos.y);
  assert.equal(row.length, 2);
  assert.equal(row[0][0], 6);
  assert.equal(row[1][0] + row[1][1], 24);
  // the range chooser stays while Crashlytics or Pipelines is on; ids stay (the panel views link to them)
  assert.ok(noPipes.panels.find((p) => p.options?.content?.includes('mdk rng')).options.content.includes('>for Crashlytics<'), 'the range caption names only the cards that are on');
  assert.ok(!buildDashboard({ enabled: ['prs', 'sprint'] }).panels.some((p) => p.options?.content?.includes('mdk rng')));
  assert.deepEqual(ids(noPipes).filter((id) => ids(all).includes(id)), ids(noPipes));
  // no gaps: each line starts where the one above ends, and every line is full
  for (const d of [noHc, noPipes, buildDashboard({ enabled: ['sprint'] }), buildDashboard({ enabled: ['googleplay', 'honeycomb'] })]) {
    const right = d.panels.filter((p) => p.gridPos.x >= 6);
    const ys = [...new Set(right.map((p) => p.gridPos.y))].sort((a, b) => a - b);
    let y = 0;
    for (const at of ys) {
      assert.equal(at, y, 'no empty line');
      const cells = right.filter((p) => p.gridPos.y === at);
      assert.equal(cells.reduce((n, p) => n + p.gridPos.w, 0), 18, 'the line is full');
      y += Math.max(...cells.map((p) => p.gridPos.h));
    }
    assert.equal(d.panels[0].gridPos.h, Math.max(y, 8), 'the brief is as high as the right side');
  }
  // nothing on: the brief takes the whole width
  assert.deepEqual(buildDashboard({ enabled: [] }).panels.map((p) => p.gridPos.w), [24]);
});

test('every title bar link ends with ↗ and sits on the right', () => {
  const cards = buildDashboard().panels.filter((p) => p.type === 'marcusolsson-dynamictext-panel');
  for (const c of cards) {
    for (const t of [c.options.content, c.options.defaultContent]) {
      for (const a of t.match(/<a class="ttl-link"[^>]*>[^<]*<\/a>/g) ?? []) assert.match(a, / ↗<\/a>$/, `${cardName(c)}: ${a}`);
    }
  }
  // the title takes the free space, so the links go to the right; the title bar has the deslop type (14 px, weight 500)
  assert.match(cards[0].options.styles, /\.mdk \.ttl \{ font-size: 14px; font-weight: 500; [^}]*margin-right: auto;/);
});
