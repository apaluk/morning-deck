// The sync of Honeycomb: a session of the MCP server, then one call for the SLOs and one for each query.
const dir = 'integrations/honeycomb';
const INIT = { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'morning-deck', version: '1.0.0' } } };

export async function sync(ctx) {
  const url = ctx.config.honeycomb?.mcpUrl;
  if (!url) return null;
  const session = await ctx.call('honeycomb', { url, method: 'POST', headers: { Accept: 'application/json, text/event-stream' }, body: INIT, full: true, text: true });
  const calls = ctx.code(`${dir}/honeycomb-calls.js`, { input: [session] });
  // In order: the session must get "initialized" before the calls
  const answers = [];
  for (const c of calls) answers.push(await ctx.call('honeycomb', { url, method: 'POST', headers: c.headers, body: c.body, text: true }));
  return ctx.code(`${dir}/honeycomb-snapshot.js`, { input: answers, nodes: { 'Honeycomb calls': calls } })[0];
}
