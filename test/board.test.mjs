// The cards of the board (scripts/board.mjs): the list of cards, the queries, and, with Docker, every card against demo data
// in a throwaway Postgres container as the read-only role board_ro, through the real server and the postgres package.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Handlebars from 'handlebars';
import { buildBoard, fillQuery, VARS } from '../scripts/board.mjs';
import { createBoardApp, connect } from '../scripts/board-server.mjs';
import { ROOT } from './harness.mjs';
import { available, startDemoDb, RO_PASSWORD, demoWidgets } from './board-db.mjs';

const read = (file) => readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const helpers = read('board/cards/helpers.js');
const ui = read('board/ui/ui.js');
const grid = (b = buildBoard()) => b.cards.filter((c) => !c.header);

test('the cards: unique keys and ids, the range chooser in the header', () => {
  const b = buildBoard();
  assert.deepEqual(b.cards.map((c) => c.key), ['brief', 'range', 'crash-all', 'crash-release', 'prs', 'pipelines', 'incidents', 'play', 'sprint', 'hc-slos', 'hc-queries']);
  assert.deepEqual(b.cards.map((c) => c.id), b.cards.map((c) => c.key), 'the id of a card is the id of its widget');
  assert.equal(new Set(b.cards.map((c) => c.key)).size, b.cards.length);
  assert.equal(new Set(b.cards.map((c) => c.id)).size, b.cards.length);
  assert.deepEqual(b.cards.filter((c) => c.header).map((c) => c.key), ['range']);
  assert.equal(b.cards.find((c) => c.key === 'range').pos, null, 'the range chooser is not in the grid');
  for (const c of b.cards) {
    assert.ok(c.sql.length > 0 && c.template && c.emptyTemplate, c.key);
    assert.equal(typeof c.name, 'string');
  }
  assert.deepEqual(b.vars.range.values, ['24h', '7d', '30d', '90d']);
  assert.deepEqual(b.vars.platform.values, ['all', 'android', 'ios', 'bff', 'mine']);
});

test('the grid: 24 columns, no overlaps, the brief on the left and 23 rows high, the cards in their places', () => {
  const cards = grid();
  const places = Object.fromEntries(cards.map((c) => [c.key, [c.pos.x, c.pos.y, c.pos.w, c.pos.h]]));
  assert.deepEqual(places, {
    brief: [0, 0, 6, 23],
    'crash-all': [6, 0, 9, 7], 'crash-release': [15, 0, 9, 7],
    prs: [6, 7, 5, 5], pipelines: [11, 7, 5, 5], incidents: [16, 7, 8, 5],
    play: [6, 12, 9, 6], sprint: [15, 12, 9, 6],
    'hc-slos': [6, 18, 9, 5], 'hc-queries': [15, 18, 9, 5],
  });
  for (const c of cards) assert.ok(c.pos.x >= 0 && c.pos.w >= 1 && c.pos.x + c.pos.w <= 24, `${c.key}: inside the columns`);
  for (const a of cards) {
    for (const b of cards) {
      if (a.key >= b.key) continue;
      const apart = a.pos.x + a.pos.w <= b.pos.x || b.pos.x + b.pos.w <= a.pos.x || a.pos.y + a.pos.h <= b.pos.y || b.pos.y + b.pos.h <= a.pos.y;
      assert.ok(apart, `${a.key} and ${b.key} overlap`);
    }
  }
  const brief = cards[0];
  assert.deepEqual([brief.key, brief.pos.x, brief.pos.y], ['brief', 0, 0]);
  assert.equal(Math.max(...cards.filter((c) => c !== brief).map((c) => c.pos.y + c.pos.h)), brief.pos.h, 'the brief is as high as the right side');
  for (const c of cards.slice(1)) assert.ok(c.pos.x >= brief.pos.w, `${c.key} is right of the brief`);
});

test('a panel that is off is not on the board, and the cards that stay fill its place', () => {
  const noPipes = buildBoard({ enabled: ['prs', 'crashlytics', 'incidents'] });
  assert.ok(!noPipes.cards.some((c) => c.key === 'pipelines'));
  assert.ok(noPipes.cards.find((c) => c.key === 'range').template.includes('>for Crashlytics<'), 'the range caption names only the cards that are on');
  const [prs, inc] = ['prs', 'incidents'].map((k) => noPipes.cards.find((c) => c.key === k).pos);
  assert.deepEqual([prs.y, inc.y, prs.x, inc.x + inc.w], [inc.y, prs.y, 6, 24], 'the PR card and the incidents share the line');
  // no range chooser when neither Crashlytics nor Pipelines is on
  const noRange = buildBoard({ enabled: ['prs', 'sprint'] });
  assert.ok(!noRange.cards.some((c) => c.key === 'range'));
  assert.deepEqual(noRange.cards.map((c) => c.key), ['brief', 'prs', 'sprint']);
  // the 2 widgets share one line of 18 columns, in the ratio of their base widths (5 and 9)
  assert.deepEqual(noRange.cards.filter((c) => c.key !== 'brief').map((c) => c.pos), [{ x: 6, y: 0, w: 6, h: 6 }, { x: 12, y: 0, w: 12, h: 6 }]);
  // nothing on: the brief takes the whole width
  assert.deepEqual(buildBoard({ enabled: [] }).cards.map((c) => [c.key, c.pos.w]), [['brief', 24]]);
  assert.deepEqual(buildBoard({ widgets: [] }).cards.map((c) => [c.key, c.pos.w]), [['brief', 24]], 'a board without widgets');
});

test('the widgets flow into rows of 18 columns in the order of the list; two widgets of one kind are two cards', () => {
  const w = (id, kind) => ({ id, kind, settings: {} });
  const b = buildBoard({ widgets: [w('wp1', 'pipelines'), w('wp2', 'pipelines'), w('wp3', 'pipelines'), w('wp4', 'pipelines'), w('wsl', 'hc-slos')] });
  assert.deepEqual(b.cards.map((c) => c.key), ['brief', 'range', 'wp1', 'wp2', 'wp3', 'wp4', 'wsl']);
  const at = Object.fromEntries(grid(b).map((c) => [c.key, [c.pos.x, c.pos.y, c.pos.w, c.pos.h]]));
  assert.deepEqual([at.wp1, at.wp2, at.wp3], [[6, 0, 6, 5], [12, 0, 6, 5], [18, 0, 6, 5]], '3 of the 5-column widgets fill a line');
  assert.deepEqual([at.wp4, at.wsl], [[6, 5, 6, 5], [12, 5, 12, 5]]);
  assert.equal(at.brief[3], 10, 'the brief is as high as the right side');
  // each card has its own settings and its own id for the detail view
  assert.ok(b.cards.find((c) => c.key === 'wp2').template.includes('(expanded "wp2")'));
  assert.deepEqual(b.widgets.map((x) => x.id), ['wp1', 'wp2', 'wp3', 'wp4', 'wsl'], 'the list of the brief query');
  // the title of the user is text, not HTML and not a template
  const t = buildBoard({ widgets: [{ id: 'wt', kind: 'prs', title: '<b>{{x}} "mine"</b>', settings: {} }] }).cards.find((c) => c.key === 'wt');
  assert.ok(t.template.includes('&lt;b&gt;&#123;&#123;x&#125;&#125; &quot;mine&quot;&lt;/b&gt;'), t.template.slice(0, 300));
  assert.equal(t.name, '<b>{{x}} "mine"</b>', 'the plain name');
  assert.ok(!/\{\{x\}\}/.test(t.template) && !t.template.includes('<b>'));
  // a widget of an unknown kind has no card
  assert.deepEqual(buildBoard({ widgets: [w('wz', 'nope')] }).cards.map((c) => c.key), ['brief']);
});

test('a panel that is off: no gaps, every line of the right side is full, the ids stay', () => {
  const all = buildBoard();
  assert.deepEqual(buildBoard({ enabled: ['prs', 'crashlytics', 'incidents', 'googleplay', 'honeycomb', 'sprint', 'pipelines'] }).cards.map((c) => c.pos), all.cards.map((c) => c.pos), 'all panels on: the same as without a list');
  // Honeycomb off: its line goes, the brief is 5 rows shorter
  const noHc = buildBoard({ enabled: ['prs', 'crashlytics', 'incidents', 'googleplay', 'sprint', 'pipelines'] });
  assert.ok(!noHc.cards.some((c) => /hc-/.test(c.key)));
  assert.equal(grid(noHc)[0].pos.h, grid(all)[0].pos.h - 5);
  // the ids of the cards that stay are the ones they have with all panels on (the detail views link to them)
  for (const c of noHc.cards) assert.equal(c.id, all.cards.find((a) => a.key === c.key).id, c.key);
  // each line starts where the one above ends, and every line is full (18 columns right of the brief)
  for (const d of [noHc, buildBoard({ enabled: ['prs', 'crashlytics', 'incidents'] }), buildBoard({ enabled: ['sprint'] }), buildBoard({ enabled: ['googleplay', 'honeycomb'] })]) {
    const right = grid(d).filter((c) => c.pos.x >= 6);
    let y = 0;
    for (const at of [...new Set(right.map((c) => c.pos.y))].sort((a, b) => a - b)) {
      assert.equal(at, y, 'no empty line');
      const cells = right.filter((c) => c.pos.y === at);
      assert.equal(cells.reduce((n, c) => n + c.pos.w, 0), 18, 'the line is full');
      y += Math.max(...cells.map((c) => c.pos.h));
    }
    assert.ok(grid(d)[0].pos.h >= y, 'the brief is as high as the right side');
  }
});

test('every expanded card view has the back link at the top, before the content', () => {
  const cards = buildBoard().cards.filter((c) => /\(expanded "[^"]+"\)/.test(c.template));
  assert.ok(cards.length >= 3);
  for (const c of cards) {
    const html = c.template;
    const back = html.search(/\{\{backLink "[^"]+"\}\}/);
    assert.ok(back > 0, `${c.key}: no back link`);
    const content = html.indexOf('{{#each', html.search(/\(expanded "[^"]+"\)/));
    assert.ok(content === -1 || back < content, `${c.key}: the back link is not at the top`);
  }
});

test('the scripts and helpers are valid JavaScript; the scripts have no layout code', () => {
  assert.doesNotThrow(() => new Function('context', helpers));
  assert.doesNotThrow(() => new Function('context', ui));
  for (const c of buildBoard().cards) {
    assert.doesNotThrow(() => new Function('context', c.script), c.key);
    assert.ok(!c.script.includes('react-grid-item'), `${c.key}: no grid code`);
    assert.match(c.template, /^<div class="mdk [a-z]+ \{\{mode\}\}(?:[^"]|\{\{[^}]*\}\})*">/, c.key);
  }
  // the cards that set the variables use the context of the board
  assert.match(buildBoard().cards.find((c) => c.key === 'range').script, /context\.board\?\.setVars/);
});

test('the header: title, time range, data age, Refresh and the Board menu; the brief has no Refresh and no date line', () => {
  const brief = buildBoard().cards[0];
  for (const t of [brief.template, brief.emptyTemplate]) {
    assert.doesNotMatch(t, /class="refresh|brief-btns|brief-top|dataTime|\{\{today\}\}/, 'the date line and the Refresh button are in the header');
    assert.doesNotMatch(t, /class="setup/, 'the setup is on the board: there is no link to a setup page');
  }
  assert.doesNotMatch(read('board/board.css') + read('board/cards/cards.css'), /brief-btns|brief-top/);
  const html = read('board/index.html');
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  const at = ['Morning Deck</span>', 'id="range-host"', 'id="data-age"', 'id="refresh"', 'id="menu-btn"'].map((x) => header.indexOf(x));
  assert.ok(at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1])), 'the order of the header');
  assert.match(header, /id="menu-btn"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/);
  assert.ok(!header.includes('id="settings"') && !header.includes('id="edit"'), 'no Board settings and Edit board buttons');
  // the time range starts where the widgets start (right of the notification panel), on a wide screen
  assert.match(read('board/board.js'), /const alignRange = \(\) => \{[\s\S]*?narrow\.matches[\s\S]*?marginLeft/);
  // Refresh starts the sync (POST /api/refresh) once at a time, then loads the widgets
  const js = read('board/board.js');
  assert.match(js, /async function startSync\(\) \{\n  if \(syncing\) return;\n  syncing = true;/, 'a second click while a sync runs does nothing');
  assert.ok(js.includes("'/api/refresh'") && js.includes('disabled = syncing;') && js.includes('aria-busy'));
  assert.match(read('board/board.css'), /prefers-reduced-motion/);
  // the menu: the items and the next sync line
  assert.match(js, /label: 'Board settings'[^}]*help: 'Morning message, sync schedule'/);
  assert.match(js, /label: 'Edit board'[^}]*help: 'Add, move and resize widgets'/);
  assert.match(js, /Next sync at/);
  assert.match(read('board/ui/parts.js'), /export function menu\(/);
  assert.match(read('board/ui/ui.css'), /\.ui-menu-item/);
  const css = read('board/board.css');
  assert.match(css, /\.hdr \{[^}]*height: 32px;/);
  assert.match(read('board/ui/ui.css'), /:root \{ color-scheme: light dark; \}/, 'the page follows prefers-color-scheme');
  assert.match(read('board/ui/ui.css'), /\.mdk\.dark \{ color-scheme: dark; \}/, 'a widget follows its class');
  // the colours are tokens of Board UI: defined in ui.css only; the page and the widgets have no hex colour of their own
  const palette = read('board/ui/ui.css');
  for (const colour of ['#f2f2f7', '#ffffff', '#e6e6ef', '#202020', '#797979', '#0073ff', '#0f0f0f', '#363636', '#a6a6a6', '#53a1ff']) {
    assert.ok(palette.includes(colour), `${colour} is a colour of ui.css`);
  }
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'board.css has no hex colour');
  assert.doesNotMatch(read('board/cards/cards.css'), /#[0-9a-f]{3,8}\b/i, 'cards.css has no hex colour');
});

test('the variables: only values of the lists go into a query', () => {
  const sql = "SELECT '${range}' AS r, '${platform}' AS p";
  assert.equal(fillQuery(sql, { range: '30d', platform: 'ios' }), "SELECT '30d' AS r, 'ios' AS p");
  assert.equal(fillQuery(sql), "SELECT '7d' AS r, 'all' AS p");
  for (const range of ['1;drop', "7d'", '', ' 7d', '7D']) assert.throws(() => fillQuery(sql, { range }), (e) => e.status === 400 && /range/.test(e.message), String(range));
  assert.throws(() => fillQuery(sql, { platform: 'all; select 1' }), (e) => e.status === 400);
  assert.throws(() => fillQuery('SELECT ${unknown}'), /does not know/);
  // every card query is only a string with these two variables
  for (const c of buildBoard().cards) assert.doesNotThrow(() => fillQuery(c.sql), c.key);
  for (const range of VARS.range.values) for (const c of buildBoard().cards) assert.ok(!fillQuery(c.sql, { range }).includes('${'), c.key);
});

test('the board reads only the views', () => {
  for (const c of buildBoard().cards) {
    assert.doesNotMatch(c.sql, /panel_state|crash_metrics/, c.key);
    // the range chooser reads no table: it only returns the value of the variable
    if (c.key !== 'range') assert.match(c.sql, /\bboard_\w+\b/, c.key);
  }
});

// ---- With Docker: every card, as board_ro, through the real server ------------------------------------------------
let db = null;
after(() => db?.stop?.());

// Plain text of a rendered card: no tags, and without the text that is data for the scripts (graph points, button params)
const textOf = (html) => html
  .replace(/<(span|div) class="(series|act-params)"[^>]*>.*?<\/\1>/gs, '')
  .replace(/<[^>]+>/g, ' ');

test('every card runs as board_ro against the demo data, and board_ro cannot write', { skip: !available && 'Docker is not available' }, async (t) => {
  db = await startDemoDb();
  if (db.why) return t.skip(db.why);
  const sql = await connect({ PGHOST: '127.0.0.1', PGPORT: String(db.port), PGUSER: 'board_ro', PGPASSWORD: RO_PASSWORD, PGDATABASE: 'morning_deck' });
  after(() => sql.end({ timeout: 1 }));
  const app = createBoardApp({ sql, getBoard: () => buildBoard({ widgets: demoWidgets() }), dataDir: mkdtempSync(join(tmpdir(), 'md-board-')), log: () => {} });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.close(); server.closeAllConnections?.(); });
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).json();

  assert.deepEqual(await get('/api/health'), { ok: true });
  const { cards: answers } = await get('/api/cards?range=7d&platform=all');
  const board = buildBoard({ widgets: demoWidgets() });
  assert.deepEqual(answers.map((a) => a.key), board.cards.map((c) => c.key));
  for (const a of answers) {
    assert.equal(a.error, undefined, `${a.key}: ${a.error}`);
    assert.ok(a.rows.length > 0, `${a.key}: demo rows`);
  }
  const by = Object.fromEntries(answers.map((a) => [a.key, a.rows]));
  // numbers are numbers (not text, as the database sends numeric and bigint); JSON columns are text for the templates
  assert.equal(typeof by.brief[0].total, 'number');
  assert.equal(typeof by.prs[0].push_ms, 'number');
  assert.equal(typeof by['crash-all'][0].users_series, 'string');
  assert.ok(Array.isArray(JSON.parse(by['crash-all'][0].users_series)));
  assert.equal(by.range[0].range, '7d');
  // the range and the platform change the data
  const month = (await get('/api/cards?range=30d&platform=ios&only=range,sprint')).cards;
  assert.equal(month[0].rows[0].range, '30d');
  assert.equal(month[1].rows[0].platform, 'ios');
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/cards?range=1;drop`)).status, 400);

  // the role board_ro cannot write
  for (const text of ['CREATE TABLE board_test (a int)', "INSERT INTO panel_state (panel, data) VALUES ('x', '{}')", 'DELETE FROM panel_state', 'DROP VIEW board_prs']) {
    await assert.rejects(sql.unsafe(text), /permission denied|must be owner|read-only/i, text);
  }

  // Render test: every template renders in Node with the helpers and the rows. No undefined, NaN or null in the text.
  globalThis.window = { location: { search: '', pathname: '/' } };
  const render = (card, rows, search = '') => {
    window.location.search = search;
    const hb = Handlebars.create();
    const context = { board: { theme: { isDark: false } }, handlebars: hb };
    new Function('context', ui)(context);
    new Function('context', helpers)(context);
    return hb.compile(rows.length ? card.template : card.emptyTemplate)({ data: rows });
  };
  for (const card of board.cards) {
    const views = [['', by[card.key]], ['', []]];
    if (/\(expanded "[^"]+"\)/.test(card.template)) views.push([`?viewPanel=panel-${card.id}`, by[card.key]]);
    for (const [search, rows] of views) {
      const html = render(card, rows, search);
      const text = textOf(html);
      assert.ok(html.length > 50, `${card.key}: ${html}`);
      assert.doesNotMatch(text, /\b(undefined|NaN|null)\b/, `${card.key} ${search || (rows.length ? '' : '(empty)')}: ${text.match(/.{0,40}\b(undefined|NaN|null)\b.{0,40}/)?.[0]}`);
      assert.doesNotMatch(html, /\{\{|__PANEL__|__TITLE__/, `${card.key}: a placeholder is left`);
      if (search) assert.match(html, /← Back to the board/, `${card.key}: the expanded view has the back link`);
    }
  }
  delete globalThis.window;
});

// ---- Edit board, the Setup panel and Board settings (the page of the board) ---------------------------------------------
test('edit board: the header, the edit bar, the Add widget tile and the welcome text are in the page', () => {
  const html = read('board/index.html');
  for (const id of ['menu-btn', 'editbar', 'discard', 'save', 'edit-count', 'welcome', 'grid', 'add-host', 'preview-host']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /Edit board/);
  assert.ok(!html.includes('id="reset"') && !html.includes('Reset layout'), 'Reset layout is gone: Discard goes back to the last saved layout');
  assert.doesNotMatch(html, /<svg|Edit layout|Setup page|removed/i, 'no svg in the page (a script draws the icons), the old names are gone');
  assert.match(html, /Welcome to Morning Deck/);
  const js = read('board/board.js');
  // the toolbar of a widget: drag, edit, remove; the remove question is on the widget; the picker lists the kinds with "N on board"
  for (const part of ['gripHandle()', "icon: 'pencil'", "icon: 'trash'", 'confirmOverlay(', 'addTile(', 'on board', '/api/setup/widgets/', "import('/setup-panel.js')", "import('/board-settings.js')"]) assert.ok(js.includes(part), part);
  assert.doesNotMatch(js, /layout\.hidden|setup_url|rm-btn/, 'the hidden list and the setup link are gone');
  // start() runs while the module loads: what it uses must be defined above that call (a const is not usable before its line)
  const at = (t) => js.indexOf(t);
  for (const name of ['const narrow', 'const widgetCards', 'const nameOf', 'const reloadEditing']) assert.ok(at(name) > 0 && at(name) < at('await start();'), name);
  // one request per widget, all at once; a card drops the answer of an older request; a changed variable loads only its cards
  assert.ok(js.includes('Promise.allSettled(keys.map') && js.includes('only: key') && js.includes('card.seq'), 'one request per card with a sequence number');
  assert.doesNotMatch(js, /let round|\+\+round/, 'no global round guard');
  assert.ok(js.includes('changed.has(name)') && js.includes('c.vars'), 'setVars loads only the cards that use a changed variable');
  // a move is a draft: no save on each change; Save writes once; the browser asks before it drops a draft
  assert.doesNotMatch(js, /setTimeout\([^)]*\/api\/layout|window\.setTimeout\(\(\) => send\('PUT'/, 'no timer saves the layout');
  assert.equal(js.split("send('PUT', `/api/layout").length - 1, 1, 'the layout is written in one place: Save');
  assert.ok(js.includes("addEventListener('beforeunload'") && js.includes('md-layout-draft'));
  assert.ok(!js.includes("'DELETE', '/api/layout'"), 'no reset of the layout');
  // Gridstack 14 has no commit(): batchUpdate(false) ends a batch. Each batch that starts also ends.
  assert.doesNotMatch(js, /grid\.commit\(/, 'Gridstack has no commit()');
  // the grip is not a button: Gridstack starts no drag on a button, an input, a select or a textarea
  const parts = readFileSync(join(ROOT, 'board/ui/parts.js'), 'utf8');
  assert.match(parts, /return el\('span', \{ class: 'ui-icon-btn grip'/, 'the grip handle is a span');
  assert.equal(js.split('grid.batchUpdate()').length, js.split('grid.batchUpdate(false)').length, 'each batch ends');
  // an empty board starts the edit mode with the picker open
  assert.match(js, /if \(newUser \|\| resume\) setEditing\(true\);[\s\S]*if \(newUser\) openPicker\(\);/, 'only a new user (one tab, no widget) starts in the edit mode with the picker');
  // Edit tabs opens only its panel: the board keeps its mode. An empty tab shows the Add widget tile without the edit mode.
  assert.match(js, /const openTabs = \(\) => \{\n\s*return openSheet\(/, 'Edit tabs does not start the edit mode');
  assert.ok(js.includes('else if (!widgetCards().length) showAddItem(true);'), 'an empty tab shows the tile in view mode');
  assert.ok(!/welcomeNote\(\)\) setEditing\(true\)/.test(js), 'a switch to an empty tab does not start the edit mode');
  assert.ok(read('board/index.html').includes('id="edit-tabs"') && js.includes("$('edit-tabs').addEventListener('click'"), 'Edit tabs is in the edit bar');
  assert.match(js, /const resume = !!window\.sessionStorage\.getItem\('md-edit'\);\n\s*if \(resume\) applyDraft\(\);\n?\s*else for \(const key of Object\.keys\(window\.sessionStorage\)\) if \(key\.startsWith\(DRAFT_KEY\)\)/, 'a load that is not a reload of the edit mode drops the drafts');
  // a tablet and a phone: no drag, but edit, remove and add
  const css = read('board/board.css');
  assert.match(css, /\.ui-icon-btn\.grip \{ display: none; \}/);
  assert.doesNotMatch(css, /#edit, #editbar \{ display: none/);
  assert.match(js, /staticGrid: true/);
  assert.match(js, /grid\.setStatic\(!on \|\| narrow\.matches\)/);
});

test('the icons: a script draws them, and every icon name that the page uses exists', () => {
  const icons = read('board/ui/icons.js');
  const names = [...icons.matchAll(/^  '?([\w-]+)'?: \[/gm)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ['arrow-down', 'arrow-up', 'check', 'chevron', 'chevron-down', 'clock', 'dots-vertical', 'gear', 'grip', 'layout-dashboard', 'log-out', 'pencil', 'plus', 'refresh', 'search', 'trash', 'upload', 'user', 'warning', 'x']);
  for (const file of ['board/board.js', 'board/setup-panel.js', 'board/board-settings.js', 'board/tabs-panel.js', 'board/ui/parts.js']) {
    const text = read(file);
    for (const m of text.matchAll(/(?:icon: |icon\()'(\w+)'/g)) assert.ok(names.includes(m[1]), `${file}: icon ${m[1]}`);
    assert.doesNotMatch(text, /<svg/, `${file}: no <svg> in a string`);
  }
});

test('the page scripts are valid ES modules, and Board UI documents every class of the page parts', async () => {
  const { spawnSync } = await import('node:child_process');
  for (const file of ['board/board.js', 'board/setup-panel.js', 'board/board-settings.js', 'board/tabs-panel.js', 'board/next-sync.js', 'board/ui/icons.js', 'board/ui/parts.js']) {
    const run = spawnSync(process.execPath, ['--check', join(ROOT, file)], { encoding: 'utf8' });
    assert.equal(run.status, 0, `${file}: ${run.stderr}`);
  }
  const css = read('board/ui/ui.css');
  const doc = read('docs/ui.md');
  for (const cls of ['ui-icon-btn', 'ui-btn', 'ui-toolbar', 'ui-confirm', 'ui-popover', 'ui-menu', 'ui-add-tile', 'ui-sheet', 'ui-field', 'ui-ok', 'ui-checks', 'ui-fold', 'ui-limits', 'ui-drop', 'ui-spin', 'ui-logo']) {
    assert.ok(css.includes(`.${cls}`), `${cls} is in ui.css`);
    assert.ok(doc.includes(`\`${cls}`), `${cls} is in docs/ui.md`);
  }
  // the page parts do not change the lines of the widgets: .ui-more and .ui-error of a widget stay under .mdk
  assert.doesNotMatch(css.slice(css.indexOf('Parts of the page of the board')), /^\.ui-more\b/m);
});

test('tabs: the title is the switcher, the keys, the address and the edit panel are in the page', () => {
  const html = read('board/index.html');
  for (const id of ['title', 'tab-host', 'tab-btn', 'tab-badge', 'welcome-title', 'welcome-text']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /<span id="tab-badge" hidden>/, 'the badge starts hidden: no badge without notifications in other tabs');
  const js = read('board/board.js');
  // the switcher menu: a check for the open tab, the chips, the key hint 1 to 9, and the way to the Edit tabs panel
  for (const part of ['checked: t.id === tabId', 'chips: tabChips(t.id)', "key: i < 9 ? String(i + 1) : undefined", "label: 'Edit tabs…'", "label: 'Edit tabs'", "align: 'left'", 'All clear', 'in other tabs', "import('/tabs-panel.js')"]) assert.ok(js.includes(part), part);
  assert.match(js, /SEVERITIES = \[\['bad', 'red'\], \['warn', 'amber'\], \['info', 'blue'\]\]/, 'red, amber, blue');
  // the keys 1 to 9: not with a modifier, not in a field
  assert.match(js, /e\.metaKey \|\| e\.ctrlKey \|\| e\.altKey \|\| e\.shiftKey \|\| !\/\^\[1-9\]\$\/\.test\(e\.key\)/);
  assert.match(js, /e\.target\.isContentEditable \|\| e\.target\.closest\?\.\('input, textarea, select'\)/);
  // the address keeps the tab, a switch is a pushState and the back button works; no request for a tab that is loaded
  assert.ok(js.includes("url.searchParams.set('tab', id)") && js.includes('window.history.pushState(null') && js.includes("addEventListener('popstate'"));
  assert.ok(js.includes('tabData.get(id)') && js.includes('hit.sig === sigOf(card)'), 'a loaded tab draws from what the page has');
  assert.doesNotMatch(js.slice(js.indexOf('async function switchTab'), js.indexOf('function applyTabs')), /await get\(|window\.location\.reload|\.href =/, 'a switch is no reload');
  // the open tab is drawn first, then the other tabs load in the background
  assert.match(js, /await refresh\(\);\n\s*\/\/[^\n]*\n\s*reloadOthers\(\);\n\s*loadCounts\(\);/);
  for (const part of ['/api/board${tabQuery(id)}', '/api/layout${tabQuery(id)}', '/api/cards${tabQuery(id,', '/api/tabs?']) assert.ok(js.includes(part), part);
  // unsaved changes of the layout: the edit bar asks before the switch
  assert.match(js, /askRow\(\{\n\s*title: `Discard \$\{changesText\(n\)\} and open \$\{name\}\?`/);
  assert.ok(js.includes('Keep editing'));
  // a new widget goes to the open tab; the draft is saved for each tab
  assert.ok(read('board/setup-panel.js').includes('...(existing || !tab ? {} : { tab })') && js.includes('tab: tabId'));
  assert.ok(js.includes('const draftKey = () => `${DRAFT_KEY}:${tabId}`'));
  // the Edit tabs panel: a field, Up, Down and Delete in each row, "+ Add tab", the question of the delete, Esc, Enter and blur
  const panel = read('board/tabs-panel.js');
  for (const part of ["icon: 'arrow-up'", "icon: 'arrow-down'", "icon: 'trash'", '+ Add tab', "'/api/setup/tabs'", '/api/setup/tabs/order', "'DELETE'", 'and its ${n}', 'Cancel', "e.key === 'Enter'", "e.key === 'Escape'", "addEventListener('blur'", 'The last tab cannot be deleted', 'role: \'alert\'']) assert.ok(panel.includes(part), part);
  assert.doesNotMatch(panel, /localStorage|sessionStorage|console\./);
  // the menu of Board UI has the options for the rows of the switcher
  const parts = read('board/ui/parts.js');
  for (const part of ['item.chips', 'item.key', 'item.checked', 'ui-menu-chips', 'ui-menu-key', 'menuitemradio', "align === 'left'"]) assert.ok(parts.includes(part), part);
  const css = read('board/ui/ui.css');
  for (const cls of ['ui-menu-chips', 'ui-menu-key', 'ui-menu-check', 'ui-menu-clear', 'ui-menu-left']) assert.ok(css.includes(`.${cls}`) && read('docs/ui.md').includes(cls), `${cls}: in ui.css and docs/ui.md`);
  const ui = css.slice(css.indexOf('/* ---- Menu:'), css.indexOf('/* ---- Popover'));
  assert.doesNotMatch(ui, /#[0-9a-f]{3,8}\b/i, 'the menu uses tokens, no colour values');
  assert.match(read('board/board.css'), /\.hdr-switch/);
});

test('tabs: the detail view link and the back link keep the tab', () => {
  globalThis.window = { location: { search: '?tab=t1&var-range=30d', pathname: '/' } };
  try {
    const hb = Handlebars.create();
    const context = { board: { theme: { isDark: false } }, handlebars: hb };
    new Function('context', ui)(context);
    new Function('context', helpers)(context);
    const open = hb.helpers.viewUrl('w1', true);
    assert.equal(new URL(open, 'http://x').searchParams.get('tab'), 't1');
    assert.equal(new URL(open, 'http://x').searchParams.get('viewPanel'), 'panel-w1');
    window.location.search = `?${open.split('?')[1]}`;
    const back = hb.compile('{{backLink "w1"}}')({});
    assert.match(back, /href="\/\?tab&#x3D;t1&amp;var-range&#x3D;30d"/, 'back to the board: the same tab, no viewPanel');
    assert.match(back, /← Back to the board/);
    assert.equal(hb.helpers.briefView('w1', '["w1"]'), open, 'a notification opens the detail view in the same tab');
  } finally {
    delete globalThis.window;
  }
});

test('the Setup panel has the three sections, the connection line, the folded limits and the preview', () => {
  const js = read('board/setup-panel.js');
  for (const part of ["section('Connection'", "'What to show'", "section('On the board'", 'Uses your ${detail.tool} connection', "'Alert limits'", "'Add by hand'", '/api/preview', 'Syncing the first data', 'preview.show(', '/api/setup/lookup', '/api/setup/link']) {
    assert.ok(js.includes(part), part);
  }
  assert.ok(read('board/board.js').includes("text: 'PREVIEW'") && read('board/board.js').includes("text: 'EDITING'"), 'the tag of the preview slot');
  assert.match(js, /400/, 'the preview waits 400 ms after the last change');
  // a typed token goes only into the request body of the save and of a lookup; it is dropped after the save
  assert.match(js, /st\.input = \{\};/);
  assert.ok(js.includes("autocomplete: f.secret ? 'new-password' : 'off'"), 'the browser does not fill in a saved user name and password (issue #40)');
  assert.doesNotMatch(js, /localStorage|sessionStorage|console\./, 'a token is never stored or logged');
  const settings = read('board/board-settings.js');
  for (const part of ['Morning message', 'Sync schedule', '/api/setup/settings', '/api/setup/message/send']) assert.ok(settings.includes(part), part);
  assert.doesNotMatch(settings, /localStorage|sessionStorage|console\./);
});

test('a tablet and a phone: the Pipelines widget keeps a definite height (issue #18)', () => {
  // the compact widget is a size container (cards.css) and the ring uses cqh units: every parent between the grid item
  // and .mdk.pipes needs a definite height, or the widget collapses to 0 px in the narrow layout
  assert.match(read('board/ui/ui.css'), /\.mdk\.pipes:not\(\.open\) \{ container-type: size;/);
  const css = read('board/board.css');
  const narrow = css.slice(css.indexOf('@media (max-width: 1099.98px)'));
  assert.ok(narrow.length < css.length, 'the narrow-layout block exists');
  const item = '#grid.grid-stack > .grid-stack-item:has(.mdk.pipes:not(.open):not(.empty))';
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(narrow, new RegExp(`${esc(item)} \\{ height: \\d+px !important; \\}`), 'the grid item has a fixed height');
  const rule = narrow.match(new RegExp(`((?:${esc(item)}[^{,]*,\\s*)+${esc(item)}[^{]*)\\{ height: 100% !important; \\}`));
  assert.ok(rule, 'the parents of the widget fill the item');
  const sels = rule[1].split(',').map((s) => s.trim().slice(item.length).trim());
  for (const part of ['> .grid-stack-item-content', '.card-box', '.card-row']) assert.ok(sels.includes(part), `${part} has height 100%`);
  // the generic narrow rule for widgets leaves the Pipelines widget out
  assert.match(narrow, /\.mdk:not\(\.pipes\) \{ height: auto !important;/);
});

test('nextRun: the next minute that a cron expression matches', async () => {
  const { nextRun } = await import('../board/next-sync.js');
  const at = (d) => d && [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].join('-');
  const WEEKDAYS = '*/20 7-18 * * 1-5';
  assert.equal(at(nextRun(WEEKDAYS, new Date(2026, 11, 18, 18, 45))), '2026-12-21-7-0', 'Friday evening: Monday morning');
  assert.equal(at(nextRun(WEEKDAYS, new Date(2026, 11, 15, 9, 5))), '2026-12-15-9-20');
  assert.equal(at(nextRun(WEEKDAYS, new Date(2026, 11, 15, 9, 20))), '2026-12-15-9-40', 'strictly after the given minute');
  assert.equal(at(nextRun('0 * * * *', new Date(2026, 11, 15, 9, 5))), '2026-12-15-10-0');
  assert.equal(at(nextRun('30 8 * * 0', new Date(2026, 11, 15, 9, 5))), '2026-12-20-8-30', 'Sunday is 0');
  assert.equal(at(nextRun('30 8 * * 7', new Date(2026, 11, 15, 9, 5))), '2026-12-20-8-30', 'and 7');
  assert.equal(at(nextRun('0,30 9 * * *', new Date(2026, 11, 15, 9, 5))), '2026-12-15-9-30', 'a list');
  assert.equal(at(nextRun('0 9 20 * 1', new Date(2026, 11, 15, 9, 5))), '2026-12-20-9-0', 'day or weekday: the 20th (a Sunday) comes before Monday the 21st');
  for (const bad of ['manual', '', null, undefined, '* * * *', '61 * * * *', '*/0 * * * *', 'a b c d e', '5-1 * * * *']) assert.equal(nextRun(bad, new Date(2026, 11, 15)), null, String(bad));
});
