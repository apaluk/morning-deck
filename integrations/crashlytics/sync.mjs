// The sync of Crashlytics: the reports of each app, then the top issues of the latest version.
const dir = 'integrations/crashlytics';

export async function sync(ctx) {
  const configs = ctx.code(`${dir}/crash-config.js`);
  if (!configs.length) return null;
  const get = (item) => ctx.call('google', { url: item.url, headers: { 'x-goog-user-project': item.quotaProject } });
  const reports = await ctx.map(configs, get);
  const latest = ctx.code(`${dir}/latest-issues.js`, { input: reports, nodes: { 'Crashlytics config': configs } });
  if (!latest.length) return null;
  const answers = await ctx.map(latest, get);
  return ctx.code(`${dir}/crash-snapshot.js`, {
    input: answers,
    nodes: { 'Crashlytics config': configs, 'Latest release issues': latest, 'Get Crashlytics report': reports },
  })[0];
}
