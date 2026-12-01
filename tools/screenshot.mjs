// Render the built dashboard in the local headless Chromium and write five real captures.
//
// Run after a first `main.ts` pass has put data.js and dashboard/ under out/:
//
//   node tools/screenshot.mjs
//
// Five views are captured: the board (the cover, first by name), a protocol's detail view, a
// filtered board, the overview and the calculator. The competition's screenshot cap is four, so
// the first four are copied into screenshots/ to ship and all five stay under review/ for a human
// look. PNG captures are converted to quality-controlled JPEGs so four stay far inside the
// dossier's image budget.

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const candidates = [process.env.CHROME, join(process.env.HOME || '', '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), '/opt/meta-chromium/chrome'].filter(Boolean);
const chrome = candidates.find((p) => { try { return statSync(p).isFile(); } catch (err) { return false; } });
if (!chrome) throw new Error('no Chromium found: set CHROME to a chrome binary');
const page = `file://${join(root, 'out', 'dashboard', 'index.html')}`;
const shots = join(root, 'screenshots');
const review = join(root, 'review');
mkdirSync(shots, { recursive: true });
mkdirSync(review, { recursive: true });

const board = JSON.parse(readFileSync(join(root, 'out', 'board.json'), 'utf8'));
const rows = Array.isArray(board) ? board : board.rows;
const focused = rows.filter((r) => r.tier === 'watchlist').sort((a, b) => a.rank - b.rank)[0] || rows[0];
const topSlug = focused.slug;

// The first four ship; the calculator is the fifth review capture.
const views = [
  ['1-board', '#board', true],
  ['2-detail', '#detail/' + encodeURIComponent(topSlug), true],
  ['3-filtered', '#board?verdict=farm&tier=watchlist', true],
  ['4-overview', '#over', true],
  ['5-calculator', '#calc', false],
];

const ship = new Set(views.filter((v) => v[2]).map((v) => v[0] + '.jpg'));
for (const name of readdirSync(shots)) {
  const isImage = /\.(png|jpe?g)$/i.test(name);
  if (isImage && !ship.has(name)) unlinkSync(join(shots, name));
}

for (const [name, hash, ships] of views) {
  const png = join(review, name + '.png');
  const jpg = join(review, name + '.jpg');
  execFileSync(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--user-data-dir=' + join(tmpdir(), 'launch-radar-chrome'),
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=1440,1000',
    '--virtual-time-budget=6000',
    '--run-all-compositor-stages-before-draw',
    '--screenshot=' + png,
    page + hash,
  ], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', png, '-q:v', '4', jpg], { stdio: 'ignore' });
  const pngBytes = statSync(png).size, jpgBytes = statSync(jpg).size;
  execFileSync('rm', ['-f', png]);
  if (ships) copyFileSync(jpg, join(shots, name + '.jpg'));
  process.stdout.write(`${name}: ${pngBytes} bytes png -> ${jpgBytes} bytes jpg${ships ? ' (shipped)' : ' (review only)'}\n`);
}
