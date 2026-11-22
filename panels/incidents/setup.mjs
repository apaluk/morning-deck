// Setup questions for the incidents panel (used by scripts/setup.mjs).
export default async function setup(ctx, { previous, credentials }) {
  const { ask, secret, yes, choose, say, http } = ctx;
  const prev = previous ?? {};
  const jiraUrl = (await ask('Jira site URL', prev.jiraUrl ?? '', {
    check: (v) => (/^https:\/\/[^/]+$/.test(v.replace(/\/$/, '')) ? '' : 'Use the form https://<site>.atlassian.net'),
  })).replace(/\/$/, '');

  let auth = null;
  const { ref } = await ctx.credential({
    type: 'jiraSoftwareCloudApi',
    defaultName: 'Jira',
    current: credentials.jira,
    collect: async () => {
      say('Create an API token at https://id.atlassian.com/manage-profile/security/api-tokens.');
      say('The token has the same access as your Jira account.');
      const email = await ask('Your Atlassian email');
      for (;;) {
        const token = await secret('API token');
        auth = { user: email, password: token };
        try {
          const me = await http(`${jiraUrl}/rest/api/3/myself`, auth);
          say(`  The token works (${me.displayName}).`);
          break;
        } catch (e) {
          say(`  Jira does not accept the email and token (${e.message}).`);
          if (!(await yes('Type the token again?', true))) break;
        }
      }
      return { email: auth.user, apiToken: auth.password, domain: jiraUrl };
    },
  });

  // With the token: pick the service desk, the queue and the SLA field from lists. Without it: type them.
  const get = (path) => (auth ? http(`${jiraUrl}${path}`, auth).catch(() => null) : Promise.resolve(null));

  let serviceDesk = prev.serviceDesk ?? '';
  const desks = (await get('/rest/servicedeskapi/servicedesk?limit=100'))?.values ?? [];
  if (desks.length) {
    const known = desks.findIndex((d) => d.projectKey === serviceDesk);
    serviceDesk = desks[await choose('Service desk', desks.map((d) => `${d.projectName} (${d.projectKey})`), { def: known >= 0 ? String(known + 1) : '' })].projectKey;
  } else {
    serviceDesk = await ask('Service desk project key (the letters in the ticket keys, for example SD)', serviceDesk);
  }

  let queueId = prev.queueId ?? '';
  const queues = (await get(`/rest/servicedeskapi/servicedesk/${encodeURIComponent(serviceDesk)}/queue?limit=100`))?.values ?? [];
  if (queues.length) {
    const known = queues.findIndex((q) => String(q.id) === String(queueId));
    queueId = Number(queues[await choose('Queue', queues.map((q) => q.name), { def: known >= 0 ? String(known + 1) : '' })].id);
  } else {
    say('The queue ID is the number at the end of the queue URL: …/queues/custom/<ID>.');
    queueId = Number(await ask('Queue ID', String(queueId), { check: (v) => (/^\d+$/.test(v) ? '' : 'Type a number.') }));
  }

  let slaField = prev.slaField ?? '';
  const slas = ((await get('/rest/api/3/field')) ?? []).filter((f) => f.schema?.custom === 'com.atlassian.servicedesk:sd-sla-field');
  const ttr = slas.filter((f) => f.name === 'Time to resolution');
  if (ttr.length === 1) {
    slaField = ttr[0].id;
    say(`  SLA field "Time to resolution": ${slaField}`);
  } else if (slas.length) {
    slaField = slas[await choose('SLA field for "time to resolution"', slas.map((f) => `${f.name} (${f.id})`))].id;
  } else {
    say(`To find the SLA field, open ${jiraUrl}/rest/api/3/issue/<KEY>?expand=names and search for "Time to resolution".`);
    slaField = await ask('SLA field ID', slaField, { check: (v) => (/^customfield_\d+$/.test(v) ? '' : 'Use the form customfield_12345.') });
  }

  return { config: { ...prev, jiraUrl, serviceDesk, queueId, slaField }, credentials: { jira: ref } };
}
