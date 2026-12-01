// Scratch final-candidate validation (not shipped): 2-fold, LOO, walk-forward, intervals.
import { readFileSync } from 'node:fs';
import { parseSnapshot, isPriced, response, ridgeFit, r2, r2sse, median, quantile } from '../lib/model.ts';

const snap = parseSnapshot(readFileSync('../kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const sample = snap.protocols.filter(isPriced);
const y = sample.map(response);
const lg = (v) => Math.log10(Math.max(v, 1e-9));
const perch = (p) => lg(p.tvl_usd) - lg(1 + Math.max(1, p.chains.length));
const ageDays = (p) => { if (p.listed_at === null) return 365; return Math.max(0, Math.floor((Date.parse(snap.as_of + 'T00:00:00Z') - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000)); };
const FAMILY = {
  Dexs: 'Trading', Derivatives: 'Trading', 'Basis Trading': 'Trading', 'Leveraged Farming': 'Trading',
  Lending: 'Lending', CDP: 'Lending',
  'Liquid Staking': 'Staking', 'Liquid Restaking': 'Staking', Restaking: 'Staking', 'Staking Pool': 'Staking',
  Bridge: 'Bridge', 'Canonical Bridge': 'Bridge', 'Cross Chain Bridge': 'Bridge',
  Yield: 'Yield', 'Yield Aggregator': 'Yield',
  RWA: 'RWA', Indexes: 'RWA',
  'Risk Curators': 'Asset Mgmt', 'Onchain Capital Allocator': 'Asset Mgmt', 'Liquidity Manager': 'Asset Mgmt',
  CEX: 'CEX',
};
const fams = ['Trading', 'Lending', 'Staking', 'Bridge', 'Yield', 'RWA', 'Asset Mgmt', 'CEX', 'Other'];
const fam = (p) => FAMILY[p.category ?? ''] ?? 'Other';
function build(p, mode) {
  const age = ageDays(p);
  const g = Math.min(100, Math.max(-50, p.change_7d ?? 0)) / 100;
  const ch = Math.max(1, p.chains.length);
  const lt = lg(p.tvl_usd), la = lg(1 + age / 365), lc = lg(1 + ch);
  const x = [1, lt, g, la, lc, lt * lt, lt * lt * lt, lc * lc, lt * la, lt * g, lt * lc, g * g];
  const withFam = mode !== 'base';
  if (withFam) for (const f of (mode === 'fam8' ? fams.slice(0, 8) : fams)) x.push(fam(p) === f ? 1 : 0);
  if (mode === 'familyperch') x.push(perch(p));
  if (mode === 'famlt') for (const f of fams.slice(0, 8)) x.push(fam(p) === f ? lt : 0);
  if (mode === 'familyperchlt') { x.push(perch(p)); for (const f of fams.slice(0, 8)) x.push(fam(p) === f ? lt : 0); }
  if (mode === 'familyperchlt2') { x.push(perch(p)); for (const f of fams.slice(0, 8)) { x.push(fam(p) === f ? lt : 0); x.push(fam(p) === f ? lt * lt : 0); } }
  return x;
}
function run(mode, pen) {
  const X = sample.map((p) => build(p, mode));
  const sorted = [...sample.keys()].sort((a, b) => {
    const ca = sample[a].category ?? 'Other', cb = sample[b].category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return sample[a].slug < sample[b].slug ? -1 : 1;
  });
  const A = [], B = []; sorted.forEach((i, k) => (k % 2 === 0 ? A : B).push(i));
  const rounds = [], bands = [];
  for (const [tr, te] of [[A, B], [B, A]]) {
    const f = ridgeFit(tr.map((i) => X[i]), tr.map((i) => y[i]), pen);
    const p = te.map((i) => X[i].reduce((s, v, j) => s + v * (f[j] ?? 0), 0));
    const a = te.map((i) => y[i]);
    rounds.push({ r2: r2(a, p), sse: r2sse(a, p), miss: median(a.map((v, k) => Math.abs(v - p[k]))) });
    const trRes = [];
    for (const i of tr) {
      const ff = ridgeFit(tr.filter((k) => k !== i).map((k) => X[k]), tr.filter((k) => k !== i).map((k) => y[k]), pen);
      trRes.push(y[i] - X[i].reduce((s, v, j) => s + v * (ff[j] ?? 0), 0));
    }
    bands.push({ lo: quantile(trRes, 0.1), hi: quantile(trRes, 0.9), lo2: quantile(trRes, 0.25), hi2: quantile(trRes, 0.75), test: te.map((i) => ({ pr: X[i].reduce((s, v, j) => s + v * (f[j] ?? 0), 0), act: y[i] })) });
  }
  const loo = [];
  for (let i = 0; i < X.length; i++) {
    const f = ridgeFit(X.filter((_, k) => k !== i), y.filter((_, k) => k !== i), pen);
    loo.push(X[i].reduce((s, v, j) => s + v * (f[j] ?? 0), 0));
  }
  const order = sample.map((p, i) => ({ i, at: p.listed_at ?? '9999-99-99' })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : sample[a.i].slug < sample[b.i].slug ? -1 : 1));
  const wf = new Array(X.length);
  for (let k = 0; k < 5; k++) {
    const st = Math.floor((order.length * (k + 1)) / 6), en = Math.floor((order.length * (k + 2)) / 6);
    const tr = order.slice(0, st).map((o) => o.i), te = order.slice(st, en).map((o) => o.i);
    if (tr.length < 25) continue;
    const f = ridgeFit(tr.map((i) => X[i]), tr.map((i) => y[i]), pen);
    te.forEach((i) => { wf[i] = X[i].reduce((s, v, j) => s + v * (f[j] ?? 0), 0); });
  }
  const wfp = [];
  for (let i = 0; i < wf.length; i++) if (wf[i] !== undefined) wfp.push([y[i], wf[i]]);
  const looRes = y.map((v, i) => v - loo[i]);
  const scale = (k) => bands.map((b) => { let n = 0; for (const t of b.test) n += t.act >= t.pr + b.lo * k && t.act <= t.pr + b.hi * k ? 1 : 0; return n / b.test.length; });
  return {
    rounds, looR2: r2(y, loo), looSse: r2sse(y, loo),
    wfR2: r2(wfp.map((v) => v[0]), wfp.map((v) => v[1])), wfSse: r2sse(wfp.map((v) => v[0]), wfp.map((v) => v[1])),
    wfMiss: median(wfp.map((v) => Math.abs(v[0] - v[1]))),
    cov: scale(1), cov11: scale(1.1), cov12: scale(1.2), scale,
    q: [quantile(looRes, 0.1), quantile(looRes, 0.9), quantile(looRes, 0.25), quantile(looRes, 0.75)],
  };
}
for (const mode of ['fam8', 'familyperch']) {
  for (const pen of [30, 40, 50, 60, 75]) {
    const r = run(mode, pen);
    console.log(mode.padEnd(16), String(pen).padEnd(3),
      'rounds', r.rounds.map((x) => `${x.r2.toFixed(3)}/${x.sse.toFixed(3)}/${x.miss.toFixed(3)}`).join(' '),
      'loo', r.looR2.toFixed(3), r.looSse.toFixed(3), 'wf', r.wfR2.toFixed(3), r.wfSse.toFixed(3), r.wfMiss.toFixed(3),
      'cov', r.cov.map((c) => c.toFixed(3)).join('/'), 'k1.1', r.cov11.map((c) => c.toFixed(3)).join('/'), 'k1.2', r.cov12.map((c) => c.toFixed(3)).join('/'),
      'pooled', r.cov.reduce((a, b) => a + b, 0).toFixed(3), 'k', [1.11,1.12,1.13,1.14,1.15,1.16,1.17,1.18].map((k) => k + ':' + (r.scale(k).reduce((a, b) => a + b, 0) / 2).toFixed(3)).join(' '),
      'q', r.q.map((v) => v.toFixed(3)).join(' '));
  }
}
