// The database of the sync service, as the role board_sync. Row security lets it read and write only the rows of the user
// that the transaction sets (db/board-end.sql); only the queue (sync_run) is for all users.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './code.mjs';
import { decrypt, encrypt } from '../secrets.mjs';

const KEEP_RUNS = 50;

/** Runs fn in a transaction that acts for one user. */
export const asUser = (sql, userId, fn) => sql.begin(async (tx) => {
  await tx`SELECT set_config('app.user_id', ${userId}, true)`;
  return fn(tx);
});

// The statements of integrations/<name>/store.sql: postgres.js takes parameters for one statement at a time. The files
// have only whole-line comments and no ";" inside a string.
const statements = (text) => text.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);

export function createSyncStore({ sql, key }) {
  return {
    sql,

    /** Stores the snapshot of one panel with its store.sql ($1 the snapshot, $2 the user). */
    async storeSnapshot(userId, panel, snapshot) {
      const text = readFileSync(join(ROOT, 'integrations', panel, 'store.sql'), 'utf8');
      await asUser(sql, userId, async (tx) => {
        for (const statement of statements(text)) await tx.unsafe(statement, statement.includes('$1') ? [tx.json(snapshot), userId] : []);
      });
    },

    /** The config of the user, or null. */
    async getConfig(userId) {
      const [row] = await sql`SELECT config FROM user_config WHERE user_id = ${userId}`;
      return row?.config ?? null;
    },

    /** The users that have a config. */
    async users() {
      return (await sql`SELECT user_id, config FROM user_config`).map((r) => ({ userId: r.user_id, config: r.config }));
    },

    // ---- The tokens (only the metadata leaves the service; `credentials` with the data is for the sync itself)
    async listCredentials(userId) {
      return asUser(sql, userId, async (tx) => (await tx`SELECT id, key, type, name, owner FROM user_credential WHERE user_id = ${userId} ORDER BY created_at, id`).map((r) => ({ ...r })));
    },

    async saveCredential(userId, { key: credKey, type, name, owner = '', data }) {
      const { secret, keyId } = encrypt(data, key);
      return asUser(sql, userId, async (tx) => {
        const [row] = await tx`
          INSERT INTO user_credential (user_id, key, type, name, owner, secret, key_id)
          VALUES (${userId}, ${credKey}, ${type}, ${name}, ${owner ?? ''}, ${secret}, ${keyId}) RETURNING id, name`;
        return { id: row.id, name: row.name };
      });
    },

    /** The credential with its data, or null when the user has no credential with this id. */
    async getCredential(userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) return null;
      const [row] = await asUser(sql, userId, (tx) => tx`SELECT * FROM user_credential WHERE user_id = ${userId} AND id = ${id}`);
      return row ? { id: row.id, key: row.key, type: row.type, name: row.name, data: decrypt(row, key) } : null;
    },

    /** Changes some fields of the data and keeps the others (the token). Returns { id, name }, or null when there is none. */
    async updateCredential(userId, id, changes) {
      if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) return null;
      return asUser(sql, userId, async (tx) => {
        const [row] = await tx`SELECT * FROM user_credential WHERE user_id = ${userId} AND id = ${id} FOR UPDATE`;
        if (!row) return null;
        const { secret, keyId } = encrypt({ ...decrypt(row, key), ...changes }, key);
        await tx`UPDATE user_credential SET secret = ${secret}, key_id = ${keyId} WHERE user_id = ${userId} AND id = ${id}`;
        return { id: row.id, name: row.name };
      });
    },

    /** All credentials of the user with their rows; the data is decrypted when it is used. */
    async credentials(userId) {
      const rows = await asUser(sql, userId, (tx) => tx`SELECT * FROM user_credential WHERE user_id = ${userId} ORDER BY created_at DESC`);
      return rows.map((r) => ({ id: r.id, key: r.key, name: r.name, type: r.type, data: () => decrypt(r, key) }));
    },

    async deleteCredential(userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) return false;
      const rows = await asUser(sql, userId, (tx) => tx`DELETE FROM user_credential WHERE user_id = ${userId} AND id = ${id} RETURNING id`);
      return rows.length > 0;
    },

    /** Removes the tokens and the waiting jobs of the user. */
    async removeUser(userId) {
      await asUser(sql, userId, async (tx) => {
        await tx`DELETE FROM user_credential WHERE user_id = ${userId}`;
        await tx`DELETE FROM sync_run WHERE user_id = ${userId} AND status = 'queued'`;
      });
    },

    // ---- The queue
    /** Adds a job unless the same kind already waits for this user. Returns the id of the waiting job. */
    async enqueue(userId, kind) {
      return asUser(sql, userId, async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`sync_run:${userId}`}))`;
        const [waiting] = await tx`SELECT id FROM sync_run WHERE user_id = ${userId} AND kind = ${kind} AND status = 'queued'`;
        if (waiting) return String(waiting.id);
        const [row] = await tx`INSERT INTO sync_run (user_id, kind) VALUES (${userId}, ${kind}) RETURNING id`;
        return String(row.id);
      });
    },

    /** Takes the oldest waiting job of a user with no running job, or null. */
    async claim() {
      return sql.begin(async (tx) => {
        // One claim at a time: two claims could else take two jobs of one user
        await tx`SELECT pg_advisory_xact_lock(hashtext('sync_run:claim'))`;
        const [row] = await tx`
          SELECT id, user_id, kind FROM sync_run q
          WHERE status = 'queued' AND NOT EXISTS (SELECT 1 FROM sync_run r WHERE r.user_id = q.user_id AND r.status = 'running')
          ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!row) return null;
        await tx`UPDATE sync_run SET status = 'running', started_at = now() WHERE id = ${row.id}`;
        return { id: String(row.id), userId: row.user_id, kind: row.kind };
      });
    },

    async finish(id, { ok, error, panels }) {
      const [row] = await sql`
        UPDATE sync_run SET status = ${ok ? 'ok' : 'failed'}, finished_at = now(), error = ${error ?? null}, panels = ${panels ? sql.json(panels) : null}
        WHERE id = ${id} RETURNING user_id`;
      if (row) {
        await sql`DELETE FROM sync_run WHERE user_id = ${row.user_id} AND status IN ('ok', 'failed')
          AND id NOT IN (SELECT id FROM sync_run WHERE user_id = ${row.user_id} ORDER BY id DESC LIMIT ${KEEP_RUNS})`;
      }
    },

    /** A job that was running when the service stopped did not finish. */
    async failRunning() {
      await sql`UPDATE sync_run SET status = 'failed', finished_at = now(), error = 'The sync service stopped during this run.' WHERE status = 'running'`;
    },

    async run(id) {
      const [row] = await sql`SELECT status, error, panels FROM sync_run WHERE id = ${id}`;
      return row ? { ...row } : null;
    },
  };
}
