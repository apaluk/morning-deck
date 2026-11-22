// Core of the page: data, helpers, refresh, collapsible cards and the panel registry.
// Panels (panels/<name>/panel.js) call registerPanel({ id, render }) and are rendered in config order.
let DATA = /*__DATA__*/null;
const PAGE = /*__PAGE__*/{ staleMinutes: 10, defaultBranches: ['develop', 'main', 'master'] };
const STALE_MS = PAGE.staleMinutes * 60 * 1000;
const BASE = location.pathname.replace(/\/$/, '');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const full = (iso) => iso ? new Date(iso).toLocaleString() : '';
function ago(iso) {
  if (!iso) return '–';
  const m = (Date.now() - new Date(iso)) / 60000;
  if (m < 1) return 'now';
  if (m < 60) return Math.floor(m) + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h';
  if (m < 43200) return Math.floor(m / 1440) + 'd';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const short = (name) => { const p = String(name || '').trim().split(/\s+/); return p.length > 1 ? p[0] + ' ' + p[p.length - 1][0] + '.' : p[0]; };
const pct = (v) => (v === null || v === undefined ? '–' : v.toFixed(2).replace(/\.?0+$/, '') + '%');
const n = (v, one, many) => (v === null || v === undefined ? '–' : v + ' ' + (v === 1 ? one : many || one + 's'));

const PANELS = [];
function registerPanel(panel) { PANELS.push(panel); }
function render() { PANELS.forEach((p) => p.render()); }

let refreshing = null;
function refresh() {
  if (refreshing) return refreshing;
  const btns = document.querySelectorAll('button.refresh');
  const metas = document.querySelectorAll('.card-head .meta');
  btns.forEach((b) => { b.disabled = true; b.textContent = '↻ Refreshing…'; });
  refreshing = fetch(BASE + '/refresh', { method: 'POST' })
    .then((res) => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
    .then((snap) => { if (snap && snap.generatedAt) DATA = snap; render(); })
    .catch((err) => { console.error(err); metas.forEach((m) => { m.textContent = 'refresh failed'; m.classList.add('err'); }); })
    .finally(() => { btns.forEach((b) => { b.disabled = false; b.textContent = '↻ Refresh'; }); refreshing = null; });
  return refreshing;
}
const stale = () => !DATA || Date.now() - new Date(DATA.generatedAt) > STALE_MS;

document.querySelectorAll('button.refresh').forEach((b) => b.addEventListener('click', refresh));

// Cards are collapsed by default. Open cards are kept in the URL hash (e.g. #prs,crash) —
// localStorage isn't available in n8n's sandbox.
const openCards = new Set(location.hash.slice(1).split(',').filter(Boolean));
function setOpen(id, open) {
  const card = document.getElementById(id);
  card.classList.toggle('open', open);
  card.querySelector('.toggle').setAttribute('aria-expanded', String(open));
  open ? openCards.add(id) : openCards.delete(id);
  try { history.replaceState(null, '', openCards.size ? '#' + [...openCards].join(',') : location.pathname); } catch (e) { /* sandboxed */ }
}
document.querySelectorAll('.toggle').forEach((t) => {
  const id = t.dataset.card;
  setOpen(id, openCards.has(id));
  t.addEventListener('click', () => setOpen(id, !document.getElementById(id).classList.contains('open')));
});
// Clicking a card's summary chips opens the card
document.querySelectorAll('.card').forEach((card) => card.querySelector('.sum')?.addEventListener('click', () => setOpen(card.id, true)));
