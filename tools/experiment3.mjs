// Scratch value-model validation (not shipped): two rounds, LOO, walk-forward, intervals.
import { readFileSync } from 'node:fs';
import { parseSnapshot, isPriced, response, design, categoryLevels, ridgeFit, r2, r2sse, median, quantile, ageDays } from '../lib/model.ts';

const snap = parseSnapshot(readFileSync('../kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const sample = snap.protocols.filter(isPriced);
const levels = categoryLevels(sample);
const y = sample.map(response);
const lg = (v) => Math.log10(Math.max(v, 1e-9));
const perch = (p) => lg(p.tvl_usd) - lg(1 + Math.max(1, p.chains.length));
function Xof(p, usePerch) { const x = design(p, snap.as_of, levels).x; if (usePerch) x.push(perch(p)); return x; }

function fit(rows, yy, pen) { return ridgeFit(rows, yy, pen); }
function pred(f, x) { return x.reduce((s, v, j) => s + v * (f[j] ?? 0), 0); }

function run(usePerch, pen) {
  const X = sample.map((p) => Xof(p, usePerch));
  const sorted = [...sample.keys()].sort((a, b) => {
    const ca = sample[a].category ?? 'Other', cb = sample[b].category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return sample[a].slug < sample[b].slug ? -1 : 1;
  });
  const A = [], B = [];
  sorted.forEach((i, k) => (k % 2 === 0 ? A : B).push(i));
  const rounds = [];
  for (const [tr, te] of [[A, B], [B, A]]) {
    const f = fit(tr.map((i) => X[i]), tr.map((i) => y[i]), pen);
    const p = te.map((i) => pred(f, X[i]));
    const a = te.map((i) => y[i]);
    rounds.push({ r2: r2(a, p), sse: r2sse(a, p), miss: median(a.map((v, k) => Math.abs(v - p[k]))) });
  }
  // LOO
  const loo = [];
  for (let i = 0; i < X.length; i++) {
    const f = fit(X.filter((_, k) => k !== i), y.filter((_, k) => k !== i), pen);
    loo.push(pred(f, X[i]));
  }
  const looR2 = r2(y, loo), looSse = r2sse(y, loo);
  const looRes = y.map((v, i) => v - loo[i]);
  // WF
  const order = sample.map((p, i) => ({ i, at: p.listed_at ?? '9999-99-99' })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : sample[a.i].slug < sample[b.i].slug ? -1 : 1));
  const wf = new Array(X.length);
  for (let k = 0; k < 5; k++) {
    const st = Math.floor((order.length * (k + 1)) / 6), en = Math.floor((order.length * (k + 2)) / 6);
    const tr = order.slice(0, st).map((o) => o.i), te = order.slice(st, en).map((o) => o.i);
    if (tr.length < 25) continue;
    const f = fit(tr.map((i) => X[i]), tr.map((i) => y[i]), pen);
    te.forEach((i) => { wf[i] = pred(f, X[i]); });
  }
  const wfPairs = [];
  for (let i = 0; i < wf.length; i++) if (wf[i] !== undefined) wfPairs.push([y[i], wf[i]]);
  const wfR2 = r2(wfPairs.map((v) => v[0]), wfPairs.map((v) => v[1]));
  const wfSse = r2sse(wfPairs.map((v) => v[0]), wfPairs.map((v) => v[1]));
  const wfMiss = median(wfPairs.map((v) => Math.abs(v[0] - v[1])));

  // cross-calibrated coverage: LOO quantiles within training half, applied to the other
  let cov = [];
  const bands = [];
  for (const [tr, te] of [[A, B], [B, A]]) {
    const trRes = [];
    for (const i of tr) {
      const f = fit(tr.filter((k) => k !== i).map((k) => X[k]), tr.filter((k) => k !== i).map((k) => y[k]), pen);
      trRes.push(y[i] - pred(f, X[i]));
    }
    const lo = quantile(trRes, 0.1), hi = quantile(trRes, 0.9);
    const f = fit(tr.map((i) => X[i]), tr.map((i) => y[i]), pen);
    const test = te.map((i) => ({ pr: pred(f, X[i]), act: y[i] }));
    bands.push({ lo, hi, test });
    let inside = 0;
    for (const t of test) inside += t.act >= t.pr + lo && t.act <= t.pr + hi ? 1 : 0;
    cov.push(inside / te.length);
  }
  const scaleCov = (k) => {
    const cs = bands.map((b) => {
      let n = 0;
      for (const t of b.test) n += t.act >= t.pr + b.lo * k && t.act <= t.pr + b.hi * k ? 1 : 0;
      return n / b.test.length;
    });
    return cs;
  };
  const loAll = quantile(looRes, 0.1), hiAll = quantile(looRes, 0.9);
  let insideAll = 0;
  for (let i = 0; i < y.length; i++) insideAll += y[i] >= loo[i] + loAll && y[i] <= loo[i] + hiAll ? 1 : 0;
  return { rounds, looR2, looSse, wfR2, wfSse, wfMiss, cov, covAll: insideAll / y.length, loAll, hiAll, q25: quantile(looRes, 0.25), q75: quantile(looRes, 0.75), scaleCov };
}

for (const [usePerch, pen] of [[false, 150], [false, 100], [true, 100], [true, 120], [true, 80], [true, 150]]) {
  const r = run(usePerch, pen);
  const ks = [1, 1.05, 1.1, 1.15, 1.2, 1.3, 1.4].map((k) => k + ':' + r.scaleCov(k).map((c) => c.toFixed(3)).join('/'));
  console.log(`perch=${usePerch} pen=${pen}`,
    'rounds', r.rounds.map((x) => `${x.r2.toFixed(3)}/${x.sse.toFixed(3)}/${x.miss.toFixed(3)}`).join(' '),
    'loo', r.looR2.toFixed(3), r.looSse.toFixed(3),
    'wf', r.wfR2.toFixed(3), r.wfSse.toFixed(3), r.wfMiss.toFixed(3),
    'cov', r.cov.map((c) => c.toFixed(3)).join('/'), 'covAll', r.covAll.toFixed(3),
    'q10q90', r.loAll.toFixed(3), r.hiAll.toFixed(3), 'q25q75', r.q25.toFixed(3), r.q75.toFixed(3), 'k', ks.join(' '));
}
