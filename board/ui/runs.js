// Board UI: the script of the run ring and the run rows (docs/ui.md), for Pipelines and GitHub Actions.
// - Compact card: draws the ring of the newest runs (data-runs: s = succeeded, f = failed, c = canceled, newest first).
//   One segment per run (at most 60), the newest at the top, then clockwise. The gap between the segments shrinks
//   with more runs. No runs: one grey ring. The ring is as big as the card is high (cards.css). Each segment has a
//   tooltip with its run (data-tips: a JSON list of texts in the same order). A click on a segment opens its run in
//   the tool in a new tab (data-urls); a click on the rest of the ring opens the panel view.
// - Compact card: a click anywhere opens the panel view (the link of the ring), except on another link (the tool link).
// - Panel view: the filter chips All / Succeeded / Failed of the run list. A click sets a class on the card root
//   (f-succeeded or f-failed); cards.css hides the other rows. No reload. The choice stays in window.__mdkPipeFilter,
//   because the card is drawn again when the data refreshes.
const root = context.element || document;
const SVG = 'http://www.w3.org/2000/svg';
const ring = root.querySelector('.mdk.pipes .ring');
if (ring && !ring.querySelector('svg')) {
  const runs = (ring.dataset.runs || '').split('').filter((x) => 'sfc'.includes(x));
  const list = (value) => { try { return JSON.parse(value || '[]'); } catch (e) { return []; } };
  const tips = list(ring.dataset.tips), urls = list(ring.dataset.urls);
  const size = 104, r = 44, c = size / 2;
  const gap = runs.length > 1 ? Math.min(4, (360 / runs.length) * 0.25) : 0;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  const point = (deg) => [c + r * Math.cos((deg * Math.PI) / 180), c + r * Math.sin((deg * Math.PI) / 180)];
  const add = (d, cls, tip, url) => {
    const p = document.createElementNS(SVG, d ? 'path' : 'circle');
    if (d) p.setAttribute('d', d); else { p.setAttribute('cx', c); p.setAttribute('cy', c); p.setAttribute('r', r); }
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke-width', '12');
    p.setAttribute('class', cls);
    if (/^https:\/\//.test(url || '')) p.dataset.url = url;
    if (tip) {
      const t = document.createElementNS(SVG, 'title');
      t.textContent = tip;
      p.appendChild(t);
    }
    svg.appendChild(p);
  };
  if (runs.length <= 1) {
    add(null, runs[0] || 'e', tips[0], urls[0]);
  } else {
    runs.forEach((x, i) => {
      const [x0, y0] = point((i / runs.length) * 360 - 90 + gap / 2);
      const [x1, y1] = point(((i + 1) / runs.length) * 360 - 90 - gap / 2);
      add(`M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`, x, tips[i], urls[i]);
    });
  }
  svg.addEventListener('click', (event) => {
    const url = event.target.closest('[data-url]')?.dataset.url;
    if (!url) return;
    event.preventDefault();
    event.stopPropagation();
    window.open(url, '_blank', 'noopener');
  });
  ring.prepend(svg);
}

const card = root.querySelector('.mdk.pipes');
if (card && ring && !card.classList.contains('open')) {
  const onOpen = (event) => {
    if (event.target.closest('a')) return;
    ring.click();
  };
  card.addEventListener('click', onOpen);
  return () => card.removeEventListener('click', onOpen);
}
const chips = card ? [...card.querySelectorAll('.ui-filter')] : [];
if (chips.length) {
  const show = (value) => {
    card.classList.remove('f-succeeded', 'f-failed');
    if (value !== 'all') card.classList.add('f-' + value);
    chips.forEach((c) => c.setAttribute('aria-pressed', c.dataset.filter === value ? 'true' : 'false'));
  };
  const onClick = (event) => {
    const chip = event.target.closest('.ui-filter');
    if (!chip) return;
    window.__mdkPipeFilter = chip.dataset.filter;
    show(chip.dataset.filter);
  };
  show(window.__mdkPipeFilter || 'all');
  card.addEventListener('click', onClick);
  return () => card.removeEventListener('click', onClick);
}
