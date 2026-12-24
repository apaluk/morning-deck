// The sync of the pipelines: the finished runs, then the commit of some runs and the failed step of the failed ones.
const dir = 'integrations/pipelines';
const apiOf = (p) => `https://dev.azure.com/${p.org}/${encodeURIComponent(p.project)}/_apis`;

export async function sync(ctx) {
  const configs = ctx.code(`${dir}/pipelines-config.js`);
  if (!configs.length) return null;
  const get = (url) => ctx.call('azureDevOps', { url });
  const lists = await ctx.map(configs, (c) => get(`${apiOf(c)}/build/builds?definitions=${c.ids}&statusFilter=completed&minTime=${c.minTime}&queryOrder=finishTimeDescending&$top=5000&api-version=7.1`));
  const snapshot = ctx.code(`${dir}/pipelines-snapshot.js`, { input: lists, nodes: { 'Pipelines config': configs } })[0];
  const picks = ctx.code(`${dir}/run-details.js`, { input: [snapshot] });
  const details = await ctx.map(picks, async (pick) => {
    const changes = await get(`${apiOf(pick)}/build/builds/${pick.id}/changes?$top=1&api-version=7.1`);
    const run = ctx.each(`${dir}/run-commit.js`, { json: changes, items: { 'Pick run details': pick } });
    if (run.failed !== true) return run;
    const timeline = await get(`${apiOf(run)}/build/builds/${run.id}/timeline?api-version=7.1`);
    return ctx.each(`${dir}/run-failed-step.js`, { json: timeline, items: { 'Has failed run?': run } });
  });
  const merged = [...details.filter((d) => d.failed === true), ...details.filter((d) => d.failed !== true)];
  return ctx.code(`${dir}/add-run-details.js`, { input: merged, nodes: { 'Pipelines snapshot': [snapshot] } })[0];
}
