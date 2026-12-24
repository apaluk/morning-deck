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
// - POST /api/refresh and /api/action ask the sync service (scripts/engine.mjs); GET /api/sync gives the last sync of the user.
// - /api/setup/* goes to the setup service (scripts/setup-ui.mjs, an API only) with the setup token. The browser never
//   sees the token, and the setup service has no published port.
// - Same style as scripts/setup-ui.mjs: node:http, a Host check and a write needs a request from its own page (Origin
//   check). Local mode (no sign-in): only this computer. OIDC mode: only the address PUBLIC_URL.
// - Who is the user of a request: scripts/auth.mjs (local mode: `local`; OIDC mode: the session cookie). Every /api/* route
//   but /api/health needs a user. Each user has their own widgets, layout and rows (row security of the database).
// The environment: AUTH_MODE, PUBLIC_URL, OIDC_*, ALLOWED_* (scripts/auth.mjs); PGHOST, PGUSER, PGPASSWORD, PGDATABASE (the database); PGUSER_RW, PGPASSWORD_RW (the role board_rw of the store); BOARD_HOST, BOARD_PORT, BOARD_DATA;
// SETUP_INTERNAL_URL and SETUP_TOKEN (the setup service); SYNC_INTERNAL_URL and SYNC_TOKEN (the sync service, scripts/engine.mjs).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';
import { LOCAL_USER, connectStore } from './store.mjs';
import { assertSafeMode, createAuth } from './auth.mjs';
import { createEngine } from './engine.mjs';
import { BASE, PLATFORMS, RANGES, VARS, buildBoard, fillQuery, widgetCard } from './board.mjs';
import { DEFAULT_TAB, KINDS, tabsOf, widgetsOf } from './widgets.mjs';
import { checkPlaces, mergeLayout, tabLayout, withTabLayout } from '../board/layout-merge.js';

// What the server sends as a file: the path in the address → the file in this folder. Nothing else is a file.
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const HTML = 'text/html; charset=utf-8';
export const STATIC = {
  '/': ['board/index.html', HTML],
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
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** The auth of a board with no sign-in (the tests, and a server that gets none): the user is always `local`. */
const LOCAL_AUTH = { mode: 'local', publicUrl: null, providers: [], userOf: async () => ({ id: LOCAL_USER, name: 'Local', email: null }) };

/** A value of a row as the page needs it: numbers are numbers, a date is text, JSON is text. */
const plain = (v) => (typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
const plainRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, plain(v)]));

/**
 * The app. All parts are arguments, so the tests can use a fake database.
 * - sql: a postgres.js client (only `unsafe(text)` and `begin(fn)` are used).
 * - getBoard: (tabId, userId) => { cards, widgets, vars }, the cards of one tab (buildBoard on the widgets of the tab).
 * - getTabs: (userId) => [{ id, name }], the tabs in their order. The first one is the default of every request without ?tab=.
 * - refresh: async (userId), runs before the routes of a user: the place to read the widgets of that user again when they changed.
 * - store: the settings of the user `local` (the layout; scripts/store.mjs). storeFor: (userId) => the store of that user.
 * - auth: who the user of a request is (scripts/auth.mjs). Without it, every request is the user `local`.
 * - root: the folder of the files that the server sends.
 */
export function createBoardApp({ sql, getBoard = () => buildBoard(), getTabs = () => [{ ...DEFAULT_TAB }], refresh = async () => {}, store, storeFor = () => store, auth = LOCAL_AUTH, root = ROOT, env = process.env, setupRequest = proxySetup, onSetupWrite = () => {}, engine = createEngine({ env }) } = {}) {
  // The tab of a request: ?tab=, or the first tab when it is missing or unknown
  const tabOf = (query, user) => {
    const tabs = getTabs(user.id);
    return (tabs.find((t) => t.id === query.get('tab')) ?? tabs[0]).id;
  };
  // Every query for the data runs in a transaction that sets the user: the row security of the database (db/board-end.sql)
  // shows only the rows of that user.
  const asUser = (user, fn) => sql.begin(async (tx) => {
    await tx.unsafe("SELECT set_config('app.user_id', $1, true)", [user.id]);
    return fn(tx);
  });
  const gridCards = (tab, user) => getBoard(tab, user.id).cards.filter((c) => !c.header);

  const readLayout = (user) => storeFor(user.id).getLayout();
  const writeLayout = (user, layout) => storeFor(user.id).saveLayout(layout);

  // ---- The cards ------------------------------------------------------------------------------------------------
  // The parameter $1 of a query: the list of the widgets (the brief), or the settings of the widget (a widget card). It
  // is an object: the postgres package turns it into jsonb. A query without $1 (the range chooser) has no parameter.
  const paramsOf = (c, widgets) => (c.sql.includes('$1') ? [c.key === 'brief' ? widgets : c.settings ?? {}] : []);
  async function cardRows(query, user) {
    const { cards, widgets } = getBoard(tabOf(query, user), user.id);
    const keys = cards.map((c) => c.key);
    const only = query.get('only') ? query.get('only').split(',') : keys;
    if (only.some((k) => !keys.includes(k))) throw fail(400, 'Unknown widget.');
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    // an unknown value is an error of the request, not of one card
    fillQuery('', vars);
    const out = await Promise.all(cards.filter((c) => only.includes(c.key)).map(async (c) => {
      try {
        const rows = await asUser(user, (tx) => tx.unsafe(fillQuery(c.sql, vars), paramsOf(c, widgets)));
        return { key: c.key, id: c.id, rows: [...rows].map(plainRow) };
      } catch (e) {
        return { key: c.key, id: c.id, error: e.message };
      }
    }));
    return { cards: out };
  }

  const board = (query, user) => {
    const tab = tabOf(query, user);
    const { cards } = getBoard(tab, user.id);
    return {
      user: { id: user.id, name: user.name, email: user.email },
      authMode: auth.mode,
      tabs: getTabs(user.id),
      tab,
      // vars: the variables of the dashboard that the query of the card uses. The page loads again only these cards.
      cards: cards.map(({ sql: text, ...c }) => ({ ...c, vars: Object.keys(VARS).filter((name) => text.includes(`\${${name}}`)) })),
      vars: {
        ranges: RANGES, rangeDefault: VARS.range.default, platforms: PLATFORMS, platformDefault: VARS.platform?.default,
      },
      kinds: Object.values(KINDS).map((k) => ({ kind: k.kind, integration: k.integration, name: k.name, description: k.description, tool: k.tool, badge: k.badge, size: BASE[k.kind] })),
    };
  };

  // The live preview: the card of a widget with the settings of the setup panel, which are not saved yet. It is read
  // only: the same query as the card, as the role board_ro.
  async function preview(body, query, user) {
    const kind = body?.kind;
    if (typeof kind !== 'string' || !KINDS[kind]) throw fail(400, 'Unknown widget kind.');
    const settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    const title = typeof body.title === 'string' ? body.title.slice(0, 120) : '';
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    fillQuery('', vars);
    const { sql: text, ...card } = widgetCard({ id: 'preview', kind, title, settings }, { x: 0, y: 0, w: 9, h: 6 });
    try {
      const rows = await asUser(user, (tx) => tx.unsafe(fillQuery(text, vars), [settings]));
      return { card, rows: [...rows].map(plainRow) };
    } catch (e) {
      return { card, error: e.message };
    }
  }

  const layout = async (query, user) => {
    const tab = tabOf(query, user);
    return mergeLayout(gridCards(tab, user), tabLayout(await readLayout(user), tab, getTabs(user.id)[0].id));
  };
  async function saveLayout(query, body, user) {
    const tab = tabOf(query, user);
    const cards = gridCards(tab, user);
    const places = checkPlaces(body?.places, cards.map((c) => c.key));
    await writeLayout(user, withTabLayout(await readLayout(user), tab, { places, defaults: mergeLayout(cards, null).defaults }, getTabs(user.id)[0].id));
    return { ok: true };
  }

  // The numbers of the switcher: the notifications of each severity in each tab. It runs the query of the notification
  // panel for each tab, with the widgets of that tab. A tab that fails has an error and zeros; it does not break the others.
  async function tabCounts(query, user) {
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    fillQuery('', vars);
    const tabs = await Promise.all(getTabs(user.id).map(async ({ id, name }) => {
      const counts = { bad: 0, warn: 0, info: 0 };
      const { cards, widgets } = getBoard(id, user.id);
      const brief = cards.find((c) => c.key === 'brief');
      if (!widgets.length || !brief) return { id, name, counts };
      try {
        const [row] = await asUser(user, (tx) => tx.unsafe(fillQuery(brief.sql, vars), [widgets]));
        if (row) for (const [key, col] of [['bad', 'n_bad'], ['warn', 'n_warn'], ['info', 'n_info']]) counts[key] = Number(row[col]) || 0;
        return { id, name, counts };
      } catch (e) {
        return { id, name, counts, error: e.message };
      }
    }));
    return { tabs };
  }

  // The last finished sync of the user (sync_run; row security shows only the rows of the user)
  async function lastSync(user) {
    try {
      const [run] = await asUser(user, (tx) => tx.unsafe("SELECT status, error, finished_at FROM sync_run WHERE kind = 'sync' AND status IN ('ok', 'failed') ORDER BY id DESC LIMIT 1"));
      return { run: run ? plainRow(run) : null };
    } catch {
      return { run: null };
    }
  }

  // ---- The requests ---------------------------------------------------------------------------------------------
  const routes = {
    'GET /api/health': async () => { await sql.unsafe('SELECT 1'); return { ok: true }; },
    'GET /api/board': async (q, _body, user) => board(q, user),
    'GET /api/layout': (q, _body, user) => layout(q, user),
    'PUT /api/layout': (q, body, user) => saveLayout(q, body, user),
    'GET /api/tabs': (q, _body, user) => tabCounts(q, user),
    'GET /api/cards': (q, _body, user) => cardRows(q, user),
    'POST /api/preview': (q, body, user) => preview(body, q, user),
    'GET /api/sync': (_q, _body, user) => lastSync(user),
    'POST /api/refresh': (_q, _body, user) => engine.refresh(user.id),
    'POST /api/action': (_q, body, user) => engine.action(user.id, body),
  };

  // ---- The sign-in pages and routes (scripts/auth.mjs). They need no user. -----------------------------------------
  const page = (name, fill = {}) => Object.entries(fill).reduce((html, [key, value]) => html.replace(`<!--${key}-->`, value), readFileSync(join(root, 'board', name), 'utf8'));
  const loginPage = (message = '') => page('login.html', {
    message: message ? `<p class="muted" role="alert">${escapeHtml(message)}</p>` : '',
    providers: auth.providers.length
      ? auth.providers.map((p) => `<a class="ui-btn ui-btn-primary" href="/auth/start?provider=${encodeURIComponent(p.id)}">Sign in with ${escapeHtml(p.label)}</a>`).join('\n')
      : '<p class="muted">No sign-in provider is set up. Set OIDC_MICROSOFT_CLIENT_ID or OIDC_GOOGLE_CLIENT_ID in .env.</p>',
  });
  const redirect = (to, cookie) => ({ status: 302, body: '', type: HTML, headers: { Location: to, ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
  const oidcOnly = (fn) => (...args) => (auth.mode === 'oidc' ? fn(...args) : { status: 404, body: { error: 'Not found.' } });
  // Test users: local mode only (a second user to try the board with; the cookie md_dev)
  const devOnly = (fn) => (...args) => (auth.mode === 'local' && auth.devLogin ? fn(...args) : { status: 404, body: { error: 'Not found.' } });
  const authRoutes = {
    'GET /auth/login': async ({ req }) => {
      if (auth.mode !== 'oidc' || await auth.userOf(req)) return redirect('/');
      return { status: 200, body: loginPage(), type: HTML };
    },
    'GET /auth/start': oidcOnly(async ({ url }) => {
      try {
        const to = await auth.start(url.searchParams.get('provider'));
        return to ? redirect(to) : { status: 404, body: loginPage('This sign-in provider does not exist.'), type: HTML };
      } catch {
        return { status: 502, body: loginPage('The provider does not answer. Try again.'), type: HTML };
      }
    }),
    'GET /auth/callback': oidcOnly(async ({ url }) => {
      const result = await auth.callback(url.searchParams);
      if (result.ok) return redirect('/', result.cookie);
      if (result.invited === false) return { status: 403, body: page('not-invited.html', { reason: escapeHtml(result.message) }), type: HTML };
      return { status: 400, body: loginPage(result.message), type: HTML };
    }),
    'GET /auth/dev': devOnly(async ({ url }) => {
      const cookie = await auth.devLogin(url.searchParams.get('user'));
      return cookie ? redirect('/', cookie) : { status: 400, body: { error: 'The user name has 1 to 32 letters, digits, - or _.' } };
    }),
    // Sign out: OIDC mode ends the session; local mode goes back from a test user to `local`
    'POST /auth/logout': async ({ req }) => ({ status: 200, body: { ok: true }, headers: { 'Set-Cookie': auth.mode === 'oidc' ? await auth.logout(req) : auth.devLogout?.() } }),
  };

  function handler() {
    return async (req, res) => {
      // A cookie that the answer sets (a renewed session)
      let renewed;
      const send = (status, body, type = 'application/json; charset=utf-8', headers = {}) => {
        const extra = Object.fromEntries(Object.entries({ ...(renewed ? { 'Set-Cookie': renewed } : {}), ...headers }).filter(([, v]) => v));
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
        res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
      };
      try {
        const url = new URL(req.url, 'http://localhost');
        const host = req.headers.host ?? '';
        const localHost = LOCAL_HOSTS.includes(host.replace(/:\d+$/, ''));
        const health = req.method === 'GET' && url.pathname === '/api/health';
        // The name in the address bar must be the name of this board (a web page that points its own name at the server has
        // another Host). OIDC mode: the host of PUBLIC_URL (the health check of Docker uses a local name). Local mode: this
        // computer, with any port, because Docker publishes the container port on another one.
        const hostOk = auth.mode === 'oidc' ? host === auth.publicUrl.host || (health && localHost) : localHost;
        if (!hostOk) return send(403, { error: 'Wrong host.' });
        // An address of the old Grafana dashboard (a bookmark, /d/morning-deck/…): the board, with the range and the
        // platform that the address had. Other parts of it (for example viewPanel) do not fit the board.
        if (req.method === 'GET' && /^\/d(-solo)?\//.test(url.pathname)) {
          const keep = new URLSearchParams([...url.searchParams].filter(([k]) => k === 'var-range' || k === 'var-platform'));
          res.writeHead(302, { Location: '/' + (keep.size ? `?${keep}` : ''), 'Cache-Control': 'no-store' });
          return res.end();
        }
        const file = req.method === 'GET' ? STATIC[url.pathname] : undefined;
        // The board page is for a user. The other files hold no data: the sign-in pages need them.
        if (file && url.pathname === '/') {
          const user = await auth.userOf(req);
          if (!user) return send(302, '', HTML, { Location: '/auth/login' });
          renewed = user.setCookie;
        }
        if (file) return send(200, readFileSync(join(root, file[0])), file[1]);
        const authRoute = authRoutes[`${req.method} ${url.pathname}`];
        const setupPath = /^\/api\/setup\/(.+)$/.exec(url.pathname);
        const route = setupPath || authRoute ? null : routes[`${req.method} ${url.pathname}`];
        if (!route && !setupPath && !authRoute) return send(404, { error: 'Not found.' });
        let body;
        if (req.method !== 'GET') {
          // A write comes only from the page of this board: its Origin is this server, and the body is JSON (a
          // form of another web page cannot send that without a permission that this server never gives).
          if (req.headers.origin !== (auth.mode === 'oidc' ? auth.publicUrl.origin : `http://${host}`)) return send(403, { error: 'Wrong origin.' });
          if (req.method !== 'DELETE' || setupPath) {
            if (req.method !== 'DELETE' && !/^application\/json/.test(req.headers['content-type'] ?? '')) return send(415, { error: 'Send JSON.' });
            let text = '';
            for await (const chunk of req) { text += chunk; if (text.length > 1e5) throw fail(413, 'The request is too large.'); }
            try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'Not JSON.'); }
          }
        }
        if (authRoute) {
          const answer = await authRoute({ req, url });
          return send(answer.status, answer.body, answer.type, answer.headers);
        }
        // Every other route needs a user, except the health check
        let user = null;
        if (!health) {
          user = await auth.userOf(req);
          if (!user) return send(401, { error: 'Sign in first.' });
          renewed = user.setCookie;
          await refresh(user.id);
        }
        if (setupPath) {
          const answer = await setupRequest({ method: req.method, path: setupPath[1], search: url.search, body, env, userId: user.id });
          // A saved widget changes the cards: the board server reads the config of this user again before the page asks for the cards
          if (req.method !== 'GET' && answer.status < 300) await onSetupWrite(user.id);
          return send(answer.status, answer.body);
        }
        send(200, await route(url.searchParams, body, user));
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
 * The widgets and tabs of each user, read from their config (storeFor(userId) → scripts/store.mjs). The setup service is another
 * process and saves the config: the version of the config tells when to read it again, so a request asks for it (refresh) and
 * no poll is needed. getBoard and getTabs read the entry that refresh made.
 */
export function createBoardCache(storeFor, log = () => {}) {
  const states = new Map(); // userId → { version, tabs, boards }
  // An entry that is cleared in the middle of a request: that request reads an empty board, the next one reads the config
  const stateOf = (userId) => states.get(userId) ?? readBoards(null);
  return {
    async refresh(userId) {
      const store = storeFor(userId);
      const version = await store.getConfigVersion(); // the version first: a save in between only means one more read
      if (states.get(userId)?.version === version) return;
      const known = states.has(userId);
      states.set(userId, { version, ...readBoards(await store.getConfig()) });
      if (known) log('The config changed: the widgets are updated.');
    },
    getBoard(tab, userId) { const s = stateOf(userId); return s.boards.get(tab) ?? s.boards.get(s.tabs[0].id); },
    getTabs: (userId) => stateOf(userId).tabs,
    /** After a save of the setup service: the next request of this user reads the config again. */
    clear(userId) { states.delete(userId); },
  };
}

/**
 * Sends a request to the setup service (an API only, see scripts/setup-ui.mjs) with the setup token. The address of the
 * service (SETUP_INTERNAL_URL) is an address inside Docker, or this computer when the setup API runs with the board.
 * Returns { status, body } (the body is the JSON of the answer). Never throws for an HTTP error of the service.
 */
export async function proxySetup({ method, path, search = '', body, env = process.env, userId = LOCAL_USER }) {
  const base = new URL(env.SETUP_INTERNAL_URL || 'http://setup:5680');
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request({
      host: base.hostname, port: base.port, method, path: `/api/${path}${search}`,
      // The setup service accepts only its own host name; the token tells it that the request comes from the board, and
      // the user id (which the board server took from the session, not from the browser) tells it whose settings to use.
      headers: { Host: `localhost:${base.port}`, 'X-Setup-Token': env.SETUP_TOKEN || '', 'X-User-Id': userId, 'Content-Type': 'application/json', ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}) },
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

/** Starts the board: the server on BOARD_HOST:BOARD_PORT. The widgets of a user are read again when the version of their config changes. */
export async function startBoard({ env = process.env, log = console.log } = {}) {
  assertSafeMode(env);
  const dataDir = env.BOARD_DATA || '/data';
  const stores = await connectStore(env, { mirrorFile: join(ROOT, 'config.json') });
  const store = stores.storeFor(LOCAL_USER);
  // The one-time import of the layout.json of before (the volume of the board). Without Docker the setup API of this process imports config.json.
  await store.importLocal({ layoutFile: join(dataDir, 'layout.json'), ...(env.SETUP_INTERNAL_URL ? {} : { configFile: join(ROOT, 'config.json') }) })
    .then((done) => { if (done.layout) log('layout.json was imported into the database.'); if (done.config) log('config.json was imported into the database.'); },
      (e) => log(`The files of before were not imported: ${e.message}`));
  const cache = createBoardCache(stores.storeFor, log);
  // Without Docker, the setup service runs in this process on a free port. With Docker, it is the service `setup`.
  let setupEnv = env;
  if (!env.SETUP_INTERNAL_URL) {
    const { startSetupApi } = await import('./setup-ui.mjs');
    const setup = await startSetupApi({ env: { ...env, SETUP_TOKEN: env.SETUP_TOKEN || randomBytes(24).toString('hex') }, store, storeFor: stores.storeFor });
    setupEnv = { ...env, SETUP_INTERNAL_URL: setup.url, SETUP_TOKEN: setup.token };
  }
  const auth = createAuth({ sql: stores.sql, env });
  const app = createBoardApp({
    sql: await connect(env), store, storeFor: stores.storeFor, auth, refresh: cache.refresh, getBoard: cache.getBoard, getTabs: cache.getTabs,
    env: setupEnv, log, onSetupWrite: cache.clear,
  });
  const server = http.createServer(app.handler());
  const port = Number(env.BOARD_PORT || 3000);
  server.listen(port, env.BOARD_HOST || '127.0.0.1', () => log(`The board: ${auth.publicUrl.origin} (${auth.mode} mode)`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) startBoard();
