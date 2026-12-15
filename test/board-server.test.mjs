// The board server (scripts/board-server.mjs) with a fake database: the variables, the rows and the errors of the cards,
// the files that it sends, the same-origin check and the layout file.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoardApp } from '../scripts/board-server.mjs';
import { buildBoard } from '../scripts/board.mjs';

const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'md-board-')); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// A fake database: remembers the queries. `answer(text)` gives the rows (or throws).
function fakeSql(answer = () => [{ n: 1 }]) {
  const queries = [];
  return { queries, unsafe: async (text) => { queries.push(text); return answer(text); } };
}

// Starts the app on a free port. request() sends a request with the given headers (a Host and an Origin of this server by default).
async function start({ sql = fakeSql(), env = {}, dataDir = tmp(), board = buildBoard() } = {}) {
  const app = createBoardApp({ sql, getBoard: () => board, dataDir, env });
  const server = http.createServer(app.handler());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  after(() => { server.close(); server.closeAllConnections?.(); });
  const request = (method, path, { body, headers = {}, origin = true } = {}) => new Promise((resolve, reject) => {
    const h = { ...(origin ? { Origin: `http://127.0.0.1:${port}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers };
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: h }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], location: res.headers.location, text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  return { app, port, request, sql, dataDir };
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
  const sprint = sql.queries.find((q) => /board_sprint_summary s WHERE/.test(q));
  assert.match(sprint, /platform = 'ios'/);
  assert.ok(sql.queries.some((q) => q.includes("interval '30d'")));
  assert.ok(sql.queries.every((q) => !q.includes('${')), 'no variable is left in a query');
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

test('/api/board: the cards with their templates and scripts, no SQL; the addresses from the environment', async () => {
  const { request } = await start({ env: { ACTION_URL: 'http://n8n.test/webhook/x', SETUP_URL: 'http://localhost:5999' } });
  const b = (await request('GET', '/api/board')).json();
  assert.ok(b.cards.length >= 5);
  for (const c of b.cards) {
    assert.equal(c.sql, undefined, 'the page does not get the SQL');
    assert.match(c.template, /^<div class="mdk /);
  }
  assert.deepEqual([b.vars.action_url, b.vars.setup_url, b.vars.rangeDefault], ['http://n8n.test/webhook/x', 'http://localhost:5999', '7d']);
  assert.deepEqual(b.vars.ranges.map((r) => r[0]), ['24h', '7d', '30d', '90d']);
  const health = await request('GET', '/api/health');
  assert.deepEqual(health.json(), { ok: true });
});

test('files: only the fixed list; no path can leave it; only this computer', async () => {
  const { request } = await start();
  for (const [path, type] of [['/', /text\/html/], ['/board.js', /javascript/], ['/board.css', /css/], ['/layout-merge.js', /javascript/], ['/ui/ui.css', /css/], ['/ui/ui.js', /javascript/], ['/cards/cards.css', /css/],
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
  const { request, dataDir } = await start();
  const first = (await request('GET', '/api/layout')).json();
  const defaults = buildBoard().cards.filter((c) => !c.header);
  assert.deepEqual(Object.keys(first.places), defaults.map((c) => c.key), 'the range chooser is not in the grid');
  assert.deepEqual(first.places.brief, { x: 0, y: 0, w: 6, h: 23 });
  assert.deepEqual(first.hidden, []);

  const places = { ...first.places, prs: { x: 0, y: 30, w: 24, h: 6 } };
  delete places.sprint;
  // another origin, no origin, a wrong content type, a wrong body
  assert.equal((await request('PUT', '/api/layout', { body: { places }, origin: false, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await request('PUT', '/api/layout', { body: { places }, origin: false })).status, 403);
  assert.equal((await request('DELETE', '/api/layout', { origin: false, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await request('PUT', '/api/layout', { body: 'places=1', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await request('PUT', '/api/layout', { body: '{nope' })).status, 400);
  assert.equal((await request('PUT', '/api/layout', { body: { places: { nope: { x: 0, y: 0, w: 1, h: 1 } } } })).status, 400);
  assert.equal((await request('PUT', '/api/layout', { body: { places: { prs: { x: 30, y: 0, w: 1, h: 1 } } } })).status, 400);
  assert.equal(existsSync(join(dataDir, 'layout.json')), false, 'nothing was saved by a refused request');

  assert.equal((await request('PUT', '/api/layout', { body: { places } })).status, 200);
  const saved = JSON.parse(readFileSync(join(dataDir, 'layout.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved), ['places', 'defaults']);
  assert.ok('sprint' in saved.defaults && !('sprint' in saved.places));
  const again = (await request('GET', '/api/layout')).json();
  assert.deepEqual(again.places.prs, { x: 0, y: 30, w: 24, h: 6 });
  assert.deepEqual(again.hidden, ['sprint'], 'a removed card is listed, and stays away');
  assert.ok(!('sprint' in again.places));

  // Reset layout: the default places again
  assert.equal((await request('DELETE', '/api/layout')).status, 200);
  assert.equal(existsSync(join(dataDir, 'layout.json')), false);
  assert.deepEqual((await request('GET', '/api/layout')).json().places, first.places);
});

test('the cards follow the panels that are on', async () => {
  const { request } = await start({ board: buildBoard({ enabled: ['prs'] }) });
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
