// Setup questions for the pull requests panel (used by scripts/setup.mjs).
export default async function setup(ctx, { previous, credentials }) {
  const { ask, secret, yes, choose, say, http } = ctx;
  const prev = previous ?? { repos: [] };
  const first = prev.repos[0] ?? {};

  say('Azure DevOps: the organization and project are in the URL https://dev.azure.com/<organization>/<project>.');
  const org = await ask('Organization', first.org ?? '');
  const project = await ask('Project', first.project ?? '');
  const base = `https://dev.azure.com/${encodeURIComponent(org)}`;
  const reposUrl = `${base}/${encodeURIComponent(project)}/_apis/git/repositories?api-version=7.1`;

  let auth = null;
  const { ref } = await ctx.credential({
    type: 'httpBasicAuth',
    defaultName: 'Azure DevOps',
    current: credentials.azureDevOps,
    collect: async () => {
      say('Create a Personal Access Token: Azure DevOps → User settings → Personal access tokens → New Token.');
      say('Scopes: Code (Read) and Build (Read & execute). Rebuild of an expired build policy can also need Code (Status).');
      for (;;) {
        const pat = await secret('Personal Access Token');
        auth = { user: 'pat', password: pat };
        try {
          await http(reposUrl, auth);
          say('  The token works.');
          break;
        } catch (e) {
          say(`  The token does not work for ${org}/${project} (${e.message}).`);
          if (!(await yes('Type it again?', true))) break;
        }
      }
      return { user: auth.user, password: auth.password };
    },
  });

  // Repos: pick from the list when the token is known, else type the names.
  let names = null;
  if (auth) names = (await http(reposUrl, auth).catch(() => null))?.value?.map((r) => r.name).sort((a, b) => a.localeCompare(b));
  const before = prev.repos.filter((r) => r.org === org && r.project === project);
  let repoNames;
  if (names?.length) {
    const def = before.map((r) => names.indexOf(r.repo) + 1).filter((n) => n > 0).join(',');
    repoNames = (await choose('Repos to show (numbers, for example 1,3)', names, { multi: true, def })).map((i) => names[i]);
  } else {
    repoNames = (await ask('Repo names, separated by commas', before.map((r) => r.repo).join(', '))).split(',').map((s) => s.trim()).filter(Boolean);
  }
  const repos = [];
  for (const repo of repoNames) {
    const old = before.find((r) => r.repo === repo);
    const label = await ask(`Short label for ${repo}`, old?.label ?? repo);
    repos.push({ ...(old ?? {}), label, org, project, repo });
  }
  // Repos from other organizations or projects stay as they were.
  repos.push(...prev.repos.filter((r) => r.org !== org || r.project !== project));

  let login = prev.me ?? '';
  if (!login && auth) {
    const data = await http(`${base}/_apis/connectionData`, auth).catch(() => null);
    login = data?.authenticatedUser?.properties?.Account?.$value ?? '';
  }
  const me = await ask('Your Azure DevOps login (usually your email). It decides which PRs are yours', login);

  return { config: { ...prev, me, repos }, credentials: { azureDevOps: ref } };
}

// ---- For the setup page (scripts/setup-ui.mjs). The fields are in panel.json → setup. ----
export const credentialData = (input) => ({ user: 'pat', password: input.pat });

/**
 * Checks the token and loads the repos of the first row's project (items: one row for each repo), and the login.
 * saved: the connection is a saved n8n credential. Then `http` calls through n8n and no token is typed.
 */
export async function lookup({ values, input, http, saved }) {
  const { org, project } = (values.repos ?? [])[0] ?? {};
  if (!org || !project) throw new Error('Type the organization and project first.');
  if (!input.pat && !saved) throw new Error('Type the Personal Access Token first. n8n does not show a saved token.');
  const auth = { user: 'pat', password: input.pat };
  const base = `https://dev.azure.com/${encodeURIComponent(org)}`;
  let repos;
  try {
    repos = (await http(`${base}/${encodeURIComponent(project)}/_apis/git/repositories?api-version=7.1`, auth)).value.map((r) => r.name).sort((a, b) => a.localeCompare(b));
  } catch (e) {
    throw new Error(`The token does not work for ${org}/${project} (${e.message}).`);
  }
  const data = await http(`${base}/_apis/connectionData`, auth).catch(() => null);
  const me = data?.authenticatedUser?.properties?.Account?.$value ?? '';
  return { message: `The token works. ${repos.length} repos found.`, items: repos.map((repo) => ({ org, project, repo, label: repo })), values: me ? { me } : {} };
}

/** A repo address: https://dev.azure.com/<org>/<project>/_git/<repo> (or https://<org>.visualstudio.com/<project>/_git/<repo>). */
export function fromLink(link) {
  const u = new URL(link);
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  let org;
  if (u.hostname === 'dev.azure.com') org = parts.shift();
  else if (u.hostname.endsWith('.visualstudio.com')) org = u.hostname.split('.')[0];
  const [project, kind, repo] = parts;
  if (!org || !project) return null;
  if (kind === '_git' && repo) return { message: `Added the repo ${repo}.`, row: { key: 'repos', values: { org, project, repo, label: repo } } };
  return { message: 'Filled the organization and project. The address has no repo: open the repo (Repos → Files) to get it too.', row: { key: 'repos', values: { org, project } } };
}
