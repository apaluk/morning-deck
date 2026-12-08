// Builds the Honeycomb card data from the answers of the MCP tools, and returns it. The Store honeycomb node saves it.
// The tools answer with Markdown made for a model, so this node reads the tables of that text:
//   get_slos   "# SLOs"     one row per SLO: name, target, compliance, budget remaining, status
//   run_query  "# Results"  one row per group (the breakdown), then the rows OTHER and TOTAL
// The format is not a fixed contract. A table that cannot be read gives an error on the card, not a broken page.
const CONFIG = __CONFIG__;
const HC = CONFIG.honeycomb;

const calls = $('Honeycomb calls').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json);
const errors = [];

// One answer: JSON, or an event stream with the JSON in `data:` lines. Returns the JSON-RPC message or null.
function message(a) {
  const body = a?.data ?? a?.body ?? a;
  if (body && typeof body === 'object') return body.jsonrpc ? body : null;
  const text = String(body ?? '').trim();
  const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
  if (text.startsWith('{')) return parse(text);
  const found = text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => parse(l.slice(5).trim())).filter((m) => m && (m.result || m.error));
  return found.pop() ?? null;
}
const messages = answers.map(message);
// The text of a tool answer. Answers are matched by their JSON-RPC id, or by position when the request failed.
function toolText(id, label) {
  const at = calls.findIndex((c) => c.id === id);
  const msg = messages.find((m) => m && m.id === id) ?? null;
  const raw = answers.length === calls.length ? answers[at] : null;
  const fail = msg?.error?.message ?? (msg ? null : raw?.error?.message ?? (raw?.error ? String(raw.error) : 'no answer'));
  if (fail) { errors.push(label + ': ' + fail); return null; }
  const text = (msg.result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (msg.result?.isError) { errors.push(label + ': ' + text.slice(0, 300)); return null; }
  return text;
}

// The first Markdown table after a heading: [{ header: cell }]. Cells keep their text; "\|" is a pipe inside a cell.
function table(text, heading) {
  const lines = text.split(/\r?\n/);
  let i = lines.findIndex((l) => l.trim() === heading);
  if (i < 0) return null;
  while (i < lines.length && !lines[i].trim().startsWith('|')) i++;
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const rows = [];
  for (; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push(cells(lines[i]));
  if (rows.length < 2) return null;
  const [head, , ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, c) => [h, r[c] ?? ''])));
}
const num = (s) => { const v = parseFloat(String(s ?? '').replace(/[%,\s]/g, '')); return Number.isFinite(v) ? v : null; };
const meta = (text, key) => new RegExp('^\\s*' + key + ':\\s*"?([^"\\n]+)"?\\s*$', 'm').exec(text)?.[1] ?? null;

// ---- SLOs ----
const STATES = [['Triggered', 'triggered'], ['Normal', 'ok'], ['No Events', 'noEvents'], ['no_alerts', 'noAlerts']];
let slos = [];
let slosTruncated = false;
const sloText = toolText('slos', 'SLOs');
if (sloText !== null) {
  const rows = table(sloText, '# SLOs');
  if (!rows) {
    if (!/total_items:\s*0\b/.test(sloText)) errors.push('SLOs: the answer has no table');
  } else {
    const names = (HC.slos?.nameContains ?? []).map((s) => s.toLowerCase());
    slos = rows.map((r) => ({
      id: r.id,
      name: r.name,
      url: r.url || null,
      target: num(r.target),
      period: r.time_period || null,
      state: STATES.find(([t]) => (r.status ?? '').includes(t))?.[1] ?? 'unknown',
      compliance: num(r.compliance),
      budgetRemaining: num(r.budget_remaining),
      burnAlerts: r.burn_alerts || null,
      tags: (r.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean),
    })).filter((s) => !names.length || names.some((n) => (s.name ?? '').toLowerCase().includes(n)));
    // worst first: triggered, then the least budget left
    const rank = (s) => (s.state === 'triggered' ? 0 : 1);
    slos.sort((a, b) => rank(a) - rank(b) || (a.budgetRemaining ?? Infinity) - (b.budgetRemaining ?? Infinity));
    slosTruncated = meta(sloText, 'has_next_page') === 'true';
  }
}

// ---- Queries ----
const queries = (HC.queries ?? []).map((q, i) => {
  const out = { label: q.label, dataset: q.dataset, window: q.window ?? '24h', total: null, rows: [], url: null, error: null };
  const text = toolText('query:' + i, q.label);
  if (text === null) { out.error = errors[errors.length - 1]; return out; }
  out.url = meta(text, 'query_url');
  const rows = table(text, '# Results');
  if (!rows) {
    // a query with no matching events has no table: that is 0, not an error
    if (/^#\s/m.test(text) && !/# Results/.test(text)) { out.total = 0; return out; }
    out.error = q.label + ': the answer has no result table';
    errors.push(out.error);
    return out;
  }
  const groups = q.spec?.breakdowns ?? [];
  const valueCol = Object.keys(rows[0]).find((h) => !groups.includes(h));
  const key = (r) => groups.map((g) => r[g]).join(' · ');
  for (const r of rows) {
    const k = key(r);
    const value = num(r[valueCol]);
    if (k === 'TOTAL') out.total = value;
    else if (k !== 'OTHER' || value) out.rows.push({ key: k, value });
  }
  if (out.total === null) out.total = groups.length ? out.rows.reduce((s, r) => s + (r.value ?? 0), 0) : out.rows[0]?.value ?? 0;
  if (!groups.length) out.rows = [];
  return out;
});

return [{ json: {
  generatedAt: new Date().toISOString(),
  environment: HC.environment,
  slos,
  slosTruncated,
  slosTriggered: slos.filter((s) => s.state === 'triggered').length,
  slosOverBudget: slos.filter((s) => s.state !== 'triggered' && s.budgetRemaining !== null && s.budgetRemaining < 0).length,
  queries,
  errors,
} }];
