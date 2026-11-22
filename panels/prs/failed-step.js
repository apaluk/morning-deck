// Mode: Run once for each item. Finds where the failed build broke, from its timeline ($json).
const pr = $('Has failed build?').item.json;
const records = $json.records ?? [];
const failed = records.filter((r) => r.result === 'failed');
const task = failed.find((r) => r.type === 'Task') ?? failed.find((r) => r.type === 'Job') ?? failed[0];
const job = task && records.find((r) => r.id === task.parentId && r.type === 'Job');
const issue = (task?.issues ?? []).find((i) => i.type === 'error');
return {
  json: {
    ...pr,
    build: {
      ...pr.build,
      failedStep: task ? (job && job.name !== 'Job' ? job.name + ' › ' : '') + task.name : null,
      failedMessage: issue?.message?.slice(0, 300) ?? null,
    },
  },
};
