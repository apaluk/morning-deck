// The HTTP calls of the sync. It does what the HTTP Request node of n8n did: the credential types with the field names of
// n8n, retries, and a failed call as an item { error: { message, description } }, so the snapshot code stays the same.
import { createHash, createSign } from 'node:crypto';

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const b64url = (data) => Buffer.from(data).toString('base64url');
const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const sameOrigin = (a, b) => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };
const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };

/** An error item. The message has the form of n8n (`404 - "<body>"`), the description is the message of the service. */
function errorItem(status, text, extra) {
  const body = parse(text);
  const description = body?.errorMessages?.[0] ?? body?.error?.message ?? body?.message ?? (typeof body?.error === 'string' ? body.error : undefined);
  return { error: { message: `${status} - ${JSON.stringify(String(text ?? '').slice(0, 1000))}`, ...(description ? { description: String(description) } : {}), ...extra } };
}

/**
 * fetchImpl and tokenUrl: for the tests. timeoutMs: of one try.
 * Returns { request(options), token(data) }.
 */
export function createRequester({ fetchImpl = fetch, tokenUrl = GOOGLE_TOKEN_URL, timeoutMs = 60000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const tokens = new Map();

  // A service account signs in with a JWT that its private key signed. The access token is cached until a minute before its end.
  async function googleToken(data) {
    const scope = String(data.scopes ?? '').split(/[\s,]+/).filter(Boolean).join(' ');
    const key = createHash('sha256').update(`${data.email}|${scope}|${data.privateKey}`).digest('hex');
    const known = tokens.get(key);
    if (known && known.until > Date.now()) return known.value;
    const now = Math.floor(Date.now() / 1000);
    const head = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: data.email, scope, aud: tokenUrl, iat: now, exp: now + 3600 }))}`;
    const assertion = `${head}.${createSign('RSA-SHA256').update(head).sign(data.privateKey).toString('base64url')}`;
    const res = await fetchImpl(tokenUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    const text = await res.text();
    const body = parse(text);
    if (!res.ok || !body?.access_token) throw new Error(`Google sign-in failed: ${res.status} ${body?.error_description ?? body?.error ?? ''}`.trim());
    tokens.set(key, { value: body.access_token, until: Date.now() + (Number(body.expires_in ?? 3600) - 60) * 1000 });
    return body.access_token;
  }

  // Adds the auth of a credential { type, data } to the headers or to the address.
  async function authorize(credential, url, headers) {
    const { type, data } = credential;
    if (type === 'httpBasicAuth') headers.Authorization = basic(data.user, data.password);
    else if (type === 'httpHeaderAuth') headers[data.name] = data.value;
    else if (type === 'httpQueryAuth') { const u = new URL(url); u.searchParams.set(data.name, data.value); return u.href; }
    else if (type === 'jiraSoftwareCloudApi') headers.Authorization = basic(data.email, data.apiToken);
    else if (type === 'githubApi') {
      // The token goes only to the server of the connection
      if (data.server && !sameOrigin(url, data.server)) throw new Error('The address is not the server of this GitHub connection.');
      headers.Authorization = `Bearer ${data.accessToken}`;
    } else if (type === 'googleApi') headers.Authorization = `Bearer ${await googleToken(data)}`;
    else throw new Error(`Unknown credential type ${type}.`);
    return url;
  }

  // The secrets of a credential never go into an error text (some services echo the request).
  const scrub = (item, secrets) => {
    if (!item.error) return item;
    const clean = (s) => secrets.reduce((out, secret) => out.split(secret).join('***'), String(s));
    return { error: Object.fromEntries(Object.entries(item.error).map(([k, v]) => [k, typeof v === 'string' ? clean(v) : v])) };
  };

  async function once({ url, method, headers, body, credential, text, full }) {
    const sent = { 'User-Agent': 'morning-deck', ...headers };
    const has = (name) => Object.keys(sent).some((k) => k.toLowerCase() === name);
    let target = credential ? await authorize(credential, url, sent) : url;
    const payload = body === undefined || method === 'GET' || method === 'HEAD' ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    if (payload !== undefined && !has('content-type')) sent['Content-Type'] = 'application/json';
    let res;
    for (let hops = 0; ; hops++) {
      res = await fetchImpl(target, { method, headers: sent, body: payload, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location || hops >= 3) break;
      const next = new URL(location, target).href;
      // A redirect to another server would get the token: not followed
      if (!sameOrigin(next, target)) break;
      target = next;
    }
    const answer = await res.text();
    const json = parse(answer);
    // Azure DevOps answers a bad token with 203 and a sign-in page
    if (!res.ok || (res.status === 203 && json === undefined && !text)) return [errorItem(res.status, answer)];
    const data = text ? answer : json ?? answer;
    if (full) return [{ data: text ? answer : data, headers: Object.fromEntries(res.headers.entries()), statusCode: res.status }];
    if (text || typeof data === 'string') return [data === '' && !text ? {} : { data }];
    return Array.isArray(data) ? data : [data ?? {}];
  }

  /**
   * One call. Returns the items of the answer: a JSON array gives its elements, an object gives [object], text gives
   * [{ data }] and full gives [{ data, headers, statusCode }]. A failed call gives [{ error }], it does not throw.
   * retry: { tries, waitMs }.
   */
  async function request({ url, method = 'GET', headers = {}, body, credential, retry, text = false, full = false }) {
    const secrets = Object.entries(credential?.data ?? {}).filter(([k, v]) => ['password', 'value', 'apiToken', 'accessToken', 'privateKey'].includes(k) && String(v).length > 5).map(([, v]) => String(v));
    let items;
    for (let attempt = 1; attempt <= (retry?.tries ?? 1); attempt++) {
      if (attempt > 1) await sleep(retry.waitMs ?? 0);
      try {
        items = await once({ url, method, headers, body, credential, text, full });
      } catch (e) {
        items = [{ error: { message: e.name === 'TimeoutError' ? 'The request took too long.' : String(e.cause?.message ?? e.message) } }];
      }
      if (!items[0]?.error) break;
    }
    return items.length === 1 ? [scrub(items[0], secrets)] : items;
  }

  return { request, token: googleToken };
}
