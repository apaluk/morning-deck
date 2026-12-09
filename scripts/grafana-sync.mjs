// Puts the dashboard into Grafana through its HTTP API, and keeps the layout of the user.
//
// Grafana does not load the dashboard from a file (provisioning): a provisioned dashboard is replaced each time its
// file changes, so a layout that the user made in Grafana would be lost with each update of this repo. Instead:
// - grafana/live/morning-deck.json (from `npm run grafana` and the setup: the panels that are on in config.json) is the
//   source: the cards and their default places. Without it, grafana/dashboards/morning-deck.json (all panels).
//   A card of a panel that is off is not in the source, so it leaves; when the panel is on again, it comes back as a new card.
// - The user moves, resizes and removes cards in Grafana (Edit → Save). Grafana keeps that in its database.
// - syncDashboard reads the dashboard of Grafana, puts the cards of the source into the places of the user, and
//   saves it again. A card that the user removed stays away. A new card of the source goes to the bottom.
//
// The hidden variable `mdk_layout` of the saved dashboard remembers what was saved: a hash of the source, and for each
// card its key, panel id and default place. With it, the next sync can tell a removed card from a new card, and a
// layout that the user changed from one that still is the default (that one follows the new default places of the
// source). The hash tells if the source changed: Grafana rewrites the JSON when the user saves, so the saved
// dashboard cannot be compared with the source. Without a change, the sync saves nothing, so it does not disturb a
// user who is editing the dashboard in Grafana.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DASHBOARD_FILE, LIVE_FILE } from './grafana.mjs';

/** The source: the board of the panels that are on (grafana/live, from config.json), else all panels. */
export const boardFile = () => (existsSync(LIVE_FILE) ? LIVE_FILE : DASHBOARD_FILE);

export const LAYOUT_VAR = 'mdk_layout';
const pos = (g) => [g.x, g.y, g.w, g.h];
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The text of the variable: `<hash>;` and `key:id:x:y:w:h` for each card, with commas. Keys are letters, digits and `-`. */
const layoutText = (hash, cards) => hash + ';' + cards.map((c) => [c.key, c.id, ...c.place].join(':')).join(',');
function readLayout(dashboard) {
  const text = dashboard?.templating?.list?.find((v) => v.name === LAYOUT_VAR)?.query;
  if (typeof text !== 'string' || !text.includes(';')) return null;
  const cards = new Map();
  cards.hash = text.slice(0, text.indexOf(';'));
  for (const part of text.slice(text.indexOf(';') + 1).split(',')) {
    const [key, ...n] = part.split(':');
    const num = n.map(Number);
    if (!key || num.length !== 5 || num.some((v) => !Number.isFinite(v))) return null;
    cards.set(key, { id: num[0], place: num.slice(1) });
  }
  return cards;
}

/** The card keys of the source. Each panel of the source has `mdk: { key }` (scripts/grafana.mjs). */
export const sourceKeys = (source) => source.panels.map((p) => p.mdk.key);

/**
 * The dashboard to save in Grafana.
 * - source: the generated dashboard. current: the dashboard that Grafana has now, or null.
 * - variables: values for constant variables of the source, for example { setup_url }.
 * Returns { dashboard, changed }. changed: the dashboard of Grafana must be saved.
 */
export function mergeDashboard(source, current, { variables = {} } = {}) {
  const before = readLayout(current);
  // Panels of the user can be inside rows that the user made
  const now = new Map((current?.panels ?? []).flatMap((p) => [p, ...(p.panels ?? [])]).map((p) => [p.id, p]));
  // The layout is still the default when every card of the last save is there, in its default place
  const untouched = !!before && [...before.values()].every((c) => now.has(c.id) && now.get(c.id).gridPos && same(pos(now.get(c.id).gridPos), c.place));
  let bottom = Math.max(0, ...[...now.values()].map((p) => (p.gridPos?.y ?? 0) + (p.gridPos?.h ?? 0)));

  const panels = [];
  const cards = [];
  for (const { mdk, ...panel } of source.panels) {
    const old = before?.get(mdk.key);
    const mine = old && !untouched ? now.get(old.id) : null;
    let gridPos = null;
    if (!before || untouched) gridPos = panel.gridPos; // the first save, or the user never changed the layout
    else if (mine?.gridPos) gridPos = mine.gridPos;
    else if (!old) {
      // a new card of the source: under the other cards. A card that the user removed (old, but not there) stays away.
      gridPos = { ...panel.gridPos, y: bottom };
      bottom += panel.gridPos.h;
    }
    cards.push({ key: mdk.key, shown: !!gridPos, id: panel.id, place: pos(panel.gridPos) });
    if (gridPos) panels.push({ ...panel, gridPos: { x: gridPos.x, y: gridPos.y, w: gridPos.w, h: gridPos.h } });
  }

  const hash = createHash('sha1').update(JSON.stringify([source, variables])).digest('hex').slice(0, 12);
  const text = layoutText(hash, cards);
  // Save when the source is new, or when a card must come. A card that the user moved or removed is no change.
  const there = (c) => (before.has(c.key) ? now.has(before.get(c.key).id) : false);
  const changed = !before || before.hash !== hash || cards.some((c) => c.shown !== there(c));
  const list = (source.templating?.list ?? []).filter((v) => v.name !== LAYOUT_VAR)
    .map((v) => (v.type === 'constant' && variables[v.name] ? { ...v, query: variables[v.name], current: { text: variables[v.name], value: variables[v.name] } } : v));
  list.push({ name: LAYOUT_VAR, type: 'constant', hide: 2, skipUrlSync: true, query: text, current: { text, value: text } });
  return {
    dashboard: { ...source, editable: true, panels, templating: { ...source.templating, list } },
    changed,
  };
}

/** A small client for the Grafana HTTP API, with the admin user. Errors have `status`. */
export function grafanaApi({ url, user = 'admin', password, fetchImpl = (...a) => fetch(...a) }) {
  const headers = { Authorization: 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' };
  return async (method, path, body) => {
    let res;
    try {
      res = await fetchImpl(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw Object.assign(new Error(`Grafana does not answer at ${url} (${e.message}).`), { status: 0 });
    }
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`Grafana: ${method} ${path} → HTTP ${res.status}: ${text.slice(0, 200)}`), { status: res.status });
    return text ? JSON.parse(text) : {};
  };
}


/**
 * Reads the dashboard of Grafana, merges it with the source and saves it when something changed.
 * Returns { saved }. `api` is a grafanaApi; `file` is the source dashboard.
 */
export async function syncDashboard({ api, file = boardFile(), variables }) {
  const source = JSON.parse(readFileSync(file, 'utf8'));
  const found = await api('GET', `/api/dashboards/uid/${source.uid}`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  const current = found?.dashboard ?? null;
  const { dashboard, changed } = mergeDashboard(source, current, { variables });
  if (!changed) return { saved: false };
  await api('POST', '/api/dashboards/db', { dashboard: { ...dashboard, id: null, version: current?.version }, overwrite: true, message: 'Morning Deck setup' });
  // The start page of Grafana: this dashboard, not the read-only copy of the file
  await api('PATCH', '/api/org/preferences', { homeDashboardUID: source.uid }).catch(() => {});
  return { saved: true };
}
