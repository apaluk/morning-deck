// The widget model (docs/architecture.md → "A widget is a view on a shared sync").
//
// - A widget kind is one kind of widget: Pull requests, Pipelines, Crashlytics … Each kind belongs to one integration
//   (integrations/<name>) and is described in integrations/<name>/panel.json → setup.widgets.<kind>.
// - A widget instance is { id, kind, title?, settings }. The list is config.json → page.widgets, in the order of
//   creation. The id never changes: the layout of the board uses it as the key of the widget.
//   `tab` is the id of its tab (config.json → page.tabs: [{ id, name }]). One tab is one project: it owns its widgets and its
//   notification panel. The sync does not know the tabs.
//   settings has the selection (a list of items, for example the pipelines), the settings of the kind (for example the
//   Crashlytics `scope`) and `limits` (the alert limits of this widget).
// - The integration config (config.json → pipelines …) holds the shared fields (the connection, the site, the
//   region) and the union of the selections of all its widgets. The sync fetches each thing one time.
// - migrate() turns a config from before the widgets (page.panels, one card for each panel) into widgets, and a config
//   from before the sync service (the section `n8n`) into one with `schedule`.
//   unionConfig() writes the integration sections and page.panels from the widgets.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ROOT } from './env.mjs';
import { fieldProblems } from './fields.mjs';
// The JQL of a Sprint board (integrations/sprint/setup.mjs). Without the folder of the sprint integration, there is no sprint
// widget, and the build skips widgets of a kind that it does not know.
const sprintSetup = existsSync(join(ROOT, 'integrations', 'sprint', 'setup.mjs')) ? await import('../integrations/sprint/setup.mjs') : null;

// ---- The kinds, from integrations/<name>/panel.json -----------------------------------------------------------------------
const panelFiles = readdirSync(join(ROOT, 'integrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'integrations', d.name, 'panel.json')))
  .map((d) => [d.name, JSON.parse(readFileSync(join(ROOT, 'integrations', d.name, 'panel.json'), 'utf8'))])
  .sort(([, a], [, b]) => (a.order ?? 99) - (b.order ?? 99));
/** The integrations, in the order of the workflow. */
export const INTEGRATIONS = Object.fromEntries(panelFiles.map(([name, p]) => [name, { name, title: p.title }]));
/** The widget kinds: { kind, integration, ...the definition of panel.json }. */
export const KINDS = Object.fromEntries(panelFiles.flatMap(([name, p]) => Object.entries(p.setup?.widgets ?? {})
  .map(([kind, def]) => [kind, { limits: [], fields: [], shared: [], identity: [], list: null, ...def, kind, integration: name }])));

/** The widget ids of a config from before the widgets: the keys of the old layout. They keep the places of the user. */
const LEGACY = [
  { id: 'crash-all', kind: 'crash', settings: { scope: 'all' } },
  { id: 'crash-release', kind: 'crash', settings: { scope: 'release' } },
  { id: 'prs', kind: 'prs' },
  { id: 'pipelines', kind: 'pipelines' },
  { id: 'incidents', kind: 'incidents' },
  { id: 'play', kind: 'play' },
  { id: 'sprint', kind: 'sprint' },
  { id: 'hc-slos', kind: 'hc-slos' },
  { id: 'hc-queries', kind: 'hc-queries' },
];
/** The alert limits that sat in the integration config before the widgets: [section, key] → the key in widget limits. */
const LEGACY_LIMITS = { pipelines: ['failWarn', 'failBad'], crashlytics: ['days', 'crashFreeMin', 'anrMax'], googleplay: ['stalledDays'] };

export const newWidgetId = () => `w${randomBytes(4).toString('hex')}`;
export const newTabId = () => `t${randomBytes(4).toString('hex')}`;
export const TAB_NAME_MAX = 40;
/** The tab that a config without tabs gets. */
export const DEFAULT_TAB = { id: 'main', name: 'My board' };
/**
 * The problem of a tab name as text for the user, or null when it is fine. The name is trimmed first. tabs: the tabs that
 * exist; exceptId: the tab that is renamed (its own name is no duplicate).
 */
export function tabNameProblem(name, tabs = [], exceptId = null) {
  const text = typeof name === 'string' ? name.trim() : '';
  if (!text) return 'Name: type a name for the tab.';
  if (text.length > TAB_NAME_MAX) return `Name: use up to ${TAB_NAME_MAX} characters.`;
  if (tabs.some((t) => t.id !== exceptId && t.name.toLowerCase() === text.toLowerCase())) return 'Name: another tab has this name.';
  return null;
}
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const one = (v) => (Array.isArray(v) ? v : []);

/** The identity of an item of a list: two items with the same identity are the same thing (for example one pipeline). */
export const identityOf = (kind, item) => JSON.stringify((KINDS[kind]?.identity ?? []).map((k) => item?.[k] ?? null));
/** The name of an item for a person. */
export const itemLabel = (item) => item?.label || item?.project || item?.repo || item?.packageName || item?.appId || '';

/** The default limits and settings of a kind. */
export function defaultSettings(kind) {
  const def = KINDS[kind];
  const settings = Object.fromEntries(def.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
  if (def.list) settings[def.list] = [];
  settings.limits = Object.fromEntries(def.limits.map((l) => [l.key, l.default]));
  return settings;
}

/** The limits of a widget: the values it has, and the defaults for the rest. The alert is never below the warning. */
export function limitsOf(kind, settings) {
  const limits = { ...Object.fromEntries((KINDS[kind]?.limits ?? []).map((l) => [l.key, l.default])), ...(settings?.limits ?? {}) };
  if (kind === 'pipelines' || kind === 'gh-actions') limits.failBad = Math.max(Number(limits.failWarn), Number(limits.failBad));
  return limits;
}
/** A widget with its defaults filled in. */
export function withDefaults(widget) {
  const settings = { ...defaultSettings(widget.kind), ...(widget.settings ?? {}) };
  settings.limits = limitsOf(widget.kind, widget.settings);
  return { ...widget, settings };
}

// ---- Check -----------------------------------------------------------------------------------------------------------
const rowsField = (kind) => {
  const def = KINDS[kind];
  const panel = panelFiles.find(([name]) => name === def.integration)[1];
  return def.list ? panel.setup.fields.find((f) => f.key === def.list) : null;
};
/** The problems of a widget as texts for the user (an empty list: the widget is fine). */
export function widgetProblems(widget) {
  const def = KINDS[widget?.kind];
  if (!def) return [`Unknown widget kind "${widget?.kind}".`];
  const problems = [];
  if (widget.title !== undefined && (typeof widget.title !== 'string' || widget.title.length > 80)) problems.push('Title: use text of up to 80 characters.');
  const settings = widget.settings ?? {};
  if (def.list) {
    const items = settings[def.list];
    if (!Array.isArray(items) || !items.length) problems.push(`Choose at least one of the ${def.noun}.`);
    else if (def.single && items.length !== 1) problems.push(`Choose one of the ${def.noun}.`);
    else problems.push(...fieldProblems(rowsField(widget.kind), items, def.name));
  }
  for (const f of def.fields) problems.push(...fieldProblems(f, settings[f.key] ?? f.default));
  const limits = limitsOf(widget.kind, settings);
  for (const l of def.limits) {
    const v = limits[l.key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < (l.min ?? -Infinity) || v > (l.max ?? Infinity)) {
      problems.push(`${l.label}: type a number${l.min !== undefined ? ` from ${l.min * (l.scale ?? 1)} to ${l.max * (l.scale ?? 1)}` : ''}.`);
    }
  }
  return problems;
}

// ---- Migration -------------------------------------------------------------------------------------------------------
/** The incidents and sprint sections had one queue and one board. They have lists now. */
function listsOfLegacy(out) {
  const inc = out.incidents;
  if (inc && inc.serviceDesk !== undefined && !inc.queues) {
    inc.queues = [{ serviceDesk: inc.serviceDesk, queueId: inc.queueId }];
    delete inc.serviceDesk;
    delete inc.queueId;
  }
  const spr = out.sprint;
  if (spr && spr.project !== undefined && !spr.boards) {
    const board = { project: spr.project, components: spr.components ?? [] };
    if (spr.customJql) board.customJql = spr.customJql;
    if (spr.jql) board.jql = spr.jql;
    spr.boards = [board];
    for (const k of ['project', 'components', 'customJql', 'jql']) delete spr[k];
  }
}

/** A widget for a kind, from the section of its integration (the first widgets of a migration and of the setup wizard). */
function widgetFor(entry, section, limits) {
  const def = KINDS[entry.kind];
  const settings = { ...defaultSettings(entry.kind), ...clone(entry.settings) };
  if (def.list) settings[def.list] = clone(one(section[def.list]));
  settings.limits = { ...settings.limits, ...limits };
  return { id: entry.id, kind: entry.kind, settings };
}
const legacyLimits = (section, name) => Object.fromEntries((LEGACY_LIMITS[name] ?? []).filter((k) => section?.[k] !== undefined).map((k) => [k, section[k]]));

/**
 * A config without tabs gets one tab, and a widget whose tab does not exist goes to the first tab. A config that needs no
 * change is returned as it is; the input stays unchanged.
 */
function withTabs(config) {
  const page = config?.page ?? {};
  const has = Array.isArray(page.tabs) && page.tabs.length;
  const tabs = has ? page.tabs : [{ ...DEFAULT_TAB }];
  const widgets = one(page.widgets);
  if (has && widgets.every((w) => tabs.some((t) => t.id === w.tab))) return config;
  return { ...config, page: { ...page, tabs: clone(tabs), widgets: widgets.map((w) => (tabs.some((t) => t.id === w.tab) ? w : { ...w, tab: tabs[0].id })) } };
}

/**
 * A config from before the sync service had the section `n8n` (the workflow name, the webhook path and the schedule) and
 * the credential `postgres` of the workflow. The schedule is now `schedule`; the rest is gone. The input stays unchanged.
 */
function withoutEngine(config) {
  if (!config || (config.n8n === undefined && config.credentials?.postgres === undefined)) return config;
  const { n8n, ...out } = config;
  if (n8n?.schedule !== undefined && out.schedule === undefined) out.schedule = n8n.schedule;
  if (out.credentials?.postgres !== undefined) {
    const { postgres: _postgres, ...credentials } = out.credentials;
    out.credentials = credentials;
  }
  return out;
}

/**
 * A config from before the widgets (page.panels and no page.widgets) gets one widget for each card that was on, with the
 * limits of its integration copied into the settings of the widget. A widget has the old layout key as its id, so the
 * places that the user saved stay. Then every config gets its tabs (withTabs). The input stays unchanged.
 */
export function migrate(input) {
  const config = withoutEngine(input);
  if (Array.isArray(config?.page?.widgets)) return withTabs(config);
  const out = clone(config);
  const on = out.page?.panels ?? Object.keys(INTEGRATIONS);
  const limits = Object.fromEntries(Object.keys(LEGACY_LIMITS).map((name) => [name, legacyLimits(out[name], name)]));
  listsOfLegacy(out);
  const widgets = [];
  for (const entry of LEGACY) {
    const { integration } = KINDS[entry.kind];
    if (!on.includes(integration) || !out[integration]) continue;
    widgets.push(widgetFor(entry, out[integration], limits[integration]));
  }
  for (const [name, keys] of Object.entries(LEGACY_LIMITS)) for (const k of keys) if (out[name]) delete out[name][k];
  out.page = { ...out.page, widgets };
  return withTabs(out);
}

/** Adds the first widgets of an integration that has none (used by the setup wizard in the terminal). */
export function seedWidgets(config, name) {
  const out = clone(config);
  const widgets = (out.page.widgets ??= []);
  const had = new Set(widgets.map((w) => w.kind));
  for (const entry of LEGACY.filter((e) => KINDS[e.kind]?.integration === name)) {
    if (had.has(entry.kind)) continue;
    widgets.push(widgetFor({ ...entry, id: widgets.some((w) => w.id === entry.id) ? newWidgetId() : entry.id }, out[name] ?? {}, {}));
  }
  return out;
}

// ---- The union -------------------------------------------------------------------------------------------------------
/**
 * Writes the integration sections and page.panels from page.widgets. Each list of a section is the union of the
 * selections of its widgets (the first item wins). An integration is on when at least one widget uses it. Crashlytics
 * fetches the rates for the longest `days` of its widgets. The input stays unchanged.
 */
export function unionConfig(config) {
  const out = clone(config);
  const widgets = out.page?.widgets ?? [];
  // a Sprint board is selected by its JQL: the own JQL, or the one built from the project and the components
  for (const w of widgets) if (w.kind === 'sprint' && sprintSetup && Array.isArray(w.settings?.boards)) w.settings.boards = w.settings.boards.map(sprintSetup.withJql);
  const panels = [];
  for (const name of Object.keys(INTEGRATIONS)) {
    const mine = widgets.filter((w) => KINDS[w.kind]?.integration === name);
    if (!mine.length) continue;
    panels.push(name);
    const section = (out[name] ??= {});
    const lists = new Map();
    for (const w of mine) {
      const list = KINDS[w.kind].list;
      if (!list) continue;
      const merged = lists.get(list) ?? [];
      for (const item of one(w.settings?.[list])) if (!merged.some((m) => identityOf(w.kind, m) === identityOf(w.kind, item))) merged.push(clone(item));
      lists.set(list, merged);
    }
    for (const [list, items] of lists) section[list] = items;
    if (name === 'crashlytics') section.days = Math.max(...mine.map((w) => Number(limitsOf(w.kind, w.settings).days)));
  }
  out.page = { ...out.page, panels };
  return out;
}

/** The config as the build, the board and the setup service read it: migrated, then the sections from the widgets. */
export const prepare = (config) => unionConfig(migrate(config));

/** The widgets of a config (migrated). A config without a page has none. */
export const widgetsOf = (config) => (config ? migrate(config).page?.widgets ?? [] : []);

/** The tabs of a config (migrated): [{ id, name }], at least one. */
export const tabsOf = (config) => (config ? migrate(config).page.tabs : [{ ...DEFAULT_TAB }]);

/** The catalog of the picker: each kind with the number of widgets of it that the board has. */
export function catalog(widgets) {
  return Object.values(KINDS).map(({ kind, name, description, tool, badge, integration }) => ({
    kind, name, description, tool, badge, integration, onBoard: widgets.filter((w) => w.kind === kind).length,
  }));
}
