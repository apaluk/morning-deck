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
