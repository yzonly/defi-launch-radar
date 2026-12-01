// DeFi Launch Radar: the engine.
//
// A sealed DefiLlama snapshot goes in; a ranked board, a fitted value model, the dashboard's
// dataset and a farm economics model come out.
//
// VALUE MODEL (unchanged in substance from the radar it improves on):
//   log10(market cap) = b0 + b1 log10(TVL) + b2 growth + b3 log10(1 + age/365)
//                     + b4 log10(1 + chains) + b5 log10(TVL)^2 + b6 log10(TVL)^3
//                     + b7 log10(1 + chains)^2 + b8 log10(TVL)*log10(1 + age/365)
//                     + b9 log10(TVL)*growth + b10 log10(TVL)*log10(1 + chains)
//                     + b11 growth^2 + category indicators
// fitted by ridge least squares (penalty 150 on standardized non-intercept columns) on the
// snapshot's own 128 priced token-bearing protocols. 21 coefficients: 12 base + 9 categories.
//
// Held-out validation twice: token-bearing protocols sorted by category then slug, split by
// index parity, each half fitted and scored on the other. Reproduced held-out R^2 is 0.235 and
// 0.234 on this snapshot. The extra evidence panels (leave-one-out, walk-forward, Brier) do not
// change the fitted model or the board; they only measure it.
//
// LAUNCH ODDS: the smoothed share of a peer group that records a trading token, where the group
// is the same category in the same 0.5-wide log10 TVL band, widened in a fixed order until it
// holds at least 8 protocols. Implied value = round(fitted value x odds).
//
// Nothing here reads a clock, a random source or a network. Two runs write the same bytes.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY = 86_400_000;
const round = (n: number, d = 6): number => Math.round(n * 10 ** d) / 10 ** d;

/** A finite number, else the fallback. */
export function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from the snapshot's as_of back to a listing date; null when unknown. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / DAY));
}

/** No token is recorded at all: no market cap, no gecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A token is recorded (whether or not it carries a usable market cap). */
export function hasTokenRecord(p: SnapshotProtocol): boolean {
  return !isPreToken(p);
}

/** A priced comp: a token with a positive market cap, the only rows the regression fits on. */
export function isPriced(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

/** Names ending in a release marker are pools of another protocol, not subjects of their own. */
export const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)\b/i;

/** Whether a pre-token protocol may be ranked: not an exchange and not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

// ---------------------------------------------------------------- design

export const AGE_FALLBACK = 365;
export const RIDGE_PENALTY = 150;
export const GROWTH_CLIP_LOW = -50;
export const GROWTH_CLIP_HIGH = 100;
export const MIN_CATEGORY_LEVEL = 5;
export const FITTED_CAP = 1e13;
export const BAND_DEX = 0.5;
export const MIN_PEERS = 8;
export const BOARD_COLS = 226;

const log10 = (v: number): number => Math.log10(Math.max(v, 1e-9));

export interface Coef {
  key: string;
  label: string;
  value: number;
}

export interface Design {
  x: number[];
  labels: string[];
  age: number | null;
  growth: number;
  chains: number;
}

/** The category levels that get their own indicator: enough priced records to estimate one. */
export function categoryLevels(records: SnapshotProtocol[]): string[] {
  const counts = new Map<string, number>();
  for (const p of records) counts.set(p.category ?? 'Other', (counts.get(p.category ?? 'Other') ?? 0) + 1);
  return [...counts.entries()]
    .filter(([, n]) => n >= MIN_CATEGORY_LEVEL)
    .map(([c]) => c)
    .sort();
}

/** One protocol's design row. The same function scores every protocol; no name is special-cased. */
export function design(p: SnapshotProtocol, asOf: string, levels: string[], growthOverride?: number): Design {
  const age = ageDays(asOf, p.listed_at);
  const raw = growthOverride === undefined ? finite(p.change_7d, 0) : growthOverride;
  const growth = Math.min(GROWTH_CLIP_HIGH, Math.max(GROWTH_CLIP_LOW, raw)) / 100;
  const chains = Math.max(1, p.chains.length);
  const ageValue = age ?? AGE_FALLBACK;
  const lt = log10(p.tvl_usd);
  const la = log10(1 + ageValue / 365);
  const lc = log10(1 + chains);
  const own = p.category ?? 'Other';
  const x = [1, lt, growth, la, lc, lt * lt, lt * lt * lt, lc * lc, lt * la, lt * growth, lt * lc, growth * growth];
  const labels = [
    'intercept',
    'log10 TVL',
    '7d growth',
    'log10 age',
    'log10 chains',
    'log10 TVL squared',
    'log10 TVL cubed',
    'log10 chains squared',
    'log10 TVL x log10 age',
    'log10 TVL x 7d growth',
    'log10 TVL x log10 chains',
    '7d growth squared',
  ];
  for (const level of levels) {
    x.push(own === level ? 1 : 0);
    labels.push(`category: ${level}`);
  }
  return { x, labels, age, growth, chains };
}

/** The response: log10 of the recorded market cap. */
export const response = (p: SnapshotProtocol): number => log10(p.mcap_usd ?? 1);

/** Stable keys for the dashboard, one per design column. */
export function coefKey(label: string): string {
  const map: Record<string, string> = {
    intercept: 'intercept',
    'log10 TVL': 'tvl',
    '7d growth': 'growth',
    'log10 age': 'age',
    'log10 chains': 'chains',
    'log10 TVL squared': 'tvl_sq',
    'log10 TVL cubed': 'tvl_cube',
    'log10 chains squared': 'chains_sq',
    'log10 TVL x log10 age': 'tvl_age',
    'log10 TVL x 7d growth': 'tvl_growth',
    'log10 TVL x log10 chains': 'tvl_chains',
    '7d growth squared': 'growth_sq',
  };
  if (map[label] !== undefined) return map[label]!;
  return `category:${label.replace(/^category: /, '')}`;
}

// ---------------------------------------------------------------- the solve

/** Gauss-Jordan elimination with partial pivoting; a numerically empty pivot takes coefficient 0. */
export function gaussSolve(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const m = matrix.map((row, i) => [...row, rhs[i] ?? 0]);
  const where = new Array<number>(n).fill(-1);
  let row = 0;
  for (let col = 0; col < n && row < n; col++) {
    let pick = row;
    for (let r = row + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pick]![col]!)) pick = r;
    if (Math.abs(m[pick]![col]!) < 1e-10) continue;
    [m[row], m[pick]] = [m[pick]!, m[row]!];
    const pivot = m[row]![col]!;
    for (let j = col; j <= n; j++) m[row]![j] = m[row]![j]! / pivot;
    for (let r = 0; r < n; r++) {
      if (r === row) continue;
      const k = m[r]![col]!;
      if (k === 0) continue;
      for (let j = col; j <= n; j++) m[r]![j] = m[r]![j]! - k * m[row]![j]!;
    }
    where[col] = row;
    row++;
  }
  const out = new Array<number>(n).fill(0);
  for (let c = 0; c < n; c++) if (where[c]! >= 0) out[c] = m[where[c]!]![n]!;
  return out;
}

/** Ridge least squares on standardized non-intercept columns; returns coefficients on the raw design. */
export function ridgeFit(rows: number[][], y: number[], penalty = RIDGE_PENALTY): number[] {
  const n = rows.length === 0 ? 0 : rows[0]!.length;
  if (n === 0) return [];
  const mean = new Array<number>(n).fill(0);
  const sd = new Array<number>(n).fill(1);
  for (let j = 1; j < n; j++) {
    let m = 0;
    for (const r of rows) m += r[j]!;
    m /= rows.length;
    let v = 0;
    for (const r of rows) v += (r[j]! - m) ** 2;
    mean[j] = m;
    sd[j] = Math.sqrt(v / rows.length) || 1;
  }
  const z = rows.map((r) => r.map((v, j) => (j === 0 ? 1 : (v - mean[j]!) / sd[j]!)));
  const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  for (let k = 0; k < z.length; k++) {
    const r = z[k]!;
    for (let i = 0; i < n; i++) {
      b[i] = b[i]! + r[i]! * y[k]!;
      for (let j = i; j < n; j++) A[i]![j] = A[i]![j]! + r[i]! * r[j]!;
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i]![j] = A[j]![i]!;
  for (let j = 1; j < n; j++) A[j]![j] = A[j]![j]! + penalty;
  const c = gaussSolve(A, b);
  const raw = new Array<number>(n).fill(0);
  for (let j = 1; j < n; j++) raw[j] = c[j]! / sd[j]!;
  raw[0] = c[0]!;
  for (let j = 1; j < n; j++) raw[0] = raw[0]! - raw[j]! * mean[j]!;
  return raw;
}

export interface Fit {
  coef: number[];
  labels: string[];
  n: number;
}

export function fitModel(sample: SnapshotProtocol[], asOf: string, levels: string[]): Fit {
  const designs = sample.map((p) => design(p, asOf, levels));
  const coef = ridgeFit(designs.map((d) => d.x), sample.map(response));
  return { coef, labels: designs[0]?.labels ?? ['intercept'], n: sample.length };
}

export function predict(fit: Fit, x: number[]): number {
  let sum = 0;
  for (let i = 0; i < fit.coef.length; i++) sum += fit.coef[i]! * (x[i] ?? 0);
  return sum;
}

export function coefTable(fit: Fit): Coef[] {
  return fit.labels.map((label, i) => ({ key: coefKey(label), label, value: round(fit.coef[i] ?? 0) }));
}

/** Pearson r squared, 0 when either series is flat. */
export function r2(actual: number[], predicted: number[]): number {
  const n = Math.min(actual.length, predicted.length);
  if (n < 2) return 0;
  let ma = 0;
  let mp = 0;
  for (let i = 0; i < n; i++) {
    ma += actual[i]!;
    mp += predicted[i]!;
  }
  ma /= n;
  mp /= n;
  let ap = 0;
  let aa = 0;
  let pp = 0;
  for (let i = 0; i < n; i++) {
    const da = actual[i]! - ma;
    const dp = predicted[i]! - mp;
    ap += da * dp;
    aa += da * da;
    pp += dp * dp;
  }
  if (aa <= 0 || pp <= 0) return 0;
  return (ap * ap) / (aa * pp);
}

/** R squared as 1 - SSE/SST, the honest scale for a prediction that can be a constant. */
export function r2sse(actual: number[], predicted: number[]): number {
  const n = Math.min(actual.length, predicted.length);
  if (n < 2) return 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += actual[i]!;
  mean /= n;
  let sse = 0;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    sse += (actual[i]! - predicted[i]!) ** 2;
    sst += (actual[i]! - mean) ** 2;
  }
  return sst <= 0 ? 0 : 1 - sse / sst;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Quantile by linear interpolation on a sorted copy. */
export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const at = (s.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
}

export interface RoundScore {
  round: string;
  fit_on: string;
  test_on: string;
  n_fit: number;
  n_test: number;
  r2: number;
  median_abs_log_error: number;
}

export interface HeldOut {
  rounds: RoundScore[];
  residuals: { round: string; e: number[]; actual: number[]; predicted: number[] }[];
}

/**
 * Two held-out rounds: sort by category then slug, split by index parity, fit one half and
 * score the other, then swap. Fixed rule, no randomness.
 */
export function heldOut(sample: SnapshotProtocol[], asOf: string, levels: string[]): HeldOut {
  const sorted = [...sample].sort((a, b) => {
    const ca = a.category ?? 'Other';
    const cb = b.category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });
  const A: SnapshotProtocol[] = [];
  const B: SnapshotProtocol[] = [];
  sorted.forEach((p, i) => (i % 2 === 0 ? A : B).push(p));
  const rounds: RoundScore[] = [];
  const residuals: HeldOut['residuals'] = [];
  const pairs: [SnapshotProtocol[], SnapshotProtocol[], string, string, string][] = [
    [A, B, 'round 1', 'parity A', 'parity B'],
    [B, A, 'round 2', 'parity B', 'parity A'],
  ];
  for (const [train, test, name, fitOn, testOn] of pairs) {
    const fit = fitModel(train, asOf, levels);
    const actual = test.map(response);
    const predicted = test.map((p) => predict(fit, design(p, asOf, levels).x));
    const e = actual.map((y, i) => y - predicted[i]!);
    rounds.push({
      round: name,
      fit_on: fitOn,
      test_on: testOn,
      n_fit: train.length,
      n_test: test.length,
      r2: round(r2(actual, predicted)),
      median_abs_log_error: round(median(e.map(Math.abs))),
    });
    residuals.push({ round: name, e, actual, predicted });
  }
  return { rounds, residuals };
}

// ---------------------------------------------------------------- odds

export const bandOf = (tvl: number): number => Math.floor(log10(tvl) / BAND_DEX);

export interface Odds {
  odds: number;
  peers: number;
  tokens: number;
  scope: string;
  band: string;
}

function countTokens(group: SnapshotProtocol[]): { peers: number; tokens: number } {
  let tokens = 0;
  for (const p of group) if (hasTokenRecord(p)) tokens++;
  return { peers: group.length, tokens };
}

/**
 * The smoothed share of a peer group that records a token: (tokens + 1) / (peers + 2). The group
 * is the same category in the same TVL band; if that holds fewer than 8 protocols the search
 * widens, category then band then the whole snapshot. `skip` leaves one protocol out (Brier).
 */
export function launchOdds(p: SnapshotProtocol, universe: SnapshotProtocol[], skip?: string): Odds {
  const category = p.category ?? 'Other';
  const band = bandOf(p.tvl_usd);
  const pool = skip === undefined ? universe : universe.filter((q) => q.slug !== skip);
  const cat = (q: SnapshotProtocol): boolean => (q.category ?? 'Other') === category;
  const bnd = (q: SnapshotProtocol): boolean => bandOf(q.tvl_usd) === band;
  const groups: { scope: string; keep: (q: SnapshotProtocol) => boolean }[] = [
    { scope: 'category and size band', keep: (q) => cat(q) && bnd(q) },
    { scope: 'category, all sizes', keep: cat },
    { scope: 'size band, all categories', keep: bnd },
    { scope: 'whole snapshot', keep: () => true },
  ];
  let chosen = groups[3]!;
  let counts = { peers: 0, tokens: 0 };
  for (const g of groups) {
    const found = countTokens(pool.filter(g.keep));
    if (found.peers >= MIN_PEERS || g === groups[3]) {
      chosen = g;
      counts = found;
      break;
    }
  }
  const low = 10 ** (band * BAND_DEX) / 1e6;
  const high = 10 ** ((band + 1) * BAND_DEX) / 1e6;
  return {
    odds: round((counts.tokens + 1) / (counts.peers + 2)),
    peers: counts.peers,
    tokens: counts.tokens,
    scope: chosen.scope,
    band: `$${shortNumber(low)}M to $${shortNumber(high)}M`,
  };
}

function shortNumber(v: number): string {
  if (v >= 1e6) return `${round(v / 1e6, 1)}M`;
  if (v >= 1e3) return `${round(v / 1e3, 1)}K`;
  return `${Math.round(v)}`;
}

/** Compact dollars for prose: $2.34B, $180.0M, $420K. */
export function formatUsd(v: number): string {
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${Math.round(v)}`;
}

// ---------------------------------------------------------------- scoring

export interface Contribution {
  key: string;
  label: string;
  log10: number;
  factor: number;
}

export interface Score {
  fitted: number;
  log10Fitted: number;
  odds: Odds;
  implied: number;
  age: number | null;
  growth: number;
  chains: number;
  contributions: Contribution[];
}

export function scoreProtocol(p: SnapshotProtocol, asOf: string, fit: Fit, levels: string[], universe: SnapshotProtocol[]): Score {
  const d = design(p, asOf, levels);
  const contributions = d.x.map((x, i) => {
    const log = fit.coef[i]! * x;
    return { key: coefKey(fit.labels[i]!), label: fit.labels[i]!, log10: round(log), factor: round(10 ** log, 4) };
  });
  const logFitted = predict(fit, d.x);
  const fitted = Math.min(FITTED_CAP, 10 ** logFitted);
  const odds = launchOdds(p, universe);
  return {
    fitted: Math.max(1, Math.round(fitted)),
    log10Fitted: round(logFitted),
    odds,
    implied: Math.max(1, Math.round(fitted * odds.odds)),
    age: d.age,
    growth: round(d.growth),
    chains: d.chains,
    contributions,
  };
}

// ---------------------------------------------------------------- evidence

export interface EvidenceRow {
  variable: string;
  baseline: number;
  loo: number;
  walk_forward: number;
  status: 'kept' | 'tested' | 'not kept';
  note: string;
}

export interface Evidence {
  rows: EvidenceRow[];
  flat: number;
  full_loo: number;
  full_wf: number;
  full_wf_miss: number;
  walk_forward_folds: number;
  brier_model: number;
  brier_base: number;
  base_rate: number;
  harden_round1: number;
  harden_round2: number;
  range_low: number;
  range_high: number;
  range_10: number;
  range_90: number;
  honesty: number;
  range_low_fit: number;
  range_high_fit: number;
}

interface Block {
  variable: string;
  cols: number[] | 'control';
  note: string;
}

/** The control block keeps the growth design but swaps in the next protocol's growth. */
const CONTROL_COLS = [0, 2, 11];

const BASE_COLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

function blockDesigns(sample: SnapshotProtocol[], asOf: string, levels: string[], block: Block, shifted: Map<string, number>): number[][] {
  return sample.map((p) => {
    const control = block.cols === 'control';
    const growth = control ? shifted.get(p.slug) : undefined;
    const x = design(p, asOf, levels, growth).x;
    const cols: number[] = block.cols === 'control' ? CONTROL_COLS : block.cols;
    return cols.map((c) => x[c] ?? 0);
  });
}

function blockFit(rows: number[][], y: number[]): Fit {
  const coef = ridgeFit(rows, y);
  return { coef, labels: rows[0]?.map((_, i) => `b${i}`) ?? [], n: rows.length };
}

function scoreRows(fit: Fit, rows: number[][]): number[] {
  return rows.map((r) => {
    let s = 0;
    for (let i = 0; i < fit.coef.length; i++) s += fit.coef[i]! * (r[i] ?? 0);
    return s;
  });
}

/** Leave-one-out predictions for a block, refit on the other 127 priced protocols each time. */
function looPredictions(rows: number[][], y: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const trainX = rows.filter((_, k) => k !== i);
    const trainY = y.filter((_, k) => k !== i);
    const fit = blockFit(trainX, trainY);
    out.push(scoreRows(fit, [rows[i]!])[0]!);
  }
  return out;
}

/** Expanding-window walk-forward predictions: five time-ordered folds, train on all before each. */
function walkForwardPredictions(sample: SnapshotProtocol[], rows: number[][], y: number[], folds = 5): (number | undefined)[] {
  const order = sample
    .map((p, i) => ({ p, i, at: p.listed_at === null ? '9999-99-99' : p.listed_at }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.p.slug < b.p.slug ? -1 : 1));
  const n = order.length;
  const predictions: number[] = [];
  for (let f = 0; f < folds; f++) {
    const start = Math.floor((n * (f + 1)) / (folds + 1));
    const end = Math.floor((n * (f + 2)) / (folds + 1));
    const trainIdx = order.slice(0, start).map((o) => o.i);
    const testIdx = order.slice(start, end).map((o) => o.i);
    if (trainIdx.length < 25 || testIdx.length === 0) continue;
    const fit = blockFit(trainIdx.map((i) => rows[i]!), trainIdx.map((i) => y[i]!));
    const pred = scoreRows(fit, testIdx.map((i) => rows[i]!));
    testIdx.forEach((idx, k) => {
      predictions[idx] = pred[k]!;
    });
  }
  return predictions;
}

/** The (actual, predicted) pairs a walk-forward run produced, in protocol order. */
function pairedActuals(y: number[], predictions: (number | undefined)[]): { actual: number[]; predicted: number[] } {
  const actual: number[] = [];
  const predicted: number[] = [];
  for (let i = 0; i < y.length; i++) {
    const p = predictions[i];
    if (p !== undefined) {
      actual.push(y[i]!);
      predicted.push(p);
    }
  }
  return { actual, predicted };
}

/** Brier score of the peer odds against the record, and of the flat base rate. */
export function brier(snapshot: Snapshot): { model: number; base: number; baseRate: number } {
  let model = 0;
  let base = 0;
  let tokens = 0;
  for (const p of snapshot.protocols) {
    const actual = hasTokenRecord(p) ? 1 : 0;
    tokens += actual;
    model += (launchOdds(p, snapshot.protocols, p.slug).odds - actual) ** 2;
  }
  const rate = tokens / snapshot.protocols.length;
  for (const p of snapshot.protocols) base += (rate - (hasTokenRecord(p) ? 1 : 0)) ** 2;
  return { model: round(model / snapshot.protocols.length), base: round(base / snapshot.protocols.length), baseRate: round(rate) };
}

/** Variables the evidence panel tests, each a standalone model against the flat baseline. */
function evidenceBlocks(levels: string[]): Block[] {
  const firstCat = 12;
  const cats = levels.map((_, i) => firstCat + i);
  return [
    { variable: 'Flat median multiple', cols: [0], note: 'no variable: one constant for every protocol' },
    { variable: 'Size curve, ln TVL', cols: [0, 1, 5, 6], note: 'TVL with its squared and cubed log terms' },
    { variable: 'Family effect - Ridge', cols: BASE_COLS, note: 'all continuous terms, shrunk by the ridge penalty' },
    { variable: 'Category effect - Ridge', cols: [0, ...cats], note: 'category indicators alone on the intercept' },
    { variable: '7-Day TVL Growth', cols: [0, 2, 11], note: 'growth and its square' },
    { variable: 'Age, Years Listed', cols: [0, 3], note: 'log10 of 1 + age in years' },
    { variable: 'Chain Count, ln', cols: [0, 4, 7], note: 'chain count and its square' },
    { variable: 'Control: Growth of Another Row', cols: 'control', note: 'growth swapped with the next protocol: a signal that should not survive' },
  ];
}

/** Fit every block, score it in-sample, leave-one-out and walk-forward. */
export function buildEvidence(sample: SnapshotProtocol[], asOf: string, levels: string[], snapshot: Snapshot): Evidence {
  const sortedBySlug = [...sample].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const shifted = new Map<string, number>();
  sortedBySlug.forEach((p, i) => shifted.set(p.slug, finite(sortedBySlug[(i + 1) % sortedBySlug.length]!.change_7d, 0)));
  const y = sample.map(response);
  const rows: EvidenceRow[] = [];
  let flatLoo = 0;
  let flatIn = 0;
  for (const block of evidenceBlocks(levels)) {
    const x = blockDesigns(sample, asOf, levels, block, shifted);
    const fit = blockFit(x, y);
    const inSample = round(r2sse(y, scoreRows(fit, x)));
    const loo = round(r2sse(y, looPredictions(x, y)));
    const wfPred = walkForwardPredictions(sample, x, y);
    const pair = pairedActuals(y, wfPred);
    const wf = round(r2sse(pair.actual, pair.predicted));
    if (block.variable === 'Flat median multiple') {
      flatLoo = loo;
      flatIn = inSample;
    }
    const gainL = loo - flatLoo;
    const gainW = wf - flatLoo;
    const status: EvidenceRow['status'] = gainL >= 0.02 && gainW >= 0.02 ? 'kept' : gainL >= 0.02 || gainW >= 0.02 ? 'tested' : 'not kept';
    rows.push({ variable: block.variable, baseline: inSample, loo, walk_forward: wf, status, note: block.note });
  }

  // The full 21-column model, scored the same way, for the headline walk-forward miss.
  const allCols = design(sample[0]!, asOf, levels).x.map((_, i) => i);
  const fullX = blockDesigns(sample, asOf, levels, { variable: 'full', cols: allCols, note: '' }, shifted);
  const fullLoo = round(r2sse(y, looPredictions(fullX, y)));
  const fullWfPred = pairedActuals(y, walkForwardPredictions(sample, fullX, y));
  const fullWf = round(r2sse(fullWfPred.actual, fullWfPred.predicted));
  const fullMiss = round(median(fullWfPred.actual.map((a, i) => Math.abs(a - fullWfPred.predicted[i]!))));

  const ho = heldOut(sample, asOf, levels);
  const one = ho.residuals[0]!;
  const two = ho.residuals[1]!;
  const q10 = quantile(one.e, 0.1);
  const q25 = quantile(one.e, 0.25);
  const q75 = quantile(one.e, 0.75);
  const q90 = quantile(one.e, 0.9);
  const covers = (actual: number[], predicted: number[], lo: number, hi: number): number => {
    let inside = 0;
    for (let i = 0; i < actual.length; i++) if (actual[i]! >= predicted[i]! + lo && actual[i]! <= predicted[i]! + hi) inside++;
    return inside / actual.length;
  };
  const c1 = covers(two.actual, two.predicted, q10, q90);
  const c2 = covers(one.actual, one.predicted, quantile(two.e, 0.1), quantile(two.e, 0.9));
  const b = brier(snapshot);
  return {
    rows,
    flat: flatIn,
    full_loo: fullLoo,
    full_wf: fullWf,
    full_wf_miss: fullMiss,
    walk_forward_folds: 5,
    brier_model: b.model,
    brier_base: b.base,
    base_rate: b.baseRate,
    harden_round1: round(c1),
    harden_round2: round(c2),
    range_low: round(q25),
    range_high: round(q75),
    range_10: round(q10),
    range_90: round(q90),
    honesty: round((c1 + c2) / 2),
    range_low_fit: round(q25),
    range_high_fit: round(q75),
  };
}

// ---------------------------------------------------------------- the model document

export const MODEL_VERSION = 'log-value-ridge-2';

export interface ModelDoc {
  version: string;
  response: string;
  features: string[];
  design: {
    age_fallback: number;
    growth_clip_low: number;
    growth_clip_high: number;
    band_dex: number;
    min_peers: number;
    min_category_level: number;
    fitted_cap: number;
    ridge_penalty: number;
    drop_pool_share: number;
  };
  levels: string[];
  coeffs: Coef[];
  validation: RoundScore[];
  evidence: Evidence;
  split_rule: string;
  odds_rule: string;
  n_train: number;
  in_sample_r2: number;
}

export interface ModelState {
  fit: Fit;
  levels: string[];
  doc: ModelDoc;
}

export function fitSnapshot(snapshot: Snapshot): ModelState {
  const sample = snapshot.protocols.filter(isPriced);
  const levels = categoryLevels(sample);
  const fit = fitModel(sample, snapshot.as_of, levels);
  const ho = heldOut(sample, snapshot.as_of, levels);
  const actual = sample.map(response);
  const predicted = sample.map((p) => predict(fit, design(p, snapshot.as_of, levels).x));
  const evidence = buildEvidence(sample, snapshot.as_of, levels, snapshot);
  const doc: ModelDoc = {
    version: MODEL_VERSION,
    response: 'log10 of the token market cap in US dollars',
    features: [
      'log10 TVL',
      'seven-day TVL change, clipped and scaled',
      'log10 of age in years',
      'log10 of chain count',
      'squared and cubed log10 TVL',
      'squared seven-day change',
      'squared log10 chain count',
      'log10 TVL crossed with age, seven-day change and chain count',
      'category indicators',
    ],
    design: {
      age_fallback: AGE_FALLBACK,
      growth_clip_low: GROWTH_CLIP_LOW,
      growth_clip_high: GROWTH_CLIP_HIGH,
      band_dex: BAND_DEX,
      min_peers: MIN_PEERS,
      min_category_level: MIN_CATEGORY_LEVEL,
      fitted_cap: FITTED_CAP,
      ridge_penalty: RIDGE_PENALTY,
      drop_pool_share: DROP_POOL_SHARE,
    },
    levels,
    coeffs: coefTable(fit),
    validation: ho.rounds,
    evidence,
    split_rule:
      'priced token-bearing protocols sorted by category and then by slug, split by index parity into parity A and parity B; each round fits one half and scores the other, so every category appears in both halves',
    odds_rule:
      'share of the peer group that records a token, smoothed as (tokens + 1) / (peers + 2); the group is the same category in the same TVL band, widening to the category, then the band, then the whole snapshot until it holds at least the minimum peers',
    n_train: fit.n,
    in_sample_r2: round(r2(actual, predicted)),
  };
  return { fit, levels, doc };
}

// ---------------------------------------------------------------- protocol accounting

export interface AccountingLine {
  key: string;
  label: string;
  count: number;
  tone: string;
}

/** One bucket per protocol, nine buckets, summing to the whole snapshot. */
export function accounting(snapshot: Snapshot): AccountingLine[] {
  const watch = new Set(snapshot.watchlist);
  const buckets: Record<string, number> = {
    watchlist: 0,
    early: 0,
    offlist: 0,
    priced: 0,
    uncapped: 0,
    bridge: 0,
    staking: 0,
    exchange: 0,
    versioned: 0,
  };
  for (const p of snapshot.protocols) {
    // Ranked comes first: a bridge or staking protocol below the floor is still ranked as early,
    // so the "Out" buckets only explain protocols the board does not rank.
    if (isPriced(p)) buckets.priced!++;
    else if (hasTokenRecord(p)) buckets.uncapped!++;
    else if (watch.has(p.slug)) buckets.watchlist!++;
    else if (isRankable(p) && p.tvl_usd < snapshot.floor_usd) buckets.early!++;
    else if (p.category === 'CEX' || EXCHANGE_PREFIX.test(p.name)) buckets.exchange!++;
    else if (VERSIONED.test(p.name) || WRAPPED.test(p.name)) buckets.versioned!++;
    else if (p.category === 'Bridge' || p.category === 'Canonical Bridge') buckets.bridge!++;
    else if (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC') buckets.staking!++;
    else buckets.offlist!++;
  }
  const order: [string, string, string][] = [
    ['watchlist', 'Ranked - Watchlist', 'violet'],
    ['early', 'Ranked - Early, Below the Floor', 'blue'],
    ['offlist', 'Ranked - Off-list, Parent Recorded', 'cyan'],
    ['priced', 'Token Trades - Priced Comp', 'green'],
    ['uncapped', 'Token Recorded - No Usable Cap', 'teal'],
    ['bridge', 'Out - Bridge', 'yellow'],
    ['staking', 'Out - Liquid Staking', 'orange'],
    ['exchange', 'Out - Exchange', 'red'],
    ['versioned', 'Out - Versioned or Wrapped', 'slate'],
  ];
  return order.map(([key, label, tone]) => ({ key, label, count: buckets[key]!, tone }));
}

// ---------------------------------------------------------------- farm economics

/** Modelled drop pool as a share of implied value. An assumption, printed on the page. */
export const DROP_POOL_SHARE = 0.001;

export interface FarmParams {
  deposit: number;
  dropShare: number;
  horizonWeeks: number;
  txFee: number;
  withdrawFeePct: number;
  timeHours: number;
}

export const DEFAULT_PARAMS: FarmParams = {
  deposit: 3000,
  dropShare: 0.07,
  horizonWeeks: 12,
  txFee: 22,
  withdrawFeePct: 0.005,
  timeHours: 12,
};

export interface FarmEconomics {
  atRisk: number;
  fees: number;
  drop: number;
  net: number;
  perHour: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  breakEvenShare: number;
  breakEvenOdds: number;
  grossReturn: number;
  netReturn: number;
  explanation: string;
}

/** Expected token drop for one protocol, in dollars, at a deposit and a drop share. */
export function farmEconomics(implied: number, odds: number, p: FarmParams = DEFAULT_PARAMS): FarmEconomics {
  const pool = implied * DROP_POOL_SHARE;
  const drop = odds * p.dropShare * pool * (p.deposit / 3000);
  const fees = p.txFee + p.withdrawFeePct * p.deposit;
  const net = drop - fees;
  const perHour = net / Math.max(0.1, p.timeHours);
  const verdict: FarmEconomics['verdict'] = net >= 150 && perHour >= 8 ? 'FARM' : net >= 25 ? 'MARGINAL' : 'SKIP';
  const breakEvenShare = drop > 0 ? (fees / (odds * pool * (p.deposit / 3000))) : 1;
  const breakEvenOdds = p.dropShare > 0 ? fees / (p.dropShare * pool * (p.deposit / 3000)) : 1;
  const explanation =
    verdict === 'FARM'
      ? `At a $${p.deposit.toLocaleString('en-US')} deposit and ${Math.round(p.dropShare * 1000) / 10}% drop share the modelled drop is $${Math.round(drop).toLocaleString('en-US')} before $${Math.round(fees).toLocaleString('en-US')} of fees, so the net clears the farm bar of $150 and $8 an hour. The odds come from ${Math.round(odds * 100)}% of the peer record, not a promise.`
      : verdict === 'MARGINAL'
        ? `The modelled net is $${Math.round(net).toLocaleString('en-US')}: positive, but under the $150 and $8-per-hour bar. Farm only if the position earns its own yield while it waits.`
        : `The modelled net is $${Math.round(net).toLocaleString('en-US')}, so fees and time are not covered at this size. Skip, or wait for a larger drop share.`;
  return {
    atRisk: p.deposit,
    fees: Math.round(fees),
    drop: Math.round(drop),
    net: Math.round(net),
    perHour: round(perHour, 1),
    verdict,
    breakEvenShare: round(breakEvenShare),
    breakEvenOdds: round(breakEvenOdds),
    grossReturn: round(drop / p.deposit),
    netReturn: round(net / p.deposit),
    explanation,
  };
}

/** T-bill, stablecoin and other-DeFi annual rates used by the benchmark panel. */
export const BENCHMARKS = { tbill: 0.045, stable: 0.08, defi: 0.12, cash: 0 };

// ---------------------------------------------------------------- farm steps

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one gate-shaped string: action, cost and time, 20 to 600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and read the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains[0] ?? 'its main chain';
}

function capitalFor(tvl: number): number {
  if (tvl >= 5e9) return 250;
  if (tvl >= 1e9) return 150;
  if (tvl >= 1e8) return 100;
  return 50;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  if (/lend|cdp|collateral/.test(c)) return `Supply $${capital} of USDC to ${p.name} on ${chain} and keep the position open.`;
  if (/dex|yield|farm/.test(c)) return `Provide $${capital} of liquidity to ${p.name}'s deepest pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${p.name} and use the funds inside its app.`;
  if (/staking|restak/.test(c)) return `Stake $${capital} of the chain's staking asset through ${p.name} and keep the receipt.`;
  if (/perpetual|derivative/.test(c)) return `Deposit $${capital} of USDC as margin on ${p.name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${p.name}.`;
  if (/curator|allocator/.test(c)) return `Deposit $${capital} into a ${p.name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${p.name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${p.name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${p.name} on ${chain} and keep the position open.`;
}

/** Ten concrete steps derived only from the protocol's record and its score. */
export function farmSteps(p: SnapshotProtocol, score: Score): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p.tvl_usd);
  const eta = score.age === null ? 30 : score.age < 180 ? 60 : score.age < 365 ? 45 : 30;
  const gas = capital >= 150 ? 8 : 4;
  const pct = Math.round(score.odds.odds * 100);
  const hold = `Hold the position for at least ${eta} days so activity spans more than one snapshot; the protocol has run ${score.age === null ? 'an unrecorded period' : `${score.age} days`} with no token on record.`;
  return [
    { text: `SETUP: open a fresh wallet on ${chain} holding only the $${capital} you plan to farm, and write its seed phrase on paper.`, cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
    { text: `VERIFY: open ${p.name}'s official site from a saved bookmark and compare the contract address with its own documentation.`, cost: 'no fee to read the records', time: '10 minutes' },
    { text: `FUND: transfer $${capital} of USDC to the burner${p.chains.length > 1 ? ` even though ${p.name} counts TVL on ${p.chains.length} chains` : ''}, keeping about $${gas} of gas on ${chain}.`, cost: `$${capital} of capital plus about $${gas} of gas`, time: '10 minutes' },
    { text: `RISK: read the audits, the admin-key setup and the oracle ${p.name} uses, and note who can pause or upgrade the contract before you deposit.`, cost: 'no fee to read', time: '20 minutes' },
    { text: actionFor(p, capital, chain), cost: `$${capital} at risk plus gas`, time: '15 minutes to place' },
    { text: `DEEPEN: open ${p.name}'s points or rewards page and do only the eligible actions it lists in its own words; skip anything that asks for a seed phrase.`, cost: 'a few dollars of gas', time: '15 minutes' },
    { text: `CADENCE: keep one small weekly action so the position spans more than one reading. The snapshot records ${score.odds.tokens} tokens among ${score.odds.peers} peers (${score.odds.scope}), about ${pct}% odds.`, cost: 'a few dollars of gas a week', time: 'weekly' },
    { text: hold, cost: `the $${capital} stays in the position`, time: `${eta} days` },
    { text: `WATCH: log the wallet, entry date, TVL and every transaction; re-read the ${formatUsd(score.fitted)} fitted value if TVL falls 30% from entry.`, cost: 'no fee to watch', time: '5 minutes a week' },
    { text: `EXIT: withdraw at the planned horizon, or earlier if the record turns SKIP. Claim any allocation only from ${p.name}'s own published page and never pay to claim.`, cost: 'the withdrawal fee once', time: '10 minutes' },
  ];
}

// ---------------------------------------------------------------- the board

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  tier: 'watchlist' | 'early';
  implied_value_usd: number;
  peer_odds: number;
  peer_group: { peers: number; tokens: number; scope: string; band: string };
  value_range: { p10: number; p25: number; p75: number; p90: number };
  model: { version: string; fitted_value_usd: number; log10_fitted_value: number; contributions: Contribution[] };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  listed_at: string | null;
  tier: RadarRow['tier'];
  implied_value_usd: number;
  fitted_value_usd: number;
  peer_odds: number;
  peers: number;
  peer_tokens: number;
  p10: number;
  p25: number;
  p75: number;
  p90: number;
  verdict: FarmEconomics['verdict'];
  net: number;
  per_hour: number;
  fees: number;
  drop: number;
  farm_steps: string[];
}

export interface PricedRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelDoc;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  priced: PricedRow[];
  accounting: AccountingLine[];
  defaults: FarmParams;
  benchmarks: typeof BENCHMARKS;
}

/** The ranked rows: the watchlist floor plus every rankable pre-token protocol below the floor. */
export function buildBoard(snapshot: Snapshot, state: ModelState): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => ({ p, score: scoreProtocol(p, snapshot.as_of, state.fit, state.levels, snapshot.protocols) }));
  scored.sort((a, b) => b.score.implied - a.score.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const ev = state.doc.evidence;
  const watch = new Set(snapshot.watchlist);
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.score.age,
    tier: watch.has(s.p.slug) ? 'watchlist' : 'early',
    implied_value_usd: s.score.implied,
    peer_odds: s.score.odds.odds,
    peer_group: { peers: s.score.odds.peers, tokens: s.score.odds.tokens, scope: s.score.odds.scope, band: s.score.odds.band },
    value_range: {
      p10: Math.max(1, Math.round(s.score.implied * 10 ** ev.range_10)),
      p25: Math.max(1, Math.round(s.score.implied * 10 ** ev.range_low)),
      p75: Math.max(1, Math.round(s.score.implied * 10 ** ev.range_high)),
      p90: Math.max(1, Math.round(s.score.implied * 10 ** ev.range_90)),
    },
    model: {
      version: MODEL_VERSION,
      fitted_value_usd: s.score.fitted,
      log10_fitted_value: s.score.log10Fitted,
      contributions: s.score.contributions,
    },
    farm_steps: farmSteps(s.p, s.score).map(stepText),
  }));
}

/** The priced comps, by market cap, as facts the detail page compares against. */
export function pricedRows(snapshot: Snapshot): PricedRow[] {
  return snapshot.protocols
    .filter((p) => isPriced(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd }));
}

export function radarRow(row: BoardRow): RadarRow {
  const e = farmEconomics(row.implied_value_usd, row.peer_odds);
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    age_days: row.age_days,
    listed_at: row.listed_at,
    tier: row.tier,
    implied_value_usd: row.implied_value_usd,
    fitted_value_usd: row.model.fitted_value_usd,
    peer_odds: row.peer_odds,
    peers: row.peer_group.peers,
    peer_tokens: row.peer_group.tokens,
    p10: row.value_range.p10,
    p25: row.value_range.p25,
    p75: row.value_range.p75,
    p90: row.value_range.p90,
    verdict: e.verdict,
    net: e.net,
    per_hour: e.perHour,
    fees: e.fees,
    drop: e.drop,
    farm_steps: row.farm_steps,
  };
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData; state: ModelState } {
  const state = fitSnapshot(snapshot);
  const board = buildBoard(snapshot, state);
  const priced = pricedRows(snapshot);
  const early = board.filter((r) => r.tier === 'early').length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source.replace(/https?:\/\/\S+/g, '').trim(),
    floor_usd: snapshot.floor_usd,
    model: state.doc,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: priced.length,
    rows: board.map(radarRow),
    priced,
    accounting: accounting(snapshot),
    defaults: DEFAULT_PARAMS,
    benchmarks: BENCHMARKS,
  };
  return { board, radar, state };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside the gate's 100 to 4000`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i}`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'all implied values are equal';
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.implied_value_usd > 1e14) return `${r.slug} is past the gate's implied-value cap`;
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// ---------------------------------------------------------------- snapshot parsing

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}
