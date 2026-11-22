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

  const prev = previous ?? { days: defaults.days, crashFreeMin: defaults.crashFreeMin, anrMax: defaults.anrMax, apps: [] };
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
