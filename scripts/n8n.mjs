// Small client for the n8n public API (/api/v1) and the .env file. Used by deploy.mjs and setup.mjs.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** The template's node groups (nodeNames) in the shape of the n8n API (nodeIds). */
export function nodeGroupsById(wf) {
  const ids = new Map(wf.nodes.map((n) => [n.name, n.id]));
  return wf.nodeGroups.map(({ nodeNames, ...g }) => ({ ...g, nodeIds: nodeNames.map((name) => ids.get(name)).filter(Boolean) }));
}
