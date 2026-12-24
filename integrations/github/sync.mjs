// The sync of GitHub: each request goes with the token of its connection (the owner).
const dir = 'integrations/github';
const HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

export async function sync(ctx) {
  const calls = ctx.code(`${dir}/github-config.js`);
  if (!calls.length) return null;
  const answers = await ctx.map(calls, (c) => ctx.call('github', { connection: c.connection, url: c.url, method: c.method, headers: HEADERS, body: c.body }));
  return ctx.code(`${dir}/github-snapshot.js`, { input: answers, nodes: { 'GitHub config': calls } })[0];
}
