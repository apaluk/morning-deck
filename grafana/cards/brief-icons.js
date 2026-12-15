// Business Text afterRender of the brief: the SVG icons of the items. Grafana sanitizes the HTML of a card and removes
// every <svg>. So the template has the text icon and the icon name (data-ico), and this script puts in the SVG
// after the render, as charts.js does with the graphs. The build puts the icon map (scripts/grafana.mjs, briefIcons:
// the paths of each Lucide icon) in place of the marker. An item without an icon keeps its text icon.
{
  const ICONS = __BRIEF_ICONS__;
  const NS = 'http://www.w3.org/2000/svg';
  for (const el of (context.element || document).querySelectorAll('.mdk.brief .ico[data-ico]')) {
    const paths = ICONS[el.dataset.ico];
    if (!paths) continue;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    el.replaceChildren(svg);
  }
}
