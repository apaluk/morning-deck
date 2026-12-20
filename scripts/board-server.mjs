#!/usr/bin/env node
// The Morning Deck board: a small web server that shows the cards of the dashboard.
//
//   npm run board      (in Docker: the service `board` of docker-compose.yml, http://localhost:3000)
//
// - It runs the SQL of each card as the read-only database role board_ro (the board_* views of integrations/<name>/view.sql) and
//   sends the rows to the page. The page renders the cards (board/board.js): the templates and scripts of the widgets
//   (integrations/<name>/), and the helpers of board/cards.
// - It builds one card for each widget of the config (page.widgets; in Postgres, scripts/store.mjs), and one board for each tab (page.tabs): the requests take ?tab=, and
//   the first tab is the default. A widget query gets the settings of the widget as $1.
// - It keeps the layout that the user made (drag, resize) in the store (scripts/store.mjs). The layout.json of before
//   (BOARD_DATA, a Docker volume) is imported once.
// - POST /api/preview runs the query of a widget with settings that are not saved yet (the live preview of the setup panel).
// - /api/setup/* goes to the setup service (scripts/setup-ui.mjs, an API only) with the setup token. The browser never
//   sees the token, and the setup service has no published port.
// - Same style as scripts/setup-ui.mjs: node:http, only this computer (Host check), and a write needs a request from
//   its own page (Origin check).
// The environment: PGHOST, PGUSER, PGPASSWORD, PGDATABASE (the database); PGUSER_RW, PGPASSWORD_RW (the role board_rw of the store); BOARD_HOST, BOARD_PORT, BOARD_DATA;
// ACTION_URL (the address of the n8n webhook for the browser); SETUP_INTERNAL_URL and SETUP_TOKEN (the setup service).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';
import { connectStore } from './store.mjs';
import { ACTION_URL, BASE, PLATFORMS, RANGES, VARS, buildBoard, fillQuery, widgetCard } from './board.mjs';
import { DEFAULT_TAB, KINDS, tabsOf, widgetsOf } from './widgets.mjs';
import { checkPlaces, mergeLayout, tabLayout, withTabLayout } from '../board/layout-merge.js';

// What the server sends as a file: the path in the address → the file in this folder. Nothing else is a file.
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
export const STATIC = {
  '/': ['board/index.html', 'text/html; charset=utf-8'],
  '/board.js': ['board/board.js', JS],
  '/board.css': ['board/board.css', CSS],
  '/layout-merge.js': ['board/layout-merge.js', JS],
  '/setup-panel.js': ['board/setup-panel.js', JS],
  '/board-settings.js': ['board/board-settings.js', JS],
  '/tabs-panel.js': ['board/tabs-panel.js', JS],
  '/next-sync.js': ['board/next-sync.js', JS],
  '/ui/ui.css': ['board/ui/ui.css', CSS],
  '/ui/ui.js': ['board/ui/ui.js', JS],
  '/ui/icons.js': ['board/ui/icons.js', JS],
  '/ui/parts.js': ['board/ui/parts.js', JS],
  '/cards/cards.css': ['board/cards/cards.css', CSS],
  '/cards/helpers.js': ['board/cards/helpers.js', JS],
  '/vendor/handlebars.js': ['node_modules/handlebars/dist/handlebars.min.js', JS],
  '/vendor/gridstack-all.js': ['node_modules/gridstack/dist/gridstack-all.js', JS],
  '/vendor/gridstack.css': ['node_modules/gridstack/dist/gridstack.min.css', CSS],
};

const fail = (status, message) => Object.assign(new Error(message), { status });
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

/** A value of a row as the page needs it: numbers are numbers, a date is text, JSON is text. */
const plain = (v) => (typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
const plainRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, plain(v)]));

/**
 * The app. All parts are arguments, so the tests can use a fake database.
 * - sql: a postgres.js client (only `unsafe(text)` and `begin(fn)` are used).
 * - getBoard: (tabId) => { cards, widgets, vars }, the cards of one tab (buildBoard on the widgets of the tab).
 * - getTabs: () => [{ id, name }], the tabs in their order. The first one is the default of every request without ?tab=.
 * - store: the settings of the user (the layout; scripts/store.mjs).
 * - root: the folder of the files that the server sends.
 */
export function createBoardApp({ sql, getBoard = () => buildBoard(), getTabs = () => [{ ...DEFAULT_TAB }], store, root = ROOT, env = process.env, setupRequest = proxySetup, onSetupWrite = () => {} } = {}) {
  // The tab of a request: ?tab=, or the first tab when it is missing or unknown
  const tabOf = (query) => {
    const tabs = getTabs();
    return (tabs.find((t) => t.id === query.get('tab')) ?? tabs[0]).id;
  };
  // Every query for the data runs in a transaction that sets the user: the row security of the database (db/board-end.sql)
  // shows only the rows of that user. The user is always `local` until the sign-in (plan step 2.3).
  const userId = 'local';
  const asUser = (fn) => sql.begin(async (tx) => {
    await tx.unsafe("SELECT set_config('app.user_id', $1, true)", [userId]);
    return fn(tx);
  });
  const gridCards = (tab) => getBoard(tab).cards.filter((c) => !c.header);

  const readLayout = () => store.getLayout();
  const writeLayout = (layout) => store.saveLayout(layout);

  // ---- The cards ------------------------------------------------------------------------------------------------
  // The parameter $1 of a query: the list of the widgets (the brief), or the settings of the widget (a widget card). It
  // is an object: the postgres package turns it into jsonb. A query without $1 (the range chooser) has no parameter.
  const paramsOf = (c, widgets) => (c.sql.includes('$1') ? [c.key === 'brief' ? widgets : c.settings ?? {}] : []);
  async function cardRows(query) {
    const { cards, widgets } = getBoard(tabOf(query));
    const keys = cards.map((c) => c.key);
    const only = query.get('only') ? query.get('only').split(',') : keys;
    if (only.some((k) => !keys.includes(k))) throw fail(400, 'Unknown widget.');
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    // an unknown value is an error of the request, not of one card
    fillQuery('', vars);
    const out = await Promise.all(cards.filter((c) => only.includes(c.key)).map(async (c) => {
      try {
        const rows = await asUser((tx) => tx.unsafe(fillQuery(c.sql, vars), paramsOf(c, widgets)));
        return { key: c.key, id: c.id, rows: [...rows].map(plainRow) };
      } catch (e) {
        return { key: c.key, id: c.id, error: e.message };
      }
    }));
    return { cards: out };
  }

  const board = (query) => {
    const tab = tabOf(query);
    const { cards } = getBoard(tab);
    return {
      tabs: getTabs(),
      tab,
      // vars: the variables of the dashboard that the query of the card uses. The page loads again only these cards.
      cards: cards.map(({ sql: text, ...c }) => ({ ...c, vars: Object.keys(VARS).filter((name) => text.includes(`\${${name}}`)) })),
      vars: {
        ranges: RANGES, rangeDefault: VARS.range.default, platforms: PLATFORMS, platformDefault: VARS.platform?.default,
        action_url: env.ACTION_URL || ACTION_URL,
      },
      kinds: Object.values(KINDS).map((k) => ({ kind: k.kind, integration: k.integration, name: k.name, description: k.description, tool: k.tool, badge: k.badge, size: BASE[k.kind] })),
    };
  };

  // The live preview: the card of a widget with the settings of the setup panel, which are not saved yet. It is read
  // only: the same query as the card, as the role board_ro.
  async function preview(body, query) {
    const kind = body?.kind;
    if (typeof kind !== 'string' || !KINDS[kind]) throw fail(400, 'Unknown widget kind.');
    const settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    const title = typeof body.title === 'string' ? body.title.slice(0, 120) : '';
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    fillQuery('', vars);
    const { sql: text, ...card } = widgetCard({ id: 'preview', kind, title, settings }, { x: 0, y: 0, w: 9, h: 6 });
    try {
      const rows = await asUser((tx) => tx.unsafe(fillQuery(text, vars), [settings]));
      return { card, rows: [...rows].map(plainRow) };
    } catch (e) {
      return { card, error: e.message };
    }
  }

  const layout = async (query) => {
    const tab = tabOf(query);
    return mergeLayout(gridCards(tab), tabLayout(await readLayout(), tab, getTabs()[0].id));
  };
  async function saveLayout(query, body) {
    const tab = tabOf(query);
    const cards = gridCards(tab);
    const places = checkPlaces(body?.places, cards.map((c) => c.key));
    await writeLayout(withTabLayout(await readLayout(), tab, { places, defaults: mergeLayout(cards, null).defaults }, getTabs()[0].id));
    return { ok: true };
  }

  // The numbers of the switcher: the notifications of each severity in each tab. It runs the query of the notification
  // panel for each tab, with the widgets of that tab. A tab that fails has an error and zeros; it does not break the others.
  async function tabCounts(query) {
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    fillQuery('', vars);
    const tabs = await Promise.all(getTabs().map(async ({ id, name }) => {
      const counts = { bad: 0, warn: 0, info: 0 };
      const { cards, widgets } = getBoard(id);
      const brief = cards.find((c) => c.key === 'brief');
      if (!widgets.length || !brief) return { id, name, counts };
      try {
        const [row] = await asUser((tx) => tx.unsafe(fillQuery(brief.sql, vars), [widgets]));
        if (row) for (const [key, col] of [['bad', 'n_bad'], ['warn', 'n_warn'], ['info', 'n_info']]) counts[key] = Number(row[col]) || 0;
        return { id, name, counts };
      } catch (e) {
        return { id, name, counts, error: e.message };
      }
    }));
    return { tabs };
  }

  // ---- The requests ---------------------------------------------------------------------------------------------
  const routes = {
    'GET /api/health': async () => { await sql.unsafe('SELECT 1'); return { ok: true }; },
    'GET /api/board': async (q) => board(q),
    'GET /api/layout': (q) => layout(q),
    'PUT /api/layout': (q, body) => saveLayout(q, body),
    'GET /api/tabs': (q) => tabCounts(q),
    'GET /api/cards': (q) => cardRows(q),
    'POST /api/preview': (q, body) => preview(body, q),
  };

  function handler() {
    return async (req, res) => {
      const send = (status, body, type = 'application/json; charset=utf-8') => {
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
      };
      try {
        const url = new URL(req.url, 'http://localhost');
        // Only this computer: the name in the address bar must be this computer (a web page that points its own name at
        // 127.0.0.1 has another Host). The port can differ: Docker publishes the container port on another one.
        const host = req.headers.host ?? '';
        if (!LOCAL_HOSTS.includes(host.replace(/:\d+$/, ''))) return send(403, { error: 'Wrong host.' });
        // An address of the old Grafana dashboard (a bookmark, /d/morning-deck/…): the board, with the range and the
        // platform that the address had. Other parts of it (for example viewPanel) do not fit the board.
        if (req.method === 'GET' && /^\/d(-solo)?\//.test(url.pathname)) {
          const keep = new URLSearchParams([...url.searchParams].filter(([k]) => k === 'var-range' || k === 'var-platform'));
          res.writeHead(302, { Location: '/' + (keep.size ? `?${keep}` : ''), 'Cache-Control': 'no-store' });
          return res.end();
        }
        const file = req.method === 'GET' ? STATIC[url.pathname] : undefined;
        if (file) return send(200, readFileSync(join(root, file[0])), file[1]);
        const setupPath = /^\/api\/setup\/(.+)$/.exec(url.pathname);
        const route = setupPath ? null : routes[`${req.method} ${url.pathname}`];
        if (!route && !setupPath) return send(404, { error: 'Not found.' });
        let body;
        if (req.method !== 'GET') {
          // A write comes only from the page of this board: its Origin is this server, and the body is JSON (a
          // form of another web page cannot send that without a permission that this server never gives).
          if (req.headers.origin !== `http://${host}`) return send(403, { error: 'Wrong origin.' });
          if (req.method !== 'DELETE' || setupPath) {
            if (req.method !== 'DELETE' && !/^application\/json/.test(req.headers['content-type'] ?? '')) return send(415, { error: 'Send JSON.' });
            let text = '';
            for await (const chunk of req) { text += chunk; if (text.length > 1e5) throw fail(413, 'The request is too large.'); }
            try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'Not JSON.'); }
          }
        }
        if (setupPath) {
          const answer = await setupRequest({ method: req.method, path: setupPath[1], search: url.search, body, env });
          // A saved widget changes the cards: the board server reads the config again before the page asks for the cards
          if (req.method !== 'GET' && answer.status < 300) await onSetupWrite();
          return send(answer.status, answer.body);
        }
        send(200, await route(url.searchParams, body));
      } catch (e) {
        send(e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.message });
      }
    };
  }

  return { handler };
}

/** The widgets of a config object: page.widgets, or the widgets that follow from page.panels of a config from before the widgets (scripts/widgets.mjs, migrate). No config: no widgets (an empty board). */
export const readWidgets = (config) => { try { return widgetsOf(config); } catch { return []; } };

/** The tabs of a config object (scripts/widgets.mjs, tabsOf). No config: the one default tab. */
export const readTabs = (config) => { try { return tabsOf(config); } catch { return [{ ...DEFAULT_TAB }]; } };

/** The boards of all tabs of a config object: tab id → buildBoard of the widgets of that tab. */
export function readBoards(config) {
  const tabs = readTabs(config);
  const widgets = readWidgets(config);
  return { tabs, boards: new Map(tabs.map((t) => [t.id, buildBoard({ widgets: widgets.filter((w) => w.tab === t.id) })])) };
}

/**
 * Sends a request to the setup service (an API only, see scripts/setup-ui.mjs) with the setup token. The address of the
 * service (SETUP_INTERNAL_URL) is an address inside Docker, or this computer when the setup API runs with the board.
 * Returns { status, body } (the body is the JSON of the answer). Never throws for an HTTP error of the service.
 */
export async function proxySetup({ method, path, search = '', body, env = process.env }) {
  const base = new URL(env.SETUP_INTERNAL_URL || 'http://setup:5680');
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request({
      host: base.hostname, port: base.port, method, path: `/api/${path}${search}`,
      // The setup service accepts only its own host name; the token tells it that the request comes from the board.
      headers: { Host: `localhost:${base.port}`, 'X-Setup-Token': env.SETUP_TOKEN || '', 'Content-Type': 'application/json', ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}) },
      timeout: 120000,
    }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(text || '{}'); } catch { parsed = { error: 'The setup service sent a wrong answer.' }; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 502, body: { error: 'The setup service does not answer. Is it running?' } }));
    if (payload) req.write(payload);
    req.end();
  });
}

/** The database client: the role board_ro, numbers as numbers, a limit for each query. */
export async function connect(env = process.env) {
  const { default: postgres } = await import('postgres');
  const number = (oid) => ({ to: oid, from: [oid], serialize: String, parse: Number });
  return postgres({
    host: env.PGHOST, port: env.PGPORT ? Number(env.PGPORT) : undefined, user: env.PGUSER, password: env.PGPASSWORD, database: env.PGDATABASE,
    // 10 connections: the page asks for each widget in its own request, so many queries run at once
    max: 10, idle_timeout: 30, connect_timeout: 10, onnotice: () => {},
    types: { int8: number(20), numeric: number(1700) },
    connection: { statement_timeout: 20000 },
  });
}

/** Starts the board: the server on BOARD_HOST:BOARD_PORT. The config is read again when its version in the store changes. */
export async function startBoard({ env = process.env, log = console.log } = {}) {
  const dataDir = env.BOARD_DATA || '/data';
  const store = await connectStore(env, { mirrorFile: join(ROOT, 'config.json') });
  // The one-time import of the layout.json of before (the volume of the board). Without Docker the setup API of this process imports config.json.
  await store.importLocal({ layoutFile: join(dataDir, 'layout.json'), ...(env.SETUP_INTERNAL_URL ? {} : { configFile: join(ROOT, 'config.json') }) })
    .then((done) => { if (done.layout) log('layout.json was imported into the database.'); if (done.config) log('config.json was imported into the database.'); },
      (e) => log(`The files of before were not imported: ${e.message}`));
  let state = readBoards(await store.getConfig());
  let version = await store.getConfigVersion();
  const reload = async () => {
    try {
      state = readBoards(await store.getConfig());
      version = await store.getConfigVersion();
      log('The config changed: the widgets are updated.');
    } catch (e) { log(`The widgets are not updated: ${e.message}`); }
  };
  // Another process (the setup service) saves the config: the version tells when to read it again
  setInterval(() => { store.getConfigVersion().then((v) => { if (v !== version) return reload(); }).catch(() => {}); }, 3000).unref();
  // Without Docker, the setup service runs in this process on a free port. With Docker, it is the service `setup`.
  let setupEnv = env;
  if (!env.SETUP_INTERNAL_URL) {
    const { startSetupApi } = await import('./setup-ui.mjs');
    const setup = await startSetupApi({ env: { ...env, SETUP_TOKEN: env.SETUP_TOKEN || randomBytes(24).toString('hex') }, store });
    setupEnv = { ...env, SETUP_INTERNAL_URL: setup.url, SETUP_TOKEN: setup.token };
  }
  const app = createBoardApp({ sql: await connect(env), store, getBoard: (tab) => state.boards.get(tab) ?? state.boards.get(state.tabs[0].id), getTabs: () => state.tabs, env: setupEnv, log, onSetupWrite: reload });
  const server = http.createServer(app.handler());
  const port = Number(env.BOARD_PORT || 3000);
  server.listen(port, env.BOARD_HOST || '127.0.0.1', () => log(`The board: http://localhost:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) startBoard();
