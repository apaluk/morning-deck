// Builds the Pipelines card data from the Azure DevOps builds (config.json → pipelines), and returns it.
// The Store pipelines node saves it in Postgres.
//   result: succeeded and partiallySucceeded count as succeeded (partial is marked), failed is failed,
//           canceled is listed but not counted. Failure rate = failed / (succeeded + failed); the board computes it.
const CONFIG = __CONFIG__;
const LIMIT = 5000; // $top of the request: a project with more runs in 90 days is cut
const cfg = CONFIG.pipelines;

const projects = $('Pipelines config').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json);
const errors = [];
const pipelines = [];
const runs = [];
let truncated = false;

const RESULT = { succeeded: 'succeeded', partiallySucceeded: 'partial', failed: 'failed', canceled: 'canceled' };
const projectUrl = (p) => `https://dev.azure.com/${p.org}/${encodeURIComponent(p.project)}`;
const base = (p) => `${projectUrl(p)}/_build`;

// The commit from the build: the SHA, and the message of a CI run (triggerInfo). A Git repo of Azure DevOps has a link.
const commitOf = (p, b) => {
  const sha = b.sourceVersion ?? null;
  if (!sha) return null;
  const repo = b.repository?.type === 'TfsGit' && b.repository?.name ? b.repository.name : null;
  return {
    sha,
    message: (b.triggerInfo?.['ci.message'] ?? '').split('\n')[0] || null,
    author: null,
    url: repo ? `${projectUrl(p)}/_git/${encodeURIComponent(repo)}/commit/${sha}` : null,
  };
};

projects.forEach((p, n) => {
  const res = answers[n] ?? {};
  if (res.error) {
    errors.push(`${p.org}/${p.project}: ${res.error.message ?? String(res.error)}`);
    return;
  }
  const list = res.value ?? [];
  if (list.length >= LIMIT) truncated = true;
  for (const d of p.definitions) {
    pipelines.push({ id: d.id, label: d.label, name: null, url: `${base(p)}?definitionId=${d.id}`, org: p.org, project: p.project });
  }
  for (const b of list) {
    const pipeline = pipelines.find((x) => x.org === p.org && x.project === p.project && x.id === b.definition?.id);
    if (!pipeline) continue;
    pipeline.name = pipeline.name ?? b.definition?.name ?? null;
    runs.push({
      id: b.id,
      pipelineId: pipeline.id,
      pipeline: pipeline.label,
      number: b.buildNumber,
      result: RESULT[b.result] ?? b.result ?? 'unknown',
      branch: (b.sourceBranch ?? '').replace(/^refs\/heads\//, ''),
      by: b.requestedFor?.displayName ?? null,
      reason: b.reason ?? null,
      startedAt: b.startTime ?? null,
      finishedAt: b.finishTime ?? null,
      url: `${base(p)}/results?buildId=${b.id}`,
      org: p.org,
      project: p.project,
      // The commit of the run. Run details adds the message and author for the newest runs (Get run commit).
      commit: commitOf(p, b),
    });
  }
});

runs.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));

const snapshot = {
  generatedAt: new Date().toISOString(),
  failWarn: cfg.failWarn,
  failBad: cfg.failBad,
  projects: projects.map((p) => ({ org: p.org, project: p.project, url: base(p) })),
  pipelines,
  runs,
  truncated,
  errors,
};
return [{ json: snapshot }];
