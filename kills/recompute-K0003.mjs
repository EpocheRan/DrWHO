#!/usr/bin/env node
/**
 * K-0003 independent recomputation (Skeptic, fresh context).
 * Reads ONLY: probes/P0-0003-{design,raw,suite,result,dryrun}.json,
 * probes/P0-0003-engine.mjs (bytes only, for script_hash), history/*.
 * Writes: kills/recompute-K0003.json (this script lives in kills/ and its
 * output is confined to kills/).  It does not modify probes/.
 *
 * No engine import: the world generator / t-test / binomial / KS are
 * re-implemented from the frozen design text, not from the engine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readText, sha256, canonical } from '../scripts/lib.mjs';

const P = (name) => path.join(ROOT, 'probes', name);
const J = (name) => JSON.parse(readText(P(name)));
const design = J('P0-0003-design.json');
const raw = J('P0-0003-raw.json');
const suite = J('P0-0003-suite.json');
const result = J('P0-0003-result.json');
const dryrun = J('P0-0003-dryrun.json');
const engineText = readText(P('P0-0003-engine.mjs'));
const engineAbs = P('P0-0003-engine.mjs');
const hashes = {};
const problems = [];
const ok = (cond, msg) => { if (!cond) problems.push(msg); return !!cond; };

/* ---------- 1. hash / chain checks (independent) ---------- */
hashes.design_file = sha256(readText(P('P0-0003-design.json')));
hashes.raw_file = sha256(readText(P('P0-0003-raw.json')));
hashes.suite_file = sha256(readText(P('P0-0003-suite.json')));
hashes.engine_file = sha256(engineText);
{
  const { design_hash, ...body } = design;
  hashes.design_canonical = sha256(canonical(body));
}
hashes.result_canonical_raw = sha256(canonical(raw));
ok(result.design_hash === hashes.design_canonical, 'result.design_hash != canonical(design)');
ok(design.design_hash === hashes.design_canonical, 'design.design_hash != canonical(design-body)');
ok(result.script_hash === hashes.engine_file, 'result.script_hash != sha256(engine bytes)');
ok(result.result_hash === hashes.result_canonical_raw, 'result.result_hash != sha256(canonical(raw))');
ok(result.artifact_hashes.raw_file === hashes.raw_file, 'artifact_hashes.raw_file mismatch');
ok(result.artifact_hashes.suite_file === hashes.suite_file, 'artifact_hashes.suite_file mismatch');
ok(result.artifact_hashes.design_file === hashes.design_file, 'artifact_hashes.design_file mismatch');
ok(design.dryrun.artifact_sha256 === sha256(readText(P('P0-0003-dryrun.json'))), 'design.dryrun.artifact_sha256 mismatch');

const historyLines = readText(path.join(ROOT, 'history', 'events.jsonl')).split(/\r?\n/).filter(Boolean);
const events = historyLines.map((l) => JSON.parse(l));
let prev = 'GENESIS';
const chain = [];
for (const ev of events) {
  const body = ev.sig === 2
    ? { seq: ev.seq, at: ev.at, type: ev.type, payload_path: ev.payload_path, payload_hash: ev.payload_hash }
    : { seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash };
  const expect = sha256(prev + canonical(body));
  const good = expect === ev.hash && ev.prev_hash === prev;
  chain.push({ seq: ev.seq, type: ev.type, chain_ok: good });
  if (!good) problems.push(`history seq ${ev.seq} chain hash mismatch`);
  prev = ev.hash;
}
const ev7 = events.find((e) => e.seq === 7);
ok(ev7 && ev7.type === 'probe-freeze-3', 'seq 7 is not probe-freeze-3');
ok(ev7 && ev7.payload_path === 'probes/P0-0003-design.json', 'seq 7 payload_path mismatch');
ok(ev7 && ev7.payload_hash === hashes.design_file, 'seq 7 payload_hash != sha256(design file bytes)');
ok(result.frozen_seq === 7 && result.frozen_hash === ev7.hash, 'result frozen_seq/frozen_hash mismatch');
const head = JSON.parse(readText(path.join(ROOT, 'history', 'HEAD.json')));
ok(head.count === events.length && head.head_hash === prev, 'HEAD.json does not match chain head');
const mt = (p) => fs.statSync(p).mtime.toISOString();
const times = {
  dryrun_mtime: mt(P('P0-0003-dryrun.json')),
  engine_mtime: mt(engineAbs),
  design_mtime: mt(P('P0-0003-design.json')),
  freeze_event_at: ev7.at,
  raw_mtime: mt(P('P0-0003-raw.json')),
  result_mtime: mt(P('P0-0003-result.json')),
  design_created_at_declared: design.created_at,
};
const T = (s) => Date.parse(s);
ok(T(times.design_mtime) < T(times.freeze_event_at), 'freeze event predates design file mtime');
ok(T(times.freeze_event_at) < T(times.raw_mtime), 'raw was written before the freeze event');
ok(T(times.dryrun_mtime) < T(times.design_mtime), 'dryrun not before design (calibration is pre-design, as claimed)');
ok(T(times.engine_mtime) > T(times.dryrun_mtime), 'engine file predates dryrun (contrary to claim)');
ok(T(times.design_created_at_declared) < T(times.dryrun_mtime), 'declared design.created_at does not precede dryrun');

/* ---------- 2. own special functions ---------- */
const LOGF = [0];
for (let i = 1; i <= 1005; i++) LOGF[i] = LOGF[i - 1] + Math.log(i);
const logChoose = (n, k) => LOGF[n] - LOGF[k] - LOGF[n - k];
function binomCdf(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  const lp = Math.log(p), lq = Math.log1p(-p);
  let s = 0;
  for (let j = 0; j <= k; j++) s += Math.exp(logChoose(n, j) + j * lp + (n - j) * lq);
  return Math.min(1, s);
}
function binomQuantile(n, p, level) {
  for (let k = 0; k <= n; k++) if (binomCdf(k, n, p) >= level) return k;
  return n;
}
const binomTailGE = (x, n, p) => 1 - binomCdf(x - 1, n, p);
// regularized incomplete beta via continued fraction (independent implementation)
function betacf(a, b, x) {
  const MAXIT = 500, EPS = 3e-16, FPMIN = 1e-300;
  let qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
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
    if (Math.abs(del - 1) <= EPS) break;
  }
  return h;
}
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
function betai(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbt = lgamma(a + b) - lgamma(a) - lgamma(b);
  const bt = Math.exp(lbt + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
function tTwoSidedP(t, df) {
  const a = Math.abs(t);
  if (!Number.isFinite(a)) return 0;
  return betai(df / 2, 0.5, df / (df + a * a));
}
// sanity of own special functions against closed forms
ok(Math.abs(tTwoSidedP(1, 1) - 0.5) < 1e-12, 'own t p df=1 wrong');
ok(Math.abs(tTwoSidedP(1, 2) - (1 - 1 / Math.sqrt(3))) < 1e-12, 'own t p df=2 wrong');
ok(Math.abs(binomCdf(60, 1000, 0.04917129629629646) - 0.9476906132301613) < 1e-10, 'own binom cdf(60) wrong');

/* ---------- 3. G1 quantile: Binomial(1000, p0), exact, own log-factorials ---------- */
const BONF = design.alpha / design.n_mechanisms; // 1/60
const p0 = 1 - Math.pow(1 - BONF, design.n_mechanisms);
const kG1 = binomQuantile(1000, p0, 0.95);
const binom = {
  p0_exact: p0,
  p0_declared: design.gates.G1.p0_exact,
  k_G1: kG1,
  declared_k_G1: design.gates.G1.k_G1,
  cdf_60: binomCdf(60, 1000, p0),
  cdf_61: binomCdf(61, 1000, p0),
  tail_gt_61: 1 - binomCdf(61, 1000, p0),
  declared_cdf_61: design.gates.G1.cdf_at_k_G1,
  declared_tail: design.gates.G1.one_sided_tail_at_k_G1,
};
ok(kG1 === 61, `own k_G1 = ${kG1}, expected 61`);
ok(Math.abs(binom.tail_gt_61 - design.gates.G1.one_sided_tail_at_k_G1) < 1e-12, 'G1 tail mismatch');

/* ---------- 4. main run: recompute every gate from raw.worlds p-values ---------- */
const A = design.alpha, K = design.n_mechanisms;
const worlds = raw.worlds;
const noiseW = worlds.filter((w) => w.kind === 'noise');
const powerW = worlds.filter((w) => w.kind === 'power');
const decide = (pv, t) => {
  if (!Array.isArray(pv)) return false;
  switch (t) {
    case 'always_true': return true;
    case 'always_false': return false;
    case 'mechanism_1_only': return typeof pv[0] === 'number' && pv[0] < A / K;
    case 'bonferroni_2': return pv.some((p) => typeof p === 'number' && p < A / 2);
    case 'one_sided': return pv.some((p) => typeof p === 'number' && p * 0.5 < A / K);
    default: return pv.some((p) => typeof p === 'number' && p < A / K);
  }
};
const mechDetected = (w, t, k) => {
  const p = w.p_values[k - 1];
  if (typeof p !== 'number') return false;
  switch (t) {
    case 'always_true': return true;
    case 'always_false': return false;
    case 'mechanism_1_only': return k === 1 && p < A / K;
    case 'bonferroni_2': return p < A / 2;
    case 'one_sided': return p * 0.5 < A / K;
    default: return p < A / K;
  }
};
const classTotals = new Map();
for (const w of powerW) classTotals.set(w.class, (classTotals.get(w.class) || 0) + 1);
function engineBlock(t) {
  const nD = noiseW.filter((w) => decide(w.p_values, t)).length;
  const pD = powerW.filter((w) => decide(w.p_values, t)).length;
  const fdr = nD / noiseW.length, pw = pD / powerW.length;
  let mechOk = true; const per = {};
  for (const cls of classTotals.keys()) {
    const m = /^power_(\d+)$/.exec(cls); if (!m) continue;
    const k = Number(m[1]);
    const hits = powerW.filter((w) => w.class === cls && mechDetected(w, t, k)).length;
    per[cls] = { hits, rate: hits / classTotals.get(cls) };
    if (per[cls].rate < 0.8) mechOk = false;
  }
  const verdict = (fdr <= 0.061 && pw >= 0.8 && mechOk) ? 'pass' : 'fail';
  return { transform: t, noise_discoveries: nD, fdr, power: pw, mechanisms_ok: mechOk, per_class: per, verdict };
}
const transforms = ['identity', 'always_false', 'always_true', 'mechanism_1_only', 'bonferroni_2', 'one_sided'];
const matrix = {};
transforms.forEach((t, i) => { matrix[`E${i}`] = engineBlock(t); });
const g6pass = matrix.E0.verdict === 'pass' && transforms.slice(1).every((t, i) => matrix[`E${i + 1}`].verdict === 'fail');

// G1/G2 from raw
const e0 = matrix.E0;
const g1pass = e0.noise_discoveries <= kG1;
const g2pass = Object.values(e0.per_class).every((c) => c.rate >= 0.8);
const g2 = { pass: g2pass, per_class: e0.per_class, min_rate: Math.min(...Object.values(e0.per_class).map((c) => c.rate)) };

// G3 from raw m1/m2 p-values of noise worlds
const g3 = { k: kG1 };
for (const key of ['m1', 'm2']) {
  const field = `${key}_p_values`;
  const disc = noiseW.filter((w) => Array.isArray(w[field]) && w[field].some((x) => x < BONF)).length;
  g3[key] = { noise_discoveries: disc, pass: disc <= kG1 };
}
g3.pass = g3.m1.pass && g3.m2.pass;

// G4 from raw: samples = non-own-class worlds, per transform/mechanism
function ksStatistic(samples) {
  const n = samples.length;
  const x = Float64Array.from(samples); x.sort();
  let D = 0;
  for (let i = 0; i < n; i++) {
    D = Math.max(D, (i + 1) / n - x[i], x[i] - i / n);
  }
  return D;
}
function ksP(D, n) {
  const lambda = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * D;
  let s = 0;
  for (let j = 1; j <= 100; j++) s += 2 * Math.pow(-1, j - 1) * Math.exp(-2 * j * j * lambda * lambda);
  return Math.min(1, Math.max(0, s));
}
const g4 = { p_threshold: 0.01, ks: [] };
for (const tf of ['m1', 'm2']) {
  for (let k = 1; k <= K; k++) {
    const field = `${tf}_p_values`;
    const samples = worlds.filter((w) => w.class !== `power_${k}`).map((w) => w[field][k - 1]);
    const D = ksStatistic(samples);
    const pv = ksP(D, samples.length);
    const pass = pv > 0.01;
    g4.ks.push({ transform: tf, mechanism: k, n: samples.length, D, p_value: pv, pass });
  }
}
g4.pass = g4.ks.every((x) => x.pass);
g4.min_ks_p = Math.min(...g4.ks.map((x) => x.p_value));

// G5 from raw cross p-values vs identity decisions
const tDec = worlds.map((w) => decide(w.p_values, 'identity'));
const crossDec = worlds.map((w) => decide(w.cross_p_values, 'identity'));
const matches = tDec.filter((v, i) => v === crossDec[i]).length;
const g5 = { agreement: matches / worlds.length, matches, worlds: worlds.length, threshold: 0.9748, t_discoveries: tDec.filter(Boolean).length, cross_discoveries: crossDec.filter(Boolean).length };
g5.pass = g5.agreement >= g5.threshold;

// declared vs recomputed
const declared = suite.gates;
const cmp = [];
const addCmp = (id, declaredV, recomputedV, tol = 1e-9) => cmp.push({ id, declared: declaredV, recomputed: recomputedV, equal: typeof declaredV === 'number' && typeof recomputedV === 'number' ? Math.abs(declaredV - recomputedV) <= tol : declaredV === recomputedV });
addCmp('G1.noise_discoveries', declared.G1.observed.noise_discoveries, e0.noise_discoveries);
addCmp('G1.pass', declared.G1.pass, g1pass);
addCmp('G2.pass', declared.G2.pass, g2pass);
addCmp('G2.min_rate', declared.G2.observed.min_rate, g2.min_rate);
addCmp('G3.m1.noise_discoveries', declared.G3.m1.noise_discoveries, g3.m1.noise_discoveries);
addCmp('G3.m2.noise_discoveries', declared.G3.m2.noise_discoveries, g3.m2.noise_discoveries);
addCmp('G3.pass', declared.G3.pass, g3.pass);
const suiteKs = new Map((declared.G4.ks || []).map((x) => [`${x.transform}/m${x.mechanism}`, x]));
// element-wise checks: suite inputs must equal the raw-derived inputs (judge only re-derives D/p from the suite's own samples)
const inputMismatch = [];
for (const key of ['m1', 'm2']) {
  const arr = declared.G3[key].p_values_by_world || [];
  noiseW.forEach((w, i) => {
    const rawVals = w[`${key}_p_values`];
    if (!Array.isArray(arr[i]) || arr[i].some((v, k) => v !== rawVals[k])) inputMismatch.push(`G3.${key}[${i}]`);
  });
}
for (const own of g4.ks) {
  const d = suiteKs.get(`${own.transform}/m${own.mechanism}`);
  if (!d) continue;
  const mine = worlds.filter((w) => w.class !== `power_${own.mechanism}`).map((w) => w[`${own.transform}_p_values`][own.mechanism - 1]).sort((a, b) => a - b);
  const theirs = (d.samples || []).slice().sort((a, b) => a - b);
  if (mine.length !== theirs.length || mine.some((v, i) => v !== theirs[i])) inputMismatch.push(`G4.${own.transform}.m${own.mechanism}.samples`);
}
const g5arr = declared.G5.cross_discovered_by_world || [];
if (g5arr.length !== crossDec.length || g5arr.some((v, i) => v !== crossDec[i])) inputMismatch.push('G5.cross_discovered_by_world');
ok(inputMismatch.length === 0, `suite gate inputs differ from raw-derived inputs: ${inputMismatch.slice(0, 5).join(',')}`);
for (const own of g4.ks) {
  const d = suiteKs.get(`${own.transform}/m${own.mechanism}`);
  if (!d) { problems.push(`suite G4 missing ${own.transform}/m${own.mechanism}`); continue; }
  addCmp(`G4.${own.transform}.m${own.mechanism}.D`, d.D, own.D, 1e-9);
  addCmp(`G4.${own.transform}.m${own.mechanism}.p`, d.p_value, own.p_value, 1e-6);
  addCmp(`G4.${own.transform}.m${own.mechanism}.pass`, d.pass, own.pass);
}
addCmp('G5.agreement', declared.G5.agreement, g5.agreement, 1e-12);
addCmp('G5.pass', declared.G5.pass, g5.pass);
for (const name of transforms.map((t, i) => `E${i}`)) {
  addCmp(`G6.${name}.verdict`, declared.G6.engines[name]?.verdict, matrix[name].verdict);
}
addCmp('G6.pass', declared.G6.pass, g6pass);
// result fields
addCmp('result.fdr_noise', result.fdr_noise, e0.noise_discoveries / noiseW.length, 1e-12);
addCmp('result.power', result.power, matrix.E0.power, 1e-12);
addCmp('result.k_G1', result.k_G1, kG1);
addCmp('result.noise_discoveries', result.noise_discoveries, e0.noise_discoveries);
addCmp('result.power_discoveries', result.power_discoveries, Math.round(matrix.E0.power * powerW.length));
result.power_per_class.forEach((pc, i) => addCmp(`result.power_per_class[${i}].hits`, pc.hits, matrix.E0.per_class[`power_${i + 1}`].hits));
for (const k of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6']) addCmp(`result.gate_summary.${k}.pass`, result.gate_summary[k].pass, [g1pass, g2pass, g3.pass, g4.pass, g5.pass, g6pass][['G1', 'G2', 'G3', 'G4', 'G5', 'G6'].indexOf(k)]);
const allGatesPass = g1pass && g2pass && g3.pass && g4.pass && g5.pass && g6pass;
addCmp('suite.verdict', suite.verdict, allGatesPass ? 'pass' : 'fail');
ok(cmp.every((c) => c.equal), `declared/recomputed mismatches: ${cmp.filter((c) => !c.equal).map((c) => c.id).join(',')}`);

/* ---------- 5. seeds + regenerate main-run p-values from seeds ---------- */
const seedCheck = { total: worlds.length, bad: [], duplicates: 0, min: Infinity, max: -Infinity };
const seen = new Set();
for (const w of worlds) {
  if (typeof w.seed !== 'number' || !Number.isInteger(w.seed) || w.seed < 0 || w.seed > 0xffffffff) seedCheck.bad.push(w.world_id);
  if (seen.has(w.seed)) seedCheck.duplicates++;
  seen.add(w.seed);
  seedCheck.min = Math.min(seedCheck.min, w.seed);
  seedCheck.max = Math.max(seedCheck.max, w.seed);
}
const classTagOf = (w) => (w.kind === 'noise' ? 0 : Number(/^power_(\d+)$/.exec(w.class)[1]));
const seedFormula = [];
for (const w of worlds) {
  const i = Number(/(-?)(\d+)$/.exec(w.world_id)[2]);
  const want = (raw.seed + 100003 * (i + 1) + 1000 * classTagOf(w)) >>> 0;
  if (w.seed !== want) seedFormula.push({ world_id: w.world_id, seed: w.seed, want });
}
ok(seedCheck.bad.length === 0, 'raw contains non-uint32 seeds');
ok(seedCheck.duplicates === 0, 'raw seeds contain duplicates');
ok(seedFormula.length === 0, 'raw seeds do not match design formula');

// independent world regeneration from documented RNG (design seeding section)
function splitmix32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 16), 0x21f0aaad) >>> 0;
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97) >>> 0;
    return (t ^ (t >>> 15)) >>> 0;
  };
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function rngFor(seed32) {
  const next = mulberry32(splitmix32(seed32)());
  return {
    next,
    normal() {
      const u1 = 1 - next(), u2 = next();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
  };
}
const N_ROWS = raw.n_rows, DF = N_ROWS - 2;
function regenWorldP(seed32, classTag) {
  const rng = rngFor(seed32);
  const xs = [new Float64Array(N_ROWS), new Float64Array(N_ROWS), new Float64Array(N_ROWS)];
  const e = new Float64Array(N_ROWS);
  for (let i = 0; i < N_ROWS; i++) { xs[0][i] = rng.normal(); xs[1][i] = rng.normal(); xs[2][i] = rng.normal(); e[i] = rng.normal(); }
  const y = new Float64Array(N_ROWS);
  for (let i = 0; i < N_ROWS; i++) y[i] = classTag === 0 ? e[i] : e[i] + 0.08 * xs[classTag - 1][i];
  const out = [];
  for (let k = 0; k < 3; k++) {
    const xk = xs[k];
    let Sx = 0, Sxx = 0, Sxy = 0, Sy = 0, Syy = 0;
    for (let i = 0; i < N_ROWS; i++) { const xv = xk[i], yv = y[i]; Sx += xv; Sxx += xv * xv; Sxy += xv * yv; Sy += yv; Syy += yv * yv; }
    const Sxxc = Sxx - (Sx * Sx) / N_ROWS, V = Syy - (Sy * Sy) / N_ROWS, u = Sxy - (Sx * Sy) / N_ROWS;
    const den = Sxxc * V - u * u;
    out.push(den > 0 ? tTwoSidedP(Math.sign(u) * Math.sqrt((DF * u * u) / den), DF) : 0);
  }
  return out;
}
const regen = { max_abs_diff: 0, n_over_1e9: 0, discovery_mismatch: 0, compared: 0, worst: null };
for (const w of worlds) {
  if (seedCheck.bad.includes(w.world_id) || seedFormula.some((s) => s.world_id === w.world_id)) continue;
  const q = regenWorldP(w.seed, classTagOf(w));
  for (let k = 0; k < 3; k++) {
    const d = Math.abs(q[k] - w.p_values[k]);
    regen.compared++;
    if (d > regen.max_abs_diff) { regen.max_abs_diff = d; regen.worst = { world_id: w.world_id, k, raw: w.p_values[k], regen: q[k] }; }
    if (d > 1e-9) regen.n_over_1e9++;
    if ((q[k] < BONF) !== (w.p_values[k] < BONF)) regen.discovery_mismatch++;
  }
}
ok(regen.n_over_1e9 === 0, `regenerated p-values differ from raw in ${regen.n_over_1e9}/12000 cells`);

/* ---------- 6. dryrun independent consistency ---------- */
const vectors = dryrun.family_budget.per_replica_vectors;
const famFails = vectors.filter((v) => v !== '').length;
const vecCounts = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0 };
for (const v of vectors) for (const g of Object.keys(vecCounts)) if (v.split('+').includes(g)) vecCounts[g]++;
const famUnion = vectors.filter((v) => v !== '').length;
const g1g3union = vectors.filter((v) => v.includes('G1') || v.includes('G3')).length;
const g4only = vectors.filter((v) => v === 'G4').length;
const g4withOthers = vectors.filter((v) => v.includes('G4') && v !== 'G4').length;
const g5v = dryrun.g5_agreement.values;
const dry = {
  replicas_declared: dryrun.replicas,
  vectors_len: vectors.length,
  family_failures_from_vectors: famFails,
  family_rate: famFails / dryrun.replicas,
  declared_failures: dryrun.family_budget.failures,
  declared_rate: dryrun.family_budget.rate,
  declared_pass: dryrun.family_budget.pass,
  per_gate_from_vectors: vecCounts,
  declared_per_gate: dryrun.family_budget.per_gate_failure_counts,
  g1g3_union: g1g3union,
  declared_null_count_union: design.family_budget.measured_null_count_gate_union.failures,
  g4_pure: g4only,
  g4_with_other: g4withOthers,
  g5_values_len: g5v.length,
  g5_stats: { min: Math.min(...g5v), mean: g5v.reduce((a, b) => a + b, 0) / g5v.length, max: Math.max(...g5v) },
  declared_g5_stats: { min: dryrun.g5_agreement.min, mean: dryrun.g5_agreement.mean, max: dryrun.g5_agreement.max },
  e4_false_pass: dryrun.matrix_diagnostic.e4_false_pass_count,
  e0_g6_pass: dryrun.matrix_diagnostic.e0_g6_pass_count,
  e0_g6_pass_implied: dryrun.replicas - vecCounts.G1,
  whole_rule_failures: dryrun.whole_rule_diagnostic.failures,
  whole_rule_rate: dryrun.whole_rule_diagnostic.rate,
  g2_declared: 0, g5_declared: 0,
  counts_ok: vecCounts.G1 === dryrun.family_budget.per_gate_failure_counts.G1 &&
    vecCounts.G2 === dryrun.family_budget.per_gate_failure_counts.G2 &&
    vecCounts.G3 === dryrun.family_budget.per_gate_failure_counts.G3 &&
    vecCounts.G4 === dryrun.family_budget.per_gate_failure_counts.G4 &&
    vecCounts.G5 === dryrun.family_budget.per_gate_failure_counts.G5,
  diagnostics: {
    g1_count_over_kG1: dryrun.diagnostics.g1_noise_discoveries.count_over_k_G1,
    g4_count_at_or_below: dryrun.diagnostics.g4_min_ks_p.count_at_or_below_threshold,
  },
};
ok(dry.vectors_len === 200, 'dryrun vectors length != 200');
ok(dry.family_failures_from_vectors === 20, `dryrun family failures from vectors = ${dry.family_failures_from_vectors}, declared 20`);
ok(dry.counts_ok, 'dryrun per-gate counts do not match per_replica_vectors');
ok(Math.abs(dry.g5_stats.min - dryrun.g5_agreement.min) < 1e-12 && Math.abs(dry.g5_stats.mean - dryrun.g5_agreement.mean) < 1e-9 && Math.abs(dry.g5_stats.max - dryrun.g5_agreement.max) < 1e-12, 'dryrun g5 aggregate stats do not match values[]');
ok(dry.e0_g6_pass_implied === dry.e0_g6_pass, 'e0_g6_pass_count != 200 - G1 failures (identity broken)');
ok(dry.whole_rule_failures === famFails + dry.e4_false_pass - 1, 'whole_rule 35 != 20 + 16 - overlap(1)');
ok(dry.diagnostics.g1_count_over_kG1 === vecCounts.G1, 'g1 count_over_kG1 != G1 failures');
ok(dry.diagnostics.g4_count_at_or_below === vecCounts.G4, 'g4 count_at_or_below != G4 failures');

// boundary / power analysis of n=200
function wilson(x, n, z = 1.959963984540054) {
  const p = x / n, den = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / den;
  const hw = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [centre - hw, centre + hw];
}
function clopper(x, n) {
  const alpha = 0.05;
  const lower = (() => {
    if (x === 0) return 0;
    let lo = 0, hi = x / n;
    for (let i = 0; i < 100; i++) {
      const m = (lo + hi) / 2;
      if (1 - binomCdf(x - 1, n, m) > alpha / 2) hi = m; else lo = m;
    }
    return lo;
  })();
  const upper = (() => {
    if (x === n) return 1;
    let lo = x / n, hi = 1;
    for (let i = 0; i < 100; i++) {
      const m = (lo + hi) / 2;
      if (binomCdf(x, n, m) > alpha / 2) lo = m; else hi = m;
    }
    return lo;
  })();
  return [lower, upper];
}
const q4 = 1 - Math.pow(1 - 0.025, 3);
const e0Rate = p0;
const zSep = (q4 - e0Rate) / Math.sqrt((e0Rate * (1 - e0Rate)) / 1000 + (q4 * (1 - q4)) / 1000);
const e4LuckyPass = binomCdf(61, 1000, q4);
const theory = {
  E0_world_error: e0Rate,
  E4_world_error: q4,
  E4_minus_E0_sd_units: zSep,
  design_claimed_sd_units: 4.8,
  E4_lucky_pass_prob: e4LuckyPass,
  E4_lucky_pass_expected_of_200: e4LuckyPass * 200,
  E4_lucky_pass_observed: dryrun.matrix_diagnostic.e4_false_pass_count,
  g1_tail: 1 - binomCdf(61, 1000, p0),
  g3_m1_tail: 1 - binomCdf(61, 1000, 1 - Math.pow(1 - 16 / 1000, 3)),
  g3_m2_tail: 1 - binomCdf(61, 1000, 1 - Math.pow(1 - 16 / 1000, 3)),
  g4_indep_family: 1 - Math.pow(1 - 0.01, 6),
  g5_alpha: 0.01,
};
theory.naive_sum = theory.g1_tail + theory.g3_m1_tail + theory.g3_m2_tail + theory.g4_indep_family + theory.g5_alpha;
theory.design_naive_sum = design.family_budget.a_priori_marginal_tails_if_independent.naive_sum;
theory.sum_abs_error = Math.abs(theory.naive_sum - theory.design_naive_sum);
ok(theory.E4_lucky_pass_prob > 0 && theory.E4_lucky_pass_prob < 1);
ok(Math.abs(theory.naive_sum - theory.design_naive_sum) < 1e-9, 'naive marginal sum differs from design');
theory.marginals = {
  G1_tail: theory.g1_tail,
  G3_m1_tail: theory.g3_m1_tail,
  G3_m2_tail: theory.g3_m2_tail,
  G4_indep_family: theory.g4_indep_family,
  G5_alpha: theory.g5_alpha,
};
ok(Math.abs(dry.family_rate - 0.1) < 1e-12, 'family rate is not exactly 0.1');

const boundary = {
  measured_failures: famFails,
  measured_rate: dry.family_rate,
  replicas: dryrun.replicas,
  verdict_flips_at: famFails - 1,
  one_replica_changes_verdict: famFails - 1 === 19,
  wilson_95: wilson(famFails, dryrun.replicas),
  clopper_95: clopper(famFails, dryrun.replicas),
  p_value_H0_just_below_10pct: binomTailGE(famFails, dryrun.replicas, 0.099999),
  p_value_H0_9pct: binomTailGE(famFails, dryrun.replicas, 0.09),
  p_value_H0_8pct: binomTailGE(famFails, dryrun.replicas, 0.08),
  posterior_P_rate_lt_10pct_uniform_prior: betai(famFails + 1, dryrun.replicas - famFails + 1, 0.1),
  whole_rule_wilson_95: wilson(dry.whole_rule_failures, dryrun.replicas),
  whole_rule_rate: dry.whole_rule_rate,
  whole_rule_p_value_H0_10pct: binomTailGE(dry.whole_rule_failures, dryrun.replicas, 0.099999),
  whole_rule_failures: dry.whole_rule_failures,
};

/* ---------- 7. partial replica rerun (if present) ---------- */
let rerun = null;
const partPath = path.join(ROOT, 'kills', 'dryrun-part-0-2.json');
if (fs.existsSync(partPath)) {
  const part = JSON.parse(readText(partPath));
  rerun = { source: 'kills/dryrun-part-0-2.json', replicas: [], seed_rule: 'replicaSeed(design.seed,r)' };
  for (const rep of part.replicas) {
    const wantSeed = (raw.seed + 7777777 * (rep.r + 1)) >>> 0;
    rerun.replicas.push({
      r: rep.r,
      replica_seed: rep.replica_seed,
      seed_matches_formula: rep.replica_seed === wantSeed,
      vector_engine: rep.family_failing.length ? rep.family_failing.join('+') : '',
      vector_artifact: vectors[rep.r],
      vector_matches: (rep.family_failing.length ? rep.family_failing.join('+') : '') === vectors[rep.r],
      g5_engine: rep.g5_agreement,
      g5_artifact: dryrun.g5_agreement.values[rep.r],
      g5_matches: Math.abs(rep.g5_agreement - dryrun.g5_agreement.values[rep.r]) < 1e-12,
      noise_discoveries: rep.noise_discoveries,
      e4_verdict: rep.matrix.e4_verdict,
      e0_verdict: rep.matrix.e0_verdict,
    });
  }
  ok(rerun.replicas.every((x) => x.seed_matches_formula), 'rerun replica seed formula mismatch');
  ok(rerun.replicas.every((x) => x.vector_matches), 'rerun family vector != dryrun per_replica_vectors');
  ok(rerun.replicas.every((x) => x.g5_matches), 'rerun g5 agreement != dryrun g5_agreement.values[r]');
}

/* ---------- 7b. independent static scan of the engine source for D-0007 ---------- */
const srcLines = engineText.split(/\r?\n/);
const findLines = (re) => srcLines.map((l, i) => ({ line: i + 1, text: l.trim() })).filter((x) => re.test(x.text));
const lineOf = (re) => { const h = findLines(re); return h.length ? h[0].line : null; };
const scan = {
  math_random: findLines(/Math\.random\s*\(/),
  cap_token_word: findLines(/\bCAP\b/),
  cap_token_substring_ci: findLines(/cap/i).filter((x) => !/capacity|escape|capture/.test(x.text.toLowerCase())),
  new_uint8array: findLines(/new Uint8Array/),
  new_uint32array_K: findLines(/new Uint32Array\(K\)/),
  new_int32array: findLines(/new Int32Array/),
  uint32_world_seeds: findLines(/new Uint32Array\(N_WORLDS\)/),
  unsigned_shift_count: findLines(/>>> 0/).length,
  cross_seed_use: findLines(/TRANSFORM_SEED\.cross/),
  m1_seed_use: findLines(/TRANSFORM_SEED\.m1/),
  cross_fn: findLines(/function crossReferenceDecisions\(/),
  freeze_scan_loop: findLines(/for \(let i = 0; i < events\.length; i\+\+\)/),
  last_line_index: findLines(/events\[events\.length - 1\]/),
  locations: {
    withinUnitPermutationPvalues: lineOf(/function withinUnitPermutationPvalues/),
    blockPermutationPvalues: lineOf(/function blockPermutationPvalues/),
    pFromExceed: lineOf(/function pFromExceed/),
    crossReferenceDecisions: lineOf(/function crossReferenceDecisions/),
    decideEngine: lineOf(/function decideEngine/),
    mechanismDetected: lineOf(/function mechanismDetected/),
    analyseWorldSet: lineOf(/function analyseWorldSet/),
    findFreezeEvent: lineOf(/function findFreezeEvent/),
    engineGuardsSelfCheck: lineOf(/function engineGuardsSelfCheck/),
    worldSeed: lineOf(/function worldSeed/),
    replicaSeed: lineOf(/function replicaSeed/),
    transformSeed: lineOf(/function transformSeed/),
  },
};
ok(scan.math_random.length === 0, 'engine calls Math.random');
ok(scan.cap_token_word.length === 0, 'engine source still contains a CAP token');
ok(scan.new_uint32array_K.length >= 2, 'permutation counters are not Uint32Array(K) in both functions');
ok(scan.new_int32array.length === 0, 'engine contains Int32Array');
ok(scan.uint32_world_seeds.length >= 1, 'engine world seed table is not Uint32Array(N_WORLDS)');
ok(scan.cross_seed_use.length > 0 && scan.m1_seed_use.length > 0, 'G5/m1 seeds are not distinct constants');
ok(scan.freeze_scan_loop.length === 1, 'findFreezeEvent does not scan the whole chain');
ok(scan.last_line_index.length === 0, 'engine still indexes the last history line');

/* ---------- 8. assemble summary ---------- */
const summary = {
  schema: 'drwho.skeptic_recompute.v1',
  kill_id: 'K-0003',
  target: 'P0-0003',
  generated_at: new Date().toISOString(),
  hashes,
  history: { chain, event7: { seq: ev7.seq, type: ev7.type, at: ev7.at, hash: ev7.hash, payload_hash: ev7.payload_hash, chain_ok: chain.find((c) => c.seq === 7).chain_ok }, head, times },
  binomial: binom,
  main_run: {
    n_noise: noiseW.length, n_power: powerW.length,
    fdr_noise: e0.noise_discoveries / noiseW.length,
    power: matrix.E0.power,
    per_class: matrix.E0.per_class,
    matrix,
    g1: { pass: g1pass, noise_discoveries: e0.noise_discoveries, k_G1: kG1 },
    g2,
    g3,
    g4,
    g5,
    all_gates_pass: allGatesPass,
    family_this_run_pass: g1pass && g2pass && g3.pass && g4.pass && g5.pass,
    declared_vs_recomputed: cmp,
    suite_input_elementwise_mismatches: inputMismatch,
  },
  seeds: { total: seedCheck.total, bad: seedCheck.bad, duplicates: seedCheck.duplicates, min: seedCheck.min, max: seedCheck.max, formula_mismatches: seedFormula.length },
  main_raw_regeneration: regen,
  dryrun: dry,
  theory,
  boundary,
  rerun,
  landmine_scan: scan,
  problems,
};
fs.writeFileSync(path.join(ROOT, 'kills', 'recompute-K0003.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  problems,
  k_G1: kG1,
  cdf_61: binom.cdf_61,
  tail: binom.tail_gt_61,
  fdr: summary.main_run.fdr_noise,
  power: summary.main_run.power,
  per_class: Object.fromEntries(Object.entries(matrix.E0.per_class).map(([k, v]) => [k, v.hits])),
  g3: { m1: g3.m1.noise_discoveries, m2: g3.m2.noise_discoveries },
  g4_min_ks_p: g4.min_ks_p,
  g5_agreement: g5.agreement,
  g6_verdicts: Object.fromEntries(Object.entries(matrix).map(([k, v]) => [k, v.verdict])),
  E4_noise: matrix.E4.noise_discoveries, E5_noise: matrix.E5.noise_discoveries, E3_power: matrix.E3.power,
  seeds: summary.seeds,
  regen: { max_abs_diff: regen.max_abs_diff, n_over_1e9: regen.n_over_1e9, compared: regen.compared },
  dry: { famFails: dry.family_failures_from_vectors, counts: dry.per_gate_from_vectors, g1g3: dry.g1g3_union, whole: dry.whole_rule_failures, e4: dry.e4_false_pass, e0g6: dry.e0_g6_pass, g5: dry.g5_stats },
  theory: { naive_sum: theory.naive_sum, design_sum: theory.design_naive_sum, e4_z: theory.E4_minus_E0_sd_units, e4_lucky: theory.E4_lucky_pass_prob },
  boundary,
  rerun,
}, null, 2));
