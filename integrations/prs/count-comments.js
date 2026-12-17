// Mode: Run once for each item. Counts human comment threads (ignores system threads like "pushed 2 commits").
const pr = $('Flatten PRs').item.json;
const isHuman = (c) => c.commentType !== 'system' && !c.isDeleted;
const threads = ($json.value ?? []).filter((t) => !t.isDeleted && (t.comments ?? []).some(isHuman));
return {
  json: {
    ...pr,
    comments: {
      total: threads.length,
      unresolved: threads.filter((t) => t.status === 'active' || t.status === 'pending').length,
      messages: threads.reduce((n, t) => n + t.comments.filter(isHuman).length, 0),
      error: $json.value ? undefined : 'threads request failed',
    },
  },
};
