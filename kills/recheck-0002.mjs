#!/usr/bin/env node
/**
 * K-0002 Skeptic recheck for P0-0002.
 * Writes only under kills/. Reads probes/ history/ scripts/ read-only.
 *
 * Sections:
 *  1. pre-registration anchor (design bytes <-> history event, chain, mtimes)
 *  2. exact-binomial G1 quantile recomputed with an independent log-factorial sum
 *  3. G1/G2 recomputed from probes/P0-0002-raw.json p_values only, incl. E1..E5 + alpha/c scans
 *  4. world regeneration from raw[].seed with a re-typed generator; baseline p verified
 *  5. G3/G4/G5 recomputed from the regenerated worlds (independent gate code)
 *  6. full E0..E5 discrimination matrix recomputed
 *  7. analytic G5 root-cause study from raw p-values alone (B sweep)
 *  8. KS p-value implementation calibration by simulation
 *  9. G4/m1 "between-unit signal survives" model (drift + model KS failure rate)
 * 10. replica false-failure study for G1/G3/G4 (fresh replica seeds, G5 skipped for speed)
 * 11. reverse-exploitability scan: threshold-only wrong engines alpha/c, copy-cross G5
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = 'D:/DrWHO';
const P = (...a) => path.join(ROOT, ...a);
const readText = (f) => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
const readJson = (f) => JSON.parse(readText(f));
const sha256 = (t) => 'sha256:' + crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');
const canonical = (v) => {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
};
const T0 = Date.now();
const elapsed = () => (Date.now() - T0) / 1000;
const log = (...a) => console.log(`[${elapsed().toFixed(1)}s]`, ...a);
const out = { schema: 'drwho.skeptic_recheck.v1', probe_id: 'P0-0002', at: new Date().toISOString(), timing: {} };

/* ================================================================== */
/* 0. load frozen artifacts                                            */
/* ================================================================== */
const designText = readText(P('probes', 'P0-0002-design.json'));
const design = JSON.parse(designText);
const frozen = readJson(P('probes', 'P0-0002-frozen.json'));
const raw = readJson(P('probes', 'P0-0002-raw.json'));
const suite = readJson(P('probes', 'P0-0002-suite.json'));
const result = readJson(P('probes', 'P0-0002-result.json'));
const W = raw.worlds;
const SEED = design.seed, ALPHA = design.alpha, K = design.n_mechanisms, R = design.R;
const N_UNITS = design.n_units, N_PERIODS = design.n_periods, N_ROWS = N_UNITS * N_PERIODS;
const DF = N_ROWS - 2, NW = W.length, TH = ALPHA / K, BETA = 0.08;
const B = design.gates.G5.B, K_G1 = design.gates.G1.k_G1, KS_ALPHA = design.gates.G4.threshold;
const B_RANK = 3; // engine's permutation-exceedance cap
const P0_EXACT = 1 - Math.pow(1 - ALPHA / K, K);

/* ================================================================== */
/* 1. pre-registration anchor                                          */
/* ================================================================== */
{
  const evLines = readText(P('history', 'events.jsonl')).split(/\r?\n/).filter(Boolean);
  const events = evLines.map((l) => JSON.parse(l));
  let prev = 'GENESIS';
  const chain = [];
  for (const ev of events) {
    const expected = sha256(prev + canonical({ seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash }));
    chain.push({ seq: ev.seq, type: ev.type, prev_ok: ev.prev_hash === prev, hash_ok: ev.hash === expected, payload_hash: ev.payload_hash, at: ev.at, payload_path: ev.payload_path });
    prev = ev.hash;
  }
  const ev2 = events.find((e) => e.seq === 2);
  const stat = (f) => fs.statSync(P(f)).mtime.toISOString();
  const designByteHash = sha256(designText);
  const designBody = { ...design }; delete designBody.design_hash;
  const designHashRe = sha256(canonical(designBody));
  const rawBytes = readText(P('probes', 'P0-0002-raw.json'));
  const resultHashRe = sha256(canonical(raw));
  const engineHashRe = sha256(readText(P('probes', 'P0-0002-engine.mjs')));
  out.anchor = {
    event_seq2: ev2 ? { seq: ev2.seq, at: ev2.at, type: ev2.type, payload_path: ev2.payload_path, payload_hash: ev2.payload_hash, hash: ev2.hash } : null,
    chain,
    chain_intact: chain.every((c) => c.prev_ok && c.hash_ok),
    design_file_sha256: designByteHash,
    event_payload_hash: ev2 ? ev2.payload_hash : null,
    payload_hash_matches_design_bytes: !!ev2 && ev2.payload_hash === designByteHash,
    frozen_payload_hash_matches: frozen.payload_hash === designByteHash,
    frozen_event_hash_matches: !!ev2 && frozen.event_hash === ev2.hash,
    design_hash_recomputed: designHashRe,
    design_hash_declared: design.design_hash,
    design_hash_matches: designHashRe === design.design_hash,
    frozen_design_hash_matches: frozen.design_hash === design.design_hash,
    suite_frozen_matches_event: suite.frozen.seq === 2 && suite.frozen.hash === ev2.hash && suite.frozen.payload_hash === ev2.payload_hash,
    result_frozen_matches_event: result.frozen_seq === 2 && result.frozen_hash === ev2.hash,
    result_hash_matches_raw: result.result_hash === resultHashRe,
    script_hash_matches_engine: result.script_hash === engineHashRe,
    design_hash_matches_suite: suite.design_hash === design.design_hash,
    mtimes_utc: { design: stat('probes/P0-0002-design.json'), frozen_evidence: stat('probes/P0-0002-frozen.json'), raw: stat('probes/P0-0002-raw.json'), suite: stat('probes/P0-0002-suite.json'), result: stat('probes/P0-0002-result.json') },
    event_at: ev2 ? ev2.at : null,
    event_before_raw_mtime: !!ev2 && new Date(ev2.at).getTime() < fs.statSync(P('probes', 'P0-0002-raw.json')).mtime.getTime(),
    event_before_suite_mtime: !!ev2 && new Date(ev2.at).getTime() < fs.statSync(P('probes', 'P0-0002-suite.json')).mtime.getTime(),
    design_created_at: design.created_at,
    frozen_at: frozen.frozen_at,
    history_tail_is_freeze_event: events.length > 0 && events[events.length - 1].seq === frozen.seq,
    history_event_count: events.length,
    external_timestamp: 'none — chain is file-local and fully rewritable by the workspace owner',
  };
  log('anchor', out.anchor.chain_intact, out.anchor.payload_hash_matches_design_bytes, out.anchor.design_hash_matches, out.anchor.event_before_raw_mtime);
}

/* ================================================================== */
/* 2. exact-binomial quantile, independent implementation              */
/* ================================================================== */
const logFact = new Float64Array(5001);
for (let i = 1; i <= 5000; i++) logFact[i] = logFact[i - 1] + Math.log(i);
function binomCdfDirect(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  const lp = Math.log(p), lq = Math.log(1 - p);
  let s = 0;
  for (let i = 0; i <= k; i++) s += Math.exp(logFact[n] - logFact[i] - logFact[n - i] + i * lp + (n - i) * lq);
  return s;
}
function quantile95(n, p) { let k = 0; while (binomCdfDirect(k, n, p) < 0.95) k++; return k; }
{
  const q1 = quantile95(1000, P0_EXACT);
  const q2 = quantile95(1000, 0.0492);
  out.binomial = {
    p0_exact_recomputed: P0_EXACT,
    p0_rounded: 0.0492,
    k_G1_exact_p0: q1,
    k_G1_rounded_p0: q2,
    frozen_k_G1: K_G1,
    k_G1_matches: q1 === K_G1 && q2 === K_G1,
    cdf_at_60_exact: binomCdfDirect(60, 1000, P0_EXACT),
    cdf_at_61_exact: binomCdfDirect(61, 1000, P0_EXACT),
    tail_at_61_exact: 1 - binomCdfDirect(61, 1000, P0_EXACT),
    design_cdf_at_61_declared: design.gates.G1.cdf_at_k_G1_p0_exact,
    design_tail_at_61_declared: design.gates.G1.one_sided_tail_at_k_G1_p0_exact,
    cdf_matches_design: Math.abs(binomCdfDirect(61, 1000, P0_EXACT) - design.gates.G1.cdf_at_k_G1_p0_exact) < 1e-10,
    smallest_k_with_cdf_ge_095_is_61: binomCdfDirect(60, 1000, P0_EXACT) < 0.95 && binomCdfDirect(61, 1000, P0_EXACT) >= 0.95,
    note: 'independent log-factorial direct summation; no incomplete-beta code used for the quantile',
  };
  log('binomial k_G1', q1, q2);
}

/* ================================================================== */
/* 3. G1/G2 from raw p_values only, plus E1..E5 and alpha/c scans      */
/* ================================================================== */
const baseP = new Float64Array(NW * 3);
for (let w = 0; w < NW; w++) {
  const pv = W[w].p_values;
  baseP[w * 3] = pv[0]; baseP[w * 3 + 1] = pv[1]; baseP[w * 3 + 2] = pv[2];
}
const anyDisc = (arr, w, th) => arr[w * 3] < th || arr[w * 3 + 1] < th || arr[w * 3 + 2] < th;
const countNoise = (arr, th) => { let c = 0; for (let w = 0; w < R; w++) if (anyDisc(arr, w, th)) c++; return c; };
const classRate = (arr, k, th) => { let c = 0; for (let w = k * R; w < (k + 1) * R; w++) if (arr[w * 3 + (k - 1)] < th) c++; return c / R; };
function transformEl(p, engine) {
  if (engine === 'E0') return p;
  if (engine === 'E1') return 1;
  if (engine === 'E2') return 0;
  if (engine === 'E3') return p; // handled per-index
  if (engine === 'E4') return Math.min(1, (2 / 3) * p);
  if (engine === 'E5') return p / 2;
  throw new Error(engine);
}
function transformArr(arr, engine) {
  const o = new Float64Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    if (engine === 'E3') o[i] = i % 3 === 0 ? arr[i] : 1;
    else o[i] = transformEl(arr[i], engine);
  }
  return o;
}
const engines = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'];
const baselineGates = {};
for (const e of engines) {
  const t = transformArr(baseP, e);
  const g1 = countNoise(t, TH);
  const rates = { power_1: classRate(t, 1, TH), power_2: classRate(t, 2, TH), power_3: classRate(t, 3, TH) };
  baselineGates[e] = { G1_count: g1, G1_pass: g1 <= K_G1, G2_rates: rates, G2_pass: Math.min(...Object.values(rates)) >= design.gates.G2.threshold };
}
const divisorScan = {};
for (const c of [1.8, 2, 2.2, 2.5, 2.8, 3, 3.2, 3.5, 4, 5, 6]) {
  const th = ALPHA / c;
  const counts = {};
  for (let k = 1; k <= 3; k++) counts['power_' + k] = classRate(baseP, k, th);
  divisorScan['alpha/' + c] = { threshold: th, noise_discoveries: countNoise(baseP, th), power_any: (() => { let n = 0; for (let w = R; w < NW; w++) if (anyDisc(baseP, w, th)) n++; return n / 3000; })(), own_rates: counts };
}
out.raw = {
  n_worlds: NW,
  noise_discoveries_TH: countNoise(baseP, TH),
  power_discoveries_TH: ((() => { let n = 0; for (let w = R; w < NW; w++) if (anyDisc(baseP, w, TH)) n++; return n; })()),
  fdr_noise: countNoise(baseP, TH) / R,
  power: ((() => { let n = 0; for (let w = R; w < NW; w++) if (anyDisc(baseP, w, TH)) n++; return n; })()) / 3000,
  per_class_own_hits: { power_1: classRate(baseP, 1, TH) * R, power_2: classRate(baseP, 2, TH) * R, power_3: classRate(baseP, 3, TH) * R },
  suite_G1_noise: suite.gates.G1.observed.noise_discoveries,
  suite_G2: suite.gates.G2.observed,
  result_fdr_noise: result.fdr_noise,
  result_power: result.power,
  baseline_matrix: baselineGates,
  divisor_scan: divisorScan,
  note: 'G1/G2 for E0..E5 recomputed from raw p_values with the frozen transforms; E4 G1 count is the "knife-edge" number quoted in P0-0002-diagnosis P2-F3',
};
log('raw G1/G2', out.raw.noise_discoveries_TH, out.raw.per_class_own_hits, 'E4 G1', baselineGates.E4.G1_count);

/* ================================================================== */
/* 4. special functions (re-typed from the frozen engine source)      */
/* ================================================================== */
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
function lgamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = LANCZOS[0];
  for (let i = 1; i < 9; i++) x += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
const FPMIN = 1e-300;
function betacf(a, b, x) {
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}
function ibeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}
const twoSidedTP = (t, df = DF) => (!Number.isFinite(t) ? 0 : t === 0 ? 1 : ibeta(df / 2, 0.5, df / (df + t * t)));
/* independent Kolmogorov survival function (series definition; small-lambda branch) */
function kolmogorovP(lambda) {
  if (!(lambda > 0)) return 1;
  if (lambda < 0.5) {
    const a = (Math.PI * Math.PI) / (8 * lambda * lambda);
    let s = 0;
    for (let k = 1; k <= 200; k++) { const term = Math.exp(-((2 * k - 1) ** 2) * a); s += term; if (term < 1e-18) break; }
    return Math.min(1, Math.max(0, 1 - (Math.sqrt(2 * Math.PI) / lambda) * s));
  }
  let s = 0;
  for (let j = 1; j <= 200; j++) { const term = 2 * (j % 2 === 1 ? 1 : -1) * Math.exp(-2 * j * j * lambda * lambda); s += term; if (Math.abs(term) < 1e-18) break; }
  return Math.min(1, Math.max(0, s));
}
function ksUniformP(vals) {
  const n = vals.length;
  const u = Float64Array.from(vals); u.sort();
  let dP = 0, dM = 0;
  for (let i = 0; i < n; i++) { const a = (i + 1) / n - u[i], b = u[i] - i / n; if (a > dP) dP = a; if (b > dM) dM = b; }
  const D = Math.max(dP, dM);
  const lambda = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * D;
  return { D, p: kolmogorovP(lambda) };
}
/* spot checks of the t machinery that do not rely on the frozen engine's own self-tests */
{
  const check = [];
  check.push({ what: 'twoSidedTP(1,df=1)=0.5', got: twoSidedTP(1, 1), want: 0.5, ok: Math.abs(twoSidedTP(1, 1) - 0.5) < 1e-12 });
  check.push({ what: 'twoSidedTP(1,df=2)=1-1/sqrt(3)', got: twoSidedTP(1, 2), ok: Math.abs(twoSidedTP(1, 2) - (1 - 1 / Math.sqrt(3))) < 1e-12 });
  const p2394 = twoSidedTP(2.394);
  const normalApprox = 2 * (1 - 0.5 * (1 + erf((2.394) / Math.SQRT2)));
  check.push({ what: 'twoSidedTP(2.394) vs normal approx (df=2398)', got: p2394, want: normalApprox, diff: Math.abs(p2394 - normalApprox), ok: Math.abs(p2394 - normalApprox) < 5e-4 });
  check.push({ what: 'kolmogorovP(1.628)~0.01', got: kolmogorovP(1.628), ok: Math.abs(kolmogorovP(1.628) - 0.01) < 5e-4 });
  check.push({ what: 'kolmogorovP(1.358)~0.05', got: kolmogorovP(1.358), ok: Math.abs(kolmogorovP(1.358) - 0.05) < 2e-3 });
  out.special_function_spot_checks = check;
}

function erf(x) {
  const s = x < 0 ? -1 : 1; const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return s * y;
}
const normalCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

/* ================================================================== */
/* 5. re-typed world generator + transforms + cross implementation    */
/* ================================================================== */
function mulberry32(state) { let a = state >>> 0; return function () { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function splitmix32(x) { x = (x + 0x9e3779b9) | 0; let z = x; z = Math.imul(z ^ (z >>> 16), 0x85ebca6b); z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35); return (z ^ (z >>> 16)) >>> 0; }
const makeRng = (seed) => mulberry32(splitmix32(seed >>> 0));
function normal(rng) { const u1 = 1 - rng(), u2 = rng(); return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); }
function generateWorld(baseSeed, index, classTag) {
  const worldSeed = (baseSeed + 100003 * (index + 1) + 1000 * classTag) >>> 0;
  const rng = makeRng(worldSeed);
  const x1 = new Float64Array(N_ROWS), x2 = new Float64Array(N_ROWS), x3 = new Float64Array(N_ROWS), y = new Float64Array(N_ROWS);
  for (let r = 0; r < N_ROWS; r++) {
    const a = normal(rng), b = normal(rng), c = normal(rng), e = normal(rng);
    x1[r] = a; x2[r] = b; x3[r] = c;
    y[r] = e + (classTag === 1 ? BETA * a : classTag === 2 ? BETA * b : classTag === 3 ? BETA * c : 0);
  }
  const xs = [x1, x2, x3];
  for (let k = 0; k < 3; k++) { let s = 0; for (let i = 0; i < N_ROWS; i++) s += xs[k][i]; const m = s / N_ROWS; for (let i = 0; i < N_ROWS; i++) xs[k][i] -= m; }
  let my = 0; for (let i = 0; i < N_ROWS; i++) my += y[i]; my /= N_ROWS;
  for (let i = 0; i < N_ROWS; i++) y[i] -= my;
  const Sxx = [0, 0, 0]; for (let k = 0; k < 3; k++) { let s = 0; for (let i = 0; i < N_ROWS; i++) s += xs[k][i] * xs[k][i]; Sxx[k] = s; }
  let Syy = 0; for (let i = 0; i < N_ROWS; i++) Syy += y[i] * y[i];
  return { seed: worldSeed, dx: xs, dy: y, Sxx, Syy };
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < N_ROWS; i++) s += a[i] * b[i]; return s; };
function pFromSums(Sxy, Sxx, Syy) {
  const denom = Sxx * Syy - Sxy * Sxy;
  if (!(denom > 0)) return Sxy === 0 ? 1 : 0;
  if (Sxy === 0) return 1;
  return ibeta(DF / 2, 0.5, denom / (Sxx * Syy));
}
function evaluateP(world) { const p = new Float64Array(3); for (let k = 0; k < 3; k++) p[k] = pFromSums(dot(world.dx[k], world.dy), world.Sxx[k], world.Syy); return p; }
function evaluateWithY(world, y) { const p = new Float64Array(3); for (let k = 0; k < 3; k++) p[k] = pFromSums(dot(world.dx[k], y), world.Sxx[k], world.Syy); return p; }
function permuteWithinUnit(dy, rng) {
  const out = Float64Array.from(dy);
  for (let u = 0; u < N_UNITS; u++) { const base = u * N_PERIODS; for (let i = N_PERIODS - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; const a = base + i, b = base + j; const t = out[a]; out[a] = out[b]; out[b] = t; } }
  return out;
}
function shuffleUnitBlocks(dy, rng) {
  const perm = new Int32Array(N_UNITS); for (let i = 0; i < N_UNITS; i++) perm[i] = i;
  for (let i = N_UNITS - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  const out = new Float64Array(N_ROWS);
  for (let u = 0; u < N_UNITS; u++) { const src = perm[u] * N_PERIODS, dst = u * N_PERIODS; for (let t = 0; t < N_PERIODS; t++) out[dst + t] = dy[src + t]; }
  return out;
}
function crossCounts(world, rng) {
  const counts = new Uint8Array(3);
  const y = Float64Array.from(world.dy);
  const dx0 = world.dx[0], dx1 = world.dx[1], dx2 = world.dx[2];
  const s = [dot(dx0, world.dy), dot(dx1, world.dy), dot(dx2, world.dy)];
  const thr2 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const denom = world.Sxx[k] * world.Syy - s[k] * s[k];
    const t2 = denom > 0 ? (s[k] * s[k] * DF) / denom : Infinity;
    thr2[k] = Number.isFinite(t2) ? (t2 * world.Sxx[k] * world.Syy) / (DF + t2) : world.Sxx[k] * world.Syy;
  }
  for (let b = 0; b < B; b++) {
    if (counts[0] >= B_RANK && counts[1] >= B_RANK && counts[2] >= B_RANK) break;
    for (let u = 0; u < N_UNITS; u++) { const base = u * N_PERIODS; for (let i = N_PERIODS - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; const a = base + i, c = base + j; const t = y[a]; y[a] = y[c]; y[c] = t; } }
    let a0 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < N_ROWS; i++) { const v = y[i]; a0 += dx0[i] * v; a1 += dx1[i] * v; a2 += dx2[i] * v; }
    if (counts[0] < B_RANK && a0 * a0 >= thr2[0]) counts[0]++;
    if (counts[1] < B_RANK && a1 * a1 >= thr2[1]) counts[1]++;
    if (counts[2] < B_RANK && a2 * a2 >= thr2[2]) counts[2]++;
  }
  return counts;
}
function crossDiscovered(counts, w, engine) {
  if (engine === 'E1') return false;
  if (engine === 'E2') return true;
  const off = w * 3;
  if (engine === 'E3') return (1 + counts[off]) / (B + 1) < TH;
  const t2 = engine === 'E4' ? ALPHA / 2 : engine === 'E5' ? (2 * ALPHA) / 3 : TH;
  for (let k = 0; k < 3; k++) if ((1 + counts[off + k]) / (B + 1) < t2) return true;
  return false;
}

/* regenerate the frozen run from raw[].seed */
log('regenerating 4000 worlds from raw[].seed ...');
const genP = new Float64Array(NW * 3), m1P = new Float64Array(NW * 3), m2P = new Float64Array(NW * 3);
const crossCount = new Uint8Array(NW * 3);
let maxBaseDiff = 0, seedMismatch = 0, worldIdMismatch = 0;
const tGenStart = Date.now();
for (let w = 0; w < NW; w++) {
  const classTag = (w / R) | 0, index = w % R;
  const world = generateWorld(SEED, index, classTag);
  if (world.seed !== W[w].seed) seedMismatch++;
  const expectKind = classTag === 0 ? 'noise' : 'power';
  const expectClass = classTag === 0 ? 'noise' : 'power_' + classTag;
  if (W[w].kind !== expectKind || W[w].class !== expectClass) worldIdMismatch++;
  const p0 = evaluateP(world), off = w * 3;
  for (let k = 0; k < 3; k++) { genP[off + k] = p0[k]; const d = Math.abs(p0[k] - baseP[off + k]); if (d > maxBaseDiff) maxBaseDiff = d; }
  const p1 = evaluateWithY(world, permuteWithinUnit(world.dy, makeRng((world.seed + 700001) >>> 0)));
  const p2 = evaluateWithY(world, shuffleUnitBlocks(world.dy, makeRng((world.seed + 800003) >>> 0)));
  for (let k = 0; k < 3; k++) { m1P[off + k] = p1[k]; m2P[off + k] = p2[k]; }
}
log('regenerated + m1/m2 in', ((Date.now() - tGenStart) / 1000).toFixed(1), 's; maxBaseDiff', maxBaseDiff.toExponential(3));

/* G5 permutation counts (expensive; only the main run) */
const tCrossStart = Date.now();
for (let w = 0; w < NW; w++) {
  const classTag = (w / R) | 0, index = w % R;
  const world = generateWorld(SEED, index, classTag);
  const cc = crossCounts(world, makeRng((world.seed + 42424243) >>> 0));
  crossCount[w * 3] = cc[0]; crossCount[w * 3 + 1] = cc[1]; crossCount[w * 3 + 2] = cc[2];
}
log('crossCounts (B=99) recomputed in', ((Date.now() - tCrossStart) / 1000).toFixed(1), 's');

/* ================================================================== */
/* 6. recomputed gates and full E0..E5 matrix                         */
/* ================================================================== */
function gateResult(arrBase, arrM1, arrM2, crossCount, engine) {
  const tp = transformArr(arrBase, engine), m1t = transformArr(arrM1, engine), m2t = transformArr(arrM2, engine);
  const g1Count = countNoise(tp, TH);
  const g2 = { power_1: classRate(tp, 1, TH), power_2: classRate(tp, 2, TH), power_3: classRate(tp, 3, TH) };
  const nullCount = (arr) => { let c = 0; for (let w = 0; w < R; w++) if (anyDisc(arr, w, TH)) c++; return c; };
  const m1c = nullCount(m1t), m2c = nullCount(m2t);
  const ks = [];
  let g4ok = true;
  for (const [label, arr] of [['m1', m1t], ['m2', m2t]]) {
    for (let k = 0; k < 3; k++) {
      const vals = new Float64Array(R * 3); let j = 0;
      for (let w = R; w < NW; w++) vals[j++] = arr[w * 3 + k];
      const r = ksUniformP(vals);
      ks.push({ transform: label, mechanism: k + 1, D: r.D, p_value: r.p });
      if (!(r.p > KS_ALPHA)) g4ok = false;
    }
  }
  let matches = 0, tDisc = 0, pDisc = 0;
  for (let w = 0; w < NW; w++) { const a = anyDisc(tp, w, TH), b = crossDiscovered(crossCount, w, engine); if (a) tDisc++; if (b) pDisc++; if (a === b) matches++; }
  const g5 = { agreement: matches / NW, matches, worlds: NW, t_discoveries: tDisc, perm_discoveries: pDisc };
  const pass = {
    G1: g1Count <= K_G1, G2: Math.min(...Object.values(g2)) >= design.gates.G2.threshold,
    G3: m1c <= K_G1 && m2c <= K_G1, G4: g4ok, G5: g5.agreement >= design.gates.G5.threshold,
  };
  return { engine, pass, observed: { G1_noise: g1Count, G2: g2, G3: { m1: m1c, m2: m2c }, G4_ks: ks, G4_min_p: Math.min(...ks.map((x) => x.p_value)), G5: g5 } };
}
const recomputedMatrix = {};
for (const e of engines) recomputedMatrix[e] = gateResult(genP, m1P, m2P, crossCount, e);
const suiteCompare = {};
for (const e of engines) {
  const s = suite.discrimination_matrix[e];
  const r = recomputedMatrix[e];
  suiteCompare[e] = {
    suite_gates: s.gates, recomputed_gates: r.pass,
    G1: { suite: s.gates.G1, recomputed: r.pass.G1 }, G2: { suite: s.gates.G2, recomputed: r.pass.G2 },
    G3: { suite: s.gates.G3, recomputed: r.pass.G3 }, G4: { suite: s.gates.G4, recomputed: r.pass.G4 },
    G5: { suite: s.gates.G5, recomputed: r.pass.G5 },
    failing_gates_match: JSON.stringify(s.failing_gates) === JSON.stringify(Object.keys(r.pass).filter((k) => !r.pass[k])),
  };
  suiteCompare[e].gates_match = ['G1', 'G2', 'G3', 'G4', 'G5'].every((g) => s.gates[g] === r.pass[g]);
}
out.regenerated = {
  seed_mismatch: seedMismatch, kind_class_mismatch: worldIdMismatch,
  max_abs_baseline_p_diff_vs_raw: maxBaseDiff,
  baseline_reproduces_raw: maxBaseDiff < 1e-12,
  p_machinery_note: 'special functions re-typed from probes/P0-0002-engine.mjs; the t p-value is additionally spot-checked against the normal limit at df=2398 (see special_function_spot_checks)',
};
out.gates = {
  suite_G3: suite.gates.G3.observed, recomputed_G3: recomputedMatrix.E0.observed.G3,
  suite_G4_ks: suite.gates.G4.observed.ks.map((x) => ({ t: x.transform, k: x.mechanism, D: x.D, p: x.p_value })),
  recomputed_G4_ks: recomputedMatrix.E0.observed.G4_ks.map((x) => ({ t: x.transform, k: x.mechanism, D: x.D, p: x.p_value })),
  suite_G5: suite.gates.G5.observed, recomputed_G5: recomputedMatrix.E0.observed.G5,
  suite_G1: suite.gates.G1.observed, recomputed_G1: recomputedMatrix.E0.observed.G1_noise,
  suite_G2: suite.gates.G2.observed, recomputed_G2: recomputedMatrix.E0.observed.G2,
  suite_compare: suiteCompare,
  matrix_reproduces_suite: Object.values(suiteCompare).every((x) => x.gates_match && x.failing_gates_match),
};
log('G3 recomputed', JSON.stringify(recomputedMatrix.E0.observed.G3), 'G5', JSON.stringify(recomputedMatrix.E0.observed.G5), 'matrix match', out.gates.matrix_reproduces_suite);

/* ================================================================== */
/* 7. analytic G5 root cause from raw p-values alone                  */
/* ================================================================== */
const binomCdfSmall = (k, n, p) => { if (k < 0) return 0; if (k >= n) return 1; if (!(p > 0)) return 1; let s = 0; for (let i = 0; i <= k; i++) s += Math.exp(logFact[n] - logFact[i] - logFact[n - i] + i * Math.log(p) + (n - i) * Math.log(1 - p)); return Math.min(1, s); };
/* ---- measured decomposition of the frozen G5 disagreement (from the recomputed runs) ---- */
const PERM_SD = 0.957;   // conditional sd of the permutation-null t statistic (see section 9)
const PERM_SHIFT = 0.316; // conditional mean shift of the permutation null in the own-signal class
const qFromP = (p) => { const tAbs = zQuantile(1 - p / 2); return normalCdf((-tAbs - PERM_SHIFT) / PERM_SD) + 1 - normalCdf((tAbs - PERM_SHIFT) / PERM_SD); };
const g5decomp = { noise: { t: 0, perm: 0, both: 0, tOnly: 0, permOnly: 0, neither: 0 }, power: { t: 0, perm: 0, both: 0, tOnly: 0, permOnly: 0, neither: 0 }, tOnlyOwnP: { below_0p01: 0, band_0p01_to_TH: 0, at_or_above_TH: 0 }, permOnlyOwnP: [] };
for (let w = 0; w < NW; w++) {
  const kind = w < R ? 'noise' : 'power';
  const tD = anyDisc(baseP, w, TH);
  const off = w * 3;
  const c = [crossCount[off], crossCount[off + 1], crossCount[off + 2]];
  const pD = c.some((x) => (1 + x) / (B + 1) < TH);
  const g = g5decomp[kind];
  if (tD) g.t++; if (pD) g.perm++;
  if (tD && pD) g.both++; else if (tD) { g.tOnly++; if (kind === 'power') { const kk = (w / R) | 0; const p = baseP[off + (kk - 1)]; if (p < 1 / (B + 1)) g5decomp.tOnlyOwnP.below_0p01++; else if (p < TH) g5decomp.tOnlyOwnP.band_0p01_to_TH++; else g5decomp.tOnlyOwnP.at_or_above_TH++; } } else if (pD) { g.permOnly++; if (kind === 'power') g5decomp.permOnlyOwnP.push(baseP[off + ((w / R) | 0) - 1]); } else g.neither++;
}
/* ---- B sweep: model P(discover) with the *correct* conditional-permutation semantics ---- */
function predictAgreement(Bx) {
  const X = (Bx + 1) * TH;
  const m = Math.ceil(X) - 2;                  // largest count c with (1+c)/(B+1) < TH
  const nonSignal = (m + 1) / (Bx + 1);        // rank-uniform under the null (exchangeability), independent of the t p-value
  let expMatches = 0, expPermDisc = 0, expTOnly = 0, expPOnly = 0;
  for (let w = 0; w < NW; w++) {
    const off = w * 3;
    const t = anyDisc(baseP, w, TH);
    let b;
    if (w < R) b = 1 - Math.pow(1 - nonSignal, 3);
    else {
      const kk = (w / R) | 0;
      const q = qFromP(Math.min(1, Math.max(1e-15, baseP[off + (kk - 1)])));
      const sig = binomCdfSmall(m, Bx, q);
      b = 1 - (1 - sig) * Math.pow(1 - nonSignal, 2);
    }
    if (t) { expTOnly += 1 - b; expMatches += b; } else { expPOnly += b; expMatches += 1 - b; }
    expPermDisc += b;
  }
  return { B: Bx, min_attainable_p: 1 / (Bx + 1), max_attainable_discovery_p: (m + 1) / (Bx + 1), count_cutoff_m: m, predicted_agreement: expMatches / NW, predicted_perm_discoveries: expPermDisc, predicted_t_only: expTOnly, predicted_perm_only: expPOnly };
}
const bSweep = [99, 199, 299, 499, 599, 999, 1999].map(predictAgreement);
{
  const ownBand = g5decomp.tOnlyOwnP.band_0p01_to_TH;
  const ownTotal = g5decomp.tOnlyOwnP.below_0p01 + g5decomp.tOnlyOwnP.band_0p01_to_TH + g5decomp.tOnlyOwnP.at_or_above_TH;
  out.g5_analytic = {
    p_perm_definition: 'p_perm=(1+count)/(B+1) with B=99; decision p_perm < alpha/3 = 1/60',
    min_attainable_p: 1 / (B + 1),
    threshold: TH,
    only_count_zero_discovers: 'yes: (1+1)/100 = 0.02 > 1/60, so discovery requires count = 0, i.e. the observed |t| must exceed all 99 permuted |t|',
    effective_level_gap: 'the per-mechanism level available to the permutation decision is 0.01, i.e. 60% of the frozen 1/60; under the null this is exact (exchangeability: P(count=0)=1/(B+1)), under the positive control it is systematically less powerful than the t test at 1/60',
    measured_decomposition: g5decomp,
    measured: recomputedMatrix.E0.observed.G5,
    diagnosis_claim_band_fraction: 'P2-F1: "for a positive-control world whose true two-sided p lies in (0.01, 0.0167) - about 20% of the 0.08-effect power worlds"',
    band_fraction_of_all_power_worlds: ownBand / 3000,
    band_fraction_of_t_only_disagreements: ownBand / ownTotal,
    disagreements_explained_by_band: ownBand / (ownTotal),
    predicted_B_sweep: bSweep,
    prediction_matches_measurement_at_B99: Math.abs(bSweep[0].predicted_agreement - recomputedMatrix.E0.observed.G5.agreement) < 0.02,
    note: 'model: noise / non-signal mechanisms are rank-uniform under the conditional permutation null (P=(m+1)/(B+1)); the one signal mechanism uses q(p)=P(|perm-null t|>=|t_ref(p)|) with measured perm-null mean/sd 0.316/0.957',
  };
  log('G5 analytic B99 predicted', bSweep[0].predicted_agreement, bSweep[0].predicted_perm_discoveries, 'measured', recomputedMatrix.E0.observed.G5.agreement, recomputedMatrix.E0.observed.G5.perm_discoveries, 't-only band', ownBand, '/', ownTotal);
}

/* ================================================================== */
/* 8. KS implementation calibration on true uniforms                  */
/* ================================================================== */
function mulberry32local(state) { let a = state >>> 0; return function () { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
{
  const rng = mulberry32local(1234567);
  const reps = 4000, n = 3000;
  const buf = new Float64Array(n);
  let fails = 0, minP = 1;
  for (let r = 0; r < reps; r++) {
    for (let i = 0; i < n; i++) buf[i] = rng();
    const { p } = ksUniformP(buf);
    if (p < minP) minP = p;
    if (!(p > 0.01)) fails++;
  }
  out.ks_calibration = {
    reps, n, threshold: 0.01, false_reject_rate: fails / reps, expected_rate: 0.01,
    min_p_seen: minP,
    note: 'KS asymptotic p with Stephens correction; the gate rejects when p <= 0.01',
  };
  // independent check of the reported main-run D -> p mapping
  out.ks_calibration.reported_D_to_p = suite.gates.G4.observed.ks.map((x) => {
    const lambda = (Math.sqrt(3000) + 0.12 + 0.11 / Math.sqrt(3000)) * x.D;
    return { transform: x.transform, mechanism: x.mechanism, D: x.D, suite_p: x.p_value, my_series_p: kolmogorovP(lambda), diff: Math.abs(kolmogorovP(lambda) - x.p_value) };
  });
  log('KS calibration false-reject rate', (fails / reps).toFixed(4), 'min p', minP.toExponential(2));
}

/* ================================================================== */
/* 9. G4/m1 contamination model                                       */
/* ================================================================== */
{
  // Derived randomization moments for the own mechanism in a power_k world.
  // E_perm[Sxy] = beta * 12 * sum_i (xbar_i - xbar)^2 ; conditional sd(Sxy) from within-unit permutation.
  // Use world regeneration on a sample to *measure* the moments rather than assume them.
  const sample = 120;
  const measured = [];
  for (let k = 1; k <= 3; k++) {
    const mus = [], sds = [];
    for (let i = 0; i < sample; i++) {
      const world = generateWorld(SEED, i, k);
      const rng = makeRng((world.seed + 900001) >>> 0);
      const ts = [];
      for (let r = 0; r < 240; r++) {
        const y = permuteWithinUnit(world.dy, rng);
        const Sxy = dot(world.dx[k - 1], y);
        const t = Sxy / Math.sqrt((world.Sxx[k - 1] * world.Syy - Sxy * Sxy) / DF);
        ts.push(t);
      }
      const m = ts.reduce((a, b) => a + b, 0) / ts.length;
      const v = ts.reduce((a, b) => a + (b - m) * (b - m), 0) / (ts.length - 1);
      mus.push(m); sds.push(Math.sqrt(v));
    }
    const meanMu = mus.reduce((a, b) => a + b, 0) / mus.length;
    const sdMu = Math.sqrt(mus.reduce((a, b) => a + (b - meanMu) ** 2, 0) / (mus.length - 1));
    const meanSd = sds.reduce((a, b) => a + b, 0) / sds.length;
    const predShift = (() => {
      let num = 0, den = 0;
      // beta*12*sum (xbar-xbarall)^2 / Sxx, averaged over sample
      for (let i = 0; i < sample; i++) {
        const world = generateWorld(SEED, i, k);
        const xs = world.dx[k - 1];
        let mean = 0; for (let u = 0; u < N_UNITS; u++) { let s = 0; for (let t = 0; t < N_PERIODS; t++) s += xs[u * N_PERIODS + t]; mean += s / N_PERIODS; } mean /= N_UNITS;
        let ss = 0; for (let u = 0; u < N_UNITS; u++) { let s = 0; for (let t = 0; t < N_PERIODS; t++) s += xs[u * N_PERIODS + t]; const xb = s / N_PERIODS; ss += (xb - mean) * (xb - mean); }
        num += (BETA * 12 * ss) / world.Sxx[k - 1];
        den++;
      }
      return num / den;
    })();
    measured.push({ mechanism: k, measured_mean_t_perm: meanMu, measured_sd_t_perm: meanSd, measured_sd_of_world_mean: sdMu, predicted_mean_shift: predShift });
  }
  // drift of the two-sided p CDF for the own class under N(predShift, sd^2)
  const ownDist = { mu: measured[0].measured_mean_t_perm, sd: Math.hypot(measured[0].measured_sd_t_perm, measured[0].measured_sd_of_world_mean) };
  const cdf = (u, mu, sd) => {
    const c = zQuantile(1 - u / 2);
    return normalCdf((-c - mu) / sd) + 1 - normalCdf((c - mu) / sd);
  };
  const grid = []; let maxDrift = 0;
  for (let u = 0.02; u < 0.99; u += 0.01) { const d = (cdf(u, ownDist.mu, ownDist.sd) - u) / 3; grid.push({ u: +u.toFixed(2), drift: d }); if (Math.abs(d) > Math.abs(maxDrift)) maxDrift = d; }
  // empirical check on the real main-run m1 p-values (own class, mechanism 1)
  const emp = [];
  for (const u of [0.05, 0.1, 0.2, 0.3, 0.5, 0.8]) {
    let c = 0; const n = R;
    for (let w = R; w < 2 * R; w++) if (m1P[w * 3 + 0] <= u) c++;
    emp.push({ u, empirical_own_class_cdf: c / n, model_cdf: cdf(u, ownDist.mu, ownDist.sd), uniform: u });
  }
  // model simulation of the per-test KS failure rate for m1 (one own class contaminated) and m2 (true null)
  function modelKsFail(mu, sd, reps) {
    const rng = mulberry32local(918273);
    const buf = new Float64Array(R * 3);
    let fails = 0;
    for (let r = 0; r < reps; r++) {
      let j = 0;
      for (let i = 0; i < R; i++) { // own class: t ~ N(mu, sd^2) two-sided p
        const z = mu + sd * boxMuller(rng);
        buf[j++] = 2 * (1 - normalCdf(Math.abs(z)));
      }
      for (let i = 0; i < 2 * R; i++) buf[j++] = rng();
      const { p } = ksUniformP(buf);
      if (!(p > 0.01)) fails++;
    }
    return fails / reps;
  }
  out.g4_m1_contamination = {
    design_hypothesis: 'P2-F4: m1 within-unit permutation preserves unit means of y; the between-unit 0.08 signal survives pooled OLS (no unit FE), so the 3000-power-value m1 sample is not a true null, inflating G4 to ~12-15% replica failure (diagnosis claims 12/300=4.0% per m1 KS test vs 2/300 m2=0.67%)',
    measured_m1_randomization_moments: measured,
    own_class_model_params: ownDist,
    predicted_mean_shift_b_units: measured.map((x) => x.predicted_mean_shift),
    own_class_p_cdf_max_drift: maxDrift,
    own_class_cdf_grid: grid,
    empirical_vs_model: emp,
    model_ks_failure_rate_m1: modelKsFail(ownDist.mu, ownDist.sd, 1200),
    model_ks_failure_rate_m2_true_null: modelKsFail(0, 1.0, 1200),
    diagnosis_claimed_m1_per_test_failure: 0.04,
    diagnosis_claimed_m2_per_test_failure: 0.0067,
    diagnosis_replica_G4_failures: '30/200 = 0.15',
    note: 'model: 1000 own-class draws from N(mu,sd) two-sided p + 2000 uniform; mu/sd measured on 120 regenerated worlds x 240 permutations',
  };
  log('G4 model m1 fail rate', out.g4_m1_contamination.model_ks_failure_rate_m1, 'm2', out.g4_m1_contamination.model_ks_failure_rate_m2_true_null, 'max drift', maxDrift);
}

/* quantile helper for the model */
function zQuantile(p) {
  let lo = -8, hi = 8;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (normalCdf(m) < p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
function boxMuller(rng) { const u1 = 1 - rng(), u2 = rng(); return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); }

/* ================================================================== */
/* 10. replica false-failure study for G1/G3/G4 (G5 skipped)          */
/* ================================================================== */
function replicaGates(repSeed) {
  const r1 = new Float64Array(NW * 3), r1m = new Float64Array(NW * 3), r2m = new Float64Array(NW * 3);
  for (let w = 0; w < NW; w++) {
    const classTag = (w / R) | 0, index = w % R;
    const world = generateWorld(repSeed, index, classTag);
    const off = w * 3;
    const p0 = evaluateP(world);
    const p1 = evaluateWithY(world, permuteWithinUnit(world.dy, makeRng((world.seed + 700001) >>> 0)));
    const p2 = evaluateWithY(world, shuffleUnitBlocks(world.dy, makeRng((world.seed + 800003) >>> 0)));
    for (let k = 0; k < 3; k++) { r1[off + k] = p0[k]; r1m[off + k] = p1[k]; r2m[off + k] = p2[k]; }
  }
  const g1c = countNoise(r1, TH);
  const g1 = g1c <= K_G1;
  const g2ok = Math.min(classRate(r1, 1, TH), classRate(r1, 2, TH), classRate(r1, 3, TH)) >= 0.8;
  const m1c = countNoise(r1m, TH), m2c = countNoise(r2m, TH);
  const g3 = m1c <= K_G1 && m2c <= K_G1;
  const ksTests = [];
  for (const [label, arr] of [['m1', r1m], ['m2', r2m]]) for (let k = 0; k < 3; k++) {
    const vals = new Float64Array(R * 3); let j = 0;
    for (let w = R; w < NW; w++) vals[j++] = arr[w * 3 + k];
    const rr = ksUniformP(vals);
    ksTests.push({ transform: label, mechanism: k + 1, D: rr.D, p: rr.p, pass: rr.p > 0.01 });
  }
  const g4 = ksTests.every((x) => x.pass);
  return { repSeed, G1: g1, G1_count: g1c, G2: g2ok, G3: g3, m1_count: m1c, m2_count: m2c, G4: g4, ksTests, family: g1 && g3 && g4 };
}
{
  const HARD_BUDGET_S = Number(process.env.REPLICA_BUDGET_S || 170);
  const results = [];
  const tStart = Date.now();
  let r = 0;
  while (r < 150) {
    if (r > 0 && (Date.now() - tStart) / 1000 > HARD_BUDGET_S) break;
    const repSeed = (SEED + 7777777 * (r + 1)) >>> 0;
    results.push(replicaGates(repSeed));
    r++;
    if (r === 1) log('one replica pipeline took', ((Date.now() - tStart) / 1000).toFixed(2), 's');
  }
  const n = results.length;
  const cnt = (key) => results.filter((x) => !x[key]).length;
  const g4ById = {};
  for (const x of results) for (const t of x.ksTests) { const key = t.transform + '_mech' + t.mechanism; g4ById[key] = (g4ById[key] || 0) + (t.pass ? 0 : 1); }
  out.replicas = {
    reps_run: n, budget_s: HARD_BUDGET_S,
    per_gate_failure_counts: { G1: cnt('G1'), G2: cnt('G2'), G3: cnt('G3'), G4: cnt('G4') },
    per_gate_failure_rates: { G1: cnt('G1') / n, G2: cnt('G2') / n, G3: cnt('G3') / n, G4: cnt('G4') / n },
    G3_m1_only_failures: results.filter((x) => x.m1_count > K_G1).length,
    G3_m2_only_failures: results.filter((x) => x.m2_count > K_G1).length,
    G4_per_test_failures: g4ById,
    family_G1_G3_G4_failures: cnt('family'), family_rate: cnt('family') / n,
    family_failure_rate_excluding_G4: results.filter((x) => !(x.G1 && x.G3)).length / n,
    diagnosis_claimed_200_replicas: { G1: '9/200', G3: '21/200', G4: '30/200', family: '54/200 = 0.27', G5: '200/200', m1_ks_per_test: '12/300 = 0.040', m2_ks_per_test: '2/300 = 0.0067' },
    elapsed_s: (Date.now() - tStart) / 1000,
    note: 'G5 permutation counts intentionally skipped (they cannot change G1/G3/G4); fresh replica seeds use the frozen formula repSeed=(seed+7777777*(r+1))>>>0; per-test KS rates here are directly comparable to the diagnosis P2-F4 diagnostic',
  };
  log('replicas', n, JSON.stringify(out.replicas.per_gate_failure_counts), 'G4 per test', JSON.stringify(g4ById), 'family', out.replicas.family_rate);
}

/* ================================================================== */
/* 11. reverse-exploitability scan                                    */
/* ================================================================== */
{
  // A threshold-only wrong engine: p-values identical to E0 (so G4 sees uniforms), decision at alpha/c.
  // Its honest permutation implementation (if it used one) would inherit the B=99 discreteness, but a
  // wrong engine that wants to pass can make its "independent" implementation copy its own decision,
  // which the frozen G5 accepts (agreement = 1). Scan c for G1/G2/G3 pass.
  const rows = [];
  for (const c of [2, 2.2, 2.4, 2.5, 2.6, 2.8, 3, 3.2, 3.5, 4, 5, 6]) {
    const th = ALPHA / c;
    const g1 = countNoise(baseP, th);
    const g2 = Math.min(classRate(baseP, 1, th), classRate(baseP, 2, th), classRate(baseP, 3, th));
    const m1c = countNoise(m1P, th), m2c = countNoise(m2P, th);
    // true world-level family error of this engine under the noise generator
    const pWorld = 1 - Math.pow(1 - th, 3);
    // false-failure rates of the three null gates if this engine were honest
    const pG1 = 1 - binomCdfSmall(K_G1, R, pWorld);
    const pG3 = 1 - Math.pow(1 - pG1, 2);
    rows.push({
      engine: `threshold alpha/${c} (not the frozen alpha/3 Bonferroni)`, divisor: c, threshold: th,
      G1_noise: g1, G1_pass: g1 <= K_G1, G2_min_rate: g2, G2_pass: g2 >= 0.8,
      G3_m1_noise: m1c, G3_m2_noise: m2c, G3_pass: m1c <= K_G1 && m2c <= K_G1,
      G4: 'pass (p-values unchanged / still uniform)',
      G5_with_copied_cross_implementation: 1.0,
      true_world_level_family_error: pWorld,
      replication_false_failure_rate_G1: pG1, replication_false_failure_rate_G3: pG3,
      passes_G1_to_G5_if_G5_copied: g1 <= K_G1 && g2 >= 0.8 && m1c <= K_G1 && m2c <= K_G1,
    });
  }
  out.reverse = {
    scan: rows,
    structural_facts: {
      G6c_is_engine_independent: 'G6(c) is defined over 200 replicas of the CORRECT engine E0, so its value (0.27 measured, 0.165 a-priori) is the same for every engine under test; the frozen suite can therefore never be passed by any engine if that number is honest.',
      suite_not_bound_to_raw_in_judge: 'scripts/judge.mjs checks design_hash/result_hash/script_hash and recomputes fdr_noise/power from raw (lines 191-268); it never reads suite.json, so G3/G4/G5/G6 and the whole matrix are self-attested and can be fabricated without touching raw.',
      G5_rewards_non_independence: 'G5 compares the engine baseline decision with a second implementation the engine itself codes; an engine that copies its baseline decision into the cross implementation gets agreement = 1.0 and passes, while the honest B=99 implementation of the correct engine gets 0.927 and fails.',
    },
    E1_E5_are_not_a_complete_bug_matrix: 'The matrix contains only degenerate/global transforms. A threshold-only miscalibration (alpha/2.5..alpha/5) leaves p-values uniform and passes G4, and passes G1/G2/G3 (see scan rows) whenever its realized noise count is <= 61.',
  };
  log('reverse scan rows passing G1-G5 (copied G5):', rows.filter((x) => x.passes_G1_to_G5_if_G5_copied).map((x) => x.engine).join('; '));
}

out.timing = { total_s: elapsed() };
out.script_sha256 = sha256(readText(P('kills', 'recheck-0002.mjs')));
out.raw_sha256 = sha256(readText(P('probes', 'P0-0002-raw.json')));
out.suite_sha256 = sha256(readText(P('probes', 'P0-0002-suite.json')));
out.result_sha256 = sha256(readText(P('probes', 'P0-0002-result.json')));
out.design_sha256_file = sha256(designText);

fs.writeFileSync(P('kills', 'recheck-0002.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
log('wrote kills/recheck-0002.json');
