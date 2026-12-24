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

  const firstQueue = prev.queues?.[0] ?? {};
  let serviceDesk = firstQueue.serviceDesk ?? '';
  const desks = (await get('/rest/servicedeskapi/servicedesk?limit=100'))?.values ?? [];
  if (desks.length) {
    const known = desks.findIndex((d) => d.projectKey === serviceDesk);
    serviceDesk = desks[await choose('Service desk', desks.map((d) => `${d.projectName} (${d.projectKey})`), { def: known >= 0 ? String(known + 1) : '' })].projectKey;
  } else {
    serviceDesk = await ask('Service desk project key (the letters in the ticket keys, for example SD)', serviceDesk);
  }

  let queueId = firstQueue.queueId ?? '';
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

  return { config: { ...prev, jiraUrl, queues: [{ ...firstQueue, serviceDesk, queueId }, ...(prev.queues ?? []).slice(1)], slaField }, credentials: { jira: ref } };
}

// ---- For the setup page (scripts/setup-ui.mjs). The fields are in panel.json → setup. ----
export const credentialData = (input, config) => ({ email: input.email, apiToken: input.apiToken, domain: config.jiraUrl });
export const normalize = (config) => ({ ...config, jiraUrl: config.jiraUrl.replace(/\/$/, '') });

/** Checks the token and loads the service desks, the queues of the selected desk (items) and the SLA field. */
export async function lookup({ values, input, http, saved }) {
  const jiraUrl = (values.jiraUrl ?? '').replace(/\/$/, '');
  if (!/^https:\/\/[^/]+$/.test(jiraUrl)) throw new Error('Type the Jira site URL first, in the form https://<site>.atlassian.net.');
  const serviceDesk = (values.queues ?? [])[0]?.serviceDesk;
  if ((!input.email || !input.apiToken) && !saved) throw new Error('Type your email and the API token first. A saved token is never shown.');
  const auth = { user: input.email, password: input.apiToken };
  let me;
  try { me = await http(`${jiraUrl}/rest/api/3/myself`, auth); } catch (e) { throw new Error(`Jira does not accept the email and token (${e.message}).`); }
  const get = (path, opts) => http(`${jiraUrl}${path}`, auth, opts).catch(() => null);
  const options = {};
  const found = {};
  const desks = (await get('/rest/servicedeskapi/servicedesk?limit=100'))?.values ?? [];
  options['queues.serviceDesk'] = desks.map((d) => ({ value: d.projectKey, label: d.projectName }));
  let items;
  if (serviceDesk) {
    const queues = (await get(`/rest/servicedeskapi/servicedesk/${encodeURIComponent(serviceDesk)}/queue?limit=100`))?.values ?? [];
    items = queues.map((q) => ({ serviceDesk, queueId: Number(q.id), label: q.name }));
  }
  // all: Jira answers with a list, and a saved connection gives only the first item without it
  const slas = ((await get('/rest/api/3/field', { all: true })) ?? []).filter((f) => f.schema?.custom === 'com.atlassian.servicedesk:sd-sla-field');
  options.slaField = slas.map((f) => ({ value: f.id, label: f.name }));
  const ttr = slas.filter((f) => f.name === 'Time to resolution');
  if (ttr.length === 1) found.slaField = ttr[0].id;
  return { message: `The token works (${me.displayName}).` + (serviceDesk ? '' : ' Select a service desk to see its queues.'), options, items, values: found };
}

/** A queue address: https://<site>.atlassian.net/jira/servicedesk/projects/<key>/queues/custom/<id> */
export function fromLink(link) {
  const u = new URL(link);
  if (u.protocol !== 'https:') return null;
  const m = /\/projects\/([^/]+)\/queues\/custom\/(\d+)/.exec(u.pathname);
  if (!m) return { message: 'Filled the Jira site. The address is not a queue: open the queue to get the service desk and the queue ID too.', values: { jiraUrl: u.origin } };
  return { message: 'Filled the site, the service desk and the queue ID.', values: { jiraUrl: u.origin }, row: { key: 'queues', values: { serviceDesk: decodeURIComponent(m[1]), queueId: Number(m[2]) } } };
}
