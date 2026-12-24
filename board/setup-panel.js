// The Setup panel: a side sheet (460 px) to add a widget or to edit one. It has three sections: Connection, What to show and
// On the board. A live preview card on the board shows the unsaved settings. board/board.js loads this file when it is needed.
// All requests go to the board server: /api/setup/* (the setup service, with the token that only the server has) and
// /api/preview (the same query as the card, read only). A token that the user types goes only to the setup service, which
// gives it to the sync service, which encrypts it. This page never keeps it after the save.
import { el, icon, iconBtn, btn, kindLogo } from '/ui/parts.js';

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/**
 * Opens the panel. ctx: { get, send, preview, params, tab, onSaved, onClose }, and `tab` (the id of the open tab: a new widget goes there), and one of `widget` (the id of a widget to edit) or
 * `kind` (a kind to add). Returns { close }.
 */
export async function openSetupPanel({ get, send, preview, params, tab, onSaved, onClose = () => {}, widget: widgetId, kind: kindArg }) {
  const all = (await get('/api/setup/widgets')).widgets;
  const existing = widgetId ? all.find((w) => w.id === widgetId) : null;
  if (widgetId && !existing) throw new Error('This widget does not exist any more.');
  const kind = existing?.kind ?? kindArg;
  const detail = await get(`/api/setup/kinds/${encodeURIComponent(kind)}`);
  const conn = detail.connection;
  const listKey = detail.list?.key ?? null;
  const columns = detail.list?.columns ?? [];

  // ---- The state of the form. A typed token (input) is only here, until the save.
  const st = {
    title: existing?.title ?? '',
    settings: clone(existing?.settings ?? detail.defaults ?? {}),
    shared: Object.fromEntries(detail.shared.map((f) => [f.key, f.value ?? ''])),
    input: {},
    editable: { ...conn.values }, // the saved fields that can change without the token, for example the email
    credMode: conn.set ? 'keep' : 'new', // keep | new | existing
    newConn: { owner: '', input: {} }, // the connection that the user adds (an integration with more than one connection)
    existingId: conn.existing[0]?.id ?? '',
    candidates: [], // the items of the checklist: the selected ones, the ones of other widgets of this kind, the loaded ones
    hand: {}, // the row that the user types by hand
  };
  st.settings.limits ??= {};
  for (const f of detail.fields) if (st.settings[f.key] === undefined && f.default !== undefined) st.settings[f.key] = f.default;
  if (listKey) st.settings[listKey] ??= [];

  /** The editable fields that the user changed, or null. */
  const editedInput = () => {
    const changed = Object.entries(st.editable).filter(([k, v]) => v !== conn.values[k]);
    return changed.length ? Object.fromEntries(changed) : null;
  };

  const idOf = (item) => JSON.stringify(detail.identity.map((k) => item?.[k] ?? null));
  const addCandidate = (item) => { if (!st.candidates.some((c) => idOf(c) === idOf(item))) st.candidates.push(item); };
  if (listKey) {
    st.settings[listKey].forEach(addCandidate);
    all.filter((w) => w.kind === kind).forEach((w) => (w.settings?.[listKey] ?? []).forEach(addCandidate));
  }
  const selected = () => st.settings[listKey] ?? [];
  const isSelected = (item) => selected().some((s) => idOf(s) === idOf(item));
  const labelOf = (item) => item.label || item.name || item.repo || item.project || item.packageName || item.appId || item.serviceDesk || '';
  const subOf = (item) => detail.identity.filter((k) => item[k] !== undefined && item[k] !== '' && String(item[k]) !== labelOf(item)).map((k) => item[k]).join(' · ');

  // ---- The DOM
  const errorLine = el('div', { class: 'ui-error', role: 'alert', hidden: true });
  const infoLine = el('div', { class: 'ui-cap', hidden: true });
  const busyLine = el('div', { class: 'ui-busy', hidden: true }, el('span', { class: 'ui-spin' }), el('span', { class: 'ui-busy-text' }));
  const setError = (text) => { errorLine.hidden = !text; errorLine.textContent = text || ''; };
  const setInfo = (text) => { infoLine.hidden = !text; infoLine.textContent = text || ''; };

  const field = (f, get, set, { help = f.help, hint = f.placeholder } = {}) => {
    let control;
    const type = f.type ?? 'text';
    const value = get();
    if (type === 'select') {
      control = el('div', { class: 'ui-segs', role: 'group', 'aria-label': f.label }, f.options.map((o) => el('button', {
        type: 'button', class: o.value === value ? 'on' : '', text: o.label,
        on: { click: (e) => { set(o.value); e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); changed(); } },
      })));
    } else if (type === 'bool') {
      control = el('label', { class: 'ui-check' }, el('input', { type: 'checkbox', checked: !!value, on: { change: (e) => { set(e.target.checked); changed(); } } }), el('span', { text: f.label }));
      return el('div', { class: 'ui-field' }, control, help ? el('div', { class: 'ui-help', text: help }) : null);
    } else {
      const shown = type === 'list' && Array.isArray(value) ? value.join(', ') : value ?? '';
      // new-password: with "off" the browser takes the email and the token for a sign-in form, and fills in a saved user name
      control = el('input', {
        class: 'ui-input', type: f.secret ? 'password' : type === 'number' ? 'number' : 'text', value: shown, placeholder: typeof hint === 'string' ? hint : '', autocomplete: f.secret ? 'new-password' : 'off', spellcheck: 'false',
        on: { input: (e) => {
          const v = e.target.value;
          set(type === 'number' ? (v === '' ? '' : Number(v)) : type === 'list' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v);
          changed();
        } },
      });
    }
    return el('div', { class: 'ui-field' }, el('label', { class: 'ui-label', text: f.label }), control, help ? el('div', { class: 'ui-help', text: help }) : null);
  };

  // Connection
  const connBody = el('div', { class: 'ui-sec-body' });
  const sharedFields = () => detail.shared.map((f) => field(f, () => st.shared[f.key], (v) => { st.shared[f.key] = v; }));
  // More than one connection (one for each owner): the list, Remove, and "Add a connection". A token goes straight to the sync service.
  async function addConnection() {
    setError('');
    try {
      const res = await send('POST', `/api/setup/connections/${encodeURIComponent(detail.integration)}`, { owner: st.newConn.owner, mode: 'new', input: st.newConn.input });
      st.newConn = { owner: '', input: {} };
      applyConnections(res);
      renderConnection();
    } catch (e) { setError(e.message); }
  }
  async function removeConnection(owner) {
    setError('');
    try {
      const res = await send('DELETE', `/api/setup/connections/${encodeURIComponent(detail.integration)}/${encodeURIComponent(owner)}`);
      applyConnections(res);
      setInfo(res.note ?? '');
      renderConnection();
    } catch (e) { setError(e.message); }
  }
  function applyConnections(res) {
    conn.connections = res.connections;
    conn.set = res.connections.some((c) => c.saved);
    if (res.sync && res.sync.ok === false) setInfo(`The connection is saved. The sync did not run: ${res.sync.error}`);
  }
  function renderConnections() {
    const parts = conn.connections.map((c) => el('div', { class: 'ui-ok' },
      el('span', { class: 'ui-ok-mark' }, icon('check')),
      el('div', { class: 'ui-ok-text' }, el('b', { text: c.owner || '(no owner)' }), el('span', { class: 'ui-cap', text: c.saved ? `Saved token "${c.name}"` : `The token "${c.name}" is not saved. Add the connection again.` })),
      btn({ text: 'Remove', kind: 'ghost', onClick: () => removeConnection(c.owner) })));
    parts.push(el('details', { class: 'ui-fold', open: !conn.connections.length },
      el('summary', {}, icon('chevron'), 'Add a connection'),
      el('div', { class: 'ui-fold-inner' },
        field({ key: 'owner', label: conn.by === 'owner' ? 'Owner' : 'Name', help: 'The user or organization of the repositories (the token reads this owner only), for example octo-org.' }, () => st.newConn.owner, (v) => { st.newConn.owner = v; }),
        conn.fields.map((f) => field(f, () => st.newConn.input[f.key] ?? '', (v) => { st.newConn.input[f.key] = v; }, { help: f.help })),
        el('div', { class: 'ui-help', text: conn.help }),
        btn({ text: 'Add the connection', icon: 'plus', onClick: addConnection }))));
    parts.push(...sharedFields());
    connBody.replaceChildren(...parts);
  }
  function renderConnection() {
    if (conn.multiple) { renderConnections(); return; }
    const parts = [];
    if (conn.set && st.credMode === 'keep') {
      parts.push(el('div', { class: 'ui-ok' },
        el('span', { class: 'ui-ok-mark' }, icon('check')),
        el('div', { class: 'ui-ok-text' }, el('b', { text: `Uses your ${detail.tool} connection` }), el('span', { class: 'ui-cap', text: conn.name ? `Saved token "${conn.name}"` : 'A saved token' })),
        btn({ text: 'Change', kind: 'ghost', onClick: () => { st.credMode = 'new'; st.input = { ...st.editable }; renderConnection(); } })));
      for (const f of conn.fields.filter((x) => x.key in st.editable)) {
        const others = conn.usedBy.length ? ` This connection is also for: ${conn.usedBy.join(', ')}.` : '';
        parts.push(field(f, () => st.editable[f.key], (v) => { st.editable[f.key] = v; }, { help: `${f.help} The saved token stays.${others}` }));
      }
      // the shared fields of the connection: only when one is not set, the others are folded
      const unset = detail.shared.filter((f) => isEmpty(st.shared[f.key]));
      const setOnes = detail.shared.filter((f) => !isEmpty(st.shared[f.key]));
      for (const f of unset) parts.push(field(f, () => st.shared[f.key], (v) => { st.shared[f.key] = v; }));
      if (setOnes.length) {
        parts.push(el('details', { class: 'ui-fold' }, el('summary', {}, icon('chevron'), 'Connection details'),
          el('div', { class: 'ui-fold-inner' }, setOnes.map((f) => field(f, () => st.shared[f.key], (v) => { st.shared[f.key] = v; })))));
      }
    } else {
      if (conn.set) parts.push(btn({ text: 'Keep the saved connection', kind: 'ghost', onClick: () => { st.credMode = 'keep'; st.input = {}; renderConnection(); } }));
      if (conn.existing.length && !conn.set) {
        parts.push(el('div', { class: 'ui-segs', role: 'group', 'aria-label': 'Connection' },
          el('button', { type: 'button', class: st.credMode === 'existing' ? 'on' : '', text: 'Use a saved token', on: { click: () => { st.credMode = 'existing'; renderConnection(); } } }),
          el('button', { type: 'button', class: st.credMode === 'new' ? 'on' : '', text: 'Type a new token', on: { click: () => { st.credMode = 'new'; renderConnection(); } } })));
      }
      if (st.credMode === 'existing') {
        parts.push(el('div', { class: 'ui-field' }, el('label', { class: 'ui-label', text: 'Saved token' }),
          el('select', { class: 'ui-input', 'aria-label': 'Saved token', on: { change: (e) => { st.existingId = e.target.value; } } },
            conn.existing.map((c) => el('option', { value: c.id, text: c.name, selected: c.id === st.existingId })))));
      } else {
        for (const f of conn.fields) parts.push(f.type === 'file' ? dropField(f) : field(f, () => st.input[f.key] ?? '', (v) => { st.input[f.key] = v; }, { help: f.help }));
        parts.push(el('div', { class: 'ui-help', text: conn.help }));
      }
      parts.push(...sharedFields());
    }
    connBody.replaceChildren(...parts);
  }
  // A key file: drop it on the box or select it. Its text is the token field. It is not saved here.
  function dropField(f) {
    const name = el('b', { text: st.input[f.key] ? 'File loaded' : f.label });
    const input = el('input', { type: 'file', accept: '.json,application/json', hidden: true, on: { change: (e) => read(e.target.files[0]) } });
    async function read(file) {
      if (!file) return;
      st.input[f.key] = await file.text();
      name.textContent = `${file.name} loaded`;
      box.classList.remove('over');
    }
    const box = el('button', { type: 'button', class: 'ui-drop', on: {
      click: () => input.click(),
      dragover: (e) => { e.preventDefault(); box.classList.add('over'); },
      dragleave: () => box.classList.remove('over'),
      drop: (e) => { e.preventDefault(); read(e.dataTransfer.files[0]); },
    } }, icon('upload'), name, el('span', { class: 'ui-cap', text: 'Drop the file here, or select it' }));
    return el('div', { class: 'ui-field' }, el('label', { class: 'ui-label', text: f.label }), box, input, f.help ? el('div', { class: 'ui-help', text: f.help }) : null);
  }

  // What to show
  const listBody = el('div', { class: 'ui-sec-body' });
  const checks = el('div', { class: 'ui-checks' });
  function renderChecks() {
    if (!listKey) return;
    if (!st.candidates.length) {
      checks.replaceChildren(el('div', { class: 'ui-help', style: 'padding:10px 12px', text: detail.emptyText ?? `No ${detail.noun} yet.` }));
      return;
    }
    checks.replaceChildren(...st.candidates.map((item) => el('label', { class: 'ui-check' },
      el('input', { type: detail.single ? 'radio' : 'checkbox', name: 'pick', checked: isSelected(item), on: { change: (e) => toggle(item, e.target.checked) } }),
      el('span', {}, el('span', { class: 'ui-check-name', text: labelOf(item) }), subOf(item) ? el('div', { class: 'ui-check-sub', text: subOf(item) }) : null))));
  }
  function toggle(item, on) {
    st.settings[listKey] = detail.single ? (on ? [item] : []) : on ? [...selected().filter((s) => idOf(s) !== idOf(item)), item] : selected().filter((s) => idOf(s) !== idOf(item));
    changed();
  }
  const linkInput = el('input', { class: 'ui-input', type: 'url', placeholder: detail.link?.placeholder ?? '', 'aria-label': detail.link?.label ?? 'Link', spellcheck: 'false' });
  const lookupMessage = el('div', { class: 'ui-cap', hidden: true });
  const say = (text) => { lookupMessage.hidden = !text; lookupMessage.textContent = text || ''; };
  async function fillFromLink() {
    setError('');
    try {
      const res = await send('POST', '/api/setup/link', { kind, link: linkInput.value });
      for (const [k, v] of Object.entries(res.values ?? {})) if (k in st.shared) st.shared[k] = v;
      if (res.row && res.row.key === listKey) {
        const item = { ...columnDefaults(), ...res.row.values };
        if (detail.identity.every((k) => !isEmpty(item[k]))) { addCandidate(item); if (!isSelected(item)) toggle(item, true); }
        else Object.assign(st.hand, res.row.values);
      }
      say(res.message);
      linkInput.value = '';
      renderConnection();
      renderChecks();
      renderHand();
    } catch (e) { setError(e.message); }
  }
  const columnDefaults = () => Object.fromEntries(columns.filter((c) => c.type === 'bool').map((c) => [c.key, false]));
  async function lookup() {
    setError('');
    say('');
    const typed = Object.fromEntries(Object.entries(st.input).filter(([, v]) => !isEmpty(v)));
    const hand = rowFromHand(false);
    const rows = [hand, ...selected(), ...st.candidates].filter(Boolean);
    try {
      const res = await send('POST', '/api/setup/lookup', {
        kind, values: { ...Object.fromEntries(Object.entries(st.shared).filter(([, v]) => !isEmpty(v))), [listKey]: rows },
        input: st.credMode === 'keep' ? editedInput() ?? {} : typed,
        saved: conn.set && (conn.multiple || st.credMode === 'keep'),
      });
      (res.items ?? []).forEach(addCandidate);
      for (const [k, v] of Object.entries(res.values ?? {})) if (k in st.shared && isEmpty(st.shared[k])) st.shared[k] = v;
      say(res.message);
      renderConnection();
      renderChecks();
    } catch (e) { setError(e.message); }
  }
  // Add by hand: one input for each column of the rows. A column with `repeat` keeps the value of the last row.
  const handBody = el('div', { class: 'ui-fold-inner' });
  const handHost = el('details', { class: 'ui-fold' }, el('summary', {}, icon('chevron'), 'Add by hand'), handBody);
  function rowFromHand(strict = true) {
    const row = { ...columnDefaults() };
    for (const c of columns) {
      const v = st.hand[c.key];
      if (!isEmpty(v)) row[c.key] = c.type === 'number' ? Number(v) : v;
    }
    const complete = detail.identity.every((k) => !isEmpty(row[k]));
    if (!complete) return strict ? null : Object.keys(st.hand).length ? row : null;
    return row;
  }
  function renderHand() {
    if (!columns.length) return;
    handBody.replaceChildren(
      el('div', { class: 'ui-row-inputs' }, columns.filter((c) => c.type !== 'bool').map((c) => el('div', { class: 'ui-field' },
        el('label', { class: 'ui-label', text: c.label }),
        el('input', { class: 'ui-input', type: c.type === 'number' ? 'number' : 'text', value: st.hand[c.key] ?? '', 'aria-label': c.label, on: { input: (e) => { st.hand[c.key] = e.target.value; } } })))),
      columns.filter((c) => c.type === 'bool').map((c) => el('label', { class: 'ui-check' }, el('input', { type: 'checkbox', checked: !!st.hand[c.key], on: { change: (e) => { st.hand[c.key] = e.target.checked; } } }), el('span', { text: c.label }))),
      btn({ text: 'Add', icon: 'plus', onClick: () => {
        const row = rowFromHand();
        if (!row) { setError(`Fill in: ${columns.filter((c) => detail.identity.includes(c.key)).map((c) => c.label).join(', ')}.`); return; }
        setError('');
        addCandidate(row);
        if (!isSelected(row)) toggle(row, true);
        // keep the values of the columns that repeat (the organization and project of the next repo)
        st.hand = Object.fromEntries(columns.filter((c) => c.repeat).map((c) => [c.key, st.hand[c.key]]).filter(([, v]) => !isEmpty(v)));
        renderChecks();
        renderHand();
      } }));
  }
  function renderList() {
    if (!listKey) { listBody.replaceChildren(); return; }
    const parts = [];
    if (detail.link) parts.push(el('div', { class: 'ui-field' }, el('label', { class: 'ui-label', text: detail.link.label }),
      el('div', { style: 'display:flex;gap:8px' }, linkInput, btn({ text: 'Fill', onClick: fillFromLink })), detail.link.help ? el('div', { class: 'ui-help', text: detail.link.help }) : null));
    if (detail.lookup) parts.push(el('div', {}, btn({ text: detail.lookup, onClick: lookup }), detail.lookupHelp ? el('div', { class: 'ui-help', text: detail.lookupHelp }) : null));
    parts.push(lookupMessage, checks, handHost);
    for (const f of detail.fields) parts.push(field(f, () => st.settings[f.key], (v) => { st.settings[f.key] = v; }));
    listBody.replaceChildren(...parts);
    renderChecks();
    renderHand();
  }

  // On the board: the title and the alert limits
  const boardBody = el('div', { class: 'ui-sec-body' });
  function renderBoard() {
    const parts = [el('div', { class: 'ui-field' }, el('label', { class: 'ui-label', text: 'Title' }),
      el('input', { class: 'ui-input', type: 'text', value: st.title, placeholder: detail.title ?? detail.name, maxlength: '80', 'aria-label': 'Title', on: { input: (e) => { st.title = e.target.value; changed(); } } }))];
    if (!listKey) for (const f of detail.fields) parts.push(field(f, () => st.settings[f.key], (v) => { st.settings[f.key] = v; }));
    if (detail.limits.length) {
      const scale = (l) => l.scale ?? 1;
      const inputs = detail.limits.map((l) => {
        const now = st.settings.limits[l.key] ?? detail.defaults?.limits?.[l.key];
        return [el('label', { text: `${l.label}${l.unit ? ` (${l.unit})` : ''}`, title: l.help ?? '' }),
          el('input', { class: 'ui-input', type: 'number', value: now === undefined ? '' : Math.round(now * scale(l) * 1e6) / 1e6, 'aria-label': l.label, min: l.min !== undefined ? String(l.min * scale(l)) : null, max: l.max !== undefined ? String(l.max * scale(l)) : null,
            on: { input: (e) => { if (e.target.value === '') delete st.settings.limits[l.key]; else st.settings.limits[l.key] = Number(e.target.value) / scale(l); changed(); } } })];
      });
      parts.push(el('details', { class: 'ui-fold' }, el('summary', {}, icon('chevron'), 'Alert limits'),
        el('div', { class: 'ui-fold-inner' }, el('div', { class: 'ui-cap', text: 'This widget uses these limits for its colors and for the notification panel.' }), el('div', { class: 'ui-limits' }, inputs.flat()))));
    }
    boardBody.replaceChildren(...parts);
  }

  const section = (name, body) => el('section', { class: 'ui-sec' }, el('h4', { text: name }), body);
  const sections = [section('Connection', connBody)];
  if (listKey) sections.push(section(detail.name === 'Crashlytics' ? 'What to show' : 'What to show', listBody));
  sections.push(section('On the board', boardBody));

  const title = existing ? `Edit ${detail.name}` : `Add ${detail.name}`;
  const submit = btn({ text: existing ? 'Save' : 'Add to board', kind: 'primary', onClick: () => save() });
  const cancel = btn({ text: 'Cancel', onClick: () => close() });
  const sheet = el('aside', { class: 'ui-sheet', role: 'dialog', 'aria-label': title },
    el('div', { class: 'ui-sheet-head' }, kindLogo(detail.badge, 36),
      el('div', { class: 'ui-sheet-title' }, el('b', { text: title }), el('span', { class: 'ui-cap', text: `${detail.description ?? ''}${detail.tool ? ` · ${detail.tool}` : ''}` })),
      iconBtn({ icon: 'x', title: 'Close', onClick: () => close() })),
    el('div', { class: 'ui-sheet-body' }, sections, infoLine),
    el('div', { class: 'ui-sheet-foot' }, el('div', { class: 'ui-sheet-msg', style: 'flex:1;min-width:0' }, errorLine, busyLine), cancel, submit));
  document.body.appendChild(sheet);
  renderConnection();
  renderList();
  renderBoard();

  let closed = false;
  let saved = false;

  // ---- The live preview: the widget on the board with the settings of the form, 400 ms after the last change
  let timer = 0;
  let round = 0;
  const outSettings = () => {
    const s = clone(st.settings);
    if (!Object.keys(s.limits ?? {}).length) delete s.limits;
    return s;
  };
  function changed() {
    window.clearTimeout(timer);
    timer = window.setTimeout(runPreview, 400);
  }
  async function runPreview() {
    if (listKey && !selected().length) { preview.hide(); return; }
    const mine = ++round;
    try {
      const q = new URLSearchParams(params());
      const result = await send('POST', `/api/preview?${q}`, { kind, settings: outSettings(), title: st.title });
      if (mine === round && !closed) preview.show(result, existing?.id);
    } catch (e) { if (mine === round) setInfo(`The preview does not work: ${e.message}`); }
  }
  if (existing) runPreview();

  // ---- Save
  async function save() {
    setError('');
    setInfo('');
    const credential = conn.multiple || st.credMode === 'keep' ? { mode: 'keep', ...(editedInput() ? { input: editedInput() } : {}) } : st.credMode === 'existing' ? { mode: 'existing', id: st.existingId } : { mode: 'new', name: '', input: st.input };
    const shared = Object.fromEntries(Object.entries(st.shared).filter(([, v]) => !isEmpty(v)));
    submit.disabled = true;
    busyLine.hidden = false;
    busyLine.querySelector('.ui-busy-text').textContent = existing ? 'Saving…' : 'Syncing the first data…';
    try {
      const body = { kind, title: st.title, settings: outSettings(), shared, credential, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(existing || !tab ? {} : { tab }) };
      const res = existing ? await send('PUT', `/api/setup/widgets/${encodeURIComponent(existing.id)}`, body) : await send('POST', '/api/setup/widgets', body);
      st.input = {};
      saved = true;
      busyLine.hidden = true;
      if (res.sync && res.sync.ok === false) {
        // The widget is saved. The sync did not start: the user reads why, and closes the panel.
        setInfo(`The widget is saved. The sync did not run: ${res.sync.error}`);
        submit.replaceWith(btn({ text: 'Close', kind: 'primary', onClick: () => close() }));
        cancel.remove();
        return;
      }
      closed = true;
      sheet.remove();
      onSaved();
    } catch (e) {
      busyLine.hidden = true;
      setError(e.message);
      submit.disabled = false;
    }
  }

  // ---- Close
  const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) close(); };
  document.addEventListener('keydown', onKey);
  function close() {
    if (closed && !sheet.isConnected) return;
    closed = true;
    window.clearTimeout(timer);
    document.removeEventListener('keydown', onKey);
    sheet.remove();
    preview.hide();
    onClose();
    if (saved) onSaved();
  }
  sheet.querySelector('input, select')?.focus();
  return { close };
}
