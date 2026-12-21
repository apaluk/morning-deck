// Board UI parts for the page of the board (docs/ui.md): small builders for the DOM of the edit mode, the Setup panel and the
// Board settings panel. They use the classes of board/ui/ui.css (ui-icon-btn, ui-btn, ui-toolbar, ui-confirm, ui-popover,
// ui-add-tile ...). Plain ES module.
import { icon } from './icons.js';
export { icon };

/**
 * el('div', { class: 'x', text: 'Hi', title: 'T', on: { click: fn } }, child, 'text'): a DOM element.
 * `text` sets textContent. Any other key is an attribute (a value of false, null or undefined is left out).
 * Children can be nodes, text, or lists of them. Text is never read as HTML.
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'text') node.textContent = value;
    else if (key === 'on') for (const [type, fn] of Object.entries(value)) node.addEventListener(type, fn);
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const add = (c) => { if (Array.isArray(c)) c.forEach(add); else if (c !== null && c !== undefined && c !== false) node.append(c); };
  children.forEach(add);
  return node;
}

/** An icon button: 28 px, only an icon. `title` is the tooltip and the name for a screen reader. */
export function iconBtn({ icon: name, title, cls = '', onClick }) {
  return el('button', { type: 'button', class: `ui-icon-btn ${cls}`.trim(), title, 'aria-label': title, on: onClick ? { click: onClick } : {} }, icon(name));
}

/**
 * The drag handle of a widget: it looks like an icon button, but it is a span. Gridstack starts no drag on a button
 * (or an input, a select, a textarea).
 */
export function gripHandle({ title = 'Drag to move this widget' } = {}) {
  return el('span', { class: 'ui-icon-btn grip', title }, icon('grip'));
}

/** A text button. kind: '' (plain), 'primary', 'danger' or 'ghost'. */
export function btn({ text, kind = '', icon: name, onClick, title, disabled }) {
  return el('button', { type: 'button', class: `ui-btn${kind ? ` ui-btn-${kind}` : ''}`, title, disabled, on: onClick ? { click: onClick } : {} }, name ? icon(name) : null, text);
}

/** The toolbar on the corner of a widget in the edit mode: a row of icon buttons. */
export const toolbar = (...buttons) => el('div', { class: 'ui-toolbar' }, buttons);

/** The question on top of a widget: a title, a text and two buttons. Cancel calls onCancel. */
export function confirmOverlay({ title, text, confirmText = 'Remove', onConfirm, onCancel }) {
  const message = el('div', { class: 'ui-confirm-msg ui-error', role: 'alert', hidden: true });
  const ok = btn({ text: confirmText, kind: 'danger', onClick: async () => {
    ok.disabled = true;
    try { await onConfirm(); } catch (e) { message.hidden = false; message.textContent = e.message; ok.disabled = false; }
  } });
  return el('div', { class: 'ui-confirm', role: 'alertdialog', 'aria-label': title },
    el('b', { text: title }), el('div', { class: 'muted', text }), message,
    el('div', { class: 'ui-confirm-acts' }, btn({ text: 'Cancel', onClick: onCancel }), ok));
}

/**
 * A popover under `anchor`. `content` is a node. It closes on Escape and on a click outside. Returns { node, close }.
 * `parent` is the element that is `position: relative` (the default is the anchor itself).
 */
export function popover({ anchor, content, parent = anchor, onClose = () => {}, ignore = null }) {
  const node = el('div', { class: 'ui-popover', role: 'dialog' }, content);
  parent.appendChild(node);
  // no room under the anchor: open it above, or scroll it into view
  const box = node.getBoundingClientRect();
  if (box.bottom > window.innerHeight) {
    if (anchor.getBoundingClientRect().top > box.height + 12) Object.assign(node.style, { top: 'auto', bottom: '100%', marginTop: '0', marginBottom: '6px' });
    else node.scrollIntoView({ block: 'nearest' });
  }
  // `ignore`: an element whose clicks are not "outside" (the button of a menu, which closes the menu itself)
  const outside = (e) => { if (!node.contains(e.target) && !ignore?.contains(e.target)) close(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', key, true);
    node.remove();
    onClose();
  }
  // a click that opened the popover must not close it
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', key, true); });
  return { node, close };
}

/**
 * A dropdown menu under `trigger` (a button in `parent`, which is `position: relative`). `items` is a list or a function that
 * gives the list when the menu opens: { icon, label, help, onSelect } (a falsy entry is left out). More options of an item:
 * `disabled` (a muted line that cannot be selected, for example the name of the user),
 * `checked` (true or false: a check mark, or the same room without it, in place of the icon; the item is a radio item),
 * `chips` (a list of DOM nodes on the right, for example `ui-chip`) and `key` (a muted key hint on the far right). `{ sep: true }`
 * is a divider. `footer` is a muted line under a divider, { icon, text } (or null), also a value or a function. `align: 'left'`
 * opens the menu at the left edge of the trigger. Arrow keys move, Enter and Space select, Escape and a click outside close it
 * and give the focus back to the trigger. Returns { open, close }.
 */
export function menu({ trigger, parent = trigger.parentElement, items, footer = null, align = 'right' }) {
  let pop = null;
  const close = () => pop?.close();
  function open() {
    const list = (typeof items === 'function' ? items() : items).filter(Boolean);
    const foot = typeof footer === 'function' ? footer() : footer;
    const lead = (item) => (item.icon ? icon(item.icon) : item.checked === undefined ? null : item.checked ? el('span', { class: 'ui-menu-check' }, icon('check')) : el('span', { class: 'ui-menu-check' }));
    const nodes = list.map((item) => {
      if (item.sep) return el('div', { class: 'ui-menu-sep', role: 'separator' });
      const radio = item.checked !== undefined;
      return el('button', { type: 'button', class: 'ui-menu-item', role: radio ? 'menuitemradio' : 'menuitem', 'aria-checked': radio ? String(!!item.checked) : false, disabled: item.disabled, tabindex: '-1', on: { click: () => { close(); item.onSelect(); } } },
        lead(item),
        el('span', { class: 'ui-menu-text' }, el('span', { class: 'ui-menu-label', text: item.label }), item.help ? el('span', { class: 'ui-menu-help', text: item.help }) : null),
        item.chips?.length ? el('span', { class: 'ui-menu-chips' }, item.chips) : null,
        item.key ? el('kbd', { class: 'ui-menu-key', text: item.key }) : null);
    });
    const buttons = nodes.filter((n) => n.tagName === 'BUTTON' && !n.disabled);
    pop = popover({
      anchor: trigger,
      parent,
      ignore: trigger,
      content: [nodes, foot ? [el('div', { class: 'ui-menu-sep', role: 'separator' }), el('div', { class: 'ui-menu-foot', role: 'none' }, icon(foot.icon ?? 'clock'), el('span', { text: foot.text }))] : null],
      onClose: () => {
        pop = null;
        trigger.setAttribute('aria-expanded', 'false');
        const active = document.activeElement;
        if (!active || active === document.body) trigger.focus();
      },
    });
    pop.node.classList.add('ui-menu');
    if (align === 'left') pop.node.classList.add('ui-menu-left');
    pop.node.setAttribute('role', 'menu');
    pop.node.setAttribute('aria-label', trigger.getAttribute('aria-label') ?? trigger.title ?? 'Menu');
    pop.node.addEventListener('keydown', (e) => {
      const at = buttons.indexOf(document.activeElement);
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move) { e.preventDefault(); buttons[at < 0 ? (move > 0 ? 0 : buttons.length - 1) : (at + move + buttons.length) % buttons.length]?.focus(); }
      else if (e.key === 'Home') { e.preventDefault(); buttons[0]?.focus(); }
      else if (e.key === 'End') { e.preventDefault(); buttons.at(-1)?.focus(); }
      else if (e.key === 'Tab') close();
    });
    trigger.setAttribute('aria-expanded', 'true');
    (buttons.find((b) => b.getAttribute('aria-checked') === 'true') ?? buttons[0])?.focus();
  }
  trigger.addEventListener('click', () => { if (pop) close(); else open(); });
  trigger.addEventListener('keydown', (e) => { if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !pop) { e.preventDefault(); open(); } });
  return { open, close };
}

/** The "Add widget" tile: the last box of the board in the edit mode. */
export function addTile({ text = 'Add widget', onClick }) {
  return el('button', { type: 'button', class: 'ui-add-tile', on: { click: onClick } },
    el('span', { class: 'ui-add-in' }, el('span', { class: 'ui-add-plus' }, icon('plus')), el('span', { text })));
}

/** The coloured square with the text of a widget kind (badge: { text, color }). */
export const kindLogo = (badge, size = 32) => el('span', { class: 'ui-logo', style: `background:${badge?.color ?? 'var(--muted)'};width:${size}px;height:${size}px`, text: badge?.text ?? '' });
