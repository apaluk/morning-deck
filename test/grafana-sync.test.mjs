// The layout of the user in Grafana: scripts/grafana-sync.mjs merges the generated dashboard with the one in Grafana.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeDashboard, syncDashboard, sourceKeys, LAYOUT_VAR } from '../scripts/grafana-sync.mjs';
import { buildDashboard } from '../scripts/grafana.mjs';

const card = (id, key, x, y, w = 6, h = 4) => ({ id, title: key, mdk: { key }, gridPos: { x, y, w, h } });
const source = (...panels) => ({
  uid: 'd', editable: true, panels,
  templating: { list: [{ name: 'setup_url', type: 'constant', query: 'http://localhost:5680', current: { text: 'http://localhost:5680', value: 'http://localhost:5680' } }] },
});
const v1 = source(card(1, 'a', 0, 0), card(2, 'b', 6, 0), card(3, 'c', 12, 0));
const places = (d) => Object.fromEntries(d.panels.map((p) => [p.title, [p.gridPos.x, p.gridPos.y, p.gridPos.w, p.gridPos.h].join(' ')]));
const shown = (m) => m.dashboard.panels.map((p) => p.title).join(',');
// What Grafana has after a save: the same JSON (Grafana also adds id and version)
const saved = (merged, change = (d) => d) => change(structuredClone({ ...merged.dashboard, id: 7, version: 3 }));

test('the first save: the layout of the source, without the mdk field, and the layout is remembered', () => {
  const m = mergeDashboard(v1, null);
  assert.equal(m.changed, true);
  assert.deepEqual(places(m.dashboard), { a: '0 0 6 4', b: '6 0 6 4', c: '12 0 6 4' });
  assert.ok(m.dashboard.panels.every((p) => !('mdk' in p)), 'Grafana does not get the mdk field');
  assert.match(m.dashboard.templating.list.find((v) => v.name === LAYOUT_VAR).query, /^[0-9a-f]{12};a:1:0:0:6:4,b:2:6:0:6:4,c:3:12:0:6:4$/);
  // a dashboard in Grafana that this code did not save (an old one from a file) is replaced
  assert.equal(mergeDashboard(v1, { uid: 'd', panels: [{ id: 9, gridPos: { x: 0, y: 0, w: 24, h: 9 } }] }).changed, true);
});

test('nothing changed: no save, also after the user moved, resized or removed a card', () => {
  const first = mergeDashboard(v1, null);
  assert.equal(mergeDashboard(v1, saved(first)).changed, false);
  const edited = saved(first, (d) => { d.panels[0].gridPos = { x: 0, y: 9, w: 24, h: 2 }; d.panels.splice(1, 1); d.schemaVersion = 42; return d; });
  const m = mergeDashboard(v1, edited);
  assert.equal(m.changed, false, 'the sync does not save over the user');
  assert.equal(shown(m), 'a,c', 'a card that the user removed in Grafana stays away');
});

test('a new source: the places of the user stay, a removed card stays away, a new card goes to the bottom', () => {
  const edited = saved(mergeDashboard(v1, null), (d) => { d.panels[0].gridPos = { x: 0, y: 9, w: 24, h: 2 }; d.panels.splice(1, 1); return d; });
  // the update: card ids shift, c has a new default place, and d is new
  const v2 = source(card(1, 'd', 0, 0, 8, 5), card(2, 'a', 8, 0), card(3, 'b', 14, 0), card(4, 'c', 0, 4));
  const m = mergeDashboard(v2, edited);
  assert.equal(m.changed, true);
  assert.deepEqual(places(m.dashboard), { d: '0 11 8 5', a: '0 9 24 2', c: '12 0 6 4' }, 'a and c: where the user has them; d: under them');
  assert.equal(shown(m), 'd,a,c');
  assert.deepEqual(m.dashboard.panels.map((p) => p.id), [1, 2, 4], 'the panel ids of the new source');
  // the next sync reads the ids of this save
  const again = mergeDashboard(v2, saved(m));
  assert.equal(again.changed, false);
  assert.equal(shown(again), 'd,a,c');
});

test('a layout that the user never changed follows the new default layout', () => {
  const v2 = source(card(1, 'a', 0, 0, 12, 4), card(2, 'b', 12, 0, 12, 4), card(3, 'c', 0, 4), card(4, 'd', 6, 4));
  const m = mergeDashboard(v2, saved(mergeDashboard(v1, null)));
  assert.deepEqual(places(m.dashboard), { a: '0 0 12 4', b: '12 0 12 4', c: '0 4 6 4', d: '6 4 6 4' });
  assert.equal(m.changed, true);
});

test('constant variables get the values of this computer, and a new value is a change', () => {
  const m = mergeDashboard(v1, null, { variables: { setup_url: 'http://localhost:7000' } });
  const v = m.dashboard.templating.list.find((x) => x.name === 'setup_url');
  assert.deepEqual([v.query, v.current.value], ['http://localhost:7000', 'http://localhost:7000']);
  assert.equal(mergeDashboard(v1, saved(m), { variables: { setup_url: 'http://localhost:7000' } }).changed, false);
  assert.equal(mergeDashboard(v1, saved(m), { variables: { setup_url: 'http://localhost:7001' } }).changed, true);
});

test('the generated dashboard: every card has its own key', () => {
  const keys = sourceKeys(buildDashboard());
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) assert.match(key, /^[a-z0-9-]+$/, 'no : or , in a key');
  // keys are the names under which the places of the user are saved: do not rename them
  assert.deepEqual(keys, ['brief', 'range', 'crash-all', 'crash-release', 'prs', 'pipelines', 'incidents', 'play', 'sprint', 'hc-slos', 'hc-queries']);
});

test('syncDashboard: creates, saves only on a change, and sets the start page', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'md-sync-')), 'd.json');
  writeFileSync(file, JSON.stringify(v1));
  let stored = null;
  const calls = [];
  const api = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (method === 'GET') { if (!stored) throw Object.assign(new Error('not found'), { status: 404 }); return { dashboard: stored }; }
    if (method === 'POST') { stored = { ...body.dashboard, id: 1, version: (stored?.version ?? 0) + 1 }; return {}; }
    return {};
  };
  assert.equal((await syncDashboard({ api, file })).saved, true);
  assert.deepEqual(calls, ['GET /api/dashboards/uid/d', 'POST /api/dashboards/db', 'PATCH /api/org/preferences']);
  assert.equal((await syncDashboard({ api, file })).saved, false);
  assert.equal(stored.version, 1);
  // the user removes a card in Grafana: the sync leaves that alone
  stored = { ...stored, panels: stored.panels.slice(0, 2), version: 2 };
  assert.equal((await syncDashboard({ api, file })).saved, false);
  assert.deepEqual([stored.version, stored.panels.length], [2, 2]);
  // another error than "not found" is an error
  await assert.rejects(syncDashboard({ api: async () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); }, file }), /401/);
});

test('a panel that is turned off leaves the board, and comes back when it is on again (the live board is the source)', () => {
  const first = mergeDashboard(v1, null);
  // the user moved card a; then panel b is turned off: the live board has no card b
  const moved = saved(first, (d) => { d.panels[0].gridPos = { x: 0, y: 9, w: 24, h: 2 }; return d; });
  const off = mergeDashboard(source(card(1, 'a', 0, 0), card(3, 'c', 12, 0)), moved);
  assert.equal(off.changed, true);
  assert.equal(shown(off), 'a,c');
  assert.equal(places(off.dashboard).a, '0 9 24 2', 'the place of the user stays');
  // on again: card b comes back, under the other cards
  const on = mergeDashboard(v1, saved(off));
  assert.equal(shown(on), 'a,b,c');
  assert.equal(places(on.dashboard).b, '6 11 6 4');
});
