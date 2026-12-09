// Runs an n8n Code node source outside n8n, with a small fake of the n8n globals it uses.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const exampleConfig = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));

const wrap = (items) => items.map((json) => ({ json }));

/**
 * Runs a Code node in "Run once for all items" mode.
 * @param file   source path relative to the repo root
 * @param input  array of input JSON objects ($input)
 * @param nodes  { 'Node name': [json, ...] } outputs of earlier nodes ($('Node name'))
 * @param config config object injected as __CONFIG__
 * @param staticData the workflow static data before the run
 * @returns { output: json[], staticData }
 */
export function runAll(file, { input = [], nodes = {}, config = exampleConfig, now, staticData = {} } = {}) {
  const $ = (name) => {
    if (!(name in nodes)) throw new Error(`node "${name}" not provided`);
    const items = wrap(nodes[name]);
    return { all: () => items, first: () => items[0], itemMatching: (i) => items[i], isExecuted: true };
  };
  const inputItems = wrap(input);
  const out = run(file, config, {
    $,
    $input: { all: () => inputItems, first: () => inputItems[0] },
    $json: input[0],
    $getWorkflowStaticData: () => staticData,
  }, now);
  return plain({ output: out.map((i) => i.json), staticData });
}

/**
 * Runs a Code node in "Run once for each item" mode for one item.
 * @param json  the current item ($json)
 * @param items { 'Node name': json } the paired item of earlier nodes ($('Node name').item)
 */
export function runEach(file, { json, items = {}, config = exampleConfig, now } = {}) {
  const $ = (name) => {
    if (!(name in items)) throw new Error(`node "${name}" not provided`);
    return { item: { json: items[name] } };
  };
  return plain(run(file, config, { $, $json: json }, now).json);
}

// Objects made inside the sandbox have other prototypes; copy them out as plain data.
const plain = (v) => JSON.parse(JSON.stringify(v));

function run(file, config, globals, now) {
  const source = readFileSync(join(ROOT, file), 'utf8').replace('__CONFIG__', () => JSON.stringify(config));
  const RealDate = Date;
  const FixedDate = now === undefined ? RealDate : class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return new RealDate(now).getTime(); }
  };
  return vm.runInNewContext(`(function(){\n${source}\n})()`, { ...globals, Date: FixedDate, encodeURIComponent, Set, Infinity });
}
