import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const config = {
  ...exampleConfig,
  honeycomb: {
    ...exampleConfig.honeycomb,
    slos: { tags: ['team:demo'], nameContains: ['shop'] },
    queries: [
      { label: 'Android', dataset: 'demo-android', window: '24h', spec: { calculations: [{ op: 'COUNT' }], breakdowns: ['http.url'], from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' } },
      { label: 'iOS', dataset: 'demo-ios', spec: { calculations: [{ op: 'COUNT' }], breakdowns: ['url.full'] } },
    ],
  },
};

const calls = (init) => runAll('integrations/honeycomb/honeycomb-calls.js', { input: [init], config }).output;

test('calls: one get_slos and one run_query per query, with a relative time range', () => {
  const out = calls({ data: '{"jsonrpc":"2.0","id":"init","result":{"protocolVersion":"2025-06-18"}}', headers: {} });
  assert.deepEqual(out.map((c) => c.id), ['slos', 'query:0', 'query:1']);
  assert.deepEqual(out[0].body.params, { name: 'get_slos', arguments: { environment_slug: 'prod', items_per_page: 100, tags: ['team:demo'] } });
  const q = out[1].body.params;
  assert.equal(q.name, 'run_query');
  assert.equal(q.arguments.dataset_slug, 'demo-android');
  assert.equal(q.arguments.query_spec.from, '-24h', 'the window replaces the saved time range');
  assert.equal(q.arguments.query_spec.to, undefined);
  assert.equal(out[2].body.params.arguments.query_spec.from, '-24h', 'default window');
  assert.deepEqual(out[0].headers, { Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' });
});

test('calls: a session ID goes into every request, after the initialized notification', () => {
  const out = calls({ data: 'event: message\ndata: {"result":{"protocolVersion":"2025-03-26"}}\n', headers: { 'Mcp-Session-Id': 'abc' } });
  assert.deepEqual(out.map((c) => c.id), ['initialized', 'slos', 'query:0', 'query:1']);
  assert.deepEqual(out[0].body, { jsonrpc: '2.0', method: 'notifications/initialized' });
  for (const c of out) assert.equal(c.headers['Mcp-Session-Id'], 'abc');
});

test('calls: a failed session request still gives the requests', () => {
  assert.deepEqual(calls({ error: { message: '401' } }).map((c) => c.id), ['slos', 'query:0', 'query:1']);
});

const SLOS = `# SLOs

| id | name | description | environment | target | time_period | status | compliance | budget_remaining | burn_alerts | tags | url |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| s1 | Shop - Login | User can log in | prod | 99.5% | 30 days | ✓ Normal | 100.0% | 98.6% | 2 configured | team:demo | https://hc.example/slo/s1 |
| s2 | Shop - Catalog \\| fast |  | prod | 99.5% | 30 days | ✓ Normal | 99.2% | -64.5% | 2 configured | team:demo, tier:one | https://hc.example/slo/s2 |
| s3 | Shop - Payments |  | prod | 99.5% | 30 days | ⚠ Triggered | 99.0% | -95.3% | 2/2 triggered | team:demo | https://hc.example/slo/s3 |
| s4 | Other team |  | prod | 90.0% | 7 days | no_alerts | 2.3% | -1233.3% | none |  | https://hc.example/slo/s4 |
| s5 | Shop - Quiet |  | prod | 99.0% | 28 days | - No Events | 100.0% | 100.0% | 1 configured |  | https://hc.example/slo/s5 |


---
Metadata:
  environment: prod
  has_next_page: true
  items_per_page: 100
`;
const RESULT = `> **Sampling:** mean sample rate 1.4x.

# Results

| COUNT | http.url |
| --- | --- |
| 84 | https://api.example.com/v1/orders |
| 58 | https://api.example.com/v1/items?Page=1 |
| 0 | OTHER |
| 142 | TOTAL |


# Time Series

\`\`\`
COUNT - https://api.example.com/v1/orders [1 - 5] last 1
5┤  ·
 │ | not a table |
\`\`\`

---
Metadata:
  query_run_pk: abc
  query_url: "https://hc.example/result/abc"
`;
const answer = (id, text, extra = {}) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...extra } });
const asJson = (m) => ({ data: JSON.stringify(m) });
const asStream = (m) => ({ data: `event: message\ndata: ${JSON.stringify(m)}\n\n` });

const snapshot = (answers, init = { headers: {} }) => runAll('integrations/honeycomb/honeycomb-snapshot.js', {
  input: answers, nodes: { 'Honeycomb calls': calls(init) }, config, now: '2026-01-02T10:00:00Z',
}).output[0];

test('snapshot: reads the SLO table, filters by name and puts the worst first', () => {
  const d = snapshot([asJson(answer('slos', SLOS)), asStream(answer('query:0', RESULT)), asJson(answer('query:1', RESULT.replaceAll('http.url', 'url.full')))]);
  assert.deepEqual(d.errors, []);
  assert.deepEqual(d.slos.map((s) => s.id), ['s3', 's2', 's1', 's5'], 'triggered first, then the least budget; s4 does not match the name');
  assert.deepEqual(d.slos[0], {
    id: 's3', name: 'Shop - Payments', url: 'https://hc.example/slo/s3', target: 99.5, period: '30 days', state: 'triggered',
    compliance: 99, budgetRemaining: -95.3, burnAlerts: '2/2 triggered', tags: ['team:demo'],
  });
  assert.equal(d.slos[1].name, 'Shop - Catalog | fast', 'an escaped pipe stays in the cell');
  assert.deepEqual(d.slos[1].tags, ['team:demo', 'tier:one']);
  assert.equal(d.slos[3].state, 'noEvents');
  assert.equal(d.slosTriggered, 1);
  assert.equal(d.slosOverBudget, 1);
  assert.equal(d.slosTruncated, true);
  assert.equal(d.generatedAt, '2026-01-02T10:00:00.000Z');
});

test('snapshot: reads the query rows, the total and the link; answers can be JSON or an event stream', () => {
  const d = snapshot([asJson(answer('slos', SLOS)), asStream(answer('query:0', RESULT)), asJson(answer('query:1', RESULT.replaceAll('http.url', 'url.full')))]);
  assert.deepEqual(d.queries[0], {
    label: 'Android', dataset: 'demo-android', window: '24h', total: 142, url: 'https://hc.example/result/abc', error: null,
    rows: [{ key: 'https://api.example.com/v1/orders', value: 84 }, { key: 'https://api.example.com/v1/items?Page=1', value: 58 }],
  });
  assert.equal(d.queries[1].total, 142);
  assert.equal(d.queries[1].rows.length, 2);
});

test('snapshot: with a session, the empty answer of the notification is skipped', () => {
  const d = snapshot([{ data: '' }, asJson(answer('slos', SLOS)), asJson(answer('query:0', RESULT)), asJson(answer('query:1', RESULT))], { headers: { 'mcp-session-id': 'abc' } });
  assert.equal(d.slos.length, 4);
  assert.equal(d.queries[0].total, 142);
});

test('snapshot: failed requests, tool errors and unreadable text are listed, not thrown', () => {
  const d = snapshot([
    { error: { message: '401 Unauthorized' } },
    asJson(answer('query:0', 'unknown column http.url', { isError: true })),
    asJson(answer('query:1', 'something else')),
  ]);
  assert.deepEqual(d.slos, []);
  assert.deepEqual(d.errors, ['SLOs: 401 Unauthorized', 'Android: unknown column http.url', 'iOS: the answer has no result table']);
  assert.equal(d.queries[0].error, 'Android: unknown column http.url');
  assert.equal(d.queries[0].total, null);
});

test('snapshot: a JSON-RPC error and a missing answer are errors', () => {
  const d = snapshot([asJson({ jsonrpc: '2.0', id: 'slos', error: { code: -32000, message: 'insufficient scope' } })]);
  assert.deepEqual(d.errors, ['SLOs: insufficient scope', 'Android: no answer', 'iOS: no answer']);
});
