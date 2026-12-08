// Answer of the refresh webhook: the saved data of all panels in one object.
// scripts/build.mjs connects the last panel to Load snapshots, which reads the rows from Postgres.
// A failed load gives an item without `panel`. It is ignored, so the panels are empty.
const rows = $input.all().map((i) => i.json).filter((r) => r && r.panel);
const part = (name) => rows.find((r) => r.panel === name)?.data ?? null;
const sd = { snapshot: part('prs'), crash: part('crash'), incidents: part('incidents'), honeycomb: part('honeycomb'), sprint: part('sprint'), pipelines: part('pipelines') };
const parts = [sd.snapshot, sd.crash, sd.incidents, sd.honeycomb, sd.sprint, sd.pipelines].filter(Boolean);
const generatedAt = parts.map((p) => p.generatedAt).filter(Boolean).sort().pop() ?? new Date().toISOString();
return [{ json: { ...(sd.snapshot ?? { repos: [] }), generatedAt, crash: sd.crash ?? null, incidents: sd.incidents ?? null, honeycomb: sd.honeycomb ?? null, sprint: sd.sprint ?? null, pipelines: sd.pipelines ?? null } }];
