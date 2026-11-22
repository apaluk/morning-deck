// Groups PRs per repo and caches the result in the workflow's static data.
//   mine   = my PRs, newest push first
//   review = others' PRs where I'm a reviewer and haven't approved yet, oldest first
// Note: static data is only persisted for production runs (published workflow), not for manual test runs.
const prs = $input.all().map((i) => i.json).filter((p) => p.prId);
const cfgs = $('Config').all().map((i) => i.json);
// A failed PR list (bad token, wrong repo name) continues as an error item, one per Config item.
const listErrors = $('List active PRs').all().map((i) => i.json.error);
// HTTP errors look like `404 - "<body>"`; an HTML body (a login or error page) is cut off.
const errorText = (e) => (e ? String(e.message ?? e.description ?? e).replace(/ - "\s*<[\s\S]*$/, '').slice(0, 200) : undefined);
const byLastPush = (a, b) => new Date(b.lastPushAt) - new Date(a.lastPushAt);
const byOpened = (a, b) => new Date(a.createdAt) - new Date(b.createdAt);
const waitsForMe = (p) => p.reviewers.some((r) => r.isMe && r.vote < 5);
// Pipeline used by "Run build": from Config, else the one most of the repo's PRs build with
const mostCommon = (ids) => {
  const n = {};
  ids.forEach((id) => { n[id] = (n[id] ?? 0) + 1; });
  const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  return top ? Number(top[0]) : null;
};
const approved = (r) => r.vote >= 5;
// Flags for the collapsed summary (drafts never count)
//   mine:   problem = not a draft, and unresolved comments, failed build or merge conflicts
//           ready   = not a draft, at least 2 approvals, and the build is not failing
//   review: needsMe = not a draft
const withFlags = (p) => {
  const people = p.reviewers.filter((r) => !r.isGroup);
  if (p.isMine) {
    const problem = !p.isDraft && ((p.comments?.unresolved ?? 0) > 0 || p.build?.state === 'failed' || !!p.hasConflicts);
    const approvals = people.filter(approved).length;
    return { ...p, problem, ready: !p.isDraft && approvals >= 2 && p.build?.state !== 'failed' };
  }
  return { ...p, needsMe: !p.isDraft };
};
const snapshot = {
  generatedAt: new Date().toISOString(),
  repos: cfgs.map((c, i) => {
    const list = prs.filter((p) => p.repoLabel === c.label).map(withFlags);
    return {
      label: c.label,
      org: c.org,
      project: c.project,
      buildDefinitionId: c.buildDefinitionId ?? mostCommon(list.flatMap((p) => p.build?.definitionIds ?? [])),
      url: `https://dev.azure.com/${c.org}/${encodeURIComponent(c.project)}/_git/${encodeURIComponent(c.repo)}/pullrequests`,
      mine: list.filter((p) => p.isMine).sort(byLastPush),
      review: list.filter((p) => !p.isMine && waitsForMe(p)).sort(byOpened),
      error: errorText(listErrors[i]),
    };
  }),
};
$getWorkflowStaticData('global').snapshot = snapshot;
return [{ json: snapshot }];
