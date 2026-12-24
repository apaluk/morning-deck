// The sync of the Jira sprint: the user of the token and the issues of the open sprint of each board.
const dir = 'integrations/sprint';

export async function sync(ctx) {
  const configs = ctx.code(`${dir}/sprint-config.js`);
  if (!configs.length) return null;
  const { jiraUrl } = ctx.config.sprint;
  const users = await ctx.map(configs, () => ctx.call('jira', { url: `${jiraUrl}/rest/api/3/myself` }));
  const searches = await ctx.map(configs, (c) => ctx.call('jira', { url: `${jiraUrl}/rest/api/3/search/jql`, method: 'POST', body: c.request }));
  return ctx.code(`${dir}/sprint-snapshot.js`, { input: searches, nodes: { 'Sprint config': configs, 'Get sprint user': users } })[0];
}
