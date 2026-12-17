// Mode: Run once for each item. The newest commit of the run, from Get run commit ($json): message, author and link.
// A failed request gives no commit; the run keeps the data from the build list.
const run = $('Pick run details').item.json;
const c = ($json.value ?? [])[0];
return {
  json: {
    ...run,
    commit: c ? {
      sha: c.id ?? null,
      message: String(c.message ?? '').split('\n')[0].slice(0, 200) || null,
      author: c.author?.displayName ?? null,
      url: c.displayUri ?? null,
    } : null,
  },
};
