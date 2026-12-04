// Serves the page: injects the saved snapshots (rows from Load page data) into the HTML template (inlined by scripts/build.mjs).
// A failed load gives an item without `panel`. It is ignored, so the page gets null and fetches by itself.
const rows = $input.all().map((i) => i.json).filter((r) => r && r.panel);
const part = (name) => rows.find((r) => r.panel === name)?.data ?? null;
const sd = { snapshot: part('prs'), crash: part('crash'), incidents: part('incidents') };
// Same shape as page/collect.js; null when no panel has data yet, so the page fetches by itself.
const parts = [sd.snapshot, sd.crash, sd.incidents].filter(Boolean);
const generatedAt = parts.map((p) => p.generatedAt).filter(Boolean).sort().pop();
const snapshot = parts.length ? { ...(sd.snapshot ?? { repos: [] }), generatedAt, crash: sd.crash ?? null, incidents: sd.incidents ?? null } : null;
const TEMPLATE = __TEMPLATE__;
const data = JSON.stringify(snapshot).replace(/</g, '\\u003c');
return [{ json: { html: TEMPLATE.replace('/*__DATA__*/null', () => data) } }];
