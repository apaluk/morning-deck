// The sync of Google Play: an edit for each app (the tracks are only readable inside one), then the edit is deleted.
const dir = 'integrations/googleplay';
const RETRY = { tries: 3, waitMs: 5000 };
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';

export async function sync(ctx) {
  const apps = ctx.code(`${dir}/play-config.js`);
  if (!apps.length) return null;
  const call = (app, path, method = 'GET') => ctx.call('googlePlay', { url: `${API}/${encodeURIComponent(app.packageName)}${path}`, method, retry: RETRY });
  const opens = await ctx.map(apps, (app) => call(app, '/edits', 'POST'), 2);
  const tracks = await ctx.map(apps, (app, i) => call(app, `/edits/${opens[i].id}/tracks`), 2);
  await ctx.map(apps, (app, i) => (opens[i].id ? call(app, `/edits/${opens[i].id}`, 'DELETE') : null), 2);
  return ctx.code(`${dir}/play-snapshot.js`, { nodes: { 'Play config': apps, 'Open Play edit': opens, 'Get Play tracks': tracks } })[0];
}
