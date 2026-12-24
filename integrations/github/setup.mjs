// Setup for GitHub (used by scripts/setup.mjs and scripts/setup-ui.mjs). The fields are in panel.json → setup.
// A fine-grained token reads the repositories of one owner, so each connection is an owner and a token (credentials.github
// is a list, see docs/adding-an-integration.md → "More than one connection"). The token goes only to the sync service.
const API = 'https://api.github.com';
const api = (values) => String(values?.apiUrl || API).replace(/\/$/, '');

export const credentialData = (input, values) => ({ server: api(values), user: '', accessToken: String(input.token ?? '').trim() });

/** The permissions that the widgets read, with a test request for each (a repository of the connection). */
const PERMISSIONS = [
  ['Pull requests', (base) => `${base}/pulls?per_page=1`],
  ['Actions', (base) => `${base}/actions/workflows?per_page=1`],
  ['Commit statuses', (base, repo) => `${base}/commits/${encodeURIComponent(repo.default_branch || 'HEAD')}/status`],
];

/** All pages of a list that GitHub answers as an array (http(url, auth, { all: true }) returns every item of the answer). */
async function pages(http, url, limit = 5) {
  const out = [];
  for (let page = 1; page <= limit; page++) {
    const items = await http(`${url}${url.includes('?') ? '&' : '?'}per_page=100&page=${page}`, null, { all: true });
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

/**
 * Loads what the connection of `owner` can read: for the pull requests the repositories (items: one row for each), for
 * Actions the workflows of the repositories (the branch is the default branch of the repository). It tests one repository
 * for each permission and names a missing one. Only a saved connection works: the sync service makes the calls with its token.
 */
export async function lookup({ kind, values, http, saved, owner }) {
  if (!saved) throw new Error('Add the connection first (the owner and the token). Then load the repositories.');
  const base = api(values);
  let repos;
  try {
    repos = (await pages(http, `${base}/user/repos?sort=full_name`)).filter((r) => !owner || r.owner?.login?.toLowerCase() === owner.toLowerCase());
  } catch (e) {
    throw new Error(`${owner ?? 'The'} token does not work (${e.message}). Check the token and its permission "Metadata: read".`);
  }
  if (!repos.length) throw new Error(`The token of ${owner ?? 'this connection'} can read no repository of this owner. Select repositories for the token in GitHub (Resource owner, Only select repositories).`);
  const missing = [];
  const probe = repos[0];
  for (const [permission, url] of PERMISSIONS) {
    try { await http(url(`${base}/repos/${probe.full_name}`, probe)); } catch { missing.push(permission); }
  }
  const warn = missing.length ? ` The token cannot read: ${missing.join(', ')} (tested on ${probe.full_name}). Add the permission (read-only) in GitHub.` : '';
  if (kind === 'gh-actions') {
    const wanted = (values?.workflows ?? []).map((w) => `${w.owner}/${w.repo}`);
    const some = [...repos].sort((a, b) => wanted.includes(b.full_name) - wanted.includes(a.full_name)).slice(0, 10);
    const items = [];
    for (const r of some) {
      let list = [];
      try { list = (await http(`${base}/repos/${r.full_name}/actions/workflows?per_page=100`, null, { all: true }))[0]?.workflows ?? []; } catch { /* no Actions permission or no workflows */ }
      for (const w of list) items.push({ owner: r.owner.login, repo: r.name, workflow: String(w.path).split('/').pop(), branch: r.default_branch ?? '', label: w.name });
    }
    const cut = repos.length > some.length ? ` Looked at ${some.length} of ${repos.length} repositories. Add the others by hand.` : '';
    return { message: `${owner ?? 'The token'} works. ${items.length} workflows found.${cut}${warn}`, items };
  }
  return { message: `${owner ?? 'The token'} works. ${repos.length} repositories found.${warn}`, items: repos.map((r) => ({ owner: r.owner.login, repo: r.name, label: r.name })) };
}

/** A GitHub address: https://github.com/<owner>/<repo>[/actions/workflows/<file>] (a pull request address works too). */
export function fromLink(link) {
  const u = new URL(link);
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (u.hostname !== 'github.com' || parts.length < 2) return null;
  const [owner, repo] = parts;
  if (parts[2] === 'actions' && parts[3] === 'workflows' && /\.ya?ml$/.test(parts[4] ?? '')) {
    return { message: `Added the workflow ${parts[4]}. Add the branch if you want one.`, row: { key: 'workflows', values: { owner, repo, workflow: parts[4] } } };
  }
  return { message: `Added the repository ${owner}/${repo}.`, row: { key: 'repos', values: { owner, repo, label: repo } } };
}

// ---- The questions of the setup wizard (npm run setup:cli) ----
export default async function setup(ctx, { previous, credentials }) {
  const { ask, secret, yes, say } = ctx;
  const prev = previous ?? { repos: [], workflows: [] };
  const apiUrl = await ask('GitHub API address (github.com: leave it)', prev.apiUrl ?? API, { required: false });
  say('GitHub: Settings → Developer settings → Personal access tokens → Fine-grained tokens. One token for each owner (a user or an organization).');
  say('Resource owner: the owner. Repository access: Only select repositories. Read-only permissions: Metadata, Pull requests, Actions, Commit statuses.');
  const list = [].concat(credentials.github ?? []).filter((c) => c && typeof c === 'object' && c.owner);
  const refs = [];
  for (let more = true; more; ) {
    const known = list[refs.length];
    const owner = (await ask('Owner of the repositories (the user or organization name)', known?.owner ?? '')).trim();
    const { ref } = await ctx.credential({
      type: 'githubApi', defaultName: `GitHub · ${owner}`, current: known, owner,
      collect: async () => credentialData({ token: await secret(`Fine-grained token of ${owner}`) }, { apiUrl }),
    });
    refs.push({ owner, ...ref });
    more = await yes('Add another owner?', false);
  }
  const repos = [...(prev.repos ?? [])];
  for (const { owner } of refs) {
    const names = (await ask(`Repositories of ${owner}, separated by commas`, repos.filter((r) => r.owner === owner).map((r) => r.repo).join(', '), { required: false })).split(',').map((s) => s.trim()).filter(Boolean);
    for (const repo of names) if (!repos.some((r) => r.owner === owner && r.repo === repo)) repos.push({ owner, repo, label: repo });
  }
  return { config: { ...prev, apiUrl, repos }, credentials: { github: refs } };
}
