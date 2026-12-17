// The layout of the board: the places of the cards that the user saved, and the default places of the code.
// Pure functions, no browser and no Node API: the server and the tests import this file, the page can too.
//
// The rules:
// - A widget that the user deleted is gone: the widget list (config.json) has no card for it. A new card (one that
//   has no saved place) goes to the bottom.
// - A layout that the user never changed follows the new default places.
// - Without a saved layout, every card is in its default place.
//
// Saved layout of a tab: { places: { <key>: { x, y, w, h } }, defaults: { <key>: { x, y, w, h } } }.
// - places: the cards that are shown, where the user put them.
// - defaults: the default places of all cards at the time of the last save. With it, the next load can tell a layout
//   that the user changed from one that still is the default (every card of defaults is in places, in its default place).
//
// The file has one layout for each tab: { tabs: { <tabId>: { places, defaults } } }. A file from before the tabs ({ places,
// defaults }) is the layout of the first tab. mergeLayout works on one tab: a new widget goes to the bottom of its own tab.
export const COLUMNS = 24;
const MAX_ROWS = 400;

const place = (p) => ({ x: p.x, y: p.y, w: p.w, h: p.h });
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * Puts the default places and the saved layout together.
 * - cards: [{ key, pos }] the cards that are on, in their default places.
 * - saved: the saved layout, or null.
 * Returns { places, defaults }. defaults: save it with
 * the places (see above).
 */
export function mergeLayout(cards, saved) {
  const defaults = Object.fromEntries(cards.map((c) => [c.key, place(c.pos)]));
  const before = saved?.defaults && saved?.places ? saved : null;
  // untouched: every card of the last save that is still on the board is there, in its default place (a deleted
  // widget has no card: its place does not count)
  const current = new Set(cards.map((c) => c.key));
  const untouched = !!before && Object.entries(before.defaults).every(([key, d]) => !current.has(key) || same(before.places[key], d));
  let bottom = Math.max(0, ...Object.values(before?.places ?? {}).map((p) => p.y + p.h));
  const places = {};
  for (const { key, pos } of cards) {
    const mine = before?.places[key];
    if (!before || untouched) places[key] = place(pos); // the first start, or the user never changed the layout
    else if (mine) places[key] = place(mine);
    else {
      // a new card: under the other cards
      places[key] = { ...place(pos), y: bottom };
      bottom += pos.h;
    }
  }
  return { places, defaults };
}

/**
 * Checks the places that come from a browser: only known keys, whole numbers, inside the grid.
 * Returns the places, or throws an Error with `status` 400.
 */
export function checkPlaces(places, keys) {
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  if (!places || typeof places !== 'object' || Array.isArray(places)) throw bad('places must be an object.');
  const out = {};
  for (const [key, p] of Object.entries(places)) {
    if (!keys.includes(key)) throw bad(`Unknown card: ${key}`);
    const ok = p && ['x', 'y', 'w', 'h'].every((n) => Number.isInteger(p[n]));
    if (!ok || p.x < 0 || p.y < 0 || p.w < 1 || p.h < 1 || p.x + p.w > COLUMNS || p.y + p.h > MAX_ROWS) throw bad(`A wrong place for the card ${key}.`);
    out[key] = place(p);
  }
  return out;
}

/** The saved layout of one tab from the file (the new shape, or the old one, which is the layout of the first tab), or null. */
export function tabLayout(file, tabId, firstId) {
  if (!file || typeof file !== 'object') return null;
  if (file.tabs && typeof file.tabs === 'object') return file.tabs[tabId] ?? null;
  return tabId === firstId && file.places ? { places: file.places, defaults: file.defaults } : null;
}

/** The file with the layout of one tab replaced. The other tabs stay; an old file becomes the layout of the first tab. */
export function withTabLayout(file, tabId, layout, firstId) {
  const tabs = file?.tabs && typeof file.tabs === 'object' ? { ...file.tabs } : {};
  if (!file?.tabs && file?.places && firstId) tabs[firstId] = { places: file.places, defaults: file.defaults };
  tabs[tabId] = layout;
  return { tabs };
}
