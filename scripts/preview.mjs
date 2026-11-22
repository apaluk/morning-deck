#!/usr/bin/env node
// Builds dist/preview.html: the page with demo data (test/fixtures/demo-data.json), to work on the UI without n8n.
//   node scripts/preview.mjs [--config config.example.json] [--data test/fixtures/demo-data.json]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage } from './build.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : fallback; };
const config = JSON.parse(readFileSync(resolve(ROOT, arg('--config', 'config.example.json')), 'utf8'));
const data = JSON.parse(readFileSync(resolve(ROOT, arg('--data', 'test/fixtures/demo-data.json')), 'utf8'));
const html = buildPage(config)
  .replace('/*__DATA__*/null', () => JSON.stringify(data).replace(/</g, '\\u003c'))
  .replace('if (stale()) refresh();', '// preview: no refresh');
mkdirSync(join(ROOT, 'dist'), { recursive: true });
writeFileSync(join(ROOT, 'dist/preview.html'), html);
console.log('Built dist/preview.html — open it in a browser, add #prs,crash,incidents to expand all cards.');
