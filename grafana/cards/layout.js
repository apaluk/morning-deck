// Business Text afterRender of every card, before its own script: the board on a phone and a tablet.
// Grafana gives each panel the height of its grid slot, and below 769 px it stacks the panels in one column with
// those heights. So:
// - phone (up to 768 px): the panels stay stacked, each as high as its card (no empty space under a short card);
// - tablet (769-1099 px): two columns instead of the narrow desktop grid. The brief, the range chooser and the
//   incidents span both columns; the other cards go in pairs.
// The rules go into one <style id="mdk-layout"> in the page. The height of a card is the CSS variable --mdk-h on its
// grid item, set here and kept current with a ResizeObserver. The desktop (1100 px and more) is not changed.
{
  const CSS = `
@media (max-width: 1099.98px) {
  .react-grid-item[style*="--mdk-h"] .mdk:not(.pipes) { height: auto !important; overflow: visible !important; }
  .react-grid-item[style*="--mdk-h"] .dt-row { height: auto !important; }
}
@media (max-width: 768.98px) {
  .react-grid-item[style*="--mdk-h"] { height: var(--mdk-h) !important; }
}
@media (min-width: 769px) and (max-width: 1099.98px) {
  .react-grid-layout:has(> .react-grid-item .mdk.brief) { display: grid !important; grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px; height: auto !important; align-items: stretch; padding-bottom: 16px; }
  .react-grid-layout:has(> .react-grid-item .mdk.brief) > .react-grid-item { position: relative !important; transform: none !important;
    width: auto !important; height: auto !important; min-height: var(--mdk-h, 200px); }
  .react-grid-layout:has(> .react-grid-item .mdk.brief) > .react-grid-item:has(.mdk.brief, .mdk.rng, .mdk.sla) { grid-column: 1 / -1; }
  /* the PR card without the Pipelines card (off): alone before the incidents, so as wide as they are */
  .react-grid-layout:has(> .react-grid-item .mdk.brief) > .react-grid-item:has(.mdk.prs):has(+ .react-grid-item .mdk.sla) { grid-column: 1 / -1; }
}`;
  let style = document.getElementById('mdk-layout');
  if (!style) {
    style = document.createElement('style');
    style.id = 'mdk-layout';
    document.head.appendChild(style);
  }
  if (style.textContent !== CSS) style.textContent = CSS;

  const el = context.element;
  const item = el && el.closest('.react-grid-item');
  const mdk = el && el.querySelector('.mdk');
  if (item && mdk) {
    // the panel content that scrolls: the first ancestor of the card with a fixed height
    const box = mdk.closest('.dt-row')?.parentElement;
    const fit = () => {
      if (!box) return;
      // the ring of the pipelines scales with the card: a fixed height
      if (mdk.matches('.pipes:not(.open):not(.empty)')) return item.style.setProperty('--mdk-h', '200px');
      const row = mdk.closest('.dt-row');
      const rs = getComputedStyle(row);
      const bs = getComputedStyle(box);
      const content = row.getBoundingClientRect().height + parseFloat(rs.marginTop) + parseFloat(rs.marginBottom)
        + parseFloat(bs.paddingTop) + parseFloat(bs.paddingBottom);
      const chrome = item.getBoundingClientRect().height - box.clientHeight;
      const h = Math.ceil(chrome + content);
      if (h > 0 && item.style.getPropertyValue('--mdk-h') !== h + 'px') item.style.setProperty('--mdk-h', h + 'px');
    };
    item.__mdkFit?.disconnect();
    if (typeof ResizeObserver === 'function') {
      item.__mdkFit = new ResizeObserver(() => requestAnimationFrame(fit));
      item.__mdkFit.observe(mdk);
    }
    fit();
  }
}
