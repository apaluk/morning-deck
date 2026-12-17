// The page of the board. It draws the cards of the dashboard:
// - /api/board has the cards: key, place, templates and scripts (board/cards and integrations/<name>/).
// - /api/cards has the rows of each card (the server runs the card queries).
// - Each card is drawn with Handlebars, with the helpers of board/ui/ui.js (Board UI) and board/cards/helpers.js. Then its script runs. The scripts
//   and helpers use a `context` object (context.element, context.handlebars, context.data and context.board). makeContext builds it.
// - Gridstack moves and resizes the cards (24 columns). The layout goes to /api/layout when the user selects Save in the edit mode.
// - Edit board: a toolbar on each widget (move, edit, remove), the Add widget tile, and the Setup panel (board/setup-panel.js).
//   The Board settings panel (board/board-settings.js) opens from the header. Both talk to the setup service through /api/setup/*.
// - The expanded view: ?viewPanel=panel-<id> shows one card on the whole page (the helpers expanded and viewUrl).
import { el, icon, btn, iconBtn, gripHandle, toolbar, confirmOverlay, popover, addTile, kindLogo } from '/ui/parts.js';

const REFRESH_MS = 5 * 60 * 1000;
const ADD_ID = '__add'; // the grid item of the "Add widget" tile
const DRAFT_KEY = 'md-layout-draft'; // sessionStorage: the places that the user moved in the edit mode and did not save yet
const ROW = 38; // a row of the grid: 30 px and an 8 px gap
const $ = (id) => document.getElementById(id);

const get = async (path) => {
  const res = await fetch(path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
};
const send = async (method, path, body) => {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
};
const showError = (msg) => { $('err').hidden = !msg; $('err').textContent = msg || ''; };

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const params = new URLSearchParams(window.location.search);
const board = await get('/api/board');
const { vars } = board;
const cards = new Map(board.cards.map((c) => [c.key, { ...c, rows: [], error: null, cleanup: null, box: null }]));
// Board UI (board/ui/ui.js) first, then the helpers of the widgets: both get the same context
const helpers = [await (await fetch('/ui/ui.js')).text(), await (await fetch('/cards/helpers.js')).text()];

// The variables of the dashboard. They are in the address as var-range and var-platform.
const pick = (name, list, fallback) => (list.some(([v]) => v === params.get(`var-${name}`)) ? params.get(`var-${name}`) : fallback);
const state = {
  range: pick('range', vars.ranges, vars.rangeDefault),
  platform: pick('platform', vars.platforms, vars.platformDefault),
};
const variable = (name) => ({ ...state, action_url: vars.action_url })[name];

// ---- Helpers of the edit mode (defined before the board starts)
const narrow = window.matchMedia('(max-width: 1099.98px)');
const widgetCards = () => [...cards.values()].filter((c) => c.kind);
const nameOf = (card) => card.title || card.name;
// After a change of the widgets the page loads again. The edit mode stays on (the page remembers it for one load).
let reloading = false;
const reloadEditing = () => { reloading = true; window.sessionStorage.setItem('md-edit', '1'); window.location.reload(); };

// ---- The context of a card, what the scripts and helpers of the cards get ----------------------------------------------------
function makeContext(card, hb) {
  return {
    element: card.box,
    handlebars: hb,
    data: card.rows,
    board: {
      theme: { isDark: dark.matches },
      refresh: () => refresh(),
      // The scripts of the range chooser and the sprint chips set `var-range` and `var-platform`
      setVars: (values) => {
        const url = new URL(window.location.href);
        const changed = new Set();
        for (const [k, v] of Object.entries(values)) {
          const name = k.replace(/^var-/, '');
          if (name in state) {
            if (state[name] !== v) changed.add(name);
            state[name] = v;
            url.searchParams.set(k, v);
          }
        }
        window.history.replaceState(null, '', url);
        // only the cards whose query uses a changed variable load again
        const keys = mounted().filter((c) => (c.vars ?? []).some((name) => changed.has(name))).map((c) => c.key);
        return keys.length ? refresh(keys) : Promise.resolve();
      },
      replaceVariables: (text) => String(text).replace(/\$\{(\w+)\}/g, (all, name) => variable(name) ?? all),
    },
  };
}

// Draws a card from its rows: the template, or the empty one when there are no rows. Then its script runs.
function draw(card) {
  // a widget that the Setup panel previews keeps the preview until the panel closes
  if (!card.box || card.hold) return;
  card.cleanup?.();
  card.cleanup = null;
  const box = card.box;
  const scrollTop = box.scrollTop;
  const hb = window.Handlebars.create();
  const context = makeContext(card, hb);
  try {
    for (const source of helpers) new Function('context', source)(context);
    const failed = !!card.error;
    const html = hb.compile(failed || !card.rows.length ? card.emptyTemplate : card.template)({ data: card.rows });
    box.firstElementChild.innerHTML = html + (failed ? `<div class="card-err">${escapeHtml(card.error)}</div>` : '');
    if (card.script) {
      const cleanup = new Function('context', card.script)(context);
      if (typeof cleanup === 'function') card.cleanup = cleanup;
    }
  } catch (e) {
    console.error(`Morning Deck: the widget ${card.key} failed`, e);
    box.firstElementChild.innerHTML = `<div class="card-err">This widget could not be drawn: ${escapeHtml(e.message)}</div>`;
  }
  box.scrollTop = scrollTop;
}
const escapeHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The box of a card: two layers (the scroll box, and .card-row that cards.css knows)
function boxOf(parent) {
  const box = document.createElement('div');
  box.className = 'card-box';
  box.innerHTML = '<div class="card-row"></div>';
  parent.appendChild(box);
  return box;
}

// ---- The data ---------------------------------------------------------------------------------------------------
// Loads the rows of some cards and draws each card when its own answer arrives. Each card has its own request, and all the
// requests run at once. A card keeps the number of its latest request: the answer of an older request is dropped.
async function load(keys) {
  const results = await Promise.allSettled(keys.map(async (key) => {
    const card = cards.get(key);
    if (!card) return;
    const mine = (card.seq = (card.seq ?? 0) + 1);
    const q = new URLSearchParams({ range: state.range, platform: state.platform, only: key });
    let answer;
    try {
      answer = (await get(`/api/cards?${q}`)).cards.find((a) => a.key === key);
    } catch (e) {
      if (mine !== card.seq) return;
      card.error = e.message;
      draw(card);
      throw e;
    }
    if (mine !== card.seq || !answer) return;
    card.rows = answer.rows ?? [];
    card.error = answer.error ?? null;
    draw(card);
  }));
  // one failed card shows its error on the card; the page-level error is for the case that every request failed
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length && failed.length === results.length) throw failed[0].reason;
}
const mounted = () => [...cards.values()].filter((c) => c.box);

// Loads the given cards (all the mounted cards without keys). The button is busy until every request is settled.
let pending = 0;
async function refresh(keys = mounted().map((c) => c.key)) {
  const button = $('refresh');
  pending += 1;
  button.classList.add('busy');
  try {
    showError('');
    await load(keys);
  } catch (e) {
    showError(`The widgets could not be loaded: ${e.message}`);
  } finally {
    pending -= 1;
    if (!pending) button.classList.remove('busy');
  }
}

// ---- The expanded view ------------------------------------------------------------------------------------------
const viewPanel = params.get('viewPanel');
if (viewPanel) {
  document.body.classList.add('full');
  const card = [...cards.values()].find((c) => `panel-${c.id}` === viewPanel);
  const host = $('full');
  host.hidden = false;
  $('grid').hidden = true;
  if (!card) {
    const here = new URL(window.location.href);
    here.searchParams.delete('viewPanel');
    host.innerHTML = `<div class="full-card"><div class="ui-back"><a class="ui-link-btn" href="${escapeHtml(here.pathname + here.search)}">← Back to the board</a></div><p class="muted">This widget is not on the board.</p></div>`;
  } else {
    const frame = document.createElement('div');
    frame.className = 'full-card';
    host.appendChild(frame);
    card.box = boxOf(frame);
    refresh();
    window.setInterval(() => refresh(), REFRESH_MS);
  }
} else {
  await start();
}

// ---- The board --------------------------------------------------------------------------------------------------
async function start() {
  const layout = await get('/api/layout');
  const gridEl = $('grid');

  // The range chooser is in the header
  const range = [...cards.values()].find((c) => c.header);
  if (range) range.box = boxOf($('range-host'));
  $('refresh').addEventListener('click', () => refresh());

  // The items of the grid, in reading order (the order of the stacked cards on a phone)
  const placed = [...cards.values()].filter((c) => layout.places[c.key]);
  placed.sort((a, b) => layout.places[a.key].y - layout.places[b.key].y || layout.places[a.key].x - layout.places[b.key].x);
  const itemOf = (card, p) => {
    const item = document.createElement('div');
    item.className = 'grid-stack-item' + (card.transparent ? ' transparent' : '');
    item.setAttribute('gs-id', card.key);
    for (const [k, v] of Object.entries(p)) item.setAttribute(`gs-${k}`, String(v));
    item.innerHTML = '<div class="grid-stack-item-content"></div>';
    const content = item.firstElementChild;
    card.box = boxOf(content);
    // The toolbar of a widget: move, edit, remove. The notification panel has no toolbar (it has no settings): only the drag.
    if (card.kind) {
      content.appendChild(toolbar(
        gripHandle(),
        iconBtn({ icon: 'pencil', title: 'Edit this widget', onClick: () => openSetup({ widget: card.key }) }),
        iconBtn({ icon: 'trash', title: 'Remove this widget', cls: 'danger', onClick: () => askRemove(card, content) }),
      ));
    }
    return item;
  };
  for (const card of placed) gridEl.appendChild(itemOf(card, layout.places[card.key]));

  const grid = window.GridStack.init({ column: 24, cellHeight: ROW, margin: 4, float: false, staticGrid: true, animate: true, handle: '.grid-stack-item-content' }, gridEl);

  // The places of the cards. A move or a resize in the edit mode is a draft (sessionStorage). Save writes it to the server.
  const placesNow = () => Object.fromEntries(grid.getGridItems().filter((item) => item.gridstackNode.id !== ADD_ID).map((item) => [item.gridstackNode.id, { x: item.gridstackNode.x, y: item.gridstackNode.y, w: item.gridstackNode.w, h: item.gridstackNode.h }]));
  let saved = layout.places; // the places on the server: Discard goes back to them
  let quiet = false; // true while the code moves the items itself: the 'change' event is not a move of the user
  const samePlace = (p, q) => !!p && !!q && p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
  const changeCount = () => Object.entries(placesNow()).filter(([key, p]) => saved[key] && !samePlace(p, saved[key])).length;
  const clearDraft = () => window.sessionStorage.removeItem(DRAFT_KEY);
  const showCount = () => {
    const n = narrow.matches ? 0 : changeCount();
    const chip = $('edit-count');
    chip.hidden = n === 0;
    chip.textContent = `${n} ${n === 1 ? 'change' : 'changes'}`;
    return n;
  };
  // Keeps the draft in step with the grid: no change, no draft
  const syncDraft = () => {
    if (showCount() === 0) clearDraft();
    else window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(placesNow()));
  };
  grid.on('change', () => { if (!quiet && document.body.classList.contains('editing')) syncDraft(); });
  const itemOfKey = (key) => grid.getGridItems().find((item) => item.gridstackNode.id === key && key !== ADD_ID);
  // Puts the items on the given places (a place of a key that is not on the board is left out)
  const moveItems = (places) => {
    quiet = true;
    grid.batchUpdate();
    try {
      for (const [key, p] of Object.entries(places)) {
        const item = itemOfKey(key);
        if (item && [p?.x, p?.y, p?.w, p?.h].every(Number.isFinite)) grid.update(item, { x: p.x, y: p.y, w: p.w, h: p.h });
      }
    } finally {
      grid.batchUpdate(false); // the end of the batch (this Gridstack has no commit())
      quiet = false;
    }
  };
  const applyDraft = () => {
    try {
      const draft = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? 'null');
      if (draft && typeof draft === 'object') moveItems(draft);
    } catch { clearDraft(); }
  };

  // ---- Remove: the question is on the widget itself
  function askRemove(card, content) {
    if (content.querySelector('.ui-confirm')) return;
    const overlay = confirmOverlay({
      title: `Remove "${nameOf(card)}"?`,
      text: 'The widget goes from the board. Your data stays. You can add the widget again.',
      confirmText: 'Remove',
      onCancel: () => overlay.remove(),
      onConfirm: async () => {
        await send('DELETE', `/api/setup/widgets/${encodeURIComponent(card.key)}`);
        reloadEditing();
      },
    });
    content.appendChild(overlay);
  }

  // ---- Add widget: a tile at the end of the widgets, and a picker under it. The tile is a locked item of the grid in the
  // widget area (right of the notification panel), under the last widget. The preview of a new widget takes its place.
  // It is not a place of the layout: placesNow() leaves it out.
  const addHost = $('add-host');
  const previewHost = $('preview-host');
  let picker = null;
  const tile = addTile({ onClick: () => openPicker() });
  addHost.appendChild(tile);
  const addItem = el('div', { class: 'grid-stack-item add-item' }, el('div', { class: 'grid-stack-item-content' }, addHost, previewHost));
  const TILE_SIZE = { w: 6, h: 3 };
  // The left column of the widget area: right of the notification panel when it is on the left
  const widgetLeft = () => {
    const brief = grid.getGridItems().find((item) => item.gridstackNode.id === 'brief')?.gridstackNode;
    return brief && brief.x === 0 && brief.w < 24 ? brief.w : 0;
  };
  const showAddItem = (on) => {
    if (on && !addItem.gridstackNode) {
      // The row under the lowest widget in the columns of the tile (a locked item does not move up by itself)
      const x = widgetLeft();
      const y = Math.max(0, ...grid.getGridItems().map((item) => item.gridstackNode)
        .filter((n) => n.id !== ADD_ID && n.x < x + TILE_SIZE.w && n.x + n.w > x).map((n) => n.y + n.h));
      const opts = { id: ADD_ID, x, y, ...TILE_SIZE, 'no-move': true, 'no-resize': true, locked: true };
      for (const [k, v] of Object.entries(opts)) addItem.setAttribute(`gs-${k}`, String(v));
      gridEl.appendChild(addItem);
      grid.makeWidget(addItem);
    } else if (!on && addItem.gridstackNode) {
      grid.removeWidget(addItem, false);
      addItem.remove();
    }
  };
  const sizeAddItem = (size) => { if (addItem.gridstackNode) grid.update(addItem, { ...size, x: Math.min(widgetLeft(), 24 - size.w) }); };
  function openPicker() {
    if (picker) return;
    tile.classList.add('on');
    const input = el('input', { type: 'search', placeholder: 'Search widgets', 'aria-label': 'Search widgets' });
    const list = el('div', { class: 'ui-pick-list' });
    const fill = () => {
      const q = input.value.trim().toLowerCase();
      const shown = board.kinds.filter((k) => !q || [k.name, k.description, k.tool].some((t) => String(t ?? '').toLowerCase().includes(q)));
      list.replaceChildren(...(shown.length ? shown.map((k) => {
        const n = widgetCards().filter((c) => c.kind === k.kind).length;
        return el('button', { type: 'button', class: 'ui-pick', on: { click: () => { picker.close(); openSetup({ kind: k.kind }); } } },
          kindLogo(k.badge),
          el('span', { class: 'ui-pick-text' }, el('span', { class: 'ui-pick-name', text: k.name }), el('span', { class: 'ui-pick-desc', text: `${k.description ?? ''}${k.tool ? ` · ${k.tool}` : ''}` })),
          n ? el('span', { class: 'ui-pick-count', text: `${n} on board` }) : null);
      }) : [el('div', { class: 'muted', text: 'No widget matches.' })]));
    };
    input.addEventListener('input', fill);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') list.querySelector('.ui-pick')?.click(); });
    fill();
    picker = popover({ anchor: tile, parent: addHost, content: [el('div', { class: 'ui-search' }, icon('search'), input), list], onClose: () => { picker = null; tile.classList.remove('on'); } });
    input.focus();
  }

  // ---- The Setup panel and the Board settings panel: loaded when they are needed
  const sheetContext = () => ({ get, send, showError, cards, board, params: () => ({ range: state.range, platform: state.platform }), preview, onSaved: reloadEditing });
  let sheet = null;
  async function openSheet(load) {
    sheet?.close();
    sheet = null;
    try {
      sheet = await load();
      document.body.classList.add('sheet-open');
    } catch (e) {
      showError(`The panel could not open: ${e.message}`);
    }
  }
  const onSheetClose = () => { document.body.classList.remove('sheet-open'); sheet = null; };
  const openSetup = (target) => openSheet(async () => (await import('/setup-panel.js')).openSetupPanel({ ...sheetContext(), ...target, onClose: onSheetClose }));
  $('settings').addEventListener('click', () => openSheet(async () => (await import('/board-settings.js')).openBoardSettings({ ...sheetContext(), onClose: onSheetClose })));

  // ---- The preview of the Setup panel: the widget with the settings that are not saved yet
  const preview = (() => {
    let slot = null;
    let target = null;
    const clear = () => {
      if (target) { target.hold = false; draw(target); }
      slot?.remove();
      slot = null;
      target = null;
      if (!previewHost.hidden) {
        previewHost.hidden = true;
        addHost.hidden = false;
        sizeAddItem(TILE_SIZE);
        if (!document.body.classList.contains('editing')) showAddItem(false);
      }
      document.querySelectorAll('.preview-slot').forEach((n) => n.classList.remove('preview-slot'));
      document.querySelectorAll('.preview-tag').forEach((n) => n.remove());
    };
    return {
      // result: the answer of /api/preview ({ card, rows } or { card, error }). widgetId: the widget that the panel edits.
      show(result, widgetId) {
        const existing = widgetId ? cards.get(widgetId) : null;
        const drawn = { ...result.card, rows: result.rows ?? [], error: result.error ?? null, cleanup: null };
        if (existing?.box) {
          if (!target) {
            clear();
            target = existing;
            drawn.cleanup = existing.cleanup;
            const item = existing.box.closest('.grid-stack-item');
            item.classList.add('preview-slot');
            item.appendChild(el('span', { class: 'preview-tag', text: 'EDITING' }));
            item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
          existing.hold = false;
          drawn.box = existing.box;
          draw(drawn);
          existing.cleanup = drawn.cleanup;
          existing.hold = true;
        } else {
          if (!slot) {
            slot = el('div', { class: 'preview-frame preview-slot' }, el('span', { class: 'preview-tag', text: 'PREVIEW' }));
            previewHost.replaceChildren(slot);
            previewHost.hidden = false;
            addHost.hidden = true;
            showAddItem(true);
            // the base size of the kind, in the place of the tile
            const [w, h] = board.kinds.find((k) => k.kind === result.card?.kind)?.size ?? [9, 6];
            sizeAddItem({ w, h });
            addItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
          if (!slot.preview) slot.preview = boxOf(slot);
          drawn.box = slot.preview;
          draw(drawn);
        }
      },
      hide: clear,
    };
  })();

  // ---- The edit mode
  const editing = () => document.body.classList.contains('editing');
  const setEditing = (on) => {
    document.body.classList.toggle('editing', on);
    $('edit').setAttribute('aria-pressed', String(on));
    $('edit').hidden = on; // Discard and Save of the edit bar close the edit mode
    $('editbar').hidden = !on;
    closeConfirm();
    showAddItem(on);
    // a tablet and a phone have no drag grid: the widgets can be edited and removed, not moved
    grid.setStatic(!on || narrow.matches);
    if (on) showCount();
    else { picker?.close(); sheet?.close(); }
  };
  narrow.addEventListener('change', () => { grid.setStatic(!editing() || narrow.matches); if (editing()) showCount(); });
  $('edit').addEventListener('click', () => setEditing(true));
  $('discard').prepend(icon('x'));
  $('save').prepend(icon('check'));

  // Save: the places go to the server once. No change: the edit mode closes.
  async function save() {
    const places = placesNow();
    if (changeCount() === 0) { clearDraft(); return setEditing(false); }
    $('save').disabled = true;
    try {
      showError('');
      await send('PUT', '/api/layout', { places });
      saved = places;
      clearDraft();
      setEditing(false);
    } catch (e) {
      showError(`The layout is not saved: ${e.message}`);
    } finally {
      $('save').disabled = false;
    }
  }
  $('save').addEventListener('click', save);

  // Discard: no change closes the edit mode at once. With changes, the edit bar asks first.
  const confirmRow = $('edit-confirm');
  function closeConfirm() {
    confirmRow.hidden = true;
    confirmRow.replaceChildren();
    $('edit-main').hidden = false;
  }
  function discard() {
    clearDraft();
    moveItems(saved);
    setEditing(false);
  }
  function askDiscard(n) {
    const keep = btn({ text: 'Keep editing', kind: 'ghost', onClick: closeConfirm });
    confirmRow.replaceChildren(
      icon('warning'),
      el('b', { text: `Discard ${n} ${n === 1 ? 'change' : 'changes'}?` }),
      el('span', { class: 'muted', text: 'The board goes back to how it was before you edited it.' }),
      el('span', { class: 'hdr-sp' }),
      keep,
      btn({ text: 'Discard', kind: 'danger', onClick: discard }));
    $('edit-main').hidden = true;
    confirmRow.hidden = false;
    keep.focus();
  }
  $('discard').addEventListener('click', () => {
    const n = changeCount();
    if (n === 0) { clearDraft(); setEditing(false); } else askDiscard(n);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !confirmRow.hidden) closeConfirm(); });
  // The browser asks before the page goes with changes that are not saved (a reload by the code for a widget is no question)
  window.addEventListener('beforeunload', (e) => {
    if (reloading || !editing() || changeCount() === 0) return;
    e.preventDefault();
    e.returnValue = '';
  });
  // An empty board starts the edit mode with the picker open. A page that a save loaded again keeps the edit mode.
  const empty = !widgetCards().length;
  $('welcome').hidden = !empty;
  // A page that a save loaded again keeps the edit mode and the draft. Any other load drops a draft that is left over.
  const resume = !!window.sessionStorage.getItem('md-edit');
  if (resume) applyDraft(); else clearDraft();
  if (empty || resume) setEditing(true);
  window.sessionStorage.removeItem('md-edit');
  if (empty) openPicker();

  // The theme: the cards are drawn again (the helper `mode` gives the class of the card)
  dark.addEventListener('change', () => mounted().forEach(draw));
  await refresh();
  window.setInterval(() => refresh(), REFRESH_MS);
}
