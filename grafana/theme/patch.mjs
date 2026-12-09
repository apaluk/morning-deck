// Gives Grafana's own interface (navigation, panels, buttons, inputs) the Morning Deck colours, light and dark, and
// the font of the cards.
// Grafana OSS has no custom themes: it builds both themes from one palette object in one bundle chunk. This script
// finds that chunk, replaces the palette and the text colours, and writes the chunk under a new name with an updated
// assets-manifest.json (the bundles are cached for a year, so the same name would keep the old colours).
// It runs in the Docker build (grafana/Dockerfile). When a Grafana update changes the code it looks for, it stops the
// build with the list of what it did not find.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The app colours (see cards.css). Grafana's palette keys on the left: *Dark* for the dark theme, *Light* for the
// light one. gray05/10/15 are the dark canvas, panel and inputs; gray90/100 the light canvas and inputs.
export const PALETTE = {
  gray05: '#0f0f0f', gray10: '#202020', gray15: '#363636', gray25: '#4d4d4d',
  gray90: '#f2f2f7', gray100: '#f2f2f7', gray80: '#d9d9e8', lightBorder1: '#d9d9e8',
  blueDarkMain: '#0073ff', blueDarkText: '#53a1ff', redDarkMain: '#dc4942', redDarkText: '#f0635c',
  greenDarkMain: '#43cd72', greenDarkText: '#43cd72', orangeDarkMain: '#ff8e1e', orangeDarkText: '#ff8e1e',
  blueLightMain: '#0073ff', blueLightText: '#0073ff', redLightMain: '#df0100', redLightText: '#c00100',
  greenLightMain: '#407e0f', greenLightText: '#407e0f', orangeLightMain: '#e86826', orangeLightText: '#b8501a',
};

export const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

// [what Grafana has, what it gets]. The text colours are set directly (Grafana derives them from a base colour with
// an opacity); the orange brand gradients (the active menu item, the panel loading bar) become the flat accent.
export const REPLACE = [
  ['this.whiteBase="204, 204, 220"', 'this.whiteBase="255, 255, 255"'],
  ['this.text={primary:`rgb(${this.whiteBase})`,secondary:`rgba(${this.whiteBase}, 0.65)`,disabled:`rgba(${this.whiteBase}, 0.61)`',
    'this.text={primary:"#ffffff",secondary:"#a6a6a6",disabled:"#797979"'],
  ['this.blackBase="36, 41, 46"', 'this.blackBase="32, 32, 32"'],
  ['this.text={primary:`rgba(${this.blackBase}, 1)`,secondary:`rgba(${this.blackBase}, 0.75)`,disabled:`rgba(${this.blackBase}, 0.65)`',
    'this.text={primary:"#202020",secondary:"#797979",disabled:"#a6a6a6"'],
  ['brandHorizontal:"linear-gradient(270deg, #F55F3E 0%, #FF8833 100%)",brandVertical:"linear-gradient(0.01deg, #F55F3E 0.01%, #FF8833 99.99%)"',
    'brandHorizontal:"linear-gradient(270deg, #53a1ff 0%, #53a1ff 100%)",brandVertical:"linear-gradient(0deg, #53a1ff 0%, #53a1ff 100%)"'],
  ['brandHorizontal:"linear-gradient(90deg, #FF8833 0%, #F53E4C 100%)",brandVertical:"linear-gradient(0.01deg, #F53E4C -31.2%, #FF8833 113.07%)"',
    'brandHorizontal:"linear-gradient(90deg, #0073ff 0%, #0073ff 100%)",brandVertical:"linear-gradient(0deg, #0073ff 0%, #0073ff 100%)"'],
  // the fonts: the system font of the device instead of Inter, the same as the cards (cards.css)
  [`l="'Inter', 'Helvetica', 'Arial', sans-serif",T="'Roboto Mono', monospace"`, `l="${FONT}",T="${MONO}"`],
];

// The chunk with the palette: `gray05:"#111217"` is the dark canvas of the default theme
export const MARKER = 'gray05:"#111217"';

// Returns { code, missing }: the patched source and the replacements it could not make
export function patchTheme(src) {
  const missing = [];
  let code = src;
  const start = code.indexOf(MARKER);
  if (start < 0) return { code, missing: [MARKER] };
  // the palette object: from its first key to its closing brace
  const open = code.lastIndexOf('{', start);
  const close = code.indexOf('}', start);
  let palette = code.slice(open, close + 1);
  for (const [key, value] of Object.entries(PALETTE)) {
    const re = new RegExp(`(\\b${key}:")#[0-9a-fA-F]{6}(")`);
    if (!re.test(palette)) missing.push(key);
    palette = palette.replace(re, `$1${value}$2`);
  }
  code = code.slice(0, open) + palette + code.slice(close + 1);
  for (const [from, to] of REPLACE) {
    if (code.split(from).length !== 2) { missing.push(from.slice(0, 60)); continue; }
    code = code.replace(from, () => to);
  }
  return { code, missing };
}

const sri = (buf) => ['sha384', 'sha512'].map((a) => a + '-' + createHash(a).update(buf).digest('base64')).join(' ');

// Patches the chunk in buildDir (public/build) and writes the new chunk and assets-manifest.json into outDir
export function patchBuild(buildDir, outDir) {
  const file = readdirSync(buildDir).find((f) => /^\d+\.[0-9a-f]+\.js$/.test(f) && readFileSync(join(buildDir, f), 'utf8').includes(MARKER));
  if (!file) throw new Error(`No Grafana chunk has ${MARKER}: the theme was not changed`);
  const { code, missing } = patchTheme(readFileSync(join(buildDir, file), 'utf8'));
  if (missing.length) throw new Error(`The Grafana theme code changed, not found:\n  ${missing.join('\n  ')}`);
  const name = file.replace(/\.[0-9a-f]+\.js$/, '.' + createHash('md5').update(code).digest('hex').slice(0, 20) + '.js');
  const manifest = readFileSync(join(buildDir, 'assets-manifest.json'), 'utf8');
  const json = JSON.parse(manifest.split(file).join(name));
  json[name] = { src: 'public/build/' + name, integrity: sri(Buffer.from(code)) };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, name), code);
  writeFileSync(join(outDir, 'assets-manifest.json'), JSON.stringify(json, null, 2));
  return { file, name };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [buildDir, outDir] = process.argv.slice(2);
  const { file, name } = patchBuild(buildDir, outDir);
  console.log(`Morning Deck colours: ${file} -> ${name}`);
}
