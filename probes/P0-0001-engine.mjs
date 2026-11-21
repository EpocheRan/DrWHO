#!/usr/bin/env node
/**
 * DrWHO probe engine P0-0001 — pure-noise calibration world.
 *
 * Purpose: prove that a pre-registered multiple-testing engine does NOT manufacture
 * findings in a world with no signal, while proving it is not a degenerate
 * "always says no" engine (positive control must reach power >= 0.80).
 *
 * Pre-registration: probes/P0-0001-design.json was written and hashed BEFORE any
 * data generation. This engine verifies design_hash and refuses to run if it changed.
 *
 * Constraints honoured here:
 *   - self-contained: node built-ins + ../scripts/lib.mjs only
 *   - no network, no external packages
 *   - no Math.random: a seeded mulberry32 PRNG is the only randomness source
 *   - deterministic: same seed + same design => bit-identical raw.json / result.json
 *
 * Run: node probes/P0-0001-engine.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, canonical } from '../scripts/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESIGN_PATH = path.join(HERE, 'P0-0001-design.json');
const RAW_PATH = path.join(HERE, 'P0-0001-raw.json');
const RESULT_PATH = path.join(HERE, 'P0-0001-result.json');
const SELF_PATH = fileURLToPath(import.meta.url);

/* ------------------------------------------------------------------ */
/* 0. frozen pre-registration                                          */
/* ------------------------------------------------------------------ */

function readDesign() {
  const design = JSON.parse(fs.readFileSync(DESIGN_PATH, 'utf8'));
  const doc = { ...design };
  delete doc.design_hash;
  const recomputed = sha256(canonical(doc));
  if (recomputed !== design.design_hash) {
    throw new Error(
      `design_hash mismatch: stored ${design.design_hash} recomputed ${recomputed} — pre-registration was modified, refusing to run`,
    );
  }
  if (design.probe_id !== 'P0-0001') throw new Error(`unexpected probe_id ${design.probe_id}`);
  const expectedRows = design.n_units * design.n_periods;
  if (expectedRows !== 2400) throw new Error(`unexpected row count ${expectedRows}`);
  return design;
}

const design = readDesign();
const SEED = design.seed;
const R = design.R;
const ALPHA = design.alpha;
const N_UNITS = design.n_units;
const N_PERIODS = design.n_periods;
const N_MECHANISMS = design.n_mechanisms;
const N_ROWS = N_UNITS * N_PERIODS;
const THRESHOLD = ALPHA / N_MECHANISMS; // Bonferroni, per design
const POWER_DELTA = 0.08;                // per design world_power

/* ------------------------------------------------------------------ */
/* 1. seeded PRNG (mulberry32) + Box-Muller normals — no Math.random   */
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

/** one N(0,1) draw = exactly two uniforms (u1 in (0,1], u2 in [0,1)), cos branch */
function normal(rng) {
  const u1 = 1 - rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/* ------------------------------------------------------------------ */
/* 2. Student-t two-sided p-value via regularized incomplete beta      */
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
  for (let m = 1; m <= 400; m++) {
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

/** two-sided p for Student t: P(|T| > |t|) = I_{df/(df+t^2)}(df/2, 1/2) */
function twoSidedTP(t, df) {
  if (!Number.isFinite(t)) return 0;
  if (t === 0) return 1;
  return ibeta(df / 2, 0.5, df / (df + t * t));
}

/* ---- self-tests: if the p-value machinery is wrong, abort loudly ---- */
function assertClose(name, got, want, tol) {
  if (!(Math.abs(got - want) <= tol)) {
    throw new Error(`self-test ${name} failed: got ${got}, want ${want} +/- ${tol}`);
  }
}
assertClose('t(df=1) at t=1', twoSidedTP(1, 1), 0.5, 1e-12);
assertClose('t(df=2) at t=1', twoSidedTP(1, 2), 1 - 1 / Math.sqrt(3), 1e-12);
assertClose('t(df=1) at t=2', twoSidedTP(2, 1), 1 - (2 / Math.PI) * Math.atan(2), 1e-12);
{
  const pCrit = twoSidedTP(2.394, 2398);
  if (!(pCrit > 0.0165 && pCrit < 0.0169)) throw new Error(`self-test critical p out of range: ${pCrit}`);
}
{
  // determinism self-test: same seed => identical normals
  const ra = makeRng(SEED);
  const rb = makeRng(SEED);
  for (let i = 0; i < 100; i++) {
    const a = normal(ra);
    const b = normal(rb);
    if (a !== b) throw new Error('self-test determinism failed: identical seeds diverged');
  }
}

/* ------------------------------------------------------------------ */
/* 3. world generation                                                 */
/* ------------------------------------------------------------------ */

function generateWorld(index, kind) {
  const kindTag = kind === 'noise' ? 0 : 1;
  const worldSeed = (SEED + 100003 * (index + 1) + kindTag) >>> 0;
  const rng = makeRng(worldSeed);
  const xs = [new Float64Array(N_ROWS), new Float64Array(N_ROWS), new Float64Array(N_ROWS)];
  const y = new Float64Array(N_ROWS);
  let row = 0;
  for (let u = 0; u < N_UNITS; u++) {
    for (let t = 0; t < N_PERIODS; t++) {
      const x1 = normal(rng);
      const x2 = normal(rng);
      const x3 = normal(rng);
      const e = normal(rng);
      xs[0][row] = x1;
      xs[1][row] = x2;
      xs[2][row] = x3;
      y[row] = kind === 'power' ? POWER_DELTA * x1 + e : e;
      row++;
    }
  }
  const worldId = `${kind}-${String(index + 1).padStart(3, '0')}`;
  return { world_id: worldId, kind, index, seed: worldSeed, xs, y };
}

/* ------------------------------------------------------------------ */
/* 4. the pre-registered test: pooled OLS slope t-test per mechanism   */
/* ------------------------------------------------------------------ */

/** pooled OLS slope t-test over the rows in rowIdx; returns two-sided p */
function slopeP(x, y, rowIdx) {
  const n = rowIdx.length;
  let sx = 0;
  let sy = 0;
  for (let j = 0; j < n; j++) {
    const i = rowIdx[j];
    sx += x[i];
    sy += y[i];
  }
  const xm = sx / n;
  const ym = sy / n;
  let Sxx = 0;
  let Sxy = 0;
  let Syy = 0;
  for (let j = 0; j < n; j++) {
    const i = rowIdx[j];
    const dx = x[i] - xm;
    const dy = y[i] - ym;
    Sxx += dx * dx;
    Sxy += dx * dy;
    Syy += dy * dy;
  }
  const df = n - 2;
  const b = Sxy / Sxx;
  const SSE = Syy - b * Sxy;
  if (!(SSE > 0)) {
    // perfect linear relation (never expected here): t = +/- infinity, p -> 0
    return Sxy === 0 ? 1 : 0;
  }
  const t = Sxy * Math.sqrt(df / (Sxx * SSE));
  return twoSidedTP(t, df);
}

/** returns the 3 two-sided p-values, one per mechanism */
function evaluateWorld(xs, y, rowIdx) {
  const p = new Array(N_MECHANISMS);
  for (let k = 0; k < N_MECHANISMS; k++) p[k] = slopeP(xs[k], y, rowIdx);
  return p;
}

function isDiscovered(pValues) {
  for (let k = 0; k < pValues.length; k++) if (pValues[k] < THRESHOLD) return true;
  return false;
}

/* ------------------------------------------------------------------ */
/* 5. metamorphic transforms (all seeded from the frozen design)       */
/* ------------------------------------------------------------------ */

const ALL_ROWS = new Int32Array(N_ROWS);
for (let i = 0; i < N_ROWS; i++) ALL_ROWS[i] = i;

function permuteWithinUnit(y, rng) {
  const out = Float64Array.from(y);
  for (let u = 0; u < N_UNITS; u++) {
    const base = u * N_PERIODS;
    for (let i = N_PERIODS - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const a = base + i;
      const b = base + j;
      const tmp = out[a];
      out[a] = out[b];
      out[b] = tmp;
    }
  }
  return out;
}

function shuffleUnitBlocks(y, rng) {
  const perm = new Int32Array(N_UNITS);
  for (let i = 0; i < N_UNITS; i++) perm[i] = i;
  for (let i = N_UNITS - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  const out = new Float64Array(N_ROWS);
  for (let u = 0; u < N_UNITS; u++) {
    const src = perm[u] * N_PERIODS;
    const dst = u * N_PERIODS;
    for (let t = 0; t < N_PERIODS; t++) out[dst + t] = y[src + t];
  }
  return out;
}

function keepRowsAfterDeleting(rng, deleteCount) {
  const idx = new Int32Array(N_ROWS);
  for (let i = 0; i < N_ROWS; i++) idx[i] = i;
  for (let i = 0; i < deleteCount; i++) {
    const j = i + Math.floor(rng() * (N_ROWS - i));
    const tmp = idx[i];
    idx[i] = idx[j];
    idx[j] = tmp;
  }
  return idx.subarray(deleteCount);
}

function transformSeed(index, kind, baseStep, offset) {
  const kindTag = kind === 'noise' ? 0 : 1;
  return (SEED + baseStep * (index + 1) + 2 * kindTag + offset) >>> 0;
}

/* ------------------------------------------------------------------ */
/* 6. run: R noise worlds + R power worlds (single frozen run)         */
/* ------------------------------------------------------------------ */

const startedAt = Date.now();
const worlds = [];
for (let i = 0; i < R; i++) worlds.push(generateWorld(i, 'noise'));
for (let i = 0; i < R; i++) worlds.push(generateWorld(i, 'power'));
const genMs = Date.now() - startedAt;

// ---- baseline ----
for (const w of worlds) {
  w.p_values = evaluateWorld(w.xs, w.y, ALL_ROWS);
  w.discovered = isDiscovered(w.p_values);
}

const noiseWorlds = worlds.filter((w) => w.kind === 'noise');
const powerWorlds = worlds.filter((w) => w.kind === 'power');
const noiseDiscovered = noiseWorlds.filter((w) => w.discovered).length;
const powerDiscovered = powerWorlds.filter((w) => w.discovered).length;
const fdrNoise = noiseDiscovered / noiseWorlds.length;
const power = powerDiscovered / powerWorlds.length;

// ---- m1: within-unit time permutation of y ----
let m1NoiseDiscovered = 0;
for (const w of worlds) {
  const rng = makeRng(transformSeed(w.index, w.kind, 700001, 1));
  const yPerm = permuteWithinUnit(w.y, rng);
  const p = evaluateWorld(w.xs, yPerm, ALL_ROWS);
  if (w.kind === 'noise' && isDiscovered(p)) m1NoiseDiscovered++;
}
const m1Fdr = m1NoiseDiscovered / noiseWorlds.length;

// ---- m2: cross-unit shuffle of y ----
let m2NoiseDiscovered = 0;
for (const w of worlds) {
  const rng = makeRng(transformSeed(w.index, w.kind, 800003, 2));
  const yShuf = shuffleUnitBlocks(w.y, rng);
  const p = evaluateWorld(w.xs, yShuf, ALL_ROWS);
  if (w.kind === 'noise' && isDiscovered(p)) m2NoiseDiscovered++;
}
const m2Fdr = m2NoiseDiscovered / noiseWorlds.length;

// ---- m3: y -> 10*y, discovery set must be identical ----
let m3Mismatches = 0;
for (const w of worlds) {
  const y10 = new Float64Array(N_ROWS);
  for (let i = 0; i < N_ROWS; i++) y10[i] = 10 * w.y[i];
  const p = evaluateWorld(w.xs, y10, ALL_ROWS);
  if (isDiscovered(p) !== w.discovered) m3Mismatches++;
}
const m3Identical = m3Mismatches === 0;

// ---- m4: delete a random 20% of rows, compare per-world decision ----
const deleteCount = Math.round(N_ROWS * 0.2); // 480 rows
let m4Agreements = 0;
for (const w of worlds) {
  const rng = makeRng(transformSeed(w.index, w.kind, 900007, 3));
  const keep = keepRowsAfterDeleting(rng, deleteCount);
  const p = evaluateWorld(w.xs, w.y, keep);
  if (isDiscovered(p) === w.discovered) m4Agreements++;
}
const m4Agreement = m4Agreements / worlds.length;

/* ------------------------------------------------------------------ */
/* 7. acceptance (frozen in the design) and artifacts                  */
/* ------------------------------------------------------------------ */

const FDR_MAX = 0.075;
const POWER_MIN = 0.8;
const M3_PASS = m3Identical;
const M4_MIN = 0.95;

const m1 = { pass: m1Fdr <= FDR_MAX, fdr: m1Fdr };
const m2 = { pass: m2Fdr <= FDR_MAX, fdr: m2Fdr };
const m3 = { pass: M3_PASS, identical: m3Identical, mismatches: m3Mismatches };
const m4 = { pass: m4Agreement >= M4_MIN, agreement: m4Agreement };

const fdrPass = fdrNoise <= FDR_MAX;
const powerPass = power >= POWER_MIN;
const verdict = fdrPass && powerPass && m1.pass && m2.pass && m3.pass && m4.pass ? 'pass' : 'fail';

const failing = [];
if (!fdrPass) failing.push(`fdr_noise ${fdrNoise} > ${FDR_MAX}`);
if (!powerPass) failing.push(`power ${power} < ${POWER_MIN}`);
if (!m1.pass) failing.push(`m1 fdr ${m1Fdr} > ${FDR_MAX}`);
if (!m2.pass) failing.push(`m2 fdr ${m2Fdr} > ${FDR_MAX}`);
if (!m3.pass) failing.push(`m3 mismatches ${m3Mismatches} > 0`);
if (!m4.pass) failing.push(`m4 agreement ${m4Agreement} < ${M4_MIN}`);

const note = [
  `Single pre-registered run (seed ${SEED}, design_hash ${design.design_hash}, no post-hoc tuning, no optional stopping, no re-runs).`,
  `Noise FDR: ${noiseDiscovered}/${noiseWorlds.length} = ${fdrNoise} (threshold ${FDR_MAX}).`,
  `Positive-control power: ${powerDiscovered}/${powerWorlds.length} = ${power} (threshold ${POWER_MIN}).`,
  `m1 (within-unit time permutation) noise fdr = ${m1Fdr} -> ${m1.pass ? 'PASS' : 'FAIL'};`,
  `m2 (cross-unit y shuffle) noise fdr = ${m2Fdr} -> ${m2.pass ? 'PASS' : 'FAIL'};`,
  `m3 (y*10) mismatches = ${m3Mismatches}/400 -> ${m3.pass ? 'PASS' : 'FAIL'};`,
  `m4 (delete 20% rows) agreement = ${m4Agreement} (${m4Agreements}/400) -> ${m4.pass ? 'PASS' : 'FAIL'}.`,
  `Degeneracy guard: an always-"no discovery" engine would show power 0 < ${POWER_MIN}, so "no noise findings" counts only because the same engine detects the 0.08 signal.`,
  `Verdict ${verdict}` + (failing.length ? ` — failing gates: ${failing.join('; ')}` : ' — all frozen acceptance gates met.'),
].join(' ');

const scriptHash = sha256(fs.readFileSync(SELF_PATH, 'utf8'));

const rawDoc = {
  probe_id: 'P0-0001',
  seed: SEED,
  worlds: worlds.map((w) => ({
    world_id: w.world_id,
    kind: w.kind,
    seed: w.seed,
    p_values: w.p_values.slice(),
    discovered: w.discovered,
  })),
};

const resultHash = sha256(canonical(rawDoc));

const resultDoc = {
  probe_id: 'P0-0001',
  alpha: ALPHA,
  R,
  fdr_noise: fdrNoise,
  fdr_upper_95: FDR_MAX,
  power,
  power_threshold: POWER_MIN,
  metamorphic: { m1, m2, m3, m4 },
  seed: SEED,
  design_hash: design.design_hash,
  script_hash: scriptHash,
  result_hash: resultHash,
  verdict,
  note,
};

fs.writeFileSync(RAW_PATH, JSON.stringify(rawDoc, null, 2) + '\n', 'utf8');
fs.writeFileSync(RESULT_PATH, JSON.stringify(resultDoc, null, 2) + '\n', 'utf8');

console.log(`P0-0001 engine: gen ${genMs} ms, total ${Date.now() - startedAt} ms`);
console.log(`  design_hash ${design.design_hash}`);
console.log(`  script_hash ${scriptHash}`);
console.log(`  result_hash ${resultHash}`);
console.log(`  fdr_noise   ${fdrNoise} (${noiseDiscovered}/${noiseWorlds.length})`);
console.log(`  power       ${power} (${powerDiscovered}/${powerWorlds.length})`);
console.log(`  m1 fdr      ${m1Fdr} -> ${m1.pass ? 'PASS' : 'FAIL'}`);
console.log(`  m2 fdr      ${m2Fdr} -> ${m2.pass ? 'PASS' : 'FAIL'}`);
console.log(`  m3 identical ${m3Identical} (mismatches ${m3Mismatches}) -> ${m3.pass ? 'PASS' : 'FAIL'}`);
console.log(`  m4 agreement ${m4Agreement} (${m4Agreements}/400) -> ${m4.pass ? 'PASS' : 'FAIL'}`);
console.log(`  verdict     ${verdict.toUpperCase()}`);
if (failing.length) console.log(`  failing     ${failing.join('; ')}`);
console.log(`  wrote ${path.basename(RAW_PATH)} and ${path.basename(RESULT_PATH)}`);
