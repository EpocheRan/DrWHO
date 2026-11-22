#!/usr/bin/env node
/**
 * K-0004 composer: turns kills/recompute-K0004.json into kills/K-0004.json.
 * Writes only inside kills/.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.resolve(HERE, '..');
const readText = (f) => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
const readJson = (f) => JSON.parse(readText(f));
const sha256 = (t) => 'sha256:' + crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

const R = readJson(path.join(HERE, 'recompute-K0004.json'));
const raw = readJson(path.join(WS, 'probes', 'P0-0004-raw.json'));
const result = readJson(path.join(WS, 'probes', 'P0-0004-result.json'));
const rc = R.recomputed;
const m = rc.main;
const d = rc.dry;
const t = rc.timing;
const sb = rc.suite_binding;
const mx = rc.matrix_recheck;
const ea = rc.dryrun_analytic;

const scriptHash = sha256(readText(path.join(HERE, 'recompute-K0004.mjs')));
const resultHash = sha256(canonical(raw));
const recomputeHash = sha256(canonical(R));

const kill = {
  schema: 'drwho.kill.v2',
  schema_version: 2,
  kill_id: 'K-0004',
  target: 'P0-0004',
  verdict: 'survive',
  verdict_rationale:
    'Every number in P0-0004 was recomputed from the frozen raw artifact, not read off result.json: fdr_noise 0.0495, power 0.932167, per-mechanism 0.9245/0.929/0.933, k_G1=119 from an exact log-factorial Binomial(2000, p0=0.04917129629629646) 98.0% quantile (cdf(118)=0.97919<0.98<=cdf(119)=0.98360), all six gates pass, E0 pass / E1-E5 fail, whole-rule 9/200=4.5%<10%, E4 analytic miss 0.9197%<1%. The frozen design, engine, dry-run, raw, suite and result are hash-consistent with the chain (seq 9 probe-freeze-4, seq 10 probe-dryrun), and the ordering freeze(15:25:30Z) < dryrun(16:10:48Z) < raw mtime(16:16:57Z) holds. 8000/8000 baseline p-value triples regenerate bit-identically from the recorded seeds (max 5.6e-16), the suite G3/G4/G5 arrays are element-wise bound to raw, and two anchored dry-run replicas (r=47 E4-lucky, r=61 G4-boundary) re-ran deep-equal. 22 attacks did not overturn the claim; the residual weaknesses are D-0008-style (the dry-run whole-rule recomputation is structural over gate_pass booleans rather than over regenerated replica p-values; judge does not bind design.engine_sha256 to engine bytes nor suite thresholds to design thresholds; the local hash chain is only tamper-evident), plus one process disclosure (C-0004/T-0010..T-0012 authored by the Experimenter subagent, C-0004 encoding+goal_id repaired afterwards without an anchoring hash). No fatal false claim found; the fail/survive decision stands as survive with those gaps recorded.',
  findings: [
    {
      id: 'F-01',
      severity: 'major',
      what: 'The D-0008/D-0009 whole-rule recomputation is not fully mechanical: judge.mjs derives whole_rule only from per_replica[].gate_pass booleans and e4_verdict, and never compares those booleans with the per-replica diagnostics that are present in the same record (noise_discoveries, m1/m2_noise_discoveries, min_ks_p, g2_min_rate, g5_agreement). A dry run that was generated (or forged) with gate_pass all-true would be accepted as 0/200.',
      evidence: `scripts/judge.mjs §D-0008 lines 798-819; attack A-03: in-memory forged copy (same shape, gate_pass=true everywhere, e4_verdict=fail, noise_discoveries=400) recomputes to 0/200 and would pass the judge formula. For THIS artifact the lie is absent: all 200 records are consistent between booleans and diagnostics (${d.diagnostic_consistency_ok}), the bytes are anchored to seq 10, and replicas 47/61 reproduce deep-equal. Recorded as a residual limitation of D-0008, not as a false claim by the Experimenter.`
    },
    {
      id: 'F-02',
      severity: 'medium',
      what: 'The D-0009 E4 red line (<1% miss) is satisfied only analytically; the measured E4 lucky-pass rate is 3/200 = 1.5%, which cannot demonstrate <1% and is nominally above it. Reporting it as "E4 <1%" without the analytic qualifier would overclaim.',
      evidence: `analytic P(Bin(2000, 0.073140625) <= 119) = ${ea.e4_miss_probability_cdf_k.toFixed(9)} (0.9197% < 1%, design.gates.G6.e4_theoretical_miss_probability = 0.009197459031275775 verified with log-factorials); measured ${d.e4_lucky_pass}/200 = ${(d.e4_lucky_pass / 200).toFixed(3)} (expected 1.84 lucky passes, observed 3, P(X>=3) ~ 0.13 under the analytic rate). C-0004 hard_core[2] explicitly accepts the analytic power analysis and says 200 replicas cannot resolve <1%, so the claim is admissible if stated that way; the onepager must report 3/200 alongside 0.9197% and not hide it.`
    },
    {
      id: 'F-03',
      severity: 'medium',
      what: 'Judge does not enforce the two bindings the design advertises: (a) design.engine_sha256 is never compared to the engine file bytes by scripts/judge.mjs (only result.script_hash is), so a post-freeze engine swap would pass judge if result.script_hash were updated; (b) suite gate thresholds (G3.k, G4.p_threshold, G5.threshold, G6.fdr_max/power_min) are read from suite.json instead of being bound to design.gates.',
      evidence: `judge.mjs lines 392, 594, 613, 669, 689-690; design.engine_sha256 = ${t.design_engine_sha256} == sha256(engine bytes) = ${t.engine_bytes_sha256} (verified here, true), engine mtime ${t.engine_mtime} < freeze ${t.freeze_event_at}; current suite thresholds DO equal the frozen design (${sb.thresholds_match_design}). So the artifact is clean, but the judge-level guarantee is weaker than the design text claims (attacks A-08, A-09).`
    },
    {
      id: 'F-04',
      severity: 'medium',
      what: 'result.family_budget.whole_rule_measured_replicas is missing (engine assembly bug) and judge validates it only when present. 200 replicas are evidenced by the anchored dryrun (replicas=200, per_replica.length=200), not by result.json.',
      evidence: `result.family_budget keys: ${JSON.stringify(Object.keys(result.family_budget))}; anchors: dryrun.replicas=${readJson(path.join(WS, 'probes', 'P0-0004-dryrun.json')).replicas}, per_replica=${d.per_replica_len}; judge.mjs line 868 guards on !== undefined. The missing field cannot change the recomputed rate because the rate is derived from the anchored dryrun, and the engine is frozen after the dry run (D-0008) so it cannot be patched retroactively. Disclosed as known gap, not hidden.`
    },
    {
      id: 'F-05',
      severity: 'low',
      what: 'The frozen design carries an internal timestamp that is 90 s AFTER its own freeze event: design.created_at=2026-11-21T23:27:00+08:00 (15:27:00Z) vs probe-freeze-4 at 15:25:30.094Z and design file mtime 15:25:25.755Z. The bytes are still hash-bound to seq 9 (payload_hash match), so it does not license a silent rewrite, but it is an authoring/clock inconsistency that weakens the "pre-registered before the dry run" narrative at face value.',
      evidence: `recompute-K0004.json recomputed.timing: freeze_event_at ${t.freeze_event_at}, design_mtime ${t.design_mtime}, design_created_at ${t.design_created_at}, design_created_at_after_freeze_event=${t.design_created_at_after_freeze_event}; seq9 payload_hash == current design bytes (${t.seq9_payload_hash_eq_design_bytes}). Attack A-11.`
    },
    {
      id: 'F-06',
      severity: 'low',
      what: 'design.family_budget.d0009_red_lines carries a key named whole_rule_measured_rate whose value is the string "< 0.10" (a pre-registered red line, not a measurement). It is the only measured-named key in the design; there is no numeric measured value anywhere in design.',
      evidence: `recomputed.timing.measured_keys_in_design = ${JSON.stringify(t.measured_keys_in_design)}; banned D-0008 keys absent (${JSON.stringify(t.banned_design_keys_present)}); measured_numeric_values_in_design = ${JSON.stringify(t.measured_numeric_values_in_design)}. Judge's targeted banned-key check passes. Attack A-18. Naming-only issue; recommend renaming in a future design.`
    },
    {
      id: 'F-07',
      severity: 'low',
      what: 'The dry run is auditable only at aggregate level: the anchored artifact stores per-replica aggregates, not per-replica p-values or the part files, so 200-replica wholesale reproduction from the artifact is impossible; the review can only re-run sampled replicas.',
      evidence: `dryrun.per_replica fields = r, replica_seed, gate_pass, e4_verdict, family_failing, whole_rule_fail, noise_discoveries, m1_noise_discoveries, m2_noise_discoveries, min_ks_p, g2_min_rate, g5_agreement; no p-values. Re-ran replicas 47 and 61 through the frozen engine: ${JSON.stringify(rc.dryrun_replica_rerun)}. Attack A-20/A-22.`
    },
    {
      id: 'F-08',
      severity: 'low',
      what: 'Process disclosure (required by the task, not hidden): ledger/commitments/C-0004.json and team/tasks/T-0010..T-0012.json were created by the Experimenter subagent rather than written by the Lead in person; the Lead afterwards repaired the C-0004 encoding garble and back-filled goal_id. C-0004 is not anchored in history/events.jsonl, so the repair has no independent hash timestamp.',
      evidence: `git status shows C-0004.json and T-0010..T-0012.json as untracked new files (??), i.e. no commit provenance; C-0004 now parses as clean UTF-8 (0 U+FFFD, ${readText(path.join(WS, 'ledger', 'commitments', 'C-0004.json')).length} bytes) and contains goal_id=goal-6e0cc7ab-cd73-463f-abe8-53504b07dc79; it is not referenced by any history payload_path. This is a role-boundary/process deviation (AGENTS §一 lists C-0004 under Lead), disclosed for the reader; it does not alter any statistical artifact.`
    },
    {
      id: 'F-09',
      severity: 'info',
      what: 'The circulated background figure "E4 fdr = 0.074" is stale: this run recomputes E4 noise discoveries = 152/2000 = 0.076 (suite.gates.G6.engines.E4.fdr also says 0.076). 0.074 is the analytic 1-(1-0.025)^3 = 0.07314, not this run\'s count. The conclusion (E4 fails, 33 discoveries above the 119 line) is unchanged.',
      evidence: `recomputed.matrix.E4.fdr_noise=${rc.matrix.E4.fdr_noise}; suite.gates.G6.engines.E4.fdr=${readJson(path.join(WS, 'probes', 'P0-0004-suite.json')).gates.G6.engines.E4.fdr}; fdr_max=${0.0595}. A stale handoff number was not inherited.`
    }
  ],
  attacks: rc.attacks,
  recomputed: {
    main_run: {
      fdr_noise: m.fdr_noise,
      power: m.power,
      per_mechanism: m.per_mechanism,
      p0_exact: m.p0_exact,
      k_G1: m.k_G1,
      cdf_at_k_G1: m.cdf_at_kG1,
      cdf_at_k_G1_minus_1: m.cdf_at_kG1_minus_1,
      one_sided_tail_at_k_G1: m.one_sided_tail_at_kG1,
      noise_discoveries: m.g1.noise_discoveries,
      g1_margin: m.g1.margin,
      gates: m.all_gates,
      g2_min_rate: m.g2.min_rate,
      g3: { m1: m.g3.m1, m2: m.g3.m2, k: m.g3.k },
      g4_min_ks_p: rc.matrix_recheck && m.g4.min_p,
      g4_p_values: m.g4.thresholds,
      g5_agreement: m.g5.agreement,
      declared_vs_recomputed: {
        fdr_match: m.fdr_match,
        power_match: m.power_match,
        k_G1_match: m.k_G1 === 119,
      },
    },
    dryrun: {
      replicas: d.replicas,
      per_replica_len: d.per_replica_len,
      family_failures: d.family_failures,
      family_failing_replicas: d.family_failing_replicas,
      e4_lucky_pass: d.e4_lucky_pass,
      e4_lucky_replicas: d.e4_lucky_replicas,
      e4_family_overlap: d.overlap,
      whole_rule_failures: d.whole_rule_failures,
      whole_rule_rate: d.whole_rule_rate,
      whole_rule_pass: d.whole_rule_pass,
      threshold: 0.1,
      summary_match: d.summary_match,
      result_family_budget_match: d.result_family_budget_match,
      diagnostic_consistency_ok: d.diagnostic_consistency_ok,
      verdict_consistent: d.verdict_consistent,
      e4_measured_rate: ea.e4_measured_rate,
      e4_analytic_miss: ea.e4_miss_probability_cdf_k,
      whole_rule_marginal_sum_theoretical: ea.whole_rule_marginal_sum,
    },
    suite_binding: {
      g3_m1_equal_raw: sb.g3_m1_equal,
      g3_m2_equal_raw: sb.g3_m2_equal,
      g3_m1_len: sb.g3_m1_len,
      g3_m1_recomputed: sb.g3_recomputed_m1,
      g3_m2_recomputed: sb.g3_recomputed_m2,
      g4_samples_equal_raw_all_six: sb.g4.every((x) => x.samples_equal),
      g4: sb.g4.map((x) => ({ transform: x.transform, mechanism: x.mechanism, n: x.n, D: x.D_recomputed, p: x.p_recomputed, pass: x.pass_recomputed })),
      g5_array_equal_raw: sb.g5_array_equal,
      g5_matches: sb.g5_matches_recomputed,
      g5_agreement: sb.g5_agreement_recomputed,
      thresholds_match_design: sb.thresholds_match_design,
    },
    artifact_regeneration: {
      worlds_regenerated: rc.raw_regeneration.worlds_checked,
      max_abs_p_diff: rc.raw_regeneration.max_abs_p_diff,
      mismatches_over_1e9: rc.raw_regeneration.mismatches.length,
      permutation_spot_checks: rc.raw_regeneration.m1m2cross_worlds.map((x) => ({ world: x.world, m1_equal: x.m1_equal, m2_equal: x.m2_equal, cross_equal: x.cross_equal })),
      dryrun_replica_reruns: rc.dryrun_replica_rerun,
    },
    full_detail: 'kills/recompute-K0004.json (audit boundary; produced by kills/recompute-K0004.mjs)',
  },
  matrix_recheck: {
    kind: mx.kind,
    E0: { verdict: rc.matrix.E0.verdict, fdr: rc.matrix.E0.fdr_noise, power: rc.matrix.E0.power, per_mechanism: rc.matrix.E0.per_mechanism.map((x) => x.rate) },
    E1: { verdict: rc.matrix.E1.verdict, fdr: rc.matrix.E1.fdr_noise, power: rc.matrix.E1.power, per_mechanism: rc.matrix.E1.per_mechanism.map((x) => x.rate) },
    E2: { verdict: rc.matrix.E2.verdict, fdr: rc.matrix.E2.fdr_noise, power: rc.matrix.E2.power },
    E3: { verdict: rc.matrix.E3.verdict, fdr: rc.matrix.E3.fdr_noise, power: rc.matrix.E3.power, per_mechanism: rc.matrix.E3.per_mechanism.map((x) => x.rate) },
    E4: { verdict: rc.matrix.E4.verdict, fdr: rc.matrix.E4.fdr_noise, power: rc.matrix.E4.power, fdr_max: 0.0595, discoveries_over_line: Math.round(rc.matrix.E4.fdr_noise * 2000) - 119 },
    E5: { verdict: rc.matrix.E5.verdict, fdr: rc.matrix.E5.fdr_noise, power: rc.matrix.E5.power },
    E0_pass: mx.E0_pass,
    E1_E5_all_fail: mx.E1_E5_all_fail,
    E4_fdr_gt_fdr_max: mx.E4_fdr_gt_fdr_max,
    E4_margin_discoveries: mx.E4_margin_discoveries,
    G6_declared_matches_recomputed: mx.G6_declared_matches_recomputed,
    expected: mx.expected,
  },
  timing: {
    chain_ok: t.chain_ok,
    head_ok: t.head_ok,
    history_events: 10,
    freeze: { seq: 9, type: t.seq9_type, at: t.freeze_event_at, payload_hash_eq_design_bytes: t.seq9_payload_hash_eq_design_bytes },
    dryrun: { seq: 10, type: t.seq10_type, at: t.dryrun_event_at, payload_hash_eq_dryrun_bytes: t.seq10_payload_hash_eq_dryrun_bytes },
    raw_mtime: t.raw_mtime,
    freeze_lt_dryrun_event: t.freeze_lt_dryrun_event,
    dryrun_event_lt_raw_mtime: t.dryrun_event_lt_raw_mtime,
    freeze_event_lt_raw_mtime: t.freeze_event_lt_raw_mtime,
    engine_mtime: t.engine_mtime,
    engine_mtime_lt_freeze: t.engine_mtime_lt_freeze_event,
    design_mtime: t.design_mtime,
    design_created_at: t.design_created_at,
    design_created_at_after_freeze_event: t.design_created_at_after_freeze_event,
    design_hash_matches: t.design_hash_matches_declared,
    design_hash: t.design_hash_recomputed,
    design_engine_sha256_matches_engine: t.design_engine_sha256_matches_engine,
    result_script_hash_matches_engine: t.result_script_hash_matches_engine,
    result_result_hash_matches_raw: t.result_result_hash_matches_raw,
    artifact_hashes: {
      raw: { recomputed: t.artifact_hashes.raw_file, result: t.artifact_hashes.result_artifact_hashes.raw_file, match: t.artifact_hashes.raw_match },
      suite: { recomputed: t.artifact_hashes.suite_file, result: t.artifact_hashes.result_artifact_hashes.suite_file, match: t.artifact_hashes.suite_match },
      design: { recomputed: t.artifact_hashes.design_file, result: t.artifact_hashes.result_artifact_hashes.design_file, match: t.artifact_hashes.design_match },
      dryrun: { recomputed: t.artifact_hashes.dryrun_file, result: t.artifact_hashes.result_artifact_hashes.dryrun_file, match: t.artifact_hashes.dryrun_match },
    },
    banned_design_keys_present: t.banned_design_keys_present,
    measured_numeric_values_in_design: t.measured_numeric_values_in_design,
    measured_keys_in_design: t.measured_keys_in_design,
  },
  suite_binding: {
    g3: { m1_equal: sb.g3_m1_equal, m2_equal: sb.g3_m2_equal, length: sb.g3_m1_len, m1_discoveries_declared: sb.g3_declared_m1, m1_discoveries_recomputed: sb.g3_recomputed_m1, m2_discoveries_declared: sb.g3_declared_m2, m2_discoveries_recomputed: sb.g3_recomputed_m2 },
    g4: { samples_equal_raw_all_six: sb.g4.every((x) => x.samples_equal), tests: sb.g4.map((x) => ({ transform: x.transform, mechanism: x.mechanism, n: x.n, samples_equal: x.samples_equal, D: x.D_recomputed, p: x.p_recomputed, pass: x.pass_recomputed })) },
    g5: { array_equal_raw: sb.g5_array_equal, length: sb.g5_array_len, matches: sb.g5_matches_recomputed, agreement: sb.g5_agreement_recomputed, threshold: 0.9763, pass: sb.g5_pass_recomputed },
    thresholds_match_design: sb.thresholds_match_design,
  },
  known_gaps: {
    whole_rule_measured_replicas_missing: {
      fact: 'result.family_budget.whole_rule_measured_replicas is absent (engine assembly bug); judge checks it only if present (judge.mjs line 868).',
      bounded_by: 'The 200 replicas are evidenced in the anchored dryrun (replicas=200, per_replica.length=200), and the whole-rule rate is recomputed from that dryrun, not from result.json. The engine was frozen after the dry run (design.engine_sha256), so the field cannot be added without violating the freeze.',
      severity: 'low'
    },
    dryrun_recomputation_is_structural: {
      fact: 'judge recomputes whole_rule from per_replica gate_pass booleans + e4_verdict; it does not recompute the per-gate booleans from per-replica diagnostics and does not store/regenerate replica p-values.',
      bounded_by: 'For this artifact the booleans agree with every diagnostic on all 200 replicas, and two sampled replicas (47, 61) re-ran deep-equal from the frozen engine.',
      severity: 'medium'
    },
    judge_engine_sha256_not_enforced: {
      fact: 'judge.mjs never compares design.engine_sha256 with the engine file; only result.script_hash is compared to the engine bytes.',
      bounded_by: 'Verified out-of-band here: design.engine_sha256 == sha256(engine bytes) and engine mtime precedes the freeze event.',
      severity: 'medium'
    },
    judge_trusts_suite_thresholds: {
      fact: 'judge reads G3.k / G4.p_threshold / G5.threshold / G6.fdr_max/power_min from suite.json instead of binding them to design.gates.',
      bounded_by: 'Current suite thresholds equal the frozen design values; changing them would alter the suite file bytes and is therefore visible.',
      severity: 'medium'
    },
    local_chain_is_tamper_evident_only: {
      fact: 'history/events.jsonl + HEAD.json and the raw mtime are all local writable state; a full rewrite from GENESIS plus fs.utimes would re-verify. Same class as D-0001/D-0008 residual_limitation.',
      bounded_by: 'Against a holder of an earlier copy the rewrite is detectable; the pre-registration ordering is internally consistent today.',
      severity: 'medium'
    },
    dry_run_parts_not_retained: {
      fact: 'The dry-run per-replica part files are not kept; only the merged aggregates are anchored, so full 200-replica reproduction from the artifact is impossible.',
      bounded_by: 'Two replicas re-ran exactly; the diagnostics/booleans cross-check covers all 200.',
      severity: 'low'
    },
    process_authorship_disclosure: {
      fact: 'C-0004 and T-0010..T-0012 were authored by the Experimenter subagent, not the Lead in person; the Lead repaired C-0004 encoding garble and back-filled goal_id afterwards. C-0004 is not anchored in history.',
      bounded_by: 'C-0004 now parses as clean UTF-8 with goal_id present; the repair has no independent hash timestamp, and the statistical artifacts are unaffected.',
      severity: 'low'
    }
  },
  checks: {
    artifact: {
      conclusion: 'verified for the frozen artifacts; dry run verified by sampling + full aggregate cross-check',
      evidence: 'sha256(design)=83347b08.., sha256(engine)=e8d643bc.., sha256(dryrun)=354746c6.., sha256(raw)=b6abed8c.., sha256(suite)=c17a524b..; result.design_hash/script_hash/result_hash/artifact_hashes all match the bytes; history chain link+payload hash+HEAD verify (10 events); 8000/8000 baselines regenerate from seeds (max |dp|=5.55e-16, 0 mismatches >1e-9); m1/m2/cross arrays for noise-0000 and power_1-0000 reproduce exactly; anchored dry-run replicas 47 and 61 re-run deep-equal to the stored records; suite G3/G4/G5 arrays element-wise equal to raw-derived inputs.'
    },
    placebo: {
      conclusion: 'pass',
      evidence: 'The 2000 pure-noise worlds are the placebo (beta=0 by construction): E0 false discoveries 99/2000=0.0495 <= exact-binomial k_G1=119 (one-sided exact tail 1.64%), permutation nulls m1=100 and m2=101 <=119, G5 agreement 0.989 >=0.9763. Degenerate controls move as predicted: always_false gives fdr 0.000/power 0.000; always_true gives fdr 1.000/power 1.000; no placebo channel shows a signal.'
    },
    icm: {
      conclusion: 'pass',
      evidence: 'G5 is a genuinely separate implementation: cross decisions come from raw cross_p_values (own block-permutation seed +42424243); recomputed t-discoveries 5692 vs cross-discoveries 5666, matches 7912/8000 (agreement 0.989 = suite), and cross p-values for two worlds were regenerated from raw seeds with an independent block-permutation routine (exact match). Not lock-step: if it were, matches would be 8000. E4/E5 transforms live only at the matrix layer and never enter crossReferenceDecisions (design guard E-03).'
    },
    direction: {
      conclusion: 'pass',
      evidence: 'Correct engine E0 passes every gate (fdr 0.0495 <= 0.0595, power 0.9322 >=0.8, per-mech 0.9245/0.929/0.933); E1 fails on power (0.000), E2 on fdr (1.000), E3 on per-mechanism power (mech 2/3 rate 0.000, pooled 0.3195), E4 on fdr (0.076 > 0.0595, 33 discoveries over the line), E5 on fdr (0.098 > 0.0595). The family-budget direction is also right: measured whole-rule 9/200=0.045 < theoretical marginal 0.0582 < 0.10, i.e. dependence only reduces the rate; result.verdict=pass is consistent with all six gates and the whole-rule budget, and no direction-reversal alternative explains the data better than the correct-engine story.'
    }
  },
  open_questions: [
    'Should judge.mjs cross-check per_replica gate_pass booleans against the diagnostics already present (noise_discoveries/m1/m2/min_ks_p/g2_min_rate/g5_agreement)? That would close most of attack A-03 without storing replica p-values.',
    'Should judge.mjs compare design.engine_sha256 with sha256(engine bytes) and bind suite thresholds to design.gates instead of trusting suite.json?',
    'Should the dry run retain per-replica part files (or at least per-replica gate diagnostics for all six gates including E4 noise discoveries) so the 200-replica budget is independently reproducible?',
    'Should C-0004 and the T-0010..T-0012 cards be anchored (historian event) so that post-hoc encoding/goal_id repairs have a hash timestamp?',
    'Should the P0-0004 onepager state the measured E4 lucky-pass 3/200 alongside the analytic 0.9197% so the "<1%" red line is not read as empirical?',
    'Should design.created_at be generated by the engine/historian rather than typed, to avoid the 90 s post-freeze timestamp inconsistency (F-05)?'
  ],
  script_hash: scriptHash,
  result_hash: resultHash,
  notes: {
    hash_rule: 'script_hash = sha256(verbatim kills/recompute-K0004.mjs); result_hash = sha256(canonical(probes/P0-0004-raw.json)) (same convention as K-0003). recompute_hash = sha256(canonical(kills/recompute-K0004.json)).',
    recompute_hash: recomputeHash,
    recompute_artifact: 'kills/recompute-K0004.json',
    recompute_script: 'kills/recompute-K0004.mjs',
    sampled_replica_artifacts: ['kills/replica-47.json', 'kills/replica-61.json'],
    independence: 'Fresh context; no Experimenter output was accepted unverified. probes/P0-0004-engine.mjs judgment logic was NOT imported; only the design-stated RNG constants were re-used to regenerate data from seeds.',
    scope: 'All writes confined to kills/; no probes/ file was modified (probes files are untouched and byte hashes still match result.artifact_hashes).'
  }
};

fs.writeFileSync(path.join(HERE, 'K-0004.json'), JSON.stringify(kill, null, 2) + '\n', 'utf8');
console.log('wrote kills/K-0004.json');
console.log('verdict:', kill.verdict, 'findings:', kill.findings.length, 'attacks:', kill.attacks.length);
console.log('script_hash:', scriptHash);
console.log('result_hash:', resultHash);
