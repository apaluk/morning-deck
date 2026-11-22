// Incidents panel: a Jira Service Management queue (mine, unassigned, others) with time to resolution.
// Time to resolution: red when breached, amber under 24 h, grey when the SLA clock is paused
function ttr(i) {
  const s = i.sla;
  if (!s) return '<span class="muted">–</span>';
  const cls = s.breached ? 'ttr-bad' : s.paused ? 'ttr-paused' : s.remainingMs < 86400000 ? 'ttr-warn' : '';
  const tip = (s.breached ? 'Breached' : s.paused ? 'Paused' : 'Due') + (s.breachAt ? ' · ' + full(s.breachAt) : '');
  return '<span class="' + cls + '" title="' + esc(tip) + '">' + esc(s.remaining ?? '–') + (s.paused ? ' ⏸' : '') + '</span>';
}
function incRows(title, list, emptyText) {
  return '<div class="group">' + title + ' (' + list.length + ')</div>' + (list.length ? list.map((i) =>
    '<div class="inc"><div style="min-width:0"><span class="key">' + esc(i.key) + '</span><a href="' + esc(i.url) + '" target="_blank" rel="noopener" title="' + esc((i.type || '') + ' · ' + (i.priority || '')) + '">' + esc(i.title) + '</a></div>'
    + '<div class="muted">' + esc(i.status) + '</div><div class="num">' + ttr(i) + '</div></div>').join('')
    : '<div class="empty">' + emptyText + '</div>');
}
function renderIncidents() {
  const d = DATA && DATA.incidents;
  const upd = document.getElementById('inc-updated');
  const sum = document.getElementById('inc-summary');
  const body = document.getElementById('inc-body');
  if (!d) { upd.textContent = ''; sum.innerHTML = ''; body.innerHTML = '<div class="empty" style="padding:10px 14px">No Jira data yet.</div>'; return; }
  upd.textContent = d.queue + ' · updated ' + ago(d.generatedAt) + (ago(d.generatedAt) === 'now' ? '' : ' ago');
  upd.title = full(d.generatedAt);
  upd.classList.remove('err');
  const titles = (list) => list.map((i) => '• ' + i.key + ' ' + i.title).join('\n');
  const isInProgress = (i) => (i.status || '').toLowerCase() === 'in progress';
  const inProgress = d.mine.filter(isInProgress);
  const otherMine = d.mine.filter((i) => !isInProgress(i));
  // highest severity of the time to resolution: red = breached, amber = less than 24 h left (paused clocks don't count)
  const severity = (list) => list.some((i) => i.sla && (i.sla.breached || i.sla.remainingMs < 0)) ? 'bad'
    : list.some((i) => i.sla && !i.sla.paused && i.sla.remainingMs < 86400000) ? 'warn' : '';
  const chip = (cls, n, label, list) => '<button type="button" class="pill ' + cls + '" title="' + esc(titles(list)) + '"><b>' + n + '</b> ' + label + '</button>';
  sum.innerHTML = (d.errors.length ? '<span class="pill bad" title="' + esc(d.errors.join('\n')) + '">⚠ errors</span>' : '')
    + '<span class="tag">Team</span>' + chip('', d.unassigned.length, 'unassigned', d.unassigned)
    + '<span class="tag">Mine</span>' + chip(severity(inProgress), inProgress.length, 'in progress', inProgress)
    + chip('', otherMine.length, 'others', otherMine);
  const people = Object.entries(d.othersByPerson || {}).map(([n, c]) => n + ': ' + c).join('\n');
  body.innerHTML = (d.errors.length ? '<div class="empty" style="color:var(--red)">' + d.errors.map(esc).join('<br>') + '</div>' : '')
    + incRows('Mine', d.mine, 'Nothing assigned to you.')
    + incRows('Unassigned', d.unassigned, 'No unassigned incidents.')
    + '<div class="others" title="' + esc(people) + '">' + d.othersCount + ' more incident' + (d.othersCount === 1 ? ' is' : 's are') + ' assigned to other people.'
    + (d.truncated ? ' Only the first 100 incidents were loaded.' : '')
    + ' <a href="' + esc(d.queueUrl) + '" target="_blank" rel="noopener" style="color:inherit">Open queue</a></div>';
}
registerPanel({ id: 'incidents', render: renderIncidents });
