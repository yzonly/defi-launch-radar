// Scratch simple-model search (not shipped). Every candidate is scored on the same 128 priced
// protocols with the same two tests: leave-one-out and expanding-window walk-forward. The headline
// is the typical miss in multiples of the real value, 10^median(|log10 miss|); R^2 is secondary.
//
//   node tools/experiment6.mjs
//
// A family effect is shrunk by a ridge penalty on its eight indicators (the Other family is the
// baseline). The penalty is chosen inside each training fold by an inner leave-one-out over the
// grid below, so the test rows never choose it.

import { readFileSync } from 'node:fs';
import { parseSnapshot, isPriced, response, ageDays, finite, median, r2sse, gaussSolve, FAMILY_NAMES, familyOf } from '../lib/model.ts';

const snap = parseSnapshot(readFileSync('../kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const sample = snap.protocols.filter(isPriced);
const y = sample.map(response);
const lg = (v) => Math.log10(Math.max(v, 1e-9));
const FAMILIES = FAMILY_NAMES.filter((f) => f !== 'Other');
const LAMBDAS = [0, 2, 5, 10, 20, 40, 80, 160];

const ltOf = (p) => lg(p.tvl_usd);
const ageOf = (p) => ageDays(snap.as_of, p.listed_at) ?? 365;
const growthOf = (p, override) => Math.min(100, Math.max(-50, override === undefined ? finite(p.change_7d, 0) : override)) / 100;
const chainsOf = (p) => lg(1 + Math.max(1, p.chains.length));

// Feature order: intercept, log10 TVL, log10 TVL^2, family dummies, growth, age, chains.
const F = { i: 0, lt: 1, lt2: 2, fam0: 3, growth: 3 + FAMILIES.length, age: 4 + FAMILIES.length, chains: 5 + FAMILIES.length };
const WIDTH = 6 + FAMILIES.length;

function row(p, spec, growthOverride) {
  const x = new Array(WIDTH).fill(0);
  const lt = ltOf(p);
  const own = familyOf(p);
  x[F.i] = 1;
  if (spec.has('size')) x[F.lt] = lt - 9; // centered for conditioning, coefficients are on raw lt below
  if (spec.has('size2')) x[F.lt2] = (lt - 9) ** 2;
  if (spec.has('family')) FAMILIES.forEach((f, k) => (x[F.fam0 + k] = own === f ? 1 : 0));
  if (spec.has('growth') || spec.has('control')) x[F.growth] = growthOf(p, growthOverride);
  if (spec.has('age')) x[F.age] = lg(1 + ageOf(p) / 365);
  if (spec.has('chains')) x[F.chains] = chainsOf(p);
  return x;
}

function penalizedColumns(spec) {
  const cols = [];
  if (spec.has('family')) FAMILIES.forEach((_, k) => cols.push(F.fam0 + k));
  return cols;
}

/** Least squares with the family indicators shrunk; every other term is unpenalized. */
function fit(rows, yy, spec, lambda) {
  const n = WIDTH;
  const A = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k];
    for (let i = 0; i < n; i++) {
      b[i] += r[i] * yy[k];
      for (let j = i; j < n; j++) A[i][j] += r[i] * r[j];
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i][j] = A[j][i];
  for (const col of penalizedColumns(spec)) A[col][col] += lambda;
  return gaussSolve(A, b);
}

const pred = (coef, x) => coef.reduce((s, v, j) => s + v * x[j], 0);

function missMultiple(actual, predicted) {
  return 10 ** median(actual.map((a, i) => Math.abs(a - predicted[i])));
}

/**
 * Pick the family penalty by leave-one-out on the fitting sample, using the closed-form LOO
 * residual e_i / (1 - h_ii) so it costs one solve per penalty. The test rows never choose it.
 */
function chooseLambda(rows, yy, spec) {
  if (!spec.has('family')) return 0;
  let best = { lambda: 0, miss: Infinity };
  for (const lambda of LAMBDAS) {
    const coef = fit(rows, yy, spec, lambda);
    const hat = rows.map((x) => {
      const v = new Array(WIDTH).fill(0);
      v[0] = 1;
      const solved = gaussSolve(
        (() => {
          const A = Array.from({ length: WIDTH }, () => new Array(WIDTH).fill(0));
          for (const r of rows) for (let i = 0; i < WIDTH; i++) for (let j = 0; j < WIDTH; j++) A[i][j] += r[i] * r[j];
          for (const col of penalizedColumns(spec)) A[col][col] += lambda;
          return A;
        })(),
        x,
      );
      return x.reduce((s, xj, j) => s + xj * solved[j], 0);
    });
    const errs = yy.map((v, i) => Math.abs((v - pred(coef, rows[i])) / Math.max(1e-9, 1 - hat[i])));
    const miss = median(errs);
    if (miss < best.miss - 1e-12) best = { lambda, miss };
  }
  return best.lambda;
}

const CONTROL_GROWTH = (() => {
  const order = [...sample].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const map = new Map();
  order.forEach((p, i) => map.set(p.slug, finite(order[(i + 1) % order.length].change_7d, 0)));
  return map;
})();

function rowsFor(spec) {
  return sample.map((p) => row(p, spec, spec.has('control') ? CONTROL_GROWTH.get(p.slug) : undefined));
}

/** Same 5 expanding-window folds the shipped evidence uses: time order, train on all before. */
function walkForward(rows, yy, fitOnTrain) {
  const order = sample
    .map((p, i) => ({ i, at: p.listed_at ?? '9999-99-99' }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : sample[a.i].slug < sample[b.i].slug ? -1 : 1));
  const predictions = [];
  const folds = 5;
  for (let f = 0; f < folds; f++) {
    const start = Math.floor((order.length * (f + 1)) / (folds + 1));
    const end = Math.floor((order.length * (f + 2)) / (folds + 1));
    const trainIdx = order.slice(0, start).map((o) => o.i);
    const testIdx = order.slice(start, end).map((o) => o.i);
    if (trainIdx.length < 25 || testIdx.length === 0) continue;
    const predictOne = fitOnTrain(trainIdx.map((i) => rows[i]), trainIdx.map((i) => yy[i]));
    testIdx.forEach((i) => (predictions[i] = predictOne(rows[i])));
  }
  const actual = [];
  const predicted = [];
  predictions.forEach((p, i) => {
    if (p !== undefined) {
      actual.push(yy[i]);
      predicted.push(p);
    }
  });
  return { actual, predicted };
}

function evaluate(name, spec) {
  const rows = rowsFor(spec);
  const lambda = chooseLambda(rows, y, spec);
  const loo = [];
  for (let i = 0; i < rows.length; i++) {
    const train = rows.filter((_, k) => k !== i);
    const yy = y.filter((_, k) => k !== i);
    loo.push(pred(fit(train, yy, spec, lambda), rows[i]));
  }
  const wf = walkForward(rows, y, (trRows, trY) => {
    const coef = fit(trRows, trY, spec, lambda);
    return (x) => pred(coef, x);
  });
  return {
    name,
    loo: missMultiple(y, loo),
    wf: missMultiple(wf.actual, wf.predicted),
    r2loo: r2sse(y, loo),
    r2wf: r2sse(wf.actual, wf.predicted),
    n: rows.length,
    lambda,
  };
}

/** The flat baseline: log10(value) = log10(TVL) + the training median multiple. */
function evaluateFlat() {
  const loo = [];
  for (let i = 0; i < sample.length; i++) {
    const kept = sample.filter((_, k) => k !== i);
    const mult = median(kept.map((p) => response(p) - ltOf(p)));
    loo.push(ltOf(sample[i]) + mult);
  }
  const order = sample
    .map((p, i) => ({ i, at: p.listed_at ?? '9999-99-99' }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : sample[a.i].slug < sample[b.i].slug ? -1 : 1));
  const wfPred = [];
  for (let f = 0; f < 5; f++) {
    const start = Math.floor((order.length * (f + 1)) / 6);
    const end = Math.floor((order.length * (f + 2)) / 6);
    const trainIdx = order.slice(0, start).map((o) => o.i);
    const testIdx = order.slice(start, end).map((o) => o.i);
    if (trainIdx.length < 25 || testIdx.length === 0) continue;
    const mult = median(trainIdx.map((i) => y[i] - ltOf(sample[i])));
    for (const i of testIdx) wfPred[i] = ltOf(sample[i]) + mult;
  }
  const actual = [];
  const predicted = [];
  wfPred.forEach((p, i) => {
    if (p !== undefined) {
      actual.push(y[i]);
      predicted.push(p);
    }
  });
  return { name: 'flat median multiple', loo: missMultiple(y, loo), wf: missMultiple(actual, predicted), r2loo: r2sse(y, loo), r2wf: r2sse(actual, predicted), n: sample.length };
}

/** The shipped 22-column ridge model, scored exactly as the candidates are. */
function evaluateCurrent() {
  const sortedFamilies = FAMILIES;
  const design = (p) => {
    const age = ageDays(snap.as_of, p.listed_at);
    const g = Math.min(100, Math.max(-50, finite(p.change_7d, 0))) / 100;
    const ch = Math.max(1, p.chains.length);
    const lt = lg(p.tvl_usd), la = lg(1 + (age ?? 365) / 365), lc = lg(1 + ch);
    const x = [1, lt, g, la, lc, lt * lt, lt * lt * lt, lc * lc, lt * la, lt * g, lt * lc, g * g];
    for (const f of sortedFamilies) x.push(familyOf(p) === f ? 1 : 0);
    x.push(lt - lc);
    return x;
  };
  const rows = sample.map(design);
  const ridge = (X, yy) => {
    const n = X[0].length;
    const mean = new Array(n).fill(0), sd = new Array(n).fill(1);
    for (let j = 1; j < n; j++) {
      let m = 0;
      for (const r of X) m += r[j];
      m /= X.length;
      let v = 0;
      for (const r of X) v += (r[j] - m) ** 2;
      mean[j] = m;
      sd[j] = Math.sqrt(v / X.length) || 1;
    }
    const Z = X.map((r) => r.map((v, j) => (j === 0 ? 1 : (v - mean[j]) / sd[j])));
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (let k = 0; k < Z.length; k++) {
      const r = Z[k];
      for (let i = 0; i < n; i++) {
        b[i] += r[i] * yy[k];
        for (let j = i; j < n; j++) A[i][j] += r[i] * r[j];
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i][j] = A[j][i];
    for (let j = 1; j < n; j++) A[j][j] += 75;
    const c = gaussSolve(A, b);
    const raw = new Array(n).fill(0);
    for (let j = 1; j < n; j++) raw[j] = c[j] / sd[j];
    raw[0] = c[0];
    for (let j = 1; j < n; j++) raw[0] -= raw[j] * mean[j];
    return raw;
  };
  const loo = [];
  for (let i = 0; i < rows.length; i++) {
    const coef = ridge(rows.filter((_, k) => k !== i), y.filter((_, k) => k !== i));
    loo.push(pred(coef, rows[i]));
  }
  const wf = walkForward(rows, y, (trRows, trY) => {
    const coef = ridge(trRows, trY);
    return (x) => pred(coef, x);
  });
  return { name: 'current 22-coefficient ridge', loo: missMultiple(y, loo), wf: missMultiple(wf.actual, wf.predicted), r2loo: r2sse(y, loo), r2wf: r2sse(wf.actual, wf.predicted), n: rows.length };
}

const specs = {
  'size curve (log TVL)': new Set(['size']),
  'size + square': new Set(['size', 'size2']),
  'size + family': new Set(['size', 'family']),
  'size + square + family': new Set(['size', 'size2', 'family']),
  'size + growth': new Set(['size', 'growth']),
  'size + age': new Set(['size', 'age']),
  'size + chains': new Set(['size', 'chains']),
  'size + control growth': new Set(['size', 'control']),
  'size + family + growth': new Set(['size', 'family', 'growth']),
  'size + family + control': new Set(['size', 'family', 'control']),
};

const results = [evaluateFlat(), evaluateCurrent()];
for (const [name, spec] of Object.entries(specs)) results.push(evaluate(name, spec));

process.stdout.write(`sample: ${sample.length} priced protocols\n`);
process.stdout.write('candidate                                 LOO miss  WF miss   LOO R2   WF R2   lam\n');
for (const r of results) {
  process.stdout.write(
    `${r.name.padEnd(41)} ${r.loo.toFixed(3).padStart(7)}x ${r.wf.toFixed(3).padStart(7)}x ${r.r2loo.toFixed(3).padStart(8)} ${r.r2wf.toFixed(3).padStart(8)} ${String(r.lambda ?? '').padStart(4)}\n`,
  );
}

// Stepwise keep/drop: a term enters only if it lowers both misses against the size curve.
const byName = new Map(results.map((r) => [r.name, r]));
const base = byName.get('size curve (log TVL)');
process.stdout.write('\nstepwise against the size curve (both tests must fall):\n');
for (const name of ['size + square', 'size + family', 'size + growth', 'size + age', 'size + chains', 'size + control growth']) {
  const r = byName.get(name);
  const ok = r.loo < base.loo && r.wf < base.wf;
  process.stdout.write(
    `${name.padEnd(26)} LOO ${(r.loo - base.loo >= 0 ? '+' : '') + (r.loo - base.loo).toFixed(3)}x  WF ${(r.wf - base.wf >= 0 ? '+' : '') + (r.wf - base.wf).toFixed(3)}x  ${ok ? 'KEEP' : 'drop'}\n`,
  );
}
// The control against the family base too: shuffled growth must not beat the real family model.
const fam = byName.get('size + family');
for (const name of ['size + family + growth', 'size + family + control']) {
  const r = byName.get(name);
  const ok = r.loo < fam.loo && r.wf < fam.wf;
  process.stdout.write(
    `${name.padEnd(26)} LOO ${(r.loo - fam.loo >= 0 ? '+' : '') + (r.loo - fam.loo).toFixed(3)}x  WF ${(r.wf - fam.wf >= 0 ? '+' : '') + (r.wf - fam.wf).toFixed(3)}x  ${ok ? 'KEEP' : 'drop'}\n`,
  );
}

// Family-effect sensitivity: the penalty chosen by LOO, and every other rung of the grid.
process.stdout.write('\nfamily effect at each penalty (size + family):\n');
for (const lambda of LAMBDAS) {
  const rows = rowsFor(specs['size + family']);
  const loo = [];
  for (let i = 0; i < rows.length; i++) {
    const train = rows.filter((_, k) => k !== i);
    const yy = y.filter((_, k) => k !== i);
    loo.push(pred(fit(train, yy, specs['size + family'], lambda), rows[i]));
  }
  const wf = walkForward(rows, y, (trRows, trY) => {
    const coef = fit(trRows, trY, specs['size + family'], lambda);
    return (x) => pred(coef, x);
  });
  process.stdout.write(`  lambda ${String(lambda).padStart(3)}  LOO ${missMultiple(y, loo).toFixed(3)}x  WF ${missMultiple(wf.actual, wf.predicted).toFixed(3)}x\n`);
}
