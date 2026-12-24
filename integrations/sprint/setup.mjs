// Setup for the sprint panel: the questions of `npm run setup:cli` (the default export) and the functions of the setup
// page (scripts/setup-ui.mjs; the fields are in panel.json → setup). Uses the same kind of Jira credential as the
// incidents panel. A saved token is never shown: with a saved connection, the sync service makes the call itself
// (ctx.viaCredential), and the setup page asks for the token again to look up (it is not saved).

/** The JQL of the sprint tickets, from the project key and the components. */
export function buildJql({ project, components = [] }) {
  const list = components.map((c) => (/^[\w.-]+$/.test(c) ? c : `"${c.replaceAll('"', '\\"')}"`));
  return `project = ${project} AND sprint in openSprints()` + (list.length ? ` AND component in (${list.join(', ')})` : '') + ' ORDER BY Rank';
}

/** A board with the JQL that the workflow uses: the own JQL if there is one, else the built one. */
export function withJql(board) {
  const out = { ...board, components: board.components ?? [] };
  if (!out.customJql?.trim()) delete out.customJql;
  // a board with a JQL and no project (for example from a config that only has the JQL) keeps its JQL
  out.jql = out.customJql?.trim() || (out.project || !out.jql ? buildJql(out) : out.jql);
  return out;
}

/** Cleans the settings and writes the JQL of each board. */
export function normalize(config) {
  return { ...config, jiraUrl: config.jiraUrl.replace(/\/$/, ''), boards: (config.boards ?? []).map(withJql) };
}

export const credentialData = (input, config) => ({ email: input.email, apiToken: input.apiToken, domain: config.jiraUrl });

const isSprintField = (f) => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint';
const isStoryPoints = (f) => /^story points?( estimate)?$/i.test(f.name);

/** Checks the token and finds the story points field, the sprint field and the components of the project. */
export async function lookup({ values, input, http, saved }) {
  const jiraUrl = (values.jiraUrl ?? '').replace(/\/$/, '');
  if (!/^https:\/\/[^/]+$/.test(jiraUrl)) throw new Error('Type the Jira site URL first, in the form https://<site>.atlassian.net.');
  const project = (values.boards ?? [])[0]?.project ?? '';
  if ((!input.email || !input.apiToken) && !saved) throw new Error('Type your email and the API token first. A saved token is never shown.');
  const auth = { user: input.email, password: input.apiToken };
  let me;
  try { me = await http(`${jiraUrl}/rest/api/3/myself`, auth); } catch (e) { throw new Error(`Jira does not accept the email and token (${e.message}).`); }
  const options = {};
  const found = {};
  // all: Jira answers with a list, and a saved connection gives only the first item without it
  const fields = (await http(`${jiraUrl}/rest/api/3/field`, auth, { all: true }).catch(() => null)) ?? [];
  for (const [key, matches] of [['storyPointsField', isStoryPoints], ['sprintField', isSprintField]]) {
    const list = fields.filter(matches);
    options[key] = list.map((f) => ({ value: f.id, label: f.name }));
    if (list.length === 1) found[key] = list[0].id;
  }
  let note = '';
  if (/^[A-Z][A-Z0-9_]+$/.test(project)) {
    const components = (await http(`${jiraUrl}/rest/api/3/project/${encodeURIComponent(project)}/components`, auth, { all: true }).catch(() => null)) ?? [];
    options['boards.components'] = components.map((c) => ({ value: c.name, label: c.name }));
    if (components.length) note = ` Components of ${project}: ${components.map((c) => c.name).join(', ')}.`;
  }
  return { message: `The token works (${me.displayName}).` + note, options, values: found };
}

/** A board or project address: https://<site>.atlassian.net/jira/software/c/projects/<KEY>/boards/<id> */
export function fromLink(link) {
  const u = new URL(link);
  if (u.protocol !== 'https:') return null;
  const m = /\/projects\/([A-Z][A-Z0-9_]+)(?:\/|$)/.exec(u.pathname);
  if (!m) return { message: 'Filled the Jira site. The address has no project: open the board of your team to get the project key too.', values: { jiraUrl: u.origin } };
  return { message: 'Filled the site and the project key.', values: { jiraUrl: u.origin }, row: { key: 'boards', values: { project: m[1] } } };
}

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

  // The fields of the Jira site. With a new connection we have the token. A saved token cannot be read, so the sync
  // service makes the call itself (ctx.viaCredential). If that fails, the token can be typed (it is not saved), or the IDs.
  let fields = [];
  if (auth) {
    fields = (await http(`${jiraUrl}/rest/api/3/field`, auth).catch(() => null)) ?? [];
  } else if (ctx.viaCredential) {
    try {
      fields = await ctx.viaCredential({ type: 'jiraSoftwareCloudApi', ref, url: `${jiraUrl}/rest/api/3/field` });
    } catch (e) {
      say(`  The sync service could not read the fields with this connection (${e.message}).`);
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
  const storyPointsField = await pickField('story points field', isStoryPoints, prev.storyPointsField);
  const sprintField = await pickField('sprint field', isSprintField, prev.sprintField);

  const firstBoard = prev.boards?.[0] ?? {};
  const project = (await ask('Jira project key (for example ABC)', firstBoard.project ?? '', {
    check: (v) => (/^[A-Z][A-Z0-9_]+$/.test(v) ? '' : 'Use the project key in capitals, for example ABC.'),
  })).trim();
  let components = [];
  if (auth) {
    const found = await http(`${jiraUrl}/rest/api/3/project/${encodeURIComponent(project)}/components`, auth).catch(() => null);
    if (found?.length) say(`  Components of ${project}: ${found.map((c) => c.name).join(', ')}`);
  }
  const list = await ask('Only tickets of these components (comma separated, empty for the whole project)', (firstBoard.components ?? []).join(', '), { required: false });
  components = list.split(',').map((c) => c.trim()).filter(Boolean);
  const generated = buildJql({ project, components });
  say('The JQL selects the tickets of your sprint. Press Enter to use the one built from the answers above, or edit it.');
  const jql = await ask('JQL of the sprint tickets', firstBoard.customJql ?? generated, { check: (v) => (v.trim() ? '' : 'Type a JQL query.') });
  say('Status stages (open, in progress, in review, in test, done) and platforms (android, ios, bff) are found from the status and the component names. To change this, edit sprint.statuses and sprint.platforms in config.json.');

  return {
    config: normalize({ ...prev, jiraUrl, storyPointsField, sprintField, boards: [{ ...firstBoard, project, components, customJql: jql === generated ? undefined : jql }, ...(prev.boards ?? []).slice(1)] }),
    credentials: { jira: ref },
  };
}
