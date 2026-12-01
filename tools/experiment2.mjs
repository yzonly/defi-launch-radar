// Scratch launch-model harness (not shipped): held-out Brier ablations.
import { readFileSync } from 'node:fs';
import { parseSnapshot, hasTokenRecord, ageDays, finite, gaussSolve } from '../lib/model.ts';

const snap = parseSnapshot(readFileSync('../kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const all = snap.protocols;
const lg = (v) => Math.log10(Math.max(v, 1e-9));
const bandOf = (t) => Math.floor(lg(t) / 0.5);

function logitFit(rows, y, penalty) {
  const n = rows[0].length;
  const mean = new Array(n).fill(0), sd = new Array(n).fill(1);
  for (let j = 1; j < n; j++) {
    let m = 0; for (const r of rows) m += r[j]; m /= rows.length;
    let v = 0; for (const r of rows) v += (r[j] - m) ** 2;
    mean[j] = m; sd[j] = Math.sqrt(v / rows.length) || 1;
  }
  const Z = rows.map((r) => r.map((v, j) => (j === 0 ? 1 : (v - mean[j]) / sd[j])));
  let beta = new Array(n).fill(0);
  const base = y.reduce((a, b) => a + b, 0) / y.length;
  beta[0] = Math.log(base / (1 - base));
  for (let iter = 0; iter < 40; iter++) {
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const g = new Array(n).fill(0);
    for (let k = 0; k < Z.length; k++) {
      const r = Z[k];
      let s = 0; for (let j = 0; j < n; j++) s += beta[j] * r[j];
      const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, s))));
      const w = Math.max(1e-6, p * (1 - p));
      for (let i = 0; i < n; i++) {
        g[i] += r[i] * (y[k] - p);
        for (let j = i; j < n; j++) A[i][j] += w * r[i] * r[j];
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i][j] = A[j][i];
    for (let j = 1; j < n; j++) A[j][j] += penalty;
    const step = gaussSolve(A, g);
    let mx = 0; for (let j = 0; j < n; j++) { beta[j] += step[j]; mx = Math.max(mx, Math.abs(step[j])); }
    if (mx < 1e-8) break;
  }
  return { beta, mean, sd };
}
function logitPredict(fit, row) {
  let s = 0;
  for (let j = 0; j < row.length; j++) s += fit.beta[j] * (j === 0 ? 1 : (row[j] - fit.mean[j]) / fit.sd[j]);
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, s))));
}

const FEATURES = {
  lt: (p) => [lg(p.tvl_usd)],
  lt2: (p) => [lg(p.tvl_usd) ** 2],
  la: (p) => [lg(1 + (ageDays(snap.as_of, p.listed_at) ?? 365) / 365)],
  ageMissing: (p) => [p.listed_at === null ? 1 : 0],
  lc: (p) => [lg(1 + Math.max(1, p.chains.length))],
  lc2: (p) => [lg(1 + Math.max(1, p.chains.length)) ** 2],
  g: (p) => [Math.min(100, Math.max(-50, finite(p.change_7d, 0))) / 100],
  gMissing: (p) => [p.change_7d === null ? 1 : 0],
  major: (p) => [(p.chains.some((c) => ['Ethereum', 'Solana', 'Base', 'Arbitrum', 'Binance', 'Optimism', 'Polygon', 'Avalanche'].includes(c)) ? 1 : 0)],
  eth: (p) => [p.chains.includes('Ethereum') ? 1 : 0],
  recency: (p) => { const a = ageDays(snap.as_of, p.listed_at); return [a !== null && a < 365 ? 1 : 0]; },
  band: (p) => { const b = bandOf(p.tvl_usd); return [b, b * b]; },
};
const CONFIGS = {
  full: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'gMissing', 'major'],
  noMajor: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'gMissing'],
  noMiss: ['lt', 'lt2', 'la', 'lc', 'g', 'major'],
  noAge: ['lt', 'lt2', 'lc', 'g', 'gMissing', 'major'],
  noGrowth: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'major'],
  lc2: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'lc2', 'g', 'gMissing', 'major'],
  eth: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'gMissing', 'eth'],
  recency: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'gMissing', 'major', 'recency'],
  band: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'gMissing', 'major', 'band'],
  allExtra: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'lc2', 'g', 'gMissing', 'major', 'recency'],
  bandLc2: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'lc2', 'g', 'gMissing', 'major', 'band'],
  bandNoG: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'major', 'band'],
  bandOnly: ['band', 'la', 'ageMissing', 'lc', 'g', 'gMissing', 'major'],
  bandRecency: ['lt', 'lt2', 'la', 'ageMissing', 'lc', 'g', 'gMissing', 'major', 'band', 'recency'],
};

function design(p, levels, featNames, interact) {
  const cat = p.category ?? 'Other';
  const x = [1], names = ['intercept'];
  for (const n of featNames) { for (const v of FEATURES[n](p)) { x.push(v); names.push(n); } }
  for (const l of levels) { x.push(cat === l ? 1 : 0); names.push('cat:' + l); }
  if (interact) for (const l of levels) { x.push(cat === l ? lg(p.tvl_usd) : 0); names.push('catlt:' + l); }
  return { x, names };
}

function evaluate(featNames, penalty, minCat, interact, splitMode) {
  const cats = new Map();
  for (const p of all) cats.set(p.category ?? 'Other', (cats.get(p.category ?? 'Other') ?? 0) + 1);
  const levels = [...cats.entries()].filter(([, n]) => n >= minCat).map(([c]) => c).sort();
  const sorted = splitMode === 'slug' ? [...all.keys()].sort((a, b) => (all[a].slug < all[b].slug ? -1 : 1)) : [...all.keys()].sort((a, b) => {
    const ca = all[a].category ?? 'Other', cb = all[b].category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return all[a].slug < all[b].slug ? -1 : 1;
  });
  const A = [], B = [];
  sorted.forEach((i, k) => (k % 2 === 0 ? A : B).push(i));
  const s = { model: [], base: [], peer: [] };
  for (const [tr, te] of [[A, B], [B, A]]) {
    const rows = tr.map((i) => design(all[i], levels, featNames, interact).x);
    const y = tr.map((i) => (hasTokenRecord(all[i]) ? 1 : 0));
    const fit = logitFit(rows, y, penalty);
    const rate = y.reduce((a, b) => a + b, 0) / y.length;
    const trP = tr.map((i) => all[i]);
    const peerOdds = (p) => {
      const cat = p.category ?? 'Other', bd = bandOf(p.tvl_usd);
      let group = trP.filter((q) => (q.category ?? 'Other') === cat && bandOf(q.tvl_usd) === bd);
      if (group.length < 8) group = trP.filter((q) => (q.category ?? 'Other') === cat);
      if (group.length < 8) group = trP.filter((q) => bandOf(q.tvl_usd) === bd);
      if (group.length < 8) group = trP;
      return (group.filter(hasTokenRecord).length + 1) / (group.length + 2);
    };
    for (const i of te) {
      const actual = hasTokenRecord(all[i]) ? 1 : 0;
      s.model.push((logitPredict(fit, design(all[i], levels, featNames, interact).x) - actual) ** 2);
      s.base.push((rate - actual) ** 2);
      s.peer.push((peerOdds(all[i]) - actual) ** 2);
    }
  }
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  return { model: avg(s.model), base: avg(s.base), peer: avg(s.peer) };
}

console.log('config      pen minCat model  base   peer');
for (const [name, feats] of Object.entries(CONFIGS)) {
  for (const pen of [10, 20, 40]) {
    const r = evaluate(feats, pen, 12, false);
    console.log(name.padEnd(11), String(pen).padEnd(3), '12   ', r.model.toFixed(4), r.base.toFixed(4), r.peer.toFixed(4));
  }
}
console.log('--- categories / interaction / split checks');
for (const minCat of [3, 5, 8, 10, 12, 15, 20, 25]) {
  const r = evaluate(CONFIGS.full, 20, minCat, false);
  console.log('minCat', String(minCat).padEnd(3), r.model.toFixed(4));
}
for (const pen of [40, 80, 120]) {
  const r = evaluate(CONFIGS.full, pen, 5, true);
  console.log('interact pen', String(pen).padEnd(3), r.model.toFixed(4));
}
for (const mode of ['slug', 'cat']) {
  const r = evaluate(CONFIGS.full, 20, 5, false, mode);
  console.log('split', mode.padEnd(5), r.model.toFixed(4), r.base.toFixed(4), r.peer.toFixed(4));
}
