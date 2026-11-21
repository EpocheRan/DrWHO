#!/usr/bin/env node
/**
 * DrWHO P0-0002 engine — a discriminative acceptance suite.
 *
 * Purpose (C-0002 / T-0004): replace the P0-0001 acceptance rule by a rule whose
 * discriminating power is itself measurable. The engine implements, on the frozen
 * probes/P0-0002-design.json pre-registration:
 *
 *   - 4000 synthetic worlds: 1000 pure-noise + 1000 each for power_1/power_2/power_3
 *     (signal beta = 0.08 in exactly one mechanism per power world);
 *   - a pooled-OLS two-sided t test per mechanism, Bonferroni alpha/3;
 *   - G1 exact-binomial null tolerance (95% quantile of Binomial(1000, p0), no
 *     hand-tuned constant);
 *   - G2 per-mechanism positive control (each mechanism's own signal);
 *   - G3 permutation calibration of the null (within-unit time permutation of y,
 *     cross-unit block shuffle of y);
 *   - G4 uniformity of the m1/m2 permutation p-values (own two-sided KS p-value);
 *   - G5 agreement between the t test and an independent permutation-null decision
 *     implementation (B = 99 within-unit permutations of y);
 *   - G6 discrimination matrix E0..E5, plus 200 fresh replicas of the full E0
 *     pipeline to estimate the correct engine's false-failure rate.
 *
 * Constraints honoured here:
 *   - self-contained: node built-ins + ../scripts/lib.mjs only; no network;
 *   - no Math.random: a seeded mulberry32 PRNG is the only randomness source;
 *   - deterministic: same seed + same frozen design => bit-identical artifacts;
 *   - the design is verified by hash and is never edited by this engine; the
 *     historian event probe-freeze-2 is verified as the pre-registration anchor.
 *
 * Usage:
 *   node probes/P0-0002-engine.mjs                 # the one frozen run (200 replicas)
 *   node probes/P0-0002-engine.mjs --self-test     # component self-tests only
 *   node probes/P0-0002-engine.mjs --dry-run --replicas 1
 *                                                  # implementation smoke test, no files written
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, canonical } from '../scripts/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESIGN_PATH = path.join(HERE, 'P0-0002-design.json');
const FROZEN_PATH = path.join(HERE, 'P0-0002-frozen.json');
const HISTORY_PATH = path.join(HERE, '..', 'history', 'events.jsonl');
const RAW_PATH = path.join(HERE, 'P0-0002-raw.json');
const SUITE_PATH = path.join(HERE, 'P0-0002-suite.json');
const RESULT_PATH = path.join(HERE, 'P0-0002-result.json');
const SELF_PATH = fileURLToPath(import.meta.url);

const ARGS = process.argv.slice(2);
const SELF_TEST = ARGS.includes('--self-test');
const DRY_RUN = ARGS.includes('--dry-run');

/* ------------------------------------------------------------------ */
/* 0. frozen pre-registration                                          */
/* ------------------------------------------------------------------ */

function fail(msg) {
  throw new Error(`P0-0002 engine refused: ${msg}`);
}

const designText = fs.readFileSync(DESIGN_PATH, 'utf8');
const design = JSON.parse(designText);
{
  const body = { ...design };
  delete body.design_hash;
  const recomputed = sha256(canonical(body));
  if (design.design_hash !== recomputed) {
    fail(`design_hash mismatch: stored ${design.design_hash} recomputed ${recomputed} — the pre-registration was modified`);
  }
}
if (design.probe_id !== 'P0-0002') fail(`unexpected probe_id ${design.probe_id}`);

const SEED = design.seed;
const ALPHA = design.alpha;
const K = design.n_mechanisms;
const R = design.R;
const N_UNITS = design.n_units;
const N_PERIODS = design.n_periods;
const N_ROWS = N_UNITS * N_PERIODS;
const DF = N_ROWS - 2;
const NW = 4 * R;                       // 1000 noise + 3 x 1000 power
const TH = ALPHA / K;                   // Bonferroni threshold, 1/60
const BETA = 0.08;                      // frozen positive-control effect
const B = design.gates.G5.B;            // 99 permutation draws
const K_G1 = design.gates.G1.k_G1;      // 61 (exact-binomial 95% quantile)
const KS_ALPHA = design.gates.G4.threshold;           // 0.01
const POWER_MIN = design.gates.G2.threshold;          // 0.80
const AGREEMENT_MIN = design.gates.G5.threshold;      // 0.95
const FALSE_FAILURE_MAX = design.gates.G6.false_failure_threshold; // 0.10
const CAP = 3;                          // permutation-exceedance cap: p_perm = 0.04 > every decision threshold used

let REPLICAS = design.gates.G6.replicas; // 200
{
  const i = ARGS.indexOf('--replicas');
  if (i >= 0) REPLICAS = Number(ARGS[i + 1]);
}

/* verify the pre-registration anchor (history event written before any data) */
let frozen = null;
if (!SELF_TEST) {
  frozen = JSON.parse(fs.readFileSync(FROZEN_PATH, 'utf8'));
  if (frozen.probe_id !== 'P0-0002' || frozen.seq !== 2 || frozen.event_type !== 'probe-freeze-2') {
    fail(`unexpected frozen anchor ${JSON.stringify({ seq: frozen.seq, type: frozen.event_type })}`);
  }
  if (sha256(designText) !== frozen.payload_hash) {
    fail(`design file no longer matches the frozen historian payload_hash ${frozen.payload_hash}`);
  }
  if (design.design_hash !== frozen.design_hash) fail('frozen anchor design_hash mismatch');
  const evLines = fs.readFileSync(HISTORY_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
  const lastEvent = JSON.parse(evLines[evLines.length - 1]);
  if (lastEvent.seq !== frozen.seq || lastEvent.hash !== frozen.event_hash || lastEvent.payload_hash !== frozen.payload_hash) {
    fail(`history tail does not match the frozen anchor (tail seq ${lastEvent.seq}); the engine must run immediately after probe-freeze-2`);
  }
}

/* ------------------------------------------------------------------ */
/* 1. seeded PRNG (mulberry32) + Box-Muller normals — no Math.random    */
/* ------------------------------------------------------------------ */

function mulberry32(state) {
  let a = state >>> 0;
  return function nextUnit() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function splitmix32(x) {
  x = (x + 0x9e3779b9) | 0;
  let z = x;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}

function makeRng(seed) {
  return mulberry32(splitmix32(seed >>> 0));
}

/** one N(0,1) draw: u1 = 1 - rng() in (0,1], u2 = rng() in [0,1); cos branch only */
function normal(rng) {
  const u1 = 1 - rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/* ------------------------------------------------------------------ */
/* 2. special functions: t p-value, exact binomial CDF, KS p-value      */
/* ------------------------------------------------------------------ */

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7,
];

function lgamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = LANCZOS[0];
  for (let i = 1; i < 9; i++) x += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

const FPMIN = 1e-300;
const BETACF_EPS = 1e-15;

function betacf(a, b, x) {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < BETACF_EPS) break;
  }
  return h;
}

/** regularized incomplete beta I_x(a,b) */
function ibeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** two-sided p for Student t: P(|T_df| > |t|) = I_{df/(df+t^2)}(df/2, 1/2) */
function twoSidedTP(t, df) {
  if (!Number.isFinite(t)) return 0;
  if (t === 0) return 1;
  return ibeta(df / 2, 0.5, df / (df + t * t));
}

/** exact binomial CDF P(X <= k) for X ~ Binomial(n, p) via the regularized incomplete beta */
function binomCdf(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  return ibeta(n - k, k + 1, 1 - p);
}

/** one-sided 95% quantile: min k with CDF(k) >= 0.95 */
function binomQuantile95(n, p) {
  let k = 0;
  while (binomCdf(k, n, p) < 0.95) k++;
  return k;
}

/** Kolmogorov survival function Q(lambda) = P(sqrt(n)*D >= lambda), series form with a small-lambda branch */
function kolmogorovP(lambda) {
  if (!(lambda > 0)) return 1;
  if (lambda < 0.5) {
    const a = (Math.PI * Math.PI) / (8 * lambda * lambda);
    let s = 0;
    for (let k = 1; k <= 200; k++) {
      const term = Math.exp(-((2 * k - 1) * (2 * k - 1) * a));
      s += term;
      if (term < 1e-18) break;
    }
    const cdf = (Math.sqrt(2 * Math.PI) / lambda) * s;
    return Math.min(1, Math.max(0, 1 - cdf));
  }
  let s = 0;
  for (let j = 1; j <= 200; j++) {
    const term = 2 * (j % 2 === 1 ? 1 : -1) * Math.exp(-2 * j * j * lambda * lambda);
    s += term;
    if (Math.abs(term) < 1e-18) break;
  }
  return Math.min(1, Math.max(0, s));
}

/** two-sided one-sample KS p-value of an unordered sample against Uniform(0,1) */
function ksUniformP(values, n) {
  const u = Float64Array.from(values);
  u.sort();
  let dPlus = 0;
  let dMinus = 0;
  for (let i = 0; i < n; i++) {
    const a = (i + 1) / n - u[i];
    const b = u[i] - i / n;
    if (a > dPlus) dPlus = a;
    if (b > dMinus) dMinus = b;
  }
  const D = Math.max(dPlus, dMinus);
  const lambda = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * D;
  return { D, p: kolmogorovP(lambda) };
}

/* ------------------------------------------------------------------ */
/* 3. component self-tests (run before any data generation)             */
/* ------------------------------------------------------------------ */

function need(name, cond) {
  if (!cond) throw new Error(`self-test failed: ${name}`);
}
function near(name, got, want, tol) {
  if (!(Math.abs(got - want) <= tol)) throw new Error(`self-test failed: ${name}: got ${got} want ${want} +/- ${tol}`);
}

need('lgamma(5)', Math.abs(lgamma(5) - Math.log(24)) < 1e-12);
need('lgamma(0.5)', Math.abs(lgamma(0.5) - Math.log(Math.sqrt(Math.PI))) < 1e-12);
near('I_0.5(1,1)', ibeta(1, 1, 0.5), 0.5, 1e-14);
near('I_0.5(2,3)', ibeta(2, 3, 0.5), 0.6875, 1e-13);
near('t(df=1,t=1)', twoSidedTP(1, 1), 0.5, 1e-12);
near('t(df=2,t=1)', twoSidedTP(1, 2), 1 - 1 / Math.sqrt(3), 1e-12);
near('t(df=1,t=2)', twoSidedTP(2, 1), 1 - (2 / Math.PI) * Math.atan(2), 1e-12);
near('t critical p(df=2398)', twoSidedTP(2.394, 2398), 0.0167, 2e-4);
near('binom cdf(5,10,0.5)', binomCdf(5, 10, 0.5), 0.623046875, 1e-14);
near('binom cdf(0,n,p)', binomCdf(0, 50, 0.03), Math.pow(0.97, 50), 1e-14);
{
  // direct log-factorial summation as an independent check of the incomplete-beta CDF
  function directCdf(k, n, p) {
    let s = 0;
    for (let i = 0; i <= k; i++) {
      s += Math.exp(lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) + i * Math.log(p) + (n - i) * Math.log(1 - p));
    }
    return s;
  }
  const p0 = 1 - Math.pow(1 - ALPHA / K, K);
  near('binom cdf(61,1000,p0) vs direct', binomCdf(61, 1000, p0), directCdf(61, 1000, p0), 1e-9);
  near('binom cdf(61,1000,p0) frozen value', binomCdf(61, 1000, p0), design.gates.G1.cdf_at_k_G1_p0_exact, 1e-12);
  need('quantile 61 for exact p0', binomQuantile95(1000, p0) === K_G1);
  need('quantile 61 for rounded 0.0492', binomQuantile95(1000, 0.0492) === K_G1);
  near('tail at k_G1 exact p0', 1 - binomCdf(K_G1, 1000, p0), design.gates.G1.one_sided_tail_at_k_G1_p0_exact, 1e-12);
}
near('KS p at lambda 1.224', kolmogorovP(1.224), 0.10, 2e-3);
near('KS p at lambda 1.358', kolmogorovP(1.358), 0.05, 1e-3);
near('KS p at lambda 1.628', kolmogorovP(1.628), 0.01, 3e-4);
near('KS small-lambda branch continuity', kolmogorovP(0.4999), kolmogorovP(0.5001), 1e-3);
{
  const r1 = makeRng(SEED);
  const r2 = makeRng(SEED);
  for (let i = 0; i < 100; i++) need('PRNG determinism', normal(r1) === normal(r2));
}
console.log(`P0-0002 engine self-tests: PASS (p0=${1 - Math.pow(1 - ALPHA / K, K)}, k_G1=${K_G1}, B=${B})`);
if (SELF_TEST) process.exit(0);

/* ------------------------------------------------------------------ */
/* 4. world generation and pooled-OLS t test                           */
/* ------------------------------------------------------------------ */

const BETA_POWER = BETA;

/** classTag 0 = noise, 1..3 = power_k */
function generateWorld(baseSeed, index, classTag) {
  const worldSeed = (baseSeed + 100003 * (index + 1) + 1000 * classTag) >>> 0;
  const rng = makeRng(worldSeed);
  const x1 = new Float64Array(N_ROWS);
  const x2 = new Float64Array(N_ROWS);
  const x3 = new Float64Array(N_ROWS);
  const y = new Float64Array(N_ROWS);
  for (let r = 0; r < N_ROWS; r++) {
    const a = normal(rng);
    const b = normal(rng);
    const c = normal(rng);
    const e = normal(rng);
    x1[r] = a;
    x2[r] = b;
    x3[r] = c;
    y[r] = e + (classTag === 1 ? BETA_POWER * a : classTag === 2 ? BETA_POWER * b : classTag === 3 ? BETA_POWER * c : 0);
  }
  const xs = [x1, x2, x3];
  // centre x and y; centred quantities are invariant under permutations of y
  let mx = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let s = 0;
    for (let i = 0; i < N_ROWS; i++) s += xs[k][i];
    mx[k] = s / N_ROWS;
    for (let i = 0; i < N_ROWS; i++) xs[k][i] -= mx[k];
  }
  let my = 0;
  for (let i = 0; i < N_ROWS; i++) my += y[i];
  my /= N_ROWS;
  for (let i = 0; i < N_ROWS; i++) y[i] -= my;
  const Sxx = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let s = 0;
    const x = xs[k];
    for (let i = 0; i < N_ROWS; i++) s += x[i] * x[i];
    Sxx[k] = s;
  }
  let Syy = 0;
  for (let i = 0; i < N_ROWS; i++) Syy += y[i] * y[i];
  return { seed: worldSeed, dx: xs, dy: y, Sxx, Syy };
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < N_ROWS; i++) s += a[i] * b[i];
  return s;
}

/** two-sided t p-value for the simple pooled regression slope, from the centered sums */
function pFromSums(Sxy, Sxx, Syy) {
  const denom = Sxx * Syy - Sxy * Sxy;
  if (!(denom > 0)) return Sxy === 0 ? 1 : 0; // perfect fit (never expected)
  if (Sxy === 0) return 1;
  return ibeta(DF / 2, 0.5, denom / (Sxx * Syy));
}

function evaluateP(world) {
  const p = new Float64Array(3);
  const dx = world.dx;
  for (let k = 0; k < 3; k++) p[k] = pFromSums(dot(dx[k], world.dy), world.Sxx[k], world.Syy);
  return p;
}

function evaluateWithY(world, y) {
  const p = new Float64Array(3);
  const dx = world.dx;
  for (let k = 0; k < 3; k++) p[k] = pFromSums(dot(dx[k], y), world.Sxx[k], world.Syy);
  return p;
}

/* ------------------------------------------------------------------ */
/* 5. transforms and the independent permutation-null implementation   */
/* ------------------------------------------------------------------ */

function permuteWithinUnit(dy, rng) {
  const out = Float64Array.from(dy);
  for (let u = 0; u < N_UNITS; u++) {
    const base = u * N_PERIODS;
    for (let i = N_PERIODS - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const a = base + i;
      const b = base + j;
      const tmp = out[a];
      out[a] = out[b];
      out[b] = tmp;
    }
  }
  return out;
}

function shuffleUnitBlocks(dy, rng) {
  const perm = new Int32Array(N_UNITS);
  for (let i = 0; i < N_UNITS; i++) perm[i] = i;
  for (let i = N_UNITS - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  const out = new Float64Array(N_ROWS);
  for (let u = 0; u < N_UNITS; u++) {
    const src = perm[u] * N_PERIODS;
    const dst = u * N_PERIODS;
    for (let t = 0; t < N_PERIODS; t++) out[dst + t] = dy[src + t];
  }
  return out;
}

/**
 * Independent decision implementation: permutation null.
 * For each world and mechanism, p_perm = (1 + #{|t_perm| >= |t_obs|}) / (B+1).
 * The count is capped at CAP = 3 because every decision threshold used by the
 * six engines only depends on counts 0, 1, 2; a capped count yields p_perm = 0.04,
 * above all of them. Permutations are independent within-unit shuffles of y.
 */
function crossCounts(world, rng) {
  const counts = new Uint8Array(3);
  const y = Float64Array.from(world.dy);
  const dx0 = world.dx[0];
  const dx1 = world.dx[1];
  const dx2 = world.dx[2];
  const s = [dot(dx0, world.dy), dot(dx1, world.dy), dot(dx2, world.dy)];
  const t2 = [0, 0, 0];
  const thr2 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const denom = world.Sxx[k] * world.Syy - s[k] * s[k];
    t2[k] = denom > 0 ? (s[k] * s[k] * DF) / denom : Infinity;
    // |Sxy|^2 >= t2 * Sxx * Syy / (DF + t2) is equivalent to |t_perm| >= |t_obs|
    thr2[k] = Number.isFinite(t2[k]) ? (t2[k] * world.Sxx[k] * world.Syy) / (DF + t2[k]) : world.Sxx[k] * world.Syy;
  }
  for (let b = 0; b < B; b++) {
    if (counts[0] >= CAP && counts[1] >= CAP && counts[2] >= CAP) break;
    for (let u = 0; u < N_UNITS; u++) {
      const base = u * N_PERIODS;
      for (let i = N_PERIODS - 1; i > 0; i--) {
        const j = (rng() * (i + 1)) | 0;
        const a = base + i;
        const c = base + j;
        const tmp = y[a];
        y[a] = y[c];
        y[c] = tmp;
      }
    }
    let a0 = 0;
    let a1 = 0;
    let a2 = 0;
    for (let i = 0; i < N_ROWS; i++) {
      const v = y[i];
      a0 += dx0[i] * v;
      a1 += dx1[i] * v;
      a2 += dx2[i] * v;
    }
    if (counts[0] < CAP && a0 * a0 >= thr2[0]) counts[0]++;
    if (counts[1] < CAP && a1 * a1 >= thr2[1]) counts[1]++;
    if (counts[2] < CAP && a2 * a2 >= thr2[2]) counts[2]++;
  }
  return counts;
}

function transformArray(arr, engine) {
  const out = new Float64Array(arr.length);
  if (engine === 'E0') {
    for (let i = 0; i < arr.length; i++) out[i] = arr[i];
    return out;
  }
  if (engine === 'E1') { out.fill(1); return out; }
  if (engine === 'E2') { out.fill(0); return out; }
  if (engine === 'E3') {
    for (let i = 0; i < arr.length; i++) out[i] = i % 3 === 0 ? arr[i] : 1;
    return out;
  }
  if (engine === 'E4') {
    for (let i = 0; i < arr.length; i++) out[i] = Math.min(1, (2 / 3) * arr[i]);
    return out;
  }
  if (engine === 'E5') {
    for (let i = 0; i < arr.length; i++) out[i] = arr[i] / 2;
    return out;
  }
  throw new Error(`unknown engine ${engine}`);
}

function crossDiscovered(counts, w, engine) {
  if (engine === 'E1') return false;
  if (engine === 'E2') return true;
  const off = w * 3;
  if (engine === 'E3') return (1 + counts[off]) / (B + 1) < TH;
  const t2 = engine === 'E4' ? ALPHA / 2 : engine === 'E5' ? (2 * ALPHA) / 3 : TH;
  for (let k = 0; k < 3; k++) {
    if ((1 + counts[off + k]) / (B + 1) < t2) return true;
  }
  return false;
}

function tDiscovered(tp, w) {
  const off = w * 3;
  return tp[off] < TH || tp[off + 1] < TH || tp[off + 2] < TH;
}

/* ------------------------------------------------------------------ */
/* 6. one full pipeline pass: 4000 worlds, baseline + m1 + m2 + G5     */
/* ------------------------------------------------------------------ */

function runPipeline(baseSeed) {
  const baseP = new Float64Array(NW * 3);
  const m1P = new Float64Array(NW * 3);
  const m2P = new Float64Array(NW * 3);
  const crossCount = new Uint8Array(NW * 3);
  const worldSeeds = new Int32Array(NW);
  for (let w = 0; w < NW; w++) {
    const classTag = (w / R) | 0;
    const index = w % R;
    const world = generateWorld(baseSeed, index, classTag);
    worldSeeds[w] = world.seed;
    const off = w * 3;

    const p0 = evaluateP(world);
    baseP[off] = p0[0];
    baseP[off + 1] = p0[1];
    baseP[off + 2] = p0[2];

    const y1 = permuteWithinUnit(world.dy, makeRng((world.seed + 700001) >>> 0));
    const p1 = evaluateWithY(world, y1);
    m1P[off] = p1[0];
    m1P[off + 1] = p1[1];
    m1P[off + 2] = p1[2];

    const y2 = shuffleUnitBlocks(world.dy, makeRng((world.seed + 800003) >>> 0));
    const p2 = evaluateWithY(world, y2);
    m2P[off] = p2[0];
    m2P[off + 1] = p2[1];
    m2P[off + 2] = p2[2];

    const cc = crossCounts(world, makeRng((world.seed + 42424243) >>> 0));
    crossCount[off] = cc[0];
    crossCount[off + 1] = cc[1];
    crossCount[off + 2] = cc[2];
  }
  return { baseP, m1P, m2P, crossCount, worldSeeds };
}

/* ------------------------------------------------------------------ */
/* 7. gates G1-G5 for one engine on one pipeline result                 */
/* ------------------------------------------------------------------ */

function gateResult(engine, pipeline) {
  const { baseP, m1P, m2P, crossCount } = pipeline;
  const tp = transformArray(baseP, engine);
  const m1t = transformArray(m1P, engine);
  const m2t = transformArray(m2P, engine);

  // G1: noise-world discoveries
  let noiseDiscovered = 0;
  for (let w = 0; w < R; w++) if (tDiscovered(tp, w)) noiseDiscovered++;
  const g1 = {
    pass: noiseDiscovered <= K_G1,
    observed: { noise_discoveries: noiseDiscovered, n_noise: R },
    threshold: { k_G1: K_G1, rate: K_G1 / R },
  };

  // G2: per-class own-mechanism detection rate
  const rates = {};
  let g2ok = true;
  for (let k = 1; k <= 3; k++) {
    let hits = 0;
    // power_k worlds occupy rows [k*R, (k+1)*R); noise occupies [0, R)
    for (let w = k * R; w < (k + 1) * R; w++) {
      if (tp[w * 3 + (k - 1)] < TH) hits++;
    }
    const rate = hits / R;
    rates[`power_${k}`] = { own_mechanism_hits: hits, rate };
    if (!(rate >= POWER_MIN)) g2ok = false;
  }
  const g2 = { pass: g2ok, observed: rates, threshold: POWER_MIN };

  // G3: permutation-calibrated null counts
  const nullCounts = (arr) => {
    let c = 0;
    for (let w = 0; w < R; w++) if (tDiscovered(arr, w)) c++;
    return c;
  };
  const m1Count = nullCounts(m1t);
  const m2Count = nullCounts(m2t);
  const g3 = {
    pass: m1Count <= K_G1 && m2Count <= K_G1,
    observed: { m1_noise_discoveries: m1Count, m2_noise_discoveries: m2Count },
    threshold: { k_G1: K_G1 },
  };

  // G4: uniformity of the permutation p-values over the 3000 power worlds
  const ks = [];
  let g4ok = true;
  for (const [label, arr] of [['m1', m1t], ['m2', m2t]]) {
    for (let k = 0; k < 3; k++) {
      const vals = new Float64Array(R * 3);
      let j = 0;
      for (let w = R; w < NW; w++) vals[j++] = arr[w * 3 + k];
      const r = ksUniformP(vals, R * 3);
      ks.push({ transform: label, mechanism: k + 1, n: R * 3, D: r.D, p_value: r.p });
      if (!(r.p > KS_ALPHA)) g4ok = false;
    }
  }
  const g4 = { pass: g4ok, observed: { ks }, threshold: KS_ALPHA };

  // G5: agreement between the t test and the independent permutation decision
  let matches = 0;
  let tDisc = 0;
  let pDisc = 0;
  for (let w = 0; w < NW; w++) {
    const a = tDiscovered(tp, w);
    const b = crossDiscovered(crossCount, w, engine);
    if (a) tDisc++;
    if (b) pDisc++;
    if (a === b) matches++;
  }
  const agreement = matches / NW;
  const g5 = { pass: agreement >= AGREEMENT_MIN, observed: { agreement, matches, worlds: NW, t_discoveries: tDisc, perm_discoveries: pDisc }, threshold: AGREEMENT_MIN };

  const failing = [];
  if (!g1.pass) failing.push('G1');
  if (!g2.pass) failing.push('G2');
  if (!g3.pass) failing.push('G3');
  if (!g4.pass) failing.push('G4');
  if (!g5.pass) failing.push('G5');
  return { engine, G1: g1, G2: g2, G3: g3, G4: g4, G5: g5, overall_pass: failing.length === 0, failing_gates: failing };
}

/* ------------------------------------------------------------------ */
/* 8. the frozen run                                                   */
/* ------------------------------------------------------------------ */

const startedAt = Date.now();
const mainPipeline = runPipeline(SEED);
const genMs = Date.now() - startedAt;
console.log(`P0-0002 main pipeline (4000 worlds, baseline+m1+m2+G5): ${genMs} ms`);

const engines = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'];
const matrix = {};
for (const e of engines) {
  matrix[e] = gateResult(e, mainPipeline);
  const gg = matrix[e];
  console.log(
    `  ${e}: ${gg.overall_pass ? 'PASS' : 'FAIL'} (failing: ${gg.failing_gates.join(',') || 'none'}) ` +
    `G1=${gg.G1.observed.noise_discoveries} ` +
    `G2=[${Object.values(gg.G2.observed).map((x) => x.rate.toFixed(3)).join(',')}] ` +
    `G3=[${gg.G3.observed.m1_noise_discoveries},${gg.G3.observed.m2_noise_discoveries}] ` +
    `G4minP=${Math.min(...gg.G4.observed.ks.map((x) => x.p_value)).toExponential(2)} ` +
    `G5=${gg.G5.observed.agreement.toFixed(4)} (t=${gg.G5.observed.t_discoveries},perm=${gg.G5.observed.perm_discoveries})`,
  );
}

/* 200 replicas: fresh worlds and all of G1-G5 recomputed for E0 */
const falseFailureStart = Date.now();
const replicaVectors = [];
const gateFailureCounts = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0 };
for (let r = 0; r < REPLICAS; r++) {
  const repSeed = (SEED + 7777777 * (r + 1)) >>> 0;
  const pipe = runPipeline(repSeed);
  const g = gateResult('E0', pipe);
  const fails = g.failing_gates;
  replicaVectors.push(fails.length ? fails.join('+') : 'pass');
  for (const f of fails) gateFailureCounts[f]++;
  if ((r + 1) % 20 === 0 || r === REPLICAS - 1) {
    const failsSoFar = replicaVectors.filter((v) => v !== 'pass').length;
    console.log(`  replicas ${r + 1}/${REPLICAS} done (E0 failures so far: ${failsSoFar}, ${((Date.now() - falseFailureStart) / 1000).toFixed(1)} s)`);
  }
}
const replicaFailures = replicaVectors.filter((v) => v !== 'pass').length;
const falseFailureRate = replicaFailures / REPLICAS;
const falseFailurePass = falseFailureRate < FALSE_FAILURE_MAX;
console.log(`  E0 false-failure: ${replicaFailures}/${REPLICAS} = ${falseFailureRate.toFixed(4)} (threshold < ${FALSE_FAILURE_MAX})`);

/* ------------------------------------------------------------------ */
/* 9. assemble artifacts                                               */
/* ------------------------------------------------------------------ */

// --- raw: exactly the 4000 baseline worlds ---
const rawWorlds = [];
for (let w = 0; w < NW; w++) {
  const classTag = (w / R) | 0;
  const index = w % R;
  const kind = classTag === 0 ? 'noise' : 'power';
  const cls = classTag === 0 ? 'noise' : `power_${classTag}`;
  const id = classTag === 0 ? `noise-${String(index + 1).padStart(4, '0')}` : `power_${classTag}-${String(index + 1).padStart(4, '0')}`;
  const off = w * 3;
  const pValues = [mainPipeline.baseP[off], mainPipeline.baseP[off + 1], mainPipeline.baseP[off + 2]];
  rawWorlds.push({
    world_id: id,
    kind,
    class: cls,
    seed: mainPipeline.worldSeeds[w],
    p_values: pValues,
    discovered: pValues.some((p) => p < TH),
  });
}
const rawDoc = { probe_id: 'P0-0002', seed: SEED, worlds: rawWorlds };

const noiseDiscovered = rawWorlds.filter((w) => w.kind === 'noise' && w.discovered).length;
const powerWorlds = rawWorlds.filter((w) => w.kind === 'power');
const powerDiscovered = powerWorlds.filter((w) => w.discovered).length;
const fdrNoise = noiseDiscovered / R;
const power = powerDiscovered / powerWorlds.length;

// --- G6 ---
const e0 = matrix.E0;
const wrongEngines = ['E1', 'E2', 'E3', 'E4', 'E5'];
const wrongAllFail = wrongEngines.every((e) => !matrix[e].overall_pass);
const g6Pass = e0.overall_pass && wrongAllFail && falseFailurePass;
const g6 = {
  pass: g6Pass,
  observed: {
    E0_pass: e0.overall_pass,
    E0_failing_gates: e0.failing_gates,
    E1_to_E5_all_fail: wrongAllFail,
    E1_to_E5_failing_gates: Object.fromEntries(wrongEngines.map((e) => [e, matrix[e].failing_gates])),
    e0_false_failure: {
      replicas: REPLICAS,
      failures: replicaFailures,
      rate: falseFailureRate,
      per_gate_failure_counts: gateFailureCounts,
      per_replica_vectors: replicaVectors,
    },
  },
  threshold: { false_failure_max: FALSE_FAILURE_MAX },
};

const g1 = e0.G1;
const g2 = e0.G2;
const g3 = e0.G3;
const g4 = e0.G4;
const g5 = e0.G5;
const failingGates = [];
if (!g1.pass) failingGates.push('G1');
if (!g2.pass) failingGates.push('G2');
if (!g3.pass) failingGates.push('G3');
if (!g4.pass) failingGates.push('G4');
if (!g5.pass) failingGates.push('G5');
if (!g6.pass) failingGates.push('G6');
const verdict = failingGates.length === 0 ? 'pass' : 'fail';

const suiteDoc = {
  schema: 'drwho.probe_suite.v1',
  probe_id: 'P0-0002',
  campaign_id: design.campaign_id,
  design_hash: design.design_hash,
  frozen: { seq: frozen ? frozen.seq : null, hash: frozen ? frozen.event_hash : null, payload_hash: frozen ? frozen.payload_hash : null },
  run: {
    seed: SEED,
    R,
    n_units: N_UNITS,
    n_periods: N_PERIODS,
    n_rows: N_ROWS,
    n_worlds: NW,
    n_mechanisms: K,
    alpha: ALPHA,
    bonferroni_threshold: TH,
    B,
    k_G1: K_G1,
    p0_exact: 1 - Math.pow(1 - ALPHA / K, K),
    replicas: REPLICAS,
  },
  gates: { G1: g1, G2: g2, G3: g3, G4: g4, G5: g5, G6: g6 },
  discrimination_matrix: Object.fromEntries(
    engines.map((e) => [e, {
      overall_pass: matrix[e].overall_pass,
      failing_gates: matrix[e].failing_gates,
      gates: { G1: matrix[e].G1.pass, G2: matrix[e].G2.pass, G3: matrix[e].G3.pass, G4: matrix[e].G4.pass, G5: matrix[e].G5.pass },
    }]),
  ),
  verdict,
  failing_gates: failingGates,
  note: [
    `Single frozen run: seed ${SEED}, design_hash ${design.design_hash}, pre-registration event seq ${frozen ? frozen.seq : 'n/a'} (${frozen ? frozen.event_hash : 'n/a'}).`,
    `G1 exact-binomial: ${noiseDiscovered}/${R} noise discoveries vs k_G1 = ${K_G1} (Binom(1000, p0=${1 - Math.pow(1 - ALPHA / K, K)}) 95% quantile) -> ${g1.pass ? 'PASS' : 'FAIL'}.`,
    `G2 positive control per mechanism: power_1 ${g2.observed.power_1.rate}, power_2 ${g2.observed.power_2.rate}, power_3 ${g2.observed.power_3.rate} (min ${POWER_MIN}) -> ${g2.pass ? 'PASS' : 'FAIL'}.`,
    `G3 permutation null: m1 ${g3.observed.m1_noise_discoveries}, m2 ${g3.observed.m2_noise_discoveries} vs ${K_G1} -> ${g3.pass ? 'PASS' : 'FAIL'}.`,
    `G4 KS uniformity: min KS p = ${Math.min(...g4.observed.ks.map((x) => x.p_value))} (threshold > ${KS_ALPHA}) -> ${g4.pass ? 'PASS' : 'FAIL'}.`,
    `G5 cross-implementation agreement: ${g5.observed.agreement} (threshold >= ${AGREEMENT_MIN}) -> ${g5.pass ? 'PASS' : 'FAIL'}.`,
    `G6 matrix: E0 ${e0.overall_pass ? 'pass' : 'fail'}; E1-E5 all fail: ${wrongAllFail}; E0 false-failure ${replicaFailures}/${REPLICAS} = ${falseFailureRate} (threshold < ${FALSE_FAILURE_MAX}) -> ${g6.pass ? 'PASS' : 'FAIL'}.`,
    `Verdict ${verdict}` + (failingGates.length ? ` — failing gates: ${failingGates.join(', ')}` : '') + '. No post-hoc tuning, no re-runs, no optional stopping.',
  ].join(' '),
};

const scriptHash = sha256(fs.readFileSync(SELF_PATH, 'utf8'));
const resultHash = sha256(canonical(rawDoc));

const resultDoc = {
  probe_id: 'P0-0002',
  alpha: ALPHA,
  R,
  fdr_noise: fdrNoise,
  power,
  verdict,
  design_hash: design.design_hash,
  script_hash: scriptHash,
  result_hash: resultHash,
  frozen_seq: frozen ? frozen.seq : null,
  frozen_hash: frozen ? frozen.event_hash : null,
  k_G1: K_G1,
  power_per_class: g2.observed,
  noise_discoveries: noiseDiscovered,
  power_discoveries: powerDiscovered,
  false_failure_rate: falseFailureRate,
  n_replicas: REPLICAS,
  failing_gates: failingGates,
  note: suiteDoc.note,
};

if (!DRY_RUN) {
  fs.writeFileSync(RAW_PATH, JSON.stringify(rawDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(SUITE_PATH, JSON.stringify(suiteDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(RESULT_PATH, JSON.stringify(resultDoc, null, 2) + '\n', 'utf8');
}

console.log(`P0-0002 engine: total ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
console.log(`  design_hash ${design.design_hash}`);
console.log(`  frozen      seq=${frozen ? frozen.seq : 'n/a'} hash=${frozen ? frozen.event_hash : 'n/a'}`);
console.log(`  script_hash ${scriptHash}`);
console.log(`  result_hash ${resultHash}`);
console.log(`  fdr_noise   ${fdrNoise} (${noiseDiscovered}/${R})`);
console.log(`  power       ${power} (${powerDiscovered}/${powerWorlds.length})`);
console.log(`  G5 agreement ${g5.observed.agreement}`);
console.log(`  false-fail  ${replicaFailures}/${REPLICAS} = ${falseFailureRate}`);
console.log(`  verdict     ${verdict.toUpperCase()}${failingGates.length ? ` (failing ${failingGates.join(',')})` : ''}`);
if (!DRY_RUN) console.log(`  wrote ${path.basename(RAW_PATH)}, ${path.basename(SUITE_PATH)}, ${path.basename(RESULT_PATH)}`);
else console.log('  dry run: no files written');
