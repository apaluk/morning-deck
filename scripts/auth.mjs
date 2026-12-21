// Sign-in of the board: who the user of a request is (plan step 2.1 to 2.3, 2.6).
//
// - AUTH_MODE=local (the default): no sign-in. The user is `local`. The board must then be only on this computer
//   (assertSafeMode). For tests with a second user, GET /auth/dev?user=<name> sets a cookie (local mode only).
// - AUTH_MODE=oidc: sign-in with Microsoft and/or Google (OpenID Connect, code flow with PKCE, state and nonce). A person who
//   is not on the allow list (ALLOWED_EMAILS, ALLOWED_DOMAINS) gets no user row and no session.
// - A user is found by (issuer, subject), never by email: an email can change hands. The email only decides the allow list.
// - A session is a random id in the cookie `md_session`; the table user_session keeps only its SHA-256.
//
// The provider is an argument of createAuth, so the tests inject a fake one and need no network. The database part
// (createAuthDb) is an argument too. The environment: AUTH_MODE, PUBLIC_URL, OIDC_MICROSOFT_CLIENT_ID/SECRET,
// OIDC_GOOGLE_CLIENT_ID/SECRET, ALLOWED_EMAILS, ALLOWED_DOMAINS.
import { createHash, randomBytes } from 'node:crypto';
import { LOCAL_USER } from './store.mjs';

export { LOCAL_USER };
export const SESSION_COOKIE = 'md_session';
export const DEV_COOKIE = 'md_dev';
const DAY = 86400000;
const SESSION_MS = 30 * DAY;
const RENEW_MS = DAY;
const PENDING_MS = 10 * 60000;
const DEV_NAME = /^[a-z0-9_-]{1,32}$/;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const token = (bytes) => randomBytes(bytes).toString('base64url');
const list = (text) => String(text ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
const truthy = (v) => v === true || v === 'true' || v === 1 || v === '1';

/** The mode and the public address from the environment. */
export function authConfig(env = process.env) {
  const mode = env.AUTH_MODE || 'local';
  if (mode !== 'local' && mode !== 'oidc') throw new Error(`AUTH_MODE must be "local" or "oidc", not "${mode}".`);
  let publicUrl;
  try { publicUrl = new URL(env.PUBLIC_URL || `http://localhost:${env.BOARD_PORT || 3000}`); } catch { throw new Error('PUBLIC_URL is not a web address.'); }
  return { mode, publicUrl };
}

/**
 * Local mode has no sign-in, so it is only safe on this computer. A public address (PUBLIC_URL) with no sign-in would
 * give the board to everybody: refuse to start.
 */
export function assertSafeMode(env = process.env) {
  const { mode, publicUrl } = authConfig(env);
  if (mode === 'local' && !['localhost', '127.0.0.1'].includes(publicUrl.hostname)) {
    throw new Error(`AUTH_MODE is local, but PUBLIC_URL is ${publicUrl.origin}: a board with no sign-in must not have a public address. Set AUTH_MODE=oidc, or PUBLIC_URL to http://localhost.`);
  }
}

/** The allow list: is this verified email invited? An empty list invites nobody. */
export function isAllowed(email, env = process.env) {
  const mail = String(email ?? '').toLowerCase();
  const at = mail.lastIndexOf('@');
  if (at < 1) return false;
  return list(env.ALLOWED_EMAILS).includes(mail) || list(env.ALLOWED_DOMAINS).includes(mail.slice(at + 1));
}

/**
 * What a token says about the person: { issuer, subject, email, name }. The email is null when the provider does not
 * vouch for it (an address that nobody checked would let anybody use the address of another person).
 * Microsoft: the issuer must be the one of the tenant in the token (the `common` endpoint serves all tenants), and the
 * email counts only with the optional claim xms_edov. Google: email_verified.
 */
export function identify(providerId, claims) {
  if (!claims || typeof claims.sub !== 'string' || typeof claims.iss !== 'string') throw new Error('The sign-in answer has no user.');
  let verified;
  if (providerId === 'microsoft') {
    if (typeof claims.tid !== 'string' || claims.iss !== `https://login.microsoftonline.com/${claims.tid}/v2.0`) throw new Error('The sign-in answer is not from the tenant of the user.');
    verified = truthy(claims.xms_edov);
  } else if (providerId === 'google') {
    verified = truthy(claims.email_verified);
  } else {
    throw new Error('Unknown sign-in provider.');
  }
  const email = verified && typeof claims.email === 'string' ? claims.email.toLowerCase() : null;
  return { issuer: claims.iss, subject: claims.sub, email, name: typeof claims.name === 'string' ? claims.name : null };
}

/** The users and the sessions in Postgres (the role board_rw). `sql` is a postgres.js client. */
export function createAuthDb(sql) {
  const one = async (rows) => (await rows)[0] ?? null;
  return {
    /** Adds the user, or updates the email and the name of the user with this (issuer, subject). Returns { id, name, email }. */
    upsertUser: ({ id, issuer, subject, email, name }) => one(sql.unsafe(
      `INSERT INTO app_user (id, issuer, subject, email, name) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (issuer, subject) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name
       RETURNING id, name, email`, [id, issuer, subject, email, name])),
    findUser: (issuer, subject) => one(sql.unsafe('SELECT id, name, email FROM app_user WHERE issuer = $1 AND subject = $2', [issuer, subject])),
    createSession: async ({ hash, userId, expiresAt, renewedAt = Date.now() }) => {
      await sql.unsafe('DELETE FROM user_session WHERE expires_at < now()');
      await sql.unsafe('INSERT INTO user_session (id_hash, user_id, expires_at, renewed_at) VALUES ($1, $2, $3::timestamptz, $4::timestamptz)', [hash, userId, new Date(expiresAt).toISOString(), new Date(renewedAt).toISOString()]);
    },
    /** { id, name, email, expiresAt, renewedAt } (milliseconds), or null. */
    getSession: async (hash) => {
      const row = await one(sql.unsafe(
        `SELECT s.user_id AS id, u.name, u.email, s.expires_at, s.renewed_at FROM user_session s JOIN app_user u ON u.id = s.user_id WHERE s.id_hash = $1`, [hash]));
      return row && { id: row.id, name: row.name, email: row.email, expiresAt: new Date(row.expires_at).getTime(), renewedAt: new Date(row.renewed_at).getTime() };
    },
    renewSession: (hash, expiresAt, renewedAt) => sql.unsafe('UPDATE user_session SET expires_at = $2::timestamptz, renewed_at = $3::timestamptz WHERE id_hash = $1', [hash, new Date(expiresAt).toISOString(), new Date(renewedAt).toISOString()]),
    deleteSession: (hash) => sql.unsafe('DELETE FROM user_session WHERE id_hash = $1', [hash]),
  };
}

/**
 * The providers that have a client id in the environment, with the library openid-client (v6). Each provider is
 *   { id, label, authorizeUrl({ redirectUri, state, nonce, codeChallenge }) → url, exchange({ params, redirectUri, state, nonce, codeVerifier }) → claims }.
 * The discovery of the Microsoft `common` endpoint works in v6: the library takes the issuer of the token from its `tid`.
 * The library loads at the first sign-in, so a board with no sign-in does not need it.
 */
export function oidcProviders(env = process.env, load = () => import('openid-client')) {
  const defs = [
    { id: 'microsoft', label: 'Microsoft', issuer: 'https://login.microsoftonline.com/common/v2.0', clientId: env.OIDC_MICROSOFT_CLIENT_ID, secret: env.OIDC_MICROSOFT_CLIENT_SECRET },
    { id: 'google', label: 'Google', issuer: 'https://accounts.google.com', clientId: env.OIDC_GOOGLE_CLIENT_ID, secret: env.OIDC_GOOGLE_CLIENT_SECRET },
  ];
  return defs.filter((d) => d.clientId).map((d) => {
    let configuration;
    const config = async () => {
      const lib = await load();
      configuration ??= lib.discovery(new URL(d.issuer), d.clientId, d.secret || undefined).catch((e) => { configuration = undefined; throw e; });
      return [lib, await configuration];
    };
    return {
      id: d.id,
      label: d.label,
      async authorizeUrl({ redirectUri, state, nonce, codeChallenge }) {
        const [lib, cfg] = await config();
        return lib.buildAuthorizationUrl(cfg, { redirect_uri: redirectUri, scope: 'openid profile email', state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256' }).href;
      },
      async exchange({ params, redirectUri, state, nonce, codeVerifier }) {
        const [lib, cfg] = await config();
        const current = new URL(redirectUri);
        current.search = params.toString();
        const tokens = await lib.authorizationCodeGrant(cfg, current, { pkceCodeVerifier: codeVerifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true });
        return tokens.claims();
      },
    };
  });
}

/**
 * The sign-in. sql: a postgres.js client (role board_rw), used by createAuthDb. providers: see oidcProviders. now: the clock.
 * Returns { mode, publicUrl, providers, start, callback, userOf, logout, devLogin, devLogout }.
 */
export function createAuth({ sql, env = process.env, providers = oidcProviders(env), db = createAuthDb(sql), now = Date.now, newId = () => `u_${randomBytes(12).toString('hex')}` } = {}) {
  assertSafeMode(env);
  const { mode, publicUrl } = authConfig(env);
  const secure = publicUrl.protocol === 'https:';
  const redirectUri = `${publicUrl.origin}/auth/callback`;
  const pending = new Map(); // state → { provider, nonce, verifier, expires }: in memory, for 10 minutes
  const purge = () => { for (const [k, v] of pending) if (v.expires < now()) pending.delete(k); };

  const cookie = (name, value, maxAgeS) => `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeS}${secure ? '; Secure' : ''}`;
  const sessionCookie = (id) => cookie(SESSION_COOKIE, id, SESSION_MS / 1000);
  const readCookie = (req, name) => {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
      const at = part.indexOf('=');
      if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
    }
    return null;
  };

  return {
    mode,
    publicUrl,
    providers: providers.map(({ id, label }) => ({ id, label })),

    /** Starts a sign-in: the address of the provider, or null for an unknown provider. */
    async start(providerId) {
      const provider = providers.find((p) => p.id === providerId);
      if (!provider) return null;
      purge();
      const state = token(24);
      const nonce = token(24);
      const verifier = token(32);
      pending.set(state, { provider: provider.id, nonce, verifier, expires: now() + PENDING_MS });
      const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
      return provider.authorizeUrl({ redirectUri, state, nonce, codeChallenge });
    },

    /**
     * The answer of the provider (the query of /auth/callback). Returns { ok: true, cookie, user }, or { ok: false, invited: false,
     * message } for a person who is not on the allow list (no user row is made), or { ok: false, message } for a failed sign-in.
     */
    async callback(params) {
      purge();
      const state = params.get('state');
      const entry = state && pending.get(state);
      if (state) pending.delete(state); // a state is used once
      if (!entry) return { ok: false, message: 'The sign-in took too long or did not start here. Try again.' };
      if (params.get('error')) return { ok: false, message: 'The provider did not sign you in. Try again.' };
      const provider = providers.find((p) => p.id === entry.provider);
      let who;
      try {
        who = identify(provider.id, await provider.exchange({ params, redirectUri, state, nonce: entry.nonce, codeVerifier: entry.verifier }));
      } catch {
        return { ok: false, message: 'The sign-in failed. Try again.' };
      }
      if (!who.email) return { ok: false, invited: false, message: 'The provider does not confirm your email address, so the board cannot check the invitation.' };
      if (!isAllowed(who.email, env)) return { ok: false, invited: false, message: `${who.email} is not invited to this board.` };
      const user = await db.upsertUser({ id: newId(), issuer: who.issuer, subject: who.subject, email: who.email, name: who.name ?? who.email });
      const id = token(32);
      await db.createSession({ hash: sha256(id), userId: user.id, expiresAt: now() + SESSION_MS, renewedAt: now() });
      return { ok: true, cookie: sessionCookie(id), user };
    },

    /**
     * The user of a request: { id, name, email, setCookie? }, or null. setCookie is a renewed cookie, to send with the answer.
     * Local mode: the user of the cookie md_dev, else `local`.
     */
    async userOf(req) {
      if (mode === 'local') {
        const dev = readCookie(req, DEV_COOKIE);
        const row = dev && dev !== LOCAL_USER && DEV_NAME.test(dev) ? await db.findUser('local', dev) : null;
        return row ?? { id: LOCAL_USER, name: 'Local', email: null };
      }
      const id = readCookie(req, SESSION_COOKIE);
      if (!id || !/^[\w-]{20,100}$/.test(id)) return null;
      const hash = sha256(id);
      const session = await db.getSession(hash);
      if (!session) return null;
      if (session.expiresAt <= now()) { await db.deleteSession(hash); return null; }
      const user = { id: session.id, name: session.name, email: session.email };
      if (now() - session.renewedAt >= RENEW_MS) {
        await db.renewSession(hash, now() + SESSION_MS, now());
        user.setCookie = sessionCookie(id);
      }
      return user;
    },

    /** Ends the session of the request. Returns the cookie that removes it. */
    async logout(req) {
      const id = readCookie(req, SESSION_COOKIE);
      if (id) await db.deleteSession(sha256(id));
      return cookie(SESSION_COOKIE, '', 0);
    },

    /** Local mode only: signs in as the test user `name` (it is made when it is missing). `local` signs out. Returns the cookie, or null for a wrong name. */
    async devLogin(name) {
      if (name === LOCAL_USER) return cookie(DEV_COOKIE, '', 0);
      if (!DEV_NAME.test(name ?? '')) return null;
      await db.upsertUser({ id: `dev_${name}`, issuer: 'local', subject: name, email: null, name });
      return cookie(DEV_COOKIE, name, SESSION_MS / 1000);
    },
    devLogout: () => cookie(DEV_COOKIE, '', 0),
  };
}
