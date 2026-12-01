// Scratch value-model structure search (not shipped).
import { readFileSync } from 'node:fs';
import { parseSnapshot, isPriced, response, categoryLevels, ridgeFit, r2, r2sse, median } from '../lib/model.ts';

const snap = parseSnapshot(readFileSync('../kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const sample = snap.protocols.filter(isPriced);
const y = sample.map(response);
const lg = (v) => Math.log10(Math.max(v, 1e-9));
const perch = (p) => lg(p.tvl_usd) - lg(1 + Math.max(1, p.chains.length));
const ageD = (p) => { const a = p.listed_at === null ? 365 : Math.max(0, Math.floor((Date.parse(snap.as_of + 'T00:00:00Z') - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000)); return a; };

const FAMILY = {
  Dexs: 'Trading', Derivatives: 'Trading', 'Basis Trading': 'Trading',
  Lending: 'Lending', CDP: 'Lending',
  'Liquid Staking': 'Staking', 'Liquid Restaking': 'Staking', Restaking: 'Staking', 'Staking Pool': 'Staking',
  Bridge: 'Bridge', 'Canonical Bridge': 'Bridge', 'Cross Chain Bridge': 'Bridge',
  Yield: 'Yield', 'Yield Aggregator': 'Yield', 'Leveraged Farming': 'Yield',
  RWA: 'RWA', Indexes: 'RWA',
  'Risk Curators': 'Asset Mgmt', 'Onchain Capital Allocator': 'Asset Mgmt', 'Liquidity Manager': 'Asset Mgmt',
  CEX: 'CEX',
};
const fam = (p) => FAMILY[p.category ?? ''] ?? 'Other';

function build(p, levels, mode) {
  const age = ageD(p), av = age;
  const g = Math.min(100, Math.max(-50, p.change_7d ?? 0)) / 100;
  const ch = Math.max(1, p.chains.length);
  const lt = lg(p.tvl_usd), la = lg(1 + av / 365), lc = lg(1 + ch);
  const x = [1, lt, g, la, lc, lt * lt, lt * lt * lt, lc * lc, lt * la, lt * g, lt * lc, g * g];
  if (mode === 'cat' || mode === 'catperch') for (const l of levels) x.push((p.category ?? 'Other') === l ? 1 : 0);
  if (mode === 'family' || mode === 'familyperch') {
    const fams = ['Trading', 'Lending', 'Staking', 'Bridge', 'Yield', 'RWA', 'Asset Mgmt', 'CEX', 'Other'];
    for (const f of fams) x.push(fam(p) === f ? 1 : 0);
  }
  if (mode === 'catperch' || mode === 'familyperch' || mode === 'perch') x.push(perch(p));
  if (mode === 'nocatperch') x.push(perch(p));
  if (mode === 'famlt') { const fams = ['Trading', 'Lending', 'Staking', 'Bridge', 'Yield', 'RWA', 'Asset Mgmt', 'CEX']; for (const f of fams) x.push(fam(p) === f ? lt : 0); }
  return x;
}

function run(mode, pen) {
  const levels = categoryLevels(sample);
  const X = sample.map((p) => build(p, levels, mode));
  const sorted = [...sample.keys()].sort((a, b) => {
    const ca = sample[a].category ?? 'Other', cb = sample[b].category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return sample[a].slug < sample[b].slug ? -1 : 1;
  });
  const A = [], B = []; sorted.forEach((i, k) => (k % 2 === 0 ? A : B).push(i));
  const rounds = [];
  for (const [tr, te] of [[A, B], [B, A]]) {
    const f = ridgeFit(tr.map((i) => X[i]), tr.map((i) => y[i]), pen);
    const p = te.map((i) => X[i].reduce((s, v, j) => s + v * (f[j] ?? 0), 0));
    const a = te.map((i) => y[i]);
    rounds.push({ r2: r2(a, p), sse: r2sse(a, p), miss: median(a.map((v, k) => Math.abs(v - p[k]))) });
  }
  return rounds;
}
console.log('mode pen rounds(r2/sse/miss)');
for (const mode of ['cat', 'perch', 'catperch', 'family', 'familyperch', 'nocatperch', 'famlt']) {
  for (const pen of [30, 50, 75, 100, 150]) {
    const r = run(mode, pen);
    console.log(mode.padEnd(11), String(pen).padEnd(3), r.map((x) => `${x.r2.toFixed(3)}/${x.sse.toFixed(3)}/${x.miss.toFixed(3)}`).join(' '));
  }
}
