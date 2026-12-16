// Small client for the n8n public API (/api/v1) and the .env file. Used by deploy.mjs and setup.mjs.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_FILE = join(ROOT, '.env');

/** Reads KEY=value lines. Comments and blank lines are skipped; quotes around a value are removed. */
export function readDotEnv(file = ENV_FILE) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]; }));
}

/** Sets keys in the .env file. Keeps the other lines and comments; adds missing keys at the end. */
export function writeDotEnv(values, file = ENV_FILE) {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').replace(/\n$/, '').split('\n') : [];
  const left = { ...values };
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!m || !(m[1] in left)) return line;
    const v = left[m[1]];
    delete left[m[1]];
    return `${m[1]}=${v}`;
  });
  for (const [k, v] of Object.entries(left)) out.push(`${k}=${v}`);
  writeFileSync(file, out.join('\n') + '\n', { mode: 0o600 });
}

/** Settings from the environment, then .env. */
export function n8nEnv() {
  const env = { ...readDotEnv(), ...process.env };
  return {
    url: (env.N8N_URL || 'http://localhost:5678').replace(/\/$/, ''),
    apiKey: env.N8N_API_KEY || '',
    workflowId: env.N8N_WORKFLOW_ID || '',
  };
}

/** Returns an API client: api(method, path, body). Errors carry .status and .text. */
export function n8nApi({ url, apiKey }) {
  return async (method, path, body) => {
    const res = await fetch(`${url}/api/v1${path}`, {
      method,
      headers: { 'X-N8N-API-KEY': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`${method} ${path} → HTTP ${res.status}: ${text.slice(0, 500)}`), { status: res.status, text });
    return text ? JSON.parse(text) : null;
  };
}

/** All credentials (id, name, type). Secrets are never returned by n8n. */
export async function listCredentials(api) {
  const all = [];
  let cursor = '';
  do {
    const page = await api('GET', `/credentials?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    all.push(...(page.data ?? []));
    cursor = page.nextCursor ?? '';
  } while (cursor);
  return all.map(({ id, name, type }) => ({ id, name, type }));
}

export async function createCredential(api, { name, type, data }) {
  const c = await api('POST', '/credentials', { name, type, data });
  return { id: c.id, name: c.name };
}

/**
 * Writes the built workflow into n8n and publishes it.
 * With an ID: replaces the nodes of that workflow and keeps its own settings (e.g. "available in MCP").
 * Without an ID: creates a new workflow. Returns its ID.
 */
export async function deployWorkflow(api, wf, workflowId) {
  const body = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings ?? {} };
  // n8n keeps node groups by node ID. Send them, or n8n keeps the old groups, which can point to removed nodes.
  if (wf.nodeGroups) body.nodeGroups = nodeGroupsById(wf);
  let id = workflowId;
  if (id) {
    const current = await api('GET', `/workflows/${id}`);
    const settings = { ...(current.settings ?? {}), ...body.settings };
    try {
      await api('PUT', `/workflows/${id}`, { ...body, settings });
    } catch (e) {
      // Older n8n versions reject settings they do not know; retry with the template settings only.
      if (e.status !== 400 || !/settings/i.test(e.text)) throw e;
      await api('PUT', `/workflows/${id}`, body);
    }
  } else {
    id = (await api('POST', '/workflows', body)).id;
  }
  await api('POST', `/workflows/${id}/activate`);
  return id;
}


/**
 * The auth part of an HTTP Request node for a credential type. The generic types (Basic auth, a header, a query
 * parameter, a bearer token) need genericCredentialType; a service type (for example jiraSoftwareCloudApi) needs
 * predefinedCredentialType. With the wrong one, n8n sends the request without auth.
 */
export const GENERIC_AUTH = ['httpBasicAuth', 'httpHeaderAuth', 'httpQueryAuth', 'httpDigestAuth', 'httpBearerAuth', 'httpCustomAuth'];
export const authOf = (type) => (GENERIC_AUTH.includes(type)
  ? { authentication: 'genericCredentialType', genericAuthType: type }
  : { authentication: 'predefinedCredentialType', nodeCredentialType: type });
/**
 * Calls an API with an n8n credential. n8n never gives out a stored secret, so the call is made by n8n itself:
 * a temporary workflow (webhook -> HTTP Request with the credential -> Code) is created, called once and deleted.
 * `cred` is { type, ref: { id, name } } (the credential type of the HTTP node, for example jiraSoftwareCloudApi).
 * Returns the items of the answer: an array response comes as its elements, an object as [object].
 * Throws when the API answers with an error. `wait` is how long n8n may need to register the webhook (ms).
 */
export async function callWithCredential(api, n8nUrl, { type, ref, url, method = 'GET', wait = 15000 }) {
  const path = `md-probe-${randomBytes(8).toString('hex')}`;
  const wf = {
    name: `Morning Deck setup probe ${path}`,
    nodes: [
      { id: randomUUID(), name: 'Probe webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2.2, position: [0, 0], webhookId: randomUUID(),
        parameters: { httpMethod: 'GET', path, responseMode: 'lastNode', options: {} } },
      { id: randomUUID(), name: 'Probe request', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [240, 0], onError: 'continueRegularOutput',
        parameters: { method, url, ...authOf(type), options: {} },
        credentials: { [type]: { id: ref.id, name: ref.name } } },
      { id: randomUUID(), name: 'Probe result', type: 'n8n-nodes-base.code', typeVersion: 2, position: [480, 0],
        parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode:
          "const items = $input.all().map((i) => i.json);\n" +
          "const e = items.length === 1 && items[0] && items[0].error;\n" +
          "if (e) return [{ json: { ok: false, error: String((e.message ?? e) || 'request failed') + (e.description ? ': ' + e.description : '') } }];\n" +
          "return [{ json: { ok: true, items } }];" } },
    ],
    connections: {
      'Probe webhook': { main: [[{ node: 'Probe request', type: 'main', index: 0 }]] },
      'Probe request': { main: [[{ node: 'Probe result', type: 'main', index: 0 }]] },
    },
    settings: {},
  };
  const id = (await api('POST', '/workflows', wf)).id;
  try {
    await api('POST', `/workflows/${id}/activate`);
    // n8n registers the webhook a moment after the activation
    let answer = null;
    for (const start = Date.now(); Date.now() - start < wait; ) {
      const res = await fetch(`${n8nUrl}/webhook/${path}`, { signal: AbortSignal.timeout(60000) });
      if (res.status !== 404) { answer = { status: res.status, text: await res.text() }; break; }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!answer) throw new Error('n8n did not register the temporary webhook.');
    let body;
    try { body = JSON.parse(answer.text); } catch { throw new Error(`n8n answered HTTP ${answer.status} without JSON.`); }
    if (!body.ok) throw new Error(body.error ?? `n8n answered HTTP ${answer.status}.`);
    return body.items;
  } finally {
    await api('POST', `/workflows/${id}/deactivate`).catch(() => {});
    // n8n can still be busy with the deactivation: try the delete a few times. A workflow that stays is named "setup probe".
    for (let i = 0; i < 6; i++) {
      if (await api('DELETE', `/workflows/${id}`).then(() => true, () => false)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** The template's node groups (nodeNames) in the shape of the n8n API (nodeIds). */
export function nodeGroupsById(wf) {
  const ids = new Map(wf.nodes.map((n) => [n.name, n.id]));
  return wf.nodeGroups.map(({ nodeNames, ...g }) => ({ ...g, nodeIds: nodeNames.map((name) => ids.get(name)).filter(Boolean) }));
}
