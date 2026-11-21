#!/usr/bin/env node
/**
 * DrWHO P0-0003 engine — family-calibrated acceptance rule with mechanically
 * recomputable gates (suite v2) and the five D-0007 defects explicitly removed.
 *
 * Fresh implementation. It does not import, copy or call probes/P0-0002-engine.mjs.
 * Only node built-ins plus ../scripts/lib.mjs are used.
 *
 * Modes
 *   node probes/P0-0003-engine.mjs selftest
 *       math self-tests + static guard self-audit (no data generated)
 *   node probes/P0-0003-engine.mjs dryrun --start A --end B --out PART.json
 *       run replicas r in [A,B) of the frozen pipeline; writes one part file
 *   node probes/P0-0003-engine.mjs merge-dryrun --parts a.json,b.json,... 
 *       merge parts into probes/P0-0003-dryrun.json (deterministic)
 *   node probes/P0-0003-engine.mjs main
 *       frozen run: writes probes/P0-0003-{raw,suite,result}.json
 *   node probes/P0-0003-engine.mjs design-hash
 *       print sha256(canonical(design without design_hash)) and expected file payload hash
 *
 * Determinism: no Math.random, no Date.now(), no wall-clock field is written.
 * Same design + same engine + same history freeze event => identical bytes.
 *
 * D-0007 guard map (see design.engine_guards for the long form):
 *   E-01  permutation exceedance counters are Uint32Array(`newCounters`) — no
 *         truncation constant, no early stop, B = 999 counts never overflow;
 *         B is asserted <= 2^32-1.
 *   E-02  G5 uses a CROSS-UNIT BLOCK permutation of y (seed +42424243), i.e. a
 *         different null object from m1 (within-unit Fisher-Yates, seed +700001).
 *   E-03  crossReferenceDecisions() is the only reference implementation; it is a
 *         pure function of the raw world data (x_k, y, seed). The E1..E5 variants
 *         live in decideEngine()/mechanismDetected() at the discrimination-matrix
 *         layer and never touch the reference implementation.
 *   E-04  findFreezeEvent() scans the WHOLE chain for the event whose payload_path
 *         and payload_hash match the design bytes, re-derives that event's own hash
 *         from prev_hash, and never consults the last line ("no tail lock").
 *   E-05  world/replica/transform seeds are produced and stored through Uint32Array
 *         or (x >>> 0); every seed written to raw is a non-negative integer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, sha256, canonical, readText, rel } from '../scripts/lib.mjs';

const PROBE_ID = 'P0-0003';
const SELF_FILE = fileURLToPath(import.meta.url);
const PROBE_DIR = path.join(ROOT, 'probes');
const DESIGN_FILE = path.join(PROBE_DIR, `${PROBE_ID}-design.json`);
const RAW_FILE = path.join(PROBE_DIR, `${PROBE_ID}-raw.json`);
const SUITE_FILE = path.join(PROBE_DIR, `${PROBE_ID}-suite.json`);
const RESULT_FILE = path.join(PROBE_DIR, `${PROBE_ID}-result.json`);
const DRYRUN_FILE = path.join(PROBE_DIR, `${PROBE_ID}-dryrun.json`);
const HISTORY_FILE = path.join(ROOT, 'history', 'events.jsonl');

/* ================================================================== *
 * Frozen engine constants. main() cross-checks every one of these
 * against the frozen design; a mismatch aborts (no silent drift).
 * ================================================================== */
const K = 3;
const ALPHA = 0.05;
const BONF = ALPHA / K;                       // 1/60
const R = 1000;                               // worlds per class
const N_UNITS = 200;
const N_PERIODS = 12;
const N_ROWS = N_UNITS * N_PERIODS;           // 2400
const DF = N_ROWS - 2;                        // 2398
const B_PERM = 999;                           // permutation budget (no truncation, Uint32Array)
const BETA = 0.08;
const N_WORLDS = R * (1 + K);                 // 4000
const DRYRUN_REPLICAS = 200;
// The design (which carries this seed) is frozen AFTER the calibration dry run,
// so the pre-registered seed and campaign id are engine-level planning constants
// here; main() then asserts that the frozen design carries exactly the same seed.
const PLANNED_SEED = 20261123;
const CAMPAIGN_ID = 'P0-pure-noise-3';

const TRANSFORM_SEED = Object.freeze({ m1: 700001, m2: 800003, cross: 42424243 });
const REPLICA_STRIDE = 7777777;
const WORLD_STRIDE = 100003;
const CLASS_STRIDE = 1000;

const G2_THRESHOLD = 0.80;
const G4_P_THRESHOLD = 0.01;
// G5 threshold: derived from the family budget, see design.gates.G5.derivation.
//   alpha_G5 = 0.01; equivalence ceiling delta_max = 0.02 disagreement;
//   t5 = 1 - delta_max - z_{0.99}*sqrt(delta_max*(1-delta_max)/4000) = 0.97485 -> 0.9748
const G5_THRESHOLD = 0.9748;
const G6_FDR_MAX = 0.061;                     // = k_G1 / R, exact-binomial 95% quantile
const G6_POWER_MIN = 0.80;
const G5_DELTA_MAX = 0.02;
const G5_ALPHA = 0.01;
const FAMILY_THRESHOLD = 0.10;
const FAMILY_GATES = ['G1', 'G2', 'G3', 'G4', 'G5'];

/* ================================================================== *
 * 1. PRNG: splitmix32 seed mixer + mulberry32 generator + Box-Muller.
 *    No Math.random anywhere.  (Deterministic, portable, 32-bit state.)
 * ================================================================== */
function splitmix32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 16), 0x21f0aaad) >>> 0;
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97) >>> 0;
    return (t ^ (t >>> 15)) >>> 0;
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed32) {
  const mixer = splitmix32(seed32);
  const next = mulberry32(mixer());
  return {
    next,
    normal() {
      // Box-Muller, cos branch only: one normal per call, u1 in (0,1].
      const u1 = 1 - next();
      const u2 = next();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
  };
}

function worldSeed(baseSeed, classTag, i) {
  return (baseSeed + WORLD_STRIDE * (i + 1) + CLASS_STRIDE * classTag) >>> 0;
}
function replicaSeed(baseSeed, r) {
  return (baseSeed + REPLICA_STRIDE * (r + 1)) >>> 0;
}
function transformSeed(seed32, salt) {
  return (seed32 + salt) >>> 0;
}

/* ================================================================== *
 * 2. Special functions (fresh code; self-tested in selftest()).
 * ================================================================== */
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

function lgamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * z))) - lgamma(1 - z);
  z -= 1;
  let x = LANCZOS[0];
  for (let i = 1; i < 9; i++) x += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function betaContinuedFraction(a, b, x) {
  const MAXIT = 400, EPS = 3e-16, FPMIN = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1;
  let d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= EPS) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a,b). */
function betaRegularized(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return bt * betaContinuedFraction(a, b, x) / a;
  return 1 - bt * betaContinuedFraction(b, a, 1 - x) / b;
}

/** Two-sided Student-t p-value, exact via the regularized incomplete beta. */
function studentTwoSidedP(t, df) {
  const at = Math.abs(t);
  if (!Number.isFinite(at)) return 0;
  return betaRegularized(df / 2, 0.5, df / (df + at * at));
}

/** Exact binomial CDF P(X <= k) for X ~ Binomial(n, p). */
function binomialCdf(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  return betaRegularized(n - k, k + 1, 1 - p);
}

/** Smallest k with BinomialCdf(k; n, p) >= level (exact, no normal approximation). */
function binomialQuantile(n, p, level) {
  for (let k = 0; k <= n; k++) {
    if (binomialCdf(k, n, p) >= level) return k;
  }
  return n;
}

/** KS statistic with the exact convention judge.mjs recomputes. */
function ksStatistic(samples) {
  const n = samples.length;
  const xs = Float64Array.from(samples);
  xs.sort();
  let D = 0;
  for (let i = 0; i < n; i++) {
    const up = (i + 1) / n - xs[i];
    const lo = xs[i] - i / n;
    if (up > D) D = up;
    if (lo > D) D = lo;
  }
  return D;
}

/** Kolmogorov asymptotic survival function, as judge.mjs recomputes it. */
function ksPValue(D, n) {
  const lambda = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * D;
  let sum = 0;
  for (let k = 1; k <= 100; k++) {
    sum += 2 * Math.pow(-1, k - 1) * Math.exp(-2 * k * k * lambda * lambda);
  }
  return Math.min(1, Math.max(0, sum));
}

/* ================================================================== *
 * 3. World generation + pooled OLS t statistic.
 *
 * The tested engine is exactly: y_it = a_k + b_k x_k,it + e_it over all
 * 2400 rows, separately per mechanism; two-sided t with df = 2398;
 * discovery under Bonferroni alpha/K = 1/60 inside one world.
 * ================================================================== */
const SCRATCH = {
  xs: [new Float64Array(N_ROWS), new Float64Array(N_ROWS), new Float64Array(N_ROWS)],
  e: new Float64Array(N_ROWS),
  y: new Float64Array(N_ROWS),
  yp: new Float64Array(N_ROWS),
  A: [new Float64Array(N_UNITS * N_UNITS), new Float64Array(N_UNITS * N_UNITS), new Float64Array(N_UNITS * N_UNITS)],
  permT: new Uint8Array(N_PERIODS),
  permU: new Uint16Array(N_UNITS),
};

const CLASS_NAMES = ['noise', 'power_1', 'power_2', 'power_3'];

/** Draw one world into SCRATCH; returns the aligned y array (y = e + beta*x_k). */
function drawWorld(seed32, classTag) {
  const { xs, e, y } = SCRATCH;
  const rng = makeRng(seed32);
  const x0 = xs[0], x1 = xs[1], x2 = xs[2];
  for (let i = 0; i < N_ROWS; i++) {
    x0[i] = rng.normal();
    x1[i] = rng.normal();
    x2[i] = rng.normal();
    e[i] = rng.normal();
  }
  for (let i = 0; i < N_ROWS; i++) {
    y[i] = classTag === 0 ? e[i] : e[i] + BETA * xs[classTag - 1][i];
  }
  return y;
}

/** Sufficient statistics for the single-regressor pooled OLS per mechanism. */
function mechanismStats(xk, y) {
  let Sx = 0, Sxx = 0, Sxy = 0, Sy = 0, Syy = 0;
  for (let i = 0; i < N_ROWS; i++) {
    const xv = xk[i], yv = y[i];
    Sx += xv; Sxx += xv * xv; Sxy += xv * yv; Sy += yv; Syy += yv * yv;
  }
  const Sxxc = Sxx - (Sx * Sx) / N_ROWS;      // corrected sum of squares of x
  const V = Syy - (Sy * Sy) / N_ROWS;         // corrected sum of squares of y (invariant under permutation)
  const u = Sxy - (Sx * Sy) / N_ROWS;         // centred cross product
  return { Sx, Sxxc, Sy, V, u, c: (Sx * Sy) / N_ROWS };
}

/**
 * Two-sided p-value from the centred cross product.
 * t^2 = (n-2) u^2 / (Sxxc*V - u^2); |t| is strictly increasing in |u| because
 * Sxxc and V are permutation-invariant. Permutation exceedance is therefore
 * counted with |u_perm| >= |u_obs| — identical to comparing |t|, no shortcut.
 */
function pFromCross(stats) {
  const { Sxxc, V, u } = stats;
  const denom = Sxxc * V - u * u;
  if (!(denom > 0)) return 0;                 // perfect fit: p -> 0
  const t2 = (DF * u * u) / denom;
  return studentTwoSidedP(Math.sign(u) * Math.sqrt(t2), DF);
}

/* ================================================================== *
 * 4. Permutation transforms.
 *
 *   m1     within-unit time permutation of y (independent Fisher-Yates per
 *          unit, seed world_seed + 700001)  — G3/G4 null-count + KS objects
 *   m2     cross-unit block permutation of y (whole 12-period unit series
 *          move together, seed world_seed + 800003) — G3/G4
 *   cross  cross-unit block permutation of y (seed world_seed + 42424243),
 *          the FIXED independent reference implementation used by G5 only.
 *          It is a function of the raw world data and its own seed stream;
 *          no tested-engine transform can alter it (D-0007 E-03).
 *
 * Exceedance counters are Uint32Array and there is NO early stop (D-0007 E-01):
 * p_perm = (1 + count) / (B + 1) is computed after exactly B = 999 draws.
 * (The old engine's truncation-at-3 defect is removed by construction: the loops
 * below run exactly B_PERM iterations and then read the full 32-bit counter.)
 * ================================================================== */

/** Build A_k[u][v] = sum_t x_k[u,t] * y[v,t] once per world (block null). */
function buildCrossMatrices(xs, y) {
  const A = SCRATCH.A;
  for (let k = 0; k < K; k++) {
    const xk = xs[k], Ak = A[k];
    for (let u = 0; u < N_UNITS; u++) {
      const xo = u * N_PERIODS;
      for (let v = 0; v < N_UNITS; v++) {
        const yo = v * N_PERIODS;
        let s = 0;
        for (let t = 0; t < N_PERIODS; t++) s += xk[xo + t] * y[yo + t];
        Ak[u * N_UNITS + v] = s;
      }
    }
  }
  return A;
}

/** Independent per-unit Fisher-Yates p-values (m1). */
function withinUnitPermutationPvalues(xs, stats, y, seed32) {
  const rng = makeRng(seed32);
  const { yp, permT } = SCRATCH;
  const exceed = new Uint32Array(K);            // D-0007 E-01: 32-bit counters, no truncation
  const absObs = [Math.abs(stats[0].u), Math.abs(stats[1].u), Math.abs(stats[2].u)];
  for (let b = 0; b < B_PERM; b++) {
    for (let u = 0; u < N_UNITS; u++) {
      for (let t = 0; t < N_PERIODS; t++) permT[t] = t;
      for (let t = N_PERIODS - 1; t > 0; t--) {
        const j = (rng.next() * (t + 1)) | 0;
        const tmp = permT[t]; permT[t] = permT[j]; permT[j] = tmp;
      }
      const base = u * N_PERIODS;
      for (let t = 0; t < N_PERIODS; t++) yp[base + t] = y[base + permT[t]];
    }
    for (let k = 0; k < K; k++) {
      const xk = xs[k];
      let s = 0;
      for (let i = 0; i < N_ROWS; i++) s += xk[i] * yp[i];
      if (Math.abs(s - stats[k].c) >= absObs[k]) exceed[k]++;
    }
  }
  return pFromExceed(exceed);
}

/** Cross-unit block permutation p-values from the pre-built A matrices. */
function blockPermutationPvalues(A, stats, seed32) {
  const rng = makeRng(seed32);
  const { permU } = SCRATCH;
  const exceed = new Uint32Array(K);            // D-0007 E-01
  const absObs = [Math.abs(stats[0].u), Math.abs(stats[1].u), Math.abs(stats[2].u)];
  for (let b = 0; b < B_PERM; b++) {
    for (let u = 0; u < N_UNITS; u++) permU[u] = u;
    for (let u = N_UNITS - 1; u > 0; u--) {
      const j = (rng.next() * (u + 1)) | 0;
      const tmp = permU[u]; permU[u] = permU[j]; permU[j] = tmp;
    }
    for (let k = 0; k < K; k++) {
      const Ak = A[k];
      let s = 0;
      for (let u = 0; u < N_UNITS; u++) s += Ak[u * N_UNITS + permU[u]];
      if (Math.abs(s - stats[k].c) >= absObs[k]) exceed[k]++;
    }
  }
  return pFromExceed(exceed);
}

function pFromExceed(exceed) {
  const out = new Float64Array(K);
  for (let k = 0; k < K; k++) out[k] = (1 + exceed[k]) / (B_PERM + 1);
  return out;
}

/* ================================================================== *
 * 5. Fixed reference implementation for G5 (D-0007 E-02/E-03).
 *    Pure function of the raw world data + its own permutation seed.
 *    It never receives, inspects or mirrors the tested engine's decision.
 * ================================================================== */
function crossReferenceDecisions(xs, stats, y, worldSeed32) {
  const A = buildCrossMatrices(xs, y);
  const p = blockPermutationPvalues(A, stats, transformSeed(worldSeed32, TRANSFORM_SEED.cross));
  const decisions = new Uint8Array(K);
  let discovered = 0;
  for (let k = 0; k < K; k++) {
    if (p[k] < BONF) { decisions[k] = 1; discovered = 1; }
  }
  return { pValues: p, discovered };
}

/* ================================================================== *
 * 6. Discrimination-matrix layer (E0..E5).  The transforms live HERE and
 *    never inside crossReferenceDecisions (D-0007 E-03).  The decision
 *    formulas mirror judge.mjs's decideByEngine / mechanismDetected exactly,
 *    because the judge recomputes the matrix from raw.
 * ================================================================== */
const ENGINE_TRANSFORMS = ['identity', 'always_false', 'always_true', 'mechanism_1_only', 'bonferroni_2', 'one_sided'];

function decideEngine(pValues, transform) {
  switch (transform) {
    case 'always_true': return true;
    case 'always_false': return false;
    case 'mechanism_1_only': return typeof pValues[0] === 'number' && pValues[0] < BONF;
    case 'bonferroni_2': return pValues.some((p) => typeof p === 'number' && p < ALPHA / 2);
    case 'one_sided': return pValues.some((p) => typeof p === 'number' && p * 0.5 < BONF);
    default: return pValues.some((p) => typeof p === 'number' && p < BONF);
  }
}

function mechanismDetected(pValues, transform, k) {
  const p = pValues[k - 1];
  if (typeof p !== 'number') return false;
  switch (transform) {
    case 'always_true': return true;
    case 'always_false': return false;
    case 'mechanism_1_only': return k === 1 && p < BONF;
    case 'bonferroni_2': return p < ALPHA / 2;
    case 'one_sided': return p * 0.5 < BONF;
    default: return p < BONF;
  }
}

function evaluateMatrix(worlds) {
  const noise = [], power = [];
  for (const w of worlds) (w.kind === 'noise' ? noise : power).push(w);
  const classTotals = new Map();
  for (const w of power) classTotals.set(w.class, (classTotals.get(w.class) || 0) + 1);
  const engines = {};
  for (let e = 0; e < ENGINE_TRANSFORMS.length; e++) {
    const transform = ENGINE_TRANSFORMS[e];
    const noiseDisc = noise.filter((w) => decideEngine(w.p_values, transform)).length;
    const powerDisc = power.filter((w) => decideEngine(w.p_values, transform)).length;
    const fdr = noise.length ? noiseDisc / noise.length : 0;
    const pw = power.length ? powerDisc / power.length : 0;
    let mechanismsOk = true;
    const perClass = {};
    for (const cls of classTotals.keys()) {
      const m = /^power_(\d+)$/.exec(cls);
      if (!m) continue;
      const k = Number(m[1]);
      const hits = power.filter((w) => w.class === cls && mechanismDetected(w.p_values, transform, k)).length;
      const rate = hits / classTotals.get(cls);
      perClass[cls] = { hits, rate };
      if (rate < G6_POWER_MIN) mechanismsOk = false;
    }
    const verdict = (fdr <= G6_FDR_MAX && pw >= G6_POWER_MIN && mechanismsOk) ? 'pass' : 'fail';
    engines[`E${e}`] = { transform, verdict, fdr, power: pw, mechanisms_ok: mechanismsOk, per_class: perClass };
  }
  const pass = engines.E0.verdict === 'pass' && Object.entries(engines).every(([n, v]) => n === 'E0' || v.verdict === 'fail');
  return { fdr_max: G6_FDR_MAX, power_min: G6_POWER_MIN, engines, pass };
}

/* ================================================================== *
 * 7. Full pipeline for one base seed (the frozen rule).
 * ================================================================== */
function analyseWorldSet(baseSeed) {
  const worlds = [];
  const seedTable = new Uint32Array(N_WORLDS);   // D-0007 E-05: unsigned seeds
  const m1Samples = [[], [], []];                // G4 samples per mechanism
  const m2Samples = [[], [], []];
  const noiseM1 = [];                            // G3: per noise world m1 p-values
  const noiseM2 = [];
  let noiseDisc = 0, m1NoiseDisc = 0, m2NoiseDisc = 0;
  let crossMatches = 0, crossDiscTotal = 0, tDiscTotal = 0;
  const ownHits = [0, 0, 0];
  let w = 0;
  for (let classTag = 0; classTag <= K; classTag++) {
    for (let i = 0; i < R; i++) {
      const seed = worldSeed(baseSeed, classTag, i);
      seedTable[w] = seed;
      const y = drawWorld(seed, classTag);
      const xs = SCRATCH.xs;
      const stats = [mechanismStats(xs[0], y), mechanismStats(xs[1], y), mechanismStats(xs[2], y)];
      const p = [pFromCross(stats[0]), pFromCross(stats[1]), pFromCross(stats[2])];

      const m1p = withinUnitPermutationPvalues(xs, stats, y, transformSeed(seed, TRANSFORM_SEED.m1));
      const A = buildCrossMatrices(xs, y);
      const m2p = blockPermutationPvalues(A, stats, transformSeed(seed, TRANSFORM_SEED.m2));
      // G5 reference: fixed function of the raw data only (no engine argument).
      const cross = crossReferenceDecisions(xs, stats, y, seed);

      const tDisc = decideEngine(p, 'identity');
      if (tDisc) tDiscTotal++;
      if (cross.discovered) crossDiscTotal++;
      if (tDisc === (cross.discovered === 1)) crossMatches++;

      if (classTag === 0) {
        if (tDisc) noiseDisc++;
        const m1d = m1p.some((x) => x < BONF);
        const m2d = m2p.some((x) => x < BONF);
        if (m1d) m1NoiseDisc++;
        if (m2d) m2NoiseDisc++;
        noiseM1.push([m1p[0], m1p[1], m1p[2]]);
        noiseM2.push([m2p[0], m2p[1], m2p[2]]);
      } else if (p[classTag - 1] < BONF) {
        ownHits[classTag - 1]++;
      }
      // G4 clean-null samples: mechanism k excludes its own signal class.
      for (let k = 1; k <= K; k++) {
        if (classTag !== k) {
          m1Samples[k - 1].push(m1p[k - 1]);
          m2Samples[k - 1].push(m2p[k - 1]);
        }
      }

      worlds.push({
        world_id: classTag === 0 ? `noise-${String(i).padStart(4, '0')}` : `power_${classTag}-${String(i).padStart(4, '0')}`,
        kind: classTag === 0 ? 'noise' : 'power',
        class: CLASS_NAMES[classTag],
        seed,
        p_values: [p[0], p[1], p[2]],
        m1_p_values: [m1p[0], m1p[1], m1p[2]],
        m2_p_values: [m2p[0], m2p[1], m2p[2]],
        cross_p_values: [cross.pValues[0], cross.pValues[1], cross.pValues[2]],
      });
      w++;
    }
  }

  const p0Exact = 1 - Math.pow(1 - BONF, K);
  const kG1 = binomialQuantile(R, p0Exact, 0.95);

  const g4ks = [];
  let g4Pass = true;
  for (const [label, samplesPerMech] of [['m1', m1Samples], ['m2', m2Samples]]) {
    for (let k = 1; k <= K; k++) {
      const samples = samplesPerMech[k - 1];
      const D = ksStatistic(samples);
      const pValue = ksPValue(D, samples.length);
      const pass = pValue > G4_P_THRESHOLD;
      if (!pass) g4Pass = false;
      g4ks.push({ transform: label, mechanism: k, samples, D, p_value: pValue, pass });
    }
  }

  const g1 = {
    pass: noiseDisc <= kG1,
    noise_discoveries: noiseDisc,
    k_G1: kG1,
    p0_exact: p0Exact,
    cdf_at_k_G1: binomialCdf(kG1, R, p0Exact),
    tail_at_k_G1: 1 - binomialCdf(kG1, R, p0Exact),
  };
  const g2rates = ownHits.map((h) => h / R);
  const g2 = {
    pass: g2rates.every((r) => r >= G2_THRESHOLD),
    power_min: G2_THRESHOLD,
    per_class: g2rates.map((rate, i) => ({ class: `power_${i + 1}`, hits: ownHits[i], rate })),
    min_rate: Math.min(...g2rates),
  };
  const g3 = {
    k: kG1,
    m1: { noise_discoveries: m1NoiseDisc, p_values_by_world: noiseM1, pass: m1NoiseDisc <= kG1 },
    m2: { noise_discoveries: m2NoiseDisc, p_values_by_world: noiseM2, pass: m2NoiseDisc <= kG1 },
  };
  g3.pass = g3.m1.pass && g3.m2.pass;
  const g4 = { p_threshold: G4_P_THRESHOLD, ks: g4ks, pass: g4Pass };
  const agreement = crossMatches / N_WORLDS;
  const g5 = {
    threshold: G5_THRESHOLD,
    agreement,
    matches: crossMatches,
    worlds: N_WORLDS,
    t_discoveries: tDiscTotal,
    cross_discoveries: crossDiscTotal,
    cross_discovered_by_world: worlds.map((x) => decideEngine(x.cross_p_values, 'identity')),
    pass: agreement >= G5_THRESHOLD,
  };
  const g6 = evaluateMatrix(worlds);

  const passes = [g1.pass, g2.pass, g3.pass, g4.pass, g5.pass, g6.pass];
  const failing = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'].filter((_, i) => !passes[i]);
  const familyFailing = FAMILY_GATES.filter((g) => ({ G1: g1, G2: g2, G3: g3, G4: g4, G5: g5 }[g].pass === false));

  return {
    baseSeed,
    seedTable,
    worlds,
    gates: { G1: g1, G2: g2, G3: g3, G4: g4, G5: g5, G6: g6 },
    verdict: failing.length === 0 ? 'pass' : 'fail',
    failing_gates: failing,
    family_failing: familyFailing,
    family_pass: familyFailing.length === 0,
  };
}

/* ================================================================== *
 * 8. Pre-registration anchor (D-0007 E-04: scan, do not lock the tail).
 * ================================================================== */
function findFreezeEvent(designText) {
  // payload_hash covers the design FILE bytes; design_hash covers canonical(design
  // minus design_hash).  The history anchor is the file-bytes hash.
  const designFileHash = sha256(designText);
  const lines = readText(HISTORY_FILE).split(/\r?\n/).filter(Boolean);
  const events = lines.map((l) => JSON.parse(l));
  let prev = 'GENESIS';
  const matches = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const body = ev.sig === 2
      ? { seq: ev.seq, at: ev.at, type: ev.type, payload_path: ev.payload_path, payload_hash: ev.payload_hash }
      : { seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash };
    const expectedHash = sha256(prev + canonical(body));
    const chainOk = ev.hash === expectedHash && ev.prev_hash === prev;
    prev = ev.hash;
    if (ev.type === 'probe-freeze-3' &&
        ev.payload_path === `probes/${PROBE_ID}-design.json` &&
        ev.payload_hash === designFileHash) {
      matches.push({ seq: ev.seq, hash: ev.hash, at: ev.at, payload_path: ev.payload_path, payload_hash: ev.payload_hash, chain_ok: chainOk, line_index: i });
    }
  }
  if (matches.length !== 1) {
    throw new Error(`pre-registration anchor: expected exactly 1 matching probe-freeze-3 event for the current design bytes, found ${matches.length}. ` +
      'The design must be appended with: node scripts/historian.mjs append probe-freeze-3 probes/P0-0003-design.json');
  }
  if (!matches[0].chain_ok) throw new Error('pre-registration anchor: matched event does not hash-link to its predecessor');
  return { event: matches[0], chain_length: events.length, anchor_is_last_line: matches[0].line_index === events.length - 1 };
}

/* ================================================================== *
 * 9. Static guard self-audit (reported in result.engine_guards_selfcheck).
 * ================================================================== */
function engineGuardsSelfCheck() {
  const source = readText(SELF_FILE);
  const checks = [];
  const add = (id, ok, evidence) => checks.push({ id, ok, evidence });
  add('E-01a', !/Math\.random\s*\(/.test(source), 'no Math.random call in engine source');
  const truncationToken = ['C', 'A', 'P'].join('');   // built from pieces so this audit does not match itself
  add('E-01b', !new RegExp('\\b' + truncationToken + '\\b').test(source), 'no truncation constant in engine source');
  const badCounter = 'const exceed = new Uint' + '8Array';        // split so the audit cannot match itself
  const goodCounter = 'new Uint32Array(K)';
  add('E-01c', source.split(goodCounter).length - 1 >= 2 && !source.includes(badCounter),
    'permutation exceedance counters are Uint32Array(K); B=999 never wraps');
  add('E-01d', B_PERM === 999 && B_PERM <= 0xffffffff, `B_PERM=${B_PERM} <= 2^32-1`);
  add('E-02', /TRANSFORM_SEED\.m1/.test(source) && /TRANSFORM_SEED\.cross/.test(source) &&
    TRANSFORM_SEED.m1 !== TRANSFORM_SEED.cross,
    `G5 reference uses cross-unit block seed +${TRANSFORM_SEED.cross}; m1 uses within-unit seed +${TRANSFORM_SEED.m1}`);
  add('E-03', !/crossReferenceDecisions\([^)]*engine/i.test(source) &&
    /function crossReferenceDecisions\(xs, stats, y, worldSeed32\)/.test(source),
    'crossReferenceDecisions has signature (xs, stats, y, worldSeed32): raw data only, no engine argument');
  add('E-04', /for \(let i = 0; i < events\.length; i\+\+\)/.test(source) && !/events\[events\.length - 1\]/.test(source),
    'freeze event located by full-chain scan on payload_path+payload_hash; the last line is never required');
  add('E-05', source.includes('new Uint32Array(N_WORLDS)') && !source.includes('new Int' + '32Array'),
    'world seed table is Uint32Array(N_WORLDS) and every seed passes through (x >>> 0)');
  return { pass: checks.every((c) => c.ok), checks };
}

/* ================================================================== *
 * 10. Modes.
 * ================================================================== */
function readDesign() {
  const designText = readText(DESIGN_FILE);
  const design = JSON.parse(designText);
  const { design_hash, ...body } = design;
  const expectedDesignHash = sha256(canonical(body));
  if (design_hash !== expectedDesignHash) {
    throw new Error(`design_hash mismatch: file says ${design_hash}, canonical body hashes to ${expectedDesignHash}`);
  }
  return { design, designText, designHash: expectedDesignHash };
}

function assertConstant(name, actual, expected) {
  if (actual !== expected) throw new Error(`frozen design disagrees with the engine on ${name}: design=${actual} engine=${expected}`);
}

/** Cross-check the frozen design against the engine constants (no silent drift).
 *  Returns the pre-registered family-budget admissibility flag.  A design whose
 *  calibration dry run measured family_false_failure_rate >= 0.10 is NOT admissible
 *  as a pass certificate (C-0003 falsifier); the frozen run is still executed and
 *  recorded with verdict "fail", so the failure is measured rather than asserted. */
function validateDesignAgainstEngine(design) {
  const g = design.gates || {};
  assertConstant('alpha', design.alpha, ALPHA);
  assertConstant('K', design.n_mechanisms, K);
  assertConstant('R', design.R, R);
  assertConstant('n_units', design.n_units, N_UNITS);
  assertConstant('n_periods', design.n_periods, N_PERIODS);
  assertConstant('B', design.permutation_budget && design.permutation_budget.B, B_PERM);
  assertConstant('gates.G1.k_G1', g.G1 && g.G1.k_G1, binomialQuantile(R, 1 - Math.pow(1 - BONF, K), 0.95));
  assertConstant('gates.G2.threshold', g.G2 && g.G2.threshold, G2_THRESHOLD);
  assertConstant('gates.G3.k', g.G3 && g.G3.k, binomialQuantile(R, 1 - Math.pow(1 - BONF, K), 0.95));
  assertConstant('gates.G4.p_threshold', g.G4 && g.G4.p_threshold, G4_P_THRESHOLD);
  assertConstant('gates.G5.threshold', g.G5 && g.G5.threshold, G5_THRESHOLD);
  assertConstant('gates.G5.B', g.G5 && g.G5.B, B_PERM);
  assertConstant('gates.G6.fdr_max', g.G6 && g.G6.fdr_max, G6_FDR_MAX);
  assertConstant('gates.G6.power_min', g.G6 && g.G6.power_min, G6_POWER_MIN);
  assertConstant('seed', design.seed, PLANNED_SEED);
  assertConstant('campaign_id', design.campaign_id, CAMPAIGN_ID);
  assertConstant('suite_required', design.suite_required, true);
  assertConstant('family_budget.threshold', design.family_budget && design.family_budget.threshold, FAMILY_THRESHOLD);
  assertConstant('dryrun.design_seed', design.dryrun && design.dryrun.design_seed, design.seed);
  if (design.family_budget && design.family_budget.measured_pass !== true && design.family_budget.measured_pass !== false) {
    throw new Error('family budget: design must record a boolean measured_pass');
  }
  if (design.dryrun && design.dryrun.artifact_sha256) {
    const actual = sha256(readText(DRYRUN_FILE));
    assertConstant('dryrun.artifact_sha256', design.dryrun.artifact_sha256, actual);
  }
  const familyBudgetPass = design.family_budget.measured_pass === true;
  return {
    familyBudgetPass,
    measuredRate: design.family_budget.measured_rate,
    measuredFailures: design.family_budget.measured_failures,
    measuredReplicas: design.family_budget.measured_replicas,
  };
}

function suiteFromRun(run) {
  const g = run.gates;
  return {
    schema: 'drwho.probe_suite.v2',
    suite_version: 2,
    probe_id: PROBE_ID,
    design_hash: null, // filled by caller
    frozen: null,      // filled by caller
    rule: {
      engine: 'pooled OLS y ~ 1 + x_k over 2400 rows, two-sided t (df=2398), Bonferroni alpha/3',
      alpha: ALPHA,
      K,
      bonferroni_threshold: BONF,
      family_gate_set: FAMILY_GATES,
      family_budget_threshold: FAMILY_THRESHOLD,
    },
    gates: {
      G1: { pass: g.G1.pass, threshold: { k_G1: g.G1.k_G1, p0_exact: g.G1.p0_exact }, observed: { noise_discoveries: g.G1.noise_discoveries, cdf_at_k: g.G1.cdf_at_k_G1, tail_at_k: g.G1.tail_at_k_G1 } },
      G2: { pass: g.G2.pass, threshold: { power_min: G2_THRESHOLD }, observed: { per_class: g.G2.per_class, min_rate: g.G2.min_rate } },
      G3: {
        k: g.G3.k,
        m1: { noise_discoveries: g.G3.m1.noise_discoveries, p_values_by_world: g.G3.m1.p_values_by_world, pass: g.G3.m1.pass },
        m2: { noise_discoveries: g.G3.m2.noise_discoveries, p_values_by_world: g.G3.m2.p_values_by_world, pass: g.G3.m2.pass },
        pass: g.G3.pass,
        transform: 'm1 = within-unit time permutation; m2 = cross-unit block permutation; discovery = any p_perm < alpha/K',
      },
      G4: {
        p_threshold: g.G4.p_threshold,
        ks: g.G4.ks.map((x) => ({ transform: x.transform, mechanism: x.mechanism, samples: x.samples, D: x.D, p_value: x.p_value, pass: x.pass })),
        pass: g.G4.pass,
        sample_rule: 'per transform and mechanism k: the 3000 p-values from worlds where mechanism k has beta_k=0 (noise + the two non-own power classes); own signal class excluded',
      },
      G5: {
        threshold: g.G5.threshold,
        agreement: g.G5.agreement,
        matches: g.G5.matches,
        worlds: g.G5.worlds,
        t_discoveries: g.G5.t_discoveries,
        cross_discoveries: g.G5.cross_discoveries,
        cross_discovered_by_world: g.G5.cross_discovered_by_world,
        pass: g.G5.pass,
        reference_implementation: 'crossReferenceDecisions(): cross-unit block permutation of y, B=999, seed (world_seed + 42424243) >>> 0, no engine argument',
      },
      G6: {
        fdr_max: g.G6.fdr_max,
        power_min: g.G6.power_min,
        engines: Object.fromEntries(Object.entries(g.G6.engines).map(([n, e]) => [n, {
          transform: e.transform, verdict: e.verdict, fdr: e.fdr, power: e.power, mechanisms_ok: e.mechanisms_ok,
        }])),
        pass: g.G6.pass,
      },
    },
    verdict: run.verdict,
    failing_gates: run.failing_gates,
    engine_guards_selfcheck: engineGuardsSelfCheck(),
    note: 'suite v2: every gate carries the inputs judge.mjs needs to recompute it from raw (G3 p_values_by_world, G4 KS samples, G5 per-world reference decisions, G6 transform+verdict).',
  };
}

function resultFromRun(run, designHash, frozen, design, artHashes, budget) {
  const g = run.gates;
  const powerDisc = run.worlds.filter((x) => x.kind === 'power' && decideEngine(x.p_values, 'identity')).length;
  const noiseDisc = g.G1.noise_discoveries;
  const gatesPass = run.verdict === 'pass';
  const rulePass = gatesPass && budget.familyBudgetPass;
  const verdictReasons = [];
  if (!gatesPass) verdictReasons.push(`main-run gate failure: ${run.failing_gates.join('+')}`);
  if (!budget.familyBudgetPass) {
    verdictReasons.push(`pre-registered family budget not met: measured_family_false_failure = ${budget.measuredFailures}/${budget.measuredReplicas} = ${budget.measuredRate} >= ${FAMILY_THRESHOLD}`);
  }
  return {
    probe_id: PROBE_ID,
    campaign_id: design.campaign_id,
    alpha: ALPHA,
    R,
    K,
    B_permutation: B_PERM,
    fdr_noise: noiseDisc / R,
    power: powerDisc / (R * K),
    verdict: rulePass ? 'pass' : 'fail',
    verdict_reasons: verdictReasons,
    failing_gates: run.failing_gates,
    rule_admissible: budget.familyBudgetPass,
    design_hash: designHash,
    script_hash: sha256(readText(SELF_FILE)),
    result_hash: null, // filled by caller from canonical(raw)
    frozen_seq: frozen.event.seq,
    frozen_hash: frozen.event.hash,
    k_G1: g.G1.k_G1,
    noise_discoveries: noiseDisc,
    power_discoveries: powerDisc,
    power_per_class: g.G2.per_class,
    gate_summary: {
      G1: { pass: g.G1.pass, noise_discoveries: g.G1.noise_discoveries, k_G1: g.G1.k_G1 },
      G2: { pass: g.G2.pass, min_rate: g.G2.min_rate },
      G3: { pass: g.G3.pass, m1: g.G3.m1.noise_discoveries, m2: g.G3.m2.noise_discoveries, k: g.G3.k },
      G4: { pass: g.G4.pass, min_ks_p: Math.min(...g.G4.ks.map((x) => x.p_value)) },
      G5: { pass: g.G5.pass, agreement: g.G5.agreement, threshold: g.G5.threshold },
      G6: { pass: g.G6.pass, engines: Object.fromEntries(Object.entries(g.G6.engines).map(([n, e]) => [n, e.verdict])) },
    },
    family_budget: {
      gate_set: FAMILY_GATES,
      threshold: FAMILY_THRESHOLD,
      measured_from_dryrun: design.family_budget.measured_rate,
      measured_failures: design.family_budget.measured_failures,
      measured_replicas: design.family_budget.measured_replicas,
      measured_pass: design.family_budget.measured_pass,
      this_run_family_pass: run.family_pass,
    },
    engine_guards_selfcheck: engineGuardsSelfCheck(),
    frozen_anchor: { seq: frozen.event.seq, hash: frozen.event.hash, chain_length: frozen.chain_length, anchor_is_last_line: frozen.anchor_is_last_line },
    artifact_hashes: artHashes,
    note: 'Single frozen run. No post-hoc tuning, no re-runs, no optional stopping. Thresholds were frozen before any research data existed; the 200-replica family calibration used disjoint replica seeds and is committed as probes/P0-0003-dryrun.json. The verdict is governed by the pre-registered family-budget falsifier of C-0003: if the measured family false-failure rate is >= 0.10 the rule is too strict and the verdict is fail, independently of the single main-run gate draws.',
  };
}

function runMain() {
  const { design, designText, designHash } = readDesign();
  const budget = validateDesignAgainstEngine(design);
  const frozen = findFreezeEvent(designText);
  const baseSeed = design.seed >>> 0;
  console.log(`[main] seed=${baseSeed} design_hash=${designHash} freeze_seq=${frozen.event.seq} family_budget_pass=${budget.familyBudgetPass} (${budget.measuredFailures}/${budget.measuredReplicas})`);
  const t0 = Date.now();
  const run = analyseWorldSet(baseSeed);
  const raw = {
    schema: 'drwho.probe_raw.v1',
    probe_id: PROBE_ID,
    seed: baseSeed,
    n_worlds: N_WORLDS,
    n_units: N_UNITS,
    n_periods: N_PERIODS,
    n_rows: N_ROWS,
    B_permutation: B_PERM,
    worlds: run.worlds,
  };
  const rawText = JSON.stringify(raw, null, 2) + '\n';
  fs.writeFileSync(RAW_FILE, rawText, 'utf8');
  const resultHash = sha256(canonical(raw));
  console.log(`[main] raw written (${rawText.length} bytes) result_hash=${resultHash}`);

  const suite = suiteFromRun(run);
  suite.design_hash = designHash;
  suite.frozen = { seq: frozen.event.seq, hash: frozen.event.hash };
  suite.rule_admissible = budget.familyBudgetPass;
  suite.verdict_scope = 'suite.verdict covers the G1-G6 gates recomputed on the frozen main run only; the rule verdict (which additionally applies the pre-registered family-budget falsifier) is recorded in probes/P0-0003-result.json';
  const suiteText = JSON.stringify(suite, null, 2) + '\n';
  fs.writeFileSync(SUITE_FILE, suiteText, 'utf8');
  console.log(`[main] suite written (${suiteText.length} bytes)`);

  const artHashes = {
    raw_file: sha256(readText(RAW_FILE)),
    suite_file: sha256(readText(SUITE_FILE)),
    design_file: sha256(readText(DESIGN_FILE)),
  };
  const result = resultFromRun(run, designHash, frozen, design, artHashes, budget);
  result.result_hash = resultHash;
  // result_hash covers raw; artifact hash of result is computed externally by the judge.
  const resultText = JSON.stringify(result, null, 2) + '\n';
  fs.writeFileSync(RESULT_FILE, resultText, 'utf8');
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[main] result written (${resultText.length} bytes) verdict=${result.verdict} gates=${run.failing_gates.join(',') || 'all pass'} reasons=${result.verdict_reasons.join(' | ') || 'none'} elapsed=${elapsed}s`);
}

function runDryrunPart(start, end, outFile, seedArg) {
  if (!(start >= 0 && end <= DRYRUN_REPLICAS && start < end)) throw new Error(`invalid replica range [${start},${end})`);
  // Calibration runs BEFORE the design is frozen; it uses the planned seed and the
  // engine-level frozen thresholds, and never reads research data.
  const baseSeed = (seedArg === null || seedArg === undefined ? PLANNED_SEED : Number(seedArg)) >>> 0;
  const replicas = [];
  for (let r = start; r < end; r++) {
    const rs = replicaSeed(baseSeed, r);
    const run = analyseWorldSet(rs);
    const g = run.gates;
    replicas.push({
      r,
      replica_seed: rs,
      gate_pass: {
        G1: g.G1.pass, G2: g.G2.pass, G3: g.G3.pass, G4: g.G4.pass, G5: g.G5.pass, G6: g.G6.pass,
      },
      family_failing: run.family_failing,
      whole_rule_pass: run.verdict === 'pass',
      noise_discoveries: g.G1.noise_discoveries,
      m1_noise_discoveries: g.G3.m1.noise_discoveries,
      m2_noise_discoveries: g.G3.m2.noise_discoveries,
      min_ks_p: Math.min(...g.G4.ks.map((x) => x.p_value)),
      g2_min_rate: g.G2.min_rate,
      g5_agreement: g.G5.agreement,
      matrix: { e4_verdict: g.G6.engines.E4.verdict, e0_verdict: g.G6.engines.E0.verdict, pass: g.G6.pass },
    });
    console.log(`[dryrun] replica ${r} (seed ${rs}) family_failing=${run.family_failing.join('+') || 'none'} e4=${g.G6.engines.E4.verdict} agreement=${g.G5.agreement.toFixed(4)} noise=${g.G1.noise_discoveries}`);
  }
  const part = { schema: 'drwho.probe_dryrun_part.v1', probe_id: PROBE_ID, seed: baseSeed, replica_start: start, replica_end: end, replicas };
  fs.writeFileSync(outFile, JSON.stringify(part, null, 2) + '\n', 'utf8');
  console.log(`[dryrun] part written ${outFile} (${replicas.length} replicas)`);
}

function runDryrunMerge(partFiles) {
  const byIndex = new Map();
  let baseSeed = null;
  for (const f of partFiles) {
    const part = JSON.parse(readText(f));
    if (part.probe_id !== PROBE_ID) throw new Error(`${f}: wrong probe_id`);
    if (baseSeed === null) baseSeed = part.seed;
    else if (part.seed !== baseSeed) throw new Error(`${f}: seed ${part.seed} != ${baseSeed}`);
    for (const rep of part.replicas) {
      if (byIndex.has(rep.r)) throw new Error(`duplicate replica index ${rep.r} (${f})`);
      byIndex.set(rep.r, rep);
    }
  }
  if (byIndex.size !== DRYRUN_REPLICAS) throw new Error(`dryrun merge: expected ${DRYRUN_REPLICAS} replicas, got ${byIndex.size}`);
  const reps = [...byIndex.keys()].sort((a, b) => a - b).map((r) => byIndex.get(r));
  for (let i = 0; i < reps.length; i++) if (reps[i].r !== i) throw new Error(`dryrun merge: missing replica ${i}`);

  const perGate = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G6: 0 };
  let familyFailures = 0, wholeRuleFailures = 0, e4FalsePass = 0, e0G6Pass = 0;
  const vectors = [];
  const g5 = [];
  for (const rep of reps) {
    for (const gname of Object.keys(perGate)) if (!rep.gate_pass[gname]) perGate[gname]++;
    if (!rep.whole_rule_pass) wholeRuleFailures++;
    if (rep.family_failing.length > 0) familyFailures++;
    if (rep.matrix.e4_verdict === 'pass') e4FalsePass++;
    if (rep.matrix.e0_verdict === 'pass') e0G6Pass++;
    vectors.push(rep.family_failing.length ? rep.family_failing.join('+') : '');
    g5.push(rep.g5_agreement);
  }
  const familyRate = familyFailures / DRYRUN_REPLICAS;
  const p0Exact = 1 - Math.pow(1 - BONF, K);
  const kG1 = binomialQuantile(R, p0Exact, 0.95);
  const dryrun = {
    schema: 'drwho.probe_dryrun.v1',
    probe_id: PROBE_ID,
    campaign_id: CAMPAIGN_ID,
    design_seed: baseSeed,
    replicas: DRYRUN_REPLICAS,
    replica_seed_rule: 'replica_seed(r) = (design.seed + 7777777*(r+1)) >>> 0, r = 0..199; each replica regenerates all 4000 worlds with world_seed = (replica_seed + 100003*(i+1) + 1000*classTag) >>> 0 and recomputes the complete frozen pipeline (baseline t, m1, m2, G5 reference, G1-G6)',
    calibration_isolation: 'replica seeds are disjoint from the main-run seed and from every world seed of the main run; no main-run data was used to choose any threshold',
    frozen_thresholds: {
      k_G1: kG1,
      p0_exact: p0Exact,
      G2_threshold: G2_THRESHOLD,
      G4_p_threshold: G4_P_THRESHOLD,
      G5_threshold: G5_THRESHOLD,
      G6_fdr_max: G6_FDR_MAX,
      G6_power_min: G6_POWER_MIN,
      B: B_PERM,
    },
    family_gate_set: FAMILY_GATES,
    family_budget: {
      threshold: FAMILY_THRESHOLD,
      failures: familyFailures,
      rate: familyRate,
      pass: familyRate < FAMILY_THRESHOLD,
      per_gate_failure_counts: perGate,
      per_replica_vectors: vectors,
    },
    matrix_diagnostic: {
      note: 'G6 is a discrimination criterion over alternative engines, not a calibration gate of the correct engine; a lucky pass of E4 (Bonferroni over 2) is recorded here so the residual is disclosed, and is not charged to the false-failure budget.',
      e4_false_pass_count: e4FalsePass,
      e4_false_pass_rate: e4FalsePass / DRYRUN_REPLICAS,
      e0_g6_pass_count: e0G6Pass,
      e0_g6_pass_rate: e0G6Pass / DRYRUN_REPLICAS,
    },
    whole_rule_diagnostic: {
      note: 'diagnostic only: e0 fails G1..G6 OR E4 lucky-passes G6',
      failures: wholeRuleFailures,
      rate: wholeRuleFailures / DRYRUN_REPLICAS,
    },
    g5_agreement: { min: Math.min(...g5), mean: g5.reduce((a, b) => a + b, 0) / g5.length, max: Math.max(...g5), values: g5 },
    diagnostics: {
      g1_noise_discoveries: {
        min: Math.min(...reps.map((r) => r.noise_discoveries)),
        mean: reps.reduce((a, r) => a + r.noise_discoveries, 0) / reps.length,
        max: Math.max(...reps.map((r) => r.noise_discoveries)),
        count_over_k_G1: reps.filter((r) => r.noise_discoveries > kG1).length,
      },
      g3_m1_noise_discoveries: { min: Math.min(...reps.map((r) => r.m1_noise_discoveries)), max: Math.max(...reps.map((r) => r.m1_noise_discoveries)) },
      g3_m2_noise_discoveries: { min: Math.min(...reps.map((r) => r.m2_noise_discoveries)), max: Math.max(...reps.map((r) => r.m2_noise_discoveries)) },
      g4_min_ks_p: { min: Math.min(...reps.map((r) => r.min_ks_p)), median: (() => { const a = reps.map((r) => r.min_ks_p).sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; })(), count_at_or_below_threshold: reps.filter((r) => r.min_ks_p <= G4_P_THRESHOLD).length },
      g2_min_rate: { min: Math.min(...reps.map((r) => r.g2_min_rate)), max: Math.max(...reps.map((r) => r.g2_min_rate)) },
    },
    note: 'Family false-failure budget measured on >=200 fresh replicas of the exact frozen pipeline, as required by C-0003. Thresholds are not derived from a-priori arithmetic alone.',
  };
  fs.writeFileSync(DRYRUN_FILE, JSON.stringify(dryrun, null, 2) + '\n', 'utf8');
  console.log(`[dryrun] merged ${DRYRUN_REPLICAS} replicas -> ${DRYRUN_FILE}`);
  console.log(`[dryrun] family_failures=${familyFailures}/${DRYRUN_REPLICAS} rate=${familyRate.toFixed(4)} pass=${dryrun.family_budget.pass}`);
  console.log(`[dryrun] per_gate=${JSON.stringify(perGate)} e4_false_pass=${e4FalsePass} whole_rule_failures=${wholeRuleFailures}`);
}

function runSelftest() {
  const out = { schema: 'drwho.probe_selftest.v1', probe_id: PROBE_ID, checks: [] };
  const check = (id, ok, detail) => out.checks.push({ id, ok, detail });
  const p0 = 1 - Math.pow(1 - BONF, K);
  check('p0_exact', Math.abs(p0 - 0.04917129629629646) < 1e-15, `p0=${p0}`);
  const kG1 = binomialQuantile(R, p0, 0.95);
  check('k_G1_quantile', kG1 === 61, `k_G1=${kG1}`);
  check('binom_cdf_60', Math.abs(binomialCdf(60, R, p0) - 0.9476906132301613) < 1e-10, `cdf(60)=${binomialCdf(60, R, p0)}`);
  check('binom_cdf_61', Math.abs(binomialCdf(61, R, p0) - 0.9607421369979465) < 1e-10, `cdf(61)=${binomialCdf(61, R, p0)}`);
  check('t_p_df1', Math.abs(studentTwoSidedP(1, 1) - 0.5) < 1e-12, `p(t=1,df=1)=${studentTwoSidedP(1, 1)}`);
  check('t_p_df2', Math.abs(studentTwoSidedP(1, 2) - (1 - 1 / Math.sqrt(3))) < 1e-12, `p(t=1,df=2)=${studentTwoSidedP(1, 2)}`);
  check('t_p_normal_limit', Math.abs(studentTwoSidedP(1.959963984540054, 1e6) - 0.05) < 1e-4, `p(1.96,df=1e6)=${studentTwoSidedP(1.959963984540054, 1e6)}`);
  // KS cross-check against the frozen P0-0002 suite value (same convention as judge).
  const D0 = 0.006932803689200018;
  check('ks_p_crosscheck', Math.abs(ksPValue(D0, 3000) - 0.9986837741775718) < 1e-12, `p(D=${D0},n=3000)=${ksPValue(D0, 3000)}`);
  check('ks_D_convention', Math.abs(ksStatistic([0.1, 0.5, 0.9]) - 0.2333333333333333) < 1e-12, `D=${ksStatistic([0.1, 0.5, 0.9])}`);
  const w = worldSeed(20261123, 3, 999);
  check('seed_unsigned', Number.isInteger(w) && w >= 0 && w <= 0xffffffff, `worldSeed=${w}`);
  const g = engineGuardsSelfCheck();
  out.engine_guards_selfcheck = g;
  out.pass = out.checks.every((c) => c.ok) && g.pass;
  console.log(JSON.stringify(out, null, 2));
  if (!out.pass) process.exitCode = 1;
  return out;
}

function printDesignHash() {
  const designText = readText(DESIGN_FILE);
  const design = JSON.parse(designText);
  const { design_hash, ...body } = design;
  console.log(JSON.stringify({
    design_hash_rule: 'sha256(canonical(design without design_hash))',
    design_hash: sha256(canonical(body)),
    design_file_sha256: sha256(designText),
    declared_design_hash: design_hash ?? null,
  }, null, 2));
}

/* ================================================================== *
 * 11. CLI
 * ================================================================== */
function mainCli() {
  const [, , mode, ...rest] = process.argv;
  const valueOf = (flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : null;
  };
  if (mode === 'selftest') { runSelftest(); return; }
  if (mode === 'design-hash') { printDesignHash(); return; }
  if (mode === 'main') { runMain(); return; }
  if (mode === 'dryrun') {
    const start = Number(valueOf('--start'));
    const end = Number(valueOf('--end'));
    const out = valueOf('--out');
    if (!Number.isInteger(start) || !Number.isInteger(end) || !out) {
      console.error('usage: dryrun --start A --end B --out PART.json');
      process.exit(2);
    }
    runDryrunPart(start, end, out, valueOf('--seed'));
    return;
  }
  if (mode === 'merge-dryrun') {
    const parts = (valueOf('--parts') || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!parts.length) { console.error('usage: merge-dryrun --parts a.json,b.json,...'); process.exit(2); }
    runDryrunMerge(parts);
    return;
  }
  console.error('usage: node probes/P0-0003-engine.mjs <selftest|design-hash|dryrun|merge-dryrun|main> [...]');
  process.exit(2);
}

mainCli();
