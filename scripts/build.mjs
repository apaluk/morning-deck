#!/usr/bin/env node
// Builds the importable n8n workflow from the sources.
//
//   node scripts/build.mjs [--config config.json] [--out dist/morning-deck.workflow.json]
//
// - workflow/template.json holds the shared nodes (the triggers, Load snapshots, Collect snapshots and the morning
//   message) and integrations/<name>/workflow.json the nodes, connections and node groups of each integration (see
//   workflowTemplate). Values from the config are written as %%path.to.value%% and Code nodes point to their source with
//   "@file:<path>".
// - Code sources use `__CONFIG__`, replaced with the config (without credentials). SQL files use `__SCHEMA__`,
//   replaced with db/schema.sql.
// - Credentials are written as "@credential:<key>" and resolved from config.credentials (a name, or { name, id }).
//   A credential with setup.credential.multiple is a list (one connection for each owner): "@credential:<key>#<i>" is
//   the i-th. The nodes of panel.json → perConnection are copied once for each connection (fanOut).
// - The config is read through prepare() (scripts/widgets.mjs): a config from before the widgets is migrated, and the
//   sections of the integrations and page.panels come from page.widgets. Only the panels of page.panels are kept.
//   The board shows the data that they save in Postgres.
// - The morning message (the nodes MESSAGE_NODES) is kept only when config.message.enabled. "@sql:brief" is the brief
//   query of the dashboard, "@param:widgets" is the list of the widgets as the query parameter ($1) of that query, and
//   %%message.cron%% comes from message.time (Monday to Friday).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { messageSql } from './cards.mjs';
import { prepare } from './widgets.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** All panels: integrations/<name>/panel.json describes the n8n nodes and the credentials of a panel. */
export const PANELS = Object.fromEntries(readdirSync(join(ROOT, 'integrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'integrations', d.name, 'panel.json')))
  .map((d) => [d.name, JSON.parse(read(`integrations/${d.name}/panel.json`))])
  .sort(([, a], [, b]) => (a.order ?? 99) - (b.order ?? 99)));

/**
 * The template of the workflow: the shared nodes of workflow/template.json, then the nodes, connections and node groups
 * of each integration (integrations/<name>/workflow.json), in the order of the integrations. An integration has no
 * connections to the nodes of another one: the build chains them (selectPanels).
 */
export function workflowTemplate() {
  const template = JSON.parse(read('workflow/template.json'));
  for (const name of Object.keys(PANELS)) {
    const file = `integrations/${name}/workflow.json`;
    if (!existsSync(join(ROOT, file))) continue;
    const part = JSON.parse(read(file));
    template.nodes.push(...(part.nodes ?? []));
    Object.assign(template.connections, part.connections ?? {});
    template.nodeGroups = [...(template.nodeGroups ?? []), ...(part.nodeGroups ?? [])];
  }
  return template;
}

const enabledPanels = (config) => {
  const panels = config.page?.panels ?? Object.keys(PANELS);
  for (const p of panels) if (!PANELS[p]) throw new Error(`unknown panel "${p}" in page.panels`);
  return panels;
};

/** The nodes of the morning message to Teams (workflow/message.js). They are not a panel: they have their own triggers. */
export const MESSAGE_NODES = ['Message time', 'Message webhook', 'Message items', 'Build message', 'Send to Teams'];
/**
 * The nodes of "sync before the message" (message.syncFirst). Message freshness asks the database if the newest
 * snapshot is older than message.skipSyncMinutes. Sync first? then starts the fetch of the panels, or goes to the
 * message at once. Fetch only? is after the fetch: it goes on to the message when a message trigger started the run.
 * Its first output (a run of the schedule or of the Refresh webhook) has no connection and passes the item of Collect
 * snapshots, so the answer of the Refresh webhook stays the same.
 */
export const SYNC_NODES = ['Message freshness', 'Sync first?', 'Fetch only?'];
/** n8n.schedule with this value: no automatic fetch, only the Refresh button (and the sync before the message). */
export const MANUAL = 'manual';
/** "08:00" → the cron expression of Monday to Friday at that time, in the time zone of n8n. */
export function messageCron(time) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time ?? '');
  if (!m) throw new Error(`message.time must be a time like 08:00, not "${time}"`);
  return `${Number(m[2])} ${Number(m[1])} * * 1-5`;
}

/** Returns the n8n workflow object for the given config. */
export function buildWorkflow(raw) {
  const input = prepare(raw);
  // message.cron is made here, so config.json has only the time
  const minutes = Number(input.message?.skipSyncMinutes ?? 0);
  if (!Number.isInteger(minutes) || minutes < 0) throw new Error(`message.skipSyncMinutes must be a number of minutes, not "${input.message?.skipSyncMinutes}"`);
  const config = input.message?.enabled ? { ...input, message: { ...input.message, cron: messageCron(input.message.time), skipSyncMinutes: minutes } } : input;
  // The widgets and the tabs stay out of the Code nodes: their limits, titles and names are only in the board, so changing them needs no new deploy.
  // The message query gets the widgets as its own parameter (@param:widgets).
  const { credentials, ...withPage } = config;
  const { widgets: _widgets, tabs: _tabs, ...page } = withPage.page ?? {};
  // The Code nodes get the owners of the connections (never the credentials): the index in the list picks the copy of the node
  const connections = Object.fromEntries(Object.values(PANELS).filter((p) => multipleKey(p)).map((p) => [multipleKey(p), connectionsOf(credentials, multipleKey(p)).map((c) => c.owner ?? null)]));
  const publicConfig = { ...withPage, page, ...(Object.keys(connections).length ? { connections } : {}) };
  const configJson = JSON.stringify(publicConfig, null, 2);
  const lookup = (path) => {
    const value = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), config);
    if (value === undefined) throw new Error(`config value missing: ${path}`);
    return String(value);
  };
  const fill = (value) => {
    if (typeof value === 'string') {
      if (value.startsWith('@file:')) {
        const file = value.slice('@file:'.length);
        let code = read(file).replace('__CONFIG__', () => configJson);
        if (code.includes('__SCHEMA__')) code = code.replace('__SCHEMA__', () => read('db/schema.sql').trim());
        return code;
      }
      if (value === '@sql:brief') return messageSql();
      // The widgets of the board are the parameter of the message query: each widget has its own alert limits. The braces
      // are escaped, because n8n ends an expression at the first "}}".
      if (value === '@param:widgets') {
        const widgets = (config.page?.widgets ?? []).map(({ id, kind, settings }) => ({ id, kind, settings }));
        return `={{ [${JSON.stringify(JSON.stringify(widgets)).replaceAll('{', '\\u007b').replaceAll('}', '\\u007d')}] }}`;
      }
      if (value.startsWith('@credential:')) {
        // credentials.<key> is a name, or { name, id } to bind to an existing n8n credential
        const [key, at] = value.slice('@credential:'.length).split('#');
        let cred = config.credentials?.[key];
        if (Array.isArray(cred)) cred = cred[Number(at ?? NaN)];
        if (!cred) throw new Error(`config value missing: credentials.${key}`);
        return typeof cred === 'string' ? { name: cred } : { id: cred.id, name: cred.name };
      }
      return value.replace(/%%([\w.]+)%%/g, (_, path) => lookup(path));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  const panels = enabledPanels(config);
  const selected = selectPanels(workflowTemplate(), panels, { message: !!config.message?.enabled, sync: !!config.message?.syncFirst, manual: config.n8n?.schedule === MANUAL });
  return fill(fanOut(selected, panels, config));
}

/** The key of the credential of a panel that holds a list of connections, or null. */
const multipleKey = (panel) => (panel.setup?.credential?.multiple ? panel.setup.credential.key : null);
/** The connections of a credential key as a list: [{ owner, name, id }]. A value from before the list is one connection. */
export const connectionsOf = (credentials, key) => [].concat(credentials?.[key] ?? []).map((c) => (typeof c === 'string' ? { name: c } : c));

// A fixed id for a node that the build adds: the same config gives the same workflow (the setup service compares the builds).
const derivedId = (id, tag) => {
  const h = createHash('sha1').update(`${id}:${tag}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const MAX_CONNECTIONS = 10; // the inputs of a Merge node

/**
 * An n8n node has one fixed credential, so a node cannot call an API with many tokens. For each node of
 * panel.json → perConnection the build makes one copy for each connection, each with its own credential:
 *   incoming → "<node> · connection" (Switch, the output is $json.connection) → "<node> · <owner>" (a copy, one for each
 *   connection) → "<node> · all" (Merge, append) → what followed the node.
 * With one connection the node stays as it is (no Switch, no Merge). With none, it is an error.
 */
function fanOut(wf, panels, config) {
  let out = wf;
  for (const name of panels) {
    const panel = PANELS[name];
    const key = multipleKey(panel);
    if (!key || !panel.perConnection?.length) continue;
    const list = connectionsOf(config.credentials, key);
    if (!list.length) throw new Error(`config value missing: credentials.${key}`);
    if (list.length > MAX_CONNECTIONS) throw new Error(`credentials.${key}: at most ${MAX_CONNECTIONS} connections`);
    for (const nodeName of panel.perConnection) out = fanOutNode(out, nodeName, key, list);
  }
  return out;
}

function fanOutNode(wf, nodeName, key, list) {
  const node = wf.nodes.find((n) => n.name === nodeName);
  if (!node) return wf;
  const withCredential = (n, i) => ({ ...n, credentials: Object.fromEntries(Object.entries(n.credentials ?? {}).map(([t, v]) => [t, v === `@credential:${key}` ? `@credential:${key}#${i}` : v])) });
  if (list.length === 1) return { ...wf, nodes: wf.nodes.map((n) => (n === node ? withCredential(node, 0) : n)) };

  const [x, y] = node.position ?? [0, 0];
  const link = (target, index = 0) => ({ node: target, type: 'main', index });
  const switchName = `${nodeName} · connection`;
  const mergeName = `${nodeName} · all`;
  const names = list.map((c, i) => `${nodeName} · ${c.owner || i + 1}`);
  const copies = list.map((_, i) => ({ ...withCredential(structuredClone(node), i), id: derivedId(node.id, `copy${i}`), name: names[i], position: [x, y + i * 120] }));
  const nodes = [
    { id: derivedId(node.id, 'switch'), name: switchName, type: 'n8n-nodes-base.switch', typeVersion: 3.2, position: [x - 220, y],
      parameters: { mode: 'expression', numberOutputs: list.length, output: '={{ $json.connection }}' } },
    ...copies,
    { id: derivedId(node.id, 'merge'), name: mergeName, type: 'n8n-nodes-base.merge', typeVersion: 3.2, position: [x + 240, y],
      parameters: { numberInputs: list.length } },
  ];
  const connections = {};
  for (const [src, outs] of Object.entries(wf.connections)) {
    if (src === nodeName) continue;
    connections[src] = { ...outs, main: outs.main.map((l) => l.map((c) => (c.node === nodeName ? { ...c, node: switchName } : c))) };
  }
  connections[switchName] = { main: names.map((n) => [link(n)]) };
  names.forEach((n, i) => { connections[n] = { main: [[link(mergeName, i)]] }; });
  if (wf.connections[nodeName]) connections[mergeName] = wf.connections[nodeName];
  const groups = (wf.nodeGroups ?? []).map((g) => (g.nodeNames.includes(nodeName)
    ? { ...g, nodeNames: g.nodeNames.flatMap((n) => (n === nodeName ? [switchName, ...names, mergeName] : [n])) } : g));
  return { ...wf, nodes: [...wf.nodes.filter((n) => n !== node), ...nodes], connections, ...(wf.nodeGroups ? { nodeGroups: groups } : {}) };
}

// Keeps the nodes of the enabled panels and chains them: triggers → panel 1 → panel 2 → … → Load snapshots (→ Collect snapshots).
// Nodes that are in no panel.json (triggers, Load snapshots, Collect snapshots) are always kept.
const TRIGGERS = ['Every hour', 'Refresh webhook'];
const COLLECT = 'Load snapshots';
function selectPanels(template, panels, { message, sync, manual }) {
  sync &&= message;
  const dropped = new Set([...Object.entries(PANELS).filter(([p]) => !panels.includes(p)).flatMap(([, m]) => m.nodes),
    ...(message ? [] : MESSAGE_NODES), ...(sync ? [] : SYNC_NODES), ...(manual ? ['Every hour'] : [])]);
  const keep = (name) => !dropped.has(name);
  const link = (node) => ({ node, type: 'main', index: 0 });
  const connections = {};
  for (const [src, outs] of Object.entries(template.connections)) {
    if (!keep(src)) continue;
    const main = outs.main.map((list) => list.filter((c) => keep(c.node)));
    // a node whose only targets were removed has no connection (Collect snapshots without the sync before the message)
    if (main.some((list) => list.length) || !outs.main.some((list) => list.length)) connections[src] = { ...outs, main };
  }
  // without the sync, the message triggers go to the message at once
  if (message && !sync) for (const src of ['Message time', 'Message webhook']) connections[src] = { main: [[link('Message items')]] };
  // the second output of Sync first? (the data is fresh) stays as it is in the template
  let from = [...TRIGGERS.filter(keep), ...(sync ? ['Sync first?'] : [])];
  for (const p of [...panels.map((p) => PANELS[p]), { entry: COLLECT }]) {
    for (const src of from) connections[src] = { main: [[link(p.entry)], ...(src === 'Sync first?' ? connections[src].main.slice(1) : [])] };
    from = [p.exit];
  }
  const groups = (template.nodeGroups ?? [])
    .map((g) => ({ ...g, nodeNames: g.nodeNames.filter(keep) }))
    .filter((g) => g.nodeNames.length);
  return { ...template, nodes: template.nodes.filter((n) => keep(n.name)), connections, ...(template.nodeGroups ? { nodeGroups: groups } : {}) };
}

// CLI
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const configPath = resolve(ROOT, arg('--config', 'config.json'));
  if (!existsSync(configPath)) {
    console.error(`No ${configPath}. Copy config.example.json to config.json and fill it in.`);
    process.exit(1);
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const out = resolve(ROOT, arg('--out', 'dist/morning-deck.workflow.json'));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(buildWorkflow(config), null, 2) + '\n');
  console.log(`Built ${out}`);
}
