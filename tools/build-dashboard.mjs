// Build the shipped dashboard from the readable sources in src/.
//
// The dossier's text holds the dashboard's files whole under a 65,536-byte cap, so the page is
// shipped minified: Bun minifies the JavaScript, and a small deterministic pass strips CSS and
// HTML whitespace. Run from the repository root:
//
//   node tools/build-dashboard.mjs
//
// The authored copies live in src/; dashboard/ is generated and committed.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const src = join(root, 'src');
const out = join(root, 'dashboard');
mkdirSync(out, { recursive: true });

function minifyCss(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function minifyHtml(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const tmp = join(tmpdir(), `launch-radar-app-${process.pid}.js`);
execFileSync('bun', ['build', join(src, 'app.js'), '--minify', '--outfile', tmp], { stdio: 'ignore' });
const js = readFileSync(tmp, 'utf8').trim();
execFileSync(process.execPath, ['--check', tmp], { stdio: 'ignore' });

const css = minifyCss(readFileSync(join(src, 'app.css'), 'utf8'));
const html = minifyHtml(readFileSync(join(src, 'index.html'), 'utf8'));
writeFileSync(join(out, 'app.js'), js + '\n');
writeFileSync(join(out, 'app.css'), css + '\n');
writeFileSync(join(out, 'index.html'), html + '\n');

let total = 0;
for (const name of ['index.html', 'app.css', 'app.js']) {
  const size = statSync(join(out, name)).size;
  total += size;
  process.stdout.write(`dashboard/${name} ${size} bytes\n`);
}
process.stdout.write(`dashboard source total ${total} bytes (cap 65536, target under 52000)\n`);
