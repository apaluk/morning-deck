// Mode: Run once for each item. Combines the PR's builds (Get builds) with its build-policy
// evaluations ($json, Get policies) into one compact status per PR.
const pr = $('Last push').item.json;
const builds = $('Get builds').item.json.value ?? [];
const BUILD_POLICY = '0609b952-1397-4640-95ec-e00a01b2c241';
const policies = ($json.value ?? []).filter((e) => e.configuration?.type?.id === BUILD_POLICY);
// All blocking branch policies approved? null = the target branch has no blocking policies
const blocking = ($json.value ?? []).filter((e) => e.configuration?.isBlocking && e.status !== 'notApplicable');
const policiesOk = blocking.length ? blocking.every((e) => e.status === 'approved') : null;

// Latest run per pipeline for refs/pull/<id>/merge
const latest = {};
for (const b of builds) {
  const key = b.definition?.id ?? 'build';
  if (!latest[key] || new Date(b.queueTime) > new Date(latest[key].queueTime)) latest[key] = b;
}
const runs = Object.values(latest).map((b) => {
  const policy = policies.find((e) => e.context?.buildDefinitionId === b.definition?.id);
  return {
    id: b.id,
    definitionId: b.definition?.id,
    // succeeded | partiallySucceeded | failed | canceled | inProgress | notStarted
    state: b.status === 'completed' ? b.result : b.status,
    url: b._links?.web?.href,
    queuedAt: b.queueTime,
    evaluationId: policy?.evaluationId,
    // expired = the build policy says so, or the run is older than the last push
    expired: !!(policy?.context?.isExpired || policy?.context?.buildIsNotCurrent)
      || new Date(b.queueTime) < new Date(pr.lastPushAt),
  };
});
// Policy builds that expired without any run we could find (e.g. old runs aged out)
for (const e of policies) {
  if (e.context?.isExpired && !runs.some((r) => r.definitionId === e.context?.buildDefinitionId)) {
    runs.push({ definitionId: e.context?.buildDefinitionId, state: 'none', evaluationId: e.evaluationId, expired: true });
  }
}

const has = (...s) => runs.some((r) => s.includes(r.state));
const state = !runs.length ? 'none'
  : has('inProgress', 'notStarted') ? 'running'
  : has('failed') ? 'failed'
  : runs.some((r) => r.expired) ? 'expired'
  : has('canceled') ? 'canceled'
  : has('partiallySucceeded') ? 'partial'
  : 'succeeded';
const failed = runs.find((r) => r.state === 'failed');
const main = failed ?? runs.find((r) => r.state === 'inProgress' || r.state === 'notStarted') ?? runs[0];
return {
  json: {
    ...pr,
    policiesOk,
    build: {
      state,
      url: main?.url,
      failedBuildId: failed?.id ?? null,
      definitionIds: [...new Set(runs.map((r) => r.definitionId).filter(Boolean))],
      // what the Rebuild button re-queues (policy evaluation if there is one, else a new run of the pipeline)
      expired: runs.filter((r) => r.expired && r.state !== 'inProgress' && r.state !== 'notStarted')
        .map((r) => ({ evaluationId: r.evaluationId, definitionId: r.definitionId })),
    },
  },
};
