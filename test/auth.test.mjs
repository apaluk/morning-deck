// scripts/auth.mjs with a fake provider and an in-memory database: no network, no SSO, no secret. The SQL of the users and
// the sessions runs against a throwaway Postgres (skipped without Docker).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { assertSafeMode, authConfig, createAuth, createAuthDb, identify, isAllowed, oidcProviders } from '../scripts/auth.mjs';
import { available, startDemoDb } from './board-db.mjs';
import { cookieValue, fakeAuthDb, fakeProvider, googleClaims, microsoftClaims, sha256 } from './fake-auth.mjs';

const OIDC = { AUTH_MODE: 'oidc', PUBLIC_URL: 'https://board.example', ALLOWED_EMAILS: 'ann@demo.example', ALLOWED_DOMAINS: 'team.example' };
const DAY = 86400000;

/** An auth with a fake provider (or two) and a clock that the test moves. */
function setup({ env = OIDC, providers = [fakeProvider('google')] } = {}) {
  const db = fakeAuthDb();
  const clock = { t: Date.parse('2026-12-20T08:00:00Z') };
  let n = 0;
  const auth = createAuth({ env, providers, db, now: () => clock.t, newId: () => `u_${++n}` });
  /** The whole sign-in: start, then the callback of the provider with the state that start made. */
  const signIn = async (provider = providers[0]) => {
    await auth.start(provider.id);
    const { state } = provider.started.at(-1);
    return auth.callback(new URLSearchParams({ code: 'c', state }));
  };
  const req = (cookie) => ({ headers: cookie ? { cookie } : {} });
  return { auth, db, clock, signIn, req, providers };
}

test('local mode needs a local address: a public PUBLIC_URL without sign-in refuses to start', () => {
  assert.throws(() => assertSafeMode({ PUBLIC_URL: 'https://board.example' }), /must not have a public address/);
  assert.throws(() => assertSafeMode({ AUTH_MODE: 'local', PUBLIC_URL: 'http://192.168.1.5:3000' }), /must not have a public address/);
  assert.throws(() => createAuth({ env: { PUBLIC_URL: 'https://board.example' }, providers: [], db: fakeAuthDb() }), /public address/);
  for (const env of [{}, { PUBLIC_URL: 'http://localhost:3000' }, { AUTH_MODE: 'local', PUBLIC_URL: 'http://127.0.0.1:3000' }, OIDC]) assert.doesNotThrow(() => assertSafeMode(env));
  assert.equal(authConfig({ BOARD_PORT: '4000' }).publicUrl.origin, 'http://localhost:4000', 'the default PUBLIC_URL follows the port');
  assert.throws(() => authConfig({ AUTH_MODE: 'password' }), /must be "local" or "oidc"/);
});

test('the allow list: an email or a domain, in any case; an empty list invites nobody', () => {
  const env = { ALLOWED_EMAILS: ' Ann@Demo.Example, bob@x.example ', ALLOWED_DOMAINS: '@Team.Example' };
  for (const ok of ['ann@demo.example', 'ANN@DEMO.EXAMPLE', 'bob@x.example', 'eve@team.example', 'Eve@TEAM.example']) assert.equal(isAllowed(ok, env), true, ok);
  for (const no of ['eve@demo.example', 'ann@demo.example.evil.test', 'eve@sub.team.example', 'team.example', '@team.example', '', null]) assert.equal(isAllowed(no, env), false, String(no));
  assert.equal(isAllowed('ann@demo.example', {}), false);
});

test('claims: Google needs email_verified; Microsoft needs the issuer of its tenant and xms_edov', () => {
  assert.deepEqual(identify('google', googleClaims()), { issuer: 'https://accounts.google.com', subject: 'g-1', email: 'ann@demo.example', name: 'Ann Demo' });
  assert.equal(identify('google', googleClaims({ email_verified: false })).email, null);
  assert.equal(identify('google', googleClaims({ email_verified: undefined })).email, null);
  assert.equal(identify('google', googleClaims({ email_verified: 'true' })).email, 'ann@demo.example');
  assert.equal(identify('microsoft', microsoftClaims()).email, 'bob@demo.example');
  assert.equal(identify('microsoft', microsoftClaims({ xms_edov: undefined })).email, null, 'no xms_edov: the email is not confirmed');
  assert.equal(identify('microsoft', microsoftClaims({ xms_edov: false })).email, null);
  assert.throws(() => identify('microsoft', microsoftClaims({ tid: 't-2' })), /not from the tenant/, 'the issuer is another tenant than the tid');
  assert.throws(() => identify('microsoft', microsoftClaims({ iss: 'https://login.microsoftonline.com/common/v2.0' })), /not from the tenant/);
  assert.throws(() => identify('microsoft', microsoftClaims({ tid: undefined })), /not from the tenant/);
  assert.throws(() => identify('microsoft', microsoftClaims({ sub: undefined })), /no user/);
  assert.throws(() => identify('github', googleClaims()), /Unknown/);
});

test('sign-in: an invited person gets a user and a session; the user id is random and the cookie has the flags', async () => {
  const { auth, db, signIn, req } = setup();
  const result = await signIn();
  assert.equal(result.ok, true);
  assert.deepEqual(result.user, { id: 'u_1', name: 'Ann Demo', email: 'ann@demo.example' });
  assert.deepEqual(db.users.map((u) => [u.id, u.issuer, u.subject]), [['u_1', 'https://accounts.google.com', 'g-1']]);
  // the cookie: HttpOnly, SameSite=Lax, Path=/, 30 days, Secure (PUBLIC_URL is https)
  assert.match(result.cookie, /^md_session=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000; Secure$/);
  const plain = await setup({ env: { ...OIDC, PUBLIC_URL: 'http://localhost:3000' } }).signIn();
  assert.doesNotMatch(plain.cookie, /Secure/, 'no Secure on http');
  // the table has only the hash of the cookie
  const id = cookieValue(result.cookie, 'md_session');
  assert.deepEqual([...db.sessions.keys()], [sha256(id)]);
  assert.ok(!JSON.stringify([...db.sessions]).includes(id));
  assert.deepEqual(await auth.userOf(req(`other=1; md_session=${id}`)), { id: 'u_1', name: 'Ann Demo', email: 'ann@demo.example' });
  assert.equal(await auth.userOf(req()), null);
  assert.equal(await auth.userOf(req('md_session=nope')), null);
  assert.equal(await auth.userOf(req(`md_session=${'a'.repeat(43)}`)), null, 'an id that is not in the table');
});

test('the allow list decides at each sign-in, on the verified email; a refused person has no user row and no session', async () => {
  const google = fakeProvider('google');
  const { db, signIn } = setup({ providers: [google] });
  // not invited
  google.claims = googleClaims({ sub: 'g-9', email: 'eve@elsewhere.example' });
  const refused = await signIn();
  assert.deepEqual([refused.ok, refused.invited], [false, false]);
  assert.match(refused.message, /eve@elsewhere\.example is not invited/);
  // an unverified email of an invited address
  google.claims = googleClaims({ sub: 'g-8', email_verified: false });
  assert.equal((await signIn()).invited, false);
  assert.deepEqual([db.users.length, db.sessions.size], [0, 0], 'no user row and no session');
  // a domain on the list, in other case
  google.claims = googleClaims({ sub: 'g-7', email: 'Eve@TEAM.example' });
  assert.equal((await signIn()).ok, true);
  // an address that left the list is refused at the next sign-in, and the old user row stays but gets no session
  const { db: db2, signIn: again, auth: auth2 } = setup({ env: { ...OIDC, ALLOWED_EMAILS: '', ALLOWED_DOMAINS: '' }, providers: [google] });
  google.claims = googleClaims();
  assert.equal((await again()).ok, false);
  assert.equal(db2.users.length, 0);
  assert.equal(await auth2.userOf({ headers: {} }), null);
});

test('a user is found by (issuer, subject), never by email', async () => {
  const google = fakeProvider('google');
  const { db, signIn } = setup({ env: { ...OIDC, ALLOWED_DOMAINS: 'demo.example,new.example' }, providers: [google] });
  const first = await signIn();
  // the same person with a new email: the same user, the email is updated
  google.claims = googleClaims({ email: 'ann@new.example' });
  const second = await signIn();
  assert.equal(second.user.id, first.user.id);
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0].email, 'ann@new.example');
  // another person (another subject) with the old email: another user
  google.claims = googleClaims({ sub: 'g-2', email: 'ann@demo.example' });
  const third = await signIn();
  assert.notEqual(third.user.id, first.user.id);
  assert.equal(db.users.length, 2);
  // the same subject at another issuer is another user too
  const ms = fakeProvider('microsoft', microsoftClaims({ sub: 'g-1', email: 'bob@demo.example' }));
  const both = setup({ env: { ...OIDC, ALLOWED_DOMAINS: 'demo.example' }, providers: [google, ms] });
  google.claims = googleClaims();
  const a = await both.signIn(google);
  const b = await both.signIn(ms);
  assert.notEqual(a.user.id, b.user.id);
});

test('state, nonce and PKCE: the state is used once and for 10 minutes; the provider gets the nonce and the verifier of its own start', async () => {
  const google = fakeProvider('google');
  const { auth, clock } = setup({ providers: [google] });
  assert.equal(await auth.start('nope'), null);
  const url = await auth.start('google');
  assert.match(url, /^https:\/\/idp\.test\/google\/authorize\?state=/);
  const { state, nonce, codeChallenge, redirectUri } = google.started[0];
  assert.equal(redirectUri, 'https://board.example/auth/callback');
  assert.ok(state.length >= 32 && nonce.length >= 32 && state !== nonce);
  assert.equal((await auth.callback(new URLSearchParams({ code: 'c', state: 'unknown' }))).ok, false, 'an unknown state');
  assert.equal((await auth.callback(new URLSearchParams({ code: 'c' }))).ok, false, 'no state');
  const ok = await auth.callback(new URLSearchParams({ code: 'c', state }));
  assert.equal(ok.ok, true);
  // the code exchange got the nonce and the verifier whose SHA-256 is the challenge of the start
  assert.deepEqual([google.exchanged[0].state, google.exchanged[0].nonce], [state, nonce]);
  assert.equal(createHash('sha256').update(google.exchanged[0].codeVerifier).digest('base64url'), codeChallenge);
  assert.equal((await auth.callback(new URLSearchParams({ code: 'c', state }))).ok, false, 'a state is used once');
  // 10 minutes
  await auth.start('google');
  clock.t += 10 * 60000 + 1;
  assert.equal((await auth.callback(new URLSearchParams({ code: 'c', state: google.started[1].state }))).ok, false, 'an old state');
  // a provider that refuses, or an exchange that fails, is a failed sign-in and no user
  await auth.start('google');
  assert.equal((await auth.callback(new URLSearchParams({ error: 'access_denied', state: google.started[2].state }))).ok, false);
  await auth.start('google');
  google.fail = true;
  const failed = await auth.callback(new URLSearchParams({ code: 'bad', state: google.started[3].state }));
  assert.deepEqual([failed.ok, failed.invited], [false, undefined], 'a failure is not the "not invited" page');
  // Microsoft: a token of another tenant than its tid is a failed sign-in
  const ms = fakeProvider('microsoft', microsoftClaims({ tid: 't-2' }));
  const other = setup({ env: { ...OIDC, ALLOWED_DOMAINS: 'demo.example' }, providers: [ms] });
  assert.equal((await other.signIn()).ok, false);
  assert.equal(other.db.users.length, 0);
});

test('sessions: 30 days, renewed once a day, an expired one is a 401 and is deleted, logout deletes it', async () => {
  const { auth, db, clock, signIn, req } = setup();
  const { cookie } = await signIn();
  const id = cookieValue(cookie, 'md_session');
  const withCookie = req(`md_session=${id}`);
  const expires = () => [...db.sessions.values()][0].expiresAt;
  assert.equal(expires(), clock.t + 30 * DAY);
  // within a day: no new cookie
  clock.t += DAY - 1000;
  const same = await auth.userOf(withCookie);
  assert.equal(same.setCookie, undefined);
  // after a day: the end moves, and the answer carries a new cookie (the same id)
  clock.t += 2000;
  const renewed = await auth.userOf(withCookie);
  assert.match(renewed.setCookie, new RegExp(`^md_session=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000; Secure$`));
  assert.equal(expires(), clock.t + 30 * DAY);
  assert.equal((await auth.userOf(withCookie)).setCookie, undefined, 'at most once a day');
  // expired
  clock.t = expires() + 1;
  assert.equal(await auth.userOf(withCookie), null);
  assert.equal(db.sessions.size, 0, 'the expired session is deleted');
  // logout
  const again = await signIn();
  const id2 = cookieValue(again.cookie, 'md_session');
  assert.equal(db.sessions.size, 1);
  const cleared = await auth.logout(req(`md_session=${id2}`));
  assert.match(cleared, /^md_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0/);
  assert.equal(db.sessions.size, 0);
  assert.equal(await auth.userOf(req(`md_session=${id2}`)), null);
  assert.equal(db.users.length, 1, 'the user stays');
});

test('local mode: the user is `local`, or the test user of the cookie md_dev; /auth/dev makes the test user', async () => {
  const { auth, db, req } = setup({ env: {}, providers: [] });
  assert.equal(auth.mode, 'local');
  assert.deepEqual(await auth.userOf(req()), { id: 'local', name: 'Local', email: null });
  assert.deepEqual(await auth.userOf(req('md_dev=demo2')), { id: 'local', name: 'Local', email: null }, 'a user that does not exist is not a user');
  const cookie = await auth.devLogin('demo2');
  assert.match(cookie, /^md_dev=demo2; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  assert.deepEqual(db.users.map((u) => [u.issuer, u.subject, u.name, u.email]), [['local', 'demo2', 'demo2', null]]);
  assert.equal((await auth.userOf(req('md_dev=demo2'))).name, 'demo2');
  await auth.devLogin('demo2');
  assert.equal(db.users.length, 1, 'a second login makes no second user');
  assert.equal((await auth.userOf(req('md_session=whatever; md_dev=demo2'))).id, db.users[0].id);
  assert.match(await auth.devLogin('local'), /^md_dev=; .*Max-Age=0/, 'local removes the cookie');
  assert.equal(await auth.devLogin('Bad Name!'), null);
  assert.equal(await auth.devLogin('x'.repeat(33)), null);
  assert.deepEqual(await auth.userOf(req('md_dev=local')), { id: 'local', name: 'Local', email: null });
  // OIDC mode ignores md_dev
  const oidc = setup();
  oidc.db.users.push({ id: 'dev_x', issuer: 'local', subject: 'x', email: null, name: 'x' });
  assert.equal(await oidc.auth.userOf(oidc.req('md_dev=x')), null);
});

test('oidcProviders: only the providers with a client id; the library loads at the first use; the Microsoft common endpoint', async () => {
  let loads = 0;
  const calls = [];
  const lib = {
    discovery: async (url, id, secret) => { calls.push(['discovery', url.href, id, secret]); return { id }; },
    buildAuthorizationUrl: (cfg, params) => { calls.push(['url', cfg.id, Object.fromEntries(Object.entries(params))]); return new URL('https://idp.test/authorize'); },
    authorizationCodeGrant: async (cfg, current, checks) => { calls.push(['grant', current.href, checks]); return { claims: () => microsoftClaims() }; },
  };
  const load = async () => { loads += 1; return lib; };
  assert.deepEqual(oidcProviders({}, load), []);
  const providers = oidcProviders({ OIDC_MICROSOFT_CLIENT_ID: 'ms-id', OIDC_MICROSOFT_CLIENT_SECRET: 'ms-secret', OIDC_GOOGLE_CLIENT_ID: '' }, load);
  assert.deepEqual(providers.map((p) => [p.id, p.label]), [['microsoft', 'Microsoft']]);
  assert.equal(loads, 0);
  const url = await providers[0].authorizeUrl({ redirectUri: 'https://board.example/auth/callback', state: 's', nonce: 'n', codeChallenge: 'c' });
  assert.equal(url, 'https://idp.test/authorize');
  assert.deepEqual(calls[0], ['discovery', 'https://login.microsoftonline.com/common/v2.0', 'ms-id', 'ms-secret']);
  assert.deepEqual(calls[1][2], { redirect_uri: 'https://board.example/auth/callback', scope: 'openid profile email', state: 's', nonce: 'n', code_challenge: 'c', code_challenge_method: 'S256' });
  const claims = await providers[0].exchange({ params: new URLSearchParams({ code: 'x', state: 's' }), redirectUri: 'https://board.example/auth/callback', state: 's', nonce: 'n', codeVerifier: 'v' });
  assert.equal(claims.tid, 't-1');
  assert.deepEqual(calls[2], ['grant', 'https://board.example/auth/callback?code=x&state=s', { pkceCodeVerifier: 'v', expectedState: 's', expectedNonce: 'n', idTokenExpected: true }]);
  assert.equal(calls.filter((c) => c[0] === 'discovery').length, 1, 'the discovery is made once');
});

let db;
after(() => db?.stop?.());

test('createAuthDb against Postgres (the role board_rw): one user for each (issuer, subject), sessions by hash, deleted with the user', { skip: !available && 'Docker is not available' }, async (t) => {
  db = await startDemoDb();
  if (!db.port) return t.skip(db.why);
  const sql = postgres({ host: '127.0.0.1', port: db.port, user: 'board_rw', password: 'rw-test', database: 'morning_deck', onnotice: () => {} });
  after(() => sql.end());
  const store = createAuthDb(sql);
  const a = await store.upsertUser({ id: 'u_a', issuer: 'https://accounts.google.com', subject: 'g-1', email: 'a@demo.example', name: 'A' });
  assert.deepEqual(a, { id: 'u_a', name: 'A', email: 'a@demo.example' });
  const again = await store.upsertUser({ id: 'u_other', issuer: 'https://accounts.google.com', subject: 'g-1', email: 'a2@demo.example', name: 'A2' });
  assert.deepEqual(again, { id: 'u_a', name: 'A2', email: 'a2@demo.example' }, 'the same (issuer, subject): the same id, the new email');
  assert.deepEqual(await store.findUser('https://accounts.google.com', 'g-1'), again);
  assert.equal(await store.findUser('https://accounts.google.com', 'nope'), null);
  const soon = Date.now() + 60000;
  await store.createSession({ hash: 'h1', userId: 'u_a', expiresAt: soon });
  const session = await store.getSession('h1');
  assert.deepEqual([session.id, session.name, session.expiresAt], ['u_a', 'A2', soon]);
  await store.renewSession('h1', soon + 1000, soon - 5000);
  assert.deepEqual([(await store.getSession('h1')).expiresAt, (await store.getSession('h1')).renewedAt], [soon + 1000, soon - 5000]);
  await store.createSession({ hash: 'old', userId: 'u_a', expiresAt: Date.now() - 1000 });
  await store.createSession({ hash: 'h2', userId: 'u_a', expiresAt: soon });
  assert.equal(await store.getSession('old'), null, 'createSession removes the expired sessions');
  await store.deleteSession('h2');
  assert.equal(await store.getSession('h2'), null);
  await db.sql("DELETE FROM app_user WHERE id = 'u_a'");
  assert.equal(await store.getSession('h1'), null, 'the sessions go with the user');
});
