// Setup questions for the Crashlytics panel (used by scripts/setup.mjs).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const APP_ID = /^1:(\d+):(android|ios):[0-9a-f]+$/;

export default async function setup(ctx, { previous, defaults, credentials }) {
  const { ask, yes, say } = ctx;
  let keyProject = '';

  const { ref } = await ctx.credential({
    type: 'googleApi',
    defaultName: 'Crashlytics viewer',
    current: credentials.google,
    collect: async () => {
      say('Create a service account with read access to Crashlytics:');
      say('  1. Google Cloud console → the Firebase project → IAM & Admin → Service Accounts → Create service account.');
      say('  2. Roles: "Firebase Crashlytics Viewer" and "Service Usage Consumer".');
      say('  3. Keys → Add key → JSON. Your browser downloads a .json file.');
      say('  Do not use the key from the Firebase console "Service accounts" tab: it has admin rights.');
      for (;;) {
        const file = (await ask('Path to the JSON key file')).replace(/^~(?=\/)/, homedir()).replace(/^['"]|['"]$/g, '');
        try {
          const key = JSON.parse(readFileSync(file, 'utf8'));
          if (!key.client_email || !key.private_key) throw new Error('it has no client_email or private_key');
          keyProject = key.project_id ?? '';
          say(`  Service account: ${key.client_email}. Delete the file after the setup.`);
          return { email: key.client_email, privateKey: key.private_key, httpNode: true, scopes: 'https://www.googleapis.com/auth/cloud-platform' };
        } catch (e) {
          say(`  Cannot use this file: ${e.message}`);
        }
      }
    },
  });

  const prev = previous ?? { apps: [] };
  const quotaProject = await ask('Firebase project ID (Firebase console → Project settings)', prev.quotaProject ?? keyProject);

  let apps = prev.apps ?? [];
  if (apps.length && !(await yes(`Keep the apps ${apps.map((a) => a.label).join(', ')}?`, true))) apps = [];
  if (!apps.length) {
    say('App IDs are in the Firebase console → Project settings → General → Your apps, for example 1:123456789012:android:0123abcd.');
    do {
      const appId = await ask('App ID', '', { check: (v) => (APP_ID.test(v) ? '' : 'This is not an Android or iOS App ID.') });
      const [, projectNumber, platform] = appId.match(APP_ID);
      const bundle = await ask(`${platform === 'android' ? 'Package name' : 'Bundle ID'} (for the link to the console, optional)`, '', { required: false });
      const label = await ask('Label', platform === 'android' ? 'Android' : 'iOS');
      const console = `https://console.firebase.google.com/project/${quotaProject}/crashlytics${bundle ? `/app/${platform}:${bundle}` : ''}`;
      apps.push({ label, projectNumber, appId, console, anr: platform === 'android' });
    } while (await yes('Add one more app?', false));
  }

  return { config: { ...prev, quotaProject, apps }, credentials: { google: ref } };
}

// ---- For the setup page (scripts/setup-ui.mjs). The fields are in panel.json → setup. ----
function parseKey(text) {
  let key;
  try { key = JSON.parse(text ?? ''); } catch { throw new Error('The key file is not a JSON file.'); }
  if (!key?.client_email || !key?.private_key) throw new Error('The key file has no client_email or private_key.');
  return key;
}
export function credentialData(input) {
  const key = parseKey(input.keyFile);
  return { email: key.client_email, privateKey: key.private_key, httpNode: true, scopes: 'https://www.googleapis.com/auth/cloud-platform' };
}

/** Reads the key file: shows the service account and gives the project ID. */
export async function lookup({ input, saved }) {
  if (!input.keyFile && saved) return { message: 'The connection is saved in n8n. Crashlytics has no list of apps: type the App ID of each app.', values: {} };
  const key = parseKey(input.keyFile);
  return { message: `Service account: ${key.client_email}. Delete the file after the setup.`, values: key.project_id ? { quotaProject: key.project_id } : {} };
}

/** The project number is a part of the App ID. An empty console link goes to the project. */
export function normalize(config) {
  const apps = (config.apps ?? []).map((a) => {
    const [, projectNumber] = a.appId.match(APP_ID);
    return { ...a, projectNumber, console: a.console || `https://console.firebase.google.com/project/${config.quotaProject}/crashlytics`, anr: !!a.anr };
  });
  return { ...config, apps };
}

/** A Firebase console address: https://console.firebase.google.com/project/<project>/crashlytics/app/<platform>:<bundle>/… */
export function fromLink(link) {
  const u = new URL(link);
  const m = /^\/(?:u\/\d+\/)?project\/([^/]+)(?:\/crashlytics\/app\/(android|ios):([^/]+))?/.exec(u.pathname);
  if (u.hostname !== 'console.firebase.google.com' || !m) return null;
  const [, project, platform, bundle] = m;
  if (!platform) return { message: 'Filled the project ID. The address has no app: open Crashlytics and select the app to get its link too.', values: { quotaProject: project } };
  return {
    message: 'Filled the project ID and the link of the app. Type its App ID (Project settings → General → Your apps).',
    values: { quotaProject: project },
    row: { key: 'apps', values: { console: `https://console.firebase.google.com/project/${project}/crashlytics/app/${platform}:${bundle}`, label: platform === 'android' ? 'Android' : 'iOS', anr: platform === 'android' } },
  };
}
