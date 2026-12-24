// The board server (scripts/board-server.mjs) with a fake database: the variables, the rows and the errors of the cards,
// the files that it sends, the same-origin check and the layout in the store.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createBoardApp, createBoardCache } from '../scripts/board-server.mjs';
import { createAuth } from '../scripts/auth.mjs';
import { buildBoard } from '../scripts/board.mjs';
import { createFakeStore, createFakeStores } from './fake-store.mjs';
import { createFakeEngine } from './fake-engine.mjs';
import { cookieValue, fakeAuthDb, fakeProvider, googleClaims } from './fake-auth.mjs';

// A fake database: remembers the queries. `answer(text)` gives the rows (or throws).
// begin(fn) is a transaction: set_config of the user id is recorded in `users` (one entry for each data query), not in `queries`.
function fakeSql(answer = () => [{ n: 1 }]) {
  const queries = [];
  const this_params = [];
  const users = [];
  const unsafe = async (text, params = []) => { queries.push(text); this_params.push(params); return answer(text); };
  const begin = async (fn) => {
    let user;
    const tx = { unsafe: async (text, params = []) => {
      if (text.includes('set_config')) { user = params[0]; return []; }
      users.push(user);
      return unsafe(text, params);
    } };
    return fn(tx);
  };
  return { queries, params: this_params, users, unsafe, begin };
}

// Starts the app on a free port. request() sends a request with the given headers (a Host and an Origin of this server by default).
// tabs and boards: the tabs, and the board of each tab (a tab without an entry has `board`)
async function start({ sql = fakeSql(), env = {}, store = createFakeStore(), board = buildBoard(), tabs, boards = {}, auth, ...more } = {}) {
  const app = createBoardApp({ sql, getBoard: (id) => boards[id] ?? board, getTabs: tabs ? () => tabs : undefined, store, env, auth, ...more });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  after(() => { server.close(); server.closeAllConnections?.(); });
  const request = (method, path, { body, headers = {}, origin = true } = {}) => new Promise((resolve, reject) => {
    const h = { ...(origin ? { Origin: `http://127.0.0.1:${port}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers };
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: h }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], location: res.headers.location, setCookie: res.headers['set-cookie']?.[0], text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  return { app, port, request, sql, store };
}

test('/api/cards: the variables come only from the lists; anything else is HTTP 400 and no query runs', async () => {
  const { request, sql } = await start();
  for (const q of ['range=1;drop table x', "range=7d'", 'range=', 'range=365d', 'platform=windows', "platform=all'--", 'only=nope', 'range=7d&only=brief,nope']) {
    const res = await request('GET', `/api/cards?${q.replace(/=([^&]*)/g, (_, v) => '=' + encodeURIComponent(v))}`);
    assert.equal(res.status, 400, q);
  }
  assert.equal(sql.queries.length, 0, 'a wrong request does not reach the database');
  const ok = await request('GET', '/api/cards?range=30d&platform=ios');
  assert.equal(ok.status, 200);
  const sprint = sql.queries.find((q) => /FROM board_sprint_summary s\nWHERE/.test(q));
  assert.match(sprint, /s\.platform = 'ios'/);
  assert.ok(sql.queries.some((q) => q.includes("interval '30d'")));
  assert.ok(sql.queries.every((q) => !q.includes('${')), 'no variable is left in a query');
  assert.ok(sql.users.length > 0 && sql.users.every((u) => u === 'local'), 'every card query runs in a transaction with the user id');
  // no range and no platform: the defaults of the dashboard (7 days, all)
  sql.queries.length = 0;
  await request('GET', '/api/cards');
  assert.ok(sql.queries.some((q) => q.includes("interval '7d'")));
  assert.ok(sql.queries.some((q) => /platform = 'all'/.test(q)));
});

test('/api/cards: the rows of each card, as numbers and text; a broken query breaks only its own card', async () => {
  const { request } = await start({
    sql: fakeSql((text) => {
      if (/FROM board_honeycomb_slos ORDER BY rank/.test(text)) throw new Error('relation "board_honeycomb_slos" does not exist');
      return [{ big: 12n, when: new Date('2026-12-01T10:00:00Z'), series: [[1, 2]], text: 'x', none: null }];
    }),
  });
  const res = (await request('GET', '/api/cards')).json();
  const by = Object.fromEntries(res.cards.map((c) => [c.key, c]));
  assert.deepEqual(Object.keys(by), buildBoard().cards.map((c) => c.key), 'all cards, the range chooser too');
  assert.deepEqual(by.brief.rows, [{ big: 12, when: '2026-12-01T10:00:00.000Z', series: '[[1,2]]', text: 'x', none: null }]);
  assert.match(by['hc-slos'].error, /does not exist/);
  assert.equal(by['hc-slos'].rows, undefined);
  assert.ok(Array.isArray(by.prs.rows), 'the other cards are not affected');
  // one card only
  const one = (await request('GET', '/api/cards?only=prs')).json();
  assert.deepEqual(one.cards.map((c) => c.key), ['prs']);
});

test('/api/board: the cards with their templates and scripts, no SQL', async () => {
  const { request } = await start();
  const b = (await request('GET', '/api/board')).json();
  assert.ok(b.cards.length >= 5);
  for (const c of b.cards) {
    assert.equal(c.sql, undefined, 'the page does not get the SQL');
    assert.match(c.template, /^<div class="mdk /);
  }
  // vars: the dashboard variables that the query of the card uses (the page loads only these cards when a variable changes)
  const varsOf = Object.fromEntries(b.cards.map((c) => [c.key, c.vars]));
  assert.ok(b.cards.every((c) => Array.isArray(c.vars)));
  assert.ok(varsOf.brief.includes('range'), 'the brief uses the range');
  assert.deepEqual([b.vars.action_url, b.vars.setup_url, b.vars.rangeDefault], [undefined, undefined, '7d'], 'there is no setup page: the setup is on the board');
  assert.ok(b.kinds.some((k) => k.kind === 'pipelines' && k.name), 'the kinds for the Add widget tile');
  assert.ok(b.cards.every((c) => c.kind === undefined || typeof c.kind === 'string'));
  assert.equal(JSON.stringify(b).includes('X-Setup-Token'), false);
  assert.deepEqual(b.vars.ranges.map((r) => r[0]), ['24h', '7d', '30d', '90d']);
  const health = await request('GET', '/api/health');
  assert.deepEqual(health.json(), { ok: true });
});

test('/api/refresh and /api/action ask the sync service for the user; /api/sync gives the last sync', async () => {
  const engine = createFakeEngine({ run: { ok: false, error: 'no token' } });
  const rows = [{ status: 'failed', error: 'no token', finished_at: new Date('2026-12-01T10:00:00Z') }];
  const sql = fakeSql((text) => (text.includes('sync_run') ? rows : []));
  const { request } = await start({ engine, sql });
  assert.deepEqual((await request('POST', '/api/refresh', { body: {} })).json(), { ok: false, error: 'no token' });
  assert.deepEqual((await request('POST', '/api/action', { body: { action: 'rerun', buildId: '1' } })).json(), { result: { action: 'rerun', buildId: '1' } });
  assert.deepEqual(engine.calls, ['refresh local', 'action local']);
  assert.equal((await request('POST', '/api/refresh', { body: {}, origin: false })).status, 403, 'a write needs the Origin of the page');
  assert.equal(engine.calls.length, 2);
  assert.deepEqual((await request('GET', '/api/sync')).json(), { run: { status: 'failed', error: 'no token', finished_at: '2026-12-01T10:00:00.000Z' } });
  assert.equal(sql.users.at(-1), 'local', 'the query runs for the user');
});

test('files: only the fixed list; no path can leave it; only this computer', async () => {
  const { request } = await start();
  for (const [path, type] of [['/', /text\/html/], ['/board.js', /javascript/], ['/board.css', /css/], ['/layout-merge.js', /javascript/], ['/ui/ui.css', /css/], ['/ui/ui.js', /javascript/], ['/ui/icons.js', /javascript/], ['/ui/parts.js', /javascript/], ['/setup-panel.js', /javascript/], ['/board-settings.js', /javascript/], ['/tabs-panel.js', /javascript/], ['/next-sync.js', /javascript/], ['/next-sync.js', /javascript/], ['/cards/cards.css', /css/],
    ['/cards/helpers.js', /javascript/], ['/vendor/handlebars.js', /javascript/], ['/vendor/gridstack-all.js', /javascript/], ['/vendor/gridstack.css', /css/]]) {
    const res = await request('GET', path);
    assert.equal(res.status, 200, path);
    assert.match(res.type, type, path);
    assert.ok(res.text.length > 100, path);
  }
  for (const path of ['/.env', '/config.json', '/package.json', '/../package.json', '/cards/../../.env', '/cards/%2e%2e/%2e%2e/.env', '/cards/layout.js', '/cards/charts.js',
    '/vendor/../package.json', '/vendor/%2e%2e/package.json', '/node_modules/postgres/package.json', '/scripts/board-server.mjs', '/api/nope', '//etc/passwd']) {
    assert.equal((await request('GET', path)).status, 404, path);
  }
  // a name of another computer in the address bar (a DNS rebinding web page) is refused; localhost with any port is fine
  assert.equal((await request('GET', '/api/health', { headers: { Host: 'evil.example:3000' } })).status, 403);
  assert.equal((await request('GET', '/api/health', { headers: { Host: 'localhost:9999' } })).status, 200);
});

test('the layout: default first; a saved layout is read back; a write needs the Origin of the page', async () => {
  const { request, store } = await start();
  const first = (await request('GET', '/api/layout')).json();
  const defaults = buildBoard().cards.filter((c) => !c.header);
  assert.deepEqual(Object.keys(first.places), defaults.map((c) => c.key), 'the range chooser is not in the grid');
  assert.deepEqual(first.places.brief, { x: 0, y: 0, w: 6, h: 23 });
  assert.equal(first.hidden, undefined);

  const places = { ...first.places, prs: { x: 0, y: 30, w: 24, h: 6 } };
  delete places.sprint;
  // another origin, no origin, a wrong content type, a wrong body
  assert.equal((await request('PUT', '/api/layout', { body: { places }, origin: false, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await request('PUT', '/api/layout', { body: { places }, origin: false })).status, 403);
  // Reset layout is gone: the route does not exist (the check of the route comes before the check of the Origin)
  assert.equal((await request('DELETE', '/api/layout')).status, 404);
  assert.equal((await request('DELETE', '/api/layout', { origin: false })).status, 404);
  assert.equal((await request('PUT', '/api/layout', { body: 'places=1', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await request('PUT', '/api/layout', { body: '{nope' })).status, 400);
  assert.equal((await request('PUT', '/api/layout', { body: { places: { nope: { x: 0, y: 0, w: 1, h: 1 } } } })).status, 400);
  assert.equal((await request('PUT', '/api/layout', { body: { places: { prs: { x: 30, y: 0, w: 1, h: 1 } } } })).status, 400);
  assert.equal(store.state.layout, null, 'nothing was saved by a refused request');

  assert.equal((await request('PUT', '/api/layout', { body: { places } })).status, 200);
  const saved = store.state.layout;
  assert.deepEqual(Object.keys(saved), ['tabs'], 'a layout for each tab');
  assert.deepEqual(Object.keys(saved.tabs), ['main']);
  assert.deepEqual(Object.keys(saved.tabs.main), ['places', 'defaults']);
  assert.ok('sprint' in saved.tabs.main.defaults && !('sprint' in saved.tabs.main.places));
  const again = (await request('GET', '/api/layout')).json();
  assert.deepEqual(again.places.prs, { x: 0, y: 30, w: 24, h: 6 });
  assert.ok('sprint' in again.places, 'a widget has a place: one without a saved place goes to the bottom');
  assert.ok(again.places.sprint.y >= 30);

  // the layout stays until the next Save; a Save with the first places puts the board back
  assert.equal((await request('DELETE', '/api/layout')).status, 404);
  assert.ok(store.state.layout, 'no request removes the saved layout');
  assert.equal((await request('PUT', '/api/layout', { body: { places: first.places } })).status, 200);
  assert.deepEqual((await request('GET', '/api/layout')).json().places, first.places);
});

// ---- The tabs: ?tab= picks the widgets, the layout and the numbers of the switcher ---------------------------------------
const TABS = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }];
const tabBoards = () => ({
  one: buildBoard({ widgets: [{ id: 'p1', kind: 'prs', tab: 'one', settings: {} }] }),
  two: buildBoard({ widgets: [{ id: 'p2', kind: 'prs', tab: 'two', settings: {} }, { id: 'p3', kind: 'prs', tab: 'two', settings: {} }] }),
  three: buildBoard({ widgets: [] }),
});

test('?tab=: /api/board, /api/cards and /api/layout use the widgets of the tab; no tab or an unknown tab is the first tab', async () => {
  const sql = fakeSql();
  const { request } = await start({ sql, tabs: TABS, boards: tabBoards() });
  const keys = async (path) => (await request('GET', path)).json();
  const board = await keys('/api/board?tab=two');
  assert.deepEqual([board.tab, board.tabs], ['two', TABS]);
  assert.deepEqual(board.cards.map((c) => c.key), ['brief', 'p2', 'p3']);
  assert.deepEqual((await keys('/api/board')).cards.map((c) => c.key), ['brief', 'p1'], 'no tab: the first');
  assert.deepEqual((await keys('/api/board?tab=nope')).tab, 'one', 'an unknown tab: the first');
  assert.deepEqual((await keys('/api/cards?tab=two')).cards.map((c) => c.key), ['brief', 'p2', 'p3']);
  assert.deepEqual(Object.keys((await keys('/api/layout?tab=two')).places), ['brief', 'p2', 'p3']);
  assert.equal((await request('GET', '/api/cards?tab=one&only=p2')).status, 400, 'a widget of another tab is unknown');
  // the brief of a tab gets only the widgets of that tab as $1
  sql.queries.length = 0;
  sql.params.length = 0;
  await request('GET', '/api/cards?tab=two&only=brief');
  assert.deepEqual(sql.params[0][0].map((w) => w.id), ['p2', 'p3']);
});

test('the layout is saved for each tab; an old layout is the layout of the first tab', async () => {
  const store = createFakeStore();
  const { request } = await start({ tabs: TABS, boards: tabBoards(), store });
  // a layout from before the tabs
  const defaults = (await request('GET', '/api/layout?tab=one')).json().places;
  const old = { places: { ...defaults, p1: { x: 6, y: 4, w: 8, h: 4 } }, defaults };
  await store.saveLayout(old);
  assert.deepEqual((await request('GET', '/api/layout?tab=one')).json().places.p1, { x: 6, y: 4, w: 8, h: 4 });
  assert.notDeepEqual((await request('GET', '/api/layout?tab=two')).json().places.p2, { x: 6, y: 4, w: 8, h: 4 }, 'another tab: its default places');
  const two = (await request('GET', '/api/layout?tab=two')).json();
  assert.equal((await request('PUT', '/api/layout?tab=two', { body: { places: { ...two.places, p2: { x: 0, y: 20, w: 5, h: 5 } } } })).status, 200);
  const file = store.state.layout;
  assert.deepEqual(Object.keys(file.tabs).sort(), ['one', 'two'], 'the old layout moved to the first tab');
  assert.deepEqual(file.tabs.one.places.p1, { x: 6, y: 4, w: 8, h: 4 });
  assert.deepEqual((await request('GET', '/api/layout?tab=two')).json().places.p2, { x: 0, y: 20, w: 5, h: 5 });
  assert.equal((await request('PUT', '/api/layout?tab=one', { body: { places: { p2: { x: 0, y: 0, w: 1, h: 1 } } } })).status, 400, 'a widget of another tab is no card of this tab');
});

test('/api/tabs: the notifications of each severity in each tab; a tab without widgets has zeros; one broken tab does not break the others', async () => {
  const sql = fakeSql((text) => {
    if (!text.includes('n_bad')) return [];
    return [{ n_bad: 2, n_warn: 3n, n_info: '1', title: 'x' }];
  });
  const { request } = await start({ sql, tabs: TABS, boards: tabBoards() });
  const res = await request('GET', '/api/tabs?range=30d');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json().tabs, [
    { id: 'one', name: 'One', counts: { bad: 2, warn: 3, info: 1 } },
    { id: 'two', name: 'Two', counts: { bad: 2, warn: 3, info: 1 } },
    { id: 'three', name: 'Three', counts: { bad: 0, warn: 0, info: 0 } },
  ]);
  assert.equal(sql.queries.length, 2, 'a tab without widgets runs no query');
  assert.ok(sql.queries.every((q) => q.includes("interval '30d'") && !q.includes('${')), 'the range is filled in');
  assert.deepEqual(sql.params.map((p) => p[0].map((w) => w.id)), [['p1'], ['p2', 'p3']], 'each query has the widgets of its tab');
  assert.equal((await request('GET', '/api/tabs?range=1;drop')).status, 400);
  // an error of one tab
  const broken = await start({ sql: fakeSql((text) => { throw new Error('relation does not exist'); }), tabs: TABS, boards: tabBoards() });
  const out = (await broken.request('GET', '/api/tabs')).json().tabs;
  assert.deepEqual(out.map((t) => [t.id, t.counts, !!t.error]), [['one', { bad: 0, warn: 0, info: 0 }, true], ['two', { bad: 0, warn: 0, info: 0 }, true], ['three', { bad: 0, warn: 0, info: 0 }, false]]);
  // a query that gives no row (no notification): zeros
  const none = await start({ sql: fakeSql(() => []), tabs: TABS, boards: tabBoards() });
  assert.deepEqual((await none.request('GET', '/api/tabs')).json().tabs[0].counts, { bad: 0, warn: 0, info: 0 });
});

test('the cards follow the panels that are on', async () => {
  const { request } = await start({ board: buildBoard({ widgets: [{ id: 'prs', kind: 'prs', settings: {} }] }) });
  const layout = (await request('GET', '/api/layout')).json();
  assert.deepEqual(Object.keys(layout.places), ['brief', 'prs']);
  assert.deepEqual((await request('GET', '/api/cards')).json().cards.map((c) => c.key), ['brief', 'prs'], 'no range chooser: Crashlytics and Pipelines are off');
});

test('an address of the old Grafana dashboard goes to the board, with its range and platform', async () => {
  const { request } = await start();
  const go = (path) => request('GET', path, { origin: false });
  const old = await go('/d/morning-deck/morning-deck?orgId=1&from=now-24h&var-range=30d&var-platform=ios&viewPanel=panel-7&refresh=5m');
  assert.equal(old.status, 302);
  assert.equal(old.location, '/?var-range=30d&var-platform=ios', 'only the range and the platform stay');
  assert.equal((await go('/d/morning-deck')).location, '/');
  assert.equal((await go('/d-solo/morning-deck/x?var-range=7d')).location, '/?var-range=7d');
  assert.equal((await go('/dx/morning-deck')).status, 404, 'only /d/ and /d-solo/');
});

test('the query of a widget gets its settings as $1; the brief gets the list of the widgets; the range chooser has no parameter', async () => {
  const widgets = [
    { id: 'wa', kind: 'pipelines', settings: { definitions: [{ org: 'o', project: 'p', definitionId: 1 }], limits: { failWarn: 0.5 } } },
    { id: 'wb', kind: 'pipelines', settings: { definitions: [{ org: 'o', project: 'p', definitionId: 2 }] } },
  ];
  const sql = fakeSql();
  const { request } = await start({ sql, board: buildBoard({ widgets }) });
  assert.equal((await request('GET', '/api/cards')).status, 200);
  const sent = new Map(sql.queries.map((q, i) => [q, sql.params[i]]));
  const by = (re) => [...sent].find(([q]) => re.test(q));
  const [, brief] = by(/WITH w AS/);
  assert.deepEqual(brief, [[{ id: 'wa', kind: 'pipelines', settings: widgets[0].settings }, { id: 'wb', kind: 'pipelines', settings: widgets[1].settings }]]);
  const cards = (await request('GET', '/api/cards?only=wa,wb')).json().cards;
  assert.deepEqual(cards.map((c) => c.key), ['wa', 'wb']);
  const own = sql.params.slice(-2);
  assert.deepEqual(own, [[widgets[0].settings], [widgets[1].settings]], 'each widget: its own settings');
  const [, range] = by(/SELECT '7d' AS range/);
  assert.deepEqual(range, [], 'no $1: no parameter');
  assert.equal((await request('GET', '/api/cards?only=nope')).status, 400, 'an unknown widget');
});

test('POST /api/preview: the card of a widget with settings that are not saved; read only; needs the Origin and JSON', async () => {
  const sql = fakeSql(() => [{ pipeline: 'A' }]);
  const { request } = await start({ sql });
  const body = { kind: 'pipelines', title: 'My <pipes>', settings: { definitions: [{ org: 'o', project: 'p', definitionId: 3 }] } };
  const res = await request('POST', '/api/preview?range=30d', { body });
  assert.equal(res.status, 200);
  const out = res.json();
  assert.deepEqual(out.rows, [{ pipeline: 'A' }]);
  assert.equal(out.card.sql, undefined, 'the page does not get the SQL');
  assert.equal(out.card.kind, 'pipelines');
  assert.ok(out.card.template.includes('My &lt;pipes&gt;'), 'the title is escaped');
  assert.ok(sql.queries.at(-1).includes("interval '30d'") && !sql.queries.at(-1).includes('${'));
  assert.deepEqual(sql.params.at(-1), [body.settings]);
  // a wrong kind, a wrong range, another origin, no JSON
  assert.equal((await request('POST', '/api/preview', { body: { kind: 'nope', settings: {} } })).status, 400);
  assert.equal((await request('POST', '/api/preview', { body: { kind: 'prs', settings: {} }, origin: false, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await request('POST', '/api/preview', { body: { kind: 'prs', settings: {} }, origin: false })).status, 403);
  assert.equal((await request('POST', '/api/preview?range=1;drop', { body })).status, 400);
  assert.equal((await request('POST', '/api/preview', { body: 'kind=prs', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  // a query error is the answer of the preview, not an HTTP error
  const broken = await start({ sql: fakeSql(() => { throw new Error('relation does not exist'); }) });
  const err = (await broken.request('POST', '/api/preview', { body: { kind: 'prs', settings: {} } })).json();
  assert.match(err.error, /does not exist/);
  assert.ok(err.card);
});

test('/api/setup/*: goes to the setup service with the token; the same checks as a write; the token is never in an answer', async () => {
  const calls = [];
  const setupRequest = async (call) => { calls.push(call); return { status: call.path === 'bad' ? 400 : 200, body: { widgets: [], echo: call.path } }; };
  let reloads = 0;
  const app = createBoardApp({ sql: fakeSql(), getBoard: () => buildBoard(), store: createFakeStore(), env: { SETUP_TOKEN: 'secret-token-1' }, setupRequest, onSetupWrite: () => { reloads += 1; } });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.close(); server.closeAllConnections?.(); });
  const { port } = server.address();
  const send = (method, path, { origin = `http://127.0.0.1:${port}`, type = 'application/json', body } = {}) => new Promise((resolve, reject) => {
    const headers = { ...(origin ? { Origin: origin } : {}), ...(body !== undefined ? { 'Content-Type': type } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
  // a read goes through; a write needs the Origin of the page and JSON
  assert.equal((await send('GET', '/api/setup/widgets?x=1')).status, 200);
  assert.deepEqual([calls[0].method, calls[0].path, calls[0].search, calls[0].body, calls[0].userId], ['GET', 'widgets', '?x=1', undefined, 'local']);
  assert.equal((await send('POST', '/api/setup/widgets', { body: '{"kind":"prs"}' })).status, 200);
  assert.deepEqual(calls[1].body, { kind: 'prs' });
  assert.equal((await send('PUT', '/api/setup/widgets/w1', { body: '{}' })).status, 200);
  assert.equal((await send('DELETE', '/api/setup/widgets/w1')).status, 200);
  // a write that the setup service accepted makes the board read the config again, so the next /api/board has the new widget
  assert.equal(reloads, 3, 'POST, PUT and DELETE; a GET does not');
  await send('POST', '/api/setup/bad', { body: '{}' });
  assert.equal(reloads, 3, 'a refused write changes nothing');
  const count = calls.length;
  assert.equal((await send('POST', '/api/setup/widgets', { origin: 'http://evil.example', body: '{}' })).status, 403);
  assert.equal((await send('POST', '/api/setup/widgets', { origin: null, body: '{}' })).status, 403);
  assert.equal((await send('DELETE', '/api/setup/widgets/w1', { origin: 'http://evil.example' })).status, 403);
  assert.equal((await send('POST', '/api/setup/widgets', { type: 'text/plain', body: 'a=1' })).status, 415);
  assert.equal(calls.length, count, 'a refused request does not reach the setup service');
  // the token is added by the proxy call, not by the browser: no answer has it, and the board page has it nowhere
  assert.ok(!(await send('GET', '/api/setup/widgets')).text.includes('secret-token-1'));
  assert.ok(!(await send('GET', '/api/board')).text.includes('secret-token-1'));
});

test('the proxy to the setup service: the token header, the host, the path; an unreachable service is HTTP 502', async () => {
  const { proxySetup } = await import('../scripts/board-server.mjs');
  const seen = [];
  const fake = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, token: req.headers['x-setup-token'], host: req.headers.host, text, user: req.headers['x-user-id'] });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  after(() => { fake.close(); fake.closeAllConnections?.(); });
  const port = fake.address().port;
  const env = { SETUP_INTERNAL_URL: `http://127.0.0.1:${port}`, SETUP_TOKEN: 't-1' };
  const answer = await proxySetup({ method: 'POST', path: 'widgets', search: '?a=b', body: { kind: 'prs' }, env });
  assert.deepEqual([answer.status, answer.body], [201, { ok: true }]);
  assert.deepEqual(seen[0], { method: 'POST', url: '/api/widgets?a=b', token: 't-1', host: `localhost:${port}`, text: '{"kind":"prs"}', user: 'local' });
  await proxySetup({ method: 'GET', path: 'widgets', env, userId: 'u_2' });
  assert.equal(seen[1].user, 'u_2', 'the user id goes to the setup service');
  const down = await proxySetup({ method: 'GET', path: 'kinds', env: { SETUP_INTERNAL_URL: 'http://127.0.0.1:1', SETUP_TOKEN: 't' } });
  assert.equal(down.status, 502);
  assert.match(down.body.error, /does not answer/);
});


// ---- The sign-in: the guard, the user of a request, Host and Origin against PUBLIC_URL, the test user ----------------------
const PUBLIC = 'https://board.example';
const OIDC_ENV = { AUTH_MODE: 'oidc', PUBLIC_URL: PUBLIC, ALLOWED_EMAILS: 'ann@demo.example' };

/** The board in OIDC mode with a fake provider. as(cookie) gives the options of a request that the browser would send to PUBLIC_URL. */
async function startOidc({ env = OIDC_ENV, ...options } = {}) {
  const provider = fakeProvider('google');
  const db = fakeAuthDb();
  let n = 0;
  const auth = createAuth({ env, providers: [provider], db, newId: () => `u_${++n}` });
  const app = await start({ env, auth, ...options });
  const as = (cookie, extra = {}) => ({ origin: false, headers: { Host: 'board.example', Origin: PUBLIC, ...(cookie ? { Cookie: cookie } : {}), ...extra } });
  /** Signs in through the routes, as the browser does. Returns the cookie. */
  const signIn = async (claims = googleClaims()) => {
    provider.claims = claims;
    const start = await app.request('GET', '/auth/start?provider=google', as());
    const state = new URL(start.location).searchParams.get('state');
    const back = await app.request('GET', `/auth/callback?code=c&state=${state}`, as());
    return { back, cookie: back.setCookie?.split(';')[0] };
  };
  return { ...app, auth, provider, db, as, signIn };
}

test('the guard: every /api/* route needs a user but /api/health; no user is 401, and / goes to the sign-in', async () => {
  const { request, as, signIn, sql } = await startOidc();
  for (const [method, path, body] of [['GET', '/api/board'], ['GET', '/api/cards'], ['GET', '/api/layout'], ['PUT', '/api/layout', { places: {} }], ['GET', '/api/tabs'], ['POST', '/api/preview', { kind: 'prs' }], ['GET', '/api/setup/widgets'], ['POST', '/api/setup/widgets', {}]]) {
    const res = await request(method, path, { ...as(), body });
    assert.equal(res.status, 401, `${method} ${path}`);
  }
  assert.equal(sql.queries.length, 0, 'no query ran for a request without a user');
  // the health check needs no user, and Docker asks it with a local name
  assert.equal((await request('GET', '/api/health', as())).status, 200);
  assert.equal((await request('GET', '/api/health')).status, 200, 'the health check of Docker: a local host name');
  assert.equal((await request('GET', '/api/board')).status, 403, 'any other route: only the host of PUBLIC_URL');
  // the page: a redirect to the sign-in; the sign-in pages and the files that they need are open
  const page = await request('GET', '/', as());
  assert.deepEqual([page.status, page.location], [302, '/auth/login']);
  assert.equal((await request('GET', '/ui/ui.css', as())).status, 200);
  const login = await request('GET', '/auth/login', as());
  assert.equal(login.status, 200);
  assert.match(login.text, /href="\/auth\/start\?provider=google"[^>]*>Sign in with Google/);
  // after the sign-in: the same routes answer
  const { cookie, back } = await signIn();
  assert.deepEqual([back.status, back.location], [302, '/']);
  assert.match(back.setCookie, /^md_session=[\w-]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000; Secure$/);
  assert.equal((await request('GET', '/', as(cookie))).status, 200);
  assert.equal((await request('GET', '/api/board', as(cookie))).status, 200);
  assert.equal((await request('GET', '/auth/login', as(cookie))).location, '/', 'signed in: the sign-in page goes to the board');
});

test('the user id of the session is the user of every query, and /api/board says who it is', async () => {
  const { request, as, signIn, sql } = await startOidc();
  const { cookie } = await signIn();
  const board = (await request('GET', '/api/board', as(cookie))).json();
  assert.deepEqual([board.user, board.authMode], [{ id: 'u_1', name: 'Ann Demo', email: 'ann@demo.example' }, 'oidc']);
  await request('GET', '/api/cards', as(cookie));
  await request('GET', '/api/tabs', as(cookie));
  await request('POST', '/api/preview', { ...as(cookie), body: { kind: 'prs', settings: {} } });
  assert.ok(sql.users.length > 3 && sql.users.every((u) => u === 'u_1'), 'every query runs in a transaction with the user id of the session');
  // a second person has their own user id
  const second = await signIn(googleClaims({ sub: 'g-2', email: 'ann@demo.example' }));
  sql.users.length = 0;
  await request('GET', '/api/cards', as(second.cookie));
  assert.ok(sql.users.length > 0 && sql.users.every((u) => u === 'u_2'));
});

test('a signed-in user sees only their own widgets and layout; a save of the setup service clears only their entry', async () => {
  const { storeFor, stores } = createFakeStores();
  const config = (id) => ({ page: { tabs: [{ id: 'main', name: 'Main' }], widgets: [{ id, kind: 'prs', tab: 'main', settings: {} }] } });
  const configs = { u_1: config('mine'), u_2: { page: { tabs: [{ id: 'main', name: 'Main' }], widgets: [] } } };
  for (const [id, c] of Object.entries(configs)) await storeFor(id).saveConfig(c);
  const cache = createBoardCache(storeFor);
  const writes = [];
  const { request, as, signIn } = await startOidc({
    getBoard: cache.getBoard, getTabs: cache.getTabs, refresh: cache.refresh, storeFor,
    setupRequest: async (call) => { writes.push(call); return { status: 200, body: {} }; }, onSetupWrite: cache.clear,
  });
  const one = await signIn();
  const two = await signIn(googleClaims({ sub: 'g-2', email: 'ann@demo.example' }));
  const keys = async (cookie) => (await request('GET', '/api/board', as(cookie))).json().cards.map((c) => c.key);
  assert.deepEqual(await keys(one.cookie), ['brief', 'mine']);
  assert.deepEqual(await keys(two.cookie), ['brief'], 'user 2 does not see the widgets of user 1');
  // the layout is saved for the user of the session
  const places = (await request('GET', '/api/layout', as(one.cookie))).json().places;
  assert.equal((await request('PUT', '/api/layout', { ...as(one.cookie), body: { places: { ...places, mine: { x: 0, y: 9, w: 5, h: 5 } } } })).status, 200);
  assert.ok(stores.get('u_1').state.layout && !stores.get('u_2').state.layout, 'the layout is in the store of user 1 only');
  assert.equal((await request('GET', '/api/layout', as(two.cookie))).json().places.mine, undefined);
  // a write to the setup service has the user id; the entry of that user is read again, the other one is not
  await request('POST', '/api/setup/widgets', { ...as(two.cookie), body: {} });
  assert.equal(writes[0].userId, 'u_2');
  await storeFor('u_2').saveConfig(config('new'));
  assert.deepEqual(await keys(two.cookie), ['brief', 'new']);
});

test('the board cache: one entry for each user; the config is read again only when its version changes', async () => {
  const { storeFor, stores } = createFakeStores();
  const cfg = (id) => ({ page: { tabs: [{ id: 'main', name: 'Main' }], widgets: id ? [{ id, kind: 'prs', tab: 'main', settings: {} }] : [] } });
  await storeFor('a').saveConfig(cfg('x'));
  await storeFor('b').saveConfig(cfg(null));
  let reads = 0;
  const real = stores.get('a').getConfig;
  stores.get('a').getConfig = async () => { reads += 1; return real(); };
  const log = [];
  const cache = createBoardCache(storeFor, (m) => log.push(m));
  await cache.refresh('a');
  await cache.refresh('b');
  await cache.refresh('a');
  await cache.refresh('a');
  assert.equal(reads, 1, 'no change: no new read');
  assert.deepEqual(cache.getBoard('main', 'a').cards.map((c) => c.key), ['brief', 'x']);
  assert.deepEqual(cache.getBoard('main', 'b').cards.map((c) => c.key), ['brief']);
  await storeFor('a').saveConfig(cfg('y'));
  await cache.refresh('a');
  assert.deepEqual(cache.getBoard('main', 'a').cards.map((c) => c.key), ['brief', 'y']);
  assert.equal(reads, 2);
  assert.equal(log.length, 1, 'only a change of a known entry is logged');
  cache.clear('a');
  assert.deepEqual(cache.getTabs('a').map((t) => t.id), ['main'], 'a cleared entry is an empty board, not an error');
  await cache.refresh('a');
  assert.equal(reads, 3);
});

test('an expired session is 401, and the page asks again', async () => {
  const { request, as, signIn, db } = await startOidc();
  const { cookie } = await signIn();
  assert.equal((await request('GET', '/api/board', as(cookie))).status, 200);
  for (const s of db.sessions.values()) s.expiresAt = Date.now() - 1000;
  assert.equal((await request('GET', '/api/board', as(cookie))).status, 401);
  assert.equal((await request('GET', '/', as(cookie))).location, '/auth/login');
});

test('sign out: POST /auth/logout deletes the session and the cookie; it needs the Origin and JSON', async () => {
  const { request, as, signIn, db } = await startOidc();
  const { cookie } = await signIn();
  assert.equal((await request('POST', '/auth/logout', { ...as(cookie, { Origin: 'https://evil.example' }), body: {} })).status, 403);
  assert.equal((await request('POST', '/auth/logout', { ...as(cookie), body: '{}', headers: { ...as(cookie).headers, 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal(db.sessions.size, 1);
  const out = await request('POST', '/auth/logout', { ...as(cookie), body: {} });
  assert.equal(out.status, 200);
  assert.match(out.setCookie, /^md_session=; .*Max-Age=0/);
  assert.equal(db.sessions.size, 0);
  assert.equal((await request('GET', '/api/board', as(cookie))).status, 401);
});

test('the sign-in routes: an unknown provider, a wrong state, and a person who is not invited gets the page and no user', async () => {
  const { request, as, db, signIn } = await startOidc();
  assert.equal((await request('GET', '/auth/start?provider=nope', as())).status, 404);
  const wrong = await request('GET', '/auth/callback?code=c&state=nope', as());
  assert.equal(wrong.status, 400);
  assert.match(wrong.text, /Try again/);
  const { back } = await signIn(googleClaims({ sub: 'g-9', email: 'eve@elsewhere.example' }));
  assert.equal(back.status, 403);
  assert.match(back.text, /eve@elsewhere\.example is not invited/);
  assert.equal(back.setCookie, undefined);
  assert.equal(db.users.length, 0, 'no user row');
  // the text of the provider is escaped on the page
  const evil = await signIn(googleClaims({ sub: 'g-8', email: '"><img src=x>@elsewhere.example' }));
  assert.doesNotMatch(evil.back.text, /<img/);
});

test('Host and Origin: OIDC mode accepts only PUBLIC_URL; local mode accepts the local names with any port', async () => {
  const { request, as, signIn, port } = await startOidc();
  const { cookie } = await signIn();
  assert.equal((await request('GET', '/api/board', as(cookie, { Host: 'evil.test' }))).status, 403, 'another host');
  assert.equal((await request('GET', '/api/board', as(cookie, { Host: 'board.example:8443' }))).status, 403, 'another port');
  assert.equal((await request('GET', '/api/board', as(cookie, { Host: 'localhost:3000' }))).status, 403, 'a local name is not the public address');
  assert.equal((await request('GET', '/api/board', as(cookie))).status, 200);
  const put = (headers) => request('PUT', '/api/layout', { ...as(cookie), headers: { ...as(cookie).headers, ...headers }, body: { places: {} } });
  assert.equal((await put({ Origin: 'https://evil.example' })).status, 403);
  assert.equal((await put({ Origin: `http://127.0.0.1:${port}` })).status, 403, 'the origin of the server is not the origin of PUBLIC_URL');
  assert.equal((await put({ Origin: 'http://board.example' })).status, 403, 'another scheme');
  assert.notEqual((await put({ Origin: PUBLIC })).status, 403);
  // local mode: as before
  const local = await start();
  assert.equal((await local.request('GET', '/api/health', { headers: { Host: 'localhost:9999' } })).status, 200);
  assert.equal((await local.request('GET', '/api/health', { headers: { Host: '[::1]:3000' } })).status, 200);
  assert.equal((await local.request('GET', '/api/health', { headers: { Host: 'board.example' } })).status, 403);
  assert.equal((await local.request('PUT', '/api/layout', { body: { places: {} }, origin: false, headers: { Origin: PUBLIC } })).status, 403);
});

test('/auth/dev: only in local mode; the test user has their own board; Sign out goes back to `local`', async () => {
  const db = fakeAuthDb();
  const sql = fakeSql();
  const auth = createAuth({ env: {}, providers: [], db });
  const { request } = await start({ sql, auth });
  const dev = await request('GET', '/auth/dev?user=demo2');
  assert.deepEqual([dev.status, dev.location], [302, '/']);
  assert.match(dev.setCookie, /^md_dev=demo2; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  assert.equal(db.users[0].subject, 'demo2');
  const cookie = { headers: { Cookie: 'md_dev=demo2' } };
  const board = (await request('GET', '/api/board', cookie)).json();
  assert.deepEqual([board.user.name, board.authMode], ['demo2', 'local']);
  await request('GET', '/api/cards', cookie);
  assert.ok(sql.users.length > 0 && sql.users.every((u) => u === db.users[0].id), 'the queries run as the test user');
  assert.equal((await request('GET', '/api/board')).json().user.id, 'local', 'no cookie: local');
  assert.equal((await request('GET', '/auth/dev?user=Bad%20Name')).status, 400);
  assert.match((await request('GET', '/auth/dev?user=local')).setCookie, /^md_dev=; .*Max-Age=0/);
  const out = await request('POST', '/auth/logout', { ...cookie, body: {} });
  assert.match(out.setCookie, /^md_dev=; .*Max-Age=0/);
  // in OIDC mode the route does not exist
  const oidc = await startOidc();
  assert.equal((await oidc.request('GET', '/auth/dev?user=demo2', oidc.as())).status, 404);
  // the sign-in routes of OIDC do not exist in local mode
  assert.equal((await request('GET', '/auth/start?provider=google')).status, 404);
  assert.equal((await request('GET', '/auth/callback?state=x')).status, 404);
  assert.equal((await request('GET', '/auth/login')).location, '/');
});
