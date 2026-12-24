// One sync of one user: each integration of the config fetches its data (integrations/<name>/sync.mjs) and its store.sql
// saves the snapshot. An integration that fails does not stop the others.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PANELS, connectionsOf } from '../panels.mjs';
import { prepare } from '../widgets.mjs';
import { ROOT } from './code.mjs';
import { createContext } from './context.mjs';
import { createRequester } from './request.mjs';

/** The config as the Code nodes get it: without credentials, widgets and tabs, with the owners of the connections. */
export function publicConfig(config) {
  const { credentials, ...withPage } = config;
  const { widgets: _widgets, tabs: _tabs, ...page } = withPage.page ?? {};
  const multiple = Object.values(PANELS).filter((p) => p.setup?.credential?.multiple).map((p) => p.setup.credential.key);
  const connections = Object.fromEntries(multiple.map((key) => [key, connectionsOf(credentials, key).map((c) => c.owner ?? null)]));
  return { ...withPage, page, ...(multiple.length ? { connections } : {}) };
}

/** The panels that the config shows, in the order of the workflow. */
export const enabledPanels = (config) => (config.page?.panels ?? Object.keys(PANELS)).filter((p) => PANELS[p]);

/** The rows of a user by the references of the config: by id, else by key and name (a config from before). */
export function credentialFinder(config, rows) {
  return (key, connection) => {
    const refs = connectionsOf(config.credentials, key);
    const ref = refs[connection ?? 0];
    if (!ref) return null;
    const row = rows.find((r) => r.id === ref.id) ?? rows.find((r) => r.key === key && r.name === ref.name);
    return row ? { type: row.type, data: row.data() } : null;
  };
}

export async function loadSync(panel) {
  const file = join(ROOT, 'integrations', panel, 'sync.mjs');
  return existsSync(file) ? import(pathToFileURL(file).href) : null;
}

/** The context of the integrations of one user. */
export async function userContext({ store, requester = createRequester() }, userId) {
  const stored = await store.getConfig(userId);
  if (!stored) return null;
  const config = prepare(stored);
  const rows = await store.credentials(userId);
  const credentialFor = credentialFinder(config, rows);
  return { config, credentialFor, ctx: createContext({ config: publicConfig(config), requester, credentialFor }) };
}

/**
 * deps: { store (createSyncStore), requester, load }. panels: only these (default: the panels of the config).
 * Returns { ok, error, panels: { name: { ok, error } } }.
 */
export async function syncUser(deps, userId, { panels } = {}) {
  const { store, load = loadSync, log = () => {} } = deps;
  const user = await userContext(deps, userId);
  if (!user) return { ok: false, error: 'There is no config yet.', panels: {} };
  const names = enabledPanels(user.config).filter((p) => !panels || panels.includes(p));
  const results = {};
  for (const name of names) {
    try {
      // With no saved token the panel keeps its last snapshot: a snapshot of errors would hide the data until the token is typed again
      const missing = Object.keys(PANELS[name].credentials ?? {}).filter((key) => !user.credentialFor(key, 0));
      if (missing.length) {
        results[name] = { ok: false, error: 'No saved token. Type it in the Setup panel.' };
        continue;
      }
      const module = await load(name);
      const snapshot = module ? await module.sync(user.ctx) : null;
      if (snapshot) await store.storeSnapshot(userId, name, snapshot);
      results[name] = { ok: true };
    } catch (e) {
      results[name] = { ok: false, error: String(e.message ?? e).slice(0, 500) };
      log(`sync ${name} failed: ${results[name].error}`);
    }
  }
  const failed = Object.entries(results).filter(([, r]) => !r.ok);
  return { ok: !failed.length, error: failed.length ? failed.map(([n, r]) => `${PANELS[n].title ?? n}: ${r.error}`).join('; ') : null, panels: results };
}

/** A build button of the board: the integration that has `action` does it. */
export async function runAction(deps, userId, body) {
  const { load = loadSync } = deps;
  const user = await userContext(deps, userId);
  if (!user) throw Object.assign(new Error('There is no config yet.'), { status: 409 });
  for (const name of enabledPanels(user.config)) {
    const module = await load(name);
    if (module?.action) return module.action(user.ctx, body);
  }
  throw Object.assign(new Error('No integration has actions.'), { status: 404 });
}
