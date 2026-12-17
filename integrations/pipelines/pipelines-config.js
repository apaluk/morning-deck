// Pipelines panel: one item per Azure DevOps organization and project.
// Values come from config.json → pipelines (injected by scripts/build.mjs).
//   definitions = the pipelines to show: { label, org, project, definitionId }
// The runs of one project are fetched with one request. `minTime` is 90 days ago, the longest range of the board.
const CONFIG = __CONFIG__;
const DAY = 86400000;
const minTime = new Date(Date.now() - 90 * DAY).toISOString();
const groups = new Map();
for (const d of CONFIG.pipelines.definitions.filter((x) => x.org && x.project && x.definitionId)) {
  const key = d.org + '/' + d.project;
  if (!groups.has(key)) groups.set(key, { org: d.org, project: d.project, definitions: [], minTime });
  groups.get(key).definitions.push({ id: Number(d.definitionId), label: d.label || String(d.definitionId) });
}
return [...groups.values()].map((g) => ({ json: { ...g, ids: g.definitions.map((d) => d.id).join(',') } }));
