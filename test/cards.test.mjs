// The cards of the board: the queries, templates, scripts and helpers of each card. Every query runs as the read-only role
// board_ro against demo data in a throwaway postgres:16-alpine container. The container part is skipped without Docker.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import Handlebars from 'handlebars';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { buildWorkflow } from '../scripts/build.mjs';
import { boardSql } from '../scripts/db-views.mjs';
import { PARTS, briefIcons, briefSql, buildBoard, messageSql, widgetCard } from '../scripts/cards.mjs';
import { ROOT, exampleConfig } from './harness.mjs';
import { migrate } from './migrate.mjs';
import { demoWidgets } from './board-db.mjs';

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
// The widgets of the demo board: each widget selects everything that the demo data has. The queries run in a throwaway
// database as text, so $1 (the settings of a widget, or the list of the widgets for the brief) is put in as a literal.
// (The GitHub widgets are tested on their own below: the brief tests here count the notifications of the other integrations.)
const DEMO_WIDGETS = demoWidgets(['com.example.app', 'com.example.stall', 'com.example.stage', 'com.example.bad', 'com.example.other']).filter((w) => !w.kind.startsWith('gh-'));
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'`;
const bindSql = (c, widgets) => (c.sql.includes('$1') ? c.sql.replaceAll('$1', lit(c.key === 'brief' ? widgets : c.settings)) : c.sql);
// The board with the demo widgets and the queries with $1 filled in (for the database tests)
const bindBoard = (widgets = DEMO_WIDGETS) => {
  const b = buildBoard({ widgets });
  return { ...b, cards: b.cards.map((c) => ({ ...c, sql: bindSql(c, b.widgets) })) };
};
let useDb = false; // the helpers below read the demo board in the database tests
const current = () => (useDb ? bindBoard() : buildBoard());
const allPanels = (d) => d.cards;
const helpersSource = readFileSync(join(ROOT, 'board', 'cards', 'helpers.js'), 'utf8').replace(/\r\n/g, '\n');
const STYLES = readFileSync(join(ROOT, 'board', 'cards', 'cards.css'), 'utf8').replace(/\r\n/g, '\n');
const UI_STYLES = readFileSync(join(ROOT, 'board', 'ui', 'ui.css'), 'utf8').replace(/\r\n/g, '\n');
const uiSource = readFileSync(join(ROOT, 'board', 'ui', 'ui.js'), 'utf8').replace(/\r\n/g, '\n');
// The Google Play card: its title is the first text of the card
const rolloutCard = (d = current()) => allPanels(d).find((p) => p.template?.startsWith('<div class="mdk play '));
// The title of a card is in its title bar (class ui-title). It can have Handlebars.
const cardName = (p) => p.template?.match(/<span class="ui-title one">([^<]+)</)?.[1] || '';
const byName = (name, d = current()) => allPanels(d).find((p) => cardName(p) === name);
const CRASH_ALL = 'Crashlytics · All versions';
const CRASH_RELEASE = 'Crashlytics · Release {{version}}';
const PIPES = 'Pipelines{{#if names}} · {{names}}{{/if}}';
const SPRINT = 'Sprint · {{sprint}}';
const queries = () => allPanels(current()).map((p) => [cardName(p) || p.key, p.sql]);

test('the cards: the brief, the range chooser and the cards of the right side have their templates, scripts and queries', () => {
  const d = buildBoard();
  const top = d.cards;
  const [brief, chooser] = top;
  assert.deepEqual([brief.key, chooser.key], ['brief', 'range']);
  assert.deepEqual([chooser.header, chooser.pos], [true, null], 'the range chooser is in the header of the board, not in the grid');
  for (const c of [brief.template, brief.emptyTemplate]) assert.doesNotMatch(c, /class="refresh|brief-btns|brief-top|dataTime/, 'the brief has no refresh button and no date line: the header has them');
  // the setup is on the board itself (the header has the Board settings button): the brief has no Setup link
  for (const c of [brief.template, brief.emptyTemplate]) assert.doesNotMatch(c, /class="setup/, 'no Setup link in the brief');
  // every card except the brief and the range chooser has the title bar
  for (const p of top.slice(2)) {
    assert.match(p.template, /<div class="ui-title-bar">/, `${cardName(p)}: the title bar`);
    assert.match(p.emptyTemplate, /<div class="ui-title-bar">(<span class="pl-logo" aria-hidden="true"><\/span>)?<span class="ui-title one">[^<{]+<\/span>/, `${cardName(p)}: the empty card has the title bar`);
    // the links are in the title bar, not in the card
    assert.doesNotMatch(p.template, /class="(cc-foot|ring-foot|inc-head|pl-top|cc-head)"|Open in Jira/, cardName(p));
  }
  // the Play card has its title in the card (with the Play logo), as in the mock-up
  assert.deepEqual(top.map(cardName).filter(Boolean), [CRASH_ALL, CRASH_RELEASE, 'Pull requests', PIPES, 'Incidents',
    'Release Rollout – Google Play', SPRINT, 'Honeycomb · SLOs', 'Honeycomb · queries']);
  // the 2 crash cards draw their graphs and link to the Firebase console
  const crash = top.filter((p) => cardName(p).startsWith('Crashlytics'));
  assert.equal(crash.length, 2);
  for (const c of crash) {
    assert.ok(c.template.includes('{{toolLink link "Crashlytics"}}') && !c.template.includes(`{{viewUrl "${c.id}" true}}`), cardName(c));
    assert.ok(!/Top crashes|Numbers:/.test(c.template), cardName(c));
    assert.match(c.sql, /AS link/, cardName(c));
    assert.match(c.script, /querySelectorAll\('\.mdk \.chart'\)/, cardName(c));
    assert.match(c.sql, /AS users_series,[\s\S]*AS anr_series/, cardName(c));
    // the limits are settings of the widget ($1) for the colors and the red line; the default is the old default
    const cf = "COALESCE\\(\\(\\$1::jsonb->'limits'->>'crashFreeMin'\\)::float8, 90\\)";
    const anr = "COALESCE\\(\\(\\$1::jsonb->'limits'->>'anrMax'\\)::float8, 1\\)";
    assert.match(c.sql, new RegExp(`${cf} AS users_limit, ${anr} AS anr_limit`), cardName(c));
    assert.match(c.sql, new RegExp(`t\\.crash_free_users > ${cf}`), cardName(c));
    assert.match(c.sql, new RegExp(`t\\.anr_rate <= ${anr}`), cardName(c));
    assert.ok(c.sql.includes("jsonb_array_elements(COALESCE($1::jsonb->'apps'"), 'the widget shows only its apps');
  }
  // pull requests, pipelines and incidents; the PR card opens its own expanded view with the tables
  const [prs, pipes] = top.slice(4);
  const [, sprint, slos, hcQueries] = top.slice(7);
  assert.equal(top.length, 11, 'the brief, the chooser, 2 crash cards, pull requests, pipelines, incidents, the Play card, the sprint and 2 Honeycomb cards');
  assert.equal(sprint.sql.includes("platform = '${platform}'"), true, 'the card follows the variable');
  assert.match(sprint.script, /'var-platform'/);
  assert.deepEqual([...sprint.template.matchAll(/data-value="(\w+)"/g)].map((m) => m[1]), ['all', 'android', 'ios', 'bff', 'mine'], 'the chips are the variable values');
  assert.match(sprint.template, /data-value="mine"[^>]*>Mine <b class="ui-filter-n">\{\{mine_tickets\}\}<\/b>/, 'the Mine chip has its count');
  assert.match(sprint.sql, /WHERE platform = 'mine' AND jql = s\.jql\) AS mine_tickets/);
  assert.match(slos.sql, /FROM board_honeycomb_slos ORDER BY rank/);
  assert.match(hcQueries.sql, /FROM board_honeycomb_queries q\nWHERE [\s\S]*m->>'label' IS NOT DISTINCT FROM q\.label[\s\S]*ORDER BY q\.rank/);
  // pipelines: ring, chips, run list
  assert.match(pipes.template, /class="ring"[^>]*data-runs="\{\{ring\}\}"/);
  assert.match(pipes.script, /createElementNS/, 'the script draws the ring');
  assert.ok(pipes.template.includes(`(expanded "${pipes.id}")`) && pipes.template.includes(`{{viewUrl "${pipes.id}" true}}`));
  assert.deepEqual([...pipes.template.matchAll(/data-filter="(\w+)" aria-pressed="(\w+)"/g)].map((m) => [m[1], m[2]]), [['all', 'true'], ['succeeded', 'false'], ['failed', 'false']], 'chips are buttons with aria-pressed');
  assert.match(pipes.template, /<button type="button" class="ui-filter" data-filter="all"/);
  assert.match(pipes.script, /aria-pressed/);
  assert.match(pipes.template, /\{\{#each links\}\}\{\{toolLink url text tip\}\}\{\{\/each\}\}/, 'the DevOps links');
  assert.match(pipes.sql, /finished_at > now\(\) - interval '\$\{range\}'/, 'the card follows the range variable');
  assert.match(brief.sql, /interval '\$\{range\}'/, 'so does the brief');
  assert.ok(prs.template.includes(`(expanded "${prs.id}")`) && prs.template.includes(`{{viewUrl "${prs.id}" true}}`));
  assert.match(prs.sql, /reviewer_votes, action/);
  // the build buttons: in my rows only, with a click handler that posts to the board server
  const mine = prs.template.match(/<div class="prt mine[\s\S]*?<div class="prt review/)[0];
  assert.match(mine, /\{\{#with \(act action\)\}\}<span class="act"/);
  assert.equal(prs.template.split('(act action)').length, 2, 'only my PRs have a build button');
  assert.match(prs.script, /querySelectorAll\('\.mdk \.act'\)/);
  assert.match(prs.script, /const url = '\/api\/action';/);
});

// The helpers of the PR card
const prHelpers = () => cardHelpers();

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
  assert.match(prs.template, /\{\{#with \(prCard data\)\}\}/);
  assert.match(prs.template, /<a class="pt pt-\{\{key\}\} ui-count-row \{\{tone\}\}" href="\{\{viewUrl "[^"]+" true\}\}"/);
  assert.match(prs.script, /querySelectorAll\('\.mdk \.pr-b \.pt'\)/);
  // a click anywhere else on the card opens the panel view with all PRs
  assert.match(prs.script, /querySelector\('\.mdk\.prs:not\(\.open\)'\)[\s\S]*open\.click\(\);\s*window\.__mdkPrFilter = \[\];/);
  assert.match(prs.template, /<span class="ui-filter flt-\{\{key\}\}" title="Show only these PRs"><b class="ui-filter-n fn \{\{tone\}\}">/);
  assert.match(prs.template, /<div class="prt ui-row mine\{\{#if is_draft\}\} draft\{\{\/if\}\}\{\{prTags this\}\}">/);
  assert.match(prs.script, /window\.__mdkPrFilter/);
  // "my PRs" on the board opens all PRs: the "my PRs" chip is not selected
  assert.match(prs.script, /k && k !== 'mine' && !el\.classList\.contains\('calm'\) \? \[k\] : \[\]/);
  // the repos are in the order of config.json, not sorted by name
  assert.match(prs.sql, /ORDER BY repo_pos, list,/);
  assert.match(prs.sql, /changes_requested/);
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
  assert.deepEqual(calm.problems.map((p) => [p.n, p.label, p.tone]), [[0, 'no failed builds', 'calm'], [0, 'no PR waits for you', 'calm'], [0, 'no open comments', 'calm']]);
  assert.deepEqual([calm.repos, calm.review, calm.oldest], ['', 0, null]);
});

const incPanel = () => byName('Incidents');
test('the Incidents card: my count, a bar by status, the time limit rows, the unassigned tile; a click opens the panel view', () => {
  const inc = incPanel();
  assert.match(inc.template, /\{\{#with \(incCard data\)\}\}/);
  assert.ok(inc.template.includes(`<a class="ui-headline" href="{{viewUrl "${inc.id}" true}}"`), 'my count opens the panel view');
  assert.ok(inc.template.includes(`(expanded "${inc.id}")`) && inc.template.includes('{{#with (incLists data)}}'));
  // a click anywhere else on the card opens the panel view
  assert.match(inc.script, /querySelector\('\.mdk\.sla:not\(\.open\)'\)[\s\S]*open\.click\(\)/);
  assert.match(inc.sql, /FROM board_incident_queue q\nLEFT JOIN board_incidents i ON /, 'the total also without incidents');
  assert.match(inc.sql, /m->>'serviceDesk' IS NOT DISTINCT FROM q\.service_desk::text AND m->>'queueId' IS NOT DISTINCT FROM q\.queue_id::text/, 'the widget shows its own queue');
  // the title bar has the Jira link on the right, which opens the queue in a new tab (on the board and in the panel view)
  assert.equal(inc.template.split('<div class="ui-title-bar"><span class="ui-title one">Incidents</span>{{toolLink queueUrl "Jira" "Open the queue in Jira"}}</div>').length, 3);
  assert.match(inc.emptyTemplate, /class="ui-title one">Incidents</, 'the empty card has the title too');

  const h = cardHelpers();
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
  assert.deepEqual([none.mine, none.groups, none.limit, none.calm, none.unassigned, none.unTone, none.total], [0, [], [], '', 0, 'calm', 41]);
  assert.equal(h.incCard([row({})]).calm, 'nothing near the time limit');
  const l = h.incLists(rows);
  assert.deepEqual([l.queue, l.total, l.others, l.mine.length, l.unassigned.length, l.truncated], ['Q', 41, 35, 4, 2, false]);
  assert.deepEqual(l.mine.map((i) => i.cls), ['wait', 'ip', 'todo', 'ip']);
  assert.deepEqual(h.incLists([{ ...q, key: null }]).mine, []);
});

test('the range chooser card', () => {
  const d = buildBoard();
  assert.deepEqual(d.vars.range, { values: ['24h', '7d', '30d', '90d'], default: '7d' });
  assert.deepEqual(d.vars.platform, { values: ['all', 'android', 'ios', 'bff', 'mine'], default: 'all' });
  const chooser = d.cards[1];
  assert.equal(chooser.sql, "SELECT '${range}' AS range", 'the card reads the current value from its query');
  assert.match(chooser.template, /role="radiogroup"/);
  assert.equal(chooser.template.match(/role="radio"/g).length, 4);
  assert.deepEqual([...chooser.template.matchAll(/data-value="(\w+)"/g)].map((m) => m[1]), ['24h', '7d', '30d', '90d'], 'the segments are the variable values');
  assert.doesNotMatch(chooser.template, /hourly|daily/, 'no granularity: the range is also for the pipelines');
  assert.match(chooser.script, /context\.board\?\.setVars/);
  assert.match(chooser.script, /'var-range'/);
  assert.match(STYLES, /prefers-reduced-motion/);
});

test('the card helpers are valid JavaScript and every card template has a root with the theme class', () => {
  const cards = allPanels(buildBoard());
  assert.ok(cards.length >= 5);
  assert.doesNotThrow(() => new Function('context', helpersSource));
  for (const c of cards) {
    if (c.script) assert.doesNotThrow(() => new Function('context', c.script));
    assert.match(c.template, /^<div class="mdk [a-z]+ \{\{mode\}\}(?:[^"]|\{\{[^}]*\}\})*">/);
    assert.doesNotMatch(c.template, /\n/, 'templates are one line');
  }
});

test('every expanded card view has the back link at the top, before the content', () => {
  const cards = allPanels(buildBoard()).filter((p) => /\(expanded "[^"]+"\)/.test(p.template));
  assert.ok(cards.length >= 3);
  for (const c of cards) {
    const html = c.template;
    const back = html.search(/\{\{backLink "[^"]+"\}\}/);
    assert.ok(back > 0, `${cardName(c)}: no back link`);
    const content = html.indexOf('{{#each', html.search(/\(expanded "[^"]+"\)/));
    assert.ok(content === -1 || back < content, `${cardName(c)}: the back link is not at the top`);
  }
});

test('the Refresh button is in the header, not in the brief: the brief has no script for it, and the helper dataTime is gone', () => {
  assert.ok(!existsSync(join(ROOT, 'board', 'cards', 'refresh.js')));
  assert.doesNotMatch(buildBoard().cards[0].script, /n8n refresh|\.mdk \.refresh/);
  assert.equal(cardHelpers().dataTime, undefined);
});

test('no card HTML has <svg>: the SVG comes from a script after the render', () => {
  // The brief icons (brief-icons.js), the Play logo (play-logo.js) and the graphs (charts.js) are drawn after the render.
  for (const p of buildBoard().cards) {
    for (const part of ['template', 'emptyTemplate']) assert.doesNotMatch(p[part] ?? '', /<svg/i, `${p.key}: ${part}`);
  }
  assert.doesNotMatch(helpersSource, /<svg/i, 'helpers');
  const play = buildBoard().cards.find((p) => p.key === 'play');
  assert.match(play.template, /<span class="pl-logo" aria-hidden="true"><\/span>/);
  assert.match(play.emptyTemplate, /<span class="pl-logo" aria-hidden="true"><\/span>/);
  assert.ok(play.script.includes(readFileSync(join(ROOT, 'integrations', 'googleplay', 'play-logo.js'), 'utf8')));
  // run the logo script: 4 coloured paths, once only
  const node = (tag) => ({ tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.kids.push(c); } });
  const span = { firstChild: null, kids: [], appendChild(c) { this.kids.push(c); this.firstChild = c; } };
  const run = () => new Function('context', 'document', readFileSync(join(ROOT, 'integrations', 'googleplay', 'play-logo.js'), 'utf8'))(
    { element: { querySelectorAll: () => [span] } }, { createElementNS: (ns, tag) => node(tag) });
  run(); run();
  assert.equal(span.kids.length, 1);
  assert.deepEqual(span.kids[0].kids.map((k) => k.attrs.fill), ['#2196f3', '#34a853', '#fbbc04', '#ea4335']);
});

test('the brief icons: a Lucide SVG for each item (column ico), inline, with the text icon as fallback', () => {
  const brief = buildBoard().cards[0];
  const icons = briefIcons();
  const used = [...brief.sql.matchAll(/'[^']+'(?: AS icon)?, '([a-z-]+)'(?: AS ico)?,/g)].map((m) => m[1]);
  assert.equal(used.length, 31, 'each brief item has an icon');
  for (const n of used) assert.ok(icons[n], `board/cards/icons/${n}.svg exists`);
  assert.deepEqual(Object.keys(icons).sort(), [...new Set(used)].sort(), 'no unused icon files');
  assert.ok(readFileSync(join(ROOT, 'board', 'cards', 'icons', 'LICENSE'), 'utf8').startsWith('ISC License'));
  // The icons are <svg viewBox> and <path d> (as the Google Play logo), the stroke is in CSS
  for (const [n, paths] of Object.entries(icons)) {
    assert.ok(paths.length > 0, n);
    for (const d of paths) assert.match(d, /^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/, `${n}: path data only`);
  }
  // a circle becomes 2 arcs, a line M L, a rounded rect a closed path
  assert.ok(icons['circle-x'].includes('M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0'));
  assert.ok(icons['circle-pause'].includes('M10 15L10 9'));
  assert.ok(icons['battery-low'].some((d) => d.startsWith('M4 6h12a2 2 0 0 1 2 2v8') && d.endsWith('z')));
  // The template keeps the text icon and the name (data-ico), and the
  // script brief-icons.js draws the SVG
  assert.match(brief.template, /<span class="ico \{\{tone\}\}" data-ico="\{\{ico\}\}">\{\{icon\}\}<\/span>/);
  assert.doesNotMatch(brief.template + helpersSource, /briefIcon|BRIEF_ICONS|<svg/);
  const script = readFileSync(join(ROOT, 'board', 'cards', 'brief-icons.js'), 'utf8').replace('__BRIEF_ICONS__', JSON.stringify(icons));
  const after = brief.script;
  assert.ok(after.includes(script), 'the icon script is in the script of the brief');
  assert.ok(!buildBoard().cards.slice(1).some((p) => p.script?.includes('__BRIEF_ICONS__') || p.script?.includes('"circle-pause"')));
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
  assert.ok(STYLES.includes('.mdk .ico svg { width: 16px; height: 16px; display: block; fill: none; stroke: currentColor; stroke-width: 2;'));
});

function cardHelpers(source = helpersSource) {
  const helpers = {};
  new Function('context', source)({ board: { theme: { isDark: false } }, handlebars: { registerHelper: (n, f) => { helpers[n] = f; } } });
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
const playHelpers = () => cardHelpers();

test('the Google Play card: the query, the track order, the empty card and the template', () => {
  const c = rolloutCard();
  const q = c.sql;
  assert.match(q, /SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url, seen_ms, baseline, message\b/);
  assert.match(q, /round\(extract\(epoch FROM first_seen\) \* 1000\) AS seen_ms, baseline/);
  assert.match(q, /FROM board_play_releases/);
  // the errors of the Play integration (its view board_errors_googleplay) are rows of the card too, so a failing app does not vanish
  assert.match(q, /FROM board_errors_googleplay\) r/);
  assert.match(c.template, /\{\{#each errors\}\}[^]*class="ui-error"[^]*\{\{this\}\}[^]*\{\{\/each\}\}/);
  assert.match(UI_STYLES, /\.ui-error/);
  assert.match(q, /ORDER BY app, CASE track WHEN 'internal' THEN 0 WHEN 'alpha' THEN 1 WHEN 'closed' THEN 1 WHEN 'beta' THEN 2 WHEN 'open' THEN 2 WHEN 'production' THEN 3 ELSE 4 END/);
  // the title bar has the Play logo (inline SVG), the title and the console link, also when empty
  for (const t of [c.template, c.emptyTemplate]) {
    assert.match(t, /^<div class="mdk play \{\{mode\}\} ui-widget">/);
    // the Play logo: an empty span that play-logo.js fills
    assert.match(t, /<span class="pl-logo" aria-hidden="true"><\/span>/, 'the Play logo');
    assert.match(t, /<div class="ui-title-bar"><span class="pl-logo" aria-hidden="true"><\/span>\n?<span class="ui-title one">Release Rollout – Google Play<\/span>/);
  }
  assert.match(c.emptyTemplate, /No Google Play data yet\./);
  assert.match(c.template, /\{\{#with \(playHead data\)\}\}[^]*\{\{toolLink url "Play Console"\}\}/);
  assert.match(c.template, /\{\{#each \(playApps data\)\}\}/);
  // the band: version, pill, caption on the left; the 4 steps on the right
  assert.match(c.template, /class="pl-ver ui-num-l one" title="\{\{about\}\}">\{\{version\}\}<[^]*class="pl-pill \{\{tone\}\}">\{\{pill\}\}<[^]*class="pl-cap one">\{\{caption\}\}</);
  assert.match(c.template, /\{\{#each steps\}\}<div class="pl-step \{\{tone\}\}" title="\{\{name\}\}: \{\{share\}\}"><i><\/i><b>\{\{name\}\}<\/b><span>\{\{share\}\}<\/span><\/div>\{\{\/each\}\}/);
  for (const t of [c.template, c.emptyTemplate]) {
    // only the prepared texts of the helpers; `pct` is a helper of its own, so a field of that name would call it
    assert.doesNotMatch(t, /\{\{(rollout_pct|version_name|version_codes|version_code|status|seen_ms|baseline|pct)\}\}/);
    assert.doesNotMatch(t, /<img|<link|<script|https?:\/\//, 'inline SVG only, no external images, fonts or scripts');
  }
  assert.doesNotMatch(STYLES, /@import|url\(/, 'no external fonts or images');
  for (const cls of ['.pl-step', '.pl-pill.good', '.pl-pill.warn', '.pl-pill.bad']) assert.ok(STYLES.includes(cls), cls);
  assert.ok(UI_STYLES.includes('--on-tone: light-dark('), 'the text on a solid pill is a token');
});

test('the Google Play helper: stable and in rollout (a staged rollout on production)', () => {
  const { playApps, playHead } = playHelpers();
  const one = (rows) => playApps(rows)[0];
  // stable 2.8.1 (completed) and 2.9.0 at 20%: the tile shows the stable release, the rollout card the new one
  let a = one([rel('D', 'production', '2.9.0', 290, 'inProgress', 20, { seen_ms: Date.now() - 3 * H }), rel('D', 'production', '2.8.1', 281, 'completed', 100, { seen_ms: Date.now() - 2 * 24 * H })]);
  assert.deepEqual([a.version, a.pill, a.tone, a.caption], ['2.9.0', 'Rolling out', 'warn', 'Released 3h ago']);
  assert.deepEqual(a.tile, { text: '2.8.1 (100%)', codes: 'Version code 281', tone: 'good', caption: '2d ago' });
  // a release name with a build: only the version ('2.0.0'); the whole name and the version code are in the tooltip
  a = one([rel('D', 'production', '2000 (2.0.0-a1b2c3d4)', 2000, 'inProgress', 1)]);
  assert.deepEqual([a.version, a.about, a.tile.text], ['2.0.0', '2000 (2.0.0-a1b2c3d4) · Version code 2000', '2.0.0 (1%)']);
  // a draft without a name: the version code
  assert.equal(one([rel('D', 'production', null, 120, 'draft', null, { seen_ms: null })]).version, '120');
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

test('the brief query counts the notifications of each severity; the morning message query does not have the counts', () => {
  assert.match(briefSql(), /AS n_bad, .* AS n_warn, .* AS n_info\nFROM picked/);
  assert.doesNotMatch(messageSql(), /n_bad|n_warn|n_info/, 'the n8n workflow stays the same');
  assert.equal(messageSql(), briefSql(PARTS, { counts: false }).trim().replaceAll('${range}', '7d'));
});

test('the brief has no health banner; the query still gives the verdict over all items (for the Teams message)', () => {
  const brief = buildBoard().cards[0];
  assert.match(brief.sql, /count\(\*\) OVER \(\) AS total, CASE WHEN bool_or\(tone = 'bad'\) OVER \(\) THEN 'bad' WHEN bool_or\(tone = 'warn'\) OVER \(\) THEN 'warn' ELSE 'good' END AS verdict, widget, ico,\n/);
  assert.match(brief.sql, /\n  \(SELECT round\(extract\(epoch FROM max\(generated_at\)\) \* 1000\) FROM board_updates\) AS upd_ms,\n  \(SELECT panel FROM board_updates ORDER BY generated_at LIMIT 1\) AS old_panel,\n  \(SELECT round\(extract\(epoch FROM min\(generated_at\)\) \* 1000\) FROM board_updates\) AS old_ms,\n  count\(\*\) FILTER \(WHERE tone = 'bad'\) OVER \(\) AS n_bad, count\(\*\) FILTER \(WHERE tone = 'warn'\) OVER \(\) AS n_warn, count\(\*\) FILTER \(WHERE tone = 'info'\) OVER \(\) AS n_info\nFROM picked ORDER BY sev, ord, title LIMIT 8$/);
  assert.equal(cardHelpers().health, undefined, 'no health helper');
  const c = brief.template;
  const e = brief.emptyTemplate;
  for (const t of [c, e]) {
    assert.doesNotMatch(t, /class="health|hl-ico|hl-word|Healthy/, 'no health banner');
    assert.doesNotMatch(t, /class="refresh/, 'the refresh button is in the header');
    assert.match(t, /\{\{greeting\}\}/, 'the greeting stays');
    assert.doesNotMatch(t, /<img|<link|<script|https?:\/\//);
  }
  assert.doesNotMatch(STYLES, /\.health|\.hl-/, 'no health styles');
  // an item title has the ink of its tone, also as a link; an item with a URL has the ↗ button to its console
  for (const t of ['bad', 'warn', 'good', 'info']) assert.ok(STYLES.includes(`.mdk .todo.${t} .todo-t { color: var(--`), t);
  assert.match(c, /\{\{#if url\}\}\{\{#extLink url class="todo-go" title="Open in the console"\}\}↗\{\{\/extLink\}\}\{\{\/if\}\}/);
});

test('the brief title opens the detail view of its widget (column widget), else the console URL', () => {
  const d = buildBoard();
  const brief = d.cards[0];
  const c = brief.template;
  // the list of widget ids replaces __VIEWS__: the widgets that have a detail view
  assert.doesNotMatch(c, /__VIEWS__/);
  const ids = JSON.parse(/\{\{#if \(briefView widget '([^']+)'\)\}\}/.exec(c)[1]);
  assert.deepEqual(ids, ['crash-all', 'crash-release', 'prs', 'pipelines', 'incidents']);
  assert.match(c, /\{\{#if \(briefView widget '[^']+'\)\}\}<a class="todo-t" href="\{\{briefView widget '[^']+'\}\}" title="Open the widget">\{\{title\}\}<\/a>\{\{else if url\}\}\{\{#extLink url class="todo-t"\}\}\{\{title\}\}\{\{\/extLink\}\}/);
  // a board with only some widgets: only these are in the list
  const live = buildBoard({ enabled: ['prs', 'incidents'] });
  assert.deepEqual(JSON.parse(/briefView widget '([^']+)'/.exec(live.cards[0].template)[1]).sort(), ['incidents', 'prs']);
  // two widgets of one kind: both have a view, and a user widget has its own id
  const two = buildBoard({ widgets: [{ id: 'wa1', kind: 'pipelines', settings: {} }, { id: 'wb2', kind: 'pipelines', settings: {} }, { id: 'wc3', kind: 'play', settings: {} }] });
  assert.deepEqual(JSON.parse(/briefView widget '([^']+)'/.exec(two.cards[0].template)[1]), ['wa1', 'wb2']);
  // the helper: the detail view URL of the widget, '' without a widget or for a widget that has no view
  const { briefView } = cardHelpers();
  const saved = globalThis.window;
  globalThis.window = { location: { pathname: '/d/morning-deck', search: '?orgId=1&var-range=7d' } };
  try {
    assert.equal(briefView('prs', JSON.stringify(ids)), '/d/morning-deck?orgId=1&var-range=7d&viewPanel=panel-prs');
    assert.equal(briefView(null, JSON.stringify(ids)), '');
    assert.equal(briefView('sprint', JSON.stringify(ids)), '');
    assert.equal(briefView('prs', '[]'), '');
  } finally {
    globalThis.window = saved;
  }
});

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
const available = docker(['info']).status === 0;
const name = `morning-deck-cards-test-${randomBytes(4).toString('hex')}`;
let started = false;
after(() => {
  if (started) docker(['rm', '-f', '-v', name]);
});

const psql = (user, text, vars = []) => docker(['exec', '-i', '-e', 'PGPASSWORD=ro-test', '-e', 'PGOPTIONS=-c app.user_id=local', name, 'psql', '-h', '127.0.0.1', '-U', user, '-d', 'morning_deck',
  '-v', 'ON_ERROR_STOP=1', ...vars, '-q', '-t', '-A', '-F', '|'], text);
const sql = (text, user = 'morning_deck', vars) => {
  const r = psql(user, text, vars);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('every dashboard query runs as board_ro, and board_ro cannot write', { skip: !available && 'Docker is not available' }, async (t) => {
  const run = docker(['run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=morning_deck', '-e', 'POSTGRES_DB=morning_deck', 'postgres:16-alpine']);
  if (run.status !== 0) return t.skip(`cannot start postgres:16-alpine: ${run.stderr.trim()}`);
  started = true;
  useDb = true;
  let ready = 0;
  for (let i = 0; i < 60 && ready < 2; i++) {
    ready = psql('morning_deck', 'select 1').status === 0 ? ready + 1 : 0;
    if (ready < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(ready, 2, 'postgres did not start');

  // Like the db-init service: migrations, then views and role. Twice, because it runs at each start.
  migrate(name);
  migrate(name);
  const init = boardSql();
  sql(init, 'morning_deck', ['-v', 'board_password=ro-test', '-v', 'board_rw_password=rw-test', '-v', 'board_sync_password=sync-test']);
  sql(init, 'morning_deck', ['-v', 'board_password=ro-test', '-v', 'board_rw_password=rw-test', '-v', 'board_sync_password=sync-test']);

  const rawBrief = () => current().cards[0].sql;
  const brief = () => rawBrief().replaceAll('${range}', '7d'); // the default range
  assert.match(sql(brief(), 'board_ro'), /^\?\|No data yet\|/, 'before the first run the brief says so');

  const store = Object.fromEntries(buildWorkflow(exampleConfig).nodes
    .filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
  const withData = (query, data) => query.replaceAll('$2', "'local'").replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);
  const now = new Date().toISOString();
  const { crash, incidents, honeycomb, sprint, play, pipelines, github, ...prs } = demo;
  sql(withData(store['Store PRs'], { ...prs, generatedAt: now, repos: [...prs.repos, { label: 'Broken', error: 'HTTP 401', mine: [], review: [] }] }));
  sql(withData(store['Store incidents'], { ...incidents, generatedAt: now }));
  sql(withData(store['Store honeycomb'], { ...honeycomb, generatedAt: now }));
  sql(withData(store['Store sprint'], { ...sprint, generatedAt: now }));
  // the demo runs are from the past: move them so that the newest run finished 2 hours ago
  const shift = Date.now() - Date.parse('2026-11-22T10:00:00Z');
  const move = (t) => (t ? iso(Date.parse(t) + shift) : t);
  sql(withData(store['Store pipelines'], { ...pipelines, generatedAt: now, runs: pipelines.runs.map((r) => ({ ...r, startedAt: move(r.startedAt), finishedAt: move(r.finishedAt) })) }));
  const moveGh = (v) => (Array.isArray(v) ? v.map(moveGh) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ['createdAt', 'updatedAt', 'requestedAt', 'startedAt', 'finishedAt'].includes(k) ? move(x) : moveGh(x)])) : v);
  sql(withData(store['Store GitHub'], { ...moveGh(github), generatedAt: now }));
  // the demo history is from the past: move it so that its last point is now
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a) => retime(a, Date.now())) }));
  sql(withData(store['Store Play'], { ...play, generatedAt: now }));
  assert.equal(sql("select string_agg(panel, ',' order by panel) from panel_state"), 'crash,github,honeycomb,incidents,pipelines,play,prs,sprint', 'one row per panel');
  assert.equal(sql("select data ? 'play' from panel_state where panel = 'prs'"), 'f', 'the PR row has no Play data');

  const counts = (q) => sql(q, 'board_ro');
  assert.equal(counts("select count(*) from board_prs where list = 'mine'"), '3');
  assert.equal(counts("select count(*) from board_prs where list = 'review'"), '3');
  assert.equal(counts("select string_agg(key || ':' || sla_state, ',' order by key) from board_incidents"), 'SD-1188:paused,SD-1201:due soon,SD-1210:breached,SD-1214:ok');
  assert.equal(counts("select count(*) from board_crash_issues where kind = 'top'"), '2');
  assert.equal(counts("select count(*) from board_crash_issues where kind = 'all' and version is null"), '3');
  assert.equal(counts("select reviewer_votes::text from board_prs where pr_id = 102"), '[{"name": "Sam Lee", "vote": -5}]');
  // the build button: Rerun a failed build, Run build when there is none, nothing when the build is OK or in review
  assert.equal(counts("select string_agg(pr_id || ':' || coalesce(action->>'label', '-'), ',' order by pr_id) from board_prs where list = 'mine'"),
    '101:-,102:Rerun,103:Run build');
  assert.equal(counts("select action->'params'->>'action' || '|' || (action->'params'->>'buildId') || '|' || (action->'params'->>'org') from board_prs where pr_id = 102"),
    'rerun|9|example');
  assert.equal(counts("select concat_ws('|', action->'params'->>'definitionId', action->'params'->>'prId') from board_prs where pr_id = 103"), '1|103');
  assert.equal(counts("select count(*) from board_prs where list = 'review' and action is not null"), '0');
  assert.equal(counts("select concat_ws('|', users, release_users, release_crash_free_sessions, version) from board_crash_apps where app = 'Android PROD'"),
    '52000|8100|99.92|3.4.0-1a2b3c4d');
  assert.equal(counts('select string_agg(person || \':\' || incidents, \',\' order by person) from board_incident_others'), 'Kim Novak:2,Sam Lee:1');
  assert.equal(counts('select source || \': \' || message from board_errors'), 'Broken: HTTP 401');
  // Honeycomb: the SLOs in the order of the snapshot (worst first), and the queries with their groups
  assert.equal(counts("select string_agg(state || ':' || budget_remaining, ',' order by rank) from board_honeycomb_slos"), 'triggered:-95.3,ok:-64.5,ok:18.3,ok:98.6');
  assert.equal(counts("select string_agg(label || ':' || time_window || ':' || total, ',' order by rank) from board_honeycomb_queries"), 'Android failing requests:24h:186,iOS failing requests:24h:1013');
  assert.equal(counts("select string_agg(query_rank || '.' || rank || ':' || value, ',' order by query_rank, rank) from board_honeycomb_rows"), '1.1:84,1.2:58,1.3:44,2.1:997,2.2:16');

  // pipelines: partial counts as succeeded, canceled is kept, the duration is in seconds
  assert.equal(counts("select string_agg(pipeline || ':' || result || ':' || n, ',' order by pipeline, result) from (select pipeline, result, count(*) n from board_pipeline_runs group by 1, 2) c"),
    'Android CI:canceled:1,Android CI:failed:4,Android CI:succeeded:6,iOS CI:failed:1,iOS CI:succeeded:9');
  assert.equal(counts("select count(*) from board_pipeline_runs where partial"), '1');
  assert.equal(counts("select concat_ws('|', duration_s, requested_by, branch) from board_pipeline_runs where run_id = 5001"), '840|Alex Demo|develop');
  assert.equal(counts("select string_agg(pipeline || ':' || org || ':' || project, ',' order by pipeline) from board_pipelines"), 'Android CI:example:App,iOS CI:example:App');
  assert.equal(counts("select count(*) from board_updates where panel = 'Pipelines'"), '1');
  // the DevOps links of the card: the page of each pipeline, not the list of all pipelines of the project
  const pipesCard = byName(PIPES);
  const pipeRows = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${pipesCard.sql.replaceAll('${range}', '7d')}) q`, 'board_ro'));
  const { links, manyLinks } = cardHelpers().pipeStats(pipeRows);
  assert.deepEqual(links.map((l) => l.name), ['Android CI', 'iOS CI']);
  assert.deepEqual(links.map((l) => l.url), ['Android CI', 'iOS CI'].map((n) => pipeRows.find((r) => r.pipeline === n).url), 'the url of the pipeline');
  for (const l of links) assert.match(l.url, /\/_build\?definitionId=\d+$/, 'the page of the pipeline, not the list of the project');
  assert.equal(manyLinks, true, 'with 2 pipelines each link has its name');
  assert.deepEqual(links.map((l) => [l.text, l.tip]), [['DevOps · Android CI', 'Azure DevOps · Android CI'], ['DevOps · iOS CI', 'Azure DevOps · iOS CI']], 'the text and the tooltip of the link');
  // GitHub: the groups, the votes of the reviewers, the checks and the runs
  assert.equal(counts("select string_agg(number || ':' || grp, ',' order by number) from board_gh_prs"), '11:mine,12:mine,13:mine,14:review,15:bots,16:other');
  assert.equal(counts('select reviewer_votes::text from board_gh_prs where number = 11'), '[{"name": "hubot-dev", "vote": -5}]');
  assert.equal(counts('select concat_ws(\'|\', build_state, failed_check) from board_gh_prs where number = 11'), 'failed|build (ubuntu)');
  assert.equal(counts("select string_agg(result || ':' || n, ',' order by result) from (select result, count(*) n from board_gh_runs group by 1) c"), 'failed:2,succeeded:3');
  assert.equal(counts("select count(*) from board_updates where panel = 'GitHub'"), '1');
  const ghWidgets = demoWidgets();
  const ghPrs = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${widgetCard(ghWidgets.find((w) => w.kind === 'gh-prs')).sql}) q`.replace(/\$1/g, `'${JSON.stringify(ghWidgets.find((w) => w.kind === 'gh-prs').settings)}'::jsonb`), 'board_ro'));
  const ghCard = cardHelpers().ghCard(ghPrs);
  assert.deepEqual([ghCard.mine, ghCard.problems.map((x) => x.n), ghCard.tile.n, ghCard.tile.statusTone], [3, [1, 1, 2], 1, 'bad'], 'my PRs, failed checks, waiting for author, open comments, one late review');
  assert.deepEqual(cardHelpers().ghGroups(ghPrs).map((g) => [g.key, g.rows.length, g.open]), [['mine', 3, true], ['review', 1, true], ['other', 1, true], ['bots', 1, false]], 'the groups; the bots are folded');
  assert.deepEqual(cardHelpers().ghGroups(ghPrs.filter((p) => p.grp === 'mine')).map((g) => g.key), ['mine'], 'an empty group is not there');
  // the GitHub link of the title bar: one repository opens its pull requests, more open a search of all of them
  const ghSel = ghWidgets.find((w) => w.kind === 'gh-prs').settings.repos;
  const ghLinks = cardHelpers().ghLinks(ghPrs);
  assert.equal(ghLinks.length, 1);
  assert.equal(ghLinks[0].text, 'GitHub');
  if (ghSel.length > 1) assert.equal(ghLinks[0].url, 'https://github.com/pulls?q=' + encodeURIComponent(['is:open', 'is:pr', ...ghSel.map((r) => `repo:${r.owner}/${r.repo}`)].join(' ')));
  assert.deepEqual(cardHelpers().ghLinks([{ owner: 'octo-org', repo_name: 'demo-repo' }]).map((l) => l.url), ['https://github.com/octo-org/demo-repo/pulls']);
  // a selected repository without an open PR is one row without a number: it has the link, and it is not a PR
  const ghEmptySettings = { repos: [{ owner: 'octo-org', repo: 'no-prs-here', label: 'Quiet' }], limits: {} };
  const ghEmpty = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${widgetCard({ id: 'x', kind: 'gh-prs', settings: ghEmptySettings }).sql}) q`.replace(/\$1/g, `'${JSON.stringify(ghEmptySettings)}'::jsonb`), 'board_ro'));
  assert.deepEqual(ghEmpty.map((r) => [r.repo, r.owner, r.repo_name, r.number]), [['Quiet', 'octo-org', 'no-prs-here', null]]);
  assert.ok(Number(ghEmpty[0].synced_ms) > 0, 'the time of the sync without a PR');
  assert.deepEqual([cardHelpers().ghCard(ghEmpty).mine, cardHelpers().ghGroups(ghEmpty).length], [0, 0]);
  assert.equal(cardHelpers().ghLinks(ghEmpty)[0].url, 'https://github.com/octo-org/no-prs-here/pulls');
  // the Incidents card on the demo data: 2 mine (1 in progress and due soon, 1 waiting), 2 unassigned (1 breached), 7 in all teams
  const incRows = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${incPanel().sql}) q`, 'board_ro'));
  const ic = cardHelpers().incCard(incRows);
  assert.deepEqual([ic.mine, ic.unassigned, ic.unDue, ic.total], [2, 2, 1, 7]);
  assert.deepEqual(ic.groups.map((g) => [g.label, g.n, g.cls]), [['in progress', 1, 'ip'], ['waiting for reporter', 1, 'wait']]);
  assert.deepEqual(ic.limit.map((x) => [x.n, x.tone, x.label, x.time]), [[1, 'warn', 'due in < 24 h · next SD-1201', '5h 10m']]);


  assert.equal(counts("select string_agg(panel, ',' order by panel) from board_updates"), 'Crashlytics,GitHub,Google Play,Honeycomb,Incidents,Pipelines,Pull requests,Sprint');
  // the sprint: a row per ticket, a row per platform filter, and the numbers of the card
  assert.equal(counts('select count(*) from board_sprint'), '15');
  assert.equal(counts("select string_agg(stage || ':' || n, ',' order by o) from (select stage, min(stage_order) o, count(*) n from board_sprint group by stage) q"), 'open:4,progress:3,review:4,test:1,done:3');
  assert.equal(counts("select count(*) from board_sprint where is_android and is_ios"), '1', 'a ticket of 2 platforms is in both filters');
  assert.equal(counts("select string_agg(platform || ':' || tickets || '/' || sp_planned || '/' || sp_done, ',' order by platform) from board_sprint_summary"), 'all:15/41/5,android:6/18/2,bff:3/8/2,ios:6/16/1,mine:3/8/0');
  const sprintCard = (platform) => JSON.parse(counts(`select row_to_json(q) from (${byName(SPRINT).sql.replaceAll('${platform}', platform)}) q`));
  const all = sprintCard('all');
  assert.deepEqual([all.sprint, all.tickets, all.sp_planned, all.sp_done, all.sp_in_progress, all.sp_open, all.done_pct, all.progress_pct, all.unestimated], ['Sprint 25', 15, 41, 5, 30, 6, 12, 73, 1]);
  assert.deepEqual([all.open_tickets, all.progress_tickets, all.review_tickets, all.test_tickets, all.done_tickets], [4, 3, 4, 1, 3]);
  assert.deepEqual([all.all_tickets, all.android_tickets, all.ios_tickets, all.bff_tickets], [15, 6, 6, 3], 'the chips show the count of each platform');
  assert.equal(sprintCard('ios').sp_planned, 16, 'the card follows the platform');
  assert.match(all.end_text, /^16 Dec$/);
  // the brief has a sprint item from 2 days before the end: move the end far away, so that the brief below does not
  // depend on today's date
  const sprintEnding = (endDate) => sql(withData(store['Store sprint'], { ...sprint, generatedAt: now, boards: [{ ...sprint.boards[0], sprint: { ...sprint.boards[0].sprint, endDate } }] }));
  sprintEnding(iso(Date.now() + 90 * 86400000));

  assert.deepEqual(sql(brief(), 'board_ro').split('\n').map((l) => l.split('|')[1]), [
    'SD-1210 breached its SLA', 'Android CI: 33% of runs failed', 'Build failed: Fix crash when the route has no waypoints', 'No fresh data: Pull requests',
    'Rollout halted: Android BETA closed 3.5.1', 'SLO burn alert: Shop: Payment endpoints available and fast', 'iOS CI: 10% of runs failed', '1 pull request has unresolved comments',
  ], 'the brief: most urgent first, at most 8; pipelines by failure rate (7 days: Android 3 of 9, iOS 1 of 10)');
  assert.match(sql(brief(), 'board_ro'), /\|3 of 9 runs · last 7 days\|/);
  assert.match(sql(brief(), 'board_ro'), /\|1 of 10 runs · last 7 days\|/);
  assert.equal(sql(brief(), 'board_ro').split('\n')[0].split('|')[5], '17', 'the brief counts all items');
  // total and verdict (for the Teams message): the same on every row, over all items (also the ones not shown)
  assert.deepEqual(sql(brief(), 'board_ro').split('\n').map((l) => l.split('|').slice(5, 7)),
    Array(8).fill(['17', 'bad']), 'the same verdict columns on every row');
  // the card of each item (column view): the SLA, Android CI, the build, the broken repo, the Play halt and the SLO
  // (no panel view), iOS CI, the comments
  assert.deepEqual(sql(brief(), 'board_ro').split('\n').map((l) => l.split('|')[7]),
    ['incidents', 'pipelines', 'prs', 'prs', 'play', 'hc-slos', 'pipelines', 'prs']);
  // the icon of each item (column ico, a Lucide SVG of board/cards/icons)
  assert.deepEqual(sql(brief(), 'board_ro').split('\n').map((l) => l.split('|')[8]),
    ['siren', 'circle-x', 'package-x', 'refresh-cw-off', 'circle-pause', 'flame', 'circle-x', 'message-square-more']);
  // the time of the data (columns upd_ms, old_panel, old_ms): the same on every row, newest >= oldest
  const times = sql(brief(), 'board_ro').split('\n').map((l) => l.split('|').slice(9, 12));
  assert.ok(times.every((t) => t.join() === times[0].join()), 'the same data time on every row');
  assert.match(times[0][0], /^\d{13}$/);
  assert.match(times[0][2], /^\d{13}$/);
  assert.ok(Number(times[0][0]) >= Number(times[0][2]));
  assert.ok(['Pull requests', 'Crashlytics', 'Incidents', 'Google Play', 'Honeycomb', 'Sprint', 'Pipelines'].includes(times[0][1]), times[0][1]);
  // the notifications of each severity (columns n_bad, n_warn, n_info), counted before the limit of 8: the switcher of the tabs shows them
  const sev = sql(brief(), 'board_ro').split('\n').map((l) => l.split('|').slice(12, 15).map(Number));
  assert.ok(sev.every((s) => s.join() === sev[0].join()), 'the same counts on every row');
  assert.ok(sev[0][0] > 0 && sev[0][0] + sev[0][1] + sev[0][2] <= 17, `counts of the demo data: ${sev[0]}`);

  // ---- Google Play: the card and the brief -------------------------------------------------------------------
  const playSql = rolloutCard().sql;
  const playRows = () => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${playSql}) q`, 'board_ro'));
  const helpers = cardHelpers();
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
  // the release log view, as board_ro
  assert.equal(sql('select count(*) from board_play_log', 'board_ro'), '6', 'one row per logged release (no draft)');

  // Review Focus 5: a halted release on a closed track (no rollout), a rollout on production and one on internal
  const fullBrief = () => sql(brief().replace(/LIMIT \d+$/, ''), 'board_ro').split('\n').map((l) => l.split('|'));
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
  assert.equal(sql("select string_agg(version_code || ':' || baseline, ',' order by version_code) from board_play_log where package_name = 'com.example.app' and version_code < 300", 'board_ro'),
    '180:false,190:false,200:false,210:false');
  // a rollout below 1% keeps its decimal in the brief
  sql(withData(store['Store Play'], { generatedAt: now, errors: [], apps: [{ label: 'Demo', packageName: 'com.example.app', consoleUrl: null, errors: [], tracks: [
    { track: 'production', releases: [{ name: '1.9.0', versionCodes: [190], status: 'inProgress', rolloutPct: 0.5 }] },
  ] }] }));
  assert.ok(fullBrief().some((r) => r[1] === 'Rolling out 1.9.0 at 0.5%'), 'the brief shows 0.5%');
  // a release name with a build: the brief shows only the version
  sql(withData(store['Store Play'], { generatedAt: now, errors: [], apps: [{ label: 'Demo', packageName: 'com.example.app', consoleUrl: null, errors: [], tracks: [
    { track: 'production', releases: [{ name: '2000 (2.0.0-a1b2c3d4)', versionCodes: [2000], status: 'inProgress', rolloutPct: 1 }] },
  ] }] }));
  assert.ok(fullBrief().some((r) => r[1] === 'Rolling out 2.0.0 at 1%'), 'the brief shows 2.0.0');
  // a stalled rollout (5 days at 20%, limit 3) and a release halted 4 days ago: the brief
  const daysAgo = (d) => new Date(Date.now() - d * 86400000 - 3600000).toISOString();
  const stall = (generatedAt, tracks) => sql(withData(store['Store Play'], { generatedAt, errors: [], apps: [{ label: 'Stall', packageName: 'com.example.stall', consoleUrl: 'https://example.com/stall', errors: [], tracks }] }));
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
  const verdict = (limit) => sql(brief().replace(/LIMIT \d+$/, `LIMIT ${limit}`), 'board_ro').split('\n').map((l) => l.split('|').slice(5, 7));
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
  // crash-free users within 0.1 points above the minimum (90): only with 1000 users or more. The brief reads the totals of the
  // range that the `days` limit of the widget names (7 days here).
  const near = (users, crashFreeUsers = 90.05) => { storeCrash((a) => ({ ...a, users, crashFreeUsers, totals: { ...a.totals, '7d': { ...a.totals['7d'], users, crashFreeUsers } } })); return only(/^Crash-free users at/); };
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
  assert.equal(sql(brief(), 'board_ro').split('\n')[0].split('|')[5], '17', 'the demo brief is back');
  // per widget: each widget checks its own alert limits; an item that two widgets show appears once, with the worst severity
  const base = DEMO_WIDGETS.find((w) => w.id === 'pipelines');
  const pipeWidget = (id, limits) => ({ ...base, id, settings: { ...base.settings, limits } });
  const failItems = (...ws) => sql(bindBoard([...DEMO_WIDGETS.filter((w) => w.id !== 'pipelines'), ...ws]).cards[0].sql.replaceAll('${range}', '7d'), 'board_ro')
    .split('\n').map((l) => l.split('|')).filter((r) => /^Android CI: \d+% of runs failed/.test(r[1])).map((r) => [r[1], r[4]]);
  assert.deepEqual(failItems(pipeWidget('a', { failWarn: 0.1, failBad: 0.25 })), [['Android CI: 33% of runs failed', 'bad']]);
  assert.deepEqual(failItems(pipeWidget('a', { failWarn: 0.1, failBad: 0.5 })), [['Android CI: 33% of runs failed', 'warn']], 'the limits of the widget decide the severity');
  assert.deepEqual(failItems(pipeWidget('b', { failWarn: 0.4, failBad: 0.5 })), [], 'a widget with higher limits has no alert');
  assert.deepEqual(failItems(pipeWidget('a', { failWarn: 0.1, failBad: 0.5 }), pipeWidget('b', { failWarn: 0.1, failBad: 0.25 })), [['Android CI: 33% of runs failed', 'bad']], 'two widgets, one notification, the worst severity');
  // a staged rollout through the query: stable 2.8.1 with 2.9.0 at 20%, then only 2.9.0 (completed), then production
  // with only a draft (the internal release instead)
  const stage = (releases, others = []) => sql(withData(store['Store Play'], { generatedAt: new Date().toISOString(), errors: [], apps: [{ label: 'Stage', packageName: 'com.example.stage', consoleUrl: '#', errors: [],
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
  assert.equal(counts("select string_agg(pr_id || ':' || changes_requested, ',' order by pr_id) from board_prs where list = 'mine'"),
    '101:false,102:true,103:false', 'a vote of -5 or -10 asks the author for changes');

  for (const [title, query] of queries()) {
    const text = query.replaceAll('${range}', '7d').replaceAll('${platform}', 'all').replaceAll(/\$__timeFilter\(([\w.]+)\)/g, "$1 > now() - interval '2 days'");
    const r = psql('board_ro', text);
    assert.equal(r.status, 0, `${title}: ${r.stderr}`);
    assert.notEqual(r.stdout.trim(), '', `${title} returns no rows with demo data`);
  }
  const pipesPanel = byName(PIPES);
  const pipesRows = JSON.parse(sql(`select json_agg(row_to_json(q)) from (${pipesPanel.sql.replaceAll('${range}', '7d')}) q`, 'board_ro'));
  assert.equal(cardHelpers().pipeStats(pipesRows).names, 'Android CI · iOS CI', 'the Pipelines card title has the pipeline names');

  // The pipelines card and the brief per range: the run of 40 days ago counts only in 90 days
  const pipelineCounts = (range) => {
    const rows = asJsonRange(card(PIPES), range).filter((r) => r.run_id !== null);
    return ['failed', 'succeeded', 'canceled'].map((x) => rows.filter((r) => r.result === x).length);
  };
  const briefAt = (range) => sql(rawBrief().replaceAll('${range}', range), 'board_ro').split('\n').map((l) => l.split('|')[1]);
  const asJsonRange = (query, range) => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${query.replaceAll('${range}', range)}) q`, 'board_ro'));
  const card = (title) => byName(title).sql;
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
  const ios = { ...retime(crash.apps[0], clock, { hours: 168, days: 90, young: { hours: 168, days: 40 } }), label: 'iOS PROD', appId: 'ios-app' };
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: new Date().toISOString(), apps: [android, ios] }));
  const dashboard = bindBoard();
  const cardSql = (title) => byName(title, dashboard).sql;
  const asJson = (query, range) => JSON.parse(sql(`select json_agg(row_to_json(q)) from (${query.replaceAll('${range}', range)}) q`, 'board_ro'));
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

  assert.notEqual(psql('board_ro', "insert into panel_state (user_id, panel, data, generated_at) values ('local', 'x', '{}', now())").status, 0, 'board_ro must not write');
  assert.equal(sql("set app.user_id = ''; select count(*) from panel_state", 'board_ro').split('\n').pop(), '0', 'with no user id, board_ro reads no row of the table (row security)');
  useDb = false;
});

test('phone and tablet: the cards adapt to their width', () => {
  const cards = buildBoard().cards;
  const css = STYLES;
  for (const q of ['@container (min-width: 640px)', '@container (max-width: 440px)', '@container (max-width: 760px)', '@media (pointer: coarse)']) assert.ok(css.includes(q), q);
  // the Crashlytics graphs: below each other in a card up to 560 px on a phone and a tablet (the card grows there),
  // side by side on the desktop; a column never stays wider than its share (minmax(0, 1fr))
  assert.match(css, /\.mdk \.cc-charts \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(max-width: 1099\.98px\) \{\s*@container \(max-width: 560px\) \{ \.mdk \.cc-charts \{ grid-template-columns: minmax\(0, 1fr\);/);
  // the graphs are drawn again when their box changes width (a resize of the window)
  const crash = cards.find((c) => cardName(c) === CRASH_ALL);
  assert.match(crash.script, /new ResizeObserver\(\(\) => \{[^]*requestAnimationFrame\(\(\) => draw\(el\)\)/);
});

test('every title bar link is made by toolLink: it ends with ↗, has a tooltip and sits on the right', () => {
  for (const c of buildBoard().cards) {
    for (const t of [c.template, c.emptyTemplate]) {
      // the title bar has no plain link and no copy of the markup of the tool link: only the helper
      for (const bar of t.match(/<div class="ui-title-bar">.*?<\/div>/g) ?? []) {
        assert.doesNotMatch(bar, /<a[ >]|ui-tool-link/, `${cardName(c)}: a title bar link must use {{toolLink}}: ${bar}`);
      }
    }
  }
  // the widgets that have a tool link in the title bar
  const links = Object.fromEntries(buildBoard().cards.map((c) => [c.key, [...(c.template.match(/\{\{toolLink [^}]*\}\}/g) ?? [])]]));
  assert.deepEqual(Object.keys(links).filter((k) => links[k].length), ['crash-all', 'crash-release', 'pipelines', 'incidents', 'play', 'sprint']);
  assert.equal(links.incidents.length, 2, 'the Jira link of the Incidents widget: in the detail view and on the board');
  // the title takes the free space, so the links go to the right; the title bar has the deslop type (14 px, weight 500)
  assert.match(UI_STYLES, /\.mdk \.ui-title \{ font-size: var\(--fs-l\); font-weight: 500; [^}]*margin-right: auto;/);
});

// Board UI (board/ui/ui.js) with the real Handlebars; helpers.js is loaded as well (backLink uses its helper viewUrl)
function uiHandlebars(search = '?var-range=7d&viewPanel=panel-3') {
  const hb = Handlebars.create();
  const context = { board: { theme: { isDark: false } }, handlebars: hb };
  new Function('context', uiSource)(context);
  new Function('context', helpersSource)(context);
  globalThis.window = { location: { pathname: '/', search } };
  return (template, data = {}) => hb.compile(template)(data);
}

test('Board UI: toolLink escapes its values, ends with ↗, has a tooltip and prints nothing without a url', () => {
  const run = uiHandlebars();
  assert.equal(run('{{toolLink url "Jira" "Open the queue in Jira"}}', { url: 'https://x.test/q?a=1&b="2"' }),
    '<a class="ui-tool-link" href="https://x.test/q?a&#x3D;1&amp;b&#x3D;&quot;2&quot;" target="_blank" rel="noopener" title="Open the queue in Jira">Jira ↗</a>');
  assert.equal(run('{{toolLink url "Jira"}}', { url: '#' }), '<a class="ui-tool-link" href="#" target="_blank" rel="noopener" title="Open in Jira">Jira ↗</a>', 'the default tooltip');
  assert.equal(run('{{toolLink url text}}', { url: '#', text: '<b>x</b>' }), '<a class="ui-tool-link" href="#" target="_blank" rel="noopener" title="Open in &lt;b&gt;x&lt;/b&gt;">&lt;b&gt;x&lt;/b&gt; ↗</a>', 'the text and the tooltip are escaped');
  for (const url of ['', null, undefined]) assert.equal(run('{{toolLink url "Jira" "tip"}}', { url }), '', 'no url: nothing');
  assert.equal(run('{{toolLink url (join " · " app "Crashlytics")}}', { url: '#', app: 'Android' }), '<a class="ui-tool-link" href="#" target="_blank" rel="noopener" title="Open in Android · Crashlytics">Android · Crashlytics ↗</a>');
  assert.equal(run('{{join " · " a b c}}', { a: 'x', b: '', c: 'z' }), 'x · z', 'join leaves out empty parts');
  delete globalThis.window;
});

test('Board UI: backLink goes back to the board; extLink opens a page in a new tab', () => {
  const run = uiHandlebars();
  assert.equal(run('{{backLink 3}}'), '<div class="ui-back"><a class="ui-link-btn" href="/?var-range&#x3D;7d">← Back to the board</a></div>', 'the address without viewPanel');
  assert.equal(run('{{#extLink url class="one" title="T"}}{{name}}{{/extLink}}', { url: 'https://x.test/?a=1&b=2', name: 'A & B' }),
    '<a href="https://x.test/?a&#x3D;1&amp;b&#x3D;2" target="_blank" rel="noopener" class="one" title="T">A &amp; B</a>', 'target and rel, the content is escaped');
  assert.equal(run('{{#extLink url}}x{{/extLink}}', { url: '#' }), '<a href="#" target="_blank" rel="noopener">x</a>', 'no class: no class attribute');
  assert.equal(run('{{#extLink url}}{{name}}{{/extLink}}', { url: '', name: 'Plain' }), 'Plain', 'no url: the content without a link');
  delete globalThis.window;
});

test('Board UI: the tile has the same parts in every widget and state: head, detail, status, foot', () => {
  const run = uiHandlebars();
  const t = { n: 4, label: 'need my review', tone: 'warn', tip: 'Open', detail: 'A & B', detailTip: 'D', status: 'waits 3 days', statusTone: 'bad', foot: { label: 'All teams', value: 13 } };
  assert.equal(run('{{tile t "/x" class="pt"}}', { t }),
    '<a class="ui-tile warn pt" href="/x" title="Open"><span class="ui-tile-head"><b class="ui-num-l">4</b><span class="ui-tile-label">need my review</span></span>'
    + '<span class="ui-tile-detail" title="D">A &amp; B</span><span class="ui-tile-status bad">waits 3 days</span>'
    + '<span class="ui-tile-foot"><span>All teams</span><b>13</b></span></a>');
  assert.equal(run('{{tile t "/x"}}', { t: { n: 0, label: 'unassigned' } }),
    '<a class="ui-tile calm" href="/x"><span class="ui-tile-head"><b class="ui-num-l">0</b><span class="ui-tile-label">unassigned</span></span></a>', 'only the head; calm by default');
  delete globalThis.window;
  // both widgets build their tile with the helper, and their models have the same shape in both states
  const prs = byName('Pull requests');
  assert.ok(prs.template.includes(`{{tile tile (viewUrl "${prs.id}" true) class="pt pt-review"}}`));
  const inc = byName('Incidents');
  assert.ok(inc.template.includes(`{{tile tile (viewUrl "${inc.id}" true)}}`));
  for (const tpl of [prs.template, inc.template]) assert.doesNotMatch(tpl, /class="[^"]*ui-tile/, 'no hand-made tile');
  const h = cardHelpers();
  const now = Date.now();
  const pr = (over) => ({ repo: 'A', list: 'review', to_review: true, is_draft: false, title: 'Old', author: 'Bob', created_ms: now - 4 * 86400000, ...over });
  assert.deepEqual(h.prCard([pr({})]).tile, { n: 1, label: 'need my review', tone: 'warn', tip: 'Open the PRs that need my review', detail: 'Old · Bob', detailTip: 'The oldest review request: Old', status: 'waits 4 days', statusTone: 'bad' });
  assert.deepEqual(h.prCard([]).tile, { n: 0, label: 'need my review', tone: 'calm', tip: 'Open all PRs', detail: 'Nobody waits for you' }, 'the same label at 0');
  const q = { total: 9, queue_url: '#' };
  const un = (over) => ({ ...q, bucket: 'unassigned', key: 'SD-1', title: 'Down', status: 'New', status_category: 'new', state: 'soon', ...over });
  assert.deepEqual(h.incCard([un({}), un({ key: 'SD-2', state: 'ok' })]).tile, { n: 2, label: 'unassigned', tone: 'warn', tip: 'Open the unassigned incidents', detail: 'SD-1 Down', detailTip: 'The most urgent unassigned incident: SD-1 Down', status: '1 at the time limit', statusTone: 'bad', foot: { label: 'All teams', value: 9 } });
  assert.deepEqual(h.incCard([{ ...q, key: null }]).tile, { n: 0, label: 'unassigned', tone: 'calm', tip: 'Open the unassigned incidents', detail: 'Every incident has an owner', foot: { label: 'All teams', value: 9 } });
});

test('Board UI: ui.js is valid JavaScript, ui.css has the tokens, and every widget root has ui-widget (except the notification panel and the time range)', () => {
  assert.doesNotThrow(() => new Function('context', uiSource));
  for (const token of ['--text', '--muted', '--line', '--track', '--card', '--link', '--good-bg', '--warn-ink', '--bad-ink', '--info-bg', '--fs-xs', '--fs-num-l']) assert.ok(UI_STYLES.includes(token + ':'), token);
  for (const c of buildBoard().cards) {
    const root = c.template.match(/^<div class="mdk (\w+) /)[1];
    const widget = !['brief', 'rng'].includes(root);
    assert.equal(/^<div class="mdk \w+ \{\{mode\}\} ui-widget[ "{]/.test(c.template), widget, `${c.key}: ui-widget`);
    if (c.emptyTemplate.includes('ui-widget')) assert.ok(widget, `${c.key}: the empty widget`);
  }
  // the compact widgets that open their detail view on a click
  const opens = buildBoard().cards.filter((c) => c.template.includes(' ui-opens')).map((c) => c.key);
  assert.deepEqual(opens, ['prs', 'pipelines', 'incidents']);
});

test('db/board.sql removes the old Grafana names (the views grafana_*, the function and the role grafana_ro) and stays idempotent', { skip: !available && 'Docker is not available' }, async (t) => {
  const run = docker(['run', '-d', '--name', `${name}-old`, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=morning_deck', '-e', 'POSTGRES_DB=morning_deck', 'postgres:16-alpine']);
  if (run.status !== 0) return t.skip(`cannot start postgres:16-alpine: ${run.stderr.trim()}`);
  after(() => docker(['rm', '-f', '-v', `${name}-old`]));
  const old = (text, user = 'morning_deck', vars = []) => {
    const r = docker(['exec', '-i', '-e', 'PGPASSWORD=ro-test', `${name}-old`, 'psql', '-h', '127.0.0.1', '-U', user, '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', ...vars, '-q', '-t', '-A'], text);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  let ready = 0;
  for (let i = 0; i < 60 && ready < 2; i++) {
    ready = docker(['exec', '-e', 'PGPASSWORD=ro-test', `${name}-old`, 'psql', '-h', '127.0.0.1', '-U', 'morning_deck', '-d', 'morning_deck', '-c', 'select 1']).status === 0 ? ready + 1 : 0;
    if (ready < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(ready, 2, 'postgres did not start');
  // a database as the Grafana version left it: the role, a function, two views and a grant
  old(readFileSync(join(ROOT, 'db', 'migrations', '001-baseline.sql'), 'utf8')
    + "CREATE ROLE grafana_ro LOGIN PASSWORD 'old'; CREATE FUNCTION grafana_array(j jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT j';"
    + 'CREATE VIEW grafana_prs AS SELECT 1 AS a; CREATE VIEW grafana_updates AS SELECT 1 AS a; GRANT SELECT ON grafana_prs TO grafana_ro; GRANT CONNECT ON DATABASE morning_deck TO grafana_ro;');
  migrate(`${name}-old`);
  const init = boardSql();
  old(init, 'morning_deck', ['-v', 'board_password=ro-test', '-v', 'board_rw_password=rw-test', '-v', 'board_sync_password=sync-test']);
  old(init, 'morning_deck', ['-v', 'board_password=ro-test', '-v', 'board_rw_password=rw-test', '-v', 'board_sync_password=sync-test']);
  assert.equal(old("select count(*) from pg_roles where rolname = 'grafana_ro'"), '0', 'the old role is gone');
  assert.equal(old("select count(*) from pg_class where relname like 'grafana\\_%'"), '0', 'the old views are gone');
  assert.equal(old("select count(*) from pg_proc where proname like 'grafana\\_%'"), '0', 'the old function is gone');
  assert.equal(old("select count(*) from pg_roles where rolname = 'board_ro'"), '1');
  assert.equal(old('select count(*) from board_prs'), '0');
});
