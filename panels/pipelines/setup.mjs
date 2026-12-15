// Setup questions for the pipelines panel (used by scripts/setup.mjs).
// The panel uses the same Azure DevOps credential as the pull requests panel (Build: Read is enough).
export default async function setup(ctx, { previous, defaults, credentials }) {
  const { ask, secret, yes, choose, say, http } = ctx;
  const prev = previous ?? { definitions: [] };
  const first = prev.definitions?.[0] ?? {};

  say('Azure DevOps: the organization and project are in the URL https://dev.azure.com/<organization>/<project>.');
  const org = await ask('Organization', first.org ?? '');
  const project = await ask('Project', first.project ?? '');
  const base = `https://dev.azure.com/${encodeURIComponent(org)}`;
  const listUrl = `${base}/${encodeURIComponent(project)}/_apis/build/definitions?api-version=7.1`;

  let auth = null;
  const { ref } = await ctx.credential({
    type: 'httpBasicAuth',
    defaultName: 'Azure DevOps',
    current: credentials.azureDevOps,
    collect: async () => {
      say('Create a Personal Access Token: Azure DevOps → User settings → Personal access tokens → New Token.');
      say('Scope: Build (Read). The same token can serve the Pull requests integration.');
      for (;;) {
        const pat = await secret('Personal Access Token');
        auth = { user: 'pat', password: pat };
        try {
          await http(listUrl, auth);
          say('  The token works.');
          break;
        } catch (e) {
          say(`  The token does not work for ${org}/${project} (${e.message}).`);
          if (!(await yes('Type it again?', true))) break;
        }
      }
      return { user: auth.user, password: auth.password };
    },
  });

  // With the token: pick the pipelines from the list. Without it (an existing credential): type the definition IDs.
  const here = (prev.definitions ?? []).filter((d) => d.org === org && d.project === project);
  const found = auth ? (await http(listUrl, auth).catch(() => null))?.value : null;
  let picked;
  if (found?.length) {
    const sorted = [...found].sort((a, b) => a.name.localeCompare(b.name));
    const def = here.map((d) => sorted.findIndex((s) => s.id === d.definitionId) + 1).filter((n) => n > 0).join(',');
    picked = (await choose('Pipelines to show (numbers, for example 1,3)', sorted.map((s) => s.name), { multi: true, def }))
      .map((i) => ({ id: sorted[i].id, name: sorted[i].name }));
  } else {
    say('The pipeline ID is the number after definitionId= in the URL of the pipeline.');
    const ids = await ask('Pipeline IDs, separated by commas', here.map((d) => d.definitionId).join(', '), {
      check: (v) => (v.split(',').every((x) => /^\d+$/.test(x.trim())) ? '' : 'Type numbers, for example 12, 34.'),
    });
    picked = ids.split(',').map((x) => ({ id: Number(x.trim()), name: null }));
  }
  const definitions = [];
  for (const { id, name } of picked) {
    const old = here.find((d) => d.definitionId === id);
    const label = await ask(`Short label for ${name ?? 'pipeline ' + id}`, old?.label ?? name ?? String(id));
    definitions.push({ label, org, project, definitionId: id });
  }
  // Pipelines of other organizations or projects stay as they were.
  definitions.push(...(prev.definitions ?? []).filter((d) => d.org !== org || d.project !== project));

  say('The widget and the notification panel warn when the share of failed runs is too high (0.1 means 10 %).');
  const fraction = (v) => (Number(v) > 0 && Number(v) <= 1 ? '' : 'Type a number above 0 and up to 1, for example 0.1.');
  const failWarn = Number(await ask('Failure rate that shows a warning (0 to 1)', String(prev.failWarn ?? defaults.failWarn), { check: fraction }));
  const failBad = Number(await ask('Failure rate that shows an alert (0 to 1, not below the warning)', String(Math.max(prev.failBad ?? defaults.failBad, failWarn)), {
    check: (v) => fraction(v) || (Number(v) >= failWarn ? '' : `Type a number from ${failWarn} to 1.`),
  }));

  return { config: { ...prev, failWarn, failBad, definitions }, credentials: { azureDevOps: ref } };
}

// ---- For the setup page (scripts/setup-ui.mjs). The fields are in panel.json → setup. ----
export const credentialData = (input) => ({ user: 'pat', password: input.pat });

/** Checks the token and loads the pipelines of the first row's project. */
export async function lookup({ values, input, http }) {
  const { org, project } = (values.definitions ?? [])[0] ?? {};
  if (!org || !project) throw new Error('Type the organization and project in the first pipeline row first.');
  if (!input.pat) throw new Error('Type the Personal Access Token first. n8n does not show a saved token.');
  const auth = { user: 'pat', password: input.pat };
  let list;
  try {
    list = (await http(`https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/build/definitions?api-version=7.1`, auth)).value;
  } catch (e) {
    throw new Error(`The token does not work for ${org}/${project} (${e.message}).`);
  }
  const options = list.map((d) => ({ value: d.id, label: d.name })).sort((a, b) => a.label.localeCompare(b.label));
  return { message: `The token works. ${options.length} pipelines are in the list of the Pipeline ID column.`, options: { 'definitions.definitionId': options }, values: {} };
}

/** A pipeline address: https://dev.azure.com/<org>/<project>/_build?definitionId=<id> (or <org>.visualstudio.com). */
export function fromLink(link) {
  const u = new URL(link);
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  let org;
  if (u.hostname === 'dev.azure.com') org = parts.shift();
  else if (u.hostname.endsWith('.visualstudio.com')) org = u.hostname.split('.')[0];
  const project = parts[0];
  if (!org || !project) return null;
  const id = Number(u.searchParams.get('definitionId'));
  if (id) return { message: `Added the pipeline ${id}. Give it a label.`, row: { key: 'definitions', values: { org, project, definitionId: id } } };
  return { message: 'Filled the organization and project. The address has no pipeline: open the pipeline to get its ID too.', row: { key: 'definitions', values: { org, project } } };
}

/** The thresholds as numbers, and the warning not above the alert. */
export function normalize(config) {
  const failWarn = Number(config.failWarn ?? 0.1);
  const failBad = Math.max(failWarn, Number(config.failBad ?? 0.25));
  return { ...config, failWarn, failBad };
}
