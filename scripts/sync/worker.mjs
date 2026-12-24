#!/usr/bin/env node
// The sync service (docker-compose.yml → sync): the schedule, the queue of jobs and the internal API that
// scripts/engine.mjs calls. It is the only service that has CREDENTIAL_KEY, so it is the only one that reads a token.
// The API has no published port; each request needs SYNC_TOKEN and the user that it is for (X-User-Id).
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseKey } from '../secrets.mjs';
import { editableFields } from '../panels.mjs';
import { dueKinds } from './schedule.mjs';
import { createRequester } from './request.mjs';
import { createSyncStore } from './store.mjs';
import { syncUser, runAction, loadSync } from './runner.mjs';
import { sendMessage } from './message.mjs';

const TICK_MS = 60000;
const BODY_LIMIT = 1024 * 1024;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * store: createSyncStore(); readSql: a client of the role board_ro (for the message); now: for the tests.
 * Returns { tick, drain, refresh, start, stop, handler }.
 */
export function createWorker({ store, readSql, env = process.env, requester = createRequester(), load = loadSync, now = () => new Date(), concurrency = Number(env.SYNC_CONCURRENCY) || 2, pollMs = 500, waitMs = 170000, log = (s) => console.log(s) }) {
  const deps = { store, readSql, requester, load, env, now, publicUrl: env.PUBLIC_URL, log };
  const active = new Set();
  let lastTick = now();
  let timer = null;
  let stopped = false;

  async function runJob(job) {
    let result;
    try {
      result = job.kind === 'message' ? await sendMessage(deps, job.userId) : await syncUser(deps, job.userId);
    } catch (e) {
      result = { ok: false, error: String(e.message ?? e).slice(0, 500) };
    }
    if (!result.ok) log(`job ${job.id} (${job.kind}) failed: ${result.error}`);
    await store.finish(job.id, result);
  }

  /** Starts waiting jobs while there is a free place. */
  async function drain() {
    while (!stopped && active.size < concurrency) {
      const slot = {};
      active.add(slot);
      const job = await store.claim().catch((e) => { log(`cannot take a job: ${e.message}`); return null; });
      if (!job) { active.delete(slot); return; }
      slot.done = runJob(job).catch((e) => log(`cannot save the job ${job.id}: ${e.message}`)).finally(() => { active.delete(slot); drain(); });
    }
  }

  async function tick() {
    const from = lastTick;
    const to = now();
    lastTick = to;
    for (const { userId, config } of await store.users()) {
      for (const kind of dueKinds({ userId, config, from, to, env })) await store.enqueue(userId, kind);
    }
    await drain();
  }

  /** A sync now (the Refresh button): waits for its job. */
  async function refresh(userId) {
    const id = await store.enqueue(userId, 'sync');
    drain();
    for (const start = Date.now(); Date.now() - start < waitMs; ) {
      const run = await store.run(id);
      if (!run) break;
      if (run.status === 'ok' || run.status === 'failed') return { ok: run.status === 'ok', error: run.error, panels: run.panels ?? {} };
      await new Promise((r) => setTimeout(r, pollMs));
      drain();
    }
    return { ok: false, error: 'The sync still runs. Reload the board in a minute.' };
  }

  // ---- The API
  const ownCredential = async (user, id) => {
    const credential = await store.getCredential(user, id);
    if (!credential) throw fail(404, 'There is no such connection.');
    return credential;
  };
  /** The new values of the editable fields. Another field (the token) is refused. */
  const checkChanges = (credential, changes = {}) => {
    const allowed = editableFields(credential.key);
    for (const [k, v] of Object.entries(changes)) {
      if (!allowed.includes(k)) throw fail(400, `"${k}" cannot change without a new token.`);
      if (typeof v !== 'string' || !v.trim()) throw fail(400, `"${k}" is empty.`);
    }
    return Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.trim()]));
  };
  const routes = {
    'POST /refresh': (user) => refresh(user),
    'POST /action': async (user, body) => ({ result: await runAction(deps, user, body) }),
    'POST /message': (user) => sendMessage(deps, user, { test: true }),
    'GET /credentials': async (user) => ({ credentials: await store.listCredentials(user) }),
    'POST /credentials': (user, body) => {
      if (!body.key || !body.type || !body.data || typeof body.data !== 'object') throw fail(400, 'A credential needs a key, a type and data.');
      return store.saveCredential(user, body);
    },
    // Only the editable fields leave the service, never the token
    'GET /credentials/:id': async (user, _body, id) => {
      const { key, data } = await ownCredential(user, id);
      return { values: Object.fromEntries(editableFields(key).map((k) => [k, data[k] ?? ''])) };
    },
    'PATCH /credentials/:id': async (user, { changes }, id) => {
      const checked = checkChanges(await ownCredential(user, id), changes);
      return (await store.updateCredential(user, id, checked)) ?? (() => { throw fail(404, 'There is no such connection.'); })();
    },
    'DELETE /credentials/:id': async (user, _body, id) => {
      if (!await store.deleteCredential(user, id)) throw fail(404, 'There is no such connection.');
      return { ok: true };
    },
    'POST /call': async (user, { id, url, method = 'GET', changes }) => {
      if (!/^https?:\/\//i.test(url ?? '')) throw fail(400, 'The address must start with http:// or https://.');
      const credential = await ownCredential(user, id);
      const data = { ...credential.data, ...checkChanges(credential, changes) };
      return { items: await requester.request({ url, method, credential: { ...credential, data } }) };
    },
    'DELETE /user': async (user) => { await store.removeUser(user); return { ok: true }; },
  };
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const sameToken = (given) => {
    const a = Buffer.from(String(given ?? ''));
    const b = Buffer.from(env.SYNC_TOKEN ?? '');
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  };

  const readBody = async (req) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > BODY_LIMIT) throw fail(413, 'The request is too large.');
      chunks.push(chunk);
    }
    try { return chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}; } catch { throw fail(400, 'The body is not JSON.'); }
  };

  async function handler(req, res) {
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    try {
      const port = req.socket.localPort;
      // As the setup service: only a request for localhost, not from a page of a browser
      if (req.headers.host !== `localhost:${port}` || req.headers.origin) throw fail(403, 'Forbidden.');
      if (!sameToken(req.headers['x-sync-token'])) throw fail(401, 'Wrong token.');
      const user = req.headers['x-user-id'];
      if (!USER_ID.test(user ?? '')) throw fail(400, 'X-User-Id is missing.');
      const path = new URL(req.url, 'http://localhost').pathname;
      const [, resource, id] = /^\/([a-z]+)(?:\/([^/]+))?$/.exec(path) ?? [];
      const route = routes[`${req.method} /${resource}${id ? '/:id' : ''}`];
      if (!route) throw fail(404, 'Not found.');
      send(200, await route(user, await readBody(req), id));
    } catch (e) {
      if (!e.status) log(`request failed: ${e.message}`);
      send(e.status ?? 500, { error: e.status ? e.message : 'The sync service had an error. See its log.' });
    }
  }

  return {
    handler,
    tick,
    drain,
    refresh,
    async start() {
      stopped = false;
      await store.failRunning();
      lastTick = now();
      timer = setInterval(() => tick().catch((e) => log(`tick failed: ${e.message}`)), TICK_MS);
      drain();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await Promise.all([...active].map((s) => s.done));
    },
  };
}

async function main(env = process.env) {
  parseKey(env.CREDENTIAL_KEY);
  if (!env.SYNC_TOKEN) throw new Error('Set SYNC_TOKEN in .env (npm run setup does it).');
  const { default: postgres } = await import('postgres');
  const client = (user, password) => postgres({ host: env.PGHOST, port: env.PGPORT ? Number(env.PGPORT) : undefined, database: env.PGDATABASE, user, password, max: 5, idle_timeout: 30, connect_timeout: 10, onnotice: () => {} });
  const store = createSyncStore({ sql: client(env.PGUSER_SYNC, env.PGPASSWORD_SYNC), key: env.CREDENTIAL_KEY });
  const worker = createWorker({ store, readSql: client(env.PGUSER, env.PGPASSWORD), env });
  const server = createServer(worker.handler);
  // A sync of the Refresh button takes long
  server.requestTimeout = 0;
  server.listen(Number(env.SYNC_PORT) || 5690, env.SYNC_HOST || '127.0.0.1', () => console.log(`Sync service on port ${server.address().port}`));
  await worker.start();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
