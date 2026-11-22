// Serves the page: injects the cached snapshots into the HTML template (inlined by scripts/build.mjs).
const sd = $getWorkflowStaticData('global');
// Same shape as page/collect.js; null when no panel has data yet, so the page fetches by itself.
const parts = [sd.snapshot, sd.crash, sd.incidents].filter(Boolean);
const generatedAt = parts.map((p) => p.generatedAt).filter(Boolean).sort().pop();
const snapshot = parts.length ? { ...(sd.snapshot ?? { repos: [] }), generatedAt, crash: sd.crash ?? null, incidents: sd.incidents ?? null } : null;
const TEMPLATE = __TEMPLATE__;
const data = JSON.stringify(snapshot).replace(/</g, '\\u003c');
return [{ json: { html: TEMPLATE.replace('/*__DATA__*/null', () => data) } }];
