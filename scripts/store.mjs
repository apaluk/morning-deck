// The settings of one user, in Postgres: the config (widgets, tabs, settings, credential names), its history, the layout
// of the board and the id of the workflow in the sync engine. The board server and the setup service use it with the
// role board_rw (db/migrations/003-user-config.sql). The database is the truth. In local mode, `mirrorFile` keeps a copy
// of the config as a file (git-ignored config.json): the host tools (npm run deploy, the commit check) read that file.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

export const LOCAL_USER = 'local';
const HISTORY = 20;

/**
 * sql: a postgres.js client (role board_rw). userId: the owner of the rows. mirrorFile: optional, written after each save.
 * Every function returns a promise.
 */
export function createStore({ sql, userId = LOCAL_USER, mirrorFile, keep = HISTORY } = {}) {
  const mirror = (config) => { if (mirrorFile) writeFileSync(mirrorFile, JSON.stringify(config, null, 2) + '\n'); };
  const one = async (rows) => (await rows)[0];

  return {
    userId,

    /** The config, or null when there is none yet. */
    async getConfig() {
      return (await one(sql`SELECT config FROM user_config WHERE user_id = ${userId}`))?.config ?? null;
    },

    /** The number of saves (0: no config). The board reads the config again when it changes. */
    async getConfigVersion() {
      return Number((await one(sql`SELECT version FROM user_config WHERE user_id = ${userId}`))?.version ?? 0);
    },

    /** Saves the config as the next version, adds it to the history (the last `keep` stay) and writes the mirror. Returns the version. */
    async saveConfig(config) {
      const version = await sql.begin(async (tx) => {
        const [row] = await tx`
          INSERT INTO user_config (user_id, config, version) VALUES (${userId}, ${tx.json(config)}, 1)
          ON CONFLICT (user_id) DO UPDATE SET config = EXCLUDED.config, version = user_config.version + 1, updated_at = now()
          RETURNING version`;
        await tx`INSERT INTO user_config_history (user_id, version, config) VALUES (${userId}, ${row.version}, ${tx.json(config)})`;
        await tx`
          DELETE FROM user_config_history WHERE user_id = ${userId}
            AND id NOT IN (SELECT id FROM user_config_history WHERE user_id = ${userId} ORDER BY version DESC LIMIT ${keep})`;
        return Number(row.version);
      });
      mirror(config);
      return version;
    },

    /** The layout of the board (the places of the widgets of all tabs), or null. */
    async getLayout() {
      return (await one(sql`SELECT layout FROM user_layout WHERE user_id = ${userId}`))?.layout ?? null;
    },

    async saveLayout(layout) {
      await sql`
        INSERT INTO user_layout (user_id, layout) VALUES (${userId}, ${sql.json(layout)})
        ON CONFLICT (user_id) DO UPDATE SET layout = EXCLUDED.layout`;
    },

    /** The id of the workflow of the user in n8n, or ''. */
    async getWorkflowId() {
      return (await one(sql`SELECT workflow_id FROM engine_ref WHERE user_id = ${userId}`))?.workflow_id ?? '';
    },

    async saveWorkflowId(id) {
      if (!id) return;
      await sql`
        INSERT INTO engine_ref (user_id, workflow_id) VALUES (${userId}, ${id})
        ON CONFLICT (user_id) DO UPDATE SET workflow_id = EXCLUDED.workflow_id`;
    },

    /**
     * The one-time import of the files of before: the config and the layout are copied only when the user has no row yet,
     * so a second call changes nothing. A missing file is skipped. Returns what was imported.
     */
    async importLocal({ configFile, layoutFile } = {}) {
      const done = { config: false, layout: false };
      if (configFile && existsSync(configFile)) {
        const config = JSON.parse(readFileSync(configFile, 'utf8'));
        const rows = await sql`
          INSERT INTO user_config (user_id, config, version) VALUES (${userId}, ${sql.json(config)}, 1)
          ON CONFLICT (user_id) DO NOTHING RETURNING version`;
        done.config = rows.length > 0;
      }
      if (layoutFile && existsSync(layoutFile)) {
        const layout = JSON.parse(readFileSync(layoutFile, 'utf8'));
        const rows = await sql`
          INSERT INTO user_layout (user_id, layout) VALUES (${userId}, ${sql.json(layout)})
          ON CONFLICT (user_id) DO NOTHING RETURNING user_id`;
        done.layout = rows.length > 0;
      }
      return done;
    },
  };
}

/**
 * The database of this process: one client with the role board_rw (PGUSER_RW, PGPASSWORD_RW; PGHOST, PGPORT, PGDATABASE like
 * the read-only client of the board). Returns { sql, storeFor(userId) }: one store object for each user, all on the one client.
 * Only the user `local` in local mode (AUTH_MODE not set, or `local`) keeps the mirror file: it is the file of the host tools.
 */
export async function connectStore(env = process.env, { mirrorFile } = {}) {
  const { default: postgres } = await import('postgres');
  const sql = postgres({
    host: env.PGHOST, port: env.PGPORT ? Number(env.PGPORT) : undefined, user: env.PGUSER_RW, password: env.PGPASSWORD_RW, database: env.PGDATABASE,
    max: 3, idle_timeout: 30, connect_timeout: 10, onnotice: () => {},
  });
  const localMode = !env.AUTH_MODE || env.AUTH_MODE === 'local';
  const stores = new Map();
  const storeFor = (userId) => {
    if (!stores.has(userId)) stores.set(userId, createStore({ sql, userId, mirrorFile: localMode && userId === LOCAL_USER ? mirrorFile : undefined }));
    return stores.get(userId);
  };
  return { sql, storeFor };
}
