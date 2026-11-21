#!/usr/bin/env node
/**
 * kills/skeptic-lib.mjs — Skeptic (red team) independent toolkit for P0-0001.
 *
 * Everything here is written from scratch for this audit. Deliberately NOT the
 * Experimenter's implementation:
 *   PRNG   : sfc32 seeded by an own 32-bit mixer   (Experimenter: mulberry32+splitmix32)
 *   normal : Marsaglia polar method w/ spare cache (Experimenter: Box-Muller cos branch)
 *   lgamma : Stirling series after upward shift     (Experimenter: Lanczos g=7)
 *   p-value: own regularized incomplete beta (Lentz) for bulk, plus an INDEPENDENT
 *            numerical validator (adaptive Simpson integration of the t density) and
 *            closed forms for df=1,2.
 *
 * The only thing shared with the project is the *specification* of the model
 * (pooled OLS slope t-test, two-sided, Bonferroni over 3 mechanisms), which is
 * fixed by probes/P0-0001-design.json, not by the Experimenter's code.
 *
 * No imports from probes/. No network. Deterministic.
 */
import crypto from 'node:crypto';

export const ALPHA = 0.05;
export const MECH = 3;
export const THRESHOLD = ALPHA / MECH;          // 0.016666666666666666
export const R = 200;
export const N_UNITS = 200;
export const N_PERIODS = 12;
export const N_ROWS = N_UNITS * N_PERIODS;      // 2400
export const BETA1 = 0.08;
export const FDR_MAX = 0.075;
export const POWER_MIN = 0.80;
export const M4_MIN = 0.95;

/* ------------------------------------------------------------------ */
/* hashing (spec canonicalization; own implementation)                 */
/* ------------------------------------------------------------------ */
export const sha256 = (text) => 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

/* ------------------------------------------------------------------ */
/* PRNG: sfc32 + own seed mixer                                        */
/* ------------------------------------------------------------------ */
function mix32(x) {
  x = (x ^ 61) ^ (x >>> 16);
  x = (x + (x << 3)) | 0;
  x ^= x >>> 4;
  x = Math.imul(x, 0x27d4eb2d);
  x ^= x >>> 15;
  return x >>> 0;
}

export function makeRng(seed) {
  const s = (seed >>> 0) || 0x9e3779b9;
  let x = mix32(s ^ 0xa5a5a5a5);
  let y = mix32(s + 0x6d2b79f5);
  let z = mix32(s ^ 0x01234567);
  let w = mix32(s ^ 0xdeadbeef);
  const next = () => {
    const t = (((x + y) | 0) + w) | 0;
    w = (w + 1) | 0;
    x = y ^ (y >>> 9);
    y = (z + (z << 3)) | 0;
    z = (z << 21) | (z >>> 11);
    z = (z + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 16; i++) next();          // warm-up
  return next;
}

/** Marsaglia polar normal generator, consumes a variable number of uniforms. */
export function makeNormal(rng) {
  let spare = null;
  return function normal() {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u, v, q;
    do { u = 2 * rng() - 1; v = 2 * rng() - 1; q = u * u + v * v; } while (q >= 1 || q === 0);
    const f = Math.sqrt((-2 * Math.log(q)) / q);
    spare = v * f;
    return u * f;
  };
}

/* ------------------------------------------------------------------ */
/* gamma / incomplete beta / Student-t two-sided p                     */
/* ------------------------------------------------------------------ */
const TWO_PI = 2 * Math.PI;

/** log Gamma via Stirling with upward shift (own implementation). */
export function lgamma(z) {
  let acc = 0;
  while (z < 12) { acc -= Math.log(z); z += 1; }
  const inv = 1 / z;
  const inv2 = inv * inv;
  const series =
    (1 / 12) * inv -
    (1 / 360) * inv * inv2 +
    (1 / 1260) * inv * inv2 * inv2 -
    (1 / 1680) * inv * inv2 * inv2 * inv2 +
    (1 / 1188) * inv * inv2 * inv2 * inv2 * inv2;
  return acc + (z - 0.5) * Math.log(z) - z + 0.5 * Math.log(TWO_PI) + series;
}

const FPMIN = 1e-300;
const EPS = 3e-16;

/** Continued-fraction part of the incomplete beta (Lentz). */
function betacf(a, b, x) {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 10000; m++) {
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
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

export function ibeta(a, b, x) {
  if (!(x > 0)) return 0;
  if (x >= 1) return 1;
  const logBt = lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log1p(-x);
  const bt = Math.exp(logBt);
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** two-sided p for Student t: P(|T|>|t|) = I_{df/(df+t^2)}(df/2, 1/2). */
export function tTwoSidedP(t, df) {
  if (!Number.isFinite(t)) return 0;
  if (t === 0) return 1;
  const at = Math.abs(t);
  return ibeta(df / 2, 0.5, df / (df + at * at));
}

/** Student-t density. */
export function tPdf(t, df) {
  const c = Math.exp(lgamma((df + 1) / 2) - lgamma(df / 2) - 0.5 * Math.log(df * Math.PI));
  return c * Math.pow(1 + (t * t) / df, -(df + 1) / 2);
}

/* --- independent p-value validator: adaptive Simpson on the t density --- */
function adaptiveSimpson(f, a, b, eps, depth) {
  const m = (a + b) / 2;
  const fa = f(a), fb = f(b), fm = f(m);
  const whole = ((b - a) / 6) * (fa + 4 * fm + fb);
  const rec = (a, b, fa, fm, fb, S, depth) => {
    const m2 = (a + b) / 2;
    const lm = (a + m2) / 2;
    const rm = (m2 + b) / 2;
    const flm = f(lm), frm = f(rm);
    const left = ((m2 - a) / 6) * (fa + 4 * flm + fm);
    const right = ((b - m2) / 6) * (fm + 4 * frm + fb);
    const delta = left + right - S;
    if (depth <= 0 || Math.abs(delta) <= 15 * eps) return left + right + delta / 15;
    return rec(a, m2, fa, flm, fm, left, depth - 1) + rec(m2, b, fm, frm, fb, right, depth - 1);
  };
  return rec(a, b, fa, fm, fb, whole, depth);
}

/** two-sided p by direct integration: p = 1 - 2 * int_0^t f(x) dx. */
export function tTwoSidedPByIntegration(t, df) {
  const at = Math.abs(t);
  if (at === 0) return 1;
  const I = adaptiveSimpson((x) => tPdf(x, df), 0, at, 1e-15, 30);
  return Math.max(0, Math.min(1, 1 - 2 * I));
}

/** Quantile of the two-sided t distribution by bisection (own). */
export function tQuantileTwoSided(q, df) {
  let lo = 0;
  let hi = 1;
  while (tTwoSidedP(hi, df) > q) { hi *= 2; if (hi > 1e6) break; }
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > q) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/* --- startup self-tests: abort loudly if the p-value machinery is wrong --- */
export function validatePValueMath() {
  const checks = [];
  const push = (name, got, want, tol) => {
    const ok = Number.isFinite(got) && Math.abs(got - want) <= tol;
    checks.push({ name, got, want, tol, ok });
    if (!ok) throw new Error(`p-value self-test failed: ${name} got ${got} want ${want}+/-${tol}`);
  };

  // closed forms
  for (const t of [0.1, 0.5, 1, 1.5, 2, 3, 5, 8]) {
    push(`df=1 closed form t=${t}`, tTwoSidedP(t, 1), 1 - (2 / Math.PI) * Math.atan(t), 1e-12);
  }
  for (const t of [0.1, 0.5, 1, 1.5, 2, 3, 5, 8]) {
    push(`df=2 closed form t=${t}`, tTwoSidedP(t, 2), 1 - t / Math.sqrt(t * t + 2), 1e-12);
  }
  // independent numerical integration across a range of df, incl. the design's df=2398
  for (const df of [1, 2, 3, 7, 30, 100, 500, 2398]) {
    for (const t of [0.2, 1, 1.959964, 2.394, 3.5, 6]) {
      const fast = tTwoSidedP(t, df);
      const slow = tTwoSidedPByIntegration(t, df);
      push(`integration df=${df} t=${t}`, fast, slow, 5e-10);
    }
  }
  // lgamma benchmark values
  push('lgamma(0.5)=ln(sqrt(pi))', lgamma(0.5), 0.5723649429247001, 1e-12);
  push('lgamma(1)', lgamma(1), 0, 1e-12);
  push('lgamma(12)', lgamma(12), Math.log(39916800), 1e-9);
  // critical value at the design's alpha/3 must land near the normal 2.394
  const crit = tQuantileTwoSided(THRESHOLD, N_ROWS - 2);
  push('t_crit(df=2398, q=0.05/3) ~ 2.394', crit, 2.3939, 2e-3);
  // t is heavier-tailed than z for finite df
  for (const t of [1.96, 2.394, 3]) {
    const pz = 2 * (1 - normalCdf(t));
    if (!(tTwoSidedP(t, 2398) >= pz - 1e-12)) throw new Error(`t tail lighter than z at t=${t}`);
  }
  return { checks, n: checks.length, passed: checks.length, critT2398: crit };
}

/** standard normal cdf via erf (Abramowitz-Stegun 7.1.26, |err|<1.5e-7) — sanity only. */
export function normalCdf(x) {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y =
    1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

/* ------------------------------------------------------------------ */
/* world generation / evaluation / decision rules                      */
/* ------------------------------------------------------------------ */
/** iid normal world; beta1 is the true slope on x1 (0 for noise). */
export function generateWorld(seed, beta1) {
  const rng = makeRng(seed);
  const normal = makeNormal(rng);
  const xs = [new Float64Array(N_ROWS), new Float64Array(N_ROWS), new Float64Array(N_ROWS)];
  const y = new Float64Array(N_ROWS);
  let row = 0;
  for (let u = 0; u < N_UNITS; u++) {
    for (let t = 0; t < N_PERIODS; t++) {
      const x1 = normal(), x2 = normal(), x3 = normal(), e = normal();
      xs[0][row] = x1; xs[1][row] = x2; xs[2][row] = x3;
      y[row] = beta1 === 0 ? e : beta1 * x1 + e;
      row++;
    }
  }
  return { xs, y };
}

export const ALL_ROWS = (() => { const a = new Int32Array(N_ROWS); for (let i = 0; i < N_ROWS; i++) a[i] = i; return a; })();

/** pooled OLS slope t-test, one pass over rows; returns 3 two-sided p-values. */
export function evaluateWorld(xs, y, rows = ALL_ROWS) {
  const n = rows.length;
  const sx = [0, 0, 0];
  const sxx = [0, 0, 0];
  const sxy = [0, 0, 0];
  let sy = 0;
  let syy = 0;
  for (let j = 0; j < n; j++) {
    const i = rows[j];
    const yi = y[i];
    sy += yi;
    syy += yi * yi;
    for (let k = 0; k < 3; k++) {
      const xk = xs[k][i];
      sx[k] += xk;
      sxx[k] += xk * xk;
      sxy[k] += xk * yi;
    }
  }
  const ym = sy / n;
  const Syy = syy - n * ym * ym;
  const df = n - 2;
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const xm = sx[k] / n;
    const Sxx = sxx[k] - n * xm * xm;
    const Sxy = sxy[k] - n * xm * ym;
    const b = Sxy / Sxx;
    const SSE = Syy - b * Sxy;
    if (!(SSE > 0)) { out[k] = Sxy === 0 ? 1 : 0; continue; }
    const t = Sxy * Math.sqrt(df / (Sxx * SSE));
    out[k] = tTwoSidedP(t, df);
  }
  return out;
}

/** pooled OLS slope t-statistics (no p), one pass over rows. */
export function slopeT(xs, y, rows = ALL_ROWS) {
  const n = rows.length;
  const sx = [0, 0, 0], sxx = [0, 0, 0], sxy = [0, 0, 0];
  let sy = 0, syy = 0;
  for (let j = 0; j < n; j++) {
    const i = rows[j];
    const yi = y[i];
    sy += yi; syy += yi * yi;
    for (let k = 0; k < 3; k++) { const xk = xs[k][i]; sx[k] += xk; sxx[k] += xk * xk; sxy[k] += xk * yi; }
  }
  const ym = sy / n;
  const Syy = syy - n * ym * ym;
  const df = n - 2;
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const xm = sx[k] / n;
    const Sxx = sxx[k] - n * xm * xm;
    const Sxy = sxy[k] - n * xm * ym;
    const b = Sxy / Sxx;
    const SSE = Syy - b * Sxy;
    out[k] = !(SSE > 0) ? (Sxy === 0 ? 0 : Infinity) : Sxy * Math.sqrt(df / (Sxx * SSE));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* decision rules under audit                                          */
/* ------------------------------------------------------------------ */
export const RULES = {
  // honest pre-registered rule
  bonf3: (p) => p[0] < THRESHOLD || p[1] < THRESHOLD || p[2] < THRESHOLD,
  // permanent "no discovery" engine
  never: () => false,
  // permanent "discovery" engine
  always: () => true,
  // plausible coding slip: Bonferroni over 2 mechanisms instead of 3
  bonf2: (p) => p[0] < ALPHA / 2 || p[1] < ALPHA / 2 || p[2] < ALPHA / 2,
  // no multiple-testing correction at all
  uncorrected: (p) => p[0] < ALPHA || p[1] < ALPHA || p[2] < ALPHA,
  // one-sided p-values compared to alpha/3 (a 'p/2' bug): p_two-sided < 2*alpha/3
  onesided: (p) => p[0] < 2 * THRESHOLD || p[1] < 2 * THRESHOLD || p[2] < 2 * THRESHOLD,
  // silently drops mechanisms 2 and 3
  k1only: (p) => p[0] < THRESHOLD,
};

export function discovered(rule, p) { return RULES[rule](p); }

/* ------------------------------------------------------------------ */
/* metamorphic transforms (own implementations, own RNG streams)       */
/* ------------------------------------------------------------------ */
export function permuteWithinUnit(y, rng) {
  const out = Float64Array.from(y);
  for (let u = 0; u < N_UNITS; u++) {
    const base = u * N_PERIODS;
    for (let i = N_PERIODS - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const a = base + i, b = base + j;
      const tmp = out[a]; out[a] = out[b]; out[b] = tmp;
    }
  }
  return out;
}

export function shuffleUnitBlocks(y, rng) {
  const perm = new Int32Array(N_UNITS);
  for (let i = 0; i < N_UNITS; i++) perm[i] = i;
  for (let i = N_UNITS - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
  }
  const out = new Float64Array(N_ROWS);
  for (let u = 0; u < N_UNITS; u++) {
    const src = perm[u] * N_PERIODS, dst = u * N_PERIODS;
    for (let t = 0; t < N_PERIODS; t++) out[dst + t] = y[src + t];
  }
  return out;
}

export function deleteRows(rng, count) {
  const idx = new Int32Array(N_ROWS);
  for (let i = 0; i < N_ROWS; i++) idx[i] = i;
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(rng() * (N_ROWS - i));
    const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
  }
  return idx.subarray(count);
}

export function scaleY(y, factor) {
  const out = new Float64Array(N_ROWS);
  for (let i = 0; i < N_ROWS; i++) out[i] = factor * y[i];
  return out;
}

/* ------------------------------------------------------------------ */
/* statistics helpers                                                  */
/* ------------------------------------------------------------------ */
export function ksUniform(pValues) {
  const s = Array.from(pValues).sort((a, b) => a - b);
  const n = s.length;
  let D = 0;
  for (let i = 0; i < n; i++) {
    D = Math.max(D, (i + 1) / n - s[i], s[i] - i / n);
  }
  const lam = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * D;
  let p = 0;
  for (let k = 1; k <= 200; k++) p += 2 * Math.pow(-1, k - 1) * Math.exp(-2 * k * k * lam * lam);
  return { D, lambda: lam, p: Math.max(0, Math.min(1, p)) };
}

/** P(X <= k) for X ~ Bin(n, p). */
export function binomCdf(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  const lp = Math.log(p), lq = Math.log1p(-p);
  let sum = 0;
  for (let i = 0; i <= k; i++) {
    const logPmf = lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) + i * lp + (n - i) * lq;
    sum += Math.exp(logPmf);
  }
  return sum;
}

export function binomPmf(k, n, p) {
  if (k < 0 || k > n) return 0;
  return Math.exp(lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1) + k * Math.log(p) + (n - k) * Math.log1p(-p));
}

/** Clopper-Pearson bounds from the beta quantile, by bisection. */
export function clopperPearson(k, n, level = 0.95) {
  const tail = (1 - level) / 2;
  const solve = (a, b, target) => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (ibeta(a, b, mid) < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  return {
    lower: k > 0 ? solve(k, n - k + 1, tail) : 0,
    upper: k < n ? solve(k + 1, n - k, 1 - tail) : 1,
  };
}

export function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }
export function sd(xs) {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1));
}
export function quantile(xs, q) {
  const s = Array.from(xs).sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
