// The page of the board. It draws the cards of the dashboard:
// - /api/board has the cards: key, place, templates and scripts (board/cards and integrations/<name>/).
// - /api/cards has the rows of each card (the server runs the card queries).
// - Each card is drawn with Handlebars, with the helpers of board/ui/ui.js (Board UI) and board/cards/helpers.js. Then its script runs. The scripts
//   and helpers use a `context` object (context.element, context.handlebars, context.data and context.board). makeContext builds it.
// - Gridstack moves and resizes the cards (24 columns). The layout goes to /api/layout when the user selects Save in the edit mode.
// - Edit board: a toolbar on each widget (move, edit, remove), the Add widget tile, and the Setup panel (board/setup-panel.js).
//   The Board settings panel (board/board-settings.js) opens from the menu at the top right of the header. Both talk to the setup service through /api/setup/*.
// - The header: the age of the data, Refresh (it starts the sync, then loads the widgets again) and the Board menu
//   (Board settings, Edit board, the time of the next sync). The time range is in the header too, in line with the widgets.
// - The expanded view: ?viewPanel=panel-<id> shows one card on the whole page (the helpers expanded and viewUrl).
// - Tabs: one tab is one project (?tab=<id>). The title is the switcher when there are 2 or more tabs. The page draws the open tab
//   first, then loads the other tabs in the background (tabData), so a switch is instant and makes no request. The tabs of the
//   Edit tabs panel (board/tabs-panel.js) save at once.
import { el, icon, btn, iconBtn, gripHandle, toolbar, confirmOverlay, popover, menu, addTile, kindLogo } from '/ui/parts.js';
import { nextRun } from '/next-sync.js';

const REFRESH_MS = 5 * 60 * 1000;
const SYNC_TIMEOUT_MS = 180000; // after 3 minutes the board shows what the database has
const DATA_OLD_MS = 10 * 60000; // a source this much older than the newest data is named in the tooltip of the data age
const ADD_ID = '__add'; // the grid item of the "Add widget" tile
const DRAFT_KEY = 'md-layout-draft'; // sessionStorage (one key for each tab: md-layout-draft:<tab>): the places that the user moved in the edit mode and did not save yet
const ROW = 38; // a row of the grid: 30 px and an 8 px gap
const $ = (id) => document.getElementById(id);

// No session (it ended, or the user signed out in another window): the sign-in page
const signIn = () => { window.location.assign('/auth/login'); return new Promise(() => {}); };
const get = async (path) => {
  const res = await fetch(path);
  if (res.status === 401) return signIn();
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
};
const send = async (method, path, body) => {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 401) return signIn();
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
};
const showError = (msg) => { $('err').hidden = !msg; $('err').textContent = msg || ''; };

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const params = new URLSearchParams(window.location.search);
// The tab of the address (?tab=); the server takes the first tab when it is missing or unknown.
let board = await get(`/api/board${params.get('tab') ? `?${new URLSearchParams({ tab: params.get('tab') })}` : ''}`);
const { vars } = board;
let tabs = board.tabs; // [{ id, name }] in their order
let tabId = board.tab; // the open tab
const cards = new Map(board.cards.map((c) => [c.key, { ...c, rows: [], error: null, cleanup: null, box: null }]));
// Board UI (board/ui/ui.js) first, then the helpers of the widgets: both get the same context
const helpers = [await (await fetch('/ui/ui.js')).text(), await (await fetch('/cards/helpers.js')).text()];

// The variables of the dashboard. They are in the address as var-range and var-platform.
const pick = (name, list, fallback) => (list.some(([v]) => v === params.get(`var-${name}`)) ? params.get(`var-${name}`) : fallback);
const state = {
  range: pick('range', vars.ranges, vars.rangeDefault),
  platform: pick('platform', vars.platforms, vars.platformDefault),
};
const variable = (name) => state[name];

// What the page knows of the tabs. tabData: the tabs that are loaded, tab id → { board, layout, rows: Map(card key → { rows, error, sig }) }.
// sig is the value of the variables that the query of the card uses: rows of another range are not drawn on a switch.
// counts: the notifications of each severity in each tab, tab id → { counts: { bad, warn, info }, error? } (GET /api/tabs).
const tabData = new Map();
const loadingTabs = new Map();
const counts = new Map();
const sigOf = (card, values = state) => (card.vars ?? []).map((name) => `${name}=${values[name]}`).join('&');
const tabQuery = (id, extra = {}) => `?${new URLSearchParams({ tab: id, ...extra })}`;
const draftKey = () => `${DRAFT_KEY}:${tabId}`;

// ---- Helpers of the edit mode (defined before the board starts)
const narrow = window.matchMedia('(max-width: 1099.98px)');
const widgetCards = () => [...cards.values()].filter((c) => c.kind);
const nameOf = (card) => card.title || card.name;
// After a change of the widgets the page loads again. The edit mode stays on (the page remembers it for one load).
let reloading = false;
const reloadPlain = () => { reloading = true; window.location.reload(); };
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
        const done = keys.length ? refresh(keys) : Promise.resolve();
        if (changed.size) { reloadOthers(); loadCounts(); }
        return done;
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
    const cache = tabData.get(tabId);
    const sig = sigOf(card);
    const q = new URLSearchParams({ range: state.range, platform: state.platform, only: key, tab: tabId });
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
    cache?.rows.set(key, { rows: card.rows, error: card.error, sig });
    draw(card);
    if (key === 'brief') renderAge();
  }));
  // one failed card shows its error on the card; the page-level error is for the case that every request failed
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length && failed.length === results.length) throw failed[0].reason;
}
const mounted = () => [...cards.values()].filter((c) => c.box);

// Loads the given cards (all the mounted cards without keys) from the database. It does not start a sync.
async function refresh(keys = mounted().map((c) => c.key)) {
  try {
    showError('');
    await load(keys);
  } catch (e) {
    showError(`The widgets could not be loaded: ${e.message}`);
  }
}

// The other tabs, loaded in the background: the board, the layout and the rows of all cards, 3 requests for each tab. A
// switch to a loaded tab needs no request. The answer of an older request never replaces the open tab (it has its own loads).
function loadTab(id) {
  if (loadingTabs.has(id)) return loadingTabs.get(id);
  const values = { ...state };
  const job = (async () => {
    const [b, layout, answers] = await Promise.all([
      get(`/api/board${tabQuery(id)}`), get(`/api/layout${tabQuery(id)}`), get(`/api/cards${tabQuery(id, { range: values.range, platform: values.platform })}`)]);
    const rows = new Map(answers.cards.map((a) => [a.key, { rows: a.rows ?? [], error: a.error ?? null, sig: sigOf(b.cards.find((c) => c.key === a.key) ?? {}, values) }]));
    if (id !== tabId) tabData.set(id, { board: b, layout, rows });
    return tabData.get(id) ?? { board: b, layout, rows };
  })().finally(() => loadingTabs.delete(id));
  loadingTabs.set(id, job);
  return job;
}
// Loads the tabs that are not open again (after a sync, a change of the range and every 5 minutes). A failure leaves the old data.
const reloadOthers = () => { for (const t of tabs) if (t.id !== tabId) loadTab(t.id).catch(() => {}); };
// The numbers of the switcher. With one tab there is nothing to show, so no query runs.
async function loadCounts() {
  if (tabs.length < 2) counts.clear();
  else {
    try {
      const res = await get(`/api/tabs?${new URLSearchParams({ range: state.range, platform: state.platform })}`);
      counts.clear();
      for (const t of res.tabs) counts.set(t.id, t);
    } catch { /* the old numbers stay */ }
  }
  renderTabs();
}
// A load of the open tab, then the other tabs and the numbers
const refreshAll = async () => { await refresh(); reloadOthers(); loadCounts(); };

// ---- The header: the title or the tab switcher
const SEVERITIES = [['bad', 'red'], ['warn', 'amber'], ['info', 'blue']];
const countOf = (id, tone) => counts.get(id)?.counts?.[tone] ?? 0;
// The row chips of a tab in the switcher: one for each severity that has notifications, or "All clear"
function tabChips(id) {
  const c = counts.get(id);
  if (!c) return [];
  if (c.error) return [el('span', { class: 'ui-menu-clear', text: 'Unavailable', title: c.error })];
  const chips = SEVERITIES.filter(([tone]) => countOf(id, tone) > 0)
    .map(([tone, name]) => el('span', { class: `ui-chip ${tone}`, text: String(countOf(id, tone)), title: `${countOf(id, tone)} ${name}`, 'aria-label': `${countOf(id, tone)} ${name}` }));
  return chips.length ? chips : [el('span', { class: 'ui-menu-clear', text: 'All clear' })];
}
// The title is the switcher from 2 tabs on, with the worst severity of the other tabs next to it
function renderTabs() {
  const many = tabs.length > 1;
  const current = tabs.find((t) => t.id === tabId) ?? tabs[0];
  $('title').hidden = many;
  $('tab-host').hidden = !many;
  document.title = many ? `${current.name} · Morning Deck` : 'Morning Deck';
  if (!many) return;
  $('tab-btn').replaceChildren(el('span', { class: 'hdr-muted', text: 'Morning Deck / ' }), el('span', { class: 'hdr-tab-name', text: current.name }), icon('chevron-down'));
  $('tab-btn').title = 'Switch the tab (keys 1 to 9)';
  const others = tabs.filter((t) => t.id !== tabId);
  const sum = (tone) => others.reduce((n, t) => n + countOf(t.id, tone), 0);
  const worst = SEVERITIES.find(([tone]) => sum(tone) > 0);
  const badge = $('tab-badge');
  badge.hidden = !worst;
  if (worst) {
    badge.className = `ui-chip hdr-badge ${worst[0]}`;
    badge.textContent = `${sum(worst[0])} in other tabs`;
    badge.title = `Other tabs: ${SEVERITIES.filter(([tone]) => sum(tone) > 0).map(([tone, name]) => `${sum(tone)} ${name}`).join(', ')}`;
  }
}

// ---- The header: the age of the data and Refresh ---------------------------------------------------------------------
// Refresh asks the board server for a sync (POST /api/refresh), which answers when the sync is done. When it fails or does
// not answer in time, the widgets still load from the database, and the age of the data says that the sync failed. The
// same text shows the last failed sync of the schedule (GET /api/sync). Only one sync runs at a time.
const clock = (ms) => new Date(Number(ms)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const agoText = (ms) => {
  const m = Math.max(0, (Date.now() - Number(ms)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};
let syncing = false;
let syncStart = 0;
let syncFailed = null; // { message } of the last sync, until the next one starts

// The text next to Refresh: how old the data is (the first row of the notification panel query), or the state of the sync
function renderAge() {
  const host = $('data-age');
  const r = cards.get('brief')?.rows?.[0] ?? {};
  const has = Number(r.upd_ms) > 0;
  let name = 'clock';
  let text;
  let tone = '';
  let tip = 'The time of the last sync';
  if (syncing) {
    const s = Math.floor((Date.now() - syncStart) / 1000);
    name = 'refresh';
    text = `Fetching new data… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    tip = 'The sync fetches the data of all widgets. This takes up to a minute.';
  } else if (syncFailed) {
    name = 'warning';
    tone = 'bad';
    text = has ? `Sync failed · showing data from ${clock(r.upd_ms)}` : 'Sync failed';
    tip = `The last sync failed (${syncFailed.message}). The board shows the data in the database.`;
  } else if (has) {
    text = `Data from ${clock(r.upd_ms)} · ${agoText(r.upd_ms)}`;
    if (r.old_panel && Number(r.upd_ms) - Number(r.old_ms) > DATA_OLD_MS) {
      name = 'warning';
      tone = 'warn';
      tip = `${r.old_panel} from ${clock(r.old_ms)}`;
    }
  } else {
    text = 'No data yet';
  }
  const mark = icon(name);
  if (syncing) mark.classList.add('spinning');
  host.className = `hdr-age ${tone}`.trim();
  host.title = tip;
  host.replaceChildren(mark, el('span', { text }));
  host.hidden = false;
}

function renderSyncButton() {
  const button = $('refresh');
  const mark = icon('refresh');
  if (syncing) mark.classList.add('spinning');
  button.disabled = syncing;
  button.setAttribute('aria-busy', String(syncing));
  button.replaceChildren(mark, el('span', { text: syncing ? 'Refreshing…' : 'Refresh' }));
  $('hdr-progress').hidden = !syncing;
}

async function startSync() {
  if (syncing) return;
  syncing = true;
  syncFailed = null;
  syncStart = Date.now();
  renderSyncButton();
  renderAge();
  const tick = window.setInterval(renderAge, 1000);
  try {
    const res = await fetch('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(SYNC_TIMEOUT_MS) });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok || answer.ok === false) throw new Error(answer.error || `HTTP ${res.status}`);
  } catch (e) {
    console.error('Morning Deck: the sync failed', e);
    syncFailed = { message: e.message };
  }
  try {
    await refreshAll();
  } finally {
    window.clearInterval(tick);
    syncing = false;
    renderSyncButton();
    renderAge();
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
  const layout = await get(`/api/layout${tabQuery(tabId)}`);
  tabData.set(tabId, { board, layout, rows: new Map() });
  const gridEl = $('grid');

  // The time range is in the header. On a wide screen its left edge is in line with the widgets, which start right of the
  // notification panel: the range is for them, not for the panel.
  const rangeCard = () => [...cards.values()].find((c) => c.header);
  const alignRange = () => {
    const host = $('range-host');
    host.style.marginLeft = '';
    if (!rangeCard() || narrow.matches) return;
    const lefts = [...gridEl.querySelectorAll('.grid-stack-item')]
      .filter((item) => cards.get(item.getAttribute('gs-id'))?.kind && (item.gridstackNode?.y ?? Number(item.getAttribute('gs-y'))) === 0)
      .map((item) => item.firstElementChild.getBoundingClientRect().left);
    if (!lefts.length) return;
    host.style.marginLeft = `${Math.max(0, Math.min(...lefts) - host.getBoundingClientRect().left)}px`;
  };
  renderSyncButton();
  renderAge();
  // A sync of the schedule that failed shows the same text as a failed Refresh
  get('/api/sync').then(({ run }) => {
    if (run?.status === 'failed' && !syncing) { syncFailed = { message: run.error ?? 'no details' }; renderAge(); }
  }).catch(() => {});
  $('refresh').addEventListener('click', () => startSync());
  window.setInterval(renderAge, 30000);

  // The grid of the open tab. A switch of the tab builds it again (mountGrid): the places of the cards are in `saved`.
  let grid = null;
  let saved = {}; // the places on the server: Discard goes back to them
  let quiet = false; // true while the code moves the items itself: the 'change' event is not a move of the user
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
  function mountGrid(at) {
    grid?.destroy(false);
    gridEl.replaceChildren();
    const range = rangeCard();
    $('range-host').replaceChildren();
    if (range) range.box = boxOf($('range-host'));
    saved = at.places;
    // The items of the grid, in reading order (the order of the stacked cards on a phone)
    const placed = [...cards.values()].filter((c) => at.places[c.key]);
    placed.sort((a, b) => at.places[a.key].y - at.places[b.key].y || at.places[a.key].x - at.places[b.key].x);
    for (const card of placed) gridEl.appendChild(itemOf(card, at.places[card.key]));
    grid = window.GridStack.init({ column: 24, cellHeight: ROW, margin: 4, float: false, staticGrid: true, animate: true, handle: '.grid-stack-item-content' }, gridEl);
    grid.on('change', () => {
      if (!quiet && document.body.classList.contains('editing')) syncDraft();
      window.requestAnimationFrame(alignRange); // the range follows the widgets after a move in the edit mode
    });
    if (editing()) { showAddItem(true); grid.setStatic(narrow.matches); showCount(); }
    else if (!widgetCards().length) showAddItem(true); // an empty tab shows the Add widget tile without the edit mode
    alignRange();
  }

  // The places of the cards. A move or a resize in the edit mode is a draft (sessionStorage). Save writes it to the server.
  const placesNow = () => Object.fromEntries(grid.getGridItems().filter((item) => item.gridstackNode.id !== ADD_ID).map((item) => [item.gridstackNode.id, { x: item.gridstackNode.x, y: item.gridstackNode.y, w: item.gridstackNode.w, h: item.gridstackNode.h }]));
  const samePlace = (p, q) => !!p && !!q && p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
  const changeCount = () => Object.entries(placesNow()).filter(([key, p]) => saved[key] && !samePlace(p, saved[key])).length;
  const clearDraft = () => window.sessionStorage.removeItem(draftKey());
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
    else window.sessionStorage.setItem(draftKey(), JSON.stringify(placesNow()));
  };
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
      const draft = JSON.parse(window.sessionStorage.getItem(draftKey()) ?? 'null');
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

  // ---- The side panels (the Setup panel, Board settings, Edit tabs): loaded when they are needed
  const sheetContext = () => ({ get, send, showError, cards, board, tab: tabId, params: () => ({ range: state.range, platform: state.platform }), preview, onSaved: () => (editing() ? reloadEditing() : reloadPlain()) });
  let sheet = null;
  let sheetKind = null;
  async function openSheet(load, kind = 'widget') {
    sheet?.close();
    sheet = null;
    try {
      sheet = await load();
      sheetKind = kind;
      document.body.classList.add('sheet-open');
    } catch (e) {
      showError(`The panel could not open: ${e.message}`);
    }
  }
  const onSheetClose = () => { document.body.classList.remove('sheet-open'); sheet = null; sheetKind = null; };
  const openSetup = (target) => openSheet(async () => (await import('/setup-panel.js')).openSetupPanel({ ...sheetContext(), ...target, onClose: onSheetClose }));
  // The schedule of the sync, for the last line of the Board menu. It is read again when Board settings closes.
  let schedule = null;
  let cron = null; // the expression that the sync service uses (the hourly sync has a minute of its own for each user)
  let zone = null;
  const loadSchedule = () => get('/api/setup/settings').then((s) => { schedule = s.schedule ?? null; cron = s.cron ?? null; zone = s.timezone ?? null; }).catch(() => { schedule = null; });
  loadSchedule();
  const openSettings = () => openSheet(async () => (await import('/board-settings.js')).openBoardSettings({ ...sheetContext(), onClose: () => { onSheetClose(); loadSchedule(); } }));
  // Edit tabs: only the panel. The board keeps its mode: the tabs are a setting of the board, not a part of the layout, and
  // the changes of the panel save at once (Save and Discard of the edit bar are for the layout only).
  const openTabs = () => {
    return openSheet(async () => (await import('/tabs-panel.js')).openTabsPanel({ ...sheetContext(), tabs, current: tabId, onTabs: applyTabs, onOpen: (id) => switchTab(id), onClose: onSheetClose }), 'tabs');
  };
  const nextSyncLine = () => {
    if (schedule === 'manual') return { text: 'Syncs only when you refresh' };
    const next = schedule ? nextRun(cron ?? schedule, new Date(), zone) : null;
    if (!next) return null;
    const now = new Date();
    const days = Math.round((new Date(next).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
    const when = days === 0 ? '' : days === 1 ? ' tomorrow' : ` on ${next.toLocaleDateString('en-GB', { weekday: 'long' })}`;
    return { icon: 'clock', text: `Next sync at ${clock(next)}${when}` };
  };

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
        if (!document.body.classList.contains('editing') && widgetCards().length) showAddItem(false);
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
    $('editbar').hidden = !on;
    closeConfirm();
    showAddItem(on || !widgetCards().length); // an empty tab keeps the tile
    // a tablet and a phone have no drag grid: the widgets can be edited and removed, not moved
    grid.setStatic(!on || narrow.matches);
    if (on) showCount();
    else { picker?.close(); sheet?.close(); }
  };
  narrow.addEventListener('change', () => { grid.setStatic(!editing() || narrow.matches); if (editing()) showCount(); });
  // the range follows the widgets: after a resize of the page
  new ResizeObserver(() => window.requestAnimationFrame(alignRange)).observe(gridEl);
  // The Board menu: Edit board is not in it while editing (Discard and Save of the edit bar close the edit mode)
  $('menu-btn').append(icon('dots-vertical'));
  // The user is the first line. Sign out: with sign-in, it ends the session. With no sign-in (local mode) only a test user
  // (/auth/dev) can sign out: it goes back to the user `local`.
  const user = board.user;
  const canSignOut = board.authMode === 'oidc' || user?.id !== 'local';
  async function signOut() {
    try { await send('POST', '/auth/logout', {}); } catch (e) { return showError(`Sign out failed: ${e.message}`); }
    window.location.assign(board.authMode === 'oidc' ? '/auth/login' : '/');
  }
  menu({
    trigger: $('menu-btn'),
    parent: $('menu-host'),
    items: () => [
      user ? { icon: 'user', label: user.name || user.email || user.id, help: user.email && user.email !== user.name ? user.email : undefined, disabled: true } : null,
      user ? { sep: true } : null,
      { icon: 'gear', label: 'Board settings', help: 'Morning message, sync schedule', onSelect: openSettings },
      editing() ? null : { icon: 'layout-dashboard', label: 'Edit board', help: 'Add, move and resize widgets', onSelect: () => setEditing(true) },
      { icon: 'pencil', label: 'Edit tabs', help: 'Add, rename, reorder and delete tabs', onSelect: openTabs },
      canSignOut ? { sep: true } : null,
      canSignOut ? { icon: 'log-out', label: 'Sign out', onSelect: signOut } : null,
    ],
    footer: nextSyncLine,
  });
  // The switcher: the tabs with the notifications of each severity, and the way to the Edit tabs panel
  menu({
    trigger: $('tab-btn'),
    parent: $('tab-host'),
    align: 'left',
    items: () => [
      ...tabs.map((t, i) => ({ label: t.name, checked: t.id === tabId, chips: tabChips(t.id), key: i < 9 ? String(i + 1) : undefined, onSelect: () => switchTab(t.id) })),
      { sep: true },
      { icon: 'pencil', label: 'Edit tabs…', onSelect: openTabs },
    ],
  });
  // Edit tabs in the edit bar: the same panel, without the way through the Board menu
  $('edit-tabs').prepend(icon('pencil'));
  $('edit-tabs').addEventListener('click', () => openTabs());
  $('discard').prepend(icon('x'));
  $('save').prepend(icon('check'));

  // Save: the places go to the server once. No change: the edit mode closes.
  async function save() {
    const places = placesNow();
    if (changeCount() === 0) { clearDraft(); return setEditing(false); }
    $('save').disabled = true;
    try {
      showError('');
      await send('PUT', `/api/layout${tabQuery(tabId)}`, { places });
      saved = places;
      const data = tabData.get(tabId);
      if (data) data.layout = { ...data.layout, places };
      clearDraft();
      setEditing(false);
    } catch (e) {
      showError(`The layout is not saved: ${e.message}`);
    } finally {
      $('save').disabled = false;
    }
  }
  $('save').addEventListener('click', save);

  // The question of the edit bar (Discard, or a switch of the tab with changes): it takes the place of the bar
  const confirmRow = $('edit-confirm');
  function closeConfirm() {
    confirmRow.hidden = true;
    confirmRow.replaceChildren();
    $('edit-main').hidden = false;
  }
  function askRow({ title, text, onDiscard, onKeep = () => {} }) {
    const keep = btn({ text: 'Keep editing', kind: 'ghost', onClick: () => { closeConfirm(); onKeep(); } });
    confirmRow.replaceChildren(
      icon('warning'),
      el('b', { text: title }),
      el('span', { class: 'muted', text }),
      el('span', { class: 'hdr-sp' }),
      keep,
      btn({ text: 'Discard', kind: 'danger', onClick: onDiscard }));
    $('edit-main').hidden = true;
    confirmRow.hidden = false;
    keep.focus();
  }
  // Discard: no change closes the edit mode at once. With changes, the edit bar asks first.
  function discard() {
    clearDraft();
    moveItems(saved);
    setEditing(false);
  }
  const changesText = (n) => `${n} ${n === 1 ? 'change' : 'changes'}`;
  $('discard').addEventListener('click', () => {
    const n = changeCount();
    if (n === 0) { clearDraft(); setEditing(false); } else askRow({ title: `Discard ${changesText(n)}?`, text: 'The board goes back to how it was before you edited it.', onDiscard: discard });
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !confirmRow.hidden) closeConfirm(); });
  // The browser asks before the page goes with changes that are not saved (a reload by the code for a widget is no question)
  window.addEventListener('beforeunload', (e) => {
    if (reloading || !editing() || changeCount() === 0) return;
    e.preventDefault();
    e.returnValue = '';
  });

  // ---- The tabs: open a tab, draw it from what the page has loaded
  const welcomeNote = () => {
    const none = !widgetCards().length;
    $('welcome').hidden = !none;
    // a new user (one tab, no widget) gets the welcome; another empty tab only says what to do
    const fresh = tabs.length === 1;
    $('welcome-title').hidden = !fresh;
    $('welcome-text').textContent = fresh ? 'Choose your first widget below. It takes about a minute.' : `Add the first widget of ${(tabs.find((t) => t.id === tabId) ?? tabs[0]).name}.`;
    return none;
  };
  // Takes the open tab down: the scripts of its widgets, the preview, the picker and the panel of a widget
  function teardown() {
    preview.hide();
    picker?.close();
    if (sheet && sheetKind !== 'tabs') sheet.close();
    for (const c of cards.values()) { c.cleanup?.(); c.cleanup = null; }
    closeConfirm();
  }
  // Draws a tab from its data. Returns the keys of the cards that have no rows for the current variables.
  function mountTab(id) {
    const data = tabData.get(id);
    teardown();
    tabId = id;
    board = data.board;
    cards.clear();
    for (const c of board.cards) cards.set(c.key, { ...c, rows: [], error: null, cleanup: null, box: null });
    mountGrid(data.layout);
    const need = [];
    for (const card of mounted()) {
      const hit = data.rows.get(card.key);
      if (hit && hit.sig === sigOf(card)) { card.rows = hit.rows; card.error = hit.error; draw(card); } else need.push(card.key);
    }
    renderAge();
    renderTabs();
    return need;
  }
  const urlOf = (id) => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', id);
    url.searchParams.delete('viewPanel');
    return url.pathname + url.search;
  };
  const tabFromUrl = () => {
    const id = new URLSearchParams(window.location.search).get('tab');
    return tabs.some((t) => t.id === id) ? id : tabs[0].id;
  };
  // Opens a tab. A tab that is loaded draws at once, with no request. With unsaved changes of the layout the edit bar asks first.
  async function switchTab(id, { push = true, force = false } = {}) {
    if (id === tabId || !tabs.some((t) => t.id === id)) return;
    const name = tabs.find((t) => t.id === id).name;
    if (!force && editing() && changeCount() > 0) {
      const n = changeCount();
      askRow({
        title: `Discard ${changesText(n)} and open ${name}?`,
        text: 'The places of the widgets in this tab go back to how they were.',
        onDiscard: () => { closeConfirm(); switchTab(id, { push, force: true }); },
        onKeep: () => { if (!push) window.history.pushState(null, '', urlOf(tabId)); },
      });
      return;
    }
    let data = tabData.get(id);
    if (!data) {
      try { data = await loadTab(id); } catch (e) {
        showError(`The tab could not be opened: ${e.message}`);
        if (!push) window.history.pushState(null, '', urlOf(tabId));
        return;
      }
    }
    if (id === tabId) return;
    clearDraft();
    showError('');
    const need = mountTab(id);
    if (push) window.history.pushState(null, '', urlOf(id));
    // an empty tab: the Add widget tile shows without the edit mode (mountGrid)
    welcomeNote();
    if (need.length) refresh(need);
  }
  // The Edit tabs panel changed the tabs (a name, the order, a new tab or a deleted one). The open tab that is deleted gives way to the first.
  function applyTabs(list) {
    tabs = list;
    for (const id of [...tabData.keys()]) if (!tabs.some((t) => t.id === id)) tabData.delete(id);
    for (const id of [...counts.keys()]) if (!tabs.some((t) => t.id === id)) counts.delete(id);
    renderTabs();
    if (!tabs.some((t) => t.id === tabId)) switchTab(tabs[0].id, { force: true });
    else welcomeNote();
    loadCounts();
  }
  window.addEventListener('popstate', () => { const id = tabFromUrl(); if (id !== tabId) switchTab(id, { push: false }); });
  // The keys 1 to 9 open the tabs (not in a field, not with a modifier)
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !/^[1-9]$/.test(e.key) || tabs.length < 2) return;
    if (e.target.isContentEditable || e.target.closest?.('input, textarea, select')) return;
    const tab = tabs[Number(e.key) - 1];
    if (tab) { e.preventDefault(); switchTab(tab.id); }
  });

  // ---- The first draw
  mountTab(tabId);
  // A new user (one tab, no widget) starts in the edit mode with the picker open. Another empty tab shows only the Add widget
  // tile. A page that a save loaded again keeps the edit mode.
  const empty = welcomeNote();
  const newUser = empty && tabs.length === 1;
  // A page that a save loaded again keeps the edit mode and the draft. Any other load drops a draft that is left over.
  const resume = !!window.sessionStorage.getItem('md-edit');
  if (resume) applyDraft();
  else for (const key of Object.keys(window.sessionStorage)) if (key.startsWith(DRAFT_KEY)) window.sessionStorage.removeItem(key);
  if (newUser || resume) setEditing(true);
  window.sessionStorage.removeItem('md-edit');
  if (newUser) openPicker();

  // The theme: the cards are drawn again (the helper `mode` gives the class of the card)
  dark.addEventListener('change', () => mounted().forEach(draw));
  await refresh();
  // The open tab is drawn: now the other tabs and the numbers of the switcher
  reloadOthers();
  loadCounts();
  window.setInterval(() => refreshAll(), REFRESH_MS);
}
