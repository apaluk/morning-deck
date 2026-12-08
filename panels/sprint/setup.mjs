// Setup questions for the sprint panel (used by scripts/setup.mjs).
// Uses the same Jira credential as the incidents panel. Without the token (an existing credential was selected),
// the field IDs are typed instead of looked up.
export default async function setup(ctx, { previous, defaults, credentials }) {
  const { ask, secret, yes, say, http, choose } = ctx;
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

  // The fields of the Jira site. With a new credential we have the token. A stored n8n credential cannot be read, so n8n
  // makes the call itself (ctx.viaCredential). If that fails, the token can be typed (it is not saved), or the IDs.
  let fields = [];
  if (auth) {
    fields = (await http(`${jiraUrl}/rest/api/3/field`, auth).catch(() => null)) ?? [];
  } else if (ctx.viaCredential) {
    try {
      fields = await ctx.viaCredential({ type: 'jiraSoftwareCloudApi', ref, url: `${jiraUrl}/rest/api/3/field` });
    } catch (e) {
      say(`  n8n could not read the fields with this credential (${e.message}).`);
    }
  }
  if (!fields.length && !auth && (await yes('Look up the field IDs with your API token instead? (The token is not saved.)', false))) {
    const email = await ask('Your Atlassian email');
    auth = { user: email, password: await secret('API token') };
    fields = (await http(`${jiraUrl}/rest/api/3/field`, auth).catch(() => null)) ?? [];
  }
  const pickField = async (label, matches, current) => {
    const found = fields.filter(matches);
    if (found.length === 1) { say(`  ${label}: ${found[0].name} (${found[0].id})`); return found[0].id; }
    if (found.length > 1) return found[await choose(label, found.map((f) => `${f.name} (${f.id})`))].id;
    say(`To find the ${label}, open ${jiraUrl}/rest/api/3/issue/<KEY>?expand=names and search for its name.`);
    return ask(`${label} ID`, current ?? '', { check: (v) => (/^customfield_\d+$/.test(v) ? '' : 'Use the form customfield_12345.') });
  };
  const storyPointsField = await pickField('story points field', (f) => /^story points?( estimate)?$/i.test(f.name), prev.storyPointsField);
  const sprintField = await pickField('sprint field', (f) => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint', prev.sprintField);

  const project = (await ask('Jira project key (for example ABC)', prev.project ?? '', {
    check: (v) => (/^[A-Z][A-Z0-9_]+$/.test(v) ? '' : 'Use the project key in capitals, for example ABC.'),
  })).trim();
  let components = [];
  if (auth) {
    const found = await http(`${jiraUrl}/rest/api/3/project/${encodeURIComponent(project)}/components`, auth).catch(() => null);
    if (found?.length) say(`  Components of ${project}: ${found.map((c) => c.name).join(', ')}`);
  }
  const list = await ask('Only tickets of these components (comma separated, empty for the whole project)', (prev.components ?? []).join(', '), { required: false });
  components = list.split(',').map((c) => c.trim()).filter(Boolean);
  const generated = `project = ${project}` + ' AND sprint in openSprints()' +
    (components.length ? ` AND component in (${components.map((c) => (/^[\w.-]+$/.test(c) ? c : `"${c}"`)).join(', ')})` : '') + ' ORDER BY Rank';
  const sameAsBefore = prev.project === project && JSON.stringify(prev.components ?? []) === JSON.stringify(components);
  say('The JQL selects the tickets of your sprint. Press Enter to use the one built from the answers above, or edit it.');
  const jql = await ask('JQL of the sprint tickets', sameAsBefore && prev.jql ? prev.jql : generated, { check: (v) => (v.trim() ? '' : 'Type a JQL query.') });
  say('Status stages (open, in progress, in review, in test, done) and platforms (android, ios, bff) are found from the status and the component names. To change this, edit sprint.statuses and sprint.platforms in config.json.');

  return { config: { ...prev, jiraUrl, project, components, jql, storyPointsField, sprintField }, credentials: { jira: ref } };
}
