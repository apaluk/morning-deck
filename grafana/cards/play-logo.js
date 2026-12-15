// Business Text afterRender of the Google Play card: the Google Play logo. Grafana sanitizes the HTML of a card and
// removes every <svg>, so the template has an empty span (.pl-logo) and this script draws the logo into it.
{
  const LOGO = '<path fill="#2196f3" d="M3.6 2.3 13.4 12l-9.8 9.7c-.4-.2-.6-.6-.6-1.1V3.4c0-.5.2-.9.6-1.1z"/><path fill="#34a853" d="M3.6 2.3c.4-.2 1-.2 1.6.2l11.3 6.4-3.1 3.1z"/><path fill="#fbbc04" d="m16.5 8.9 3.7 2.1c1.1.6 1.1 1.4 0 2l-3.7 2.1-3.1-3.1z"/><path fill="#ea4335" d="m13.4 12 3.1 3.1-11.3 6.4c-.6.4-1.2.4-1.6.2z"/>';
  const NS = 'http://www.w3.org/2000/svg';
  for (const el of (context.element || document).querySelectorAll('.mdk .pl-logo')) {
    if (el.firstChild) continue;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    for (const [, fill, d] of LOGO.matchAll(/<path fill="([^"]+)" d="([^"]+)"\/>/g)) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('fill', fill);
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    el.appendChild(svg);
  }
}
