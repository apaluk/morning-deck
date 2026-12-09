// Business Text afterRender of the PR card: the filters (the counts of the card and the chips) and the build buttons
// (Rerun, Rebuild, Run build) of my PRs.
// A click sends the params to the n8n webhook <path>/action (the dashboard variable action_url).
// The body is form-encoded, so the browser sends a simple CORS request without a preflight.
const root = context.element || document;
const DEFAULT_URL = 'http://localhost:5678/webhook/morning-deck/action';
let url = DEFAULT_URL;
if (typeof context.grafana?.replaceVariables === 'function') {
  const v = context.grafana.replaceVariables('${action_url}');
  if (v && v.indexOf('$') < 0) url = v;
}
const buttons = [...root.querySelectorAll('.mdk .act')];
const timers = [];
const handlers = buttons.map((button) => {
  const p = button.querySelector('.act-params');
  let params = null;
  try { params = JSON.parse(p ? p.textContent : ''); } catch { params = null; }
  const label = button.firstChild ? button.firstChild.textContent : button.textContent;
  const onClick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!params || button.classList.contains('busy') || button.classList.contains('done')) return;
    button.classList.remove('fail');
    button.classList.add('busy');
    button.textContent = '…';
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams(params) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      button.classList.remove('busy');
      button.classList.add('done');
      button.textContent = 'Queued ✓';
      // Show the new build state when n8n has saved the next snapshot
      timers.push(setTimeout(() => { if (typeof context.grafana?.refresh === 'function') context.grafana.refresh(); }, 5000));
    } catch (err) {
      console.error('Morning Deck: the build action failed', err);
      button.classList.remove('busy');
      button.classList.add('fail');
      button.textContent = 'Failed · ' + label;
      button.title = 'The request to ' + url + ' failed. Click to try again.';
    }
  };
  button.addEventListener('click', onClick);
  return [button, onClick];
});

// Filters. In the panel view the counts are chips: a click selects or clears a chip, and a PR shows when it is in
// every selected chip. A chip shows how many PRs it adds to the selection; a chip with 0 cannot be selected.
// On the board, a click on a count of the card opens the panel view with that chip selected.
// The template has no data attributes (Grafana can remove them), so chips, counts and rows carry classes:
// flt-<key>, pt-<key> and f-<key>. The selection is kept on window, so it stays when Grafana renders the card again.
const KEYS = ['mine', 'review', 'comments', 'author', 'build', 'ready'];
const keyOf = (el, prefix) => KEYS.find((k) => el.classList.contains(prefix + k));
const chips = [...root.querySelectorAll('.mdk .prs-top .flt')];
const clear = root.querySelector('.mdk .prs-top .flt-clear');
const rows = [...root.querySelectorAll('.mdk .prt:not(.head)')];
const selected = () => (Array.isArray(window.__mdkPrFilter) ? window.__mdkPrFilter.filter((k) => KEYS.includes(k)) : []);
const matches = (row, keys) => keys.every((k) => row.classList.contains('f-' + k));
function applyFilter() {
  if (!chips.length) return;
  let sel = selected();
  if (sel.length && !rows.some((r) => matches(r, sel))) sel = window.__mdkPrFilter = []; // nothing left after new data
  chips.forEach((c) => {
    const k = keyOf(c, 'flt-');
    const on = sel.includes(k);
    const n = rows.filter((r) => matches(r, on ? sel : [...sel, k])).length;
    c.classList.toggle('on', on);
    c.classList.toggle('off', !on && !n);
    c.title = on ? 'Click to remove this filter' : n ? (sel.length ? 'Show only these PRs too' : 'Show only these PRs') : 'No PRs with the selected filters';
    const fn = c.querySelector('.fn');
    if (fn) fn.textContent = String(n);
  });
  if (clear) clear.hidden = !sel.length;
  root.querySelectorAll('.mdk .repo').forEach((repo) => {
    let shown = 0;
    repo.querySelectorAll('.prt.head').forEach((head) => {
      const list = head.classList.contains('mine') ? 'mine' : 'review';
      const n = [...repo.querySelectorAll('.prt.' + list + ':not(.head)')]
        .filter((row) => { const hide = !matches(row, sel); row.hidden = hide; return !hide; }).length;
      head.hidden = !n;
      const hn = head.querySelector('.hn');
      if (hn) hn.textContent = String(n);
      shown += n;
    });
    repo.hidden = !shown;
  });
}
const listen = (el, fn) => { el.addEventListener('click', fn); return [el, fn]; };
const filterHandlers = chips.map((chip) => listen(chip, (e) => {
  e.preventDefault();
  if (chip.classList.contains('off')) return;
  const k = keyOf(chip, 'flt-');
  const sel = selected();
  window.__mdkPrFilter = sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k];
  applyFilter();
}));
if (clear) filterHandlers.push(listen(clear, (e) => { e.preventDefault(); window.__mdkPrFilter = []; applyFilter(); }));
// The counts of the board are links to the panel view: set the filter before Grafana opens it. A count of 0 and
// "my PRs" open all PRs: the "my PRs" chip is not selected.
root.querySelectorAll('.mdk .pr-b .pt').forEach((el) => filterHandlers.push(listen(el, () => {
  const k = keyOf(el, 'pt-');
  window.__mdkPrFilter = k && k !== 'mine' && !el.classList.contains('none') ? [k] : [];
})));
// A click on the rest of the card (outside a count) opens the panel view with all PRs: it clicks the "my PRs" link
// (Grafana follows it), then clears the filters that were selected before.
const card = root.querySelector('.mdk.prs:not(.open)');
const open = card && card.querySelector('.pr-b a.pt');
if (open) {
  filterHandlers.push(listen(card, (e) => {
    if (e.target.closest('a')) return;
    open.click();
    window.__mdkPrFilter = [];
  }));
}
applyFilter();

return () => {
  handlers.forEach(([b, h]) => b.removeEventListener('click', h));
  filterHandlers.forEach(([el, h]) => el.removeEventListener('click', h));
  timers.forEach(clearTimeout);
};
