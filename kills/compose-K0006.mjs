#!/usr/bin/env node
/*
 * Compose kills/K-0006.json from the two independent artifacts
 * (recompute-K0006.json + omission-K0006.json) and the protocol/CT.gov
 * snapshots under kills/. Writes only kills/K-0006.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const sha256 = (b) => 'sha256:' + crypto.createHash('sha256').update(b).digest('hex');
const read = (p) => fs.readFileSync(path.join(ROOT, p));
const readJson = (p) => JSON.parse(read(p).toString('utf8'));

const rc = readJson('kills/recompute-K0006.json');
const om = readJson('kills/omission-K0006.json');

const scriptHash = sha256(read('kills/recompute-K0006.mjs'));
const resultHash = sha256(read('kills/recompute-K0006.json'));
const omissionScriptHash = sha256(read('kills/omission-K0006.mjs'));
const omissionResultHash = sha256(read('kills/omission-K0006.json'));

const omFind = (nct, event) => om.studies.find((s) => s.nct === nct && s.event.toLowerCase() === event.toLowerCase());
const n51167n = omFind('NCT02351167', 'nausea');
const n51167i = omFind('NCT02351167', 'indigestion');
const n392379 = omFind('NCT00392379', 'reflux');
const n506908n = omFind('NCT01506908', 'nausea');
const n506908d = omFind('NCT01506908', 'dyspepsia');
const n332644lp = omFind('NCT00332644', 'heartburn'); // lozenge vs patch
const n332644np = omFind('NCT00332644', 'nausea');    // lozenge vs patch (first nausea entry)
const n332644pp = om.studies.find((s) => s.nct === 'NCT00332644' && s.event.toLowerCase() === 'nausea' && /Patch/.test(s.exposed_arm) && /Placebo/.test(s.control_arm));

const perClaim = {};
for (const [id, c] of Object.entries(rc.claims)) {
  perClaim[id] = {
    study: c.study,
    a: c.counts.a, b: c.counts.b, c: c.counts.c, d: c.counts.d,
    rr: c.mine.rr.estimate,
    rr_ci95: c.mine.rr.ci95,
    or: c.mine.or.estimate,
    or_ci95: c.mine.or.ci95,
    rd: c.mine.rd.estimate,
    rd_ci95: c.mine.rd.ci95,
    fisher_p_two_sided: c.mine.fisher.p_two_sided,
    reference_matches: c.field_pass,
    max_unit_relative_error: Math.max(...c.field_checks.filter((x) => x.limit === 1e-9).map((x) => x.diff)),
    max_fisher_p_absolute_error: Math.max(...c.field_checks.filter((x) => x.limit === 1e-12).map((x) => x.diff)),
    text_span_verbatim: c.text_span_check.pass,
    declared_script_hash_match: c.declared_hash_check.script_pass,
    declared_result_hash_match: c.declared_hash_check.result_pass
  };
}

const K = {
  schema: 'drwho.kill.v3',
  schema_version: 3,
  kill_id: 'K-0006',
  target: 'P1-nicotine-gastric-2',
  campaign_id: 'P1-nicotine-gastric-2',
  task_id: 'T-0031',
  generated_at: new Date().toISOString(),
  verdict: 'kill',
  verdict_rationale:
    'The P1-2 evidence base is killed as a CLOSED quantitative settlement, not because any arithmetic is wrong: all 8 verified 2x2s (CL-0009..CL-0016) reproduce exactly under an independent implementation (max relative error 0, max Fisher p absolute difference 1.11e-16, 8/8 text_spans verbatim, 8/8 declared script/result hashes correct). It is killed because the fifth (new) check fails: a blind TOOL-0002 audit found four first-hand N>=200 studies that the builders never collected, and one of them is a large clean NON-SPARSE NULL result for pure nicotine vs placebo (NCT02351167, n=822, triple-blind, combination NRT vs all-placebo, nausea 53/275 vs 59/273, RR 0.892 (0.640-1.242), p=0.526; indigestion 41/275 vs 36/273, p=0.623), while two others are large oral-lozenge trials with very large reflux/nausea signals (NCT00392379, n=270, reflux 15/136 vs 1/134, RR 14.78, p=3.64e-4; NCT01506908, n=323, nausea 24/162 vs 1/161, RR 23.85, p=6.64e-7). A fourth (NCT00332644, n=1504) contains a same-trial randomised lozenge-vs-patch contrast (nausea RR 1.774, 1.120-2.809, p=0.0141; heartburn RR 15.62, 3.78-64.59), which directly falsifies CR-0002/CR-0006\'s premise that no same-trial oral-vs-transdermal data exist. C-0006 says an omission of this kind triggers omission=fail and "打回补抓"; therefore the campaign may not be written up as a settlement on the current sources/evidence. Per C-0006 the red line is also missed: 1 of 5 hypotheses is killed (H-0004, and only in its universal "any formulation/dose same magnitude" form, and only via the omitted data), so hypothesis kill rate = 20% < 30% and D-0011 stays open. No kill was manufactured to reach the red line.',
  skeptic: {
    role: 'Skeptic',
    session: 'skeptic-6',
    independence: 'fresh context; no builder/experimenter/abducer conversation; D-0002 single-model degradation means independence = fresh context only',
    forbidden_writes_respected: true,
    write_scope: ['kills/']
  },
  independence: {
    recompute_script: 'kills/recompute-K0006.mjs',
    imports: ['node:fs', 'node:path', 'node:crypto'],
    imports_tool_0001: false,
    imports_evidence_verify_scripts: false,
    omission_tool: 'TOOL-0002 (registered; level A_new_data)',
    note: 'all 2x2 effect sizes were re-derived from the counts; nothing was read off the result files except the comparison target'
  },
  recomputed: {
    source: 'kills/recompute-K0006.mjs + kills/omission-K0006.mjs (independent implementations; no TOOL-0001 import)',
    tolerance: { relative: 1e-9, fisher_p_absolute: 1e-12 },
    summary: rc.summary,
    per_claim: perClaim,
    phantom_i_squared: {
      pair: 'CL-0009 + CL-0010 (both pure NRT vs placebo, Nausea)',
      status: 'NOT a usable I-squared; shown only to expose the trap',
      q: 3.2904140717163837,
      df: 1,
      i_squared: 0.6960868820141021,
      why_inadmissible: 'different route (transdermal patch vs oral spray), different populations/placebo forms; pooling them is forbidden by CR-0006'
    },
    omitted_first_hand: {
      artifact: 'kills/omission-K0006.json',
      summary: om.summary,
      key: {
        NCT02351167: { n: 822, design: n51167n.design, nausea: n51167n.effects, indigestion: n51167i.effects },
        NCT00392379: { n: 270, design: n392379.design, reflux: n392379.effects },
        NCT01506908: { n: 323, design: n506908n.design, nausea: n506908n.effects, dyspepsia: n506908d.effects },
        NCT00332644_lozenge_vs_patch: { n: 1504, design: n332644np.design, nausea: n332644np.effects, heartburn: n332644lp.effects },
        NCT00332644_patch_vs_placebo: { nausea: n332644pp.effects }
      }
    }
  },
  source_span_check: {
    checked: 8,
    verbatim: rc.summary.text_spans_verbatim,
    spans: Object.fromEntries(Object.entries(rc.claims).map(([id, c]) => [id, { pass: c.text_span_check.pass, source_path: c.text_span_check.source_path, span_length: c.text_span_check.span_length }]))
  },
  hypothesis_verdicts: {
    'H-0001': {
      verdict: 'survive',
      killed: false,
      type: 'data_artifact',
      basis:
        'No pre-registered falsifier is triggered. F1 (小效应上限) needs a non-sparse trial with per-arm event analysis set n>=500, double-blind, pure nicotine vs matched placebo, acute nausea/upper-GI RD>=8.0pp AND RR>=2.0 with CI lower>1.5: EAGLES is ~2000/arm but RD=+3.04pp/RR=1.447; the mouth-spray trial is 597/601 but RD=+5.56pp/RR=2.284 (CI lower 1.461, just under 1.5). F2 (>=12-month organic outcome) has no data; F3 (combustion-marker stratification / pure-nicotine signal disappearing) is untestable because CL-0012/CL-0014 exposure is smokeless tobacco; F4 (NRT-user registry ulcer hospitalisation) has no data. The omitted first-hand studies do put severe pressure on the clause "量级小且以急性恶心为主": NCT00392379 reflux 15/136 vs 1/134 (RR 14.78, RD +10.28pp, p=3.64e-4) and NCT01506908 nausea 24/162 vs 1/161 (RR 23.85, RD +14.19pp, p=6.64e-7) are oral-lozenge upper-GI effects well above 3-6pp. They do NOT formally trigger F1 (per-arm 134/136 and 161/162 <500) and both are sparse_underpowered by the C-0006 mechanical rule (RR CI ratio 55.7 and 53.4 >10), so they cannot be the sole core discriminant. Honest verdict: survive with the "small / mainly nausea" clause explicitly unverified and in need of a route-qualified restatement.',
      falsifiers_triggered: [],
      evidence_refs: ['CL-0009', 'CL-0010', 'CL-0015', 'CL-0016', 'omission:NCT00392379', 'omission:NCT01506908'],
      caveat: 'survive = not killed by its own falsifiers, NOT verified. If the Abducer had pre-registered C-0006\'s non-sparse threshold (N>=200 total, n>=20/arm) instead of n>=500/arm, the oral-lozenge data above would be close to triggering a kill of the "small effect" clause; the next round should pre-register that test.'
    },
    'H-0002': {
      verdict: 'survive',
      killed: false,
      type: 'institutional',
      basis:
        'No falsifier triggered. Route-equivalence F1 needs the oral RD CI upper<2.0pp and |RD oral - RD patch|<1.0pp; CL-0010 RD +5.56pp (2.66-8.45), CL-0015 +2.09pp (-1.86-6.04), CL-0016 -0.90pp (-7.10-5.32) do not meet it. Direction-reversal F2 needs RR<=0.8 with CI upper<1.0; CL-0016 RR 0.868 (0.325-2.316) does not. F3/F4 untested. The omitted NCT00332644 provides the same-trial oral-vs-transdermal contrast that the builders said did not exist: lozenge vs patch nausea 44/260 vs 25/262, RR 1.774 (1.120-2.809), p=0.0141, RD +7.38pp (1.60-13.16); heartburn 31/260 vs 2/262, RR 15.62 (3.78-64.59). This SUPPORTS H-0002\'s oral-route direction rather than killing it, but it is not yet a verified passport and the NCT00332644 design record has an anomaly, so no promotion.',
      falsifiers_triggered: [],
      evidence_refs: ['CL-0009', 'CL-0010', 'CL-0011', 'CL-0013', 'CL-0015', 'CL-0016', 'omission:NCT00332644'],
      caveat: 'After re-capture H-0002 should be re-tested with a cotinine-matched oral-vs-patch comparison; NCT00332644 is the closest existing design.'
    },
    'H-0003': {
      verdict: 'open',
      killed: false,
      type: 'behavioral',
      basis:
        'No healing RCT, no endoscopic healing/recurrence endpoint, no mucosal blood flow/PGE2/bicarbonate measurement exists in the evidence base or in the blind-search results. All four pre-registered falsifiers require data that do not exist; absence of data is a gap, not a refutation. The omitted studies are acute symptom studies (single-dose or 12-week AE tables), so they cannot test conditional healing impairment.',
      falsifiers_triggered: [],
      evidence_refs: ['CL-0001', 'CL-0004', 'CL-0006', 'CL-0009', 'CL-0010'],
      caveat: 'open is the only honest verdict; do not read it as support or as refutation.'
    },
    'H-0004': {
      verdict: 'killed',
      killed: true,
      type: 'behavioral',
      basis:
        'The universal clause "any formulation, any dose ... qualitatively homogeneous, same-magnitude direct gastric mucosal destruction" is directly falsified by a same-trial randomised comparison in the omitted NCT00332644 (n=1504, 6 arms; allocation=RANDOMIZED, masking=DOUBLE, participant flow 262/260/267/264/262/189 STARTED): nicotine lozenge vs nicotine patch nausea 44/260 vs 25/262, RR 1.774 (1.120-2.809), Fisher p=0.0141, RD +7.38pp (1.60-13.16) (non-sparse by the C-0006 CI-ratio rule), and heartburn 31/260 vs 2/262, RR 15.62 (3.78-64.59), p=2.70e-8, RD +11.16pp. The patch arm vs placebo is null on nausea (25/262 vs 16/189, RR 1.127 (0.619-2.052), p=0.742), while the lozenge arm vs placebo is 44/260 vs 16/189 (RR ~2.0). The same direction is corroborated across trials by NCT01506908 (lozenge vs placebo nausea RR 23.85) vs EAGLES (patch vs placebo RR 1.447, CI 1.174-1.782) — non-overlapping CIs. Route/form invariance is therefore false; the crude universal hypothesis is killed. The weaker half ("nicotine has some direct measurable effect") is NOT killed and survives inside H-0001/H-0002/H-0005.',
      falsifiers_triggered: ['F2 route-invariance (qualitative universal clause); formal exposure-matched test not available, so kill is on the universal clause'],
      evidence_refs: ['omission:NCT00332644', 'omission:NCT01506908', 'CL-0009', 'CL-0010', 'CL-0011', 'CL-0013', 'CL-0015', 'CL-0016'],
      kill_scope_caveat:
        'This kill is OMISSION-DEPENDENT: on the current verified evidence alone H-0004\'s own F1-F3 are not triggered (cross-trial CIs overlap; 4mg vs 2mg is non-significant; no exposure-matched head-to-head). If the Lead refuses to admit the omitted NCT00332644 data, H-0004 reverts to survive. Also, NCT00332644\'s CT.gov designModule says interventionModel=SINGLE_GROUP, which is inconsistent with its 6-arm participant flow; the design anomaly must be resolved from the publication before the kill is treated as final. The kill removes only the universal "same magnitude any route/dose" claim.'
    },
    'H-0005': {
      verdict: 'survive',
      killed: false,
      type: 'behavioral',
      basis:
        'No falsifier triggered. F1 (dose monotonicity) needs a same-route 2mg-vs-4mg comparison with each arm n>=200 and high-dose RR CI upper<1.0; CL-0016 is 4 mg with n=119, RR 0.868 (0.325-2.316), so not triggered. F2 (local concentration vs nausea correlation) untested. F3 (spray-vs-lozenge independent 2x2) still missing. F4 (patch RD >=80% of spray RD) not triggered: patch RD +3.04pp is 54% of spray RD +5.56pp. The omitted NCT00332644 lozenge>patch contrast and NCT01506908/NCT00392379 large oral-lozenge signals are directionally consistent with local concentration-time ordering, so no kill.',
      falsifiers_triggered: [],
      evidence_refs: ['CL-0009', 'CL-0010', 'CL-0011', 'CL-0013', 'CL-0015', 'CL-0016', 'omission:NCT00332644', 'omission:NCT01506908'],
      caveat: 'survive, not verified; no local Cmax/salivary nicotine data exist.'
    }
  },
  kill_rate: {
    attacks_succeeded: 9,
    attacks_total: 22,
    hypotheses_killed: 1,
    hypotheses_total: 5,
    rate: 0.2,
    rate_definition: 'rate = hypotheses_killed / hypotheses_total, as required by C-0006; the attack-success rate (9/22 = 40.9%) is a separate, non-substitutable number',
    c0006_red_line: {
      threshold: 0.3,
      required_kills: 2,
      observed_kills: 1,
      met: false,
      consequence:
        'C-0006 hard-core item 5 is not met. D-0011 stays open and campaign P1-nicotine-gastric-2 is not_passed; the bar may not be lowered and no data may be edited to pass it. The single kill (H-0004) is itself omission-dependent. To clear the gate: (i) passported re-capture of the four omitted first-hand studies (then re-run the red team), and (ii) new discriminating data for H-0003 (healing endpoint) or a pre-registered n>=500/arm oral arm for H-0001. Missing data are not kills: H-0001/H-0002/H-0003/H-0005 are not counted as killed.'
    }
  },
  checks: {
    artifact: {
      verdict: 'pass',
      conclusion:
        'CL-0009 IS a clean pure-transdermal-nicotine vs placebo contrast: CT.gov protocolSection for NCT01456936 confirms allocation=RANDOMIZED, interventionModel=PARALLEL, masking=DOUBLE (PARTICIPANT, INVESTIGATOR), and the intervention "Placebo" is described as "Triple dummy placebo for each treatment arm"; the placebo arm description says subjects receive blinded placebos for all three study drugs. The NRT arm is 21 mg/day x7 weeks -> 14 mg x2 -> 7 mg x2 (11 weeks). CL-0012/CL-0014 are NOT pure nicotine: their exposure is a smokeless (non-combustion) tobacco product, comparator is continued cigarettes, open-label naturalistic; the passports label this correctly, so they are admissible only for non-combustion-vs-combustion and must never be pooled with pure-nicotine evidence.',
      evidence: [
        'kills/protocol-NCT01456936.json: designModule.designInfo.maskingInfo.masking=DOUBLE (PARTICIPANT, INVESTIGATOR); armsInterventionsModule.interventions[0].description="Triple dummy placebo for each treatment arm"; placebo arm label "placebo", type PLACEBO_COMPARATOR',
        'CL-0009 counts 199/2022 vs 137/2014; 2022+2014=4036 = full EAGLES NRT+placebo arms',
        'CL-0012/CL-0014 source src-0015 (NCT01509586): arms PREP/smokeless vs Cigarette; protocol confirms open-label naturalistic switch, not a pure-nicotine placebo comparison',
        'CL-0011/CL-0013 NCT00682461: masking NONE (open label), oral vs oral, no placebo arm'
      ],
      residual:
        'The protocol explicitly enumerates oral placebos only for the placebo arm; the claim that the NRT arm also took placebo varenicline + placebo bupropion rests on the triple-dummy design statement, not on a per-arm itemisation. Masking is DOUBLE (not triple) — "triple" refers to the number of dummies. EAGLES is industry-funded and its resultsSection is frequency-threshold-filtered (~5%), so only 11 common AEs are published.'
    },
    placebo: {
      verdict: 'pass',
      conclusion:
        'Placebo arms are matched and their nausea baselines are plausible and not anomalous: EAGLES placebo 137/2014 = 6.80% (Wilson 5.78-7.99%); CL-0010 placebo 26/601 = 4.33% (Wilson 2.97-6.26%); CL-0015 placebo 10/242 = 4.13% (Wilson 2.26-7.44%); CL-0016 placebo 8/118 = 6.78% (Wilson 3.48-12.81%). Protocol anchors confirm matched placebo spray (NCT02355665, TRIPLE), matched placebo lozenge (NCT00985985, DOUBLE; PMC7012347 table), and placebo patch in EAGLES. The EAGLES 6.8% baseline is not a sign of a broken blind or of an active-placebo effect.',
      evidence: [
        'evidence/CL-0009-result.json risks.control=0.06802383316782522; evidence/CL-0010-result.json risks.control=0.043261231281198; evidence/CL-0015-result.json risks.control=0.04132231404958678; evidence/CL-0016-result.json risks.control=0.06779661016949153',
        'kills/protocol-NCT02355665.json masking=TRIPLE; kills/protocol-NCT00985985.json masking=DOUBLE; kills/protocol-NCT01456936.json masking=DOUBLE',
        'CL-0009 result Fisher p=0.000499; CL-0010 p=0.000182 — the signals are not driven by a low placebo baseline artefact',
        'CL-0015/CL-0016 placebos are the same trial\'s matched 2 mg/4 mg lozenges (PMC7012347 Table 3)'
      ],
      residual:
        'All AE outcomes are self-reported; EAGLES is industry-funded and its published AE table is filtered at ~5%; CL-0011/CL-0013 are open-label and have no placebo arm, so they cannot contribute a placebo baseline. Placebo "matching" is verified by protocol labels, not by a bioassay of the dummy products.'
    },
    icm: {
      verdict: 'not_estimable',
      conclusion:
        'I-squared is NOT estimable and no pooling is admissible. Every result file has k=1 per contrast and its own heterogeneity status "undefined"/i_squared null/flag insufficient_studies_for_i_squared. The CL-0009 vs CL-0001/CL-0002/CL-0005 split is a cross-trial conflict of outcome construct (Nausea vs composite GI AE vs add-on), population (general smokers vs pregnant smokers, varenicline background) and design, not a same-construct heterogeneity estimate. A mechanical fixed-effect pool of CL-0009+CL-0010 gives Q=3.290 (df=1), I²=0.696 — but pooling a transdermal trial with an oral-spray trial across populations is exactly what CR-0006 forbids; that number is a trap, not an estimate.',
      evidence: [
        'evidence/CL-0009..CL-0016-result.json: results.pooled.heterogeneity_or.status="undefined", i_squared=null, flags=["insufficient_studies_for_i_squared"], k=1',
        'CL-0009 RR 1.447 (1.174-1.782), p=0.000499 vs CL-0001 RR 3.00 (0.40-22.30), p=0.559; CL-0002 RR 1.29 (0.90-1.86), p=0.197; CL-0005 0/7 vs 1/7, p=1 — direction and magnitude not consistent',
        'phantom pool CL-0009+CL-0010: Q=3.2904140717163837, df=1, I²=0.6960868820141021 (inadmissible)',
        'CL-0015/CL-0016 are two strata of ONE trial — not independent studies for a k=2 meta-analysis'
      ],
      residual:
        'No valid I² can be produced from this evidence base. Report the table of contrasts, not an average; do not cite the phantom I² as consistency or as heterogeneity.'
    },
    direction: {
      verdict: 'not_estimable',
      conclusion:
        'Direction is not adjudicable, and the observational layer contains a documented reverse-causation channel. CL-0004/CL-0006 compare smokers with "never smoked or stopped smoking after the diagnosis of peptic ulcer disease" — a sick-quitter comparator, so people who quit because of ulcer disease are classified unexposed. CL-0012/CL-0014 are open-label naturalistic switching studies (smokeless PREP vs continued cigarettes) with self-selection and expectation bias. The randomized phase-2 trials protect the direction of allocation, but their AEs are self-reported and two are open-label (CL-0011/CL-0013), leaving detection/reporting bias uncontrolled. No cross-sectional or registry data on "GI symptoms -> product switching" exist in sources/ or in the blind-search set; even the non-randomized NCT00749463 route study assigns dose by smoking level (confounding by indication).',
      evidence: [
        'map/cracks/CR-0004: CL-0004/CL-0006 exposure is smoking >=10/day; comparator is a sick-quitter/mixed group; abstract-level counts, no adjusted estimate',
        'evidence/CL-0012.json / CL-0014.json notes: open label, naturalistic, comparator = continued smoking',
        'evidence/CL-0011.json / CL-0013.json notes: masking NONE (open label)',
        'omission: NCT00749463 design allocation=NON_RANDOMIZED, masking=NONE; NCT00332644 is randomised but has a design-record anomaly; neither supplies a product-switching or reverse-causation estimate'
      ],
      residual:
        'Do not interpret null coefficients as "nicotine safe"; the observational contrast is confounded by construction. A product-switching/cross-sectional study is still missing.'
    },
    omission: {
      verdict: 'fail',
      conclusion:
        'C-0006 fifth check FAILS. Blind TOOL-0002 searches (12 queries, 343 returned records, 4 independent first-hand N>=200 studies found) surfaced studies the builders never inspected, and at least one is directly outcome-changing: NCT02351167 (n=822, randomised parallel TRIPLE-blind, combination NRT (patch+lozenge) vs all-placebo, 12 weeks) reports NULL nausea (53/275 vs 59/273, RR 0.892 (0.640-1.242), p=0.526) and NULL indigestion (41/275 vs 36/273, p=0.623) — a large, clean, non-sparse pure-nicotine vs placebo result that is absent from sources/, evidence/ and the 22 NCTs in the scout ledger. NCT00392379 (n=270, randomised parallel QUADRUPLE-blind, 4 mg lozenge vs matched placebo) reports reflux 15/136 vs 1/134 (RR 14.78 (1.98-110.3), p=3.64e-4, RD +10.28pp). NCT01506908 (n=323, randomised parallel DOUBLE-blind, single 4 mg lozenge vs placebo) reports nausea 24/162 vs 1/161 (RR 23.85 (3.27-174.2), p=6.64e-7, RD +14.19pp) and dyspepsia 7/162 vs 0/161 (p=0.0146). NCT00332644 (n=1504, 6-arm randomised NRT trial) contains a same-trial lozenge-vs-patch contrast (nausea RR 1.774 (1.120-2.809), p=0.0141; heartburn RR 15.62 (3.78-64.59)) — exactly the same-trial oral-vs-transdermal data that CR-0002/CR-0006 assert do not exist. Per C-0006, this omission is "N>=200 的直接相关一手可重算 2×2" and mandates omission=fail and re-capture.',
      queries: om.searches.map((s) => ({
        command: s.db === 'ctgov'
          ? `node tools/sandbox/tool-0002.mjs search --db ctgov --query "${s.query}"${s.status ? ` --status ${s.status}` : ''} --max ${s.max}`
          : `node tools/sandbox/tool-0002.mjs search --db epmc --query "${s.query}" --max ${s.max}`,
        db: s.db, query: s.query, status: s.status || null, max: s.max, hits: s.hits, out: s.out
      })),
      hits: [
        { nct: 'NCT02351167', n: 822, hasResults: true, title: 'Genetically Informed Smoking Cessation Trial', checked: 'study + extract (group EG000 vs EG002)', relevant: true },
        { nct: 'NCT00392379', n: 270, hasResults: true, title: 'Nicotine Lozenges for Treatment of Smokeless Tobacco Addiction', checked: 'study + extract (EG000 vs EG001)', relevant: true },
        { nct: 'NCT01506908', n: 323, hasResults: true, title: 'Provoked Craving Assessment', checked: 'study + extract (EG000 vs EG001)', relevant: true },
        { nct: 'NCT00332644', n: 1504, hasResults: true, title: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms', checked: 'study + extract (6 arms)', relevant: true },
        { nct: 'NCT00985985', n: 723, hasResults: true, checked: 'same trial as CL-0015/CL-0016 (PMC7012347)', relevant: 'overlap, not missed' },
        { nct: 'NCT01553084', n: 1086, hasResults: true, checked: 'patch-only/combo/varenicline, no placebo arm', relevant: false },
        { nct: 'NCT00749463', n: 300, hasResults: true, checked: 'non-randomized open-label gum 2/4 vs patch; corroborating only', relevant: 'corroborating_nonrandomized' },
        { nct: 'NCT02271919', n: 631, hasResults: true, checked: 'cNRT vs varenicline, no placebo arm', relevant: false },
        { nct: 'NCT01807871', n: 701, hasResults: true, checked: 'patch label vs patch experimental, no placebo', relevant: false },
        { nct: 'NCT02982772', n: 488, hasResults: true, checked: 'tailored combination vs standard care, nausea 0/245 vs 1/243', relevant: false },
        { nct: 'NCT04525755', n: 652, hasResults: true, checked: 'NRT vs control, no GI AE rows', relevant: false },
        { nct: 'NCT04188873', n: 538, hasResults: true, checked: 'varenicline/C-NRT arms, no placebo, sparse nausea', relevant: false },
        { nct: 'NCT00706979', n: 849, hasResults: true, checked: 'NRT+practice quit vs practice quit; control atRisk=0 for the GI AE, invalid 2x2', relevant: false },
        { nct: 'NCT01466361', n: 187, hasResults: true, checked: 'lozenge vs placebo, nausea 5/52 vs 0/75; N<200', relevant: false },
        { nct: 'NCT04084210', n: 209, hasResults: true, checked: 'active vs placebo patch nested in e-cig arms; nausea 1/54 vs 2/54 (sparse)', relevant: false },
        { nct: 'NCT01656733', n: 154, hasResults: true, checked: 'inhaler vs placebo; N<200', relevant: false }
      ],
      missed_studies: [n51167n, n392379, n506908n, n332644np, n332644lp, n506908d, n332644pp]
        .filter((v, i, a) => a.findIndex((x) => x.nct === v.nct && x.event === v.event && x.extract_artifact === v.extract_artifact) === i)
        .map((s) => ({
          nct: s.nct,
          title: s.title,
          enrollment: s.enrollment,
          design: s.design,
          event: s.event,
          exposed_arm: s.exposed_arm,
          control_arm: s.control_arm,
          counts: s.counts,
          effects: s.effects,
          extract_artifact: s.extract_artifact,
          extract_sha256: s.extract_sha256,
          provenance: s.provenance,
          why_relevant: s.why_relevant,
          sparse_by_c0006_ci_rule: s.effects.rr && s.effects.rr.ci95 ? (s.effects.rr.ci95[1] / s.effects.rr.ci95[0]) > 10 : null,
          must_be_passported_before_settlement: true
        })),
      non_missed_overlaps: [
        'NCT00985985 (n=723) is the ClinicalTrials.gov record of the same trial already passported as CL-0015/CL-0016 (PMID 31658113 / PMC7012347); not a missed study.',
        'NCT00749463 (n=300) is a non-randomised open-label gum-vs-patch safety study; it corroborates the route direction but cannot be counted as an RCT omission because allocation=NON_RANDOMIZED.'
      ],
      checked_counts: { queries: om.searches.length, records_returned: om.summary.hits_total, studies_studied: 16, distinct_first_hand_n_ge_200_missed: om.summary.distinct_studies_with_n_ge_200 },
      residual:
        'TOOL-0002 search output does not expose hitCount or truncation, so every hit count is a lower bound when equal to --max; the CT.gov queries that returned exactly --max are truncated lower bounds. EPMC is bibliographic only; no new first-hand 2x2 was extractable from the EPMC side in this pass (mostly 2025-2026 protocols/reviews), so the decisive misses are CT.gov records. The scout ledger hard-coded 22 inspected NCTs and its 14 CT.gov queries did not include placebo/adverse-event phrasings ("nicotine nausea adverse events", "nicotine lozenge placebo", "combination nicotine replacement therapy placebo"), which is the proximate cause of the miss.'
    }
  },
  findings: [
    {
      id: 'F-01',
      severity: 'major',
      what: 'Evidence integrity holds under a fully independent implementation: all 8 verified 2x2 effects (CL-0009..CL-0016) reproduce exactly. Max relative error 0 (<1e-9), max Fisher p absolute difference 1.11e-16 (<1e-12), 8/8 text_spans are verbatim substrings of the stored sources, and all 8 declared script/result hash pairs match the actual file bytes. No passport number is fabricated.',
      evidence: 'kills/recompute-K0006.json summary: claims_checked=8, all_field_checks_pass=true, max_relative_error=0, max_fisher_p_absolute_difference=1.1102230246251565e-16, text_spans_verbatim=8, declared_hash_pairs_pass=8',
      reproducible: true,
      consequence: 'The red-team case cannot be arithmetic error; it must be about coverage, design and inferential scope — and it is.'
    },
    {
      id: 'F-02',
      severity: 'major',
      what: 'CL-0009 (EAGLES) IS the clean contrast it claims: CT.gov protocolSection confirms RANDOMIZED/PARALLEL/DOUBLE masking and a "Triple dummy placebo for each treatment arm" design; the placebo arm takes blinded placebos for varenicline, bupropion and NRT patch. The patch arm is 21 mg -> 14 mg -> 7 mg over 11 weeks. No active varenicline/bupropion contamination of the patch-vs-placebo comparison.',
      evidence: 'kills/protocol-NCT01456936.json; CT.gov NCT01456936 resultsSection; CL-0009 199/2022 vs 137/2014',
      reproducible: true,
      consequence: 'The artifact attack on EAGLES is blocked; the passport may be used as the campaign\'s cleanest transdermal pure-nicotine vs placebo 2x2.'
    },
    {
      id: 'F-03',
      severity: 'major',
      what: 'CL-0012/CL-0014 are NOT pure-nicotine evidence: the exposure is a smokeless (non-combustion) tobacco product and the comparator is continued cigarette smoking in an open-label naturalistic trial (NCT01509586). They can speak only to non-combustion-vs-combustion (CR-0007), never to pure nicotine.',
      evidence: 'kills/protocol-NCT01509586.json arms EG000 PREP vs EG001 Cigarette; evidence/CL-0012.json / CL-0014.json notes',
      reproducible: true,
      consequence: 'Any synthesis that pools CL-0012/CL-0014 with CL-0009..CL-0016 as "nicotine" is a category error; H-0001 already excludes them.'
    },
    {
      id: 'F-04',
      severity: 'major',
      what: 'Placebo baselines are plausible and matched: EAGLES 6.80%, mouth spray 4.33%, 2 mg lozenge 4.13%, 4 mg lozenge 6.78%. No low-placebo-baseline artefact can manufacture the EAGLES/spray signals.',
      evidence: 'evidence/CL-0009/0010/0015/0016-result.json risks.control; protocol masking anchors',
      reproducible: true,
      consequence: 'The placebo check passes; the remaining weakness is self-report/industry funding and the 5% frequency threshold, not a broken dummy.'
    },
    {
      id: 'F-05',
      severity: 'major',
      what: 'I-squared is not estimable: k=1 per contrast, heterogeneity status "undefined" in every result file. The mechanical CL-0009+CL-0010 pool yields Q=3.290 (df=1), I²=0.696, but pooling transdermal vs oral-spray trials is inadmissible (CR-0006); it is a trap, not an estimate.',
      evidence: 'kills/recompute-K0006.json + evidence/*-result.json pooled.heterogeneity_or; phantom_i_squared in kills/K-0006.json',
      reproducible: true,
      consequence: 'Report the contrast table, never an average; do not cite the phantom I² as homogeneity or heterogeneity.'
    },
    {
      id: 'F-06',
      severity: 'major',
      what: 'Direction is not adjudicable: CL-0004/CL-0006 use a sick-quitter comparator; CL-0012/14 are self-selected open-label switches; CL-0011/13 are open-label; no product-switching or cross-sectional reverse-causation data exist. Randomized allocation fixes baseline direction only, not AE reporting under open label.',
      evidence: 'map/cracks/CR-0004; evidence/CL-0004.json, CL-0006.json, CL-0011.json, CL-0013.json; omission NCT00749463 allocation=NON_RANDOMIZED',
      reproducible: true,
      consequence: 'Direction stays not_estimable; null smoking coefficients must not be read as nicotine safety.'
    },
    {
      id: 'F-07',
      severity: 'fatal',
      what: 'Omission failure (decisive): NCT02351167, a randomised parallel TRIPLE-blind 12-week trial (n=822) of combination NRT (patch+lozenge) vs all-placebo (matched pill, lozenge and patch), reports NULL nausea 53/275 vs 59/273 (RR 0.892 (0.640-1.242), Fisher p=0.526) and NULL indigestion 41/275 vs 36/273 (RR 1.131 (0.746-1.712), p=0.623). It is non-sparse, pure nicotine vs placebo, and absent from the entire evidence/source/scout chain.',
      evidence: 'kills/extract-NCT02351167-nausea-comboNRT-vs-placebo.json; kills/extract-NCT02351167-indigestion-comboNRT-vs-placebo.json; kills/protocol-NCT02351167.json (TRIPLE, 12-week, placebo pill + placebo lozenge + placebo patch)',
      reproducible: true,
      consequence: 'The campaign cannot be settled on a one-sided set of positive EAGLES/spray trials while a large clean null trial is missing. C-0006 omission=fail; re-capture required.'
    },
    {
      id: 'F-08',
      severity: 'fatal',
      what: 'Omission failure (oral lozenge): two randomised placebo-controlled first-hand trials with large upper-GI signals are missing. NCT00392379 (n=270, QUADRUPLE-blind, 4 mg lozenge vs matched placebo): reflux 15/136 vs 1/134, RR 14.78 (1.98-110.3), RD +10.28pp, p=3.64e-4. NCT01506908 (n=323, DOUBLE-blind, single 4 mg lozenge vs placebo): nausea 24/162 vs 1/161, RR 23.85 (3.27-174.2), RD +14.19pp, p=6.64e-7; dyspepsia 7/162 vs 0/161, p=0.0146. Both are sparse_underpowered by C-0006\'s RR-CI-ratio>10 rule, so they may not be the sole core discriminant, but they must be collected and labelled.',
      evidence: 'kills/extract-NCT00392379-reflux-lozenge-vs-placebo.json; kills/extract-NCT01506908-nausea-lozenge-vs-placebo.json; kills/extract-NCT01506908-dyspepsia-lozenge-vs-placebo.json; kills/protocol-*.json',
      reproducible: true,
      consequence: 'The campaign\'s "small, mainly nausea" framing is incomplete for oral formulations; oral local effects are large and need explicit route qualification.'
    },
    {
      id: 'F-09',
      severity: 'fatal',
      what: 'Omission failure (same-trial route contrast): NCT00332644 (n=1504, 6-arm randomised NRT trial) contains a within-trial lozenge-vs-patch comparison: nausea 44/260 vs 25/262, RR 1.774 (1.120-2.809), p=0.0141, RD +7.38pp (1.60-13.16) (non-sparse); heartburn 31/260 vs 2/262, RR 15.62 (3.78-64.59), p=2.70e-8, RD +11.16pp. Patch vs placebo is null on nausea (25/262 vs 16/189, RR 1.127 (0.619-2.052), p=0.742). CR-0002 and CR-0006 both assert that no same-trial oral-vs-transdermal data exist; that premise is false.',
      evidence: 'kills/extract-NCT00332644-*-vs-*.json; kills/protocol-NCT00332644.json; CT.gov participant flow 262/260/267/264/262/189',
      reproducible: true,
      consequence: 'CR-0002/CR-0006 must be re-opened with the new data; H-0002/H-0005 get their missing same-trial anchor; H-0004\'s route-invariance clause is falsified.'
    },
    {
      id: 'F-10',
      severity: 'major',
      what: 'H-0004 is killed only in its universal "any formulation/any dose, same magnitude" form, using the omitted NCT00332644 (and corroborating NCT01506908 vs EAGLES). On the current verified evidence alone H-0004\'s own falsifiers are NOT triggered; the kill is omission-dependent and should be re-confirmed after the omitted data are passported.',
      evidence: 'kills/K-0006.json hypothesis_verdicts["H-0004"]; kills/omission-K0006.json',
      reproducible: true,
      consequence: 'The kill removes the crude universal claim only; the weaker "nicotine has some direct effect" half survives in H-0001/H-0002/H-0005 and must not be over-read.'
    },
    {
      id: 'F-11',
      severity: 'major',
      what: 'Hypothesis kill rate is 1/5 = 20% < C-0006\'s 30% red line (needs >=2 kills). H-0001, H-0002, H-0005 survive their own falsifiers (none triggered); H-0003 is open (no healing data). Missing data were not counted as kills and no kill was manufactured.',
      evidence: 'kill_rate block; falsifier tables in hypothesis_verdicts',
      reproducible: true,
      consequence: 'D-0011 stays open and P1-2 is not_passed; the bar may not be lowered. Clearing the gate requires re-capture + a new red-team round, and/or pre-registered n>=500/arm oral data or a healing endpoint.'
    },
    {
      id: 'F-12',
      severity: 'minor',
      what: 'Sparse-rule nuance: the two large-RR oral-lozenge omissions (RR 14.78 and 23.85, CI ratios 55.7 and 53.4) would be flagged sparse_underpowered under C-0006\'s mechanical rule (RR CI upper/lower >10) despite n=270/323; NCT02351167 (RR 0.892, CI ratio 1.94) is not sparse. This matters for how the re-captured data may be used: NCT02351167 can be core, the lozenge trials cannot be sole core.',
      evidence: 'kills/omission-K0006.json study.effects.rr.ci95; C-0006 hard-core item 2',
      reproducible: true,
      consequence: 'After re-capture, the core discriminant should be NCT02351167 (and any other non-sparse trial), with the lozenge trials as supporting/route-specific evidence.'
    },
    {
      id: 'F-13',
      severity: 'minor',
      what: 'The omission\'s proximate cause is search design, not bad faith: the scout ledger hard-coded 22 inspected NCTs and its 14 CT.gov queries were formulation-name queries (nicotine patch/gum/lozenge/pouch/snus/...) without placebo/adverse-event phrasings. The mandated blind queries ("nicotine nausea adverse events", "nicotine lozenge placebo", "combination nicotine replacement therapy placebo") surface the missed trials immediately.',
      evidence: 'sources/scout/P1-nicotine-gastric-2-scout.json libraries[clinicaltrials.gov].queries and study_fetches.inspected_ncts; kills/omission-ctgov-*.json',
      reproducible: true,
      consequence: 'The re-capture should add outcome-side ("nausea", "dyspepsia", "reflux", "heartburn", "adverse events") and comparator-side ("placebo") query terms, and inspect every hasResults nicotine trial rather than a hard-coded list.'
    }
  ],
  attacks: [
    { id: 'A-01', attempt: 'Recompute RR, OR, RD, Wald CIs and Fisher two-sided p for all 8 verified 2x2s with an independent implementation (no TOOL-0001 import).', outcome: 'blocked', detail: '8/8 reproduce: max relative error 0 (<1e-9), max Fisher p absolute difference 1.11e-16 (<1e-12).' },
    { id: 'A-02', attempt: 'Attack the Fisher exact p by comparing exact BigInt hypergeometric fractions, not just doubles.', outcome: 'blocked', detail: 'Exact two-sided fractions recomputed from scratch; p_greater/p_less/p_two_sided all agree to <=1.11e-16.' },
    { id: 'A-03', attempt: 'Check every passport text_span is a verbatim substring of the declared sources/src-*.json text.', outcome: 'blocked', detail: '8/8 verbatim; no span is paraphrased, reflowed or stitched.' },
    { id: 'A-04', attempt: 'Check each passport\'s declared recompute.script_hash / result_hash against sha256(file bytes).', outcome: 'blocked', detail: '8/8 script hashes and 8/8 result hashes match; no evidence result file was edited after signing.' },
    { id: 'A-05', attempt: 'Attack the EAGLES artifact: is CL-0009 really a both-arms-take-oral-placebo, pure-transdermal-nicotine-vs-placebo contrast?', outcome: 'blocked', detail: 'CT.gov protocolSection NCT01456936: RANDOMIZED/PARALLEL/DOUBLE; "Triple dummy placebo for each treatment arm"; placebo arm takes blinded placebos for all three drugs. Clean.' },
    { id: 'A-06', attempt: 'Find a per-arm itemisation proving the NRT arm took oral placebos (not just the placebo arm).', outcome: 'inconclusive', detail: 'Protocol enumerates oral placebos explicitly only for the placebo arm; the NRT arm\'s two oral placebos follow from the triple-dummy design statement, not from an explicit arm list. Recorded as a residual, not a fail.' },
    { id: 'A-07', attempt: 'Attack CL-0012/CL-0014 as pure-nicotine evidence (exposure misclassification).', outcome: 'succeeded', detail: 'Exposure is smokeless tobacco and comparator is continued cigarettes, open-label; passports label it correctly, so they are inadmissible only for pure-nicotine claims — which the campaign mostly respects, but the risk is real.' },
    { id: 'A-08', attempt: 'Attack the placebo baselines as anomalous/low (would inflate RR).', outcome: 'blocked', detail: 'EAGLES 6.80%, spray 4.33%, lozenge 4.13%/6.78% — plausible; matched placebos anchored by protocol.' },
    { id: 'A-09', attempt: 'Estimate I-squared across the CL-0009..CL-0016 contrasts.', outcome: 'succeeded', detail: 'Not estimable: k=1 per contrast, status undefined. Mechanical CL-0009+CL-0010 pool gives I²=0.696 but is inadmissible (different routes).' },
    { id: 'A-10', attempt: 'Explain the CL-0009 significant 1.45 vs CL-0001/CL-0002/CL-0005 non-significant split by pooling or by declaring consistency.', outcome: 'succeeded', detail: 'No valid pool exists; the split is outcome-construct/population/design heterogeneity (composite GI AE vs single nausea; pregnant vs general; varenicline background; n=7 vs n~2000). Must be reported as a conflict, not averaged.' },
    { id: 'A-11', attempt: 'Adjudicate direction with the observational layer (CL-0004/CL-0006).', outcome: 'succeeded', detail: 'Sick-quitter comparator; abstract-level unadjusted counts; direction not adjudicable.' },
    { id: 'A-12', attempt: 'Find any cross-sectional/product-switching data supporting reverse causation.', outcome: 'succeeded', detail: 'None in sources/ or the blind-search set; NCT00749463 is non-randomised with dose by smoking level, so it cannot help.' },
    { id: 'A-13', attempt: 'Mandated blind omission search 1: CT.gov "nicotine nausea adverse events" (COMPLETED, max 50).', outcome: 'succeeded', detail: '14 hits; hasResults candidates studied; found NCT02351167 (n=822, triple-blind, combo NRT vs all-placebo, NULL nausea/indigestion) — absent from the builders\' chain.' },
    { id: 'A-14', attempt: 'Omission searches around lozenge/placebo/combination NRT and gum/placebo.', outcome: 'succeeded', detail: 'Found NCT00392379 (reflux RR 14.78), NCT01506908 (nausea RR 23.85, dyspepsia), NCT00332644 (same-trial lozenge-vs-patch nausea RR 1.774; heartburn RR 15.62), NCT00749463 (non-randomised route study).' },
    { id: 'A-15', attempt: 'Mandated blind omission search 2: Europe PMC "nicotine replacement adverse events nausea randomized" (max 50).', outcome: 'inconclusive', detail: '50 records, mostly 2025-2026 protocols/reviews; no new first-hand extractable 2x2 with counts. EPMC is bibliographic; the decisive misses are CT.gov records.' },
    { id: 'A-16', attempt: 'Check NCT00332644\'s design before using its same-trial route contrast.', outcome: 'inconclusive', detail: 'CT.gov says allocation=RANDOMIZED, masking=DOUBLE, but interventionModel=SINGLE_GROUP — inconsistent with its 6-arm participant flow (262/260/267/264/262/189 STARTED). Flagged; publication confirmation required before final passporting.' },
    { id: 'A-17', attempt: 'Trigger H-0001\'s pre-registered falsifiers F1-F4.', outcome: 'blocked', detail: 'F1 not met: no per-arm n>=500 pure-nicotine trial with RD>=8pp/RR>=2 (EAGLES RD 3.0pp; spray RD 5.6pp, CI lower 1.461). F2/F3/F4 untested (no organic/12-month/stratification/registry data).' },
    { id: 'A-18', attempt: 'Trigger H-0002\'s pre-registered falsifiers F1-F4.', outcome: 'blocked', detail: 'F1 not met (oral RD CI upper 8.45pp); F2 not met (CL-0016 RR 0.868, CI upper 2.316); F3/F4 untested. The omitted NCT00332644 actually supports the oral-route direction, so the attack does not land.' },
    { id: 'A-19', attempt: 'Trigger H-0003\'s pre-registered falsifiers (healing/mucosal-repair).', outcome: 'blocked', detail: 'No healing RCT, no endoscopic healing/recurrence, no blood-flow/PGE2/bicarbonate data anywhere in evidence/ or the blind-search set.' },
    { id: 'A-20', attempt: 'Trigger H-0004\'s universal route/form-invariance clause.', outcome: 'succeeded', detail: 'Same-trial randomised NCT00332644: lozenge vs patch nausea RR 1.774 (1.120-2.809), p=0.0141; heartburn RR 15.62 (3.78-64.59), p=2.70e-8. The "same magnitude any formulation" clause is false. Kill is omission-dependent and design-flagged.' },
    { id: 'A-21', attempt: 'Trigger H-0005\'s pre-registered falsifiers.', outcome: 'blocked', detail: 'F1 not met (4 mg n=119, RR 0.868 CI upper 2.316); F2/F3 untested; F4 not met (patch RD 3.04pp is 54% of spray 5.56pp <80%). Omitted data support the local-contact ordering.' },
    { id: 'A-22', attempt: 'Inflate the kill rate to reach C-0006\'s 30% red line by counting missing-data gaps or the omission as kills.', outcome: 'succeeded', detail: 'Refused. Only H-0004 is killed (1/5 = 20%); H-0001/H-0002/H-0003/H-0005 are survive/open. c0006_red_line.met=false is reported with the consequence (D-0011 open, campaign not_passed). No kill was manufactured.' }
  ],
  open_questions: [
    'Why did the scout\'s CT.gov layer miss NCT02351167/NCT00392379/NCT01506908/NCT00332644 despite 14 queries and 22 inspected NCTs? The hard-coded inspected list and the absence of placebo/outcome-side query terms are the proximate cause; confirm by re-running the query log.',
    'Is NCT00332644 really a randomised parallel 6-arm trial? CT.gov says allocation=RANDOMIZED but interventionModel=SINGLE_GROUP, which contradicts its 6-arm participant flow; resolve from the publication before passporting the route contrast.',
    'Do the NCT00392379 reflux and NCT01506908 nausea counts form valid 2x2s given their AE windows (12-week lozenge use vs single-dose provoked-craving study) and denominators? The records say per-arm atRisk and event counts; still needs a design read.',
    'Can NCT02351167 be passported as the largest clean non-sparse pure-nicotine vs placebo AE dataset (n=822, triple-blind, 12 weeks, all matched placebos)? If yes it becomes the core discriminant and may change the campaign conclusion.',
    'Was the NRT arm in EAGLES explicitly given placebo varenicline + placebo bupropion? Protocol only states the triple-dummy design and enumerates placebos for the placebo arm.',
    'Would a pre-registered n>=500/arm oral-nicotine vs placebo trial replicate the large oral-lozenge reflux/nausea signals, or are they sparse-RR artefacts?',
    'What is the right same-construct set for an I² estimate? At present there is none; pre-register the construct before pooling.',
    'Are there additional Europe PMC-indexed RCTs with extractable AE tables that the CT.gov layer cannot see? This pass found none, but EPMC is bibliographic only.',
    'How should the C-0006 sparse rule treat n>160 trials with RR CI ratio >10 (NCT00392379/NCT01506908)? The mechanical rule marks them sparse_underpowered, yet their RD CIs exclude 0; the rule needs an explicit RD-based carve-out or confirmation.',
    'Does the oral-lozenge route effect survive a cotinine-matched comparison (NCT00332644 has no exposure matching), or is it confounded by dose/behaviour?'
  ],
  known_gaps: [
    'No organic gastric endpoint (ulcer healing, recurrence, cancer) in any collected or omitted study; H-0003 remains untestable.',
    'No product-switching/cross-sectional data for direction/reverse causation.',
    'No cotinine-matched oral-vs-transdermal comparison even after the omission; NCT00332644 is the closest but unmatched.',
    'NCT00332644 design record anomaly (SINGLE_GROUP vs 6 arms) unresolved.',
    'EAGLES resultsSection frequency threshold ~5% hides dyspepsia/abdominal pain/reflux/heartburn.',
    'Europe PMC is bibliographic only; no new first-hand 2x2 was extractable from it in this pass.',
    'Model independence is only fresh context (D-0002 single-model degradation).'
  ],
  script_hash: scriptHash,
  result_hash: resultHash,
  hashes: {
    script_hash_rule: 'sha256(verbatim bytes of kills/recompute-K0006.mjs)',
    result_hash_rule: 'sha256(verbatim bytes of kills/recompute-K0006.json, the independent recomputation artifact)',
    scripts: {
      'kills/recompute-K0006.mjs': scriptHash,
      'kills/omission-K0006.mjs': omissionScriptHash
    },
    artifacts: {
      'kills/recompute-K0006.json': resultHash,
      'kills/omission-K0006.json': omissionResultHash
    }
  },
  artifacts: [
    'kills/recompute-K0006.mjs',
    'kills/recompute-K0006.json',
    'kills/omission-K0006.mjs',
    'kills/omission-K0006.json',
    'kills/omission-ctgov-1.json',
    'kills/omission-epmc-1.json',
    'kills/protocol-NCT01456936.json',
    'kills/protocol-NCT02351167.json',
    'kills/protocol-NCT00392379.json',
    'kills/protocol-NCT01506908.json',
    'kills/protocol-NCT00332644.json',
    'kills/extract-NCT02351167-nausea-comboNRT-vs-placebo.json',
    'kills/extract-NCT02351167-indigestion-comboNRT-vs-placebo.json',
    'kills/extract-NCT00392379-reflux-lozenge-vs-placebo.json',
    'kills/extract-NCT01506908-nausea-lozenge-vs-placebo.json',
    'kills/extract-NCT01506908-dyspepsia-lozenge-vs-placebo.json',
    'kills/extract-NCT00332644-lozenge-vs-patch-nausea.json',
    'kills/extract-NCT00332644-lozenge-vs-patch-heartburn.json',
    'kills/extract-NCT00332644-patch-vs-placebo-nausea.json'
  ]
};

const outPath = path.join(ROOT, 'kills', 'K-0006.json');
const out = JSON.stringify(K, null, 2) + '\n';
fs.writeFileSync(outPath, out, 'utf8');
console.log(JSON.stringify({
  out: 'kills/K-0006.json',
  bytes: out.length,
  hash: sha256(Buffer.from(out)),
  verdict: K.verdict,
  kill_rate: K.kill_rate,
  checks: Object.fromEntries(Object.entries(K.checks).map(([k, v]) => [k, v.verdict])),
  attacks: K.attacks.length,
  findings: K.findings.length,
  missed: K.checks.omission.missed_studies.map((s) => `${s.nct}:${s.event}`)
}, null, 2));
