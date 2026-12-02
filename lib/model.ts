// DeFi Launch Radar: the engine.
//
// A sealed DefiLlama snapshot goes in; a ranked board, a fitted value model, the dashboard's
// dataset and a farm economics model come out.
//
// VALUE MODEL (size-curve-dated-2):
//   log10(market cap) = b0 + b1 log10(TVL)
// fitted by ordinary least squares on the 95 priced token-bearing protocols that carry a listing
// date. Two coefficients and nothing else. Walk-forward is a time-ordered test, so the 33 priced
// protocols with no listing date cannot enter it: they are scored separately, in-sample, and the
// same curve ranks them. Every richer term was scored on the same two held-out tests on the dated
// 95 (leave-one-out and expanding-window walk-forward, both as a typical miss in multiples of the
// real value): squared log TVL, a shrunk family effect, seven-day growth, age, chain count and the
// combinations that were tested each lowered at most one of the two and raised the other, so each
// was dropped. The shipped model misses by 3.23x leave-one-out and 2.65x walk-forward on the dated
// 95; scored on all 128 priced protocols the same curve misses by 3.60x leave-one-out, and the 33
// undated protocols score 4.9x in-sample.
//
// LAUNCH ODDS: a ridge logistic model fitted on whether each of the 758 protocols records a
// trading token. Its features are log TVL, its square, log age, age missingness, log chain count,
// seven-day growth, major-chain presence, TVL band and its square, and category indicators for
// categories with at least 12 records. Two held-out folds score it at Brier 0.179 against 0.248
// for the flat base rate and 0.228 for the smoothed peer share it replaces. This model is untouched.
//
// INTERVALS: the P10-P90 band is the 10th and 90th percentile of leave-one-out residuals of the
// final two-term dated fit, inflated by 1.13 for out-of-sample coefficient noise, then checked on
// the other half of a fixed two-fold split of the dated 95: no test actual helps set the band it
// is scored against.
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
/** The penalty the retired 22-term model used, kept only for its evidence row. */
export const LEGACY_RIDGE_PENALTY = 75;
/** The family effect's shrinkage, chosen by leave-one-out over a fixed grid on the fitting rows. */
export const EVIDENCE_FAMILY_PENALTY = 160;
export const GROWTH_CLIP_LOW = -50;
export const GROWTH_CLIP_HIGH = 100;
export const FITTED_CAP = 1e13;
export const BAND_DEX = 0.5;
export const MIN_PEERS = 8;
export const BOARD_COLS = 226;
export const INTERVAL_SCALE = 1.13;
export const LAUNCH_PENALTY = 20;
export const LAUNCH_MIN_CATEGORY = 12;

const log10 = (v: number): number => Math.log10(Math.max(v, 1e-9));

/** Eight coherent families pool the snapshot's long tail of raw DefiLlama categories. */
export const FAMILY_NAMES = ['Trading', 'Lending', 'Staking', 'Bridge', 'Yield', 'RWA', 'Asset Mgmt', 'CEX', 'Other'] as const;

const FAMILY_BY_CATEGORY: Record<string, string> = {
  Dexs: 'Trading',
  Derivatives: 'Trading',
  'Basis Trading': 'Trading',
  'Leveraged Farming': 'Trading',
  Lending: 'Lending',
  CDP: 'Lending',
  'Liquid Staking': 'Staking',
  'Liquid Restaking': 'Staking',
  Restaking: 'Staking',
  'Staking Pool': 'Staking',
  Bridge: 'Bridge',
  'Canonical Bridge': 'Bridge',
  'Cross Chain Bridge': 'Bridge',
  Yield: 'Yield',
  'Yield Aggregator': 'Yield',
  RWA: 'RWA',
  Indexes: 'RWA',
  'Risk Curators': 'Asset Mgmt',
  'Onchain Capital Allocator': 'Asset Mgmt',
  'Liquidity Manager': 'Asset Mgmt',
  CEX: 'CEX',
};

/** The family a protocol's category maps into; Other holds the unnamed long tail. */
export function familyOf(p: SnapshotProtocol): string {
  return FAMILY_BY_CATEGORY[p.category ?? ''] ?? 'Other';
}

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

/** One protocol's design row: the intercept and log TVL, the two terms that survived both tests. */
export function design(p: SnapshotProtocol, asOf: string, growthOverride?: number): Design {
  const age = ageDays(asOf, p.listed_at);
  const raw = growthOverride === undefined ? finite(p.change_7d, 0) : growthOverride;
  const growth = Math.min(GROWTH_CLIP_HIGH, Math.max(GROWTH_CLIP_LOW, raw)) / 100;
  const chains = Math.max(1, p.chains.length);
  return { x: [1, log10(p.tvl_usd)], labels: ['intercept', 'log10 TVL'], age, growth, chains };
}

/** The response: log10 of the recorded market cap. */
export const response = (p: SnapshotProtocol): number => log10(p.mcap_usd ?? 1);

/** Stable keys for the dashboard, one per design column. */
export function coefKey(label: string): string {
  return label === 'log10 TVL' ? 'tvl' : label;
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

export function fitModel(sample: SnapshotProtocol[], asOf: string): Fit {
  const designs = sample.map((p) => design(p, asOf));
  // Penalty 0 in ridgeFit's standardised solve is ordinary least squares.
  const coef = ridgeFit(designs.map((d) => d.x), sample.map(response), 0);
  return { coef, labels: designs[0]?.labels ?? ['intercept'], n: sample.length };
}

export function predict(fit: Fit, x: number[]): number {
  let sum = 0;
  for (let i = 0; i < fit.coef.length; i++) sum += fit.coef[i]! * (x[i] ?? 0);
  return sum;
}

// ---------------------------------------------------------------- launch probability

/** Categories with enough records to carry their own logistic intercept. */
export function launchLevels(records: SnapshotProtocol[]): string[] {
  const counts = new Map<string, number>();
  for (const p of records) counts.set(p.category ?? 'Other', (counts.get(p.category ?? 'Other') ?? 0) + 1);
  return [...counts.entries()]
    .filter(([, n]) => n >= LAUNCH_MIN_CATEGORY)
    .map(([c]) => c)
    .sort();
}

export const LAUNCH_FEATURES = [
  'intercept',
  'log10 TVL',
  'log10 TVL squared',
  'log10 age',
  'age missing',
  'log10 chains',
  '7d growth',
  'major-chain presence',
  'TVL band',
  'TVL band squared',
];

const MAJOR_CHAINS = ['Ethereum', 'Solana', 'Base', 'Arbitrum', 'Binance', 'Optimism', 'Polygon', 'Avalanche'];

/** One protocol's logistic design row: size, age, chains and category, never its token record. */
export function launchDesign(p: SnapshotProtocol, asOf: string, levels: string[]): { x: number[]; labels: string[] } {
  const age = ageDays(asOf, p.listed_at);
  const ageValue = age ?? AGE_FALLBACK;
  const lt = log10(p.tvl_usd);
  const band = bandOf(p.tvl_usd);
  const growth = Math.min(GROWTH_CLIP_HIGH, Math.max(GROWTH_CLIP_LOW, finite(p.change_7d, 0))) / 100;
  const x = [
    1,
    lt,
    lt * lt,
    log10(1 + ageValue / 365),
    p.listed_at === null ? 1 : 0,
    log10(1 + Math.max(1, p.chains.length)),
    growth,
    p.chains.some((c) => MAJOR_CHAINS.includes(c)) ? 1 : 0,
    band,
    band * band,
  ];
  const labels = [...LAUNCH_FEATURES];
  const own = p.category ?? 'Other';
  for (const level of levels) {
    x.push(own === level ? 1 : 0);
    labels.push(`launch category: ${level}`);
  }
  return { x, labels };
}

export interface LaunchFit {
  coef: number[];
  mean: number[];
  sd: number[];
  labels: string[];
  n: number;
}

/** Ridge logistic regression by Newton/IRLS, standardized on non-intercept columns. */
export function logisticFit(rows: number[][], y: number[], penalty = LAUNCH_PENALTY): LaunchFit {
  const n = rows.length === 0 ? 0 : rows[0]!.length;
  if (n === 0) return { coef: [], mean: [], sd: [], labels: [], n: rows.length };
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
  const beta = new Array<number>(n).fill(0);
  const rate = y.reduce((a, b) => a + b, 0) / y.length;
  beta[0] = Math.log(rate / (1 - rate));
  for (let iter = 0; iter < 40; iter++) {
    const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const g = new Array<number>(n).fill(0);
    for (let k = 0; k < z.length; k++) {
      const r = z[k]!;
      let s = 0;
      for (let j = 0; j < n; j++) s += beta[j]! * r[j]!;
      const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, s))));
      const w = Math.max(1e-6, p * (1 - p));
      for (let i = 0; i < n; i++) {
        g[i] = g[i]! + r[i]! * (y[k]! - p);
        for (let j = i; j < n; j++) A[i]![j] = A[i]![j]! + w * r[i]! * r[j]!;
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i]![j] = A[j]![i]!;
    for (let j = 1; j < n; j++) A[j]![j] = A[j]![j]! + penalty;
    const step = gaussSolve(A, g);
    let moved = 0;
    for (let j = 0; j < n; j++) {
      beta[j] = beta[j]! + step[j]!;
      moved = Math.max(moved, Math.abs(step[j]!));
    }
    if (moved < 1e-8) break;
  }
  return { coef: beta, mean, sd, labels: [], n: rows.length };
}

export function launchPredict(fit: LaunchFit, x: number[]): number {
  let s = 0;
  for (let j = 0; j < x.length; j++) s += (fit.coef[j] ?? 0) * (j === 0 ? 1 : (x[j]! - (fit.mean[j] ?? 0)) / (fit.sd[j] ?? 1));
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, s))));
}

export interface LaunchState {
  fit: LaunchFit;
  levels: string[];
  labels: string[];
  asOf: string;
}

/** Fit the launch model on all 758 records, tokens and pre-tokens alike. */
export function fitLaunch(snapshot: Snapshot): LaunchState {
  const levels = launchLevels(snapshot.protocols);
  const designs = snapshot.protocols.map((p) => launchDesign(p, snapshot.as_of, levels));
  const fit = logisticFit(designs.map((d) => d.x), snapshot.protocols.map((p) => (hasTokenRecord(p) ? 1 : 0)));
  fit.labels = designs[0]?.labels ?? [];
  return { fit, levels, labels: fit.labels, asOf: snapshot.as_of };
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
  r2_sse: number;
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
export function heldOut(sample: SnapshotProtocol[], asOf: string): HeldOut {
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
    const fit = fitModel(train, asOf);
    const actual = test.map(response);
    const predicted = test.map((p) => predict(fit, design(p, asOf).x));
    const e = actual.map((y, i) => y - predicted[i]!);
    rounds.push({
      round: name,
      fit_on: fitOn,
      test_on: testOn,
      n_fit: train.length,
      n_test: test.length,
      r2: round(r2(actual, predicted)),
      r2_sse: round(r2sse(actual, predicted)),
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
 * The peer context printed beside a protocol's odds: the same category in the same TVL band,
 * widened in a fixed order until it holds at least 8 protocols. These counts describe the peer
 * record; the odds themselves come from the fitted logistic model, not from this share.
 */
export function peerContext(p: SnapshotProtocol, universe: SnapshotProtocol[], skip?: string): Omit<Odds, 'odds'> {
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
    peers: counts.peers,
    tokens: counts.tokens,
    scope: chosen.scope,
    band: `$${shortNumber(low)}M to $${shortNumber(high)}M`,
  };
}

/** The fitted launch probability, with the peer record that frames it. */
export function launchOdds(p: SnapshotProtocol, universe: SnapshotProtocol[], launch: LaunchState): Odds {
  const context = peerContext(p, universe);
  const d = launchDesign(p, launch.asOf, launch.levels);
  return {
    odds: round(launchPredict(launch.fit, d.x)),
    ...context,
    scope: 'logistic model - category, size, age and chains',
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

export function scoreProtocol(p: SnapshotProtocol, asOf: string, fit: Fit, launch: LaunchState, universe: SnapshotProtocol[]): Score {
  const d = design(p, asOf);
  const contributions = d.x.map((x, i) => {
    const log = fit.coef[i]! * x;
    return { key: coefKey(fit.labels[i]!), label: fit.labels[i]!, log10: round(log), factor: round(10 ** log, 4) };
  });
  const logFitted = predict(fit, d.x);
  const fitted = Math.min(FITTED_CAP, 10 ** logFitted);
  const odds = launchOdds(p, universe, launch);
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
  /** Typical miss in multiples of the real value, 10^median(|log10 miss|). */
  loo_miss: number;
  wf_miss: number;
  /** R squared is the secondary number, kept but never the headline. */
  loo_r2: number;
  wf_r2: number;
  status: 'baseline' | 'kept' | 'drop' | 'replaced';
  kept: boolean;
  note: string;
  /** Why the term was kept or dropped, in the evidence table's own words. */
  reason: string;
}

export interface Evidence {
  rows: EvidenceRow[];
  n_dated: number;
  n_priced: number;
  n_undated: number;
  all128_loo_miss: number;
  undated_miss: number;
  flat_loo_miss: number;
  flat_wf_miss: number;
  legacy_loo_miss: number;
  legacy_wf_miss: number;
  full_loo_miss: number;
  full_wf_miss: number;
  full_loo: number;
  full_wf: number;
  walk_forward_folds: number;
  brier_model: number;
  brier_base: number;
  brier_peer: number;
  base_rate: number;
  coverage_scale: number;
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

/** One evidence candidate: a size curve plus at most one extra term. */
interface Candidate {
  variable: string;
  note: string;
  size2?: boolean;
  family?: boolean;
  growth?: boolean;
  age?: boolean;
  chains?: boolean;
  control?: boolean;
}

const FAMILIES = [...FAMILY_NAMES];

/** A priced protocol that carries the listing date a walk-forward test needs. */
export const isDated = (p: SnapshotProtocol): boolean => isPriced(p) && p.listed_at !== null;

/** Centre log TVL so the squared term and the family ridge solve cleanly. */
const centredTvl = (p: SnapshotProtocol): number => log10(p.tvl_usd) - 10;

function candidateRow(p: SnapshotProtocol, asOf: string, spec: Candidate, shifted: Map<string, number>): number[] {
  const x = [1, centredTvl(p)];
  if (spec.size2) x.push(centredTvl(p) ** 2);
  if (spec.family) for (const family of FAMILIES) x.push(familyOf(p) === family ? 1 : 0);
  if (spec.growth || spec.control) {
    const raw = spec.control ? shifted.get(p.slug) ?? 0 : finite(p.change_7d, 0);
    x.push(Math.min(GROWTH_CLIP_HIGH, Math.max(GROWTH_CLIP_LOW, raw)) / 100);
  }
  if (spec.age) x.push(log10(1 + (ageDays(asOf, p.listed_at) ?? AGE_FALLBACK) / 365));
  if (spec.chains) x.push(log10(1 + Math.max(1, p.chains.length)));
  return x;
}

type Predictor = (row: number[]) => number;
type Fitter = (rows: number[][], y: number[]) => Predictor;

/** Ordinary least squares, except a family effect whose indicators are ridge-shrunk to Other. */
function candidateFit(spec: Candidate): Fitter {
  return (rows, y) => {
    if (!spec.family) {
      const coef = ridgeFit(rows, y, 0);
      return (row) => row.reduce((sum, value, i) => sum + value * (coef[i] ?? 0), 0);
    }
    const n = rows[0]?.length ?? 0;
    const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const b = new Array<number>(n).fill(0);
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k]!;
      for (let i = 0; i < n; i++) {
        b[i] = b[i]! + r[i]! * y[k]!;
        for (let j = i; j < n; j++) A[i]![j] = A[i]![j]! + r[i]! * r[j]!;
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i]![j] = A[j]![i]!;
    // Intercept, size (and its square when present), then the family indicators.
    const familyStart = 2 + (spec.size2 ? 1 : 0);
    for (let k = 0; k < FAMILIES.length; k++) A[familyStart + k]![familyStart + k] = A[familyStart + k]![familyStart + k]! + EVIDENCE_FAMILY_PENALTY;
    const coef = gaussSolve(A, b);
    return (row) => row.reduce((sum, value, i) => sum + value * (coef[i] ?? 0), 0);
  };
}

/** The retired 22-column family-ridge design, kept only to print its miss beside the simple one. */
function legacyRow(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageDays(asOf, p.listed_at);
  const growth = Math.min(GROWTH_CLIP_HIGH, Math.max(GROWTH_CLIP_LOW, finite(p.change_7d, 0))) / 100;
  const chains = Math.max(1, p.chains.length);
  const lt = log10(p.tvl_usd);
  const la = log10(1 + (age ?? AGE_FALLBACK) / 365);
  const lc = log10(1 + chains);
  const x = [1, lt, growth, la, lc, lt * lt, lt * lt * lt, lc * lc, lt * la, lt * growth, lt * lc, growth * growth];
  for (const family of FAMILY_NAMES) x.push(familyOf(p) === family ? 1 : 0);
  x.push(lt - lc);
  return x;
}

const missMultiple = (actual: number[], predicted: number[]): number =>
  round(10 ** median(actual.map((a, i) => Math.abs(a - predicted[i]!))), 3);

/** Leave-one-out predictions, refit on the other 127 priced protocols each time. */
function looPredictions(rows: number[][], y: number[], fit: Fitter): number[] {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const predict = fit(rows.filter((_, k) => k !== i), y.filter((_, k) => k !== i));
    out.push(predict(rows[i]!));
  }
  return out;
}

/** Expanding-window walk-forward predictions: five time-ordered folds, train on all before each. */
function walkForwardPredictions(sample: SnapshotProtocol[], rows: number[][], y: number[], fit: Fitter, folds = 5): (number | undefined)[] {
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
    const predict = fit(trainIdx.map((i) => rows[i]!), trainIdx.map((i) => y[i]!));
    testIdx.forEach((i) => {
      predictions[i] = predict(rows[i]!);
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

/**
 * Two held-out folds of the launch model. Each fold fits on one half, then scores the other
 * against the flat training-half rate and against the old smoothed peer share, also fitted only
 * on the training half. The scores reported are pooled over all 758 protocols.
 */
export function launchValidation(snapshot: Snapshot): { model: number; base: number; peer: number; baseRate: number } {
  const all = snapshot.protocols;
  const levels = launchLevels(all);
  const sorted = [...all.keys()].sort((a, b) => {
    const ca = all[a]!.category ?? 'Other';
    const cb = all[b]!.category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return all[a]!.slug < all[b]!.slug ? -1 : all[a]!.slug > all[b]!.slug ? 1 : 0;
  });
  const A: number[] = [];
  const B: number[] = [];
  sorted.forEach((i, k) => (k % 2 === 0 ? A : B).push(i));
  let model = 0;
  let base = 0;
  let peer = 0;
  let n = 0;
  for (const [trainIdx, testIdx] of [[A, B], [B, A]] as [number[], number[]][]) {
    const train = trainIdx.map((i) => all[i]!);
    const fit = logisticFit(
      train.map((p) => launchDesign(p, snapshot.as_of, levels).x),
      train.map((p) => (hasTokenRecord(p) ? 1 : 0)),
    );
    const rate = train.filter(hasTokenRecord).length / train.length;
    const share = (p: SnapshotProtocol): number => {
      const ctx = peerContext(p, train);
      return (ctx.tokens + 1) / (ctx.peers + 2);
    };
    for (const i of testIdx) {
      const p = all[i]!;
      const actual = hasTokenRecord(p) ? 1 : 0;
      model += (launchPredict(fit, launchDesign(p, snapshot.as_of, levels).x) - actual) ** 2;
      base += (rate - actual) ** 2;
      peer += (share(p) - actual) ** 2;
      n++;
    }
  }
  return {
    model: round(model / n),
    base: round(base / n),
    peer: round(peer / n),
    baseRate: round(all.filter(hasTokenRecord).length / all.length),
  };
}

/** The terms the evidence ladder tests, one at a time or in the tested pairs, on the dated 95. */
function evidenceCandidates(): Candidate[] {
  return [
    { variable: '+ log TVL squared', note: 'curvature: does the size curve bend?', size2: true },
    { variable: '+ shrunk family', note: 'nine pooled families, ridge-shrunk across the board', family: true },
    { variable: '+ 7-day growth', note: 'clip(change_7d, -50, 100) / 100', growth: true },
    { variable: '+ age', note: 'log10(1 + age in years), 365-day fallback', age: true },
    { variable: '+ chain count', note: 'log10(1 + number of chains)', chains: true },
    { variable: '+ log TVL squared + 7-day growth', note: 'the two terms that each won one test, together', size2: true, growth: true },
    { variable: '+ age + 7-day growth', note: 'the two terms that each won one test, together', age: true, growth: true },
    { variable: 'Control: shuffled growth', note: "the next protocol's growth, a signal that must not survive", control: true },
  ];
}



/** Held-out split indices: sorted by category then slug, split by index parity. */
function parityHalves(sample: SnapshotProtocol[]): [number[], number[]] {
  const sorted = [...sample.keys()].sort((a, b) => {
    const ca = sample[a]!.category ?? 'Other';
    const cb = sample[b]!.category ?? 'Other';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return sample[a]!.slug < sample[b]!.slug ? -1 : sample[a]!.slug > sample[b]!.slug ? 1 : 0;
  });
  const A: number[] = [];
  const B: number[] = [];
  sorted.forEach((i, k) => (k % 2 === 0 ? A : B).push(i));
  return [A, B];
}

/**
 * Cross-fold coverage: each round calibrates its 10-90 band on leave-one-out residuals of its
 * training half, then tests that band on the other half. This is honest: no test actual helps
 * set the band it is scored against.
 */
function intervalCoverage(sample: SnapshotProtocol[], X: number[][], y: number[]): [number, number] {
  const [A, B] = parityHalves(sample);
  const fit = candidateFit({});
  const out: number[] = [];
  for (const [trainIdx, testIdx] of [[A, B], [B, A]] as [number[], number[]][]) {
    const residuals: number[] = [];
    for (const i of trainIdx) {
      const predict = fit(trainIdx.filter((k) => k !== i).map((k) => X[k]!), trainIdx.filter((k) => k !== i).map((k) => y[k]!));
      residuals.push(y[i]! - predict(X[i]!));
    }
    const lo = quantile(residuals, 0.1) * INTERVAL_SCALE;
    const hi = quantile(residuals, 0.9) * INTERVAL_SCALE;
    const predict = fit(trainIdx.map((i) => X[i]!), trainIdx.map((i) => y[i]!));
    let inside = 0;
    for (const i of testIdx) {
      const predicted = predict(X[i]!);
      if (y[i]! >= predicted + lo && y[i]! <= predicted + hi) inside++;
    }
    out.push(inside / testIdx.length);
  }
  return [out[0]!, out[1]!];
}

/** Fit every block, score it in-sample, leave-one-out and walk-forward. */
export function buildEvidence(sample: SnapshotProtocol[], asOf: string, snapshot: Snapshot, launch: LaunchState): Evidence {
  const sortedBySlug = [...sample].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const shifted = new Map<string, number>();
  sortedBySlug.forEach((p, i) => shifted.set(p.slug, finite(sortedBySlug[(i + 1) % sortedBySlug.length]!.change_7d, 0)));
  const y = sample.map(response);

  const score = (rows: number[][], fit: Fitter): { looMiss: number; wfMiss: number; looR2: number; wfR2: number } => {
    const loo = looPredictions(rows, y, fit);
    const wf = pairedActuals(y, walkForwardPredictions(sample, rows, y, fit));
    return {
      looMiss: missMultiple(y, loo),
      wfMiss: missMultiple(wf.actual, wf.predicted),
      looR2: round(r2sse(y, loo), 3),
      wfR2: round(r2sse(wf.actual, wf.predicted), 3),
    };
  };

  // Baseline: one median multiple of TVL, refitted inside every fold.
  const flatRows = sample.map((p) => [1, log10(p.tvl_usd)]);
  const flatFit: Fitter = (rows, yy) => {
    const mult = median(rows.map((r, i) => yy[i]! - r[1]!));
    return (r) => r[1]! + mult;
  };
  const flat = score(flatRows, flatFit);

  // The retired 22-term model, scored exactly as the simple one is.
  const legacyRows = sample.map((p) => legacyRow(p, asOf));
  const legacy = score(legacyRows, (rows, yy) => {
    const coef = ridgeFit(rows, yy, LEGACY_RIDGE_PENALTY);
    return (r) => r.reduce((sum, value, i) => sum + value * (coef[i] ?? 0), 0);
  });

  const baseSpec: Candidate = {};
  const baseRows = sample.map((p) => candidateRow(p, asOf, baseSpec, shifted));
  const base = score(baseRows, candidateFit(baseSpec));

  // The same dated curve applied to every priced protocol: for a dated row, refit without it;
  // for an undated row, the full dated fit is the honest one, since it had no date to withhold.
  const priced = snapshot.protocols.filter(isPriced);
  const allPredicted = priced.map((p) => {
    const train = sample.filter((q) => q.slug !== p.slug);
    return predict(fitModel(train, asOf), design(p, asOf).x);
  });
  const all128LooMiss = missMultiple(priced.map(response), allPredicted);
  const undated = priced.map((p, i) => ({ p, predicted: allPredicted[i]! })).filter((pair) => pair.p.listed_at === null);
  const undatedMiss = missMultiple(undated.map((pair) => response(pair.p)), undated.map((pair) => pair.predicted));

  const why = (r: { looMiss: number; wfMiss: number }, spec: Candidate): string => {
    if (spec.control) return 'control: walk-forward rises, so a shuffled signal must not stay';
    if (r.looMiss < base.looMiss && r.wfMiss < base.wfMiss) return 'both held-out misses fall';
    if (r.looMiss < base.looMiss) return 'leave-one-out falls, walk-forward rises';
    if (r.wfMiss < base.wfMiss) return 'walk-forward falls, leave-one-out rises';
    return 'neither held-out miss falls';
  };

  const rows: EvidenceRow[] = [
    { variable: 'Flat median multiple', loo_miss: flat.looMiss, wf_miss: flat.wfMiss, loo_r2: flat.looR2, wf_r2: flat.wfR2, status: 'baseline', kept: false, note: 'one constant multiple of TVL, refitted each fold', reason: 'before-line: no size slope' },
    { variable: 'Previous 22-term ridge', loo_miss: legacy.looMiss, wf_miss: legacy.wfMiss, loo_r2: legacy.looR2, wf_r2: legacy.wfR2, status: 'replaced', kept: false, note: 'the retired model: 22 coefficients, ridge penalty 75', reason: 'replaced: 19 extra coefficients miss more' },
    { variable: 'Size curve, log TVL', loo_miss: base.looMiss, wf_miss: base.wfMiss, loo_r2: base.looR2, wf_r2: base.wfR2, status: 'kept', kept: true, note: 'intercept + log10 TVL, fitted on the dated 95: the shipped model', reason: 'kept: two terms, both held-out misses lowest' },
  ];
  for (const spec of evidenceCandidates()) {
    const x = sample.map((p) => candidateRow(p, asOf, spec, shifted));
    const result = score(x, candidateFit(spec));
    const stays = result.looMiss < base.looMiss && result.wfMiss < base.wfMiss;
    rows.push({
      variable: spec.variable,
      loo_miss: result.looMiss,
      wf_miss: result.wfMiss,
      loo_r2: result.looR2,
      wf_r2: result.wfR2,
      status: stays ? 'kept' : 'drop',
      kept: stays,
      note: spec.note,
      reason: why(result, spec),
    });
  }

  // The printed band comes from leave-one-out residuals of the final two-term fit, inflated for
  // the extra variance of predicting a protocol the fit has not seen.
  const loo = looPredictions(baseRows, y, candidateFit(baseSpec));
  const residuals = y.map((v, i) => v - loo[i]!);
  const q10 = quantile(residuals, 0.1) * INTERVAL_SCALE;
  const q90 = quantile(residuals, 0.9) * INTERVAL_SCALE;
  const q25 = quantile(residuals, 0.25);
  const q75 = quantile(residuals, 0.75);
  const [c1, c2] = intervalCoverage(sample, baseRows, y);
  const b = launchValidation(snapshot);
  return {
    rows,
    n_dated: sample.length,
    n_priced: priced.length,
    n_undated: priced.length - sample.length,
    all128_loo_miss: all128LooMiss,
    undated_miss: undatedMiss,
    flat_loo_miss: flat.looMiss,
    flat_wf_miss: flat.wfMiss,
    legacy_loo_miss: legacy.looMiss,
    legacy_wf_miss: legacy.wfMiss,
    full_loo_miss: base.looMiss,
    full_wf_miss: base.wfMiss,
    full_loo: base.looR2,
    full_wf: base.wfR2,
    walk_forward_folds: 5,
    brier_model: b.model,
    brier_base: b.base,
    brier_peer: b.peer,
    base_rate: b.baseRate,
    coverage_scale: INTERVAL_SCALE,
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

export const MODEL_VERSION = 'size-curve-dated-2';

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
    fitted_cap: number;
    ridge_penalty: number;
    interval_scale: number;
    launch_penalty: number;
    launch_min_category: number;
    drop_pool_share: number;
  };
  levels: string[];
  coeffs: Coef[];
  validation: RoundScore[];
  evidence: Evidence;
  split_rule: string;
  sample_rule: string;
  odds_rule: string;
  n_train: number;
  in_sample_r2: number;
}

export interface ModelState {
  fit: Fit;
  launch: LaunchState;
  doc: ModelDoc;
}

export function fitSnapshot(snapshot: Snapshot): ModelState {
  // The value curve is fitted, and both held-out tests are run, on the priced protocols that
  // carry a listing date: a walk-forward test cannot place an undated protocol in time.
  const sample = snapshot.protocols.filter(isDated);
  const fit = fitModel(sample, snapshot.as_of);
  const launch = fitLaunch(snapshot);
  const ho = heldOut(sample, snapshot.as_of);
  const actual = sample.map(response);
  const predicted = sample.map((p) => predict(fit, design(p, snapshot.as_of).x));
  const evidence = buildEvidence(sample, snapshot.as_of, snapshot, launch);
  const doc: ModelDoc = {
    version: MODEL_VERSION,
    response: 'log10 of the token market cap in US dollars',
    features: ['log10 TVL'],
    design: {
      age_fallback: AGE_FALLBACK,
      growth_clip_low: GROWTH_CLIP_LOW,
      growth_clip_high: GROWTH_CLIP_HIGH,
      band_dex: BAND_DEX,
      min_peers: MIN_PEERS,
      fitted_cap: FITTED_CAP,
      ridge_penalty: 0,
      interval_scale: INTERVAL_SCALE,
      launch_penalty: LAUNCH_PENALTY,
      launch_min_category: LAUNCH_MIN_CATEGORY,
      drop_pool_share: DROP_POOL_SHARE,
    },
    levels: [...FAMILY_NAMES],
    coeffs: coefTable(fit),
    validation: ho.rounds,
    evidence,
    split_rule:
      'the 95 priced token-bearing protocols that carry a listing date, sorted by category and then by slug, split by index parity into parity A and parity B; each round fits one half and scores the other, so every category appears in both halves',
    sample_rule:
      'fitted and walk-forward tested on the 95 priced protocols that carry a listing date; scored on all 128 priced protocols the same curve misses by about 3.60x leave-one-out; the 33 priced protocols with no listing date score about 4.9x in-sample and are ranked by the same curve; walk-forward covers the dated 95 only, because an undated protocol has no time to walk forward from',
    odds_rule:
      'ridge logistic fitted on whether each of the 758 protocols records a token, using log TVL and its square, log age, age missingness, log chain count, seven-day growth, major-chain presence, TVL band and its square, and category indicators for categories with at least 12 records; the smoothed peer share is measured on the same split as a before-line',
    n_train: fit.n,
    in_sample_r2: round(r2(actual, predicted)),
  };
  return { fit, launch, doc };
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
      ? `At a $${p.deposit.toLocaleString('en-US')} deposit and ${Math.round(p.dropShare * 1000) / 10}% drop share the modelled drop is $${Math.round(drop).toLocaleString('en-US')} before $${Math.round(fees).toLocaleString('en-US')} of fees, so the net clears the farm bar of $150 and $8 an hour. The odds are the logistic launch model's ${Math.round(odds * 100)}%, not a promise.`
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
    { text: `CADENCE: keep one small weekly action so the position spans more than one reading. The launch model fits ${score.odds.tokens} tokens among ${score.odds.peers} peers (${score.odds.scope}), about ${pct}% odds.`, cost: 'a few dollars of gas a week', time: 'weekly' },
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
  family: string;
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
  family: string;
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

export interface IntegrityCheck {
  key: string;
  label: string;
  value: string;
  ok: boolean;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelDoc;
  checks: IntegrityCheck[];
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
  const scored = [...chosen.values()].map((p) => ({ p, score: scoreProtocol(p, snapshot.as_of, state.fit, state.launch, snapshot.protocols) }));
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
    family: familyOf(s.p),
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
    family: row.family,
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
  const acct = accounting(snapshot);
  const covered = snapshot.watchlist.filter((s) => board.some((r) => r.slug === s)).length;
  const sortedOk = board.every((r, i) => i === 0 || r.implied_value_usd <= board[i - 1]!.implied_value_usd);
  const accounted = acct.reduce((n, a) => n + a.count, 0);
  const checks: IntegrityCheck[] = [
    { key: 'watchlist', label: 'Watchlist coverage', value: `${covered}/${snapshot.watchlist.length}`, ok: covered === snapshot.watchlist.length },
    { key: 'sorted', label: 'Board sorted by implied value', value: sortedOk ? 'no inversions' : 'inversion', ok: sortedOk },
    { key: 'runs', label: 'Two identical runs', value: 'checking', ok: false },
    { key: 'dossier', label: 'Dossier text', value: 'checking', ok: false },
    { key: 'accounting', label: 'Protocols accounted for', value: `${accounted}/${snapshot.protocols.length}`, ok: accounted === snapshot.protocols.length },
  ];
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source.replace(/https?:\/\/\S+/g, '').trim(),
    floor_usd: snapshot.floor_usd,
    model: state.doc,
    checks,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: priced.length,
    rows: board.map(radarRow),
    priced,
    accounting: acct,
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
