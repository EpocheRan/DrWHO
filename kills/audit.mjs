#!/usr/bin/env node
/**
 * kills/audit.mjs — Skeptic audit of P0-0001 ARTIFACTS.
 *
 * Reads only probes/P0-0001-{design,raw,result}.json (never writes there).
 *  A. artifact integrity (three hashes recomputed from bytes on disk)
 *  B. fully independent recomputation of fdr_noise / power / discovered flags
 *     from the per-world p_values in raw.json (rule: any p < 0.05/3)
 *  C. p-value distribution diagnostics on the raw artifact
 *  D. p-value implementation validation (closed forms + independent quadrature)
 *  E. reproducibility probe: regenerate the worlds from the *design-documented*
 *     generator (mulberry32+splitmix32+Box-Muller as written in the design) and
 *     check whether the committed raw p-values are reproducible at all, and by
 *     which of the plausible conventions.
 *
 * Output: kills/audit.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sha256, canonical, THRESHOLD, ALPHA, R, N_ROWS, N_UNITS, N_PERIODS, BETA1, ibeta,
  evaluateWorld, validatePValueMath, ksUniform, clopperPearson,
  permuteWithinUnit, shuffleUnitBlocks, deleteRows, scaleY,
  RULES, binomCdf, binomPmf, mean, quantile,
} from './skeptic-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.resolve(HERE, '..');
const P = (f) => path.join(WS, 'probes', f);
const out = { schema: 'drwho.kill.audit.v1', probe_id: 'P0-0001', at: new Date().toISOString(), checks: {} };

const text = (f) => fs.readFileSync(P(f), 'utf8');
const designText = text('P0-0001-design.json');
const rawText = text('P0-0001-raw.json');
const resultText = text('P0-0001-result.json');
const engineText = text('P0-0001-engine.mjs');
const design = JSON.parse(designText);
const raw = JSON.parse(rawText);
const result = JSON.parse(resultText);

/* ================================================================== */
/* A. artifact integrity                                               */
/* ================================================================== */
const integrity = { design: null, script: null, result: null };
{
  const d2 = { ...design };
  delete d2.design_hash;
  const recomputed = sha256(canonical(d2));
  integrity.design = {
    stored: design.design_hash, recomputed, match: recomputed === design.design_hash,
  };
  integrity.script = {
    stored: result.script_hash, recomputed: sha256(engineText), match: sha256(engineText) === result.script_hash,
  };
  integrity.result = {
    stored: result.result_hash, recomputed: sha256(canonical(raw)), match: sha256(canonical(raw)) === result.result_hash,
  };
  integrity.result_file_sha256 = sha256(resultText);
  integrity.raw_file_sha256 = sha256(rawText);
  integrity.design_file_sha256 = sha256(designText);
  integrity.engine_file_sha256 = sha256(engineText);
}
out.checks.integrity = integrity;

/* ================================================================== */
/* B. independent recomputation from raw.json                          */
/* ================================================================== */
const worlds = raw.worlds;
const noise = worlds.filter((w) => w.kind === 'noise');
const power = worlds.filter((w) => w.kind === 'power');

const recomputedWorlds = worlds.map((w) => {
  const ps = w.p_values;
  const any = ps.some((p) => p < THRESHOLD);
  const nSig = ps.filter((p) => p < THRESHOLD).length;
  const kindTag = w.kind === 'noise' ? 0 : 1;
  const idx = parseInt(w.world_id.split('-')[1], 10) - 1;
  const expectedSeed = (raw.seed + 100003 * (idx + 1) + kindTag) >>> 0;
  return {
    world_id: w.world_id, kind: w.kind, nSig,
    recomputed_discovered: any,
    stored_discovered: w.discovered,
    consistent: any === w.discovered,
    seed_ok: expectedSeed === w.seed,
  };
});

const noiseDisc = recomputedWorlds.filter((w) => w.kind === 'noise' && w.recomputed_discovered).length;
const powerDisc = recomputedWorlds.filter((w) => w.kind === 'power' && w.recomputed_discovered).length;
const fdrRecomputed = noiseDisc / noise.length;
const powerRecomputed = powerDisc / power.length;
const noisyP = recomputedWorlds.filter((w) => w.nSig > 1).length;
const inconsistent = recomputedWorlds.filter((w) => !w.consistent);

out.checks.recompute = {
  rule: 'discovered := any of the 3 p-values < 0.05/3 = ' + THRESHOLD,
  source: 'probes/P0-0001-raw.json: worlds[].p_values only',
  n_noise: noise.length, n_power: power.length,
  noise_discovered: noiseDisc, fdr_noise_recomputed: fdrRecomputed,
  power_discovered: powerDisc, power_recomputed: powerRecomputed,
  result_claimed: { fdr_noise: result.fdr_noise, power: result.power },
  diff: { fdr_noise: fdrRecomputed - result.fdr_noise, power: powerRecomputed - result.power },
  within_tolerance_0_01:
    Math.abs(fdrRecomputed - result.fdr_noise) <= 0.01 && Math.abs(powerRecomputed - result.power) <= 0.01,
  stored_discovered_field_inconsistent_count: inconsistent.length,
  stored_discovered_inconsistent_ids: inconsistent.map((w) => w.world_id),
  worlds_with_more_than_one_significant_p: noisyP,
  world_seed_formula_mismatches: recomputedWorlds.filter((w) => !w.seed_ok).length,
  world_count_ok: worlds.length === 400 && noise.length === 200 && power.length === 200,
  noise_p_count: noise.reduce((a, w) => a + w.p_values.length, 0),
};

/* ================================================================== */
/* C. p-value distribution diagnostics on the committed artifact       */
/* ================================================================== */
{
  const noiseP = noise.flatMap((w) => w.p_values);
  const ksNoise = ksUniform(noiseP);
  const perMech = [0, 1, 2].map((k) => ksUniform(noise.map((w) => w.p_values[k])));
  const powerP1 = power.map((w) => w.p_values[0]);
  const powerP2 = power.map((w) => w.p_values[1]);
  const powerP3 = power.map((w) => w.p_values[2]);
  const noiseSigPerMech = [0, 1, 2].map((k) => noise.filter((w) => w.p_values[k] < THRESHOLD).length / noise.length);
  const powerSigPerMech = [0, 1, 2].map((k) => power.filter((w) => w.p_values[k] < THRESHOLD).length / power.length);
  out.checks.distribution = {
    noise_p_combined: { n: noiseP.length, ks: ksNoise, mean: mean(noiseP), median: quantile(noiseP, 0.5) },
    noise_p_per_mechanism_ks: perMech.map((m, k) => ({ mechanism: k + 1, ...m })),
    noise_significant_rate_per_mechanism: noiseSigPerMech,
    power_significant_rate_per_mechanism: powerSigPerMech,
    power_p1: { mean: mean(powerP1), median: quantile(powerP1, 0.5), frac_below_threshold: powerSigPerMech[0] },
    power_p2: { ks_uniform: ksUniform(powerP2), frac_below_threshold: powerSigPerMech[1] },
    power_p3: { ks_uniform: ksUniform(powerP3), frac_below_threshold: powerSigPerMech[2] },
    expected_world_discovery_rate_under_null: 1 - Math.pow(1 - THRESHOLD, 3),
    note: 'noise p-values must be Uniform(0,1) if the t-test is correctly implemented on independent null data.',
  };
}

/* ================================================================== */
/* D. p-value implementation validation (own math, own checks)         */
/* ================================================================== */
out.checks.pvalue_math = validatePValueMath();

/* ================================================================== */
/* E. reproducibility probe from the design-documented generator       */
/* ================================================================== */
function mulberry32(a) {
  let s = a >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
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
const docSeed = (s) => mulberry32(splitmix32(s >>> 0));

function makeDocNormal(rng, { u1Mode, branch, cached }) {
  let spare = null;
  return function () {
    if (cached && spare !== null) { const v = spare; spare = null; return v; }
    const u1 = u1Mode === 'oneMinus' ? 1 - rng() : rng();
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1));
    const ang = 2 * Math.PI * u2;
    const z = branch === 'cos' ? r * Math.cos(ang) : r * Math.sin(ang);
    if (cached) spare = branch === 'cos' ? r * Math.sin(ang) : r * Math.cos(ang);
    return z;
  };
}

function genWorldDoc(worldSeed, beta1, conv) {
  const rng = docSeed(worldSeed);
  const normal = makeDocNormal(rng, conv);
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

const CONVENTIONS = [
  { name: 'u1=1-rng|cos|no-cache (engine convention)', u1Mode: 'oneMinus', branch: 'cos', cached: false },
  { name: 'u1=rng|cos|no-cache (LITERAL design reading)', u1Mode: 'raw', branch: 'cos', cached: false },
  { name: 'u1=1-rng|sin|no-cache', u1Mode: 'oneMinus', branch: 'sin', cached: false },
  { name: 'u1=rng|sin|no-cache', u1Mode: 'raw', branch: 'sin', cached: false },
  { name: 'u1=1-rng|cos|cache', u1Mode: 'oneMinus', branch: 'cos', cached: true },
  { name: 'u1=rng|cos|cache', u1Mode: 'raw', branch: 'cos', cached: true },
];

const firstNoise = raw.worlds[0];
const firstPower = raw.worlds[200];
const reproAttempts = [];
let repro = null;
for (const conv of CONVENTIONS) {
  const wsSeed = (raw.seed + 100003) >>> 0;
  const g0 = genWorldDoc(wsSeed, 0, conv);
  const p0 = evaluateWorld(g0.xs, g0.y);
  const diff0 = Math.max(...p0.map((p, k) => Math.abs(p - firstNoise.p_values[k])));
  const wpSeed = (raw.seed + 100003 + 1) >>> 0;
  const g1 = genWorldDoc(wpSeed, BETA1, conv);
  const p1 = evaluateWorld(g1.xs, g1.y);
  const diff1 = Math.max(...p1.map((p, k) => Math.abs(p - firstPower.p_values[k])));
  reproAttempts.push({ convention: conv.name, maxDiff_world_noise_001: diff0, maxDiff_world_power_001: diff1 });
  if (!repro && diff0 < 1e-8 && diff1 < 1e-8) repro = { conv, diff0, diff1 };
}
out.checks.reproducibility = {
  question: 'Can a third party regenerate the committed raw.json from the FROZEN design text alone (design.seeding)?',
  design_seeding_text: design.seeding,
  attempts: reproAttempts,
  reproduced: !!repro,
  winning_convention: repro ? repro.conv.name : null,
  note: repro
    ? 'reproducible, but only after inferring details the design does not state (see winning_convention).'
    : 'not reproducible under any of the plausible readings of the design text.',
};

if (repro) {
  const conv = repro.conv;
  const myworlds = [];
  let maxAbsPDiff = 0;
  let decisionMismatches = 0;
  for (let i = 0; i < R; i++) {
    for (const [kindTag, kind] of [[0, 'noise'], [1, 'power']]) {
      const wsSeed = (raw.seed + 100003 * (i + 1) + kindTag) >>> 0;
      const beta = kind === 'power' ? BETA1 : 0;
      const g = genWorldDoc(wsSeed, beta, conv);
      const p = evaluateWorld(g.xs, g.y);
      const stored = raw.worlds.find((w) => w.world_id === `${kind}-${String(i + 1).padStart(3, '0')}`);
      for (let k = 0; k < 3; k++) maxAbsPDiff = Math.max(maxAbsPDiff, Math.abs(p[k] - stored.p_values[k]));
      const any = p.some((q) => q < THRESHOLD);
      if (any !== stored.discovered) decisionMismatches++;
      myworlds.push({ kind, index: i, seed: wsSeed, g, p });
    }
  }
  // metamorphic recomputation on the reproduced data, with the design's documented transform seeds
  const mSeed = (index, kindTag, base, off) => (raw.seed + base * (index + 1) + 2 * kindTag + off) >>> 0;
  let m1Disc = 0, m2Disc = 0, m3Mis = 0, m4Agree = 0;
  for (const w of myworlds) {
    const kindTag = w.kind === 'noise' ? 0 : 1;
    const base = RULES.bonf3(w.p);
    const pM1 = evaluateWorld(w.g.xs, permuteWithinUnit(w.g.y, docSeed(mSeed(w.index, kindTag, 700001, 1))));
    if (w.kind === 'noise' && RULES.bonf3(pM1)) m1Disc++;
    const pM2 = evaluateWorld(w.g.xs, shuffleUnitBlocks(w.g.y, docSeed(mSeed(w.index, kindTag, 800003, 2))));
    if (w.kind === 'noise' && RULES.bonf3(pM2)) m2Disc++;
    const pM3 = evaluateWorld(w.g.xs, scaleY(w.g.y, 10));
    if (RULES.bonf3(pM3) !== base) m3Mis++;
    const keep = deleteRows(docSeed(mSeed(w.index, kindTag, 900007, 3)), 480);
    const pM4 = evaluateWorld(w.g.xs, w.g.y, keep);
    if (RULES.bonf3(pM4) === base) m4Agree++;
  }
  out.checks.reproduced_artifact_verification = {
    worlds_checked: myworlds.length,
    max_abs_p_value_diff_vs_raw: maxAbsPDiff,
    discovered_flag_mismatches: decisionMismatches,
    metamorphic_recomputed_on_reproduced_data: {
      m1_fdr_noise: m1Disc / R, m1_claimed: result.metamorphic.m1.fdr,
      m2_fdr_noise: m2Disc / R, m2_claimed: result.metamorphic.m2.fdr,
      m3_mismatches: m3Mis, m3_claimed: result.metamorphic.m3.mismatches,
      m4_agreement: m4Agree / (2 * R), m4_claimed: result.metamorphic.m4.agreement,
    },
    metamorphic_matches_claimed:
      (m1Disc / R) === result.metamorphic.m1.fdr &&
      (m2Disc / R) === result.metamorphic.m2.fdr &&
      m3Mis === result.metamorphic.m3.mismatches &&
      (m4Agree / (2 * R)) === result.metamorphic.m4.agreement,
    note: 'transform conventions inferred from design text + natural reading; a mismatch would indicate the committed metamorphic numbers were not produced by the frozen spec.',
  };
  out.checks.reproduced_data_available = true;
}

/* ================================================================== */
/* F. sampling-error framing of the claimed numbers                    */
/* ================================================================== */
{
  const expected = 1 - Math.pow(1 - THRESHOLD, 3);
  const se = Math.sqrt(expected * (1 - expected) / R);
  const cp = clopperPearson(noiseDisc, noise.length, 0.95);
  // one-sided 95% upper bound on the true rate: P(X<=k | p=x)=0.05 <=> I_x(k+1,n-k)=0.95
  const ub95OneSided = (() => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (ibeta(noiseDisc + 1, noise.length - noiseDisc, mid) < 0.95) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  })();
  out.checks.sampling_frame = {
    theoretical_world_null_discovery_rate: expected,
    expected_k_of_200: expected * R,
    observed_k: noiseDisc,
    binom_sd: se,
    z_of_observed: (noiseDisc / R - expected) / se,
    p_observed_or_fewer: binomCdf(noiseDisc, R, expected),
    clopper_pearson_95_two_sided: cp,
    one_sided_95_upper_bound_from_observed: ub95OneSided,
    gate_075_as_95_ub_of_expected: expected + 1.645 * se,
    design_stated_ub: 0.0744,
    observed_rate_equals_design_ub_rounding: fdrRecomputed,
    p_binom_ge_16_of_200_at_null: 1 - binomCdf(15, R, expected),
    p_true_rate_0_075_passes_gate: binomCdf(15, R, 0.075),
    p_true_rate_0_0492_passes_gate: binomCdf(15, R, expected),
    p_true_rate_0_0731_passes_gate: binomCdf(15, R, 1 - Math.pow(1 - ALPHA / 2, 3)),
  };
}

/* ================================================================== */
/* G. boundary arithmetic of the metamorphic gates as reported         */
/* ================================================================== */
{
  const m2k = Math.round(result.metamorphic.m2.fdr * R);
  const m4k = Math.round(result.metamorphic.m4.agreement * 400);
  const expected = 1 - Math.pow(1 - THRESHOLD, 3);
  out.checks.boundaries = {
    m2: {
      claimed_fdr: result.metamorphic.m2.fdr,
      k_of_200: m2k,
      threshold: 0.075,
      unrounded_justification: 0.0744,
      passes_with_frozen_threshold: m2k / R <= 0.075,
      passes_with_stated_unrounded_ub: m2k / R <= 0.0744,
      p_exactly_15_of_200_under_null: binomPmf(15, R, expected),
      p_fail_next_run_at_null: 1 - binomCdf(15, R, expected),
      note: 'm2 sits EXACTLY on the frozen 0.075 line: 15/200 = 0.075. The design justifies 0.075 as 0.0744 rounded up.',
    },
    m4: {
      claimed_agreement: result.metamorphic.m4.agreement,
      k_of_400: m4k,
      threshold: 0.95,
      worlds_of_slack_above_threshold: m4k - Math.ceil(0.95 * 400),
      required_flips_to_fail: m4k - Math.ceil(0.95 * 400) + 1,
      note: 'pass/fail margin is 2 worlds out of 400.',
    },
    m3: {
      identity: 't(b*y) = t(y) exactly for the slope t-statistic, so m3 holds for ANY scaling-invariant decision rule; it cannot distinguish correct from incorrect p-values.',
      claimed_mismatches: result.metamorphic.m3.mismatches,
    },
  };
}

/* ================================================================== */
fs.writeFileSync(path.join(HERE, 'audit.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');

/* ---------------- console summary ---------------- */
console.log('A. integrity:', Object.fromEntries(Object.entries(integrity).filter(([, v]) => v && typeof v === 'object' && 'match' in v).map(([k, v]) => [k, v.match])));
console.log('B. recomputed fdr_noise =', fdrRecomputed, '(claimed', result.fdr_noise + ') diff', (fdrRecomputed - result.fdr_noise).toFixed(4));
console.log('   recomputed power     =', powerRecomputed, '(claimed', result.power + ') diff', (powerRecomputed - result.power).toFixed(4));
console.log('   discovered-field inconsistencies:', inconsistent.length, '| seed mismatches:', out.checks.recompute.world_seed_formula_mismatches);
console.log('C. noise p KS:', ksUniform(noise.flatMap((w) => w.p_values)));
console.log('D. p-value math self-tests:', out.checks.pvalue_math.n, 'passed; t_crit(df=2398) =', out.checks.pvalue_math.critT2398.toFixed(6));
console.log('E. reproducibility:', repro ? 'REPRODUCED via ' + repro.conv.name : 'NOT reproduced');
if (out.checks.reproduced_artifact_verification) {
  const v = out.checks.reproduced_artifact_verification;
  console.log('   max |p diff| vs raw:', v.max_abs_p_value_diff_vs_raw, '| discovered mismatches:', v.discovered_flag_mismatches);
  console.log('   metamorphic:', JSON.stringify(v.metamorphic_recomputed_on_reproduced_data), 'match:', v.metamorphic_matches_claimed);
}
console.log('F. sampling frame:', JSON.stringify(out.checks.sampling_frame, null, 0));
console.log('G. boundaries:', JSON.stringify(out.checks.boundaries, null, 0));
console.log('wrote kills/audit.json');
