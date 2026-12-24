// The integrations: integrations/<name>/panel.json describes the credentials, the setup fields and the widgets of each one.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './env.mjs';

/** All panels by name, in the order of panel.json → order. */
export const PANELS = Object.fromEntries(readdirSync(join(ROOT, 'integrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'integrations', d.name, 'panel.json')))
  .map((d) => [d.name, JSON.parse(readFileSync(join(ROOT, 'integrations', d.name, 'panel.json'), 'utf8'))])
  .sort(([, a], [, b]) => (a.order ?? 99) - (b.order ?? 99)));

/** The connections of a credential key as a list: [{ owner, name, id }]. A value from before the list is one connection. */
export const connectionsOf = (credentials, key) => [].concat(credentials?.[key] ?? []).map((c) => (typeof c === 'string' ? { name: c } : c));

/** The keys of the credential fields that the user can read and change without the token ("editable" in panel.json). */
export const editableFields = (credentialKey) => [...new Set(Object.values(PANELS).map((p) => p.setup?.credential)
  .filter((c) => c?.key === credentialKey).flatMap((c) => c.fields.filter((f) => f.editable && !f.secret).map((f) => f.key)))];
