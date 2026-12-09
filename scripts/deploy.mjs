#!/usr/bin/env node
// Builds the workflow and writes it into n8n through the n8n public API, then publishes it.
//
//   npm run deploy            build + update (or create) + publish
//   npm run deploy -- --dry   build and show what would be sent
//
// Settings come from environment variables or the .env file (git-ignored); `npm run setup` writes them:
//   N8N_URL          default http://localhost:5678
//   N8N_API_KEY      n8n → Settings → n8n API → Create an API key
//   N8N_WORKFLOW_ID  the workflow to overwrite (the ID in its URL). Empty: a new workflow is created.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkflow } from './build.mjs';
import { writeLiveDashboard } from './grafana.mjs';
import { ROOT, n8nEnv, n8nApi, deployWorkflow, writeDotEnv, readDotEnv } from './n8n.mjs';

const env = n8nEnv();
const dry = process.argv.includes('--dry');

const configPath = join(ROOT, 'config.json');
if (!existsSync(configPath)) fail('No config.json. Run `npm run setup`, or copy config.example.json to config.json.');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const wf = buildWorkflow(config);
const grafana = `http://localhost:${readDotEnv().GRAFANA_PORT || '3000'}`;

if (dry) {
  console.log(env.workflowId ? `Would update workflow ${env.workflowId} at ${env.url}` : `Would create a new workflow at ${env.url}`);
  console.log(`  name: ${wf.name}, nodes: ${wf.nodes.length}`);
  process.exit(0);
}
if (!env.apiKey) fail('N8N_API_KEY is not set. Run `npm run setup`, or put the key in .env.');

try {
  const id = await deployWorkflow(n8nApi(env), wf, env.workflowId);
  if (id !== env.workflowId) writeDotEnv({ N8N_WORKFLOW_ID: id });
  console.log(`Deployed "${wf.name}" (${wf.nodes.length} nodes) to ${env.url}/workflow/${id} and published it.`);
  // the Grafana board shows only the panels that are on (Grafana reads it again within 30 s)
  writeLiveDashboard(config);
  console.log(`Dashboard: ${grafana} (only the panels that are on)`);
} catch (e) {
  fail(e.message);
}

function fail(msg) { console.error(msg); process.exit(1); }
