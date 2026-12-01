// Render the built dashboard in the local headless Chromium and write three real captures.
//
// Run after a first `main.ts` pass has put data.js and dashboard/ under out/:
//
//   node tools/screenshot.mjs
//
// The three views are the board (the cover, first by name), a protocol's detail view and a
// filtered board. PNG captures are converted to quality-controlled JPEGs so three of them stay
// far inside the dossier's image budget.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const candidates = [process.env.CHROME, join(process.env.HOME || '', '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), '/opt/meta-chromium/chrome'].filter(Boolean);
const chrome = candidates.find((p) => { try { return statSync(p).isFile(); } catch (err) { return false; } });
if (!chrome) throw new Error('no Chromium found: set CHROME to a chrome binary');
const page = `file://${join(root, 'out', 'dashboard', 'index.html')}`;
const shots = join(root, 'screenshots');
mkdirSync(shots, { recursive: true });

const board = JSON.parse(readFileSync(join(root, 'out', 'board.json'), 'utf8'));
const rows = Array.isArray(board) ? board : board.rows;
const focused = rows.filter((r) => r.tier === 'watchlist').sort((a, b) => a.rank - b.rank)[0] || rows[0];
const topSlug = focused.slug;

const views = [
  ['1-board', '#board'],
  ['2-detail', '#detail/' + encodeURIComponent(topSlug)],
  ['3-filtered', '#board?verdict=farm&tier=watchlist'],
];

for (const [name, hash] of views) {
  const png = join(shots, name + '.png');
  const jpg = join(shots, name + '.jpg');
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
  process.stdout.write(`${name}: ${pngBytes} bytes png -> ${jpgBytes} bytes jpg\n`);
}
