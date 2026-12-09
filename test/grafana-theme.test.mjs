import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FONT, MONO, PALETTE, patchBuild, patchTheme } from '../grafana/theme/patch.mjs';

// A made-up chunk with the shape of Grafana's theme code: the palette object, the dark and light colour classes
const keys = Object.keys(PALETTE).filter((k) => k !== 'gray05').map((k) => `${k}:"#123456"`).join(',');
const chunk = `x=1;const s={white:"#ffffff",black:"#000000",gray05:"#111217",${keys}};class o{constructor(){this.mode="dark",`
  + 'this.whiteBase="204, 204, 220",this.text={primary:`rgb(${this.whiteBase})`,secondary:`rgba(${this.whiteBase}, 0.65)`,disabled:`rgba(${this.whiteBase}, 0.61)`,link:s.blueDarkText},'
  + 'this.gradients={brandHorizontal:"linear-gradient(270deg, #F55F3E 0%, #FF8833 100%)",brandVertical:"linear-gradient(0.01deg, #F55F3E 0.01%, #FF8833 99.99%)"}}}'
  + 'class M{constructor(){this.mode="light",this.blackBase="36, 41, 46",this.text={primary:`rgba(${this.blackBase}, 1)`,secondary:`rgba(${this.blackBase}, 0.75)`,disabled:`rgba(${this.blackBase}, 0.65)`,link:1},'
  + 'this.gradients={brandHorizontal:"linear-gradient(90deg, #FF8833 0%, #F53E4C 100%)",brandVertical:"linear-gradient(0.01deg, #F53E4C -31.2%, #FF8833 113.07%)"}}};const other={gray10:"#999999"};'
  + `const l="'Inter', 'Helvetica', 'Arial', sans-serif",T="'Roboto Mono', monospace";`;

test('the Grafana theme gets the app colours, light and dark', () => {
  const { code, missing } = patchTheme(chunk);
  assert.deepEqual(missing, []);
  for (const [k, v] of Object.entries(PALETTE)) assert.ok(code.includes(`${k}:"${v}"`), k);
  assert.match(code, /this\.text=\{primary:"#ffffff",secondary:"#a6a6a6",disabled:"#797979"/);
  assert.match(code, /this\.text=\{primary:"#202020",secondary:"#797979",disabled:"#a6a6a6"/);
  assert.doesNotMatch(code, /#FF8833|#F55F3E|#F53E4C/, 'no orange brand gradient');
  assert.ok(code.includes('const other={gray10:"#999999"}'), 'only the palette object changes');
  // the system font, as in the cards, no Inter
  assert.ok(code.includes(`l="${FONT}",T="${MONO}"`));
  assert.doesNotMatch(code, /Inter/);
  assert.ok(readFileSync(new URL('../grafana/cards/cards.css', import.meta.url), 'utf8').includes(`font-family: ${FONT};`), 'the cards use the same font');
  // the colours are the app tokens: lowercase 6-digit hex
  for (const v of Object.values(PALETTE)) assert.match(v, /^#[0-9a-f]{6}$/);
});

test('a Grafana update that changes the theme code is reported, not half patched', () => {
  assert.deepEqual(patchTheme('no theme here').missing, ['gray05:"#111217"']);
  const { missing } = patchTheme(chunk.replace('this.blackBase="36, 41, 46"', 'this.blackBase="1, 2, 3"').replace('greenDarkMain:"#123456",', ''));
  assert.ok(missing.includes('greenDarkMain'));
  assert.ok(missing.some((m) => m.startsWith('this.blackBase="36, 41, 46"')));
});

test('the patched chunk gets a new name in the asset manifest, so browsers load it', () => {
  const build = mkdtempSync(join(tmpdir(), 'mdk-build-'));
  const out = join(build, 'out');
  writeFileSync(join(build, '5923.aaaaaaaaaaaaaaaaaaaa.js'), chunk);
  writeFileSync(join(build, '1.bbbbbbbbbbbbbbbbbbbb.js'), 'other');
  writeFileSync(join(build, 'assets-manifest.json'), JSON.stringify({
    '5923.aaaaaaaaaaaaaaaaaaaa.js': { src: 'public/build/5923.aaaaaaaaaaaaaaaaaaaa.js', integrity: 'sha384-old' },
    entrypoints: { app: { assets: { js: ['public/build/1.bbbbbbbbbbbbbbbbbbbb.js', 'public/build/5923.aaaaaaaaaaaaaaaaaaaa.js'] } } },
  }));
  const { name } = patchBuild(build, out);
  assert.match(name, /^5923\.[0-9a-f]{20}\.js$/);
  assert.notEqual(name, '5923.aaaaaaaaaaaaaaaaaaaa.js');
  assert.deepEqual(readdirSync(out).sort(), [name, 'assets-manifest.json'].sort());
  const m = JSON.parse(readFileSync(join(out, 'assets-manifest.json'), 'utf8'));
  assert.deepEqual(m.entrypoints.app.assets.js, ['public/build/1.bbbbbbbbbbbbbbbbbbbb.js', 'public/build/' + name]);
  assert.match(m[name].integrity, /^sha384-\S+ sha512-\S+$/);
  assert.equal(m['5923.aaaaaaaaaaaaaaaaaaaa.js'], undefined);
});
