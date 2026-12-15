// The page of the board. It draws the cards of the dashboard:
// - /api/board has the cards: key, place, templates and scripts (board/cards).
// - /api/cards has the rows of each card (the server runs the card queries).
// - Each card is drawn with Handlebars, with the helpers of board/ui/ui.js (Board UI) and board/cards/helpers.js. Then its script runs. The scripts
//   and helpers use a `context` object (context.element, context.handlebars, context.data and context.board). makeContext builds it.
// - Gridstack moves and resizes the cards (24 columns). The layout goes to /api/layout.
// - The expanded view: ?viewPanel=panel-<id> shows one card on the whole page (the helpers expanded and viewUrl).
const REFRESH_MS = 5 * 60 * 1000;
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
const variable = (name) => ({ ...state, action_url: vars.action_url, setup_url: vars.setup_url })[name];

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
        for (const [k, v] of Object.entries(values)) {
          const name = k.replace(/^var-/, '');
          if (name in state) { state[name] = v; url.searchParams.set(k, v); }
        }
        window.history.replaceState(null, '', url);
        return refresh();
      },
      replaceVariables: (text) => String(text).replace(/\$\{(\w+)\}/g, (all, name) => variable(name) ?? all),
    },
  };
}

// Draws a card from its rows: the template, or the empty one when there are no rows. Then its script runs.
function draw(card) {
  if (!card.box) return;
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
let round = 0;
// Loads the rows of some cards and draws them. An answer of an older refresh of all cards is dropped.
async function load(keys, all = false) {
  const mine = all ? ++round : round;
  const q = new URLSearchParams({ range: state.range, platform: state.platform, only: keys.join(',') });
  const { cards: answers } = await get(`/api/cards?${q}`);
  if (all && mine !== round) return;
  for (const a of answers) {
    const card = cards.get(a.key);
    if (!card) continue;
    card.rows = a.rows ?? [];
    card.error = a.error ?? null;
    draw(card);
  }
}
const mounted = () => [...cards.values()].filter((c) => c.box);

async function refresh() {
  const button = $('refresh');
  button.classList.add('busy');
  try {
    showError('');
    await load(mounted().map((c) => c.key), true);
  } catch (e) {
    showError(`The widgets could not be loaded: ${e.message}`);
  } finally {
    button.classList.remove('busy');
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
    window.setInterval(refresh, REFRESH_MS);
  }
} else {
  await start();
}

// ---- The board --------------------------------------------------------------------------------------------------
async function start() {
  const layout = await get('/api/layout');
  let hidden = [...layout.hidden];
  const gridEl = $('grid');
  const defaults = layout.defaults;

  // The range chooser is in the header
  const range = [...cards.values()].find((c) => c.header);
  if (range) range.box = boxOf($('range-host'));
  $('setup').href = vars.setup_url;
  $('refresh').addEventListener('click', refresh);

  // The items of the grid, in reading order (the order of the stacked cards on a phone)
  const placed = [...cards.values()].filter((c) => layout.places[c.key]);
  placed.sort((a, b) => layout.places[a.key].y - layout.places[b.key].y || layout.places[a.key].x - layout.places[b.key].x);
  const itemOf = (card, p) => {
    const el = document.createElement('div');
    el.className = 'grid-stack-item' + (card.transparent ? ' transparent' : '');
    el.setAttribute('gs-id', card.key);
    for (const [k, v] of Object.entries(p)) el.setAttribute(`gs-${k}`, String(v));
    el.innerHTML = '<div class="grid-stack-item-content"><button class="rm-btn" type="button" title="Remove this widget" aria-label="Remove this widget">✕</button></div>';
    card.box = boxOf(el.firstElementChild);
    return el;
  };
  for (const card of placed) gridEl.appendChild(itemOf(card, layout.places[card.key]));

  const grid = window.GridStack.init({ column: 24, cellHeight: ROW, margin: 4, float: false, staticGrid: true, animate: true, handle: '.grid-stack-item-content' }, gridEl);

  // Saves the places of the cards (only while the user edits)
  let timer = 0;
  const placesNow = () => Object.fromEntries(grid.getGridItems().map((el) => [el.gridstackNode.id, { x: el.gridstackNode.x, y: el.gridstackNode.y, w: el.gridstackNode.w, h: el.gridstackNode.h }]));
  const save = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => send('PUT', '/api/layout', { places: placesNow() }).catch((e) => showError(`The layout is not saved: ${e.message}`)), 300);
  };
  grid.on('change', () => { if (document.body.classList.contains('editing')) save(); });

  const removedList = () => {
    $('removed').textContent = `Show removed widgets (${hidden.length})`;
    const list = $('removed-list');
    list.replaceChildren(...(hidden.length ? hidden.map((key) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = cards.get(key).name;
      b.addEventListener('click', () => bring(key));
      return b;
    }) : [Object.assign(document.createElement('div'), { className: 'muted', textContent: 'No widget is removed.' })]));
  };
  function bring(key) {
    const card = cards.get(key);
    const bottom = Math.max(0, ...grid.getGridItems().map((el) => el.gridstackNode.y + el.gridstackNode.h));
    hidden = hidden.filter((k) => k !== key);
    const el = itemOf(card, { ...defaults[key], y: bottom });
    gridEl.appendChild(el);
    grid.makeWidget(el);
    $('removed-list').hidden = true;
    removedList();
    load([key]).catch((e) => showError(e.message));
    save();
  }
  gridEl.addEventListener('click', (e) => {
    const button = e.target.closest('.rm-btn');
    if (!button) return;
    const el = button.closest('.grid-stack-item');
    const card = cards.get(el.getAttribute('gs-id'));
    card.cleanup?.();
    card.box = null;
    grid.removeWidget(el);
    hidden.push(card.key);
    removedList();
    save();
  });

  // The buttons of the header
  $('edit').addEventListener('click', () => {
    const on = !document.body.classList.contains('editing');
    document.body.classList.toggle('editing', on);
    $('edit').setAttribute('aria-pressed', String(on));
    $('edit').textContent = on ? '✓ Done' : '✥ Edit layout';
    $('editbar').hidden = !on;
    $('removed-list').hidden = true;
    grid.setStatic(!on);
  });
  $('removed').addEventListener('click', () => {
    const list = $('removed-list');
    list.hidden = !list.hidden;
    $('removed').setAttribute('aria-expanded', String(!list.hidden));
  });
  $('reset').addEventListener('click', async () => {
    if (!window.confirm('Put all widgets back in their default places?')) return;
    try {
      await send('DELETE', '/api/layout');
      window.location.reload();
    } catch (e) {
      showError(`The layout is not reset: ${e.message}`);
    }
  });
  removedList();

  // The theme: the cards are drawn again (the helper `mode` gives the class of the card)
  dark.addEventListener('change', () => mounted().forEach(draw));
  await refresh();
  window.setInterval(refresh, REFRESH_MS);
}
