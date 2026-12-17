// Adds the details (commit, failed step) to the runs of the snapshot, and returns the snapshot.
// The Store pipelines node saves it in Postgres. Items without a run (no runs at all, or a failed request) are ignored.
const snapshot = $('Pipelines snapshot').first().json;
const details = new Map($input.all().map((i) => i.json).filter((d) => d && d.url).map((d) => [d.url, d]));
const runs = (snapshot.runs ?? []).map((r) => {
  const d = details.get(r.url);
  if (!d) return r;
  return {
    ...r,
    commit: d.commit ? { ...(r.commit ?? {}), ...Object.fromEntries(Object.entries(d.commit).filter(([, v]) => v !== null)) } : r.commit,
    ...(d.failed ? { failedStep: d.failedStep ?? null, failedMessage: d.failedMessage ?? null } : {}),
  };
});
return [{ json: { ...snapshot, runs } }];
