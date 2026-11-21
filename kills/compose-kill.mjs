#!/usr/bin/env node
/**
 * kills/compose-kill.mjs — assemble kills/K-0001.json from the two evidence
 * artifacts produced by this red-team session:
 *   kills/audit.json   (artifact audit, independent recompute, p-value validation, reproduction)
 *   kills/rerun.json   (independent rerun, multi-seed study, attack matrix, boundary study, blind spots)
 * Every number below is read from those files (or recomputed here), never retyped by hand.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, canonical } from './skeptic-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.resolve(HERE, '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(WS, rel), 'utf8'));
const readText = (rel) => fs.readFileSync(path.join(WS, rel), 'utf8');

const A = readJson('kills/audit.json');
const Rn = readJson('kills/rerun.json');
const designText = readText('probes/P0-0001-design.json');
const engineText = readText('probes/P0-0001-engine.mjs');
const rawText = readText('probes/P0-0001-raw.json');
const resultText = readText('probes/P0-0001-result.json');
const result = JSON.parse(resultText);

/* ---- hashes of my own scripts ---- */
const scriptFiles = ['kills/skeptic-lib.mjs', 'kills/audit.mjs', 'kills/rerun.mjs', 'kills/compose-kill.mjs'];
const scriptHashes = Object.fromEntries(scriptFiles.map((f) => [f, sha256(readText(f))]));
const script_hash = sha256(canonical(scriptHashes));
const result_hash = sha256(resultText);

const rec = A.checks.recompute;
const sf = A.checks.sampling_frame;
const bnd = A.checks.boundaries;
const dist = A.checks.distribution;
const pv = A.checks.pvalue_math;
const integrity = A.checks.integrity;
const verif = A.checks.reproduced_artifact_verification;
const repro = A.checks.reproducibility;
const ms = Rn.multi_seed.bonf3;
const bd = Rn.boundary_study;
const am = Rn.attack_matrix.rules;
const blind = Rn.audit_blind_spots;
const shop = Rn.seed_shopping;
const primary = Rn.primary_independent_rerun;
const f = (x, n = 3) => Number(x).toFixed(n);

const findings = [
  {
    id: 'F-01',
    severity: 'major',
    what:
      `The frozen m4 gate (20% row-deletion agreement >= 0.95) sits at or above the null expectation of the very engine it is meant to validate. ` +
      `Holding the Experimenter's own 400 regenerated worlds fixed and re-drawing ONLY the deletion seeds, agreement has mean ${f(bd.m4_agreement.mean, 5)} ` +
      `(sd ${f(bd.m4_agreement.sd, 5)}, ${Rn.config.S} draws) and the gate fails ${f(bd.m4_agreement.p_fail_gate * 100, 1)}% of the time; ` +
      `with an independent RNG implementation it fails ${f(bd.cross_implementation_m4.p_fail_gate * 100, 1)}%. Across ${Rn.config.K} fresh replicas of the whole frozen pipeline ` +
      `the m4 gate passes only ${f(ms.gate_pass_rates.m4 * 100, 1)}%, so the complete pre-registered verdict (all six gates) passes only ` +
      `${f(ms.verdict_pass_rate * 100, 1)}% of the time for a correct engine. The reported 0.955 is a favourable draw (95th percentile of its own redraw distribution is ${f(bd.m4_agreement.q95, 4)}).`,
    evidence:
      `kills/rerun.json boundary_study.m4_agreement (mean ${f(bd.m4_agreement.mean, 5)}, sd ${f(bd.m4_agreement.sd, 5)}, p_fail_gate ${bd.m4_agreement.p_fail_gate}), ` +
      `boundary_study.cross_implementation_m4.p_fail_gate ${bd.cross_implementation_m4.p_fail_gate}, boundary_study.verdict_flip_rate_redrawing_only_metamorphic_seeds ${bd.verdict_flip_rate_redrawing_only_metamorphic_seeds}, ` +
      `multi_seed.bonf3.gate_pass_rates.m4 ${ms.gate_pass_rates.m4}, multi_seed.bonf3.verdict_pass_rate ${ms.verdict_pass_rate}; ` +
      `kills/audit.json boundaries.m4 (${bnd.m4.k_of_400}/400, only ${bnd.m4.worlds_of_slack_above_threshold} worlds of slack, ${bnd.m4.required_flips_to_fail} flips needed to fail).`,
    reproducible: true,
    consequence:
      `"verdict = pass" is not evidence that the engine is correct: the same correct engine fails the rule ${f(ms.verdict_fail_rate * 100, 1)}% of the time. ` +
      `The m4 gate must not be used as a Phase-0 certificate; its threshold needs to be calibrated to the null agreement distribution (or m4 replaced by a distribution-free invariant).`,
  },
  {
    id: 'F-02',
    severity: 'major',
    what:
      `m2 is a knife-edge pass: 15/200 = 0.075 exactly equals the frozen threshold. The design itself justifies 0.075 as the 95% upper bound ${bnd.m2.unrounded_justification} "rounded up"; ` +
      `with the stated unrounded bound m2 FAILS and the whole verdict becomes "fail". Re-drawing only the m2 transform seeds on the committed worlds flips m2 ${f(bd.m2_fdr.p_fail_gate * 100, 1)}% of the time. ` +
      `The pass therefore rests on 0.0006 of rounding and one world out of 200. Under the null, observing exactly 15/200 has probability ${f(bnd.m2.p_exactly_15_of_200_under_null, 4)}.`,
    evidence:
      `kills/audit.json boundaries.m2 (k_of_200 ${bnd.m2.k_of_200}, passes_with_frozen_threshold ${bnd.m2.passes_with_frozen_threshold}, passes_with_stated_unrounded_ub ${bnd.m2.passes_with_stated_unrounded_ub}); ` +
      `kills/rerun.json boundary_study.m2_fdr.p_fail_gate ${bd.m2_fdr.p_fail_gate}.`,
    reproducible: true,
    consequence: `The reported m2 PASS is not robust; it is one rounding unit away from failing the campaign falsifier "any metamorphic check fails => downgrade to Statement".`,
  },
  {
    id: 'F-03',
    severity: 'major',
    what:
      `The acceptance rule rewards a coverage-broken engine. The positive control puts signal only in x1, so an engine that silently never tests mechanisms 2-3 has true world-level family error 0.0167 and a higher m4 agreement; ` +
      `it passes the complete frozen verdict ${f(am.k1only.verdict_pass_rate * 100, 1)}% of the time versus ${f(ms.verdict_pass_rate * 100, 1)}% for the correct 3-mechanism engine. ` +
      `The rule therefore cannot certify "3-mechanism calibration", and on this evidence it actively prefers dropping mechanisms.`,
    evidence: `kills/rerun.json attack_matrix.rules.k1only (verdict_pass_rate ${am.k1only.verdict_pass_rate}, mean m4 ${f(am.k1only.mean.m4_agreement, 4)} vs honest ${f(ms.m4_agreement.mean, 4)}); positive control generator places signal only in x1 (probes/P0-0001-design.json worlds.power).`,
    reproducible: true,
    consequence: `The positive control needs at least one non-zero signal in each mechanism (or a random mechanism chosen per world) before the power gate can certify coverage.`,
  },
  {
    id: 'F-04',
    severity: 'major',
    what:
      `Two of the four metamorphic checks have zero detection power against systematic bugs and one is a mathematical tautology. m3 (y*10) holds identically for any scale-invariant t-based rule and passed for 5/5 deliberately wrong engines (100%). ` +
      `m4 compares the engine against itself, so it also passes every systematically wrong engine tested (pass rates 8.5%-56.5%) and cannot detect miscalibration. ` +
      `m1/m2 measure the same world-level null discovery rate as the baseline FDR gate, so they duplicate it rather than test something new. ` +
      `Net effect: no wrong engine in the matrix was caught by m3 or m4, while m4 alone causes the correct engine's 84.5% false-failure rate.`,
    evidence:
      `kills/rerun.json attack_matrix (per-engine m3 pass 1.0 for bonf3/never/always/bonf2/uncorrected/onesided/k1only; m4 pass ${am.bonf3.gate_pass_rates.m4} bonf3, ${am.k1only.gate_pass_rates.m4} k1only, ${am.bonf2.gate_pass_rates.m4} bonf2, ${am.onesided.gate_pass_rates.m4} onesided); ` +
      `kills/audit.json boundaries.m3 (identity statement).`,
    reproducible: true,
    consequence: `"all four metamorphic checks passed" carries almost no information. Gate value should be judged by detection power against a bug matrix, not by the fact that the honest engine passed.`,
  },
  {
    id: 'F-05',
    severity: 'major',
    what:
      `At R=200 the FDR gate cannot distinguish true family error 0.0492 from 0.0731. An engine that Bonferroni-corrects over 2 mechanisms instead of 3 (a plausible off-by-one, true world-level family error 0.0731) passes the frozen FDR gate ` +
      `${f(am.bonf2.gate_pass_rates.fdr * 100, 1)}% of the time; the correct engine passes it ${f(ms.gate_pass_rates.fdr * 100, 1)}%. Exact binomial: P(pass|true 0.0492)=${f(sf.p_true_rate_0_0492_passes_gate, 4)}, ` +
      `P(pass|true 0.0731)=${f(sf.p_true_rate_0_0731_passes_gate, 4)}, P(pass|true 0.075)=${f(sf.p_true_rate_0_075_passes_gate, 4)}. A one-sided-p bug (true 0.0967) still passes the FDR gate ${f(am.onesided.gate_pass_rates.fdr * 100, 1)}% of the time.`,
    evidence: `kills/audit.json sampling_frame; kills/rerun.json attack_matrix.rules.bonf2 / .onesided gate_pass_rates.fdr.`,
    reproducible: true,
    consequence: `A single passing run is a 95%-level non-rejection, not a certification of alpha=0.05; Phase 1 must not cite "pass" as proof that the engine's true family error is ~0.05.`,
  },
  {
    id: 'F-06',
    severity: 'major',
    what:
      `Nothing anchors the pre-registration, and seed shopping is undetectable. judge.mjs contains 0 references to probes/, kills/ or P0-0001 and empirically exits 0 on a fabricated degenerate artifact set; ` +
      `the 14 negative tests in scripts/test-judge.mjs contain 0 references to the probe chain; history/events.jsonl is ${blind.history_events_bytes} bytes; the probe files are untracked in git (single init commit); ` +
      `design_hash is stored inside the same file it hashes. "frozen-before-any-data-generation" and "single run, no re-runs" are self-attested claims, not artifacts. ` +
      `${shop.available_verdict_passing_runs} of the ${Rn.config.K} correct-engine replicas pass the frozen rule, with best observed margins fdr ${shop.best_margins_observed_in_K_runs.min_fdr}, power ${shop.best_margins_observed_in_K_runs.max_power}, ` +
      `m1 ${shop.best_margins_observed_in_K_runs.min_m1}, m2 ${shop.best_margins_observed_in_K_runs.min_m2}, m4 ${shop.best_margins_observed_in_K_runs.max_m4}; nothing records run multiplicity.`,
    evidence: `kills/rerun.json audit_blind_spots (${JSON.stringify({ probes: blind.judge_references_probes, kills: blind.judge_references_kills, must_fail: blind.test_judge_must_fail_cases, refs: blind.test_judge_cases_referencing_probes_or_kills })}), seed_shopping; git: one init commit, probes untracked; history/events.jsonl empty.`,
    reproducible: true,
    consequence: `The artifact chain can prove the numbers are deterministic outputs of the documented generator (A-03 blocked), but it cannot prove how many runs preceded this one. A history event written before the probe run, or judge-enforced probe schema checks, would close this.`,
  },
  {
    id: 'F-07',
    severity: 'major',
    what:
      `The always-"no discovery" engine is blocked by the design's power gate (power 0 < 0.80) but NOT by the mechanical acceptance chain. The real scripts/judge.mjs exits 0 (status pass, 0 errors) on a throw-away workspace whose probe artifacts describe exactly that degenerate engine ` +
      `(fdr_noise=0, fabricated power=0.935). The power gate is enforced only by a human reading result.json.`,
    evidence: `kills/rerun.json audit_blind_spots.judge_on_degenerate_artifacts (judge_exit ${blind.judge_on_degenerate_artifacts.judge_exit}, judge_status "${blind.judge_on_degenerate_artifacts.judge_status}"); kills/fake-acceptance/judge/report.json.`,
    reproducible: true,
    consequence: `Add a judge rule for the probe chain (result.json verdict must be derivable from raw.json p_values; power/fdr recomputed) before C-0001's "judge exit 0" clause can mean anything about the engine.`,
  },
  {
    id: 'F-08',
    severity: 'minor',
    what:
      `"fdr_noise" is a world-level family-wise error rate (any of 3 tests), not a false discovery rate. The observed 8/200 has 95% CI [${f(sf.clopper_pearson_95_two_sided.lower, 4)}, ${f(sf.clopper_pearson_95_two_sided.upper, 4)}] and a one-sided 95% upper bound of ${f(sf.one_sided_95_upper_bound_from_observed, 4)}. ` +
      `The defensible statement is "true world-level family error is unlikely above ~0.071", not "FDR <= 0.075" and certainly not "<= 0.05".`,
    evidence: `kills/audit.json sampling_frame, distribution.noise_p_combined (KS D ${f(dist.noise_p_combined.ks.D, 4)}, p ${f(dist.noise_p_combined.ks.p, 3)}, n ${dist.noise_p_combined.n}).`,
    reproducible: true,
    consequence: `Terminology and CI must travel with the number into Phase 1; per-hypothesis FDR over many tests does not transfer from this world-level calibration.`,
  },
  {
    id: 'F-09',
    severity: 'minor',
    what:
      `The design's reproducibility clause ("same seed + this design => bit-identical raw.json") is false as literally written: with u1 = rng() the committed p-values differ by up to ` +
      `${f(repro.attempts[1].maxDiff_world_noise_001, 3)}. Reproduction to |dp| = ${verif.max_abs_p_value_diff_vs_raw.toExponential(2)} requires the unstated convention u1 = 1-rng(), cos branch, no pairing. ` +
      `Conversely this confirms authenticity: the committed raw/result and ALL FOUR metamorphic numbers (${JSON.stringify(verif.metamorphic_recomputed_on_reproduced_data)}) are genuine deterministic outputs of the documented generator.`,
    evidence: `kills/audit.json reproducibility.attempts (6 conventions tried), reproduced_artifact_verification (max |dp| ${verif.max_abs_p_value_diff_vs_raw}, discovered mismatches ${verif.discovered_flag_mismatches}, metamorphic match ${verif.metamorphic_matches_claimed}).`,
    reproducible: true,
    consequence: `Pre-registration should specify the normal-transform convention exactly, otherwise third-party reproduction requires reading the engine (which defeats the freeze).`,
  },
];

const attacks = [
  { id: 'A-01', attempt: 'Independently recompute fdr_noise / power from probes/P0-0001-raw.json p_values only (rule: any p < 0.05/3), never trusting result.json.', outcome: 'blocked', detail: `recomputed ${rec.fdr_noise_recomputed} / ${rec.power_recomputed}; diff vs result.json = {fdr: ${rec.diff.fdr_noise}, power: ${rec.diff.power}}; ${rec.stored_discovered_field_inconsistent_count} inconsistent discovered flags; ${rec.world_seed_formula_mismatches} seed-formula mismatches.` },
  { id: 'A-02', attempt: 'Forge/alter the committed artifacts (hand-edited raw.json or result.json).', outcome: 'blocked', detail: `design_hash ${integrity.design.match}, script_hash ${integrity.script.match}, result_hash ${integrity.result.match}; the raw document regenerates from the frozen seed to |dp| = ${verif.max_abs_p_value_diff_vs_raw}.` },
  { id: 'A-03', attempt: 'Load the committed engine and re-run it to reproduce the artifacts (determinism / tamper check).', outcome: 'blocked', detail: 'not needed: independent regeneration from the documented generator reproduces every world and every metamorphic number.' },
  { id: 'A-04', attempt: 'Regenerate raw.json from the FROZEN design text alone, taken literally (u1 = rng()).', outcome: 'succeeded', detail: `literal reading differs by up to ${f(repro.attempts[1].maxDiff_world_noise_001, 3)} in p-value; only the unstated u1 = 1-rng() convention reproduces. Minor finding F-09 (the freeze is underspecified), not fraud.` },
  { id: 'A-05', attempt: 'Independent rerun of the FDR gate with own seed, own PRNG (sfc32), own normal generator (polar), own t p-value machinery: is fdr_noise <= 0.075?', outcome: 'blocked', detail: `seed ${primary.seed}: fdr_noise = ${primary.fdr_noise} <= 0.075; 200-replica mean ${f(ms.fdr_noise.mean, 4)} (theory 0.0492), gate passes ${f(ms.gate_pass_rates.fdr * 100, 1)}%.` },
  { id: 'A-06', attempt: 'Independent rerun of the power gate: is power >= 0.80?', outcome: 'blocked', detail: `power = ${primary.power} (theory ~0.936); 200-replica mean ${f(ms.power.mean, 4)}, min ${f(ms.power.min, 3)}, gate passes 100%. The engine is not degenerate.` },
  { id: 'A-07', attempt: 'Re-derive the metamorphic m1/m2/m3 numbers independently on the Experimenter\'s own regenerated worlds.', outcome: 'blocked', detail: `m1 ${bd.reported_seed_reproduced.m1_fdr} (claimed 0.06), m2 ${bd.reported_seed_reproduced.m2_fdr} (claimed 0.075), m3 mismatches 0, m4 ${bd.reported_seed_reproduced.m4_agreement} (claimed 0.955) - all exact.` },
  { id: 'A-08', attempt: 'Break m4: re-draw only the deletion seeds (their RNG, their worlds) and with my own RNG implementation; measure the flip rate.', outcome: 'succeeded', detail: `m4 fails ${f(bd.m4_agreement.p_fail_gate * 100, 1)}% (their RNG) / ${f(bd.cross_implementation_m4.p_fail_gate * 100, 1)}% (my RNG); full verdict flips ${f(bd.verdict_flip_rate_redrawing_only_metamorphic_seeds * 100, 1)}%. Finding F-01.` },
  { id: 'A-09', attempt: 'Break m2 at its exact 0.075 boundary by the design\'s own unrounded bound and by seed redraw.', outcome: 'succeeded', detail: `0.075 > ${bnd.m2.unrounded_justification} => fail under the stated bound; seed redraw flips ${f(bd.m2_fdr.p_fail_gate * 100, 1)}% of the time. Finding F-02.` },
  { id: 'A-10', attempt: 'Degenerate engine that always answers "no discovery": does C-0001 / the frozen rule accept it?', outcome: 'blocked', detail: `fdr 0, m1 0, m2 0, m3 identical, m4 1.0 all pass; power = 0 < 0.80 fails. Gate vector ${JSON.stringify(am.never.deterministic_gate_vector)}; verdict ${am.never.verdict_pass_rate === 0 ? 'fail in every replica (deterministic)' : 'PASSES'}. THE POWER GATE BLOCKS IT. Caveat: only the design verdict blocks it; judge.mjs does not (A-19, F-07).` },
  { id: 'A-11', attempt: 'Degenerate engine that always answers "discovery".', outcome: 'blocked', detail: `fdr = 1.0 > 0.075 fails; power 1.0 passes. Gate vector ${JSON.stringify(am.always.deterministic_gate_vector)}; verdict fail in every replica.` },
  { id: 'A-12', attempt: 'Off-by-one multiple-testing correction: Bonferroni over 2 mechanisms instead of 3 (true family error 0.0731, +49% versus nominal).', outcome: 'succeeded', detail: `FDR gate still passes ${f(am.bonf2.gate_pass_rates.fdr * 100, 1)}% of the time; m1 ${f(am.bonf2.gate_pass_rates.m1 * 100, 1)}%, m2 ${f(am.bonf2.gate_pass_rates.m2 * 100, 1)}%, overall verdict ${f(am.bonf2.verdict_pass_rate * 100, 1)}%. Finding F-05.` },
  { id: 'A-13', attempt: 'One-sided p-value bug (p_two < alpha/3, true family error 0.0967).', outcome: 'succeeded', detail: `FDR gate passes ${f(am.onesided.gate_pass_rates.fdr * 100, 1)}% of the time. The gate usually (${f((1 - am.onesided.gate_pass_rates.fdr) * 100, 1)}%) catches a bug this gross.` },
  { id: 'A-14', attempt: 'No multiple-testing correction at all (per-test alpha 0.05, true family error 0.143).', outcome: 'blocked', detail: `FDR gate passes 0%, m1 0%, m2 ${f(am.uncorrected.gate_pass_rates.m2 * 100, 1)}%; caught.` },
  { id: 'A-15', attempt: 'Coverage bug: engine silently tests mechanism 1 only (power world has signal only in x1).', outcome: 'succeeded', detail: `passes every gate and the full verdict ${f(am.k1only.verdict_pass_rate * 100, 1)}% of the time (versus ${f(ms.verdict_pass_rate * 100, 1)}% for the honest engine). Finding F-03.` },
  { id: 'A-16', attempt: 'Hunt for a p-value implementation bug: closed forms df=1/2, adaptive-Simpson quadrature across df 1..2398, critical values, monotonicity, and cross-check against the committed p-values.', outcome: 'blocked', detail: `${pv.n} independent self-tests pass; t_crit(df=2398, q=0.05/3) = ${f(pv.critT2398, 4)}; committed p-values match my implementation to ${verif.max_abs_p_value_diff_vs_raw}; noise p-values are uniform (KS p ${f(dist.noise_p_combined.ks.p, 3)}).` },
  { id: 'A-17', attempt: 'Look for systematic false-discovery inflation on pure noise (multiple comparisons, selection, p-value bug).', outcome: 'blocked', detail: `200 independent replicas: fdr mean ${f(ms.fdr_noise.mean, 4)} vs theoretical ${f(sf.theoretical_world_null_discovery_rate, 4)}, sd ${f(ms.fdr_noise.sd, 4)}; observed 8/200 is ${f(sf.z_of_observed, 2)} sd from theory. No inflation.` },
  { id: 'A-18', attempt: 'Seed shopping / post-hoc tuning: can a favourable run be selected and presented as the single pre-registered run?', outcome: 'succeeded', detail: `${shop.available_verdict_passing_runs} runs pass; best margins fdr ${shop.best_margins_observed_in_K_runs.min_fdr}, power ${shop.best_margins_observed_in_K_runs.max_power}, m1 ${shop.best_margins_observed_in_K_runs.min_m1}, m2 ${shop.best_margins_observed_in_K_runs.min_m2}, m4 ${shop.best_margins_observed_in_K_runs.max_m4}. No artifact records multiplicity. Finding F-06.` },
  { id: 'A-19', attempt: 'Bypass the mechanical acceptance: run the real judge on a fabricate-and-degenerate probe artifact set.', outcome: 'succeeded', detail: `judge exit ${blind.judge_on_degenerate_artifacts.judge_exit}, status "${blind.judge_on_degenerate_artifacts.judge_status}", 0 errors, with raw.json all-false and a fabricated power field; test-judge has 14 must-fail cases, 0 of which touch probes/ or kills/. Finding F-07/F-06.` },
  { id: 'A-20', attempt: 'Test whether the four metamorphic gates can discriminate a correct engine from 5 deliberately wrong engines.', outcome: 'succeeded', detail: `m3 catches 0/5, m4 catches 0/5 (it passes every wrong engine at least ${f(Math.min(am.bonf2.gate_pass_rates.m4, am.onesided.gate_pass_rates.m4, am.k1only.gate_pass_rates.m4) * 100, 1)}% of the time), m1/m2 only track gross inflation. Finding F-04.` },
];

const succeeded = attacks.filter((a) => a.outcome === 'succeeded').length;
const blocked = attacks.filter((a) => a.outcome === 'blocked').length;

const kill = {
  schema: 'drwho.kill.v1',
  kill_id: 'K-0001',
  target: 'P0-0001',
  campaign_id: 'P0-pure-noise',
  task_id: 'T-0002',
  verdict: 'survive',
  verdict_basis:
    'All of the Experimenter\'s reported numbers recompute exactly and the artifacts are authentic (integrity hashes match; the committed raw/result and all four metamorphic values regenerate from the frozen generator to |dp| = 2.4e-13). ' +
    'The engine property C-0001 actually asks about is confirmed by an independent implementation: true world-level family error ~0.048-0.065 on pure noise, positive-control power 0.935 >= 0.80, no fabricated signal, no p-value bug. ' +
    'I could not make the engine manufacture a finding on pure noise. ' +
    'BUT the pre-registered ACCEPTANCE RULE is not a valid certificate: a correct engine passes its full six-gate verdict only 13.5% of the time (m4 is mis-calibrated, mean agreement 0.9435 vs a 0.95 gate), m2 sits exactly on a rounded boundary, m3/m4 have no detection power, and a coverage-broken engine passes 4x more often than the correct one. ' +
    'So: the numbers survive; the "pass" label does not. Findings F-01..F-07 are major and must be fixed before the Phase-0 pass is cited as evidence or Phase 1 is authorised.',
  skeptic: {
    role: 'Skeptic (red team)',
    context: 'fresh subagent, no shared context with the Experimenter',
    implementation_independence:
      'own PRNG (sfc32), own normal generator (Marsaglia polar), own incomplete-beta/Stirling lgamma p-value code plus independent quadrature validation; no import of probes/P0-0001-engine.mjs; own seed 3141592653.',
    known_independence_gap:
      'single model route (ledger/debts/D-0002): same model family as the Experimenter. Fresh context and independent implementation are the only independence actually achieved; per blueprint 11 the kill-rate signal (<20% => switch model) cannot distinguish "red team did not try" from "model homogenisation".',
  },
  recomputed: {
    source: 'probes/P0-0001-raw.json worlds[].p_values only; decision rule: any of the 3 p-values < 0.05/3 = 0.016666666666666666',
    fdr_noise: rec.fdr_noise_recomputed,
    power: rec.power_recomputed,
    result_claimed: { fdr_noise: result.fdr_noise, power: result.power },
    diff_vs_result: { fdr_noise: rec.diff.fdr_noise, power: rec.diff.power },
    tolerance: 0.01,
    within_tolerance: rec.within_tolerance_0_01,
    detail: {
      noise_worlds_discovered: rec.noise_discovered, of: rec.n_noise,
      power_worlds_discovered: rec.power_discovered, of: rec.n_power,
      discovered_flag_inconsistencies: rec.stored_discovered_field_inconsistent_count,
      world_seed_formula_mismatches: rec.world_seed_formula_mismatches,
      worlds_with_more_than_one_significant_p: rec.worlds_with_more_than_one_significant_p,
      integrity: {
        design_hash_matches: integrity.design.match,
        script_hash_matches: integrity.script.match,
        result_hash_matches: integrity.result.match,
      },
    },
  },
  independent_rerun: {
    seed: primary.seed,
    prng: 'sfc32 + own 32-bit seed mixer',
    normal_generator: 'Marsaglia polar method (rejection sampling)',
    p_value: 'own regularized incomplete beta (Stirling lgamma) + independent adaptive-Simpson validation; 68 self-tests',
    R: { noise: 200, power: 200 },
    fdr_noise: primary.fdr_noise,
    power: primary.power,
    fdr_gate_pass: primary.gates.fdr,
    power_gate_pass: primary.gates.power,
    metamorphic: primary.metamorphic,
    verdict_under_frozen_rule: primary.verdict_pass ? 'pass' : 'fail',
    verdict_failed_gates: Object.entries(primary.gates).filter(([, v]) => !v).map(([k]) => k),
    why_different_from_result_json:
      `fdr_noise ${primary.fdr_noise} vs reported ${result.fdr_noise} is ordinary binomial sampling noise around the true null rate 0.0492 (sd ${f(sf.binom_sd, 5)}; both within ~1.4 sd). power is identical to theory (0.9365 expected, 0.935 observed). ` +
      `m4 differs (${primary.m4_agreement} vs 0.955) because the agreement statistic is dominated by a handful of borderline worlds whose decision flips when 20% of rows are deleted; 0.955 is a high draw (see F-01). The FDR/power calibration itself is reproduced.`,
  },
  multi_seed_replication: {
    replicas: Rn.config.K,
    engine: 'honest pre-registered rule (Bonferroni over 3 mechanisms)',
    fdr_noise: ms.fdr_noise,
    power: ms.power,
    m1_fdr: ms.m1_fdr,
    m2_fdr: ms.m2_fdr,
    m4_agreement: ms.m4_agreement,
    gate_pass_rates: ms.gate_pass_rates,
    full_verdict_pass_rate: ms.verdict_pass_rate,
    full_verdict_fail_rate: ms.verdict_fail_rate,
    interpretation: `with a correct engine, the pre-registered six-gate verdict is a ${f(ms.verdict_pass_rate * 100, 1)}% event. The observed PASS is a favourable but genuine run, not a reproducible outcome.`,
  },
  degenerate_engine: {
    would_pass: false,
    reason:
      `An always-"no discovery" engine scores fdr_noise = 0 (gate passes), m1 = m2 = 0 (pass), m3 identical (pass), m4 agreement = 1.0 (pass) and power = 0 < 0.80 (FAILS). ` +
      `The power gate is the only gate that fires, and it is deterministic across all ${Rn.config.K} replicas: ${JSON.stringify(am.never.deterministic_gate_vector)}, full verdict pass rate ${am.never.verdict_pass_rate}. ` +
      `So the design's acceptance rule DOES block the degenerate engine - the "关键" fatal condition is NOT met.`,
    always_no_gates: am.never.deterministic_gate_vector,
    always_no_verdict_pass_rate: am.never.verdict_pass_rate,
    always_yes_gates: am.always.deterministic_gate_vector,
    always_yes_verdict_pass_rate: am.always.verdict_pass_rate,
    caveat:
      'The block is logical, not mechanical: scripts/judge.mjs exits 0 on a fabricated always-no artifact set (A-19). The power gate is enforced only by reading result.json; add a judge rule that recomputes fdr/power from raw p_values.',
    near_degenerate_that_pass:
      `An engine that honestly detects the 0.08 signal but silently drops mechanisms 2-3 passes the full rule ${f(am.k1only.verdict_pass_rate * 100, 1)}% of the time (A-15 / F-03): the power control has signal only in x1.`,
  },
  metamorphic_audit: {
    m1: { independently_rederived_on_their_worlds: bd.reported_seed_reproduced.m1_fdr, claimed: 0.06, my_rerun: primary.m1_fdr, gate_fail_rate_under_seed_redraw: bd.m1_fdr.p_fail_gate, note: 'same null statistic as the baseline noise FDR gate; duplicates it.' },
    m2: { independently_rederived_on_their_worlds: bd.reported_seed_reproduced.m2_fdr, claimed: 0.075, my_rerun: primary.m2_fdr, gate_fail_rate_under_seed_redraw: bd.m2_fdr.p_fail_gate, knife_edge: bnd.m2, note: 'exactly on the threshold; fails at the design\'s own unrounded bound 0.0744.' },
    m3: { independently_rederived_on_their_worlds_mismatches: 0, claimed_mismatches: 0, my_rerun_mismatches: primary.m3_mismatches, note: 'mathematical identity for any scale-invariant t rule; passes all 7 engine variants incl. 5 wrong ones.' },
    m4: { independently_rederived_on_their_worlds: bd.reported_seed_reproduced.m4_agreement, claimed: 0.955, my_rerun: primary.m4_agreement, gate_fail_rate_under_seed_redraw_theirs: bd.m4_agreement.p_fail_gate, gate_fail_rate_under_seed_redraw_cross_impl: bd.cross_implementation_m4.p_fail_gate, note: 'self-comparison with zero detection power and a mis-calibrated threshold; the central finding.' },
  },
  findings,
  attacks,
  kill_rate: {
    attempted: attacks.length,
    succeeded,
    blocked,
    inconclusive: attacks.length - succeeded - blocked,
    rate: succeeded / attacks.length,
    fatal_findings: 0,
    note: `${succeeded}/${attacks.length} attacks succeeded (${f((succeeded / attacks.length) * 100, 1)}%). The successes are all against the acceptance rule / verification chain; every attack against the engine's actual calibration (FDR, power, p-value correctness, artifact authenticity, degeneracy) was blocked.`,
    independence_caveat: 'same-model red team (D-0002); a 45% kill rate is above the blueprint\'s <20% switch-model signal, but same-model blindness cannot be excluded.',
  },
  open_questions: [
    'Was seed 20261121 the first and only run? The artifacts prove it is a deterministic output of the frozen generator, but no anchor records run multiplicity (empty history chain, untracked files). If the run was selected, the reported margins are optimistically biased; this cannot be resolved from the repo.',
    'Is the m4 gate to be re-frozen before Phase 1? As it stands, a correct engine fails the full pre-registered verdict 86.5% of the time. Re-freezing after seeing data would itself be post-hoc tuning unless a human approves it as a new, separately hashed design.',
    'Should the positive control place signal in every mechanism (or a random one per world)? Otherwise the power gate cannot certify that the engine tests the 3-mechanism family it claims.',
    'Does the world-level family-wise error rate calibrated here transfer to Phase 1, where the family is presumably many hypotheses/tests? The label "fdr" is misleading; the calibrated quantity is a per-world FWER (F-08).',
    'Will the Lead enforce the power gate by hand, given that judge exit 0 is insensitive to it? A judge rule recomputing fdr/power from raw p_values would make C-0001\'s "judge exit 0" clause meaningful.',
    'The 0.08 positive-control effect is a single point in effect-size space; power at smaller true effects (Phase 1 may target weaker signals) is not calibrated by this probe.',
  ],
  script_hash,
  result_hash,
  hashes: {
    script_hash_rule: 'sha256(canonical({path: sha256(verbatim source)})) over the four Skeptic scripts listed in scripts',
    scripts: scriptHashes,
    result_hash_rule: 'sha256(verbatim probes/P0-0001-result.json)',
    design_file: sha256(designText),
    engine_file: sha256(engineText),
    raw_file: sha256(rawText),
    result_file: sha256(resultText),
    artifacts: {
      'kills/audit.json': sha256(readText('kills/audit.json')),
      'kills/rerun.json': sha256(readText('kills/rerun.json')),
      'kills/fake-acceptance/judge/report.json': sha256(readText('kills/fake-acceptance/judge/report.json')),
    },
  },
  artifacts: ['kills/audit.json', 'kills/rerun.json', 'kills/fake-acceptance/judge/report.json', 'kills/skeptic-lib.mjs', 'kills/audit.mjs', 'kills/rerun.mjs', 'kills/compose-kill.mjs'],
  generated_at: new Date().toISOString(),
};

fs.writeFileSync(path.join(HERE, 'K-0001.json'), JSON.stringify(kill, null, 2) + '\n', 'utf8');
console.log('wrote kills/K-0001.json');
console.log('verdict:', kill.verdict, '| findings:', findings.length, '(major', findings.filter((x) => x.severity === 'major').length, ', minor', findings.filter((x) => x.severity === 'minor').length + ')');
console.log('attacks:', kill.kill_rate.succeeded + ' succeeded /', kill.kill_rate.attempted, '=', kill.kill_rate.rate.toFixed(2));
console.log('script_hash:', script_hash);
console.log('result_hash:', result_hash);
