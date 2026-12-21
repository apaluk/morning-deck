// The interface of scripts/store.mjs in memory, for the tests of the setup service and the board server.
import { writeFileSync } from 'node:fs';

/** config, layout, workflowId: the start values. mirrorFile: written after each saveConfig, like the real store. */
export function createFakeStore({ config = null, layout = null, workflowId = '', mirrorFile } = {}) {
  const state = { config, layout, workflowId, version: config ? 1 : 0, history: [] };
  const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  return {
    userId: 'local',
    state,
    async getConfig() { return copy(state.config); },
    async getConfigVersion() { return state.version; },
    async saveConfig(next) {
      state.config = copy(next);
      state.version += 1;
      state.history.push({ version: state.version, config: copy(next) });
      state.history = state.history.slice(-20);
      if (mirrorFile) writeFileSync(mirrorFile, JSON.stringify(next, null, 2) + '\n');
      return state.version;
    },
    async getLayout() { return copy(state.layout); },
    async saveLayout(next) { state.layout = copy(next); },
    async getWorkflowId() { return state.workflowId; },
    async saveWorkflowId(id) { if (id) state.workflowId = id; },
    async importLocal() { return { config: false, layout: false }; },
  };
}

/**
 * One fake store for each user, like storeFor(userId) of scripts/store.mjs. configs: userId → the start config.
 * Returns { storeFor, stores } (stores: the Map of the stores made so far).
 */
export function createFakeStores({ configs = {} } = {}) {
  const stores = new Map();
  const storeFor = (userId) => {
    if (!stores.has(userId)) stores.set(userId, Object.assign(createFakeStore({ config: configs[userId] ?? null }), { userId }));
    return stores.get(userId);
  };
  return { storeFor, stores };
}
