// The Edit tabs panel: one tab is one project. A row for each tab with its name, Up, Down and Delete, and "+ Add tab".
// Each change saves at once through the setup service (/api/setup/tabs), like the widgets do. The Save and Discard of the
// edit bar are for the layout only. The board follows each change: onTabs(list) tells it the new list, onOpen(id) opens a new tab.
import { el, iconBtn, btn } from '/ui/parts.js';

const NAME_MAX = 40;

/** Opens the panel. ctx: { get, send, onTabs, onOpen, onClose }. Returns { close }. */
export async function openTabsPanel({ get, send, onTabs, onOpen, onClose = () => {} }) {
  // rows: { id, name, widgets, error, asking }. draft: the row of a tab that is not created yet (no id).
  const rows = (await get('/api/setup/tabs')).tabs.map((t) => ({ ...t, error: '', asking: false }));
  let draft = null;
  const info = el('div', { class: 'ui-cap', role: 'status', hidden: true });
  const say = (text) => { info.hidden = !text; info.textContent = text || ''; };
  const list = el('div', { class: 'tp-list' });
  const tellBoard = () => onTabs(rows.map(({ id, name }) => ({ id, name })));

  // The box of an input that the row builds again must get the focus back after render()
  let focus = null;

  function field(row) {
    const isDraft = row === draft;
    const input = el('input', {
      class: `ui-input${row.error ? ' invalid' : ''}`, type: 'text', value: row.name, maxlength: NAME_MAX + 20, autocomplete: 'off', spellcheck: 'false',
      placeholder: isDraft ? 'Name of the project' : '', 'aria-label': isDraft ? 'Name of the new tab' : `Name of the tab ${row.name}`, 'aria-invalid': row.error ? 'true' : false,
    });
    let skip = false; // Esc: the blur that follows is no save
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(row, input, true); }
      else if (e.key === 'Escape' && (isDraft || input.value !== row.name || row.error)) {
        // the edit is cancelled; the panel stays open
        e.preventDefault();
        e.stopPropagation();
        skip = true;
        row.error = '';
        if (isDraft) draft = null; else input.value = row.name;
        render();
      }
    });
    input.addEventListener('blur', () => { if (!skip) commit(row, input, false); });
    return input;
  }

  // Saves a name: a rename, or the creation of the new tab. Enter on an empty new tab says why it is not created; a blur drops it.
  async function commit(row, input, byEnter) {
    if (row.busy || row.done) return;
    const name = input.value.trim();
    const isDraft = row === draft;
    if (isDraft && !name) {
      if (byEnter) { row.error = 'Name: type a name for the tab.'; render(); } else { draft = null; render(); }
      return;
    }
    if (!isDraft && name === row.name && !row.error) { input.value = row.name; return; }
    row.busy = true;
    try {
      say('');
      if (isDraft) {
        const { tab } = await send('POST', '/api/setup/tabs', { name });
        draft = null;
        row.done = true; // the blur of its removed field is no second save
        rows.push({ ...tab, widgets: 0, error: '', asking: false });
        tellBoard();
        onOpen(tab.id);
      } else {
        const { tab } = await send('PUT', `/api/setup/tabs/${encodeURIComponent(row.id)}`, { name });
        row.name = tab.name;
        row.error = '';
        tellBoard();
      }
    } catch (e) {
      row.error = e.message;
      row.typed = name;
      row.focused = false;
    } finally {
      row.busy = false;
      render();
    }
  }

  async function move(row, step) {
    const at = rows.indexOf(row);
    const to = at + step;
    if (to < 0 || to >= rows.length) return;
    const before = [...rows];
    rows.splice(at, 1);
    rows.splice(to, 0, row);
    focus = `[data-tab="${row.id}"] .tp-${step < 0 ? 'up' : 'down'}`;
    render();
    try {
      await send('PUT', '/api/setup/tabs/order', { ids: rows.map((r) => r.id) });
      tellBoard();
    } catch (e) {
      rows.splice(0, rows.length, ...before);
      row.error = e.message;
      render();
    }
  }

  async function remove(row) {
    row.busy = true;
    try {
      const res = await send('DELETE', `/api/setup/tabs/${encodeURIComponent(row.id)}`);
      rows.splice(rows.indexOf(row), 1);
      tellBoard();
      if (res.deploy && res.deploy.ok === false) say(`The tab is deleted. n8n did not take the change: ${res.deploy.error}`);
    } catch (e) {
      row.error = e.message;
      row.asking = false;
    } finally {
      row.busy = false;
      render();
    }
  }

  function rowNode(row, i) {
    const isDraft = row === draft;
    const last = !isDraft && rows.length === 1;
    const input = field(row);
    if (row.typed !== undefined) { input.value = row.typed; row.typed = undefined; }
    const line = el('div', { class: 'tp-line' }, input,
      isDraft ? null : [
        iconBtn({ icon: 'arrow-up', title: `Move ${row.name} up`, cls: 'tp-up', onClick: () => move(row, -1) }),
        iconBtn({ icon: 'arrow-down', title: `Move ${row.name} down`, cls: 'tp-down', onClick: () => move(row, 1) }),
        iconBtn({ icon: 'trash', title: last ? 'The last tab cannot be deleted' : `Delete ${row.name}`, cls: 'danger tp-del', onClick: () => { row.asking = true; render(); } }),
      ]);
    if (!isDraft) {
      line.querySelector('.tp-up').disabled = i === 0;
      line.querySelector('.tp-down').disabled = i === rows.length - 1;
      line.querySelector('.tp-del').disabled = last;
    }
    const n = row.widgets ?? 0;
    return el('div', { class: 'tp-row', 'data-tab': row.id ?? 'new' }, line,
      row.error ? el('div', { class: 'ui-error', role: 'alert', text: row.error }) : null,
      row.asking ? el('div', { class: 'tp-ask', role: 'alertdialog', 'aria-label': `Delete ${row.name}?` },
        el('b', { text: n ? `Delete ${row.name} and its ${n} ${n === 1 ? 'widget' : 'widgets'}?` : `Delete ${row.name}?` }),
        btn({ text: 'Cancel', onClick: () => { row.asking = false; render(); } }),
        btn({ text: 'Delete', kind: 'danger', onClick: () => remove(row) })) : null);
  }

  function render() {
    list.replaceChildren(...[...rows, draft].filter(Boolean).map((row, i) => rowNode(row, i)));
    const target = focus ? list.querySelector(focus) : null;
    focus = null;
    if (target && !target.disabled) target.focus();
    else if (target) target.closest('.tp-line').querySelector('.ui-icon-btn:not(:disabled)')?.focus();
    else if (draft && !draft.focused) { draft.focused = true; list.querySelector('[data-tab="new"] input')?.focus(); }
  }

  const add = btn({ text: '+ Add tab', onClick: () => {
    if (!draft) { draft = { id: null, name: '', widgets: 0, error: '', asking: false }; render(); } else list.querySelector('[data-tab="new"] input')?.focus();
  } });
  add.classList.add('tp-add');
  const sheet = el('aside', { class: 'ui-sheet', role: 'dialog', 'aria-label': 'Edit tabs' },
    el('div', { class: 'ui-sheet-head' }, el('div', { class: 'ui-sheet-title' }, el('b', { text: 'Edit tabs' }), el('span', { class: 'ui-cap', text: 'One tab is one project, with its own widgets and notifications' })),
      iconBtn({ icon: 'x', title: 'Close', onClick: () => close() })),
    el('div', { class: 'ui-sheet-body' }, list, add, info),
    el('div', { class: 'ui-sheet-foot' }, el('div', { class: 'ui-cap', style: 'flex:1;min-width:0', text: 'A change saves at once.' }), btn({ text: 'Done', kind: 'primary', onClick: () => close() })));
  document.body.appendChild(sheet);
  render();

  const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) close(); };
  document.addEventListener('keydown', onKey);
  function close() {
    if (!sheet.isConnected) return;
    document.removeEventListener('keydown', onKey);
    sheet.remove();
    onClose();
  }
  return { close };
}
