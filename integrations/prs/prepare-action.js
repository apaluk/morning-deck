// Turns a build button press on the board (POST …/<webhookPath>/action, form-encoded) into one Azure DevOps call.
//   rerun   → retry the failed jobs of a build          (buildId)
//   rebuild → re-queue an expired build-policy evaluation (evaluationId)
//             or queue a new PR run of the pipeline      (definitionId + prId)
const b = $json.body ?? {};
const id = /^[A-Za-z0-9._ -]+$/;
const num = /^\d+$/;
const guid = /^[0-9a-f-]{36}$/i;
if (!id.test(b.org ?? '') || !id.test(b.project ?? '')) throw new Error('bad org/project');
const base = `https://dev.azure.com/${b.org}/${encodeURIComponent(b.project)}/_apis`;

if (b.action === 'rerun' && num.test(b.buildId ?? '')) {
  return [{ json: { method: 'PATCH', url: `${base}/build/builds/${b.buildId}?retry=true&api-version=7.1`, body: {} } }];
}
if (b.action === 'rebuild' && guid.test(b.evaluationId ?? '')) {
  return [{ json: { method: 'PATCH', url: `${base}/policy/evaluations/${b.evaluationId}?api-version=7.1-preview.1`, body: {} } }];
}
if (b.action === 'rebuild' && num.test(b.definitionId ?? '') && num.test(b.prId ?? '')) {
  return [{
    json: {
      method: 'POST',
      url: `${base}/build/builds?api-version=7.1`,
      body: { definition: { id: Number(b.definitionId) }, sourceBranch: `refs/pull/${b.prId}/merge` },
    },
  }];
}
throw new Error('unknown action');
