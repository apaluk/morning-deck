// The sync of the pull requests of Azure DevOps: the active PRs of each repository, then the threads, the last push,
// the builds and the policies of each PR, and the failed step of my failed builds. action: a build button of the board.
const dir = 'integrations/prs';
const apiOf = (p) => `https://dev.azure.com/${p.org}/${encodeURIComponent(p.project)}/_apis`;

export async function sync(ctx) {
  const configs = ctx.code(`${dir}/prs-config.js`);
  if (!configs.length) return null;
  const get = (url) => ctx.call('azureDevOps', { url });
  const lists = await ctx.map(configs, (c) => get(`${apiOf(c)}/git/repositories/${encodeURIComponent(c.repo)}/pullrequests?searchCriteria.status=active&$top=200&api-version=7.1`));
  const flat = ctx.code(`${dir}/flatten-prs.js`, { input: lists, nodes: { Config: configs } });
  const prs = await ctx.map(flat, async (pr) => {
    const repo = `${apiOf(pr)}/git/repositories/${encodeURIComponent(pr.repo)}/pullRequests/${pr.prId}`;
    const threads = await get(`${repo}/threads?api-version=7.1`);
    const counted = ctx.each(`${dir}/count-comments.js`, { json: threads, items: { 'Flatten PRs': pr } });
    const iterations = await get(`${repo}/iterations?api-version=7.1`);
    const pushed = ctx.each(`${dir}/last-push.js`, { json: iterations, items: { 'Count comments': counted } });
    const builds = await get(`${apiOf(pr)}/build/builds?repositoryId=${pr.repoId}&repositoryType=TfsGit&branchName=refs/pull/${pr.prId}/merge&queryOrder=queueTimeDescending&$top=20&api-version=7.1`);
    const policies = await get(`${apiOf(pr)}/policy/evaluations?artifactId=${encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${pr.projectId}/${pr.prId}`)}&api-version=7.1-preview.1`);
    const built = ctx.each(`${dir}/build-status.js`, { json: policies, items: { 'Last push': pushed, 'Get builds': builds } });
    if (!(built.isMine && built.build?.failedBuildId)) return built;
    const timeline = await get(`${apiOf(pr)}/build/builds/${built.build.failedBuildId}/timeline?api-version=7.1`);
    return ctx.each(`${dir}/failed-step.js`, { json: timeline, items: { 'Has failed build?': built } });
  });
  // As the Merge node did: the PRs with a failed build first
  const failed = (p) => p.isMine && !!p.build?.failedBuildId;
  return ctx.code(`${dir}/save-snapshot.js`, { input: [...prs.filter(failed), ...prs.filter((p) => !failed(p))], nodes: { Config: configs, 'List active PRs': lists } })[0];
}

/** A build button (rerun, rebuild). Throws when the request is bad or Azure DevOps refuses it. */
export async function action(ctx, body) {
  const [request] = ctx.code(`${dir}/prepare-action.js`, { input: [{ body }] });
  const answer = await ctx.call('azureDevOps', request);
  if (answer.error) throw new Error(answer.error.description ?? answer.error.message);
  return answer;
}
