// Crashlytics panel: crash-free users/sessions, ANR rate, latest release, top and new crashes.
function issues(title, list, emptyText) {
  return '<div class="group">' + title + '</div>' + (list.length ? list.map((i) =>
    '<div class="issue"><div style="min-width:0"><a href="' + esc(i.url) + '" target="_blank" rel="noopener" title="' + esc(i.title) + '">' + esc(i.title) + '</a>'
    + (i.subtitle ? '<div class="sub" title="' + esc(i.subtitle) + '">' + esc(i.subtitle) + '</div>' : '') + '</div>'
    + '<div class="num muted">' + n(i.users, 'user') + '</div><div class="num muted">' + n(i.events, 'crash', 'crashes') + '</div></div>').join('')
    : '<div class="empty">' + emptyText + '</div>');
}
function renderCrash() {
  const c = DATA && DATA.crash;
  const upd = document.getElementById('crash-updated');
  const sum = document.getElementById('crash-summary');
  const body = document.getElementById('crash-body');
  if (!c || !c.apps.length) { upd.textContent = ''; sum.innerHTML = ''; body.innerHTML = '<div class="empty" style="padding:10px 14px">No Crashlytics data yet.</div>'; return; }
  upd.textContent = 'last ' + c.apps[0].days + ' days · updated ' + ago(c.generatedAt) + (ago(c.generatedAt) === 'now' ? '' : ' ago');
  upd.title = full(c.generatedAt);
  upd.classList.remove('err');
  // Green/red: crash-free above crashFreeMin (90%) is green; ANR at or below anrMax (1%) is green
  const cf = (a, v) => (v === null || v === undefined ? '' : v > a.crashFreeMin ? 'ok' : 'bad');
  const an = (a, v) => (v === null || v === undefined ? '' : v > a.anrMax ? 'bad' : 'ok');
  const metrics = (a, m, tip) =>
    '<span class="pill ' + cf(a, m.crashFreeUsers) + '" title="' + esc(tip + 'crash-free users') + '"><b>' + pct(m.crashFreeUsers) + '</b> users</span>'
    + '<span class="pill ' + cf(a, m.crashFreeSessions) + '" title="' + esc(tip + 'crash-free sessions') + '"><b>' + pct(m.crashFreeSessions) + '</b> sessions</span>'
    + (a.anrTracked ? '<span class="pill ' + an(a, m.anrRate) + '" title="' + esc(tip + (m.anrUsers ?? '?') + ' of ' + (m.users ?? '?') + ' users had an ANR') + '"><b>' + pct(m.anrRate) + '</b> ANR</span>' : '');
  sum.innerHTML = c.apps.map((a) => {
    const l = a.latest;
    return (c.apps.length > 1 ? '<span class="pill">' + esc(a.label) + '</span>' : '')
      + (a.errors.length ? '<span class="pill bad" title="' + esc(a.errors.join('\n')) + '">⚠ errors</span>' : '')
      + '<span class="tag">All</span>' + metrics(a, a, 'All versions, last ' + a.days + ' days: ')
      + (l ? '<span class="tag" title="' + esc('Latest release ' + l.version + ' (' + l.build + '), ' + (l.users ?? '?') + ' users') + '">' + esc(l.version.replace(/-[0-9a-f]{6,}$/, '')) + '</span>'
        + metrics(a, l, 'Latest release ' + l.version + ': ') : '');
  }).join('');
  body.innerHTML = c.apps.map((a) => '<div class="crash-app">'
    + (c.apps.length > 1 ? '<h3><a href="' + esc(a.console) + '" target="_blank" rel="noopener">' + esc(a.label) + '</a></h3>' : '')
    + (a.errors.length ? '<div class="empty" style="color:var(--red)">' + a.errors.map(esc).join('<br>') + '</div>' : '')
    + (a.latest ? '<div class="group">Latest release</div><div class="issue" style="border-top:0"><div>' + esc(a.latest.version) + ' <span class="muted">(' + esc(a.latest.build) + ')</span></div>'
      + '<div class="num muted">' + n(a.latest.users, 'user') + '</div><div class="num muted">' + n(a.latest.anrUsers, 'ANR user') + '</div></div>' : '')
    + issues('Top crashes' + (a.issuesVersion ? ' · ' + a.issuesVersion.replace(/-[0-9a-f]{6,}( |$)/, '$1') : ' · all versions'), a.top, 'No crashes.')
    + issues('New crashes' + (a.issuesVersion ? ' · ' + a.issuesVersion.replace(/-[0-9a-f]{6,}( |$)/, '$1') : ' · all versions'), a.fresh, 'No new crashes.')
    + '</div>').join('');
}
registerPanel({ id: 'crash', render: renderCrash });
