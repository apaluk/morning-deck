// The only module that calls the sync service (scripts/sync/worker.mjs). The board server and the setup service use it,
// in the words of Morning Deck, so that another engine needs a change here only. A test checks the rule.
import { request } from 'node:http';

const TIMEOUT_MS = 185000;

/** env: SYNC_INTERNAL_URL and SYNC_TOKEN. Every call takes the user id first. Errors carry .status. */
export function createEngine({ env = process.env } = {}) {
  const base = new URL(env.SYNC_INTERNAL_URL || 'http://sync:5690');

  const call = (userId, method, path, body) => new Promise((done, failed) => {
    if (!env.SYNC_TOKEN) return failed(Object.assign(new Error('SYNC_TOKEN is not set. Run `npm run setup`.'), { status: 503 }));
    const payload = body === undefined ? null : JSON.stringify(body);
    // http.request, not fetch: the Host header must be localhost (the check of the service)
    const req = request({
      hostname: base.hostname, port: base.port, path, method,
      headers: {
        Host: `localhost:${base.port}`, 'X-Sync-Token': env.SYNC_TOKEN, 'X-User-Id': userId,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
      timeout: TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks)); } catch { return failed(Object.assign(new Error('The sync service did not answer with JSON.'), { status: 502 })); }
        if (res.statusCode >= 400) return failed(Object.assign(new Error(data.error ?? `HTTP ${res.statusCode}`), { status: res.statusCode }));
        done(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => failed(Object.assign(new Error(`The sync service does not answer (${e.message}). Is it running?`), { status: 503 })));
    req.end(payload ?? undefined);
  });

  return {
    /** Syncs now. Returns { ok, error, panels }. */
    refresh: (userId) => call(userId, 'POST', '/refresh'),
    /** A build button of the board. */
    action: (userId, body) => call(userId, 'POST', '/action', body),
    /** The test message to Teams. Returns { ok, error }. */
    sendMessage: (userId) => call(userId, 'POST', '/message'),
    /** credential: { key, type, name, owner, data }. Returns { id, name }. */
    saveCredential: (userId, credential) => call(userId, 'POST', '/credentials', credential),
    /** The saved connections of the user: [{ id, key, type, name, owner }], never a token. */
    listCredentials: async (userId) => (await call(userId, 'GET', '/credentials')).credentials,
    /** The editable fields of a saved connection ("editable" in panel.json), for example { email }. Never a token. */
    credentialValues: async (userId, id) => (await call(userId, 'GET', `/credentials/${encodeURIComponent(id)}`)).values,
    /** Changes editable fields and keeps the saved token. */
    updateCredential: (userId, id, changes) => call(userId, 'PATCH', `/credentials/${encodeURIComponent(id)}`, { changes }),
    deleteCredential: (userId, id) => call(userId, 'DELETE', `/credentials/${encodeURIComponent(id)}`),
    /** A test call with a saved connection; `changes` are editable fields that are not saved yet. Returns the items of the answer; throws when the API answers with an error. */
    async callWithCredential(userId, { id, url, method, changes }) {
      const { items } = await call(userId, 'POST', '/call', { id, url, method, changes });
      const error = items.length === 1 && items[0]?.error;
      if (error) throw new Error([error.message ?? String(error), error.description].filter(Boolean).join(': '));
      return items;
    },
    removeUser: (userId) => call(userId, 'DELETE', '/user'),
  };
}
