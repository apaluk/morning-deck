// Picks the runs that get more details: the newest runs and the newest failed runs. For each one, Get run commit
// reads the commit (message and author), and a failed run also gets its timeline (where it failed).
// The other runs keep only the commit SHA and the CI message from the build list.
const NEWEST = 25;
const FAILED = 25;
const { runs = [] } = $input.first().json;
const pick = [...runs.slice(0, NEWEST), ...runs.filter((r) => r.result === 'failed').slice(0, FAILED)];
const seen = new Set();
return pick
  .filter((r) => !seen.has(r.url) && seen.add(r.url))
  .map((r) => ({ json: { id: r.id, org: r.org, project: r.project, url: r.url, failed: r.result === 'failed' } }));
