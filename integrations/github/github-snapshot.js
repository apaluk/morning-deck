// Builds the GitHub snapshot from the answers of Call GitHub, and returns it. The Store GitHub node saves it.
//   repos      one entry for each selected repository, with its open pull requests (group: mine, review, bots or other)
//   workflows  one entry for each selected workflow
//   runs       the newest completed runs of the workflows
//   errors     what did not work (a missing connection, a token without a permission, a repository that is not found)
// The answers come in the order of the requests (GitHub config sorts them by connection), one answer for each request.
const calls = $('GitHub config').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json);
const errors = [...(calls[0]?.errors ?? [])];
const repos = [];
const workflows = [];
const runs = [];

// An error of the request (HTTP error, continue on error) as a short text
const errorText = (e) => String(e?.message ?? e?.description ?? e ?? 'no answer').replace(/<[\s\S]*$/, '').slice(0, 200);
const failed = (a) => (a == null ? 'no answer' : a.error ? errorText(a.error) : null);

const BAD_CHECK = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR'];
// The state of the checks of the newest commit as build_state, and the first failed check
function checks(pr) {
  const roll = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  if (!roll) return { state: 'none', failed: null };
  const bad = (roll.contexts?.nodes ?? []).find((c) => (c.__typename === 'CheckRun' ? BAD_CHECK.includes(c.conclusion) : BAD_CHECK.includes(c.state)));
  const first = bad ? { name: bad.name ?? bad.context, url: bad.detailsUrl ?? bad.targetUrl ?? null } : null;
  if (roll.state === 'SUCCESS') return { state: 'succeeded', failed: null };
  if (roll.state === 'FAILURE' || roll.state === 'ERROR') return { state: 'failed', failed: first };
  return { state: 'running', failed: null };
}

function pullRequest(pr, viewer) {
  const author = pr.author?.login ?? 'ghost';
  const isBot = pr.author?.__typename === 'Bot' || /\[bot\]$/.test(author);
  const requested = (pr.reviewRequests?.nodes ?? []).map((n) => n.requestedReviewer).filter(Boolean).map((r) => r.login ?? r.slug).filter(Boolean);
  const reviews = (pr.latestReviews?.nodes ?? []).filter((r) => r.author?.login && r.state !== 'PENDING')
    .map((r) => ({ name: r.author.login, state: r.state }));
  const mine = !!viewer && author === viewer;
  const waitsForMe = !!viewer && requested.includes(viewer);
  const askedAt = (pr.timelineItems?.nodes ?? []).filter((n) => n?.requestedReviewer?.login === viewer).map((n) => n.createdAt).sort().at(-1) ?? pr.createdAt;
  const check = checks(pr);
  return {
    number: pr.number, title: pr.title, url: pr.url, author, isBot, isDraft: !!pr.isDraft, createdAt: pr.createdAt, updatedAt: pr.updatedAt,
    mergeable: pr.mergeable, reviewDecision: pr.reviewDecision ?? null, requested, reviews, waitsForMe, requestedAt: waitsForMe ? askedAt : null,
    unresolved: (pr.reviewThreads?.nodes ?? []).filter((t) => !t.isResolved).length,
    build: check.state, failedCheck: check.failed,
    group: mine ? 'mine' : isBot ? 'bots' : waitsForMe && !pr.isDraft ? 'review' : 'other',
  };
}

if (answers.length !== calls.length) {
  // not one answer for each request: no safe pairing, so say it and save nothing else
  errors.push(`GitHub gave ${answers.length} answers for ${calls.length} requests.`);
} else {
  calls.forEach((call, i) => {
    const meta = call.meta ?? {};
    const answer = answers[i];
    if (meta.kind === 'none') return;
    const bad = failed(answer);
    if (meta.kind === 'prs') {
      const viewer = answer?.data?.viewer?.login ?? null;
      meta.repos.forEach((r, k) => {
        const node = answer?.data?.[`r${k}`];
        // an error of this repository (path r<k>), or of the whole query (no path, for example a bad request)
        const gql = (answer?.errors ?? []).find((e) => e.path?.[0] === `r${k}`)?.message ?? (answer?.data ? undefined : (answer?.errors ?? []).find((e) => !e.path)?.message);
        const message = bad ?? (node ? null : gql ?? 'Not found. Check the name and the permissions of the token.');
        if (message) errors.push(`${meta.owner}/${r.repo}: ${message}`);
        repos.push({
          owner: meta.owner, repo: r.repo, label: r.label, url: node?.url ?? null, viewer, error: message ?? undefined,
          prs: message ? [] : (node.pullRequests?.nodes ?? []).filter(Boolean).map((p) => pullRequest(p, viewer)),
        });
      });
    } else if (meta.kind === 'runs') {
      const w = meta.workflow;
      const message = bad ?? (Array.isArray(answer?.workflow_runs) ? null : errorText(answer?.message ?? 'no runs in the answer'));
      if (message) errors.push(`${w.owner}/${w.repo} ${w.workflow}: ${message}`);
      workflows.push({ ...w, url: `https://github.com/${w.owner}/${w.repo}/actions/workflows/${w.workflow}`, error: message ?? undefined });
      for (const r of message ? [] : answer.workflow_runs) {
        runs.push({
          ...w, id: r.id, number: r.run_number, title: r.display_title ?? r.name, event: r.event, by: r.actor?.login ?? null, runBranch: r.head_branch,
          sha: r.head_sha, message: (r.head_commit?.message ?? '').split('\n')[0], url: r.html_url,
          result: r.conclusion === 'success' ? 'succeeded' : ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion) ? 'failed' : 'canceled',
          conclusion: r.conclusion, startedAt: r.run_started_at ?? r.created_at, finishedAt: r.updated_at,
        });
      }
    }
  });
}

return [{ json: { generatedAt: new Date().toISOString(), repos, workflows, runs, errors } }];
