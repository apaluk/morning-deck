// The setup page: a small server on this computer (127.0.0.1 only) and one HTML page (scripts/setup-ui.html).
// It runs in two ways:
// - Always on: the service `setup` of docker-compose.yml runs `node scripts/setup-ui.mjs --serve` at a fixed address
//   (SETUP_PORT, default 5680). The Setup button of the Grafana dashboard opens it. It has no token (see handler).
// - For one run: `npm run setup` without Docker starts it on a free port, with a token in the link (startSetupUi).
//
// The page turns panels on and off, sets their settings and deploys the workflow. It also puts the dashboard into
// Grafana and keeps the layout of the user (scripts/grafana-sync.mjs).
// - The fields of a panel are in panels/<name>/panel.json → setup. Optional functions in panels/<name>/setup.mjs:
//   credentialData(input, values), lookup({ values, input, http }) and normalize(config).
// - Tokens and keys go from the form to this server and straight into an n8n credential. They are not saved in a
//   file, not logged and never sent back to the page.
// - Every /api request needs the header X-Setup-Token, and the Host must be this server.
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildWorkflow, messageCron, MANUAL, MESSAGE_NODES, PANELS } from './build.mjs';
import { ROOT, ENV_FILE, n8nApi, readDotEnv, writeDotEnv, listCredentials, createCredential, deployWorkflow } from './n8n.mjs';
import { basicGet } from './http.mjs';
import { openUrl } from './preflight.mjs';
import { DASHBOARD_FILE, LIVE_FILE, writeLiveDashboard } from './grafana.mjs';
import { boardFile, grafanaApi, syncDashboard } from './grafana-sync.mjs';
import { watchFile } from 'node:fs';
import { fileURLToPath } from 'node:url';

const getPath = (o, path) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);
function setPath(o, path, value) {
  const keys = path.split('.');
  let t = o;
  for (const k of keys.slice(0, -1)) t = t[k] = t[k] && typeof t[k] === 'object' && !Array.isArray(t[k]) ? { ...t[k] } : {};
  if (value === undefined) delete t[keys.at(-1)];
  else t[keys.at(-1)] = value;
}
const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Problems of one value for its field of panel.json → setup.fields (also used for the columns of `rows`). */
export function fieldProblems(field, value, label = field.label) {
  if (isEmpty(value)) return field.required === false || field.type === 'bool' ? [] : [`${label}: an answer is necessary.`];
  switch (field.type ?? 'text') {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? [] : [`${label}: type a number.`];
    case 'bool':
      return typeof value === 'boolean' ? [] : [`${label}: must be on or off.`];
    case 'list':
      return Array.isArray(value) && value.every((v) => typeof v === 'string') ? [] : [`${label}: must be a list.`];
    case 'json':
      return typeof value === 'object' ? [] : [`${label}: must be JSON.`];
    case 'select':
      return field.options.some((o) => o.value === value) ? [] : [`${label}: select one of the options.`];
    case 'rows':
      if (!Array.isArray(value)) return [`${label}: must be a list.`];
      return value.flatMap((row, i) => field.columns.flatMap((c) => fieldProblems(c, row?.[c.key], `${label}, row ${i + 1}, ${c.label}`)));
    default:
      if (typeof value !== 'string') return [`${label}: must be text.`];
      return field.pattern && !new RegExp(field.pattern).test(value) ? [`${label}: ${field.patternHelp ?? 'this is not the right form.'}`] : [];
  }
}

export function createSetupApp({
  configFile = join(ROOT, 'config.json'),
  envFile = ENV_FILE,
  exampleFile = join(ROOT, 'config.example.json'),
  env = process.env,
  makeApi = n8nApi,
  fetchImpl = (...a) => fetch(...a),
  httpGet = basicGet,
  panels = PANELS,
  wait = 1000, // between two tries of the first refresh
  dashboardFile, // the source of the Grafana dashboard; default: the live board, else all panels (boardFile)
  mode = 'token', // 'open': the always-on page, without a token
  loadHooks = (name) => import(pathToFileURL(join(ROOT, 'panels', name, 'setup.mjs')).href),
  // the Grafana board follows the panels that are on (only for the real config.json, not in tests)
  writeBoard = configFile === join(ROOT, 'config.json') ? writeLiveDashboard : () => {},
} = {}) {
  const token = randomBytes(24).toString('hex');
  const example = JSON.parse(readFileSync(exampleFile, 'utf8'));
  let backedUp = false;

  const settings = () => {
    const e = { ...readDotEnv(envFile), ...env };
    const url = (e.N8N_URL || 'http://localhost:5678').replace(/\/$/, '');
    const dashboard = `http://localhost:${e.GRAFANA_PORT || '3000'}`;
    // url and dashboard are the addresses for the browser. In Docker, this server reaches n8n and Grafana at other
    // addresses (N8N_INTERNAL_URL and GRAFANA_INTERNAL_URL, set in docker-compose.yml). An n8n that is not on this
    // computer has the same address from everywhere.
    const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
    return {
      url, inner: ((local && e.N8N_INTERNAL_URL) || url).replace(/\/$/, ''), apiKey: e.N8N_API_KEY || '', workflowId: e.N8N_WORKFLOW_ID || '',
      dashboard, grafanaInner: (e.GRAFANA_INTERNAL_URL || dashboard).replace(/\/$/, ''), grafanaPassword: e.GRAFANA_ADMIN_PASSWORD || '',
      setupUrl: `http://localhost:${e.SETUP_PORT || '5680'}`,
    };
  };
  const api = () => { const s = settings(); return makeApi({ ...s, url: s.inner }); };
  const readConfig = () => (existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : null);
  const startConfig = () => readConfig() ?? { n8n: example.n8n, credentials: {}, page: { ...example.page, panels: [] } };
  function writeConfig(config) {
    // The config from before this run stays as config.json.bak
    if (!backedUp && existsSync(configFile)) copyFileSync(configFile, configFile + '.bak');
    backedUp = true;
    writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
    writeBoard(config);
  }
  const enabledOf = (config) => (config?.page?.panels ?? (config ? Object.keys(panels) : [])).filter((p) => panels[p]);
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const panelOf = (name) => panels[name]?.setup ? panels[name] : (() => { throw fail(404, `Unknown panel "${name}".`); })();

  /** The credential of a panel: its config key and n8n type, the one in config.json and the ones that exist in n8n. */
  function credentialState(panel, config, all) {
    const key = panel.setup.credential.key;
    const type = panel.credentials[key];
    const ref = config?.credentials?.[key] ?? null;
    const existing = (all ?? []).filter((c) => c.type === type);
    const current = !ref ? null : existing.find((c) => (typeof ref === 'string' ? c.name === ref : c.id === ref.id)) ?? null;
    // When n8n cannot be asked, trust the config
    return { key, type, existing, current, set: all ? !!current : !!ref };
  }
  function panelProblems(panel, name, config, all) {
    const problems = panel.setup.fields.flatMap((f) => fieldProblems(f, getPath(config?.[name], f.key)));
    if (!credentialState(panel, config, all).set) problems.unshift('No n8n credential yet.');
    return problems;
  }

  /**
   * Other workflows in n8n that have a webhook under the same address (<path>/refresh, <path>/action). n8n activates only one workflow for an address,
   * so a second one fails with HTTP 409 "There is a conflict with one of the webhooks".
   */
  async function sameAddress(path, exceptId) {
    const found = [];
    let cursor = '';
    do {
      const page = await api()('GET', `/workflows?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const w of page.data ?? []) {
        const uses = (w.nodes ?? []).some((n) => n.type === 'n8n-nodes-base.webhook' && (n.parameters?.path === path || String(n.parameters?.path ?? '').startsWith(`${path}/`)));
        if (uses && w.id !== exceptId) found.push({ id: w.id, name: w.name, active: !!w.active });
      }
      cursor = page.nextCursor ?? '';
    } while (cursor);
    return found;
  }
  const conflictText = (list, path) => `${list.length === 1 ? `The workflow "${list[0].name}" (${list[0].id})` : `${list.length} workflows`} in n8n already ${list.length === 1 ? 'uses' : 'use'} the webhook address /webhook/${path}. `
    + 'n8n can publish only one workflow for an address.';

  async function state() {
    const s = settings();
    const config = readConfig();
    const n8nOk = await fetchImpl(`${s.inner}/healthz`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
    let all = null;
    let workflow = null;
    let others = [];
    if (n8nOk && s.apiKey) {
      all = await listCredentials(api()).catch(() => null);
      if (all && s.workflowId) workflow = await api()('GET', `/workflows/${s.workflowId}`).then((w) => ({ id: w.id, name: w.name }), () => null);
      if (all) others = await sameAddress((config ?? example).n8n.webhookPath, workflow?.id).catch(() => []);
    }
    const enabled = enabledOf(config);
    const names = [...enabled, ...Object.keys(panels).filter((p) => !enabled.includes(p))];
    return {
      mode,
      sync: await syncGrafana(),
      message: messageState(config, all),
      // how often n8n fetches the data: a cron expression, or 'manual'
      schedule: (config ?? example).n8n.schedule,
      n8n: { url: s.url, ok: n8nOk, keyOk: !!all, workflow, others, dashboard: s.dashboard },
      // the Grafana login: the password itself comes only on a click (POST /api/grafana-password)
      grafana: { url: s.dashboard, user: 'admin', hasPassword: !!s.grafanaPassword },
      database: !!config?.credentials?.postgres,
      // which settings file this run uses, and which panels have settings in it
      config: { file: configFile, exists: !!config, panels: Object.keys(panels).filter((p) => config?.[p]).map((p) => panels[p].title) },
      panels: names.map((name) => {
        const panel = panels[name];
        const cred = panel.setup ? credentialState(panel, config, all) : null;
        return {
          name,
          title: panel.title,
          enabled: enabled.includes(name),
          setup: panel.setup ?? null,
          values: panel.setup ? Object.fromEntries(panel.setup.fields.map((f) => [f.key, getPath(config?.[name], f.key) ?? f.default ?? null])) : {},
          placeholders: panel.setup ? Object.fromEntries(panel.setup.fields.map((f) => [f.key, getPath(example[name], f.key) ?? null])) : {},
          credential: cred && { key: cred.key, type: cred.type, current: cred.current?.id ?? null, existing: cred.existing.map(({ id, name: n }) => ({ id, name: n })) },
          problems: panel.setup ? panelProblems(panel, name, config, all) : ['This panel has no setup fields. Use `npm run setup:cli`.'],
        };
      }),
    };
  }

  /** Saves the n8n API key in .env when n8n accepts it. */
  async function saveApiKey({ key }) {
    const s = settings();
    await makeApi({ url: s.inner, apiKey: String(key ?? '').trim() })('GET', '/workflows?limit=1')
      .catch(() => { throw fail(400, 'n8n does not accept this key. Copy all of it again. It is a long text that starts with "ey".'); });
    writeDotEnv({ N8N_API_KEY: String(key).trim() }, envFile);
    return { ok: true };
  }

  /** Deploys go into this workflow from now on (N8N_WORKFLOW_ID in .env). */
  async function useWorkflow({ id }) {
    const w = await api()('GET', `/workflows/${encodeURIComponent(String(id))}`).catch(() => { throw fail(400, 'This workflow does not exist in n8n any more.'); });
    writeDotEnv({ N8N_WORKFLOW_ID: w.id }, envFile);
    return { ok: true };
  }

  /**
   * Reads the settings back from a workflow that an earlier deploy made, for a folder that has no config.json (or not
   * all panels in it). The build writes the config (without credentials) into the Code nodes, and each node names its
   * n8n credential. Only missing parts are added: values that are in config.json stay.
   */
  async function importWorkflow({ id }) {
    const w = await api()('GET', `/workflows/${encodeURIComponent(String(id))}`).catch(() => { throw fail(400, 'This workflow does not exist in n8n any more.'); });
    const nodes = w.nodes ?? [];
    let found = null;
    for (const n of nodes) {
      const m = /const CONFIG = (\{[\s\S]*?\n\});/.exec(n.parameters?.jsCode ?? '');
      if (m) { try { found = JSON.parse(m[1]); break; } catch { /* not the config */ } }
    }
    if (!found?.n8n || !found.page) throw fail(400, 'This workflow has no Morning Deck settings in it.');
    const config = readConfig() ?? {};
    const added = [];
    for (const key of ['n8n', 'page', 'message', ...Object.keys(panels)]) {
      if (config[key] !== undefined || found[key] === undefined) continue;
      config[key] = found[key];
      if (panels[key]) added.push(panels[key].title);
    }
    config.credentials ??= {};
    const credentialOf = (names, type) => nodes.find((n) => (!names || names.includes(n.name)) && n.credentials?.[type]?.id)?.credentials[type];
    const want = [['postgres', 'postgres', null], ['teams', 'httpQueryAuth', MESSAGE_NODES], ...Object.values(panels).flatMap((p) => Object.entries(p.credentials ?? {}).map(([key, type]) => [key, type, p.nodes]))];
    for (const [key, type, names] of want) {
      const c = credentialOf(names, type);
      if (c && !config.credentials[key]) config.credentials[key] = { name: c.name, id: c.id };
    }
    writeConfig(config);
    writeDotEnv({ N8N_WORKFLOW_ID: w.id }, envFile);
    return { ok: true, panels: added };
  }

  /** Fills fields from an address that the user copied from the service (the panel's fromLink()). Saves nothing. */
  async function fromLink({ panel: name, link }) {
    const panel = panelOf(name);
    const hooks = await loadHooks(name);
    const example = `Use an address like ${panel.setup.link?.placeholder}`;
    let found = null;
    try { found = hooks.fromLink?.(String(link ?? '').trim()) ?? null; } catch { throw fail(400, `This is not a web address. ${example}`); }
    if (!found) throw fail(400, `This address has nothing for this panel. ${example}`);
    return { message: found.message ?? '', values: found.values ?? {}, row: found.row ?? null };
  }

  /** Which panels are on, in the order of the page. A panel can be on only when its settings are complete. */
  async function savePanels({ panels: list }) {
    if (!Array.isArray(list) || list.some((p) => !panels[p]) || new Set(list).size !== list.length) throw fail(400, 'Unknown panel in the list.');
    const config = startConfig();
    const all = await listCredentials(api()).catch(() => null);
    for (const name of list) {
      const problems = panels[name].setup ? panelProblems(panels[name], name, config, all) : [];
      if (problems.length && !enabledOf(config).includes(name)) throw fail(400, `${panels[name].title}: save its settings first. ${problems[0]}`);
    }
    config.page = { ...example.page, ...config.page, panels: list };
    writeConfig(config);
    return { ok: true };
  }

  /**
   * Saves the settings of one panel. credential is { mode: 'keep' }, { mode: 'existing', id } or
   * { mode: 'new', name, input }: `input` holds the token fields and goes only to n8n.
   */
  async function savePanel({ panel: name, values = {}, credential = { mode: 'keep' } }) {
    const panel = panelOf(name);
    const { setup } = panel;
    const problems = setup.fields.flatMap((f) => fieldProblems(f, values[f.key]));
    if (problems.length) throw fail(400, problems.join('\n'));
    const hooks = await loadHooks(name);
    const config = startConfig();
    let section = structuredClone(config[name] ?? {});
    for (const f of setup.fields) setPath(section, f.key, isEmpty(values[f.key]) && f.type !== 'list' && f.type !== 'rows' ? undefined : values[f.key]);
    if (hooks.normalize) section = hooks.normalize(section);

    const key = setup.credential.key;
    const type = panel.credentials[key];
    config.credentials ??= {};
    if (credential.mode === 'existing') {
      const found = (await listCredentials(api())).find((c) => c.id === credential.id && c.type === type);
      if (!found) throw fail(400, 'This n8n credential does not exist any more. Select another one.');
      config.credentials[key] = { name: found.name, id: found.id };
    } else if (credential.mode === 'new') {
      const input = credential.input ?? {};
      const missing = setup.credential.fields.filter((f) => !String(input[f.key] ?? '').trim());
      if (missing.length) throw fail(400, missing.map((f) => `${f.label}: an answer is necessary.`).join('\n'));
      let data;
      try { data = hooks.credentialData(input, section); } catch (e) { throw fail(400, e.message); }
      const cname = String(credential.name ?? '').trim() || setup.credential.defaultName;
      config.credentials[key] = await createCredential(api(), { name: cname, type, data });
    }
    config[name] = section;
    config.page ??= { ...example.page, panels: [] };
    writeConfig(config);
    return { ok: true, credentialSet: !!config.credentials[key] };
  }

  /** Checks a token and loads lists for the form (repos, queues, …) with the panel's lookup(). Saves nothing. */
  async function lookup({ panel: name, values = {}, input = {} }) {
    panelOf(name);
    const hooks = await loadHooks(name);
    if (!hooks.lookup) throw fail(400, 'This panel has no lists to load.');
    try {
      const { message = '', options = {}, values: found = {} } = await hooks.lookup({ values, input, http: httpGet });
      return { message, options, values: found };
    } catch (e) {
      throw fail(400, e.message);
    }
  }

  /** Builds the workflow from config.json, writes it into n8n, publishes it and fetches the data once. */
  async function deploy() {
    const s = settings();
    const config = readConfig();
    if (!config) throw fail(400, 'There is no config.json yet. Save a panel first.');
    if (!config.credentials?.postgres) throw fail(400, 'The database is not set up. Run `npm run setup:cli` in the terminal.');
    const all = await listCredentials(api()).catch((e) => { throw fail(502, `n8n does not answer: ${e.message}`); });
    const open = enabledOf(config).flatMap((name) => (panels[name].setup ? panelProblems(panels[name], name, config, all).map((p) => `${panels[name].title}: ${p}`) : []));
    if (open.length) throw fail(400, open.join('\n'));
    let wf;
    try { wf = buildWorkflow(config); } catch (e) { throw fail(400, e.message); }
    let id = s.workflowId;
    if (id && !(await api()('GET', `/workflows/${id}`).catch((e) => (e.status === 404 ? null : Promise.reject(e))))) id = '';
    // Do not create a second workflow for the same address: n8n would refuse to publish it.
    const path = config.n8n.webhookPath;
    const others = (await sameAddress(path, id).catch(() => [])).filter((w) => w.active || !id);
    if (others.length) {
      throw fail(409, conflictText(others, path) + (id
        ? ' Open n8n and unpublish or delete the other workflow, then deploy again.'
        : ' Select "Use this workflow" at the top of this page, then deploy again.'));
    }
    try {
      id = await deployWorkflow(api(), wf, id);
    } catch (e) {
      if (e.status !== 409) throw e;
      throw fail(409, `n8n did not publish the workflow: another published workflow uses the address /webhook/${path}/refresh or /webhook/${path}/action. `
        + 'Open n8n → Overview, find the other workflow with the same webhooks, unpublish or delete it, and deploy again.');
    }
    writeDotEnv({ N8N_WORKFLOW_ID: id }, envFile);

    const refresh = `${s.inner}/webhook/${path}/refresh`;
    let note = 'The data was fetched. If a part failed, the brief of the dashboard says "No fresh data" with the cause.';
    try {
      // n8n registers the webhooks a moment after the publish. Until then, the refresh webhook answers 404.
      let res;
      for (let i = 0; i < 15; i++) {
        res = await fetchImpl(refresh, { method: 'POST', signal: AbortSignal.timeout(180000) });
        if (res.status !== 404) break;
        await new Promise((r) => setTimeout(r, wait));
      }
      if (!res.ok) note = `The refresh returned HTTP ${res.status}. Open the workflow in n8n and look at the last execution.`;
    } catch (e) {
      note = `The refresh did not finish (${e.message}). The workflow fetches the data again at the next scheduled run.`;
    }
    return { ok: true, dashboard: s.dashboard, workflow: `${s.url}/workflow/${id}`, name: wf.name, panels: enabledOf(config), note };
  }

  /**
   * Puts the dashboard into Grafana when the generated JSON changed, with the layout of the user (syncDashboard).
   * Returns { ok, error, saved }.
   */
  async function syncGrafana() {
    const s = settings();
    if (!s.grafanaPassword) return { ok: false, error: 'GRAFANA_ADMIN_PASSWORD is not in .env. Run `npm run setup:cli` in the terminal to set up Grafana.' };
    try {
      const api = grafanaApi({ url: s.grafanaInner, password: s.grafanaPassword, fetchImpl });
      const { saved } = await syncDashboard({ api, file: dashboardFile ?? boardFile(), variables: { setup_url: s.setupUrl } });
      return { ok: true, saved };
    } catch (e) {
      const error = e.status === 401
        ? 'Grafana does not accept the password of .env (GRAFANA_ADMIN_PASSWORD). If you changed the password of admin in Grafana, put the new one in .env.'
        : e.status === 0 ? `Grafana does not answer at ${s.dashboard}. Start it with \`docker compose up -d\`.`
          // Grafana started before this update: it still has the dashboard that it loaded from the file
          : /provisioned/i.test(e.message) ? 'Grafana still has the dashboard of an earlier version of Morning Deck, and does not let it be saved. Restart Grafana one time: run `docker compose restart grafana` in the Morning Deck folder. Then load this page again.'
            : e.message;
      // restart: `npm run setup` restarts Grafana for the user (scripts/setup.mjs)
      return { ok: false, error, restart: /provisioned/i.test(e.message) };
    }
  }

  /** The Grafana password of .env, for the Copy and Show buttons. It is the password of the first start of Grafana. */
  function grafanaPassword() {
    const { grafanaPassword: password } = settings();
    if (!password) throw fail(404, 'GRAFANA_ADMIN_PASSWORD is not in .env. Run `npm run setup:cli` in the terminal.');
    return { user: 'admin', password };
  }

  // ---- The morning message to Microsoft Teams (workflow/message.js) ----
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  /** What the page shows: never the webhook address, only if there is one. */
  function messageState(config, all) {
    const m = config?.message ?? {};
    const ref = config?.credentials?.teams;
    const credential = !!ref && (!all || all.some((c) => (typeof ref === 'string' ? c.name === ref : c.id === ref.id)));
    return { enabled: !!m.enabled, time: m.time || '08:00', skipDates: m.skipDates ?? [], hasWebhook: credential && !!m.webhookUrl, syncFirst: !!m.syncFirst, skipSyncMinutes: Number(m.skipSyncMinutes) || 0 };
  }
  /**
   * Saves the message settings. `webhook` is the address that the Teams workflow shows, typed now or empty to keep the
   * saved one. Its signature (the query value `sig`) is the secret: it goes into an n8n credential. The rest of the
   * address goes into config.json.
   */
  async function saveMessage({ enabled, time, skipDates, webhook, syncFirst, skipSyncMinutes }) {
    const config = startConfig();
    config.credentials ??= {};
    const dates = [...new Set((Array.isArray(skipDates) ? skipDates : []).map((d) => String(d).trim()).filter(Boolean))].sort();
    const wrong = dates.find((d) => !DATE.test(d) || Number.isNaN(Date.parse(d)));
    if (wrong) throw fail(400, `Days without a message: "${wrong}" is not a date like 2026-12-24.`);
    try { messageCron(time); } catch { throw fail(400, 'Time: type a time like 08:00.'); }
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
      config.credentials.teams = await createCredential(api(), { name: 'Teams webhook', type: 'httpQueryAuth', data: { name: 'sig', value: sig } })
        .catch((e) => { throw fail(502, `n8n did not save the webhook: ${e.message}`); });
      next.webhookUrl = url.toString();
    }
    if (next.enabled && !(next.webhookUrl && config.credentials.teams)) throw fail(400, 'Webhook address: paste the address of your Teams workflow first.');
    config.message = next;
    writeConfig(config);
    return { ok: true, message: messageState(config, null) };
  }
  /**
   * Saves how often n8n fetches the data of all panels: a cron expression of 5 parts, or 'manual' (no schedule: only
   * the Refresh button of the dashboard, and the sync before the morning message).
   */
  async function saveSchedule({ schedule }) {
    const value = String(schedule ?? '').trim().replace(/\s+/g, ' ');
    const parts = value.split(' ');
    if (value !== MANUAL && !(parts.length === 5 && parts.every((x) => /^[\d*/,\-]+$/.test(x)))) {
      throw fail(400, 'Custom: type a cron expression of 5 parts (minute, hour, day, month, day of the week), for example "*/20 7-18 * * 1-5".');
    }
    const config = startConfig();
    config.n8n = { ...config.n8n, schedule: value };
    writeConfig(config);
    return { ok: true, schedule: value };
  }
  /** "Send a test message": runs the message part of the deployed workflow one time (the webhook <path>/message). */
  async function sendMessage() {
    const s = settings();
    const config = readConfig();
    if (!config?.message?.enabled) throw fail(400, 'Turn the morning message on and select Save and deploy first.');
    let res;
    try {
      res = await fetchImpl(`${s.inner}/webhook/${config.n8n.webhookPath}/message`, { method: 'POST', signal: AbortSignal.timeout(180000) });
    } catch (e) {
      throw fail(502, `n8n does not answer: ${e.message}`);
    }
    if (res.status === 404) throw fail(409, 'The workflow in n8n does not have the morning message yet. Select Save and deploy, then send again.');
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw fail(502, `The message was not sent (HTTP ${res.status}). ${/sig|signature|401|403|Unauthorized/i.test(text) ? 'Teams did not accept the webhook address: paste it again.' : 'Open the workflow in n8n and look at the last execution.'}`);
    }
    return { ok: true };
  }

  const routes = {
    'GET /api/state': state,
    'POST /api/apikey': saveApiKey,
    'POST /api/workflow': useWorkflow,
    'POST /api/import': importWorkflow,
    'POST /api/link': fromLink,
    'POST /api/panels': savePanels,
    'POST /api/panel': savePanel,
    'POST /api/lookup': lookup,
    'POST /api/grafana-password': grafanaPassword,
    'POST /api/deploy': deploy,
    'POST /api/message': saveMessage,
    'POST /api/schedule': saveSchedule,
    'POST /api/message/send': sendMessage,
  };

  /** The request handler of the server. `onQuit` is called by the Close button of the page. */
  function handler(onQuit = () => {}) {
    return async (req, res) => {
      const send = (status, body, type = 'application/json') => {
        res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        res.end(type === 'application/json' ? JSON.stringify(body) : body);
      };
      try {
        const url = new URL(req.url, 'http://localhost');
        // Only this computer. The Host check stops a web page that points its own name at 127.0.0.1.
        const port = req.socket.localPort;
        const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
        if (!hosts.includes(req.headers.host)) return send(403, { error: 'Wrong host.' });
        const open = mode === 'open';
        if (req.method === 'GET' && url.pathname === '/') {
          if (!open && url.searchParams.get('token') !== token) return send(403, 'Open the link that `npm run setup` printed.', 'text/plain');
          return send(200, readFileSync(join(ROOT, 'scripts', 'setup-ui.html'), 'utf8'), 'text/html');
        }
        // ping: for `npm run setup`. It tells if the dashboard is in Grafana, and nothing else.
        if (open && url.pathname === '/api/ping') { const sync = await syncGrafana(); return send(200, { ok: true, dashboard: sync.ok, restart: !!sync.restart }); }
        // With a token: only the page that has the token of this run. Always on: there is no secret to give to the
        // page, so the header only has to be there. A browser sends such a header to another origin only after
        // that origin allows it, and this server never does. The Origin of a request must be this server.
        if (open) {
          if (!req.headers['x-setup-token']) return send(403, { error: 'This address is for the setup page only.' });
          if (req.headers.origin && !hosts.map((x) => `http://${x}`).includes(req.headers.origin)) return send(403, { error: 'Wrong origin.' });
        } else if (req.headers['x-setup-token'] !== token) return send(403, { error: 'Wrong token. Open the link that `npm run setup` printed.' });
        if (req.method === 'POST' && url.pathname === '/api/quit') { send(200, { ok: true }); return open ? undefined : onQuit(); }
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) return send(404, { error: 'Not found.' });
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 2e6) throw fail(413, 'The request is too large.'); }
        send(200, await route(body ? JSON.parse(body) : {}));
      } catch (e) {
        // e.message can hold an n8n answer, never a token: tokens are only in request bodies
        send(e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.message });
      }
    };
  }

  return { token, routes, handler, syncGrafana };
}

/** Starts the setup page and opens it in the browser. Resolves when the user closes it (the Close button or Ctrl+C). */
export function startSetupUi({ open = openUrl, log = console.log } = {}) {
  return new Promise((resolve, reject) => {
    const app = createSetupApp();
    const server = http.createServer();
    const stop = () => { server.close(); server.closeAllConnections?.(); resolve(); };
    server.on('request', app.handler(stop));
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const link = `http://127.0.0.1:${server.address().port}/?token=${app.token}`;
      log(`The setup page is open in your browser:\n  ${link}\nIt works only on this computer. Press Ctrl+C here, or select Close on the page, to stop it.`);
      open(link);
    });
    process.once('SIGINT', stop);
  });
}

/**
 * The always-on setup page: `node scripts/setup-ui.mjs --serve` (the service `setup` of docker-compose.yml).
 * It listens on SETUP_PORT. In a container it must listen on all addresses; docker-compose.yml publishes the port on
 * 127.0.0.1 only. It also keeps the Grafana dashboard up to date: at the start, and when the dashboard file changes.
 */
export function serveSetupUi({ port = Number(process.env.SETUP_PORT || 5680), host = process.env.SETUP_HOST || '127.0.0.1', log = console.log } = {}) {
  const app = createSetupApp({ mode: 'open' });
  const server = http.createServer(app.handler());
  server.listen(port, host, () => log(`The setup page: http://localhost:${port}`));
  let last = '';
  // One sync at a time: `npm run grafana` writes both board files, and two saves at once clash in Grafana
  let queue = Promise.resolve(true);
  const sync = () => (queue = queue.then(syncOnce, syncOnce));
  const syncOnce = async () => {
    const res = await app.syncGrafana().catch((e) => ({ ok: false, error: e.message }));
    const line = res.ok ? (res.saved ? 'The Grafana dashboard is updated.' : '') : `The Grafana dashboard is not updated: ${res.error}`;
    if (line && line !== last) log(line);
    last = line;
    return res.ok;
  };
  // Grafana starts after this server: try until it answers
  const first = async () => { if (!(await sync())) setTimeout(first, 5000).unref(); };
  first();
  for (const f of [DASHBOARD_FILE, LIVE_FILE]) watchFile(f, { interval: 5000 }, () => sync());
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--serve')) serveSetupUi();
