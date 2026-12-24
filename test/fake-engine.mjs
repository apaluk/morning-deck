// The interface of scripts/engine.mjs in memory, for the tests of the setup service and the board server.

import { editableFields } from '../scripts/panels.mjs';

/**
 * credentials: the saved connections at the start, [{ id, key, type, name, owner, userId }] (userId: default `local`).
 * run: the answer of refresh. message: the answer of sendMessage. items: (userId, call) => the items of a test call.
 */
export function createFakeEngine({ credentials = [], run = { ok: true }, message = { ok: true }, items = () => [] } = {}) {
  const rows = credentials.map((c) => ({ userId: 'local', owner: '', ...c }));
  const calls = [];
  const created = [];
  let next = 0;
  const own = (userId, id) => rows.find((r) => r.userId === userId && r.id === id);
  return {
    calls,
    created,
    rows,
    run,
    message,
    async refresh(userId) { calls.push(`refresh ${userId}`); return this.run; },
    async action(userId, body) { calls.push(`action ${userId}`); return { result: body }; },
    async sendMessage(userId) { calls.push(`message ${userId}`); return this.message; },
    async saveCredential(userId, { key, type, name, owner = '', data }) {
      const row = { id: `c${++next}`, userId, key, type, name, owner, data };
      rows.push(row);
      created.push({ name, type, data });
      return { id: row.id, name };
    },
    async listCredentials(userId) { return rows.filter((r) => r.userId === userId).map(({ userId: _u, data: _d, ...r }) => r); },
    async credentialValues(userId, id) { const row = own(userId, id); return Object.fromEntries(editableFields(row.key).map((k) => [k, row.data?.[k] ?? ''])); },
    async updateCredential(userId, id, changes) {
      calls.push(`update ${userId} ${id}`);
      const row = own(userId, id);
      row.data = { ...row.data, ...changes };
      return { id, name: row.name };
    },
    async deleteCredential(userId, id) {
      calls.push(`delete ${userId} ${id}`);
      const row = own(userId, id);
      if (!row) throw Object.assign(new Error('There is no such connection.'), { status: 404 });
      rows.splice(rows.indexOf(row), 1);
    },
    async callWithCredential(userId, call) {
      calls.push(`call ${userId} ${call.url}`);
      if (!own(userId, call.id)) throw Object.assign(new Error('There is no such connection.'), { status: 404 });
      return items(userId, call);
    },
    async removeUser(userId) { calls.push(`remove ${userId}`); },
  };
}
