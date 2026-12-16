// The layout of the board (board/layout-merge.js): the places of the cards that the user saved, and the default places.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeLayout, checkPlaces } from '../board/layout-merge.js';

const card = (key, x, y, w = 6, h = 4) => ({ key, pos: { x, y, w, h } });
const v1 = [card('a', 0, 0), card('b', 6, 0), card('c', 12, 0)];
const at = (m) => Object.fromEntries(Object.entries(m.places).map(([k, p]) => [k, [p.x, p.y, p.w, p.h].join(' ')]));
// What the file has after a save of the places that the board shows
const saved = (m, change = (places) => places) => ({ places: change(structuredClone(m.places)), defaults: m.defaults });

test('the first start: every card is in its default place', () => {
  const m = mergeLayout(v1, null);
  assert.deepEqual(at(m), { a: '0 0 6 4', b: '6 0 6 4', c: '12 0 6 4' });
  assert.equal(m.hidden, undefined, 'a deleted widget is gone: there is no list of hidden cards');
  assert.deepEqual(Object.keys(m.defaults), ['a', 'b', 'c']);
});

test('nothing changed: the saved places stay, also after the user moved or resized a card', () => {
  const first = mergeLayout(v1, null);
  const edited = saved(first, (p) => { p.a = { x: 0, y: 9, w: 24, h: 2 }; return p; });
  const m = mergeLayout(v1, edited);
  assert.deepEqual(at(m), { a: '0 9 24 2', b: '6 0 6 4', c: '12 0 6 4' });
});

test('a deleted widget is gone, the places of the others stay, a new widget goes to the bottom', () => {
  const edited = saved(mergeLayout(v1, null), (p) => { p.a = { x: 0, y: 9, w: 24, h: 2 }; return p; });
  // b is deleted (no card), and d is new
  const v2 = [card('d', 0, 0, 8, 5), card('a', 8, 0), card('c', 0, 4)];
  const m = mergeLayout(v2, edited);
  assert.deepEqual(at(m), { d: '0 11 8 5', a: '0 9 24 2', c: '12 0 6 4' }, 'a and c: where the user has them; d: under them');
  // the next load reads the layout of this save
  assert.deepEqual(at(mergeLayout(v2, saved(m))), at(m));
});

test('deleting a widget does not count as a change of the layout: the others follow the default places', () => {
  const first = saved(mergeLayout(v1, null), (p) => { delete p.b; return p; });
  const v2 = [card('a', 0, 0, 12, 4), card('c', 12, 0, 12, 4)];
  assert.deepEqual(at(mergeLayout(v2, first)), { a: '0 0 12 4', c: '12 0 12 4' });
});

test('a layout that the user never changed follows the new default layout', () => {
  const v2 = [card('a', 0, 0, 12, 4), card('b', 12, 0, 12, 4), card('c', 0, 4), card('d', 6, 4)];
  const m = mergeLayout(v2, saved(mergeLayout(v1, null)));
  assert.deepEqual(at(m), { a: '0 0 12 4', b: '12 0 12 4', c: '0 4 6 4', d: '6 4 6 4' });
});

test('a widget that is deleted leaves the board, and a widget with the same id comes back under the other cards', () => {
  const moved = saved(mergeLayout(v1, null), (p) => { p.a = { x: 0, y: 9, w: 24, h: 2 }; return p; });
  // b is off: the cards of the board are a and c
  const off = mergeLayout([card('a', 0, 0), card('c', 12, 0)], moved);
  assert.deepEqual(at(off), { a: '0 9 24 2', c: '12 0 6 4' });
  // on again: b is a new card (the save while it was off does not know it)
  const on = mergeLayout(v1, saved(off));
  assert.deepEqual(at(on), { a: '0 9 24 2', b: '6 11 6 4', c: '12 0 6 4' });
});

test('checkPlaces: only known cards, whole numbers, inside the 24 columns', () => {
  const keys = ['a', 'b'];
  assert.deepEqual(checkPlaces({ a: { x: 0, y: 0, w: 24, h: 3, extra: 1 } }, keys), { a: { x: 0, y: 0, w: 24, h: 3 } });
  for (const bad of [null, [], 'x', { z: { x: 0, y: 0, w: 1, h: 1 } }, { a: { x: 20, y: 0, w: 5, h: 1 } }, { a: { x: 0, y: 0, w: 0, h: 1 } },
    { a: { x: -1, y: 0, w: 1, h: 1 } }, { a: { x: 0.5, y: 0, w: 1, h: 1 } }, { a: { x: 0, y: 0, w: 1, h: '1' } }, { a: { x: 0, y: 0, w: 1, h: 1e6 } }, { a: null }]) {
    assert.throws(() => checkPlaces(bad, keys), (e) => e.status === 400, JSON.stringify(bad));
  }
});
