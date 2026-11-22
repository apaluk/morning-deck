// Answer of the refresh webhook: the saved data of all panels, in the shape the page uses.
// scripts/build.mjs connects the last panel to this node.
const sd = $getWorkflowStaticData('global');
const parts = [sd.snapshot, sd.crash, sd.incidents].filter(Boolean);
const generatedAt = parts.map((p) => p.generatedAt).filter(Boolean).sort().pop() ?? new Date().toISOString();
return [{ json: { ...(sd.snapshot ?? { repos: [] }), generatedAt, crash: sd.crash ?? null, incidents: sd.incidents ?? null } }];
