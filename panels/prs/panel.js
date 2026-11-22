// Pull requests panel: my PRs and PRs waiting for my review, per repo.
const VOTE = { 10: ['v-ok', 'Approved'], 5: ['v-ok', 'Approved with suggestions'], '-5': ['v-wait', 'Waiting for author'], '-10': ['v-bad', 'Rejected'] };
function reviewers(pr) {
  return pr.reviewers.filter((r) => r.vote !== 0 && !r.isGroup)
    .sort((a, b) => b.vote - a.vote)
    .map((r) => { const [cls, label] = VOTE[r.vote] || ['', '']; return '<span class="rv ' + cls + '" title="' + esc(r.name + ': ' + label) + '">' + esc(short(r.name)) + '</span>'; })
    .join('') || '<span class="muted">–</span>';
}

const STATE = { succeeded: 'OK', failed: 'Failed', running: 'Running', expired: 'Expired', canceled: 'Canceled', partial: 'Partial', none: 'No build' };
function build(pr, repo, withActions) {
  const b = pr.build || { state: 'none' };
  let text = STATE[b.state] || b.state;
  let action = '';
  let tip = text;
  if (withActions && b.state === 'failed') {
    if (b.failedStep) text += ': ' + b.failedStep;
    tip = [text, b.failedMessage].filter(Boolean).join('\n');
    if (b.failedBuildId) action = btn('Rerun', 'Retry the failed jobs', { action: 'rerun', buildId: b.failedBuildId }, repo);
  } else if (withActions && b.state === 'expired' && b.expired && b.expired.length) {
    const e = b.expired[0];
    action = btn('Rebuild', 'Queue the build again',
      e.evaluationId ? { action: 'rebuild', evaluationId: e.evaluationId } : { action: 'rebuild', definitionId: e.definitionId, prId: pr.prId }, repo);
  } else if (withActions && b.state === 'none' && repo.buildDefinitionId) {
    action = btn('Run build', 'Queue a build of this PR', { action: 'rebuild', definitionId: repo.buildDefinitionId, prId: pr.prId }, repo);
  }
  const label = b.url ? '<a href="' + esc(b.url) + '" target="_blank" rel="noopener">' + esc(text) + '</a>' : '<span>' + esc(text) + '</span>';
  return '<div class="build s-' + esc(b.state) + '" title="' + esc(tip) + '"><span class="dot"></span>' + label + action + '</div>';
}
function btn(label, title, params, repo) {
  const data = Object.assign({ org: repo.org, project: repo.project }, params);
  return '<button type="button" class="act" title="' + esc(title) + '" data-params="' + esc(JSON.stringify(data)) + '">' + label + '</button>';
}

function comments(pr) {
  const c = pr.comments || {};
  if (c.error) return '<span class="muted">?</span>';
  if (!c.total) return '<span class="muted">–</span>';
  return '<span class="' + (c.unresolved ? 'c-open' : 'muted') + '" title="unresolved / all threads">' + c.unresolved + '/' + c.total + '</span>';
}

function row(pr, repo, mine) {
  return '<div class="row' + (pr.isDraft ? ' draft' : '') + '">'
    + '<div class="title"' + (pr.isDraft ? ' title="Draft"' : '') + '><a href="' + esc(pr.url) + '" target="_blank" rel="noopener">' + esc(pr.title) + '</a>'
    + (pr.isDraft ? '<span class="draft-chip">Draft</span>' : '')
    + (pr.targetBranch && !PAGE.defaultBranches.includes(pr.targetBranch) ? '<span class="target" title="Target branch">→ ' + esc(pr.targetBranch) + '</span>' : '')
    + (pr.hasConflicts ? '<span class="warn-ic" title="Merge conflicts">⚠</span>' : '') + '</div>'
    + (mine ? '' : '<div class="author muted" title="' + esc(pr.author) + '">' + esc(short(pr.author)) + '</div>')
    + '<div class="rvs">' + reviewers(pr) + '</div>'
    + '<div class="bld">' + build(pr, repo, mine) + '</div>'
    + '<div class="num">' + comments(pr) + '</div>'
    + '<div class="num muted" title="' + esc('Last push ' + full(pr.lastPushAt) + (mine ? '' : '\nOpened ' + full(pr.createdAt))) + '">' + ago(pr.lastPushAt) + '</div>'
    + '</div>';
}

function list(cls, title, prs, repo, mine, emptyText) {
  return '<div class="' + cls + '"><div class="group">' + title + ' (' + prs.length + ')</div>'
    + (prs.length ? prs.map((p) => row(p, repo, mine)).join('') : '<div class="empty">' + emptyText + '</div>') + '</div>';
}

function pill(cls, n, label, prs) {
  const tip = prs.map((p) => '• ' + p.title).join('\n');
  return '<button type="button" class="pill ' + (n ? cls : '') + '" title="' + esc(tip) + '"><b>' + n + '</b> ' + label + '</button>';
}
function summary() {
  const all = (k) => DATA.repos.flatMap((r) => r[k]);
  const ready = all('mine').filter((p) => p.ready);
  const problems = all('mine').filter((p) => p.problem);
  const review = all('review').filter((p) => p.needsMe);
  const errors = DATA.repos.filter((r) => r.error).map((r) => r.label + ': ' + r.error);
  document.getElementById('summary').innerHTML =
    (errors.length ? '<span class="pill bad" title="' + esc(errors.join('\n')) + '">⚠ errors</span>' : '')
    + pill('ok', ready.length, 'ready to merge', ready)
    + pill('bad', problems.length, 'with problems', problems)
    + pill('', review.length, 'need my review', review);
}

function renderPrs() {
  const body = document.getElementById('pr-body');
  const upd = document.getElementById('updated');
  if (!DATA) { body.innerHTML = '<div class="empty" style="padding:10px">No data yet.</div>'; upd.textContent = ''; return; }
  upd.textContent = 'updated ' + ago(DATA.generatedAt) + (ago(DATA.generatedAt) === 'now' ? '' : ' ago');
  upd.title = full(DATA.generatedAt);
  upd.classList.remove('err');
  summary();
  const many = DATA.repos.length > 1;
  // repos where I have nothing (no own PR, nothing to review) are not shown
  const repos = DATA.repos.filter((r) => r.mine.length || r.review.length || r.error);
  if (!repos.length) { body.innerHTML = '<div class="empty" style="padding:10px 14px">Nothing for you in any repo.</div>'; return; }
  body.innerHTML = repos.map((r) => {
    const head = many ? '<div class="repo-head"><a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + esc(r.label) + '</a></div>' : '';
    const error = r.error ? '<div class="empty" style="color:var(--red)">' + esc(r.error) + '</div>' : '';
    return head + error + (r.mine.length ? list('mine', 'Mine', r.mine, r, true, '') : '')
      + (r.review.length ? list('review', 'To review', r.review, r, false, '') : '');
  }).join('');
}
registerPanel({ id: 'prs', render: renderPrs });

// Rerun / Rebuild / Run build buttons
document.getElementById('pr-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button.act');
  if (!b) return;
  b.disabled = true; b.textContent = '…';
  try {
    // form-encoded = "simple" CORS request, no preflight (the page runs in n8n's sandbox, Origin: null)
    const res = await fetch(BASE + '/action', { method: 'POST', body: new URLSearchParams(JSON.parse(b.dataset.params)) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    b.textContent = 'Queued ✓';
    setTimeout(refresh, 5000);
  } catch (err) {
    console.error(err);
    b.textContent = 'Failed'; b.disabled = false;
  }
});
