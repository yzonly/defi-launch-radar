// DeFi Launch Radar: a sealed snapshot in, a ranked board and a static dashboard out.
//
// Reads the snapshot (--input <file|dir>, /input by default), fits the two-term size-curve value
// model on the 95 dated priced protocols and the ridge logistic launch model on all 758 records in
// lib/model.ts, validates both held-out, ranks the 40 watchlist protocols and the 186 early
// pre-token protocols below the floor, writes board.json and the dashboard's data.js, copies
// dashboard/ and screenshots/ into the output and writes dossier.json with the vendored library.
//
// The model runs twice in memory and the two boards are compared byte for byte; that result is
// one of the integrity checks the overview prints, beside watchlist coverage, board ordering,
// the dossier's text size and the protocol accounting.
//
// Standard library only, no network, no clock, no randomness: two runs write the same bytes.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's text cap shapes the dossier's bytes; the other caps only refuse. */
const TEXT_MAX_BYTES = 65_536;
const TEXT_TARGET_BYTES = 52_000;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`launch radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const outDir = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const first = buildRadar(snapshot);
const second = buildRadar(snapshot);
const { board, radar, state } = first;
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`launch radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

const twoRunsMatch =
  JSON.stringify({ board: first.board, radar: first.radar }) === JSON.stringify({ board: second.board, radar: second.radar });
const runsCheck = radar.checks.find((c) => c.key === 'runs')!;
runsCheck.ok = twoRunsMatch;
runsCheck.value = twoRunsMatch ? 'byte-identical' : 'diverged';

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);

/** Copy one directory's regular files into `to`, skipping dot names. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    names.push(name);
  }
  return names;
}

const dashboard = copyFiles(join(here, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (dashboard.length === 0) {
  process.stderr.write('launch radar: dashboard/ is empty: the page is what the judge reads\n');
  process.exit(1);
}
if (shots.length < 3) {
  process.stderr.write(`launch radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`launch radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// data.js is not one of the dashboard's text files, so the dossier can be measured first.
const dossier = buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } });
const dossierTextBytes = Buffer.byteLength((JSON.parse(Buffer.from(dossier).toString('utf8')) as { text: string }).text, 'utf8');
const dossierCheck = radar.checks.find((c) => c.key === 'dossier')!;
dossierCheck.ok = dossierTextBytes <= TEXT_TARGET_BYTES;
dossierCheck.value = `${(dossierTextBytes / 1000).toFixed(1)} KB`;

writeFileSync(join(outDir, 'data.js'), dataScript(radar));
// The dossier is written last: the scorer rebuilds it from this output and compares bytes.
writeFileSync(join(outDir, 'dossier.json'), dossier);

const rounds = state.doc.validation
  .map((r) => `${r.round} R2 ${r.r2.toFixed(3)} (SSE ${r.r2_sse.toFixed(3)}), median |log10 err| ${r.median_abs_log_error.toFixed(3)}`)
  .join('; ');
const ev = state.doc.evidence;
const top = radar.rows[0]!;
process.stdout.write(
  `launch radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows (${radar.early_size} early, ${radar.live_size} priced comps)\n` +
    `launch radar: ${state.doc.version}, ${state.doc.n_train} dated priced protocols, ${state.doc.coeffs.length} coefficients, held-out ${rounds}\n` +
    `launch radar: typical miss walk-forward x${ev.full_wf_miss.toFixed(2)}, leave-one-out x${ev.full_loo_miss.toFixed(2)} (flat x${ev.flat_wf_miss.toFixed(2)} / x${ev.flat_loo_miss.toFixed(2)}), Brier ${ev.brier_model.toFixed(3)} vs base ${ev.brier_base.toFixed(3)} (peer share ${ev.brier_peer.toFixed(3)})\n` +
    `launch radar: same curve on all ${ev.n_priced} priced protocols x${ev.all128_loo_miss.toFixed(2)} LOO; the ${ev.n_undated} undated x${ev.undated_miss.toFixed(1)} in-sample; walk-forward covers the dated ${ev.n_dated}\n` +
    `launch radar: secondary R2 LOO ${ev.full_loo.toFixed(3)}, walk-forward ${ev.full_wf.toFixed(3)}; interval coverage ${(ev.honesty * 100).toFixed(1)}% pooled\n` +
    `launch radar: interval P10-P90 covers ${(ev.harden_round1 * 100).toFixed(1)}% / ${(ev.harden_round2 * 100).toFixed(1)}% held-out, nominal 80%, pooled ${(ev.honesty * 100).toFixed(1)}%\n` +
    `launch radar: integrity watchlist ${radar.checks[0]!.value}, runs ${runsCheck.value}, dossier ${dossierCheck.value}, accounted ${radar.checks[4]!.value}\n` +
    `launch radar: rank 1 ${top.name} ${top.implied_value_usd} USD, top farm net ${Math.max(...radar.rows.map((r) => r.net))} USD\n` +
    `launch radar: wrote board.json, data.js, dashboard/ (${dashboard.length} files), screenshots/ (${shots.length} images) and dossier.json (text ${dossierTextBytes} bytes)\n`,
);
