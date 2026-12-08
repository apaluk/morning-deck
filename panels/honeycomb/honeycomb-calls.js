// Builds the requests to the Honeycomb MCP server (config.json → honeycomb): one item per request, for Call Honeycomb.
// The MCP server speaks JSON-RPC over HTTP, so no model is needed: each request calls one tool with fixed arguments.
//   get_slos   the SLOs of the environment (filtered by tags on the server)
//   run_query  one call per query of honeycomb.queries
// The input is the answer of Honeycomb session (the MCP `initialize` request). When the server opens a session, its ID
// goes into each request, after the `notifications/initialized` message that the protocol asks for.
const CONFIG = __CONFIG__;
const HC = CONFIG.honeycomb;

const init = $input.first()?.json ?? {};
const header = (name) => Object.entries(init.headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
const session = header('mcp-session-id');
// The answer is JSON, or an event stream with the JSON in a `data:` line
const text = typeof (init.data ?? init.body) === 'string' ? (init.data ?? init.body) : JSON.stringify(init.data ?? init.body ?? '');
const version = /"protocolVersion"\s*:\s*"([^"]+)"/.exec(text)?.[1];

const headers = { Accept: 'application/json, text/event-stream' };
if (session) headers['Mcp-Session-Id'] = session;
if (version) headers['MCP-Protocol-Version'] = version;

const call = (id, name, args) => ({ id, headers, body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } } });
const sloArgs = { environment_slug: HC.environment, items_per_page: 100 };
if (HC.slos?.tags?.length) sloArgs.tags = HC.slos.tags;

const items = [];
if (session) items.push({ id: 'initialized', headers, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
items.push(call('slos', 'get_slos', sloArgs));
(HC.queries ?? []).forEach((q, i) => {
  const spec = { ...q.spec, from: '-' + (q.window ?? '24h') };
  delete spec.to;
  items.push(call('query:' + i, 'run_query', { environment_slug: HC.environment, dataset_slug: q.dataset, include_markers: false, query_spec: spec }));
});
return items.map((json) => ({ json }));
