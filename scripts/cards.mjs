// The cards of the board: the SQL, the template, the script and the place of each card. scripts/board-server.mjs serves them
// (through scripts/board.mjs), and scripts/build.mjs uses briefSql for the morning message of n8n (messageSql).
//
// The board has one card for each widget of config.json → page.widgets (scripts/widgets.mjs), and the brief (what needs
// you now) on the left. The widgets flow into rows right of the brief.
// This module is the frame. Each integration brings its own parts in its folder integrations/<name>/ (docs/adding-an-integration.md):
// - card.mjs: the widget kinds: the query, the templates and the script of a widget, its size and its default place,
// - brief.mjs: its notifications (the brief items),
// - view.sql: the views that the query and the items read (scripts/db-views.mjs).
// The frame has the brief (the health lines, the sort and the limit of 8 items), the range chooser, the styles and
// helpers that all widgets share (board/cards) and the layout. A widget query gets the settings of its widget as $1.
// The range chooser (board/cards/range.hbs) sets the variable `range`. The alert limits are settings of each widget
// (settings.limits).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './n8n.mjs';
import { INTEGRATIONS, seedWidgets } from './widgets.mjs';
import { RANGES, RANGE_DEFAULT, daysAgo } from './card-kit.mjs';

export { RANGES, RANGE_DEFAULT };
const BRIEF_MAX = 8;
// brief.hbs has __VIEWS__: buildBoard puts a JSON list of the ids of the widgets that have a detail view there.
const BRIEF_VIEWS_MARK = '__VIEWS__';
export const ACTION_URL = 'http://localhost:5678/webhook/morning-deck/action';

// ---- The integrations (integrations/<name>/card.mjs and brief.mjs) ---------------------------------------------------------
const panelModule = async (name, file) => {
  const path = join(ROOT, 'integrations', name, file);
  return existsSync(path) ? import(pathToFileURL(path).href) : null;
};
/**
 * The board parts of each integration, in the order of the workflow: { name (the folder), dir, title (the name in
 * board_errors and board_updates), kinds (card.mjs), vars (card.mjs), ctes and items (brief.mjs) }.
 */
export const PARTS = (await Promise.all(Object.keys(INTEGRATIONS).map(async (name) => {
  const [card, brief] = await Promise.all([panelModule(name, 'card.mjs'), panelModule(name, 'brief.mjs')]);
  return { name, dir: join(ROOT, 'integrations', name), title: card?.name ?? null, kinds: card?.kinds ?? {}, vars: card?.vars ?? {}, ctes: brief?.ctes ?? [], items: brief?.items ?? [] };
})));
/** The widget kinds that have a card: kind → { size, order, detail, range, card, dir, integration }. */
const KIND_CARDS = Object.fromEntries(PARTS.flatMap((p) => Object.entries(p.kinds).map(([kind, def]) => [kind, { ...def, dir: p.dir, integration: p.name }])));

// ---- The cards (board/cards) --------------------------------------------------------------------
const CARDS = join(ROOT, 'board', 'cards');

// The icons of the brief items: Lucide SVG files (ISC license, board/cards/icons/LICENSE), from
// https://github.com/lucide-icons/lucide/tree/main/icons. The column ico of the brief query names the file.
// brief-icons.js (the script of the brief) draws the icons from the paths that this module gives it. The build turns each shape into a path (circle, ellipse, line and rect too; one path for each shape, because
// a path that starts with m has relative points after it), and cards.css gives the stroke (.ico svg).
const num = (el, name) => Number(new RegExp(`\\s${name}="([-\\d.]+)"`).exec(el)?.[1] ?? 0);
const shapePath = (el) => {
  const tag = /^<(\w+)/.exec(el)[1];
  const n = (a) => num(el, a);
  if (tag === 'path') return /\sd="([^"]*)"/.exec(el)[1].trim();
  if (tag === 'line') return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
  if (tag === 'circle' || tag === 'ellipse') {
    const [rx, ry] = tag === 'circle' ? [n('r'), n('r')] : [n('rx'), n('ry')];
    return `M${n('cx') - rx} ${n('cy')}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
  }
  if (tag === 'rect') {
    const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')];
    const r = Math.min(n('rx'), w / 2, h / 2);
    return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
  }
  throw new Error(`brief icon: unknown SVG element <${tag}>`);
};
export const briefIcons = () => {
  const dir = join(CARDS, 'icons');
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.svg')).sort().map((f) => {
    const body = readFileSync(join(dir, f), 'utf8').replace(/^[^]*?<svg[^>]*>|<\/svg>[^]*$/g, '');
    return [f.slice(0, -4), (body.match(/<\w+[^>]*>/g) ?? []).map(shapePath)];
  }));
};
// LF only: with git core.autocrlf the files are CRLF on Windows, and the cards must not depend on the platform.
// dir: the folder of the file (board/cards, or the folder of an integration).
const readCard = (file, dir = CARDS) => readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
// A template is one line: no indentation and no line breaks. The test pins that.
const squash = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).join('');
// The kind of a card: the class after `mdk` in its template (prs, cc, sla…)
const kindOf = (file, dir) => /class="mdk (\w+)/.exec(readCard(file, dir))?.[1] ?? '';

// Each card has its own title bar (class ui-title-bar of Board UI, the same on every card): the title on the left and the links on the
// right. A template can use __PANEL__: the id of its own card as a text (for the link that opens the detail view,
// ?viewPanel=panel-<id>), and __TITLE__: the title (it can have Handlebars, for example a version). The empty card (no
// rows) shows emptyTitle, a title without Handlebars.
// key: for the layout of the user (board/layout-merge.js): the id of the widget. It never changes: the place that a user
// gave a card is saved under it.
// name: the plain title, for the page and the tests.
// script: the script of the card (the page runs it after each render), without the helpers.
// dir: the folder of the template files (file and emptyFile): board/cards, or the folder of an integration.
const titleBar = (title) => (title ? `<div class="ui-title-bar"><span class="ui-title one">${title}</span></div>` : '');
function card(key, [x, y, w, h], sql, file, { title = '', emptyTitle = title, empty = 'Nothing here.', emptyFile, transparent = false, afterRender = '', name } = {}, dir = CARDS) {
  return {
    key,
    id: key,
    name: name || emptyTitle || (key === 'brief' ? 'Notification panel' : key),
    pos: { x, y, w, h },
    transparent,
    sql: sql.trim(),
    template: squash(readCard(file, dir)).replaceAll('__PANEL__', JSON.stringify(key)).replaceAll('__TITLE__', title),
    // the empty card keeps the class of its card, with `empty`: no card styles
    emptyTemplate: (emptyFile ? squash(readCard(emptyFile, dir)) : `<div class="mdk blank empty ${kindOf(file, dir)} {{mode}}">${titleBar(emptyTitle)}<div class="muted">${empty}</div></div>`).replaceAll('__TITLE__', emptyTitle),
    script: afterRender,
  };
}

// The names of the integrations in board_errors and board_updates → the widget kinds that show them
const panelKinds = (col, parts) => {
  const whens = parts.filter((p) => p.title && Object.keys(p.kinds).length).map((p) => `WHEN '${p.title}' THEN ARRAY[${Object.keys(p.kinds).map((k) => `'${k}'`).join(', ')}]`);
  return whens.length ? `CASE ${col} ${whens.join(' ')} ELSE ARRAY[]::text[] END` : 'ARRAY[]::text[]';
};

// The items of the frame: the health of the data. "No fresh data" names the columns of all items.
const frameItems = (parts) => [
  `SELECT 1 AS sev, '?' AS icon, 'refresh-cw-off' AS ico, 'No fresh data: ' || e.panel AS title, CASE WHEN count(*) > 1 THEN count(*) || ' errors · ' ELSE '' END || min(COALESCE(e.source, '') || ' · ' || left(e.message, 90)) AS sub, NULL AS url, 'bad' AS tone, 0 AS ord,
         w.id AS widget, 'err:' || e.panel AS ikey, 0 AS pref, w.pos
  FROM board_errors e JOIN w ON w.kind = ANY (${panelKinds('e.panel', parts)}) GROUP BY e.panel, w.id, w.pos`,
  `SELECT 1, '?', 'database', 'No data yet', 'The n8n workflow has not saved any data. Run it once.', NULL, 'bad', 0, NULL, 'nodata', 0, NULL
  WHERE NOT EXISTS (SELECT 1 FROM board_updates) AND EXISTS (SELECT 1 FROM w)`,
  `SELECT 2, '◷', 'clock-fading', 'Old data: ' || u.panel, 'The last n8n run was ' || ${daysAgo('u.generated_at').replace("'today'", "extract(hour FROM now() - u.generated_at)::int || ' hours'")} || ' ago', NULL, 'warn', 0,
         w.id, 'old:' || u.panel, 0, w.pos
  FROM board_updates u JOIN w ON w.kind = ANY (${panelKinds('u.panel', parts)}) WHERE u.generated_at < now() - interval '2 hours'`,
];

// The number of notifications of each severity, before the LIMIT: the switcher of the tabs shows them (a tab that is not open runs this query alone).
const NOTES_BY_TONE = ',\n  count(*) FILTER (WHERE tone = \'bad\') OVER () AS n_bad, count(*) FILTER (WHERE tone = \'warn\') OVER () AS n_warn, count(*) FILTER (WHERE tone = \'info\') OVER () AS n_info';
/**
 * The query of the brief: what needs you now, most urgent first. The items come from brief.mjs of each integration and
 * from the frame (frameItems). The brief card of the board runs it, and the morning message of the n8n workflow runs the
 * same query (messageSql), so the two always say the same. parts: the integrations (PARTS; the contract test runs the
 * items of one integration alone).
 * It has the variable ${range} (the window of the pipeline runs) and the parameter $1: the list of the widgets
 * [{ id, kind, settings }]. Each item comes from the widgets of its kind, with the alert limits of each widget. An item
 * that two widgets show is one item: the worst severity wins, and the first widget opens it.
 * widget: the id of the widget that opens the item (its detail view, when its kind has one), or NULL.
 * The brief opens that detail view from the title; url (the console) has the ↗ button.
 */
export const briefSql = (parts = PARTS, { counts = true } = {}) => `
WITH w AS (
  SELECT x->>'id' AS id, x->>'kind' AS kind, COALESCE(x->'settings', '{}'::jsonb) AS s, n AS pos
  FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(x, n)
)${parts.flatMap((p) => p.ctes).map((c) => `, ${c}`).join('')}, items AS (
  -- columns: sev, icon, ico, title, sub, url, tone, ord, widget, ikey (what the item is about), pref (which widget opens it first), pos
  ${[...frameItems(parts), ...parts.flatMap((p) => p.items)].join('\n  UNION ALL\n  ')}
), picked AS (
  -- One item for each thing: the worst severity, then the widget that comes first
  SELECT DISTINCT ON (ikey) * FROM items ORDER BY ikey, sev, pref, pos NULLS LAST
)
SELECT icon, title, sub, url, tone, count(*) OVER () AS total, CASE WHEN bool_or(tone = 'bad') OVER () THEN 'bad' WHEN bool_or(tone = 'warn') OVER () THEN 'warn' ELSE 'good' END AS verdict, widget, ico,
  (SELECT round(extract(epoch FROM max(generated_at)) * 1000) FROM board_updates) AS upd_ms,
  (SELECT panel FROM board_updates ORDER BY generated_at LIMIT 1) AS old_panel,
  (SELECT round(extract(epoch FROM min(generated_at)) * 1000) FROM board_updates) AS old_ms${counts ? NOTES_BY_TONE : ''}
FROM picked ORDER BY sev, ord, title LIMIT ${BRIEF_MAX}`;
/** The brief query for n8n: without variables, and without the counts of the tabs (the message does not use them). The range is the default of the range chooser. $1 is the widget list. */
export const messageSql = () => briefSql(PARTS, { counts: false }).trim().replaceAll('${range}', RANGE_DEFAULT);

// ---- The widgets ---------------------------------------------------------------------------------------------------
// The base size of a widget kind in the grid, [columns, rows] (card.mjs → size). The widgets flow into rows of 18
// columns (right of the brief) in the order of the list; a row shares its width in the ratio of the base widths.
export const BASE = Object.fromEntries(Object.entries(KIND_CARDS).map(([kind, def]) => [kind, def.size]));

// The title of a widget as safe template text: the text of the user is not HTML and not Handlebars
const literal = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');


/** The definition of a widget kind: the query, the template and the texts. widget: { settings }. */
/** The widgets that have a card (a kind that this module knows). */
const known = (widgets) => (widgets ?? []).filter((w) => w && typeof w.id === 'string' && KIND_CARDS[w.kind]);

/**
 * One card for one widget. The place is set by the caller (pos).
 * Returns the same shape as a card of buildBoard. Used by buildBoard and by the preview of the setup panel.
 */
export function widgetCard(widget, pos = { x: 0, y: 0, w: 9, h: 6 }) {
  const kind = KIND_CARDS[widget.kind];
  const def = kind.card(widget);
  const own = widget.title ? literal(widget.title) : '';
  const c = card(widget.id, [pos.x, pos.y, pos.w, pos.h], def.sql, def.file, {
    ...def.opts,
    ...(own ? { title: own, emptyTitle: own } : {}),
    name: widget.title || def.opts.emptyTitle || def.opts.title,
  }, kind.dir);
  return { ...c, kind: widget.kind, title: widget.title ?? '', settings: widget.settings ?? {} };
}

/**
 * The cards of the board.
 * - widgets: the widgets of the board ([{ id, kind, title?, settings }], config.json → page.widgets). Without it: one
 *   widget of each kind (the default board).
 * - enabled: only the widgets of these integrations (compatibility; config.page.panels).
 * Returns { cards, widgets, vars }. widgets: [{ id, kind, settings }], the parameter $1 of the brief. Each card: { key, id, name, kind, settings, pos: {x, y, w, h} | null, header, transparent,
 * sql, template, emptyTemplate, script }. key and id are the id of the widget (the brief has 'brief', the range chooser
 * 'range'). pos is null for the card of the header (the range chooser). The id is also the id of the detail view
 * (?viewPanel=panel-<id>). The brief has the SQL parameter $1 = the list of all widgets; a widget card has its
 * settings (card.settings).
 */
export function buildBoard({ widgets, enabled } = {}) {
  const base = widgets ?? defaultWidgets();
  const list = known(base).filter((w) => !enabled || enabled.includes(KIND_CARDS[w.kind].integration));
  const L = 6;

  // The widgets flow into rows: a row has the widgets that fit in 18 columns; it shares its width in the ratio of the
  // base widths, and its height is the highest base height.
  const width = 24 - L;
  const rows = [];
  for (const w of list) {
    const [bw] = BASE[w.kind];
    const row = rows.at(-1);
    if (row && row.sum + bw <= width) { row.items.push(w); row.sum += bw; } else rows.push({ items: [w], sum: bw });
  }
  const places = new Map();
  let y = 0;
  for (const row of rows) {
    const h = Math.max(...row.items.map((w) => BASE[w.kind][1]));
    let x = L;
    row.items.forEach((w, i) => {
      const cw = i === row.items.length - 1 ? 24 - x : Math.round((BASE[w.kind][0] * width) / row.sum);
      places.set(w.id, { x, y, w: cw, h });
      x += cw;
    });
    y += h;
  }

  // ---- The brief: always visible, on the left ---------------------------------------------------------------
  // The columns total and verdict are the same on every row. They are window functions, so they see ALL items before
  // the LIMIT: total ('+N more' under the items) and verdict ('bad' when any item is bad, else 'warn' when any is warn,
  // else 'good'; good and info items do not count). The card shows no verdict; the Teams message uses it.
  const brief = card('brief', [0, 0, rows.length ? L : 24, Math.max(y, 8)], briefSql(), 'brief.hbs', { emptyFile: 'brief-empty.hbs', transparent: true, afterRender: readCard('brief-icons.js').replace('__BRIEF_ICONS__', () => JSON.stringify(briefIcons())) });
  const cards = [brief];

  // ---- The range chooser: a segmented control above the widgets, for the widgets of the kinds with `range` (card.mjs) ------
  // It reads the current value of the variable `range` and sets it again on a click (board/cards/range.js).
  const rangeKinds = Object.keys(KIND_CARDS).filter((k) => KIND_CARDS[k].range && list.some((w) => w.kind === k));
  if (rangeKinds.length) {
    const c = card('range', [L, 0, 24 - L, 1], "SELECT '${range}' AS range", 'range.hbs', { transparent: true, afterRender: readCard('range.js') });
    // the title says which widgets use it: 'for Crashlytics and pipelines' in range.hbs
    if (rangeKinds.length === 1) c.template = c.template.replace('for Crashlytics and pipelines', `for ${KIND_CARDS[rangeKinds[0]].range}`);
    cards.push(c);
  }

  for (const w of list) cards.push(widgetCard(w, places.get(w.id)));

  // The brief opens the detail view of a widget (column `widget` of briefSql): the ids of the widgets that have one.
  const views = list.filter((w) => KIND_CARDS[w.kind].detail).map((w) => w.id);
  brief.template = brief.template.replaceAll(BRIEF_VIEWS_MARK, JSON.stringify(views));

  // widgets: the parameter $1 of the brief
  return {
    cards: cards.map((p) => ({ ...p, header: p.key === 'range', pos: p.key === 'range' ? null : { ...p.pos } })),
    widgets: list.map((w) => ({ id: w.id, kind: w.kind, settings: w.settings ?? {} })),
    vars: VARS,
  };
}

/** The default board: one widget of each kind (the ids of the old cards: they keep the saved places), in the order of card.mjs → order. */
export function defaultWidgets() {
  let config = { page: {} };
  for (const name of Object.keys(INTEGRATIONS)) config = seedWidgets(config, name);
  const order = (w) => KIND_CARDS[w.kind]?.order ?? 99;
  return config.page.widgets.filter((w) => KIND_CARDS[w.kind]).sort((a, b) => order(a) - order(b));
}

/**
 * The variables a query can have, with their values. Only these values go into SQL (an allow-list). range is the frame
 * (the range chooser); an integration adds its own in card.mjs → vars (the platform filter of the sprint).
 */
const PART_VARS = Object.fromEntries(PARTS.flatMap((p) => Object.entries(p.vars)));
export const VARS = {
  range: { values: RANGES.map(([v]) => v), default: RANGE_DEFAULT },
  ...Object.fromEntries(Object.entries(PART_VARS).map(([name, v]) => [name, { values: v.options.map(([value]) => value), default: v.default }])),
};
// The filter of the sprint widget: [value, name] (integrations/sprint/card.mjs). Empty without the sprint integration.
export const PLATFORMS = PART_VARS.platform?.options ?? [];
export const PLATFORM_DEFAULT = PART_VARS.platform?.default;
