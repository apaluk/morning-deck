// The layout of the board: the places of the cards that the user saved, and the default places of the code.
// Pure functions, no browser and no Node API: the server and the tests import this file, the page can too.
//
// The rules:
// - A card that the user removed stays away. A new card (one that was not there at the last save) goes to the bottom.
// - A layout that the user never changed follows the new default places.
// - Without a saved layout, every card is in its default place.
//
// Saved layout: { places: { <key>: { x, y, w, h } }, defaults: { <key>: { x, y, w, h } } }.
// - places: the cards that are shown, where the user put them.
// - defaults: the default places of ALL cards at the time of the last save. With it, the next load can tell a removed
//   card (in defaults, not in places) from a new card (in neither), and a layout that the user changed from one that
//   still is the default (every card of defaults is in places, in its default place).
export const COLUMNS = 24;
const MAX_ROWS = 400;

const place = (p) => ({ x: p.x, y: p.y, w: p.w, h: p.h });
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * Puts the default places and the saved layout together.
 * - cards: [{ key, pos }] the cards that are on, in their default places.
 * - saved: the saved layout, or null.
 * Returns { places, hidden, defaults }. hidden: the keys of the cards that the user removed. defaults: save it with
 * the places (see above).
 */
export function mergeLayout(cards, saved) {
  const defaults = Object.fromEntries(cards.map((c) => [c.key, place(c.pos)]));
  const before = saved?.defaults && saved?.places ? saved : null;
  // untouched: every card of the last save is there, in its default place
  const untouched = !!before && Object.entries(before.defaults).every(([key, d]) => same(before.places[key], d));
  let bottom = Math.max(0, ...Object.values(before?.places ?? {}).map((p) => p.y + p.h));
  const places = {};
  const hidden = [];
  for (const { key, pos } of cards) {
    const mine = before?.places[key];
    if (!before || untouched) places[key] = place(pos); // the first start, or the user never changed the layout
    else if (mine) places[key] = place(mine);
    else if (!(key in before.defaults)) {
      // a new card: under the other cards
      places[key] = { ...place(pos), y: bottom };
      bottom += pos.h;
    } else hidden.push(key); // the user removed it: it stays away
  }
  return { places, hidden, defaults };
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
