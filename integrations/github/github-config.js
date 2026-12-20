// Builds the requests to the GitHub API (config.json → github), one item for each request, for Call GitHub.
//   prs   one GraphQL request for each owner: the open pull requests of all its selected repositories, and the login
//         of the token (viewer)
//   runs  one REST request for each selected workflow: its newest completed runs
// A fine-grained token reads one owner, so Call GitHub has one copy for each connection (the build, scripts/build.mjs →
// fanOut). `connection` is the index of the connection of the owner (CONFIG.connections.github). The items are sorted by
// connection, so the answers come back in the same order, and GitHub snapshot pairs them by position.
const CONFIG = __CONFIG__;
const GH = CONFIG.github ?? {};
const API = String(GH.apiUrl || 'https://api.github.com').replace(/\/$/, '');
const OWNERS = CONFIG.connections?.github ?? [];
const RUNS = 30;

const PR_FIELDS = `number title url isDraft createdAt updatedAt mergeable reviewDecision
  author { login __typename }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } } }
  latestReviews(first: 20) { nodes { state submittedAt author { login } } }
  reviewThreads(first: 100) { nodes { isResolved } }
  timelineItems(last: 20, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { ... on User { login } } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes { __typename
    ... on CheckRun { name conclusion detailsUrl }
    ... on StatusContext { context state targetUrl } } } } } } }`;

const q = (s) => JSON.stringify(String(s));
const errors = [];
const requests = [];
// GitHub names are not case-sensitive
const connectionOf = (owner) => OWNERS.findIndex((o) => String(o ?? '').toLowerCase() === String(owner ?? '').toLowerCase());
const label = (r) => r.label || r.repo;

// pull requests: the repositories of an owner in one query (the alias r<i> is the place in `repos`)
const byOwner = new Map();
for (const r of GH.repos ?? []) byOwner.set(r.owner, [...(byOwner.get(r.owner) ?? []), r]);
for (const [owner, repos] of byOwner) {
  const connection = connectionOf(owner);
  if (connection < 0) { errors.push(`${owner}: no GitHub connection for this owner. Add one in the Setup panel.`); continue; }
  const query = `{ viewer { login } ${repos.map((r, i) => `r${i}: repository(owner: ${q(r.owner)}, name: ${q(r.repo)}) { url pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PR_FIELDS} } } }`).join(' ')} }`;
  requests.push({ connection, method: 'POST', url: `${API}/graphql`, body: { query }, meta: { kind: 'prs', owner, repos: repos.map((r) => ({ repo: r.repo, label: label(r) })) } });
}

// runs of the workflows
for (const w of GH.workflows ?? []) {
  const connection = connectionOf(w.owner);
  if (connection < 0) { errors.push(`${w.owner}: no GitHub connection for this owner. Add one in the Setup panel.`); continue; }
  const params = `per_page=${RUNS}&status=completed&exclude_pull_requests=true${w.branch ? `&branch=${encodeURIComponent(w.branch)}` : ''}`;
  const url = `${API}/repos/${encodeURIComponent(w.owner)}/${encodeURIComponent(w.repo)}/actions/workflows/${encodeURIComponent(w.workflow)}/runs?${params}`;
  requests.push({ connection, method: 'GET', url, meta: { kind: 'runs', workflow: { owner: w.owner, repo: w.repo, workflow: w.workflow, branch: w.branch || null, label: w.label || w.workflow } } });
}

// Each connection gets at least one request: a copy of Call GitHub without items would leave an input of the Merge node
// (the build, fanOut) empty. One cheap request also keeps the chain running when there is nothing to ask.
OWNERS.forEach((_, connection) => {
  if (!requests.some((r) => r.connection === connection)) requests.push({ connection, method: 'GET', url: `${API}/rate_limit`, meta: { kind: 'none' } });
});
if (!requests.length) requests.push({ connection: 0, method: 'GET', url: `${API}/rate_limit`, meta: { kind: 'none' } });
requests.sort((a, b) => a.connection - b.connection);
return requests.map((r, i) => ({ json: { ...r, id: i, errors: i === 0 ? errors : [] } }));
