// Mode: Run once for each item. Every push to the PR creates an "iteration"; the newest one is the last push.
const pr = $('Count comments').item.json;
const iterations = $json.value ?? [];
const last = iterations.reduce((a, b) => (!a || b.id > a.id ? b : a), null);
return {
  json: {
    ...pr,
    pushes: iterations.length,
    lastPushAt: last?.createdDate ?? pr.createdAt,
    lastPushBy: last?.author?.displayName ?? pr.author,
  },
};
