// A fake identity provider and an in-memory database of users and sessions, for the tests of scripts/auth.mjs and of the
// board server: no network, no SSO, no secret.
import { createHash } from 'node:crypto';

/** The claims of a Google sign-in. */
export const googleClaims = (extra = {}) => ({ iss: 'https://accounts.google.com', sub: 'g-1', email: 'Ann@Demo.Example', email_verified: true, name: 'Ann Demo', ...extra });
/** The claims of a Microsoft sign-in (tid: the tenant; xms_edov: the optional claim that says the email domain is verified). */
export const microsoftClaims = (extra = {}) => ({ iss: 'https://login.microsoftonline.com/t-1/v2.0', tid: 't-1', sub: 'm-1', email: 'bob@demo.example', xms_edov: true, name: 'Bob Demo', ...extra });

/**
 * A provider like the one of oidcProviders. `claims` is what the "provider" answers at the code exchange. It records
 * what the auth module gave it: `started` (state, nonce, code challenge) and `exchanged` (state, nonce, code verifier).
 */
export function fakeProvider(id = 'google', claims = id === 'google' ? googleClaims() : microsoftClaims()) {
  const provider = {
    id, label: id === 'google' ? 'Google' : 'Microsoft', claims, fail: false, started: [], exchanged: [],
    async authorizeUrl(args) { provider.started.push(args); return `https://idp.test/${id}/authorize?state=${args.state}`; },
    async exchange(args) {
      provider.exchanged.push(args);
      if (provider.fail) throw new Error('the code is not valid');
      return provider.claims;
    },
  };
  return provider;
}

/** The same methods as createAuthDb (scripts/auth.mjs), in memory. `sessions` is keyed by the hash of the cookie. */
export function fakeAuthDb() {
  const users = [];
  const sessions = new Map();
  const shown = (u) => u && { id: u.id, name: u.name, email: u.email };
  return {
    users,
    sessions,
    async upsertUser({ id, issuer, subject, email, name }) {
      const known = users.find((u) => u.issuer === issuer && u.subject === subject);
      if (known) { known.email = email; known.name = name; return shown(known); }
      const user = { id, issuer, subject, email, name };
      users.push(user);
      return shown(user);
    },
    async findUser(issuer, subject) { return shown(users.find((u) => u.issuer === issuer && u.subject === subject) ?? null); },
    async createSession({ hash, userId, expiresAt, renewedAt }) { sessions.set(hash, { userId, expiresAt, renewedAt }); },
    async getSession(hash) {
      const s = sessions.get(hash);
      const u = s && users.find((x) => x.id === s.userId);
      return u ? { id: u.id, name: u.name, email: u.email, expiresAt: s.expiresAt, renewedAt: s.renewedAt } : null;
    },
    async renewSession(hash, expiresAt, renewedAt) { Object.assign(sessions.get(hash), { expiresAt, renewedAt }); },
    async deleteSession(hash) { sessions.delete(hash); },
  };
}

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** The value of the cookie `name` in a Set-Cookie text. */
export const cookieValue = (setCookie, name) => new RegExp(`^${name}=([^;]*)`).exec(setCookie)?.[1];
