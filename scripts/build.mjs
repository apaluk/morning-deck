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
// - The config is read through prepare() (scripts/widgets.mjs): a config from before the widgets is migrated, and the
//   sections of the integrations and page.panels come from page.widgets. Only the panels of page.panels are kept.
//   The board shows the data that they save in Postgres.
// - The morning message (the nodes MESSAGE_NODES) is kept only when config.message.enabled. "@sql:brief" is the brief
//   query of the dashboard, "@param:widgets" is the list of the widgets as the query parameter ($1) of that query, and
//   %%message.cron%% comes from message.time (Monday to Friday).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  const publicConfig = { ...withPage, page };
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
        const cred = config.credentials?.[value.slice('@credential:'.length)];
        if (!cred) throw new Error(`config value missing: credentials.${value.slice('@credential:'.length)}`);
        return typeof cred === 'string' ? { name: cred } : { id: cred.id, name: cred.name };
      }
      return value.replace(/%%([\w.]+)%%/g, (_, path) => lookup(path));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  return fill(selectPanels(workflowTemplate(), enabledPanels(config), { message: !!config.message?.enabled, sync: !!config.message?.syncFirst, manual: config.n8n?.schedule === MANUAL }));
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
