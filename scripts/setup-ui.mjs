// The setup service: an API only, with no page. The board (board/setup-panel.js) is the user interface.
// It runs in two ways:
// - Docker: the service `setup` of docker-compose.yml runs `node scripts/setup-ui.mjs --serve`. It has no published
//   port. Only the board server reaches it (SETUP_INTERNAL_URL) and sends the token SETUP_TOKEN.
// - Without Docker: `npm run board` starts it in this process (startSetupApi) on a free port of this computer.
//
// What it does: it saves the widgets and the tabs of the config (page.widgets, page.tabs; in Postgres, scripts/store.mjs), the
// connection of an integration (a token in the sync service, scripts/engine.mjs) and the board settings (the morning message,
// the schedule and the time zone). The saved config is all that the sync needs: there is no deploy. The fields of an
// integration are in integrations/<name>/panel.json -> setup, optional functions in integrations/<name>/setup.mjs:
// credentialData(input, values), lookup({ values, input, http, saved }), fromLink(link) and normalize(config).
// - Tokens and keys go from the request to this server and straight to the sync service, which encrypts them. This service
//   does not save them, does not log them and never sends them back.
// - Every request needs the header X-Setup-Token (the token of SETUP_TOKEN), and the Host must be this server. A
//   request with an Origin header must come from this server too.
// - Every request names its user in the header X-User-Id (the board server sets it from the session). A user has only their
//   own connections: the id of another one gets 404.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { connectionsOf, editableFields, PANELS } from './panels.mjs';
import { ROOT, ENV_FILE, readDotEnv } from './env.mjs';
import { createEngine } from './engine.mjs';
import { publicConfig } from './sync/runner.mjs';
import { HOURLY, MANUAL, messageCron, syncCron, validZone } from './sync/schedule.mjs';
import { basicGet } from './http.mjs';
import { LOCAL_USER, connectStore } from './store.mjs';
import { boardUrl } from './board.mjs';
import { fieldProblems, getPath, setPath, isEmpty } from './fields.mjs';
import { KINDS, catalog, defaultSettings, limitsOf, migrate, newTabId, newWidgetId, prepare, tabNameProblem, widgetProblems, widgetsOf, withDefaults } from './widgets.mjs';

export { fieldProblems };

export const USER_ID = /^[a-z0-9_-]{1,64}$/;

/**
 * store: the settings of the user `local` (scripts/store.mjs; test/fake-store.mjs in the tests). storeFor: (userId) => the
 * store of that user. The setup service of Docker and `npm run board` give them the ones with the database.
 */
export function createSetupApp({
  store: localStore,
  storeFor = () => localStore,
  envFile = ENV_FILE,
  exampleFile = join(ROOT, 'config.example.json'),
  env = process.env,
  engine = createEngine({ env }),
  httpGet = basicGet,
  panels = PANELS,
  loadHooks = (name) => import(pathToFileURL(join(ROOT, 'integrations', name, 'setup.mjs')).href),
} = {}) {
  // An empty SETUP_TOKEN gives a random token that nobody knows: the service refuses every request (fail closed).
  if (!localStore) throw new Error('createSetupApp needs a store.');
  // The user of the request that runs now (the header X-User-Id) and its store. Outside a request: `local`.
  const scope = new AsyncLocalStorage();
  const userId = () => scope.getStore()?.userId ?? LOCAL_USER;
  const store = new Proxy({}, { get: (_, key) => (...args) => (scope.getStore()?.store ?? localStore)[key](...args) });
  const token = env.SETUP_TOKEN || randomBytes(24).toString('hex');
  const example = JSON.parse(readFileSync(exampleFile, 'utf8'));

  const settings = () => {
    const e = { ...readDotEnv(envFile), ...env };
    return { dashboard: e.PUBLIC_URL || boardUrl(e) };
  };
  const readConfig = () => store.getConfig();
  const startConfig = async () => migrate((await readConfig()) ?? { schedule: example.schedule, credentials: {}, page: { ...example.page, widgets: [] } });
  // Each save is a new version in the history of the store: the config from before stays there
  const writeConfig = (config) => store.saveConfig(config);
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const panelOf = (name) => panels[name]?.setup ? panels[name] : (() => { throw fail(404, `Unknown integration "${name}".`); })();
  const kindOf = (kind) => KINDS[kind] ?? (() => { throw fail(404, `Unknown widget kind "${kind}".`); })();

  /** The credential of an integration: its config key and type, the one in the config and the saved ones of the user. */
  function credentialState(panel, config, all) {
    const key = panel.setup.credential.key;
    const type = panel.credentials[key];
    const existing = (all ?? []).filter((c) => c.type === type && c.key === key);
    const matches = (ref) => (c) => (typeof ref === 'string' ? c.name === ref : c.id === ref.id || (!existing.some((x) => x.id === ref.id) && c.name === ref.name));
    if (panel.setup.credential.multiple) {
      // A list of connections, one for each owner: the saved token of each one must still exist
      const connections = connectionsOf(config?.credentials, key).map((c) => ({ owner: c.owner ?? '', name: c.name,
        id: existing.find(matches(c))?.id ?? c.id ?? null, saved: all ? existing.some(matches(c)) : true }));
      const live = connections.filter((c) => c.saved);
      return { key, type, ref: null, existing, current: null, connections, multiple: true, by: panel.setup.credential.by, set: live.length > 0 };
    }
    const ref = config?.credentials?.[key] ?? null;
    const current = !ref ? null : existing.find(matches(ref)) ?? null;
    // When the sync service cannot be asked, trust the config
    return { key, type, ref, existing, current, set: all ? !!current : !!ref };
  }
  /** The saved connections of the user (no tokens), or null when the sync service does not answer. */
  const credentialsOrNull = () => engine.listCredentials(userId()).catch(() => null);
  /** The editable fields of the saved connection, for example the email: { email }. Null when there are none or no answer. */
  async function editableValues(cred) {
    if (!cred.current || !editableFields(cred.key).length) return null;
    return engine.credentialValues(userId(), cred.current.id).catch(() => null);
  }
  /** The saved connection with this id, key and type of this user, or HTTP 404. */
  async function ownCredential(id, key, type) {
    const found = (await engine.listCredentials(userId())).find((c) => c.id === id && c.key === key && c.type === type);
    if (!found) throw fail(404, 'This connection does not exist any more. Select another one.');
    return found;
  }

  // ---- The catalog and the widgets -----------------------------------------------------------------------------------
  const widgetOut = ({ id, kind, tab, title, settings: s }) => ({ id, kind, tab: tab ?? null, title: title ?? null, settings: s ?? {} });

  /** GET /api/widgets: the widgets of the board. */
  const listWidgets = async () => ({ widgets: widgetsOf(await readConfig()).map(widgetOut) });

  /** GET /api/kinds: the picker. Each kind with the number of widgets on the board and whether its connection is saved. */
  async function listKinds() {
    const config = await readConfig();
    const all = await credentialsOrNull();
    return {
      kinds: catalog(widgetsOf(config)).map((k) => ({ ...k, connected: !!panels[k.integration]?.setup && credentialState(panels[k.integration], config, all).set })),
    };
  }

  /** GET /api/kinds/<kind>: everything the Setup panel needs for one kind. No token, and no saved secret. */
  async function kindDetail(kind) {
    const def = kindOf(kind);
    const panel = panelOf(def.integration);
    const saved = await readConfig();
    const config = saved && prepare(saved);
    const all = await credentialsOrNull();
    const cred = credentialState(panel, config, all);
    const field = (key) => panel.setup.fields.find((f) => f.key === key);
    const section = config?.[def.integration];
    return {
      kind: def.kind,
      integration: def.integration,
      name: def.name,
      description: def.description,
      tool: def.tool,
      badge: def.badge ?? null,
      title: def.title,
      noun: def.noun ?? null,
      single: !!def.single,
      identity: def.identity,
      emptyText: def.emptyText ?? null,
      list: def.list ? { ...field(def.list), placeholder: getPath(example[def.integration], def.list) ?? null } : null,
      fields: def.fields,
      limits: def.limits,
      defaults: defaultSettings(def.kind),
      shared: (def.shared ?? []).map((key) => ({ ...field(key), value: getPath(section, key) ?? null, placeholder: getPath(example[def.integration], key) ?? null })),
      connection: {
        set: cred.set,
        name: cred.current?.name ?? (typeof cred.ref === 'string' ? cred.ref : cred.ref?.name) ?? null,
        multiple: !!cred.multiple,
        by: cred.by ?? null,
        connections: (cred.connections ?? []).map(({ owner, name, saved }) => ({ owner, name, saved })),
        key: cred.key,
        type: cred.type,
        defaultName: panel.setup.credential.defaultName,
        help: panel.setup.credential.help,
        fields: panel.setup.credential.fields,
        values: await editableValues(cred),
        // The other integrations that use the same connection: a change is for them too
        usedBy: Object.values(panels).filter((p) => p !== panel && p.setup?.credential.key === cred.key).map((p) => p.title),
        existing: cred.existing.map(({ id, name }) => ({ id, name })),
      },
      link: panel.setup.link ?? null,
      lookup: panel.setup.lookup ?? null,
      lookupHelp: panel.setup.lookupHelp ?? null,
    };
  }

  /** What the sync reads from a config: the same text means that a save needs no new sync. */
  const fetchText = (config) => {
    try {
      const prepared = prepare(config);
      const { message: _message, schedule: _schedule, timezone: _timezone, ...fetched } = publicConfig(prepared);
      const { teams: _teams, ...credentials } = prepared.credentials ?? {};
      return JSON.stringify({ fetched, credentials });
    } catch { return null; }
  };

  /** Syncs when the saved change changes what is fetched. The limits of a widget are only in the board, so no sync. */
  async function syncIfChanged(before, after, force = false) {
    const next = fetchText(after);
    if (!force && next !== null && before && fetchText(before) === next) return null;
    try {
      const run = await engine.refresh(userId());
      return run.ok ? { ok: true } : { ok: false, error: run.error };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  /**
   * Saves a widget (a new one, or the one with this id). The body: { kind, title, settings, shared, credential }.
   * shared: the fields of the integration (the site, your login). credential is { mode: 'keep', input? } (input: new
   * values of editable fields, the saved token stays), { mode: 'existing', id }
   * or { mode: 'new', name, input }: `input` holds the token fields and goes only to the sync service.
   */
  async function saveWidget(body = {}, id = null) {
    const before = await readConfig();
    const config = await startConfig();
    const old = id ? config.page.widgets.find((w) => w.id === id) : null;
    if (id && !old) throw fail(404, 'This widget does not exist any more.');
    const def = kindOf(old?.kind ?? body.kind);
    const panel = panelOf(def.integration);
    const { setup } = panel;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined;
    // The tab: a given one must exist; an edit keeps the tab of the widget, a new widget goes to the first tab
    if (body.tab !== undefined && !config.page.tabs.some((t) => t.id === body.tab)) throw fail(400, 'This tab does not exist any more.');
    const tab = body.tab ?? old?.tab ?? config.page.tabs[0].id;
    const widget = withDefaults({ id: old?.id ?? newWidgetId(), kind: def.kind, tab, ...(title ? { title } : {}), settings: body.settings ?? {} });
    const shared = body.shared ?? {};
    const problems = widgetProblems(widget);
    config[def.integration] ??= {};
    for (const key of def.shared) {
      if (!isEmpty(shared[key])) setPath(config[def.integration], key, shared[key]);
      const f = setup.fields.find((x) => x.key === key);
      problems.push(...fieldProblems(f, getPath(config[def.integration], key)));
    }
    if (problems.length) throw fail(400, problems.join('\n'));

    const hooks = await loadHooks(def.integration);
    const credential = body.credential ?? { mode: 'keep' };
    const key = setup.credential.key;
    const type = panel.credentials[key];
    config.credentials ??= {};
    let credentialChanged = false;
    // The zone of the browser, for the schedule of the sync, when the user has not set one
    if (!config.timezone && body.timezone && validZone(body.timezone, null)) config.timezone = body.timezone;
    if (setup.credential.multiple) {
      // A list of connections (setConnection / removeConnection): the widget only needs one for each owner of its rows
      const owners = connectionsOf(config.credentials, key).map((c) => String(c.owner ?? '').toLowerCase());
      if (!owners.length) throw fail(400, `Connect ${def.tool} first.`);
      const rows = def.list ? widget.settings[def.list] ?? [] : [];
      const unknown = [...new Set(rows.map((r) => r[setup.credential.by]).filter((o) => !owners.includes(String(o ?? '').toLowerCase())))];
      if (unknown.length) throw fail(400, `No ${def.tool} connection for ${unknown.join(', ')}. Add one in the Connection section.`);
    } else if (credential.mode === 'existing') {
      const found = await ownCredential(credential.id, key, type);
      config.credentials[key] = { name: found.name, id: found.id };
    } else if (credential.mode === 'new') {
      const input = credential.input ?? {};
      const missing = setup.credential.fields.filter((f) => !String(input[f.key] ?? '').trim());
      if (missing.length) throw fail(400, missing.map((f) => `${f.label}: an answer is necessary.`).join('\n'));
      let data;
      try { data = hooks.credentialData(input, config[def.integration]); } catch (e) { throw fail(400, e.message); }
      const cname = String(credential.name ?? '').trim() || setup.credential.defaultName;
      config.credentials[key] = await engine.saveCredential(userId(), { key, type, name: cname, data });
    } else if (Object.keys(credential.input ?? {}).length) {
      const input = Object.fromEntries(Object.entries(credential.input).map(([k, v]) => [k, String(v ?? '').trim()]));
      const missing = setup.credential.fields.filter((f) => f.key in input && !input[f.key]);
      if (missing.length) throw fail(400, missing.map((f) => `${f.label}: an answer is necessary.`).join('\n'));
      const { current } = credentialState(panel, config, await engine.listCredentials(userId()));
      if (!current) throw fail(400, 'The connection is not saved yet. Type the token.');
      await engine.updateCredential(userId(), current.id, input);
      credentialChanged = true;
    }
    if (!config.credentials[key] || (Array.isArray(config.credentials[key]) && !config.credentials[key].length)) throw fail(400, `Connect ${def.tool} first.`);

    if (old) config.page.widgets = config.page.widgets.map((w) => (w.id === old.id ? widget : w));
    else config.page.widgets.push(widget);
    const next = prepare(config);
    if (hooks.normalize) next[def.integration] = hooks.normalize(next[def.integration]);
    await writeConfig(next);
    return { ok: true, widget: widgetOut(widget), sync: await syncIfChanged(before, next, credentialChanged) };
  }

  /** Removes a widget. The data stays in the database: another widget can show it again. */
  async function deleteWidget(id) {
    const before = await readConfig();
    const config = await startConfig();
    if (!config.page.widgets.some((w) => w.id === id)) throw fail(404, 'This widget does not exist any more.');
    config.page.widgets = config.page.widgets.filter((w) => w.id !== id);
    const next = prepare(config);
    await writeConfig(next);
    return { ok: true, sync: await syncIfChanged(before, next) };
  }

  // ---- The tabs: one tab is one project. They save at once, like the widgets. -----------------------------------------
  /** GET /api/tabs: the tabs in their order, with the number of their widgets. */
  async function listTabs() {
    const config = await startConfig();
    return { tabs: config.page.tabs.map((t) => ({ ...t, widgets: config.page.widgets.filter((w) => w.tab === t.id).length })) };
  }
  /** Saves a change of the tabs. `change` edits config.page; the config is checked and written like a widget save. */
  async function saveTabs(change) {
    const config = await startConfig();
    const out = change(config.page);
    await writeConfig(prepare(config));
    return out;
  }
  const tabById = (page, id) => page.tabs.find((t) => t.id === id) ?? (() => { throw fail(404, 'This tab does not exist any more.'); })();
  const checkName = (name, page, exceptId) => {
    const problem = tabNameProblem(name, page.tabs, exceptId);
    if (problem) throw fail(400, problem);
    return name.trim();
  };

  /** POST /api/tabs: { name } adds a tab at the end. */
  const addTab = async (body = {}) => ({ ok: true, tab: await saveTabs((page) => {
    const tab = { id: newTabId(), name: checkName(body.name, page) };
    page.tabs.push(tab);
    return tab;
  }) });
  /** PUT /api/tabs/<id>: { name } renames a tab. */
  const renameTab = async (id, body = {}) => ({ ok: true, tab: await saveTabs((page) => {
    const tab = tabById(page, id);
    tab.name = checkName(body.name, page, id);
    return { ...tab };
  }) });
  /** PUT /api/tabs/order: { ids } sets the order. The ids must be all the tabs, each one time. */
  const orderTabs = async (body = {}) => ({ ok: true, tabs: await saveTabs((page) => {
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length !== page.tabs.length || new Set(ids).size !== ids.length || !ids.every((x) => page.tabs.some((t) => t.id === x))) {
      throw fail(400, 'The order must have each tab one time.');
    }
    page.tabs = ids.map((x) => tabById(page, x));
    return page.tabs.map((t) => ({ ...t }));
  }) });
  /** DELETE /api/tabs/<id>: removes the tab and its widgets (the data stays in the database). The last tab stays. */
  async function deleteTab(id) {
    const before = await readConfig();
    const config = await startConfig();
    tabById(config.page, id);
    if (config.page.tabs.length === 1) throw fail(400, 'The last tab cannot be deleted. Rename it, or add another tab first.');
    config.page.tabs = config.page.tabs.filter((t) => t.id !== id);
    config.page.widgets = config.page.widgets.filter((w) => w.tab !== id);
    const next = prepare(config);
    await writeConfig(next);
    return { ok: true, sync: await syncIfChanged(before, next) };
  }

  /** Fills fields from an address that the user copied from the service (the integration's fromLink()). Saves nothing. */
  async function fromLink({ kind, link }) {
    const def = kindOf(kind);
    const panel = panelOf(def.integration);
    const hooks = await loadHooks(def.integration);
    const hint = `Use an address like ${panel.setup.link?.placeholder}`;
    let found = null;
    try { found = hooks.fromLink?.(String(link ?? '').trim()) ?? null; } catch { throw fail(400, `This is not a web address. ${hint}`); }
    if (!found) throw fail(400, `This address has nothing for this integration. ${hint}`);
    return { message: found.message ?? '', values: found.values ?? {}, row: found.row ?? null };
  }

  /**
   * Checks a token and loads lists for the panel (repos, queues, ...) with the integration's lookup(). Saves nothing.
   * saved: true uses the saved connection: the sync service makes the calls with its token, and no token is typed.
   */
  async function lookup({ kind, values = {}, input = {}, saved = false, owner = null }) {
    const def = kindOf(kind);
    const panel = panelOf(def.integration);
    const hooks = await loadHooks(def.integration);
    if (!hooks.lookup) throw fail(400, 'This integration has no lists to load.');
    // The call with a saved connection. opts.all returns every item of an answer that is a list (the default: the first).
    const viaSync = (ref, changes) => async (url, _auth, opts = {}) => {
      const answers = await engine.callWithCredential(userId(), { id: ref.id, url, changes });
      const [answer] = answers;
      // A text answer (in data), for example a sign-in page: the service did not accept the connection
      if (answer && typeof answer.data === 'string' && Object.keys(answer).length === 1) throw new Error('the service answered with a web page, not with data. Check the connection in the Setup panel');
      return opts.all ? answers : answer;
    };
    const run = (extra) => hooks.lookup({ kind, values, input, saved: !!saved, ...extra });
    try {
      if (saved && panel.setup.credential.multiple) {
        // One lookup for each connection (or the one of `owner`): the lists are put together
        const cred = credentialState(panel, await readConfig(), await credentialsOrNull());
        const mine = cred.connections.filter((c) => c.saved && (!owner || c.owner === owner));
        if (!mine.length) throw fail(400, `The connection is not saved yet. Add one in the Connection section.`);
        const out = { message: [], options: {}, items: [], values: {} };
        for (const c of mine) {
          const one = await run({ http: viaSync(c), owner: c.owner }).catch((e) => ({ message: `${c.owner}: ${e.message}`, items: [] }));
          if (one.message) out.message.push(one.message);
          out.items.push(...(one.items ?? []));
          Object.assign(out.values, one.values ?? {});
        }
        return { ...out, message: out.message.join('\n') };
      }
      let call = httpGet;
      if (saved) {
        const cred = credentialState(panel, await readConfig(), await credentialsOrNull());
        if (!cred.current) throw fail(400, 'The connection is not saved yet. Type the token.');
        call = viaSync(cred.current, Object.keys(input).length ? input : undefined);
      }
      const { message = '', options = {}, items = [], values: found = {} } = await run({ http: call });
      return { message, options, items, values: found };
    } catch (e) {
      throw e.status ? e : fail(400, e.message);
    }
  }

  // ---- The connections of an integration with more than one (a credential with "multiple": true in panel.json) ----
  const multiplePanel = (name) => {
    const panel = panelOf(name);
    if (!panel.setup.credential.multiple) throw fail(400, `${panel.title} has one connection only.`);
    return panel;
  };
  const connectionsOut = (panel, config, all) => {
    const state = credentialState(panel, config, all);
    return { by: state.by, connections: state.connections.map(({ owner, name, saved }) => ({ owner, name, saved })), existing: state.existing.map(({ id, name }) => ({ id, name })) };
  };
  /** GET /api/connections/<integration>: the connections (owner and name, never a token). */
  async function listConnections(name) {
    return connectionsOut(multiplePanel(name), await readConfig(), await credentialsOrNull());
  }
  /**
   * POST /api/connections/<integration>: adds a connection { owner, name?, mode: 'new' | 'existing', id?, input }. A new one
   * is made from `input` (the token goes only to the sync service). The same owner again replaces the connection.
   */
  async function setConnection(name, body = {}) {
    const panel = multiplePanel(name);
    const { setup } = panel;
    const owner = String(body.owner ?? '').trim();
    if (!/^[\w.-]+$/.test(owner)) throw fail(400, `${setup.credential.by === 'owner' ? 'Owner' : 'Name'}: type the user or organization name, for example octo-org.`);
    const before = await readConfig();
    const config = await startConfig();
    config.credentials ??= {};
    const key = setup.credential.key;
    const type = panel.credentials[key];
    let ref;
    if (body.mode === 'existing') {
      const found = await ownCredential(body.id, key, type);
      ref = { name: found.name, id: found.id };
    } else {
      const input = body.input ?? {};
      const missing = setup.credential.fields.filter((f) => !String(input[f.key] ?? '').trim());
      if (missing.length) throw fail(400, missing.map((f) => `${f.label}: an answer is necessary.`).join('\n'));
      const hooks = await loadHooks(name);
      let data;
      try { data = hooks.credentialData(input, { ...example[name], ...config[name] }); } catch (e) { throw fail(400, e.message); }
      const cname = String(body.name ?? '').trim() || `${setup.credential.defaultName} · ${owner}`;
      ref = await engine.saveCredential(userId(), { key, type, name: cname, owner, data });
    }
    config.credentials[key] = [...connectionsOf(config.credentials, key).filter((c) => c.owner?.toLowerCase() !== owner.toLowerCase()), { owner, ...ref }];
    const next = prepare(config);
    await writeConfig(next);
    return { ok: true, ...connectionsOut(panel, next, await credentialsOrNull()), sync: await syncIfChanged(before, next) };
  }
  /** DELETE /api/connections/<integration>/<owner>: removes it from the config and deletes its saved token. */
  async function removeConnection(name, owner) {
    const panel = multiplePanel(name);
    const key = panel.setup.credential.key;
    const before = await readConfig();
    const config = await startConfig();
    const list = connectionsOf(config.credentials, key);
    const gone = list.find((c) => c.owner === owner);
    if (!gone) throw fail(404, 'This connection does not exist any more.');
    config.credentials[key] = list.filter((c) => c !== gone);
    const next = prepare(config);
    await writeConfig(next);
    // The token is of no use now. A connection from before the sync service has no saved token.
    if (gone.id && !connectionsOf(next.credentials, key).some((c) => c.id === gone.id)) await engine.deleteCredential(userId(), gone.id).catch(() => {});
    return { ok: true, ...connectionsOut(panel, next, await credentialsOrNull()), sync: await syncIfChanged(before, next) };
  }

  // ---- The morning message to Microsoft Teams (scripts/sync/message.js) ----
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  /** What the page shows: never the webhook address, only if there is one. */
  function messageState(config, all) {
    const m = config?.message ?? {};
    const ref = config?.credentials?.teams;
    const credential = !!ref && (!all || all.some((c) => c.key === 'teams' && (typeof ref === 'string' ? c.name === ref : c.id === ref.id)));
    return { enabled: !!m.enabled, time: m.time || '08:00', skipDates: m.skipDates ?? [], hasWebhook: credential && !!m.webhookUrl, syncFirst: !!m.syncFirst, skipSyncMinutes: Number(m.skipSyncMinutes) || 0 };
  }
  /**
   * Saves the message settings. `webhook` is the address that the Teams workflow shows, typed now or empty to keep the
   * saved one. Its signature (the query value `sig`) is the secret: it goes to the sync service. The rest of the
   * address goes into the config.
   */
  async function saveMessage({ enabled, time, skipDates, webhook, syncFirst, skipSyncMinutes }) {
    const config = await startConfig();
    config.credentials ??= {};
    const dates = [...new Set((Array.isArray(skipDates) ? skipDates : []).map((d) => String(d).trim()).filter(Boolean))].sort();
    const wrong = dates.find((d) => !DATE.test(d) || Number.isNaN(Date.parse(d)));
    if (wrong) throw fail(400, `Days without a message: "${wrong}" is not a date like 2026-12-24.`);
    if (!messageCron(time)) throw fail(400, 'Time: type a time like 08:00.');
    // 0: always fetch before the message. More: no fetch when the newest data is younger than this.
    const minutes = Number(skipSyncMinutes ?? 0);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) throw fail(400, 'Skip the sync: type a whole number of minutes from 1 to 1440.');
    const next = { ...config.message, enabled: !!enabled, time, skipDates: dates, dashboardUrl: settings().dashboard, syncFirst: !!syncFirst, skipSyncMinutes: minutes };
    const typed = String(webhook ?? '').trim();
    if (typed) {
      let url;
      try { url = new URL(typed); } catch { throw fail(400, 'Webhook address: this is not a web address. Copy the address that the Teams workflow shows after you save it.'); }
      const sig = url.searchParams.get('sig');
      if (url.protocol !== 'https:' || !sig) throw fail(400, 'Webhook address: copy the whole address from the Teams workflow. It starts with https:// and ends with a long "sig=…" part.');
      url.searchParams.delete('sig');
      config.credentials.teams = await engine.saveCredential(userId(), { key: 'teams', type: 'httpQueryAuth', name: 'Teams webhook', data: { name: 'sig', value: sig } })
        .catch((e) => { throw fail(502, `The webhook was not saved: ${e.message}`); });
      next.webhookUrl = url.toString();
    }
    if (next.enabled && !(next.webhookUrl && config.credentials.teams)) throw fail(400, 'Webhook address: paste the address of your Teams workflow first.');
    config.message = next;
    await writeConfig(config);
    return { ok: true, message: messageState(config, null) };
  }
  /**
   * Saves how often the sync fetches the data of all panels: a cron expression of 5 parts, or 'manual' (no schedule: only
   * the Refresh button of the dashboard, and the sync before the morning message).
   */
  async function saveSchedule({ schedule }) {
    const value = String(schedule ?? '').trim().replace(/\s+/g, ' ');
    const parts = value.split(' ');
    if (value !== MANUAL && !(parts.length === 5 && parts.every((x) => /^[\d*/,\-]+$/.test(x)))) {
      throw fail(400, 'Custom: type a cron expression of 5 parts (minute, hour, day, month, day of the week), for example "*/20 7-18 * * 1-5".');
    }
    const config = await startConfig();
    config.schedule = value;
    await writeConfig(config);
    return { ok: true, schedule: value };
  }
  /** "Send a test message": the sync service sends the message once, with the data as it is. */
  async function sendMessage() {
    const config = await readConfig();
    if (!config?.message?.enabled) throw fail(400, 'Turn the morning message on and save it first.');
    const out = await engine.sendMessage(userId()).catch((e) => { throw fail(502, e.message); });
    if (!out.ok) throw fail(502, `The message was not sent (${out.error}). ${/sig|signature|401|403|Unauthorized/i.test(out.error ?? '') ? 'Teams did not accept the webhook address: paste it again.' : ''}`.trim());
    return { ok: true };
  }

  // ---- The board settings: the morning message and the schedule ---------------------------------------------------
  const scheduleOf = (config) => (config ? migrate(config).schedule : example.schedule) ?? HOURLY;
  async function boardSettings() {
    const config = await readConfig();
    const all = await credentialsOrNull();
    const schedule = scheduleOf(config);
    return { message: messageState(config, all), schedule, cron: syncCron(userId(), schedule), timezone: config?.timezone ?? null, dashboard: settings().dashboard };
  }
  /** POST /api/settings: { message?, schedule?, timezone? }. */
  async function saveBoardSettings({ message, schedule, timezone } = {}) {
    if (timezone !== undefined && !validZone(timezone, null)) throw fail(400, 'Time zone: type a name like Europe/Prague.');
    const before = await readConfig();
    let out = {};
    if (message !== undefined) out = await saveMessage(message);
    if (schedule !== undefined) out = { ...out, ...(await saveSchedule({ schedule })) };
    if (timezone !== undefined) await writeConfig({ ...(await startConfig()), timezone });
    const after = await readConfig();
    const saved = scheduleOf(after);
    return { ...out, ok: true, message: messageState(after, null), schedule: saved, cron: syncCron(userId(), saved), timezone: after?.timezone ?? null, sync: after ? await syncIfChanged(before, after) : null };
  }

  const routes = {
    'GET /api/ping': () => ({ ok: true }),
    'GET /api/widgets': listWidgets,
    'POST /api/widgets': (body) => saveWidget(body),
    'GET /api/tabs': listTabs,
    'POST /api/tabs': addTab,
    'PUT /api/tabs/order': orderTabs,
    'GET /api/kinds': listKinds,
    'POST /api/link': fromLink,
    'POST /api/lookup': lookup,
    'GET /api/settings': boardSettings,
    'POST /api/settings': saveBoardSettings,
    'POST /api/message/send': sendMessage,
  };
  /** The routes with a part of the path in them: /api/widgets/<id> and /api/kinds/<kind>. */
  const patterns = [
    ['PUT', /^\/api\/widgets\/([\w-]+)$/, (m, body) => saveWidget(body, m[1])],
    ['DELETE', /^\/api\/widgets\/([\w-]+)$/, (m) => deleteWidget(m[1])],
    ['PUT', /^\/api\/tabs\/([\w-]+)$/, (m, body) => renameTab(m[1], body)],
    ['DELETE', /^\/api\/tabs\/([\w-]+)$/, (m) => deleteTab(m[1])],
    ['GET', /^\/api\/kinds\/([\w-]+)$/, (m) => kindDetail(m[1])],
    ['GET', /^\/api\/connections\/([\w-]+)$/, (m) => listConnections(m[1])],
    ['POST', /^\/api\/connections\/([\w-]+)$/, (m, body) => setConnection(m[1], body)],
    ['DELETE', /^\/api\/connections\/([\w-]+)\/([\w.-]+)$/, (m) => removeConnection(m[1], m[2])],
  ];
  const findRoute = (method, pathname) => {
    if (routes[`${method} ${pathname}`]) return routes[`${method} ${pathname}`];
    for (const [m, re, fn] of patterns) {
      const hit = m === method && re.exec(pathname);
      if (hit) return (body) => fn(hit, body);
    }
    return null;
  };

  /** The request handler of the server. */
  function handler() {
    return async (req, res) => {
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        res.end(JSON.stringify(body));
      };
      try {
        const url = new URL(req.url, 'http://localhost');
        // Only this computer. The Host check stops a web page that points its own name at 127.0.0.1.
        const port = req.socket.localPort;
        const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
        if (!hosts.includes(req.headers.host)) return send(403, { error: 'Wrong host.' });
        // The token is a secret of the board server and this service. A browser cannot send it to this server.
        if (req.headers['x-setup-token'] !== token) return send(403, { error: 'Wrong token.' });
        if (req.headers.origin && !hosts.map((x) => `http://${x}`).includes(req.headers.origin)) return send(403, { error: 'Wrong origin.' });
        // The user: only the board server sends the header, and only after the token check above. Without it, the request is refused.
        const user = req.headers['x-user-id'];
        if (typeof user !== 'string' || !USER_ID.test(user)) return send(400, { error: 'The header X-User-Id is missing or wrong.' });
        const route = findRoute(req.method, url.pathname);
        if (!route) return send(404, { error: 'Not found.' });
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 2e6) throw fail(413, 'The request is too large.'); }
        let parsed = {};
        try { parsed = body ? JSON.parse(body) : {}; } catch { throw fail(400, 'The request is not JSON.'); }
        send(200, await scope.run({ userId: user, store: storeFor(user) }, () => route(parsed)));
      } catch (e) {
        // e.message can hold an answer of the sync service, never a token: tokens are only in request bodies
        send(e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.message });
      }
    };
  }

  return { token, routes, findRoute, handler };
}

/**
 * Starts the setup service on a free port of this computer, in this process (`npm run board` without Docker). Resolves with
 * { server, url, token }: the board server uses them as SETUP_INTERNAL_URL and SETUP_TOKEN.
 */
export function startSetupApi({ env = process.env, port = 0, host = '127.0.0.1', ...options } = {}) {
  return new Promise((resolve, reject) => {
    const app = createSetupApp({ ...options, env });
    const server = http.createServer(app.handler());
    server.on('error', reject);
    server.listen(port, host, () => resolve({ server, url: `http://localhost:${server.address().port}`, token: app.token }));
  });
}

/**
 * The always-on service: `node scripts/setup-ui.mjs --serve` (the service `setup` of docker-compose.yml).
 * It listens on SETUP_PORT. In a container it must listen on all addresses. docker-compose.yml publishes no port.
 */
export async function serveSetupUi({ port = Number(process.env.SETUP_PORT || 5680), host = process.env.SETUP_HOST || '127.0.0.1', log = console.log } = {}) {
  const configFile = join(ROOT, 'config.json');
  const stores = await connectStore(process.env, { mirrorFile: configFile });
  // The one-time import of the config.json of before (only when the user `local` has no config in the database yet)
  await stores.storeFor(LOCAL_USER).importLocal({ configFile }).then((done) => { if (done.config) log('config.json was imported into the database.'); }, (e) => log(`config.json was not imported: ${e.message}`));
  const app = createSetupApp({ store: stores.storeFor(LOCAL_USER), storeFor: stores.storeFor });
  if (!process.env.SETUP_TOKEN) log('SETUP_TOKEN is not set in .env: the setup service refuses every request. Run `npm run setup`.');
  const server = http.createServer(app.handler());
  server.listen(port, host, () => log(`The setup service (an API for the board): port ${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--serve')) serveSetupUi();
