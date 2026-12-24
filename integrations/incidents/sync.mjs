// The sync of Jira Service Management: the queues, the user of the token and the open requests of each queue.
const dir = 'integrations/incidents';

export async function sync(ctx) {
  const configs = ctx.code(`${dir}/incidents-config.js`);
  if (!configs.length) return null;
  const jira = ctx.config.incidents;
  const queues = await ctx.map(configs, (c) => ctx.call('jira', { url: `${c.jiraUrl}/rest/servicedeskapi/servicedesk/${c.serviceDesk}/queue/${c.queueId}` }));
  const users = await ctx.map(configs, () => ctx.call('jira', { url: `${jira.jiraUrl}/rest/api/3/myself` }));
  const searches = await ctx.map(queues, (queue) => ctx.call('jira', {
    url: `${jira.jiraUrl}/rest/api/3/search/jql`, method: 'POST',
    body: { jql: queue.jql, fields: ['summary', 'status', 'assignee', 'priority', 'issuetype', 'created', jira.slaField], maxResults: 100 },
  }));
  return ctx.code(`${dir}/incidents-snapshot.js`, { input: searches, nodes: { 'Incidents config': configs, 'Get incident queue': queues, 'Get Jira user': users } })[0];
}
