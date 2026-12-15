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
import { available, startDemoDb, RO_PASSWORD } from './board-db.mjs';

const read = (file) => readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const helpers = read('board/cards/helpers.js');
const ui = read('board/ui/ui.js');
const grid = (b = buildBoard()) => b.cards.filter((c) => !c.header);

test('the cards: unique keys and ids, the range chooser in the header', () => {
  const b = buildBoard();
  assert.deepEqual(b.cards.map((c) => c.key), ['brief', 'range', 'crash-all', 'crash-release', 'prs', 'pipelines', 'incidents', 'play', 'sprint', 'hc-slos', 'hc-queries']);
  assert.deepEqual(b.cards.map((c) => c.id), b.cards.map((_, i) => i + 1), 'the ids are the numbers 1, 2, 3 … in the order of the cards');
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
  // no range chooser when neither Crashlytics nor Pipelines is on, and then nothing moves
  const noRange = buildBoard({ enabled: ['prs', 'sprint'] });
  assert.ok(!noRange.cards.some((c) => c.key === 'range'));
  assert.deepEqual(noRange.cards.map((c) => c.key), ['brief', 'prs', 'sprint']);
  assert.deepEqual(noRange.cards.find((c) => c.key === 'prs').pos, { x: 6, y: 0, w: 18, h: 5 });
  // nothing on: the brief takes the whole width
  assert.deepEqual(buildBoard({ enabled: [] }).cards.map((c) => [c.key, c.pos.w]), [['brief', 24]]);
});

test('a panel that is off: no gaps, every line of the right side is full, the ids stay', () => {
  const all = buildBoard();
  assert.deepEqual(buildBoard({ enabled: ['prs', 'crashlytics', 'incidents', 'googleplay', 'honeycomb', 'sprint', 'pipelines'] }).cards.map((c) => c.pos), all.cards.map((c) => c.pos), 'all panels on: the same as without a list');
  // Honeycomb off: its line goes, the brief is 5 rows shorter
  const noHc = buildBoard({ enabled: ['prs', 'crashlytics', 'incidents', 'googleplay', 'sprint', 'pipelines'] });
  assert.ok(!noHc.cards.some((c) => /hc-/.test(c.key)));
  assert.equal(grid(noHc)[0].pos.h, grid(all)[0].pos.h - 5);
  // the ids of the cards that stay are the ones they have with all panels on (the expanded views link to them)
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
  const cards = buildBoard().cards.filter((c) => /\(expanded \d+\)/.test(c.template));
  assert.ok(cards.length >= 3);
  for (const c of cards) {
    const html = c.template;
    const back = html.search(/\{\{backLink \d+\}\}/);
    assert.ok(back > 0, `${c.key}: no back link`);
    const content = html.indexOf('{{#each', html.search(/\(expanded \d+\)/));
    assert.ok(content === -1 || back < content, `${c.key}: the back link is not at the top`);
  }
});

test('the scripts and helpers are valid JavaScript; the scripts have no layout code', () => {
  assert.doesNotThrow(() => new Function('context', helpers));
  assert.doesNotThrow(() => new Function('context', ui));
  for (const c of buildBoard().cards) {
    assert.doesNotThrow(() => new Function('context', c.script), c.key);
    assert.ok(!c.script.includes('react-grid-item'), `${c.key}: no grid code`);
    assert.match(c.template, /^<div class="mdk [a-z]+ \{\{mode\}\}[^"]*">/, c.key);
  }
  // the cards that set the variables use the context of the board
  assert.match(buildBoard().cards.find((c) => c.key === 'range').script, /context\.board\?\.setVars/);
});

test('the brief has the Setup and Refresh buttons; the board hides them (its header has them)', () => {
  const brief = buildBoard().cards[0];
  for (const t of [brief.template, brief.emptyTemplate]) {
    assert.match(t, /<span class="brief-btns"><a class="setup ui-link-btn"[^>]*>⚙ Setup<\/a><span class="refresh ui-link-btn"[^>]*>↻ Refresh<\/span><\/span>/);
  }
  assert.match(read('board/board.css'), /\.mdk \.brief-btns \{ display: none; \}/);
  // the header: the title, the range chooser, Setup, Refresh and Edit layout, left to right; light and dark colours
  const html = read('board/index.html');
  const at = ['Morning Deck</span>', 'id="range-host"', 'id="setup"', 'id="refresh"', 'id="edit"'].map((s) => html.indexOf(s));
  assert.ok(at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1])), 'the order of the header');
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
  const app = createBoardApp({ sql, getBoard: () => buildBoard(), dataDir: mkdtempSync(join(tmpdir(), 'md-board-')), log: () => {} });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.close(); server.closeAllConnections?.(); });
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).json();

  assert.deepEqual(await get('/api/health'), { ok: true });
  const { cards: answers } = await get('/api/cards?range=7d&platform=all');
  const board = buildBoard();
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
    if (/\(expanded \d+\)/.test(card.template)) views.push([`?viewPanel=panel-${card.id}`, by[card.key]]);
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
