// Mode: Run once for each item. Where the failed run broke, from its timeline ($json): the failed task (with its job)
// and the first error message. The same rule as integrations/prs/failed-step.js.
const run = $('Has failed run?').item.json;
const records = $json.records ?? [];
const failed = records.filter((r) => r.result === 'failed');
const task = failed.find((r) => r.type === 'Task') ?? failed.find((r) => r.type === 'Job') ?? failed[0];
const job = task && records.find((r) => r.id === task.parentId && r.type === 'Job');
const issue = (task?.issues ?? []).find((i) => i.type === 'error');
return {
  json: {
    ...run,
    failedStep: task ? (job && job.name !== 'Job' ? job.name + ' › ' : '') + task.name : null,
    failedMessage: issue?.message?.slice(0, 300) ?? null,
  },
};
