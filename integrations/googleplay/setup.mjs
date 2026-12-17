// Setup questions for the Google Play panel (used by scripts/setup.mjs).
// The panel is shown only on the board. n8n reads the release state with the Google Play Android Developer API.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createSign } from 'node:crypto';

const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const EDITS = (pkg) => `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(pkg)}/edits`;
const PACKAGE = /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/;

/** A one-line hint for the HTTP status of the test call. */
export function playApiProblem(status) {
  switch (status) {
    case 401:
      return 'HTTP 401: Google does not accept the key. Create a new JSON key for the service account.';
    case 403:
      return 'HTTP 403: the service account has no access to this app yet, or the invite has not spread (it can take hours). '
        + 'If it still fails tomorrow, give it "Release apps to testing tracks" in Play Console (docs/setup.md).';
    case 404:
      return 'HTTP 404: the package name is wrong, or the app is not in the developer account that invited the service account.';
    default:
      return `HTTP ${status}: the Play API call failed.`;
  }
}

export default async function setup(ctx, { previous, defaults, credentials }) {
  const { ask, yes, say } = ctx;

  say('If the setup lists an existing Google credential, choose "Create a new credential": the Crashlytics credential '
    + 'has another scope (cloud-platform), and Google Play answers it with HTTP 403.');
  const { ref, data } = await ctx.credential({
    type: 'googleApi',
    defaultName: 'Google Play viewer',
    current: credentials.googlePlay,
    collect: async () => {
      say('Create a service account that can read the releases in Google Play:');
      say('  1. Google Cloud console → a project of your choice → APIs & Services → enable "Google Play Android Developer API".');
      say('  2. IAM & Admin → Service Accounts → Create service account. It needs no Cloud role.');
      say('  3. Keys → Add key → JSON. Your browser downloads a .json file.');
      say('  4. Play Console → Users and permissions → Invite new users → the service account email.');
      say('     Give it access to the apps with the lowest permission: "View app information (read-only)".');
      say('     If the test call below returns HTTP 403, read "Google Play" in docs/setup.md.');
      for (;;) {
        const file = (await ask('Path to the JSON key file')).replace(/^~(?=\/)/, homedir()).replace(/^['"]|['"]$/g, '');
        try {
          let key;
          try {
            key = JSON.parse(readFileSync(file, 'utf8'));
          } catch (e) {
            if (e instanceof SyntaxError) throw new Error('not a valid JSON key file');
            throw e;
          }
          if (!key?.client_email || !key?.private_key) throw new Error('it has no client_email or private_key');
          say(`  Service account: ${key.client_email}. Delete the file after the setup.`);
          return { email: key.client_email, privateKey: key.private_key, httpNode: true, scopes: SCOPE };
        } catch (e) {
          say(`  Cannot use this file: ${e.message}`);
        }
      }
    },
  });

  const prev = previous ?? { apps: [] };
  let apps = prev.apps ?? [];
  if (apps.length && !(await yes(`Keep the apps ${apps.map((a) => a.label).join(', ')}?`, true))) apps = [];
  if (!apps.length) {
    say('The package name is the Android application ID, for example com.example.app (Play Console → the app → Dashboard).');
    do {
      const packageName = await ask('Package name', '', {
        check: (v) => (PACKAGE.test(v) ? '' : 'Type a package name with dots and no spaces, for example com.example.app.'),
      });
      const label = await ask('Label', defaults?.apps?.[0]?.label ?? 'Android');
      const consoleUrl = await ask('Play Console link to the app (optional)', '', { required: false });
      apps.push({ label, packageName, ...(consoleUrl ? { console: consoleUrl } : {}) });
    } while (await yes('Add one more app?', false));
  }

  if (data) await testAccess(say, data, apps);

  return { config: { ...prev, apps }, credentials: { googlePlay: ref } };
}

/** Opens and deletes a Play edit for each app with the new key. Only warns. Never prints the key or the token. */
async function testAccess(say, { email, privateKey }, apps) {
  say('Testing the access to Google Play…');
  let token;
  try {
    token = await accessToken(email, privateKey);
  } catch (e) {
    say(`  Cannot get a Google token (${e.message}). Check that the key file is the one of this service account and is not deleted.`);
    say('  The setup continues. The Google Play widget shows the error until the access works.');
    return;
  }
  for (const app of apps) {
    try {
      const status = await openAndCloseEdit(app.packageName, token);
      say(status === 200 ? `  ${app.label}: OK.` : `  ${app.label}: ${playApiProblem(status)}`);
    } catch (e) {
      say(`  ${app.label}: the test call failed (${e.message}).`);
    }
  }
}

/** Service account → OAuth access token (JWT bearer grant, RS256). */
async function accessToken(email, privateKey) {
  const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 600 })}`;
  const jwt = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url')}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).access_token;
}

/** POST …/edits, then DELETE the edit. Returns the HTTP status of the POST. */
async function openAndCloseEdit(packageName, token) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const res = await fetch(EDITS(packageName), { method: 'POST', headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) return res.status;
  const { id } = await res.json();
  await fetch(`${EDITS(packageName)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(20000) }).catch(() => {});
  return 200;
}

// ---- For the setup page (scripts/setup-ui.mjs). The fields are in panel.json → setup. ----
function parseKey(text) {
  let key;
  try { key = JSON.parse(text ?? ''); } catch { throw new Error('The key file is not a JSON file.'); }
  if (!key?.client_email || !key?.private_key) throw new Error('The key file has no client_email or private_key.');
  return key;
}

/** The n8n credential (Google Service Account API) with the androidpublisher scope, not the Crashlytics one. */
export function credentialData(input) {
  const key = parseKey(input.keyFile);
  return { email: key.client_email, privateKey: key.private_key, httpNode: true, scopes: SCOPE };
}

/**
 * Reads the key file, then opens and deletes a Play edit for each app with a package name. A failed call only warns:
 * the invite can take hours to work. Never returns the key or the token.
 */
export async function lookup({ values, input, saved }) {
  if (!input.keyFile && saved) return { message: 'The connection is saved in n8n. Google Play has no list of apps: type the package name of each app.', values: {} };
  const key = parseKey(input.keyFile);
  const apps = (values?.apps ?? []).filter((a) => a?.packageName);
  const lines = [`Service account: ${key.client_email}. Delete the file after the setup.`];
  if (!apps.length) return { message: `${lines[0]} Fill in the package names to test the access.`, values: {} };
  let token;
  try {
    token = await accessToken(key.client_email, key.private_key);
  } catch (e) {
    throw new Error(`Cannot get a Google token (${e.message}). Check that the key file is the one of this service account and is not deleted.`);
  }
  for (const app of apps) {
    const name = app.label || app.packageName;
    try {
      const status = await openAndCloseEdit(app.packageName, token);
      lines.push(status === 200 ? `${name}: OK.` : `${name}: ${playApiProblem(status)}`);
    } catch (e) {
      lines.push(`${name}: the test call failed (${e.message}).`);
    }
  }
  return { message: lines.join(' '), values: {} };
}

/** An empty console link is left out, so the cards have no link. */
export function normalize(config) {
  const apps = (config.apps ?? []).map(({ console: link, ...a }) => ({ ...a, ...(link ? { console: link } : {}) }));
  return { ...config, apps };
}

/**
 * A Play Console address (https://play.google.com/console/…/developers/<id>/app/<id>/…) fills the console link of a new
 * app row. A Play Store address (https://play.google.com/store/apps/details?id=<package>) fills its package name.
 */
export function fromLink(link) {
  const u = new URL(link);
  if (u.hostname !== 'play.google.com') return null;
  const app = /^\/console\/(?:u\/\d+\/)?developers\/(\d+)\/app\/(\d+)/.exec(u.pathname);
  if (app) {
    return {
      message: 'Filled the Play Console link of a new app. Type its package name and label.',
      values: {},
      row: { key: 'apps', values: { console: `https://play.google.com/console/developers/${app[1]}/app/${app[2]}/app-dashboard` } },
    };
  }
  const pkg = u.pathname.startsWith('/store/apps/details') ? u.searchParams.get('id') : null;
  if (pkg && PACKAGE.test(pkg)) return { message: 'Filled the package name of a new app. Type its label.', values: {}, row: { key: 'apps', values: { packageName: pkg } } };
  return null;
}
