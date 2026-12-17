// Pull requests panel: one item per configured repo.
// Values come from config.json → prs (injected by scripts/build.mjs).
//   me    = your Azure DevOps login (createdBy.uniqueName); decides "my PRs"
//   repos = repos to show, in this order; entries with an empty `repo` are skipped.
//           buildDefinitionId (optional) = pipeline queued by "Run build" on my PRs that have no build;
//           if left out, the pipeline most PRs in the repo build with is used.
const CONFIG = __CONFIG__;
const { me, repos } = CONFIG.prs;
return repos.filter((r) => r.repo).map((r) => ({ json: { ...r, me: me.toLowerCase() } }));
