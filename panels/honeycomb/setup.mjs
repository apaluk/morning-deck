// Setup questions for the Honeycomb panel (used by scripts/setup.mjs).
// The panel reads through the Honeycomb MCP server with a Management API key that has only read scopes, so the key
// cannot change anything in Honeycomb.
const list = (s) => s.split(',').map((v) => v.trim()).filter(Boolean);

export default async function setup(ctx, { previous, defaults, credentials }) {
  const { ask, secret, choose, say } = ctx;
  const prev = previous ?? { queries: [] };

  const { ref } = await ctx.credential({
    type: 'httpHeaderAuth',
    defaultName: 'Honeycomb MCP',
    current: credentials.honeycomb,
    collect: async () => {
      say('A team owner creates a Management API key: Honeycomb → Team settings → API keys → Create Management API key.');
      say('Scopes: "Model Context Protocol" read and "Environments" read. No write scopes.');
      const id = await ask('Key ID');
      const key = await secret('Key secret');
      return { name: 'Authorization', value: `Bearer ${id}:${key}` };
    },
  });

  const regions = ['EU (mcp.eu1.honeycomb.io)', 'US (mcp.honeycomb.io)'];
  const urls = ['https://mcp.eu1.honeycomb.io/mcp', 'https://mcp.honeycomb.io/mcp'];
  const known = urls.indexOf(prev.mcpUrl);
  const mcpUrl = urls[await choose('Honeycomb region', regions, { def: String((known >= 0 ? known : 0) + 1) })];
  const environment = await ask('Environment slug (in the Honeycomb URL: …/environments/<slug>)', prev.environment ?? '');
  say('Which SLOs to show. Both filters are optional; with both, an SLO must match both.');
  const tags = list(await ask('SLO tags, with commas (for example team:mobile)', (prev.slos?.tags ?? []).join(', '), { required: false }));
  const nameContains = list(await ask('Texts in the SLO name, with commas (an SLO needs one of them)', (prev.slos?.nameContains ?? []).join(', '), { required: false }));

  const queries = prev.queries?.length ? prev.queries : defaults.queries;
  say(prev.queries?.length ? `  Keeping the ${queries.length} queries of config.json.` : '  Added the example queries.');
  say('  Edit honeycomb.queries in config.json: the dataset slug and the query spec (see docs/setup.md).');

  return { config: { ...prev, mcpUrl, environment, slos: { tags, nameContains }, queries }, credentials: { honeycomb: ref } };
}

// ---- For the setup page (scripts/setup-ui.mjs). The fields are in panel.json → setup. ----
export const credentialData = (input) => ({ name: 'Authorization', value: `Bearer ${input.keyId.trim()}:${input.keySecret.trim()}` });

/** A Honeycomb address: https://ui[.eu1].honeycomb.io/<team>/environments/<environment>[/datasets/<dataset>/…] */
export function fromLink(link) {
  const u = new URL(link);
  const mcpUrl = { 'ui.eu1.honeycomb.io': 'https://mcp.eu1.honeycomb.io/mcp', 'ui.honeycomb.io': 'https://mcp.honeycomb.io/mcp' }[u.hostname];
  const m = /^\/[^/]+\/environments\/([^/]+)(?:\/datasets\/([^/]+))?/.exec(u.pathname);
  if (!mcpUrl || !m) return null;
  const values = { mcpUrl, environment: decodeURIComponent(m[1]) };
  if (!m[2]) return { message: 'Filled the region and the environment.', values };
  return { message: 'Filled the region and the environment, and added a query row with the dataset. Type its label and its query spec.', values, row: { key: 'queries', values: { dataset: decodeURIComponent(m[2]), window: '24h' } } };
}
