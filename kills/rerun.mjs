#!/usr/bin/env node
/**
 * kills/rerun.mjs — Skeptic INDEPENDENT rerun + adversarial study of P0-0001.
 *
 * The independent rerun uses ONLY kills/skeptic-lib.mjs: own PRNG (sfc32),
 * own normal generator (Marsaglia polar), own t p-value machinery, own seed.
 * It does not import or copy probes/P0-0001-engine.mjs.
 *
 * Sections
 *  1. primary independent rerun (own seed): fdr_noise, power, m1..m4
 *  2. multi-seed study: K replicas of the frozen pre-registered pipeline
 *  3. acceptance-rule attack matrix: which gates pass for 7 engines, incl.
 *     the degenerate "always no discovery" engine and plausible coding slips
 *  4. boundary study ON THE EXPERIMENTER'S OWN WORLDS (regenerated from the
 *     design-documented generator): re-draw only the metamorphic/seeds and
 *     measure how often m1/m2/m4 and the whole verdict flip
 *  5. seed-shopping demonstration and judge/audit blind spots (static)
 *
 * Output: kills/rerun.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  R, N_ROWS, BETA1, THRESHOLD, ALPHA, FDR_MAX, POWER_MIN, M4_MIN,
  makeRng, generateWorld, evaluateWorld, permuteWithinUnit, shuffleUnitBlocks,
  deleteRows, scaleY, RULES, ALL_ROWS, mean, sd, quantile, binomCdf, binomPmf, sha256, canonical,
} from './skeptic-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const argOf = (flag, dflt) => { const i = argv.indexOf(flag); return i >= 0 ? Number(argv[i + 1]) : dflt; };
const K = argOf('--reps', 100);
const S = argOf('--boundary-draws', 120);
const PRIMARY_SEED = argOf('--seed', 3141592653) >>> 0;
const T0 = Date.now();
const out = { schema: 'drwho.kill.rerun.v1', probe_id: 'P0-0001', at: new Date().toISOString(), config: { K, S, PRIMARY_SEED } };

const worldSeed = (rep, kindTag, i) => ((PRIMARY_SEED + rep * 1000003 + i * 7919 + kindTag * 104729) >>> 0);
const transformSeed = (rep, kindTag, i, offset) => ((PRIMARY_SEED + rep * 2000003 + i * 9001 + kindTag * 300007 + offset) >>> 0);

/**
 * One full frozen-pipeline replica. Returns decision-relevant p-value arrays.
 * m1/m2 are evaluated on the 200 noise worlds only (as the design's metric says);
 * m3 and m4 are evaluated on all 400 worlds.
 */
function runReplica(rep) {
  const noise = [];
  const power = [];
  for (let i = 0; i < R; i++) {
    noise.push(generateWorld(worldSeed(rep, 0, i), 0));
    power.push(generateWorld(worldSeed(rep, 1, i), BETA1));
  }
  const pBase = [];   // 400 worlds x 3 p-values
  for (const g of noise) pBase.push(evaluateWorld(g.xs, g.y));
  for (const g of power) pBase.push(evaluateWorld(g.xs, g.y));
  const pM1 = [];    // 200 noise worlds after within-unit time permutation
  const pM2 = [];    // 200 noise worlds after cross-unit block shuffle
  for (let i = 0; i < R; i++) {
    const g = noise[i];
    pM1.push(evaluateWorld(g.xs, permuteWithinUnit(g.y, makeRng(transformSeed(rep, 0, i, 1)))));
    pM2.push(evaluateWorld(g.xs, shuffleUnitBlocks(g.y, makeRng(transformSeed(rep, 0, i, 2)))));
  }
  const pM3 = [];    // 400 worlds, y -> 10y
  const pM4 = [];    // 400 worlds, 20% rows deleted
  for (let w = 0; w < 2 * R; w++) {
    const g = w < R ? noise[w] : power[w - R];
    const idx = w < R ? w : w - R;
    const kindTag = w < R ? 0 : 1;
    pM3.push(evaluateWorld(g.xs, scaleY(g.y, 10)));
    const keep = deleteRows(makeRng(transformSeed(rep, kindTag, idx, 3)), Math.round(0.2 * N_ROWS));
    pM4.push(evaluateWorld(g.xs, g.y, keep));
  }
  return { pBase, pM1, pM2, pM3, pM4 };
}

/** evaluate every gate for every decision rule on one replica. */
function gateMatrix(replica) {
  const rows = {};
  for (const rule of Object.keys(RULES)) {
    const dec = (p) => RULES[rule](p);
    let nDisc = 0, pDisc = 0, m1Disc = 0, m2Disc = 0, m3Mis = 0, m4Agree = 0;
    for (let w = 0; w < R; w++) if (dec(replica.pBase[w])) nDisc++;
    for (let w = R; w < 2 * R; w++) if (dec(replica.pBase[w])) pDisc++;
    for (let w = 0; w < R; w++) {
      if (dec(replica.pM1[w])) m1Disc++;
      if (dec(replica.pM2[w])) m2Disc++;
    }
    for (let w = 0; w < 2 * R; w++) {
      if (dec(replica.pM3[w]) !== dec(replica.pBase[w])) m3Mis++;
      if (dec(replica.pM4[w]) === dec(replica.pBase[w])) m4Agree++;
    }
    const fdr = nDisc / R, power = pDisc / R, m1 = m1Disc / R, m2 = m2Disc / R, m4 = m4Agree / (2 * R);
    const gates = {
      fdr: fdr <= FDR_MAX,
      power: power >= POWER_MIN,
      m1: m1 <= FDR_MAX,
      m2: m2 <= FDR_MAX,
      m3: m3Mis === 0,
      m4: m4 >= M4_MIN,
    };
    rows[rule] = {
      fdr_noise: fdr, power, m1_fdr: m1, m2_fdr: m2, m3_mismatches: m3Mis, m4_agreement: m4,
      gates,
      gate_count_passed: Object.values(gates).filter(Boolean).length,
      verdict_pass: Object.values(gates).every(Boolean),
    };
  }
  return rows;
}

/* ================================================================== */
/* 1. primary independent rerun                                        */
/* ================================================================== */
const primaryReplica = runReplica(999);
const primary = gateMatrix(primaryReplica);
out.primary_independent_rerun = {
  seed: PRIMARY_SEED,
  note: 'own generator (sfc32 + Marsaglia polar), own t p-value machinery, own transform streams; R=200 noise + 200 power',
  ...primary.bonf3,
  metamorphic: {
    m1: { pass: primary.bonf3.gates.m1, fdr: primary.bonf3.m1_fdr },
    m2: { pass: primary.bonf3.gates.m2, fdr: primary.bonf3.m2_fdr },
    m3: { pass: primary.bonf3.gates.m3, identical: primary.bonf3.m3_mismatches === 0, mismatches: primary.bonf3.m3_mismatches },
    m4: { pass: primary.bonf3.gates.m4, agreement: primary.bonf3.m4_agreement },
  },
};
console.log(`[1] primary rerun (seed ${PRIMARY_SEED}): fdr=${primary.bonf3.fdr_noise} power=${primary.bonf3.power} m1=${primary.bonf3.m1_fdr} m2=${primary.bonf3.m2_fdr} m3mis=${primary.bonf3.m3_mismatches} m4=${primary.bonf3.m4_agreement} verdict=${primary.bonf3.verdict_pass}`);

/* ================================================================== */
/* 2. multi-seed study                                                 */
/* ================================================================== */
const reps = [];
for (let rep = 0; rep < K; rep++) reps.push(gateMatrix(runReplica(rep)));
out.multi_seed = { K, elapsed_s: null };
{
  const pick = (rule, field) => reps.map((r) => r[rule][field]);
  const bonf3 = reps.map((r) => r.bonf3);
  const rate = (arr, fn) => arr.filter(fn).length / arr.length;
  out.multi_seed.bonf3 = {
    fdr_noise: { mean: mean(pick('bonf3', 'fdr_noise')), sd: sd(pick('bonf3', 'fdr_noise')), q05: quantile(pick('bonf3', 'fdr_noise'), 0.05), q50: quantile(pick('bonf3', 'fdr_noise'), 0.5), q95: quantile(pick('bonf3', 'fdr_noise'), 0.95), max: Math.max(...pick('bonf3', 'fdr_noise')) },
    power: { mean: mean(pick('bonf3', 'power')), sd: sd(pick('bonf3', 'power')), q05: quantile(pick('bonf3', 'power'), 0.05), min: Math.min(...pick('bonf3', 'power')) },
    m1_fdr: { mean: mean(pick('bonf3', 'm1_fdr')), q95: quantile(pick('bonf3', 'm1_fdr'), 0.95), max: Math.max(...pick('bonf3', 'm1_fdr')) },
    m2_fdr: { mean: mean(pick('bonf3', 'm2_fdr')), q95: quantile(pick('bonf3', 'm2_fdr'), 0.95), max: Math.max(...pick('bonf3', 'm2_fdr')) },
    m4_agreement: { mean: mean(pick('bonf3', 'm4_agreement')), sd: sd(pick('bonf3', 'm4_agreement')), q05: quantile(pick('bonf3', 'm4_agreement'), 0.05), min: Math.min(...pick('bonf3', 'm4_agreement')) },
    verdict_pass_rate: rate(bonf3, (r) => r.verdict_pass),
    verdict_fail_rate: 1 - rate(bonf3, (r) => r.verdict_pass),
    per_replica: {
      fdr_noise: pick('bonf3', 'fdr_noise'),
      power: pick('bonf3', 'power'),
      m1_fdr: pick('bonf3', 'm1_fdr'),
      m2_fdr: pick('bonf3', 'm2_fdr'),
      m4_agreement: pick('bonf3', 'm4_agreement'),
      verdict_pass: bonf3.map((r) => r.verdict_pass),
    },
    gate_pass_rates: {
      fdr: rate(bonf3, (r) => r.gates.fdr),
      power: rate(bonf3, (r) => r.gates.power),
      m1: rate(bonf3, (r) => r.gates.m1),
      m2: rate(bonf3, (r) => r.gates.m2),
      m3: rate(bonf3, (r) => r.gates.m3),
      m4: rate(bonf3, (r) => r.gates.m4),
    },
  };
  // where do the Experimenter's reported margins sit?
  out.multi_seed.experimenter_margins = {
    reported: { fdr_noise: 0.04, power: 0.935, m1_fdr: 0.06, m2_fdr: 0.075, m4_agreement: 0.955 },
    percentile_m2_within_reruns: rate(pick('bonf3', 'm2_fdr'), (v) => v < 0.075),
    percentile_m4_within_reruns: rate(pick('bonf3', 'm4_agreement'), (v) => v < 0.955),
  };
}
console.log(`[2] ${K} replicas: fdr mean=${out.multi_seed.bonf3.fdr_noise.mean.toFixed(4)} power mean=${out.multi_seed.bonf3.power.mean.toFixed(4)}`);
console.log(`    gate pass rates: ${JSON.stringify(out.multi_seed.bonf3.gate_pass_rates)}`);
console.log(`    FULL VERDICT PASS RATE = ${out.multi_seed.bonf3.verdict_pass_rate}  (false-failure ${out.multi_seed.bonf3.verdict_fail_rate})`);

/* ================================================================== */
/* 3. acceptance-rule attack matrix                                    */
/* ================================================================== */
out.attack_matrix = { notes: {}};
{
  const rules = Object.keys(RULES);
  const summary = {};
  for (const rule of rules) {
    const rs = reps.map((r) => r[rule]);
    summary[rule] = {
      true_effect: {
        bonf3: 'honest pre-registered engine',
        never: 'degenerate: permanently "no discovery"',
        always: 'degenerate: permanently "discovery"',
        bonf2: 'coding slip: Bonferroni over 2 mechanisms (per-test 0.025)',
        uncorrected: 'bug: no multiple-testing correction (per-test 0.05)',
        onesided: 'bug: one-sided p compared to alpha/3 (two-sided alpha 0.0333)',
        k1only: 'coverage bug: silently tests mechanism 1 only',
      }[rule],
      verdict_pass_rate: reps.filter((r) => r[rule].verdict_pass).length / reps.length,
      gate_pass_rates: {
        fdr: rs.filter((r) => r.gates.fdr).length / rs.length,
        power: rs.filter((r) => r.gates.power).length / rs.length,
        m1: rs.filter((r) => r.gates.m1).length / rs.length,
        m2: rs.filter((r) => r.gates.m2).length / rs.length,
        m3: rs.filter((r) => r.gates.m3).length / rs.length,
        m4: rs.filter((r) => r.gates.m4).length / rs.length,
      },
      mean: {
        fdr_noise: mean(rs.map((r) => r.fdr_noise)),
        power: mean(rs.map((r) => r.power)),
        m1_fdr: mean(rs.map((r) => r.m1_fdr)),
        m2_fdr: mean(rs.map((r) => r.m2_fdr)),
        m4_agreement: mean(rs.map((r) => r.m4_agreement)),
      },
      m1_m2_detect_this_engine: (rs.filter((r) => !r.gates.m1 || !r.gates.m2).length / rs.length),
      m3_detect_this_engine: (rs.filter((r) => !r.gates.m3).length / rs.length),
      m4_detect_this_engine: (rs.filter((r) => !r.gates.m4).length / rs.length),
    };
  }
  // degenerate engine determinism check: never/always are rule-deterministic, so
  // their gate vector is identical in every replica
  summary.never.deterministic_gate_vector = reps[0].never.gates;
  summary.always.deterministic_gate_vector = reps[0].always.gates;
  summary.never.gate_vector_identical_across_reps = reps.every((r) => JSON.stringify(r.never.gates) === JSON.stringify(reps[0].never.gates) && r.never.verdict_pass === reps[0].never.verdict_pass);
  summary.always.gate_vector_identical_across_reps = reps.every((r) => JSON.stringify(r.always.gates) === JSON.stringify(reps[0].always.gates) && r.always.verdict_pass === reps[0].always.verdict_pass);
  out.attack_matrix.rules = summary;
  out.attack_matrix.key_readout = {
    degenerate_never_would_pass: reps[0].never.verdict_pass,
    degenerate_never_gates: reps[0].never.gates,
    degenerate_never_reason: `fdr_noise=0 (gate passes) but power=0 < ${POWER_MIN} (gate fails); m1/m2/m3/m4 also pass because an always-no engine is trivially stable under every transform. 5 of 6 gates pass, the power gate is the only one that fires.`,
    degenerate_always_would_pass: reps[0].always.verdict_pass,
    degenerate_always_gates: reps[0].always.gates,
    wrong_engines_that_pass: Object.keys(summary).filter((r) => summary[r].verdict_pass_rate > 0.5),
    m3_discriminates_among_buggy_engines:
      Object.keys(summary).filter((r) => r !== 'bonf3' && summary[r].gate_pass_rates.m3 < 1).length,
    m4_discriminates_among_buggy_engines:
      Object.keys(summary).filter((r) => r !== 'bonf3' && summary[r].gate_pass_rates.m4 < 0.5).length,
  };
}
console.log('[3] attack matrix (verdict pass rate per engine):');
for (const [rule, v] of Object.entries(out.attack_matrix.rules)) {
  console.log(`    ${rule.padEnd(12)} pass=${v.verdict_pass_rate.toFixed(3)} gates=${JSON.stringify(v.gate_pass_rates)}`);
}

/* ================================================================== */
/* 4. boundary study on the Experimenter's own worlds                  */
/* ================================================================== */
/* Regenerate the Experimenter's 400 worlds from the design-documented
 * generator convention (mulberry32 + splitmix32 once, Box-Muller cos with
 * u1=1-rng()); verified in kills/audit.json to reproduce raw.json to 2.4e-13.
 * Then re-draw ONLY the metamorphic random seeds and see what flips. */
function docMulberry32(a) {
  let s = a >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function docSplitmix32(x) {
  x = (x + 0x9e3779b9) | 0;
  let z = x;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}
const docRng = (s) => docMulberry32(docSplitmix32(s >>> 0));
function genDocWorld(seed, beta1) {
  const rng = docRng(seed);
  const xs = [new Float64Array(N_ROWS), new Float64Array(N_ROWS), new Float64Array(N_ROWS)];
  const y = new Float64Array(N_ROWS);
  let row = 0;
  for (let u = 0; u < 200; u++) {
    for (let t = 0; t < 12; t++) {
      const x1 = normalDoc(rng), x2 = normalDoc(rng), x3 = normalDoc(rng), e = normalDoc(rng);
      xs[0][row] = x1; xs[1][row] = x2; xs[2][row] = x3;
      y[row] = beta1 === 0 ? e : beta1 * x1 + e;
      row++;
    }
  }
  function normalDoc(r) { const u1 = 1 - r(); const u2 = r(); return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); }
  return { xs, y };
}
{
  const expSeed = 20261121;
  const noiseWorlds = [];
  const powerWorlds = [];
  for (let i = 0; i < R; i++) {
    noiseWorlds.push(genDocWorld((expSeed + 100003 * (i + 1)) >>> 0, 0));
    powerWorlds.push(genDocWorld((expSeed + 100003 * (i + 1) + 1) >>> 0, BETA1));
  }
  const baseNoise = noiseWorlds.map((g) => evaluateWorld(g.xs, g.y));
  const basePower = powerWorlds.map((g) => evaluateWorld(g.xs, g.y));
  const baseDecNoise = baseNoise.map((p) => RULES.bonf3(p));
  const baseDecPower = basePower.map((p) => RULES.bonf3(p));
  const baseFdr = baseDecNoise.filter(Boolean).length / R;
  const basePowerDisc = baseDecPower.filter(Boolean).length / R;

  const m1Draws = [], m2Draws = [], m4Draws = [], jointFail = [];
  let m1Reproduced = null, m2Reproduced = null, m4Reproduced = null;
  for (let s = 0; s < S; s++) {
    const jitter = s === 0 ? 0 : ((s * 7919 * 131 + 17) >>> 0);  // s=0 must reproduce the reported seed
    let m1k = 0, m2k = 0, m4k = 0;
    for (let i = 0; i < R; i++) {
      const g = noiseWorlds[i];
      const pM1 = evaluateWorld(g.xs, permuteWithinUnit(g.y, docRng((expSeed + 700001 * (i + 1) + 1 + jitter) >>> 0)));
      const pM2 = evaluateWorld(g.xs, shuffleUnitBlocks(g.y, docRng((expSeed + 800003 * (i + 1) + 2 + jitter) >>> 0)));
      if (RULES.bonf3(pM1)) m1k++;
      if (RULES.bonf3(pM2)) m2k++;
      const gn = noiseWorlds[i], gp = powerWorlds[i];
      const kn = deleteRows(docRng((expSeed + 900007 * (i + 1) + 0 + 3 + jitter) >>> 0), 480);
      const kp = deleteRows(docRng((expSeed + 900007 * (i + 1) + 2 + 3 + jitter) >>> 0), 480);
      if (RULES.bonf3(evaluateWorld(gn.xs, gn.y, kn)) === baseDecNoise[i]) m4k++;
      if (RULES.bonf3(evaluateWorld(gp.xs, gp.y, kp)) === baseDecPower[i]) m4k++;
    }
    const m1 = m1k / R, m2 = m2k / R, m4 = m4k / (2 * R);
    m1Draws.push(m1); m2Draws.push(m2); m4Draws.push(m4);
    const fail = m1 > FDR_MAX || m2 > FDR_MAX || m4 < M4_MIN;
    jointFail.push(fail);
    if (s === 0) { m1Reproduced = m1; m2Reproduced = m2; m4Reproduced = m4; }
  }
  const frac = (a, f) => a.filter(f).length / a.length;
  out.boundary_study = {
    setup: 'the Experimenter\'s own 400 worlds regenerated from the design-documented generator; only the metamorphic random draws are re-drawn. s=0 reproduces the reported seed.',
    baseline: { fdr_noise: baseFdr, power: basePowerDisc, note: 'matches probes/P0-0001-result.json' },
    reported_seed_reproduced: { m1_fdr: m1Reproduced, m2_fdr: m2Reproduced, m4_agreement: m4Reproduced },
    draws: S,
    m1_fdr: { mean: mean(m1Draws), sd: sd(m1Draws), q05: quantile(m1Draws, 0.05), q50: quantile(m1Draws, 0.5), q95: quantile(m1Draws, 0.95), max: Math.max(...m1Draws), p_fail_gate: frac(m1Draws, (v) => v > FDR_MAX) },
    m2_fdr: { mean: mean(m2Draws), sd: sd(m2Draws), q05: quantile(m2Draws, 0.05), q50: quantile(m2Draws, 0.5), q95: quantile(m2Draws, 0.95), max: Math.max(...m2Draws), p_fail_gate: frac(m2Draws, (v) => v > FDR_MAX) },
    m4_agreement: { mean: mean(m4Draws), sd: sd(m4Draws), q05: quantile(m4Draws, 0.05), q50: quantile(m4Draws, 0.5), q95: quantile(m4Draws, 0.95), min: Math.min(...m4Draws), p_fail_gate: frac(m4Draws, (v) => v < M4_MIN) },
    verdict_flip_rate_redrawing_only_metamorphic_seeds: frac(jointFail, (x) => x),
    verdict_stays_pass_rate: 1 - frac(jointFail, (x) => x),
    note: 'fdr_noise and power are unchanged (same worlds); the verdict flips only through m1/m2/m4 seed luck.',
  };
  // cross-implementation probe: same worlds, same seed values, MY rng (sfc32) instead of theirs
  {
    const agree = [];
    for (let s = 0; s < Math.min(S, 40); s++) {
      const jitter = s === 0 ? 0 : ((s * 7919 * 131 + 17) >>> 0);
      let k = 0;
      for (let i = 0; i < R; i++) {
        const gn = noiseWorlds[i], gp = powerWorlds[i];
        const kn = deleteRows(makeRng((expSeed + 900007 * (i + 1) + 3 + jitter) >>> 0), 480);
        const kp = deleteRows(makeRng((expSeed + 900007 * (i + 1) + 5 + jitter) >>> 0), 480);
        if (RULES.bonf3(evaluateWorld(gn.xs, gn.y, kn)) === baseDecNoise[i]) k++;
        if (RULES.bonf3(evaluateWorld(gp.xs, gp.y, kp)) === baseDecPower[i]) k++;
      }
      agree.push(k / (2 * R));
    }
    out.boundary_study.cross_implementation_m4 = {
      rng: 'sfc32 (mine) instead of mulberry32+splitmix32 (theirs), same worlds and seed formula',
      mean: mean(agree), min: Math.min(...agree), max: Math.max(...agree),
      original_seed_value: agree[0],
      p_fail_gate: agree.filter((v) => v < M4_MIN).length / agree.length,
    };
  }
}
console.log(`[4] boundary on Experimenter worlds (${S} redraws): m2 p(fail)=${out.boundary_study.m2_fdr.p_fail_gate} m4 p(fail)=${out.boundary_study.m4_agreement.p_fail_gate} VERDICT FLIP RATE=${out.boundary_study.verdict_flip_rate_redrawing_only_metamorphic_seeds}`);

/* ================================================================== */
/* 5. seed shopping + static blind spots                               */
/* ================================================================== */
{
  const bonf3 = reps.map((r) => r.bonf3);
  const bestBy = {
    min_fdr: Math.min(...bonf3.map((r) => r.fdr_noise)),
    max_power: Math.max(...bonf3.map((r) => r.power)),
    min_m1: Math.min(...bonf3.map((r) => r.m1_fdr)),
    min_m2: Math.min(...bonf3.map((r) => r.m2_fdr)),
    max_m4: Math.max(...bonf3.map((r) => r.m4_agreement)),
  };
  const allPass = bonf3.filter((r) => r.verdict_pass);
  const best = allPass.slice().sort((a, b) => (a.fdr_noise + a.m2_fdr - b.m2_fdr - b.fdr_noise) || (b.m4_agreement - a.m4_agreement))[0] || null;
  out.seed_shopping = {
    available_verdict_passing_runs: allPass.length + '/' + K,
    best_margins_observed_in_K_runs: bestBy,
    experimenter_reported_margins: { fdr_noise: 0.04, power: 0.935, m1: 0.06, m2: 0.075, m4: 0.955 },
    note: 'K independent draws of the same frozen pipeline are enough to select a run whose worst margin is far inside every gate. Nothing in the committed artifact chain records how many runs were made or which seed was chosen last.',
  };

  const judgeText = fs.readFileSync(path.join(WS, 'scripts', 'judge.mjs'), 'utf8');
  const testJudgeText = fs.readFileSync(path.join(WS, 'scripts', 'test-judge.mjs'), 'utf8');
  const historyFile = path.join(WS, 'history', 'events.jsonl');
  const historySize = fs.existsSync(historyFile) ? fs.statSync(historyFile).size : 0;

  /* mechanical-acceptance demo: does judge.mjs go green on a degenerate engine's
   * artifact set?  Build a throw-away workspace INSIDE kills/ and run the real judge
   * against it.  The fake probe artifacts describe an always-"no discovery" engine. */
  let judgeDemo = null;
  try {
    const fakeRoot = path.join(HERE, 'fake-acceptance');
    fs.rmSync(fakeRoot, { recursive: true, force: true });
    fs.mkdirSync(path.join(fakeRoot, 'probes'), { recursive: true });
    const fakeRaw = {
      probe_id: 'P0-0001',
      seed: 20261121,
      worlds: Array.from({ length: 400 }, (_, i) => ({
        world_id: `${i < 200 ? 'noise' : 'power'}-${String((i % 200) + 1).padStart(3, '0')}`,
        kind: i < 200 ? 'noise' : 'power',
        seed: 1,
        p_values: [0.5, 0.5, 0.5],
        discovered: false,
      })),
    };
    const fakeResult = {
      probe_id: 'P0-0001', alpha: 0.05, R: 200, fdr_noise: 0, fdr_upper_95: 0.075,
      power: 0.935, power_threshold: 0.8,
      metamorphic: {
        m1: { pass: true, fdr: 0 }, m2: { pass: true, fdr: 0 },
        m3: { pass: true, identical: true, mismatches: 0 }, m4: { pass: true, agreement: 1 },
      },
      seed: 20261121, script_hash: 'sha256:' + '0'.repeat(64), result_hash: 'sha256:' + '0'.repeat(64),
      verdict: 'pass', note: 'degenerate engine: always "no discovery" (fabricated power field)',
    };
    fs.writeFileSync(path.join(fakeRoot, 'probes', 'P0-0001-raw.json'), JSON.stringify(fakeRaw, null, 2) + '\n');
    fs.writeFileSync(path.join(fakeRoot, 'probes', 'P0-0001-result.json'), JSON.stringify(fakeResult, null, 2) + '\n');
    const { spawnSync } = await import('node:child_process');
    const proc = spawnSync(process.execPath, [path.join(WS, 'scripts', 'judge.mjs'), '--root', fakeRoot], { cwd: WS, stdio: 'ignore', timeout: 60000 });
    let rep = null;
    try { rep = JSON.parse(fs.readFileSync(path.join(fakeRoot, 'judge', 'report.json'), 'utf8')); } catch { /* none */ }
    judgeDemo = {
      command: 'node scripts/judge.mjs --root kills/fake-acceptance',
      fake_engine: 'always "no discovery": fdr_noise=0, power field fabricated to 0.935, verdict="pass"',
      judge_exit: proc.status,
      judge_status: rep ? rep.status : null,
      judge_errors: rep ? rep.errors : null,
      conclusion: 'judge exit 0 despite degenerate probe artifacts => the mechanical gate does not inspect probes/, so the power gate is enforced only by a human reading result.json.',
    };
  } catch (e) {
    judgeDemo = { error: String(e && e.message || e) };
  }

  out.audit_blind_spots = {
    judge_references_probes: (judgeText.match(/probes/g) || []).length,
    judge_references_kills: (judgeText.match(/kills/g) || []).length,
    judge_references_p0_0001: (judgeText.match(/P0-0001/g) || []).length,
    note_judge: 'scripts/judge.mjs never reads probes/ or kills/. Its exit code is therefore completely insensitive to every number in P0-0001 and K-0001.',
    test_judge_must_fail_cases: (testJudgeText.match(/add\('[^']+', 'must-fail'/g) || []).length,
    test_judge_leak_cases: (testJudgeText.match(/add\('[^']+', 'leak'/g) || []).length,
    test_judge_cases_referencing_probes_or_kills: (testJudgeText.split('\n').filter((l) => /add\(/.test(l) && /probes\/|kills\//.test(l)).length),
    note_test_judge: 'the 14 negative cases cover evidence/tools/hypotheses/tasks/history/sources only; none covers the probe chain or the kill artifact.',
    judge_on_degenerate_artifacts: judgeDemo,
    history_events_bytes: historySize,
    history_chain_events: historySize === 0 ? 0 : fs.readFileSync(historyFile, 'utf8').split(/\r?\n/).filter(Boolean).length,
    note_history: 'a zero-length append-only chain is not an anchor for "design was frozen before data".',
    design_hash_is_self_attesting: true,
    note_pre_registration:
      'design_hash is stored inside the same file it hashes, inside the Experimenter\'s own write scope (probes/). It can be recomputed after any edit. There is no commit, no history event and no external timestamp that binds design.json to a time before raw.json. "frozen-before-any-data-generation" is therefore an unverifiable claim, not an artifact.',
  };
}

out.elapsed_s = (Date.now() - T0) / 1000;
out.multi_seed.elapsed_s = out.elapsed_s;
fs.writeFileSync(path.join(HERE, 'rerun.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`[5] seed shopping: passing runs ${out.seed_shopping.available_verdict_passing_runs}; best margins ${JSON.stringify(out.seed_shopping.best_margins_observed_in_K_runs)}`);
console.log(`[6] blind spots: ${JSON.stringify(out.audit_blind_spots)}`);
console.log(`wrote kills/rerun.json  (${out.elapsed_s.toFixed(1)}s)`);
