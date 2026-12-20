// The contract of an integration folder (integrations/<name>/, docs/adding-an-integration.md): each integration owns all its
// layers, and the layers fit together. The n8n nodes store its snapshot, its views read only that snapshot, its widgets
// read only its views, and its notifications (brief items) read only its views and run as the read-only role board_ro.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './harness.mjs';
import { PARTS, briefSql, widgetCard } from '../scripts/cards.mjs';
import { fillQuery } from '../scripts/board.mjs';
import { KINDS, defaultSettings } from '../scripts/widgets.mjs';
import { viewFiles } from '../scripts/db-views.mjs';
import { available, startDemoDb, demoWidgets } from './board-db.mjs';

const NAMES = readdirSync(join(ROOT, 'integrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'integrations', d.name, 'panel.json'))).map((d) => d.name);
const read = (name, file) => readFileSync(join(ROOT, 'integrations', name, file), 'utf8').replace(/\r\n/g, '\n');
/** SQL without its comments. */
const code = (sql) => sql.replace(/--.*$/gm, '');
const panelJson = (name) => JSON.parse(read(name, 'panel.json'));
/** The key of the snapshot in panel_state that the Store node of the integration writes. */
const snapshotKey = (name) => /INSERT INTO panel_state \(user_id, panel, data, generated_at\)\s*VALUES \(\$2::text, '(\w+)'/.exec(read(name, 'store.sql'))?.[1];
/** The views that view.sql creates. */
const viewsOf = (name) => [...read(name, 'view.sql').matchAll(/^CREATE VIEW (\w+) AS/gm)].map((m) => m[1]);
/** The board objects that a SQL text names (board_array is the function of db/board.sql). */
const boardNames = (sql) => [...new Set([...sql.matchAll(/\bboard_\w+/g)].map((m) => m[0]))].filter((n) => n !== 'board_array');
/** The names after FROM and JOIN (tables, views and WITH parts). */
const sources = (sql) => [...new Set([...sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]\w*)\b(?!\s*\()/gi)].map((m) => m[1]))];
const part = (name) => PARTS.find((p) => p.name === name);
// A widget of each kind with its default settings; a Crashlytics widget for each scope.
const sampleWidgets = (name) => Object.keys(part(name).kinds).flatMap((kind) => (kind === 'crash'
  ? ['all', 'release'].map((scope) => ({ id: `${kind}-${scope}`, kind, settings: { ...defaultSettings(kind), scope } }))
  : [{ id: kind, kind, settings: defaultSettings(kind) }]));
const cteNames = (p) => p.ctes.map((c) => /^(\w+) AS \(/.exec(c)[1]);

test('each integration has all its layers in its folder', () => {
  assert.deepEqual(PARTS.map((p) => p.name).sort(), [...NAMES].sort(), 'every folder is an integration of the board');
  for (const name of NAMES) {
    for (const file of ['panel.json', 'setup.mjs', 'workflow.json', 'store.sql', 'view.sql', 'card.mjs', 'brief.mjs']) {
      assert.ok(existsSync(join(ROOT, 'integrations', name, file)), `integrations/${name}/${file}`);
    }
    assert.ok(snapshotKey(name), `${name}: store.sql saves a snapshot in panel_state`);
    assert.ok(viewFiles().includes(`integrations/${name}/view.sql`), `${name}: db-init runs its view.sql`);
  }
});

test('the n8n nodes of an integration are in its workflow.json, with no connection to another integration', () => {
  const shared = JSON.parse(readFileSync(join(ROOT, 'workflow', 'template.json'), 'utf8'));
  const all = new Set(shared.nodes.map((n) => n.name));
  for (const name of NAMES) {
    const p = panelJson(name);
    const wf = JSON.parse(read(name, 'workflow.json'));
    const nodes = wf.nodes.map((n) => n.name);
    assert.deepEqual([...nodes].sort(), [...p.nodes].sort(), `${name}: workflow.json has the nodes of panel.json`);
    for (const n of nodes) {
      assert.ok(!all.has(n), `${name}: the node "${n}" is in one place only`);
      all.add(n);
    }
    assert.ok(nodes.includes(p.entry) && nodes.includes(p.exit), `${name}: the entry and the exit node`);
    for (const [src, out] of Object.entries(wf.connections)) {
      assert.ok(nodes.includes(src), `${name}: the connection from "${src}"`);
      for (const c of out.main.flat()) assert.ok(nodes.includes(c.node), `${name}: "${src}" → "${c.node}" stays in the integration`);
    }
    for (const g of wf.nodeGroups ?? []) for (const n of g.nodeNames) assert.ok(nodes.includes(n), `${name}: the group "${g.name}" has its own nodes`);
    // the code of the Code nodes and the SQL of the Store node are files of this folder
    for (const [, file] of JSON.stringify(wf).matchAll(/"@file:([^"]+)"/g)) assert.ok(file.startsWith(`integrations/${name}/`), `${name}: ${file}`);
  }
});

test('the widget kinds of card.mjs are the kinds of panel.json (setup.widgets)', () => {
  for (const name of NAMES) {
    assert.deepEqual(Object.keys(part(name).kinds).sort(), Object.keys(panelJson(name).setup?.widgets ?? {}).sort(), name);
    assert.ok(part(name).title, `${name}: card.mjs has the name of the integration`);
    for (const [kind, def] of Object.entries(part(name).kinds)) {
      assert.ok(Array.isArray(def.size) && def.size.length === 2, `${kind}: size`);
      assert.equal(typeof def.order, 'number', `${kind}: order`);
      assert.equal(KINDS[kind].integration, name);
    }
  }
});

test('the views of an integration read only its own snapshot', () => {
  const seen = new Map();
  for (const name of NAMES) {
    const sql = code(read(name, 'view.sql'));
    const own = viewsOf(name);
    const key = snapshotKey(name);
    assert.ok(own.length > 0, `${name}: view.sql creates views`);
    for (const v of own) {
      assert.match(v, /^board_/, `${name}: the view ${v} starts with board_ (db/board.sql drops them, db/board-end.sql grants them)`);
      assert.ok(!seen.has(v), `${v} is in ${seen.get(v)} and ${name}`);
      seen.set(v, name);
    }
    assert.ok(own.includes(`board_errors_${name}`) && own.includes(`board_updates_${name}`), `${name}: board_errors_${name} and board_updates_${name}`);
    assert.match(sql, /\bFROM panel_state\b/, `${name}: the views read the snapshot`);
    const keys = [...sql.matchAll(/\bpanel = '(\w+)'/g)].map((m) => m[1]);
    assert.ok(keys.length > 0 && keys.every((k) => k === key), `${name}: only the snapshot '${key}' (found ${[...new Set(keys)]})`);
    for (const n of boardNames(sql)) assert.ok(own.includes(n), `${name}: view.sql reads ${n}, which is not its own view`);
    // the tables that the views read: the Postgres test below asks Postgres itself (information_schema.view_table_usage)
    // the rows of board_errors and board_updates carry the name of the integration that the brief knows (card.mjs → name)
    for (const v of [`board_errors_${name}`, `board_updates_${name}`]) {
      const body = sql.slice(sql.indexOf(`CREATE VIEW ${v} AS`)).split(';')[0];
      assert.ok(body.includes(`'${part(name).title}' AS panel`), `${v} names the panel '${part(name).title}'`);
    }
  }
});

test('the widgets of an integration read only its views', () => {
  for (const name of NAMES) {
    const own = viewsOf(name);
    for (const w of sampleWidgets(name)) {
      const sql = code(widgetCard(w).sql);
      const names = boardNames(sql);
      assert.ok(names.length > 0, `${w.kind}: the widget reads a view`);
      for (const n of names) assert.ok(own.includes(n) && !/^board_updates_/.test(n), `${w.kind}: the widget reads ${n}, which is not a view of ${name}`);
      assert.doesNotMatch(sql, /\bpanel_state\b|\bplay_(release|rollout)_log\b/, `${w.kind}: the widget reads no table`);
    }
  }
});

test('the brief items of an integration read only its views and its own WITH parts', () => {
  const allCtes = new Map();
  for (const p of PARTS) for (const c of cteNames(p)) {
    assert.ok(!allCtes.has(c) && c !== 'w' && c !== 'items' && c !== 'picked', `the WITH part ${c} of ${p.name} has a name of its own`);
    allCtes.set(c, p.name);
  }
  for (const p of PARTS) {
    const own = viewsOf(p.name);
    const sql = code([...p.ctes, ...p.items].join('\n'));
    for (const n of boardNames(sql)) assert.ok(own.includes(n), `${p.name}: a brief item reads ${n}, which is not its own view`);
    assert.doesNotMatch(sql, /\bpanel_state\b/, `${p.name}: the brief items read no table`);
    for (const s of sources(sql)) if (allCtes.has(s)) assert.equal(allCtes.get(s), p.name, `${p.name}: a brief item reads the WITH part ${s} of ${allCtes.get(s)}`);
    for (const item of p.items) assert.match(item.replace(/^\s*--.*\n/gm, '').trim(), /^SELECT /, `${p.name}: an item is a SELECT`);
  }
});

let db;
after(() => db?.stop?.());

test('in Postgres: the views use only their snapshot, and the widgets and the brief items of each integration run as board_ro', { skip: !available && 'Docker is not available' }, async (t) => {
  db = await startDemoDb();
  if (!db.port) return t.skip(db.why);
  // what each view reads, as Postgres knows it (the owner sees its views in information_schema)
  for (const name of NAMES) {
    const own = viewsOf(name);
    const used = db.sql(`SELECT DISTINCT table_name FROM information_schema.view_table_usage WHERE view_name IN (${own.map((v) => `'${v}'`).join(', ')}) ORDER BY 1`).split('\n');
    for (const u of used) assert.ok(u === 'panel_state' || own.includes(u) || (name === 'googleplay' && /^play_(release|rollout)_log$/.test(u)), `${name}: a view reads ${u}`);
  }
  const { RO_PASSWORD } = await import('./board-db.mjs');
  const postgres = (await import('postgres')).default;
  const ro = postgres({ host: '127.0.0.1', port: db.port, user: 'board_ro', password: RO_PASSWORD, database: 'morning_deck', onnotice: () => {}, connection: { 'app.user_id': 'local' } });
  after(() => ro.end());
  const bare = postgres({ host: '127.0.0.1', port: db.port, user: 'board_ro', password: RO_PASSWORD, database: 'morning_deck', onnotice: () => {} });
  after(() => bare.end());
  assert.equal((await bare.unsafe('SELECT * FROM panel_state')).length, 0, 'board_ro reads no snapshot without a user id (row security)');
  assert.ok((await ro.unsafe('SELECT * FROM panel_state')).length > 0, 'and the snapshots of its user with one');
  await assert.rejects(ro.unsafe("INSERT INTO panel_state (user_id, panel, data, generated_at) VALUES ('local', 'x', '{}', now())"), /read-only|permission denied/, 'board_ro cannot write');
  for (const p of PARTS) {
    // the widgets of the demo board of this kind (they select the demo data) and a widget with the default settings
    const widgets = [...demoWidgets().filter((w) => p.kinds[w.kind]), ...sampleWidgets(p.name)];
    for (const w of widgets) {
      const c = widgetCard(w);
      await ro.unsafe(fillQuery(c.sql), c.sql.includes('$1') ? [w.settings] : []);
    }
    // the brief with only this integration: its WITH parts and items run alone, and the demo data gives items
    const rows = await ro.unsafe(fillQuery(briefSql([p]).replace(/LIMIT \d+$/, '')), [widgets.map(({ id, kind, settings }) => ({ id, kind, settings }))]);
    for (const r of rows) assert.ok(r.widget === null || widgets.some((w) => w.id === r.widget), `${p.name}: the item "${r.title}" opens a widget of this integration`);
    if (p.items.length) assert.ok(rows.length > 0, `${p.name}: the demo data gives notifications`);
  }
});
