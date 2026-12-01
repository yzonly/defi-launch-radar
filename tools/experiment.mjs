// Scratch experiment harness (not shipped): fold-aware held-out comparison of designs.
import { readFileSync } from 'node:fs';
import { parseSnapshot, isPriced, response, design, categoryLevels, ridgeFit, r2, r2sse, median, ageDays, finite } from '../lib/model.ts';

const snap = parseSnapshot(readFileSync('../kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const sample = snap.protocols.filter(isPriced);
const levels = categoryLevels(sample);
const y = sample.map(response);
const lg = (v) => Math.log10(Math.max(v, 1e-9));
const band = (p) => Math.floor(lg(p.tvl_usd) / 0.5);

function stats(train) {
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
  const g = new Map(), c = new Map(), cb = new Map(), ltv = new Map();
  for (const p of train) {
    const cat = p.category ?? 'Other';
    const mult = lg(p.mcap_usd) - lg(p.tvl_usd);
    (g.get(cat) ?? g.set(cat, []).get(cat)).push(mult);
    (cb.get(cat + '|' + band(p)) ?? cb.set(cat + '|' + band(p), []).get(cat + '|' + band(p))).push(mult);
    (ltv.get(cat) ?? ltv.set(cat, []).get(cat)).push(lg(p.tvl_usd));
  }
  const m = new Map(), bm = new Map(), l = new Map();
  for (const [k, v] of g) m.set(k, med(v));
  for (const [k, v] of cb) bm.set(k, v.length >= 3 ? med(v) : undefined);
  for (const [k, v] of ltv) l.set(k, med(v));
  const all = med(train.map((p) => lg(p.mcap_usd) - lg(p.tvl_usd)));
  return { m, bm, l, all };
}

const feat = {
  perch: (p) => [lg(p.tvl_usd) - lg(1 + Math.max(1, p.chains.length))],
  catmult: (p, s) => [s.m.get(p.category ?? 'Other') ?? s.all],
  bandmult: (p, s) => [s.bm.get((p.category ?? 'Other') + '|' + band(p)) ?? s.m.get(p.category ?? 'Other') ?? s.all],
  relsize: (p, s) => [lg(p.tvl_usd) - (s.l.get(p.category ?? 'Other') ?? 0)],
  posg: (p) => [p.change_7d !== null && p.change_7d > 0 ? 1 : 0],
};
const combos = {
  base: [],
  perch: ['perch'],
  catmult: ['catmult'],
  bandmult: ['bandmult'],
  perch_catmult: ['perch', 'catmult'],
  perch_bandmult: ['perch', 'bandmult'],
  perch_relsize: ['perch', 'relsize'],
  catmult_relsize: ['catmult', 'relsize'],
  perch_catmult_relsize: ['perch', 'catmult', 'relsize'],
  perch_posg: ['perch', 'posg'],
};

function build(p, s, names) {
  const x = design(p, snap.as_of, levels).x;
  for (const n of names) x.push(...feat[n](p, s));
  return x;
}

function evalCombo(names, penalty) {
  const sorted = [...sample.keys()].sort((a, b) => {
    const ca = sample[a].category ?? 'Other', cb = sample[b].category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return sample[a].slug < sample[b].slug ? -1 : 1;
  });
  const A = [], B = [];
  sorted.forEach((idx, i) => (i % 2 === 0 ? A : B).push(idx));
  const rounds = [];
  for (const [tr, te] of [[A, B], [B, A]]) {
    const s = stats(tr.map((i) => sample[i]));
    const Xtr = tr.map((i) => build(sample[i], s, names));
    const Xte = te.map((i) => build(sample[i], s, names));
    const ytr = tr.map((i) => y[i]);
    // inner CV for penalty would be better; use fixed for now
    const fit = ridgeFit(Xtr, ytr, penalty);
    const pred = Xte.map((r) => r.reduce((q, v, j) => q + v * (fit[j] ?? 0), 0));
    const act = te.map((i) => y[i]);
    rounds.push({ r2: r2(act, pred), sse: r2sse(act, pred), miss: median(act.map((a, k) => Math.abs(a - pred[k]))) });
  }
  return rounds;
}

const out = (r) => r.map((x) => [x.r2.toFixed(3), x.sse.toFixed(3), x.miss.toFixed(3)]);
console.log('baseline');
for (const pen of [50, 75, 100, 125, 150]) console.log(' pen', pen, JSON.stringify(out(evalCombo(combos.base, pen))));
for (const [name, names] of Object.entries(combos)) {
  if (name === 'base') continue;
  for (const pen of [75, 100, 125, 150]) {
    console.log(name.padEnd(22), 'pen', String(pen).padEnd(4), JSON.stringify(out(evalCombo(names, pen))));
  }
}
