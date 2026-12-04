// Answer of the refresh webhook: the saved data of all panels, in the shape the page uses.
// scripts/build.mjs connects the last panel to Load snapshots, which reads the rows from Postgres.
// A failed load gives an item without `panel`. It is ignored, so the panels are empty.
const rows = $input.all().map((i) => i.json).filter((r) => r && r.panel);
const part = (name) => rows.find((r) => r.panel === name)?.data ?? null;
const sd = { snapshot: part('prs'), crash: part('crash'), incidents: part('incidents') };
const parts = [sd.snapshot, sd.crash, sd.incidents].filter(Boolean);
const generatedAt = parts.map((p) => p.generatedAt).filter(Boolean).sort().pop() ?? new Date().toISOString();
return [{ json: { ...(sd.snapshot ?? { repos: [] }), generatedAt, crash: sd.crash ?? null, incidents: sd.incidents ?? null } }];
