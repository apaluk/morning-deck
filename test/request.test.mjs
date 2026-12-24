// The HTTP calls of the sync (scripts/sync/request.mjs) and the tokens of the users (scripts/secrets.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createRequester } from '../scripts/sync/request.mjs';
import { decrypt, encrypt, keyId } from '../scripts/secrets.mjs';
import { fakeService } from './fake-http.mjs';

const KEY = randomBytes(32).toString('hex');

test('secrets: a value comes back with the same key only; a changed value is refused', () => {
  const row = encrypt({ user: 'pat', password: 'demo-token' }, KEY);
  assert.ok(!row.secret.includes('demo-token'));
  assert.equal(row.keyId, keyId(KEY));
  assert.deepEqual(decrypt({ secret: row.secret, key_id: row.keyId }, KEY), { user: 'pat', password: 'demo-token' });
  assert.notDeepEqual(encrypt('x', KEY).secret, encrypt('x', KEY).secret, 'a new iv each time');
  const other = randomBytes(32).toString('hex');
  assert.throws(() => decrypt(row, other), /another CREDENTIAL_KEY/);
  assert.throws(() => decrypt({ secret: row.secret }, other));
  const changed = Buffer.from(row.secret);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => decrypt({ ...row, secret: changed }, KEY));
  assert.throws(() => encrypt('x', 'short'), /64 hex/);
});

test('credential types: each one signs the request as n8n did', async () => {
  const { fetchImpl, requests } = await fakeService(() => ({ ok: true }));
  const { request } = createRequester({ fetchImpl });
  const call = (type, data) => request({ url: 'https://api.demo.example/x?a=1', credential: { type, data } });
  await call('httpBasicAuth', { user: 'pat', password: 'p1' });
  await call('jiraSoftwareCloudApi', { email: 'demo@demo.example', apiToken: 'p2' });
  await call('githubApi', { server: 'https://api.demo.example', accessToken: 'p3' });
  await call('httpHeaderAuth', { name: 'X-Key', value: 'p4' });
  await call('httpQueryAuth', { name: 'sig', value: 'p5' });
  assert.deepEqual(requests.slice(0, 3).map((r) => r.headers.authorization),
    [`Basic ${Buffer.from('pat:p1').toString('base64')}`, `Basic ${Buffer.from('demo@demo.example:p2').toString('base64')}`, 'Bearer p3']);
  assert.equal(requests[3].headers['x-key'], 'p4');
  assert.equal(requests[4].url, 'https://api.demo.example/x?a=1&sig=p5');
  const [other] = await call('githubApi', { server: 'https://git.demo.example', accessToken: 'p3' });
  assert.match(other.error.message, /not the server/, 'a GitHub token goes to its own server only');
  assert.equal(requests.length, 5);
});

test('answers: arrays and objects are items, errors are items, no secret in an error text', async () => {
  let tries = 0;
  const { fetchImpl, requests } = await fakeService(({ url }) => {
    if (url.endsWith('/list')) return { body: [{ a: 1 }, { a: 2 }] };
    if (url.endsWith('/echo')) return { status: 401, body: { message: 'bad token supersecret-token' } };
    if (url.endsWith('/login')) return { status: 203, body: '<html>sign in</html>' };
    if (url.endsWith('/away')) return { status: 302, headers: { location: 'https://other.demo.example/x' }, body: '' };
    if (url.endsWith('/flaky')) return ++tries < 3 ? { status: 500, body: 'no' } : { fine: true };
    return { x: 1 };
  });
  const { request } = createRequester({ fetchImpl, sleep: async () => {} });
  const at = (path, more) => request({ url: `https://api.demo.example/${path}`, ...more });
  assert.deepEqual(await at('list'), [{ a: 1 }, { a: 2 }]);
  const [echo] = await at('echo', { credential: { type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'supersecret-token' } } });
  assert.match(echo.error.message, /^401 - /);
  assert.equal(echo.error.description, 'bad token ***');
  assert.ok(!JSON.stringify(echo).includes('supersecret'));
  assert.match((await at('login'))[0].error.message, /^203 - /, 'Azure DevOps answers a bad token with a sign-in page');
  assert.match((await at('away'))[0].error.message, /^302 - /, 'no redirect to another server');
  assert.deepEqual(await at('flaky', { retry: { tries: 3, waitMs: 5000 } }), [{ fine: true }]);
  assert.equal(tries, 3);
  const full = await at('full', { full: true, text: true });
  assert.equal(full[0].statusCode, 200);
  assert.equal(full[0].data, '{"x":1}');
  await at('get', { body: {} });
  assert.equal(requests.at(-1).body, '', 'a GET has no body');
});

test('Google: a service account signs in with a JWT and the access token is cached', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const { fetchImpl, requests } = await fakeService(({ url }) => (url.startsWith('https://oauth2.demo.example/') ? { access_token: 'access-1', expires_in: 3600 } : { ok: true }));
  const tokenUrl = 'https://oauth2.demo.example/token';
  const { request } = createRequester({ fetchImpl, tokenUrl });
  const credential = { type: 'googleApi', data: { email: 'sa@demo.iam.example.com', privateKey, scopes: 'https://www.googleapis.com/auth/cloud-platform' } };
  await request({ url: 'https://api.demo.example/a', credential });
  await request({ url: 'https://api.demo.example/b', credential });
  assert.equal(requests.length, 3, 'one sign-in for two calls');
  const form = new URLSearchParams(requests[0].body);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [head, claims, signature] = form.get('assertion').split('.');
  const read = (part) => JSON.parse(Buffer.from(part, 'base64url'));
  assert.equal(read(head).alg, 'RS256');
  assert.deepEqual([read(claims).iss, read(claims).aud, read(claims).scope], ['sa@demo.iam.example.com', tokenUrl, 'https://www.googleapis.com/auth/cloud-platform']);
  assert.ok(createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, Buffer.from(signature, 'base64url')));
  assert.equal(requests[2].headers.authorization, 'Bearer access-1');
});
