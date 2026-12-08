#!/usr/bin/env node
// Builds the importable n8n workflow from the sources.
//
//   node scripts/build.mjs [--config config.json] [--out dist/morning-deck.workflow.json]
//
// - workflow/template.json holds the nodes and connections. Values from the config are written
//   as %%path.to.value%% and Code nodes point to their source with "@file:<path>".
// - Code sources use `__CONFIG__`, replaced with the config (without credentials). SQL files use `__SCHEMA__`,
//   replaced with db/schema.sql.
// - Credentials are written as "@credential:<key>" and resolved from config.credentials (a name, or { name, id }).
// - The page is assembled from page/ and the panels listed in config.page.panels, then inlined into
//   page/render-page.js as `__TEMPLATE__`.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** All panels: panels/<name>/panel.json describes the n8n nodes, the credentials and the card of a panel. */
export const PANELS = Object.fromEntries(readdirSync(join(ROOT, 'panels'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'panels', d.name, 'panel.json')))
  .map((d) => [d.name, JSON.parse(read(`panels/${d.name}/panel.json`))])
  .sort(([, a], [, b]) => (a.order ?? 99) - (b.order ?? 99)));

const enabledPanels = (config) => {
  const panels = config.page?.panels ?? Object.keys(PANELS);
  for (const p of panels) if (!PANELS[p]) throw new Error(`unknown panel "${p}" in page.panels`);
  return panels;
};

const readOptionalFile = (p) => (existsSync(join(ROOT, p)) ? read(p) : null);

/**
 * The page files of the given panels, in panel order. A missing file is skipped, each file independently,
 * so a panel without page files (shown only in Grafana) adds nothing to the page.
 * `readOptional(path)` returns the file content, or null when there is no such file.
 */
export function pageParts(panels, readOptional = readOptionalFile) {
  const files = (name) => panels.map((p) => readOptional(`panels/${p}/${name}`)).filter((s) => s != null);
  return { css: files('panel.css'), cards: files('card.html'), js: files('panel.js') };
}

/** Assembles the HTML page (still containing the data placeholder) from page/ and the panels. */
export function buildPage(config) {
  const parts = pageParts(enabledPanels(config));
  const css = [read('page/core.css'), ...parts.css].join('\n');
  const cards = parts.cards.join('');
  const js = [read('page/core.js'), ...parts.js, read('page/boot.js')].join('\n');
  const pageConfig = { staleMinutes: config.page.staleMinutes, defaultBranches: config.page.defaultBranches };
  const DEFAULT_PAGE = "/*__PAGE__*/{ staleMinutes: 10, defaultBranches: ['develop', 'main', 'master'] }";
  if (!js.includes(DEFAULT_PAGE)) throw new Error('page/core.js: PAGE placeholder not found');
  return read('page/index.html')
    .replace('<!--TITLE-->', () => escapeHtml(config.page.title))
    .replace('<!--CSS-->', () => css.trimEnd())
    .replace('<!--CARDS-->', () => cards.trimEnd())
    .replace('<!--JS-->', () => js.replace(DEFAULT_PAGE, () => JSON.stringify(pageConfig)).trimEnd());
}

/** Returns the n8n workflow object for the given config. */
export function buildWorkflow(config) {
  const { credentials, ...publicConfig } = config;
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
        if (code.includes('__TEMPLATE__')) code = code.replace('__TEMPLATE__', () => JSON.stringify(buildPage(config)));
        return code;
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
  return fill(selectPanels(JSON.parse(read('workflow/template.json')), enabledPanels(config)));
}

// Keeps the nodes of the enabled panels and chains them: triggers → panel 1 → panel 2 → … → Load snapshots (→ Collect snapshots).
// Nodes that are in no panel.json (triggers, page, Load snapshots, Collect snapshots) are always kept.
const TRIGGERS = ['Every hour', 'Refresh webhook'];
const COLLECT = 'Load snapshots';
function selectPanels(template, panels) {
  const dropped = new Set(Object.entries(PANELS).filter(([p]) => !panels.includes(p)).flatMap(([, m]) => m.nodes));
  const keep = (name) => !dropped.has(name);
  const link = (node) => ({ node, type: 'main', index: 0 });
  const connections = {};
  for (const [src, outs] of Object.entries(template.connections)) {
    if (!keep(src)) continue;
    connections[src] = { ...outs, main: outs.main.map((list) => list.filter((c) => keep(c.node))) };
  }
  let from = TRIGGERS;
  for (const p of [...panels.map((p) => PANELS[p]), { entry: COLLECT }]) {
    for (const src of from) connections[src] = { main: [[link(p.entry)]] };
    from = [p.exit];
  }
  const groups = (template.nodeGroups ?? [])
    .map((g) => ({ ...g, nodeNames: g.nodeNames.filter(keep) }))
    .filter((g) => g.nodeNames.length);
  return { ...template, nodes: template.nodes.filter((n) => keep(n.name)), connections, ...(template.nodeGroups ? { nodeGroups: groups } : {}) };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
  const pageOut = join(dirname(out), 'page.html');
  writeFileSync(pageOut, buildPage(config));
  console.log(`Built ${out}\n      ${pageOut} (page without data, for a quick look)`);
}
