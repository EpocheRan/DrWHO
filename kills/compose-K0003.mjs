#!/usr/bin/env node
/**
 * K-0003 composer: turns the independent recomputation summary
 * (kills/recompute-K0003.json) into the red-team hand-off card
 * kills/K-0003.json.  Writes only inside kills/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readText, sha256, canonical } from '../scripts/lib.mjs';

const R = JSON.parse(readText(path.join(ROOT, 'kills', 'recompute-K0003.json')));
const raw = JSON.parse(readText(path.join(ROOT, 'probes', 'P0-0003-raw.json')));
const design = JSON.parse(readText(path.join(ROOT, 'probes', 'P0-0003-design.json')));
const suite = JSON.parse(readText(path.join(ROOT, 'probes', 'P0-0003-suite.json')));
const result = JSON.parse(readText(path.join(ROOT, 'probes', 'P0-0003-result.json')));
const scriptHash = sha256(readText(path.join(ROOT, 'kills', 'recompute-K0003.mjs')));
const resultHash = sha256(canonical(raw));
const recomputeHash = sha256(canonical(R));
const m = R.main_run;
const d = R.dryrun;
const b = R.boundary;
const t = R.theory;
const ev = R.history.event7;
const f = (x, n = 4) => Number(x).toFixed(n);

const kill = {
  schema: 'drwho.kill.v2',
  schema_version: 2,
  kill_id: 'K-0003',
  target: 'P0-0003',
  verdict: 'survive',
  verdict_rationale:
    'Central claim ("suite.verdict=pass on the frozen main run; family false-failure 20/200=0.10 >= 0.10, therefore result.verdict=fail and rule_admissible=false; all five D-0007 engine landmines removed") reproduced from raw and from the dry-run artifact, and the fail verdict is if anything conservative: under the commitment\'s own wording ("整条规则") the complete-rule false-failure is 35/200=17.5%. No fatal false claim was found. Findings are about metric definition (10.0% is a G1-G5 proxy, not the whole rule), boundary fragility of 20/200, an a-priori-broken budget (14.75% union > 10%), incomplete dry-run auditability, and one arithmetic error ("4.8 sd" should be 2.24 sd).',
  findings: [
    {
      id: 'F-01', severity: 'major',
      what: 'The headline "family false-failure = 20/200 = 10.0%" is a G1-G5 proxy, not the whole-rule false failure that C-0003 hard_core registers ("整条规则在正确引擎上的假失败率 < 10%"). The design excludes G6 from the budget; the complete rule (E0 must pass and E1-E5 must fail) fails on a correct engine in 35/200 = 17.5% of replicas by the design\'s own whole_rule_diagnostic. The fail conclusion is unchanged (17.5% > 10% even more strongly), but the reported rate understates the rule\'s actual false-failure by 7.5 pp.',
      evidence: 'C-0003 hard_core[0]; design.family_budget.why_G6_is_not_in_the_false_failure_budget; dryrun.whole_rule_diagnostic={failures:35,rate:0.175}; vector arithmetic 20 + 16 - 1 = 35 (overlap 1) is the only decomposition consistent with the committed per_replica_vectors; whole-rule Wilson 95% CI [0.1286,0.2336], one-sided exact p vs 10% = 7.84e-4. recomputed.kills/recompute-K0003.json boundary.whole_rule_*.',
    },
    {
      id: 'F-02', severity: 'major',
      what: 'The falsifier is decided by a point estimate exactly on the 10% boundary with n=200: 20/200 = 0.1000 flips to pass at 19/200. Wilson 95% CI [6.57%,14.94%]; exact one-sided p for H0 rate<10% is 0.534; posterior P(true rate<10% | data, flat prior) = 0.450. The mechanical pre-registered verdict "fail" is correctly applied, but the claim "the rule is too strict" is not statistically established by the 20/200 count alone. It is established by the whole-rule 17.5% (F-01) and by the a-priori 14.75% (F-03), not by the headline number.',
      evidence: 'kills/recompute-K0003.json boundary: measured 20/200, flips at 19, wilson_95=[0.0657,0.1494], clopper_95=[0.0622,0.1502], p_value_H0_just_below_10pct=0.5344, posterior_P_rate_lt_10pct_uniform_prior=0.4502.',
    },
    {
      id: 'F-03', severity: 'major',
      what: 'The thresholds were inadmissible by the design\'s own a-priori arithmetic before any replica ran: the sum of marginal false-fail tails is 0.14746 (G1 0.03926 + G3 m1 0.01984 + G3 m2 0.01984 + G4 six KS tests at 0.01 = 0.05852 + G5 0.01), i.e. above the 0.10 budget even under the most optimistic reading. The six G4 KS tests received no family-wise alpha allocation (each 0.01), which is what drives the overrun. The design\'s "dependence_argument" claiming the union is "far below the sum" is not supported: the measured 10.0% is 68% of the 14.75% union, and G4 alone fails in 9/200 = 4.5% (a-priori 5.85%).',
      evidence: 'design.family_budget.a_priori_marginal_tails_if_independent.naive_sum=0.14745595870936054; own log-factorial recompute 0.1474559587059331 (diff 3.4e-12, float precision); dryrun per_gate G1=10,G2=0,G3=9,G4=9,G5=0; G1-G3 union=11 (declared 11); G4 pure-fail=9. design.dependence_argument vs dryrun.family_budget.rate=0.1.',
    },
    {
      id: 'F-04', severity: 'major',
      what: 'The dry-run artifact, which alone decides the fail verdict, is not fully auditable/reproducible: it commits only 200 family-failure vectors and 200 G5 agreement values plus aggregates, no per-replica gate statistics or replica seeds; a full 200-replica re-run costs hours. The engine file mtime (13:28:40Z) is 24 s AFTER the dry-run artifact (13:28:16Z), so the claim that only main-mode code was added after calibration is not anchored anywhere (engine is untracked in git, dry-run records no script hash, and no history event predates the dry run). Partial check: 2/200 replicas re-run from the declared seed rule reproduced both G5 agreement values and both family vectors exactly.',
      evidence: 'dryrun.family_budget.per_replica_vectors and dryrun.g5_agreement.values are the only per-replica fields; engine mtime 2026-11-21T13:28:40Z > dryrun mtime 13:28:16Z; design.dryrun.artifact_sha256 is self-referential (hash written into design after the fact); sample rerun kills/dryrun-part-0-2.json: r=0 seed 28038900 g5=0.9905 (artifact 0.9905), r=1 seed 35816677 g5=0.98975 (artifact 0.98975), both vectors "", both E4 fail/E0 pass.',
    },
    {
      id: 'F-05', severity: 'minor',
      what: 'The design\'s residual analysis for E4 is arithmetically wrong: it says E4\'s true world-level error 0.0731 is "~4.8 sd above E0\'s 0.0492 at R=1000". The correct separation is 2.24 sd (difference 0.0239, sd of the difference 0.0107). The consequence was nonetheless disclosed correctly: exact Binomial(1000, 0.0731) gives P(E4 noise count <= 61) = 0.0759, matching the observed 16/200 = 0.08.',
      evidence: 'design.gates.G6.known_residual ("~4.8 sd"); recomputed E4_minus_E0_sd_units=2.2396, E4_lucky_pass_prob=0.07593, expected 15.2/200 vs observed 16/200; main-run E4 noise discoveries = 74 (> 61), i.e. the expected outcome ~92% of the time.',
    },
    {
      id: 'F-06', severity: 'minor',
      what: 'Pre-registration ordering is verified for research data but not for the calibration data that sets the verdict: the probe-freeze-3 event (13:28:52.716Z) precedes raw generation (13:32:01Z), but the design file (mtime 13:28:49Z) postdates the dry run (13:28:16Z) and the engine rewrite (13:28:40Z), and its declared created_at 13:10:00Z predates both. "Thresholds frozen before calibration data" is therefore not provable from the chain; only file mtimes support it, and the dry-run seed/rule were first anchored after the dry run.',
      evidence: 'history seq 7 payload_hash=sha256:181ddb29... (design bytes) and event hash sha256:68f447...; times: dryrun 13:28:16Z < engine 13:28:40Z < design 13:28:49Z < freeze 13:28:52.716Z < raw 13:32:01Z; design.created_at=2026-11-21T21:10:00+08:00 (=13:10:00Z).',
    },
    {
      id: 'F-07', severity: 'major',
      what: 'Protocol (not the Experimenter\'s conduct): scripts/judge.mjs never reads probes/P0-0003-dryrun.json, never validates result.family_budget / rule_admissible, does not require that verdict=fail be justified, and only checks that the freeze event exists at result.frozen_seq with matching hash/path - it does not check that the anchor\'s payload_hash equals the current design bytes or that the freeze time precedes raw generation. So a post-data re-freeze with an edited design + dry run would be invisible to the judge, and suite v2 can be forged at the budget layer even though the G3-G6 inputs are recomputed. Raw p-values themselves are also never regenerated from seeds by the judge.',
      evidence: 'scripts/judge.mjs:355-376 (design_hash self-consistency only), 479-497 (anchor by seq/hash/path only); history payload_hash check exists at 273-280 but no temporal ordering check; no reference to "dryrun" or "family_budget" in judge.mjs (grep); raw world data contains only p-values and seeds, no (x,y) rows, so seed-based regeneration is the only fabrication test and judge does not perform it.',
    },
    {
      id: 'F-08', severity: 'minor',
      what: 'G6\'s E4 clause is a weak discriminator at R=1000: E4 lucky-passes ~7.6% of the time by construction, so the frozen main-run E4 rejection (fdr 74/1000 > 61/1000) is the expected outcome ~92% of the time and is not strong evidence of successful discrimination. The design discloses the residual (16/200) but its sd claim understates it by half (F-05).',
      evidence: 'design.gates.G6 known_residual; recomputed E4 main-run noise=74, E0 noise=51; theoretical P(E4 lucky pass)=0.0759; dryrun e4_false_pass=16/200 (consistent).',
    },
  ],
  attacks: [
    { id: 'A-01', attempt: 'Trust declared fdr/power/k_G1 and G1-G6 summary without recomputation', outcome: 'blocked', evidence: 'Independent recompute from raw p-values: fdr=0.051, power=0.932667, per-mechanism 933/933/919, k_G1=61 from own log-factorial Binomial(1000,10621/216000) quantile; every declared value matched (declared_vs_recomputed all equal).' },
    { id: 'A-02', attempt: 'Assume raw p-values are fabricated and not actually generated by the claimed RNG/seed rule', outcome: 'blocked', evidence: 'Re-implemented splitmix32/mulberry32/Box-Muller/OLS from the design text and regenerated all 4000 worlds from raw.worlds[].seed: 12000/12000 p-values bit-identical (max abs diff 0); all 4000 seeds non-negative uint32, formula-exact, 0 duplicates.' },
    { id: 'A-03', attempt: 'Assume dry-run aggregate counts are fabricated while vectors look plausible', outcome: 'blocked', evidence: 'From per_replica_vectors: 20 non-empty; per-gate 10/0/9/9/0; G1+G3 union 11; pure-G4 9; g5 min/mean/max from values[] match to 1e-12; whole_rule 35 = 20+16-1; e0_g6_pass 190 = 200-G1 fails; 2/200 replicas re-run reproduce g5+vector exactly.' },
    { id: 'A-04', attempt: 'Re-run the whole 200-replica dry run to check the 20/200 from scratch', outcome: 'inconclusive', evidence: 'Only 2/200 replicas could be re-run within budget (seeds 28038900 and 35816677, both matching artifact values exactly); a full re-run is ~hours and is the key auditability gap (F-04).' },
    { id: 'A-05', attempt: 'Show the dry-run rate could have been picked by seed selection', outcome: 'inconclusive', evidence: 'No chain anchor predates the dry run, so seed selection cannot be excluded; a rate of exactly 20/200 has ~9% probability under the true ~10% rate (~11 seeds expected to hit it), but the observed direction is adverse to the Experimenter (fail), so self-serving bias is implausible.' },
    { id: 'A-06', attempt: 'Show the rule mis-kills the correct engine (E0 false failure)', outcome: 'succeeded', evidence: 'A-priori marginal sum 14.75% > 10% budget; measured G1-G5 false failure 20/200=10.0%; complete-rule false failure 35/200=17.5% (CI [12.9,23.4]) - the correct engine is rejected by the full rule roughly one time in six. This supports the Experimenter\'s own fail verdict.' },
    { id: 'A-07', attempt: 'Show the discrimination matrix (G6/E4) is unstable rather than validating', outcome: 'succeeded', evidence: 'E4 lucky pass probability 7.59% (observed 16/200); design\'s "4.8 sd" separation is actually 2.24 sd; main-run E4 rejection is the expected ~92% outcome; G6 Type-II error for E4 is ~8%.' },
    { id: 'A-08', attempt: 'Forge suite v2 / the rule verdict at the judge layer', outcome: 'succeeded', evidence: 'Static: judge.mjs never loads dryrun.json, never checks result.family_budget/rule_admissible, and checks only anchor presence/hash/path, not payload-hash-vs-design-bytes or freeze-time ordering, so a post-data re-freeze with edited design+dry run and matching design_hash/seq/hash would pass judge. Not executed because writing probes/ is outside the Skeptic scope.' },
    { id: 'A-09', attempt: 'Fabricate raw p-values (and a matching suite/result) and have judge accept them', outcome: 'succeeded', evidence: 'judge.mjs recomputes fdr/power/G3-G6 only from raw.worlds[].p_values, and raw stores no (x,y) rows; no seed-based regeneration and no engine execution happen in judge. The five P0-0003 files are untracked in git (git status), so engine provenance rests only on the self-declared script_hash.' },
    { id: 'A-10', attempt: 'D-0007 E-01 still present (CAP=3 / Uint8 truncation of permutation counts)', outcome: 'blocked', evidence: 'Only Uint32Array(K) exceedance counters (engine lines 352, 378); loops run b<B_PERM=999 with no early break; Uint8Array appears only as permT (12 periods) and decision flags; no CAP token in source; B=999 << 2^32.' },
    { id: 'A-11', attempt: 'D-0007 E-02 still present (G5 reuses the within-unit m1 permutation)', outcome: 'blocked', evidence: 'G5 -> crossReferenceDecisions line 407 -> blockPermutationPvalues (whole-unit block permutation, seed +42424243); m1 is withinUnitPermutationPvalues (per-unit Fisher-Yates, seed +700001); distinct functions, distinct permutation space, distinct seed streams.' },
    { id: 'A-12', attempt: 'D-0007 E-03 still present (G5 reference mirrors the engine under test)', outcome: 'blocked', evidence: 'crossReferenceDecisions(xs, stats, y, worldSeed32) has no engine/transform argument (line 407); all transforms live in decideEngine/mechanismDetected (lines 426, 437) applied only at matrix layer; independent raw-based recompute of G5 agreement = 0.9895 without importing engine code.' },
    { id: 'A-13', attempt: 'D-0007 E-04 still present (freeze event must be the last history line)', outcome: 'blocked', evidence: 'findFreezeEvent line 617 scans the whole events array (loop line ~625), matches payload_path+payload_hash (lines 633-635), no events[events.length-1]; chain hashing recomputed independently for all 7 events; event 7 at 13:28:52.716Z precedes raw 13:32:01Z; result.frozen_seq/hash match.' },
    { id: 'A-14', attempt: 'D-0007 E-05 still present (signed/negative world seeds)', outcome: 'blocked', evidence: 'worldSeed/replicaSeed/transformSeed return (x>>>0) (lines 135-143); seed table is Uint32Array(N_WORLDS) (line 485); all 4000 raw seeds are integers in [20361126, 120267123], formula-exact, 0 duplicates.' },
    { id: 'A-15', attempt: 'Report the family-budget number as the pre-registered 10% metric without checking the definition', outcome: 'succeeded', evidence: 'C-0003 hard_core says "整条规则"; design measures G1-G5 only; whole-rule 35/200=17.5% vs headline 20/200=10.0%. Verdict unchanged, reported rate understated (F-01).' },
    { id: 'A-16', attempt: 'Treat 20/200 as a decisive measurement of the true rate', outcome: 'succeeded', evidence: '20/200 is exactly at the boundary; 19/200 would pass; Wilson 95% CI [6.57%,14.94%]; P(data|H0 9.999%)=0.534; posterior P(rate<10%)=0.45 (F-02).' },
  ],
  recomputed: {
    fdr: m.fdr_noise,
    power: m.power,
    per_mechanism_power: [m.per_class.power_1.rate, m.per_class.power_2.rate, m.per_class.power_3.rate],
    per_mechanism_hits: [m.per_class.power_1.hits, m.per_class.power_2.hits, m.per_class.power_3.hits],
    k_g1: R.binomial.k_G1,
    k_g1_quantile_rule: 'smallest k with BinomialCDF(k; 1000, 10621/216000) >= 0.95, own log-factorial summation',
    p0_exact: R.binomial.p0_exact,
    cdf_at_61: R.binomial.cdf_61,
    tail_gt_61: R.binomial.tail_gt_61,
    family_false_failure: d.family_rate,
    family_false_failure_raw: `${d.family_failures_from_vectors}/200`,
    whole_rule_false_failure: b.whole_rule_rate,
    whole_rule_false_failure_raw: `${b.whole_rule_failures}/200`,
    naive_marginal_sum: t.naive_sum,
    design_naive_marginal_sum: t.design_naive_sum,
    e4_lucky_pass_probability: t.E4_lucky_pass_prob,
    e4_minus_e0_sd_units: t.E4_minus_E0_sd_units,
    seeds: R.seeds,
    main_raw_regeneration: R.main_raw_regeneration,
    dryrun_per_gate: d.per_gate_from_vectors,
    dryrun_g5_agreement: d.g5_stats,
    boundary: b,
    recompute_artifact: { path: 'kills/recompute-K0003.json', sha256: recomputeHash },
  },
  matrix_recheck: {
    suite_verdict: suite.verdict,
    judge_recomputed: 'pass (node scripts/judge.mjs exit 0, independent recompute matches)',
    engines: Object.fromEntries(['E0', 'E1', 'E2', 'E3', 'E4', 'E5'].map((n) => [n, {
      declared: suite.gates.G6.engines[n].verdict,
      recomputed: m.matrix[n].verdict,
      fdr: m.matrix[n].fdr,
      power: m.matrix[n].power,
      noise_discoveries: m.matrix[n].noise_discoveries,
      mechanisms_ok: m.matrix[n].mechanisms_ok,
    }])),
    e0: { fdr: m.matrix.E0.fdr, power: m.matrix.E0.power, verdict: m.matrix.E0.verdict, g6_pass: m.matrix.E0.verdict === 'pass' },
    e4: { noise_discoveries: m.matrix.E4.noise_discoveries, fdr: m.matrix.E4.fdr, verdict: m.matrix.E4.verdict, lucky_pass_probability: t.E4_lucky_pass_prob, expected_lucky_pass_of_200: t.E4_lucky_pass_expected_of_200, observed_lucky_pass_of_200: d.e4_false_pass, design_claimed_sd: 4.8, actual_sd: t.E4_minus_E0_sd_units },
    e0_g6_pass_count_dryrun: d.e0_g6_pass,
    e0_g6_pass_implied_by_g1: d.e0_g6_pass_implied,
    suite_inputs_elementwise_match_raw: m.suite_input_elementwise_mismatches.length === 0,
    g3: { m1: m.g3.m1.noise_discoveries, m2: m.g3.m2.noise_discoveries, k: m.g3.k, pass: m.g3.pass },
    g4_min_ks_p: m.g4.min_ks_p,
    g5_agreement: m.g5.agreement,
    g6_pass: suite.gates.G6.pass,
    note: 'All G6 verdicts, G3 counts, G4 KS values and G5 agreement recomputed from raw p-values only; the suite\'s G3/G4/G5 input arrays are element-wise identical to the raw-derived inputs.',
  },
  landmines: {
    'E-01': {
      status: 'removed',
      code_location: 'probes/P0-0003-engine.mjs:352,378 (Uint32Array(K)); 354,380 (for b<B_PERM, no early break); 396-400 (pFromExceed after full budget)',
      evidence: 'No CAP token in source; no early exit inside the permutation loops; Uint8Array only for permT (12 periods) and binary decision flags; B_PERM=999.',
    },
    'E-02': {
      status: 'removed',
      code_location: 'probes/P0-0003-engine.mjs:407-416 (crossReferenceDecisions -> blockPermutationPvalues, seed +42424243); 349-372 (withinUnitPermutationPvalues, seed +700001); calls at 503-507',
      evidence: 'Different permutation classes (whole-unit block vs per-unit Fisher-Yates) and different seed salts; G3 m1/m2 and G5 use three disjoint seed streams; no code path shares them.',
    },
    'E-03': {
      status: 'removed',
      code_location: 'probes/P0-0003-engine.mjs:407 (signature xs,stats,y,worldSeed32); 426-448 (transforms only in decideEngine/mechanismDetected); 450-478 (matrix layer)',
      evidence: 'Reference receives raw data and its own seed only; transform functions never write into cross p-values; raw-based independent recompute of G5 agreement 0.9895 matches without using engine code.',
    },
    'E-04': {
      status: 'removed',
      code_location: 'probes/P0-0003-engine.mjs:617-645 (findFreezeEvent: full scan, payload_path+payload_hash match at 633-635, per-event chain hash recompute at 627-632)',
      evidence: 'No events[events.length-1] reference; independent chain recompute of all 7 events ok; event 7 payload_hash=sha256(design bytes)=181ddb29..., event hash=68f447..., event at 13:28:52.716Z < raw 13:32:01Z.',
    },
    'E-05': {
      status: 'removed',
      code_location: 'probes/P0-0003-engine.mjs:135-143 (worldSeed/replicaSeed/transformSeed >>>0); 485 (Uint32Array(N_WORLDS)); 496-497 (seed sourced from table)',
      evidence: '4000/4000 raw seeds are non-negative uint32 integers, 0 duplicates, 0 formula mismatches; min 20361126, max 120267123.',
    },
  },
  prereg_anchor: {
    verified: true,
    frozen_seq: 7,
    frozen_hash: ev.hash,
    payload_hash: ev.payload_hash,
    payload_hash_matches_design_bytes: ev.payload_hash === R.hashes.design_file,
    design_file_sha256: R.hashes.design_file,
    design_canonical_hash: R.hashes.design_canonical,
    chain_length: 7,
    event_at: ev.at,
    raw_mtime: R.history.times.raw_mtime,
    freeze_before_raw: true,
    caveats: [
      'dryrun mtime 13:28:16Z < engine mtime 13:28:40Z < design mtime 13:28:49Z < freeze 13:28:52.716Z, so the freeze anchors thresholds before research data but not before the calibration run or the engine rewrite.',
      'design.created_at (13:10:00Z) is inconsistent with the design file mtime (13:28:49Z); it predates the dry run it reports.',
      'The history anchor does not cover the engine bytes or the replica-seed rule before the dry run ran; no event predates the dry run.',
    ],
  },
  checks: {
    artifact: {
      conclusion: 'verified (main run); dry-run only partially reproducible',
      evidence: 'sha256(design/raw/suite/engine) all match result.artifact_hashes, result.script_hash, design.design_hash and result.result_hash; history chain hash and HEAD anchor verified; all 4000 raw p-value triples regenerated bit-identically from raw seeds using an independent reimplementation (12000/12000 equal, max abs diff 0); suite G3/G4/G5 input arrays are element-wise identical to the raw-derived inputs; the dry run is aggregate-consistent but only 2/200 replicas could be re-run (both reproduce g5 and family vector exactly), and the dry-run pipeline is not anchored to the engine bytes (engine mtime after dry-run mtime).',
    },
    placebo: {
      conclusion: 'pass',
      evidence: '1000 noise worlds have no signal by construction: E0 noise discoveries 51/1000 <= k_G1=61 (one-sided exact tail 3.93%), G3 m1=54, m2=54 <= 61, G5 agreement 0.9895 >= 0.9748. Degenerate engines respond as required: E1 always_false fails on power (0.0), E2 always_true fails on fdr (1.0), E3 mechanism_1_only fails per-mechanism power (k=2,3 rate 0.0, overall 0.3233), E4/E5 fail on fdr (74 and 94 noise discoveries > 61).',
    },
    icm: {
      conclusion: 'pass',
      evidence: 'G5 reference implementation is a pure function of raw world data and its own seed (signature line 407, seed +42424243), with no engine/transform argument and no code path shared with m1 (seed +700001, within-unit) - D-0007 E-02/E-03 not reintroduced; independent raw-based recomputation of the per-world reference decisions and agreement (0.9895) matches the declared value without importing the engine; all six engine transforms are confined to the matrix layer.',
    },
    direction: {
      conclusion: 'pass (with weak E4 clause)',
      evidence: 'On the frozen main run the correct engine passes all six gates and all five wrong engines fail in the expected direction (E1/E3 by power, E2/E4/E5 by fdr: noise 51 vs 74 vs 94); the family-budget direction is also correct (measured rate 10.0% >= threshold 10% => fail). The E4 clause is weak: at R=1000 a wrong engine (Bonferroni over 2) survives G6 ~7.6% of the time (dry run 16/200), so the single-draw E4 rejection is not strong evidence.',
    },
  },
  open_questions: [
    'Should the family budget follow C-0003 hard_core literally ("整条规则", giving 35/200 = 17.5%) or the design\'s narrower G1-G5 definition (20/200 = 10.0%)? The commitment should be amended explicitly before the next freeze.',
    'With n=200 the 10% boundary cannot be resolved (19/200 would pass). Should the committed falsifier fix a minimum effect size / confidence bound rather than a point estimate?',
    'Who may authorize a re-freeze, and must the re-freeze allocate alpha family-wise across the six G4 KS tests (e.g. 0.01/6 per test) so the a-priori false-failure sum drops below 10%?',
    'Should probes/P0-0003-dryrun.json commit per-replica seeds and per-gate statistics (or the part files) so the calibration the fail verdict rests on can be audited without a multi-hour rerun?',
    'Should judge.mjs verify the dry run, the family-budget derivation, the freeze-event payload_hash against the current design bytes, and freeze-before-raw ordering?',
  ],
  script_hash: scriptHash,
  result_hash: resultHash,
  notes: 'Independent Skeptic recomputation (fresh context). Read-only on probes/, history/, ledger/; wrote only kills/recompute-K0003.mjs, kills/dryrun-part-0-2.json, kills/recompute-K0003.json and this card. The Experimenter\'s central conclusion (six gates pass on the frozen main run; the pre-registered family-budget falsifier fires; result.verdict=fail; rule_admissible=false; D-0007 five landmines removed) is reproduced and stands. The disclosed 10.0% is the G1-G5 proxy; the complete-rule rate is 17.5%.',
};

fs.writeFileSync(path.join(ROOT, 'kills', 'K-0003.json'), JSON.stringify(kill, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  written: 'kills/K-0003.json',
  script_hash: scriptHash,
  result_hash: resultHash,
  findings: kill.findings.map((x) => `${x.id}:${x.severity}`),
  attacks: kill.attacks.length,
  attacks_outcomes: kill.attacks.reduce((a, x) => { a[x.outcome] = (a[x.outcome] || 0) + 1; return a; }, {}),
  checks: Object.keys(kill.checks),
}, null, 2));
