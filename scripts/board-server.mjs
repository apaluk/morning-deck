#!/usr/bin/env node
// The Morning Deck board: a small web server that shows the cards of the dashboard.
//
//   npm run board      (in Docker: the service `board` of docker-compose.yml, http://localhost:3000)
//
// - It runs the SQL of each card as the read-only database role board_ro (the views of db/board.sql) and sends the
//   rows to the page. The page renders the cards (board/board.js): the templates, helpers and scripts of board/cards.
// - It keeps the layout that the user made (drag, resize, remove) in a file (BOARD_DATA/layout.json, a Docker volume).
// - Same style as scripts/setup-ui.mjs: node:http, only this computer (Host check), and a write needs a request from
//   its own page (Origin check).
// The environment: PGHOST, PGUSER, PGPASSWORD, PGDATABASE (the database); BOARD_HOST, BOARD_PORT, BOARD_DATA;
// ACTION_URL and SETUP_URL (the addresses of the n8n webhook and the setup page for the browser).
import http from 'node:http';
import { mkdirSync, readFileSync, renameSync, rmSync, watchFile, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';
import { ACTION_URL, PLATFORMS, RANGES, SETUP_URL, VARS, buildBoard, fillQuery } from './board.mjs';
import { checkPlaces, mergeLayout } from '../board/layout-merge.js';

// What the server sends as a file: the path in the address → the file in this folder. Nothing else is a file.
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
export const STATIC = {
  '/': ['board/index.html', 'text/html; charset=utf-8'],
  '/board.js': ['board/board.js', JS],
  '/board.css': ['board/board.css', CSS],
  '/layout-merge.js': ['board/layout-merge.js', JS],
  '/ui/ui.css': ['board/ui/ui.css', CSS],
  '/ui/ui.js': ['board/ui/ui.js', JS],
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
 * - sql: a postgres.js client (only `unsafe(text)` is used).
 * - getBoard: () => { cards, vars }, the cards that are on (buildBoard).
 * - dataDir: the folder of layout.json.
 * - root: the folder of the files that the server sends.
 */
export function createBoardApp({ sql, getBoard = () => buildBoard(), dataDir, root = ROOT, env = process.env } = {}) {
  const layoutFile = join(dataDir, 'layout.json');
  const gridCards = () => getBoard().cards.filter((c) => !c.header);

  const readLayout = () => {
    try { return JSON.parse(readFileSync(layoutFile, 'utf8')); } catch { return null; }
  };
  const writeLayout = (layout) => {
    mkdirSync(dataDir, { recursive: true });
    const tmp = layoutFile + '.tmp';
    writeFileSync(tmp, JSON.stringify(layout, null, 2) + '\n');
    renameSync(tmp, layoutFile);
  };

  // ---- The cards ------------------------------------------------------------------------------------------------
  async function cardRows(query) {
    const { cards } = getBoard();
    const keys = cards.map((c) => c.key);
    const only = query.get('only') ? query.get('only').split(',') : keys;
    if (only.some((k) => !keys.includes(k))) throw fail(400, 'Unknown widget.');
    const vars = { range: query.get('range') ?? undefined, platform: query.get('platform') ?? undefined };
    // an unknown value is an error of the request, not of one card
    fillQuery('', vars);
    const out = await Promise.all(cards.filter((c) => only.includes(c.key)).map(async (c) => {
      try {
        const rows = await sql.unsafe(fillQuery(c.sql, vars));
        return { key: c.key, id: c.id, rows: [...rows].map(plainRow) };
      } catch (e) {
        return { key: c.key, id: c.id, error: e.message };
      }
    }));
    return { cards: out };
  }

  const board = () => {
    const { cards } = getBoard();
    return {
      cards: cards.map(({ sql: _sql, ...c }) => c),
      vars: {
        ranges: RANGES, rangeDefault: VARS.range.default, platforms: PLATFORMS, platformDefault: VARS.platform.default,
        action_url: env.ACTION_URL || ACTION_URL, setup_url: env.SETUP_URL || SETUP_URL,
      },
    };
  };

  const layout = () => mergeLayout(gridCards(), readLayout());
  function saveLayout(body) {
    const cards = gridCards();
    const places = checkPlaces(body?.places, cards.map((c) => c.key));
    writeLayout({ places, defaults: mergeLayout(cards, null).defaults });
    return { ok: true };
  }

  // ---- The requests ---------------------------------------------------------------------------------------------
  const routes = {
    'GET /api/health': async () => { await sql.unsafe('SELECT 1'); return { ok: true }; },
    'GET /api/board': async () => board(),
    'GET /api/layout': () => layout(),
    'PUT /api/layout': (_q, body) => saveLayout(body),
    // Reset layout: the default places.
    'DELETE /api/layout': () => { rmSync(layoutFile, { force: true }); return { ok: true }; },
    'GET /api/cards': (q) => cardRows(q),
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
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) return send(404, { error: 'Not found.' });
        let body;
        if (req.method === 'PUT' || req.method === 'DELETE') {
          // A write comes only from the page of this board: its Origin is this server, and the body is JSON (a
          // form of another web page cannot send that without a permission that this server never gives).
          if (req.headers.origin !== `http://${host}`) return send(403, { error: 'Wrong origin.' });
          if (req.method === 'PUT') {
            if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return send(415, { error: 'Send JSON.' });
            let text = '';
            for await (const chunk of req) { text += chunk; if (text.length > 1e5) throw fail(413, 'The request is too large.'); }
            try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'Not JSON.'); }
          }
        }
        send(200, await route(url.searchParams, body));
      } catch (e) {
        send(e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.message });
      }
    };
  }

  return { handler, layoutFile };
}

/** The panels that are on, from config.json (a missing or broken file: all panels). */
export function readEnabled(file = join(ROOT, 'config.json')) {
  try {
    const panels = JSON.parse(readFileSync(file, 'utf8'))?.page?.panels;
    return Array.isArray(panels) ? panels : undefined;
  } catch {
    return undefined;
  }
}

/** The database client: the role board_ro, numbers as numbers, a limit for each query. */
export async function connect(env = process.env) {
  const { default: postgres } = await import('postgres');
  const number = (oid) => ({ to: oid, from: [oid], serialize: String, parse: Number });
  return postgres({
    host: env.PGHOST, port: env.PGPORT ? Number(env.PGPORT) : undefined, user: env.PGUSER, password: env.PGPASSWORD, database: env.PGDATABASE,
    max: 4, idle_timeout: 30, connect_timeout: 10, onnotice: () => {},
    types: { int8: number(20), numeric: number(1700) },
    connection: { statement_timeout: 20000 },
  });
}

/** Starts the board: the server on BOARD_HOST:BOARD_PORT. config.json is read again when it changes. */
export async function startBoard({ env = process.env, log = console.log } = {}) {
  const configFile = join(ROOT, 'config.json');
  let board = buildBoard({ enabled: readEnabled(configFile) });
  const reload = () => { try { board = buildBoard({ enabled: readEnabled(configFile) }); log('config.json changed: the widgets are updated.'); } catch (e) { log(`The widgets are not updated: ${e.message}`); } };
  watchFile(configFile, { interval: 3000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) reload(); });
  const dataDir = env.BOARD_DATA || '/data';
  const app = createBoardApp({ sql: await connect(env), getBoard: () => board, dataDir, env, log });
  const server = http.createServer(app.handler());
  const port = Number(env.BOARD_PORT || 3000);
  server.listen(port, env.BOARD_HOST || '127.0.0.1', () => log(`The board: http://localhost:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) startBoard();
