#!/usr/bin/env node
/*
 * Skeptic K-0006 omission audit: independent recomputation of the first-hand
 * 2x2 contrasts found by the blind searches that the builders did NOT collect.
 *
 * Reads only the TOOL-0002 extraction JSONs written under kills/ (each carries
 * provenance.raw_sha256 + CT.gov URL) and the protocolSection snapshots under
 * kills/. No import of TOOL-0001 and no write outside kills/.
 *
 * Output: kills/omission-K0006.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const Z = 1.959963984540054;
const sha256 = (b) => 'sha256:' + crypto.createHash('sha256').update(b).digest('hex');

function comb(n, k) {
  n = BigInt(n); k = BigInt(k);
  if (k < 0n || k > n) return 0n;
  if (k > n - k) k = n - k;
  let num = 1n, den = 1n;
  for (let i = 1n; i <= k; i++) { num *= (n - k + i); den *= i; }
  return num / den;
}
function ratioToNumber(num, den) {
  if (num === 0n) return 0;
  const S = 10n ** 40n;
  return Number((num * S) / den) / 1e40;
}
function fisher2x2(a, b, c, d) {
  const n1 = a + b, n0 = c + d, N = n1 + n0, K = a + c;
  const lo = Math.max(0, n1 - (N - K)), hi = Math.min(n1, K);
  const den = comb(N, n1);
  const nums = new Map();
  for (let x = lo; x <= hi; x++) nums.set(x, comb(K, x) * comb(N - K, n1 - x));
  const numObs = nums.get(a);
  let g = 0n, l = 0n, t = 0n;
  for (let x = lo; x <= hi; x++) {
    const q = nums.get(x);
    if (x >= a) g += q;
    if (x <= a) l += q;
    if (q <= numObs) t += q;
  }
  return { p_greater: ratioToNumber(g, den), p_less: ratioToNumber(l, den), p_two_sided: ratioToNumber(t, den) };
}
function effects(a, b, c, d) {
  const n1 = a + b, n0 = c + d;
  const p1 = a / n1, p0 = c / n0;
  const out = { counts: { a, b, c, d, n_exposed: n1, n_control: n0, n_total: n1 + n0 }, risks: { exposed: p1, control: p0 } };
  const f = fisher2x2(a, b, c, d);
  out.fisher = f;
  out.rd = {
    estimate: p1 - p0,
    se: Math.sqrt((p1 * (1 - p1)) / n1 + (p0 * (1 - p0)) / n0)
  };
  out.rd.ci95 = [out.rd.estimate - Z * out.rd.se, out.rd.estimate + Z * out.rd.se];
  if (a === 0 || c === 0) {
    out.rr = { status: 'zero_cell', note: 'RR/OR undefined without continuity correction; not continuity-corrected by this audit' };
    out.or = { status: 'zero_cell' };
  } else {
    const rr = p1 / p0, logRR = Math.log(rr);
    const seRR = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n0);
    out.rr = { estimate: rr, log_estimate: logRR, log_se: seRR, ci95: [Math.exp(logRR - Z * seRR), Math.exp(logRR + Z * seRR)] };
    const or = (a * d) / (b * c), logOR = Math.log(or);
    const seOR = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    out.or = { estimate: or, log_estimate: logOR, log_se: seOR, ci95: [Math.exp(logOR - Z * seOR), Math.exp(logOR + Z * seOR)] };
  }
  return out;
}

const STUDIES = [
  {
    nct: 'NCT00392379',
    title: 'Nicotine Lozenges for Treatment of Smokeless Tobacco Addiction',
    enrollment: 270,
    design: 'RANDOMIZED / PARALLEL / QUADRUPLE (participant, care provider, investigator, outcomes assessor)',
    extract: 'kills/extract-NCT00392379-reflux-lozenge-vs-placebo.json',
    event: 'Reflux',
    exposed: 'Nicotine Lozenges (4 mg)',
    control: 'Placebo lozenge',
    why_relevant: 'first-hand randomised quadruple-blind pure nicotine (4 mg lozenge) vs matched placebo; upper-GI reflux counts; 136 vs 134 per arm; builders never list NCT00392379 in the 22 inspected NCTs or in any passport'
  },
  {
    nct: 'NCT01506908',
    title: 'Provoked Craving Assessment',
    enrollment: 323,
    design: 'RANDOMIZED / PARALLEL / DOUBLE (participant, investigator)',
    extract: 'kills/extract-NCT01506908-nausea-lozenge-vs-placebo.json',
    event: 'Nausea',
    exposed: 'Nicotine Polacrilex mint mini lozenge 4 mg',
    control: 'placebo',
    why_relevant: 'first-hand randomised double-blind pure nicotine lozenge vs matched placebo, 162 vs 161 per arm; nausea 24/162 vs 1/161; builders never list it'
  },
  {
    nct: 'NCT01506908',
    title: 'Provoked Craving Assessment',
    enrollment: 323,
    design: 'RANDOMIZED / PARALLEL / DOUBLE (participant, investigator)',
    extract: 'kills/extract-NCT01506908-dyspepsia-lozenge-vs-placebo.json',
    event: 'Dyspepsia',
    exposed: 'Nicotine Polacrilex mint mini lozenge 4 mg',
    control: 'placebo',
    why_relevant: 'same trial; dyspepsia 7/162 vs 0/161 (zero cell in control)'
  },
  {
    nct: 'NCT02351167',
    title: 'Genetically Informed Smoking Cessation Trial',
    enrollment: 822,
    design: 'RANDOMIZED / PARALLEL / TRIPLE (participant, care provider, investigator)',
    extract: 'kills/extract-NCT02351167-nausea-comboNRT-vs-placebo.json',
    event: 'Nausea',
    exposed: 'Combination NRT (patch + lozenge) and counseling',
    control: 'Placebo medicine (placebo pill + placebo lozenge + placebo patch) and counseling',
    why_relevant: 'clean pure-nicotine (patch+lozenge) vs all-placebo arm, 275 vs 273, 12-week treatment, triple-blind; nausea is NULL (53/275 vs 59/273) and would directly change the campaign synthesis; builders never list it'
  },
  {
    nct: 'NCT02351167',
    title: 'Genetically Informed Smoking Cessation Trial',
    enrollment: 822,
    design: 'RANDOMIZED / PARALLEL / TRIPLE (participant, care provider, investigator)',
    extract: 'kills/extract-NCT02351167-indigestion-comboNRT-vs-placebo.json',
    event: 'Indigestion',
    exposed: 'Combination NRT (patch + lozenge) and counseling',
    control: 'Placebo medicine and counseling',
    why_relevant: 'same trial; indigestion 41/275 vs 36/273 (also null)'
  },
  {
    nct: 'NCT00332644',
    title: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms',
    enrollment: 1504,
    design: 'CT.gov designModule says allocation=RANDOMIZED, masking=DOUBLE, but interventionModel=SINGLE_GROUP, which is inconsistent with its 6-arm participant flow (262/260/267/264/262/189 STARTED). Treated as a flagged candidate: design anomaly must be resolved from the publication before passporting.',
    extract: 'kills/extract-NCT00332644-lozenge-vs-patch-heartburn.json',
    event: 'Heartburn',
    exposed: 'Nicotine Lozenge',
    control: 'Nicotine Patch',
    why_relevant: 'within-trial 6-arm randomised comparison of oral lozenge vs transdermal patch on heartburn (31/260 vs 2/262) — exactly the oral-vs-transdermal contrast CR-0002/CR-0006 say is missing; also has lozenge vs placebo and patch vs placebo arms'
  },
  {
    nct: 'NCT00332644',
    title: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms',
    enrollment: 1504,
    design: 'same flagged 6-arm record',
    extract: 'kills/extract-NCT00332644-lozenge-vs-patch-nausea.json',
    event: 'nausea',
    exposed: 'Nicotine Lozenge',
    control: 'Nicotine Patch',
    why_relevant: 'same-trial route contrast on nausea (44/260 vs 25/262)'
  },
  {
    nct: 'NCT00332644',
    title: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms',
    enrollment: 1504,
    design: 'same flagged 6-arm record',
    extract: 'kills/extract-NCT00332644-lozenge-vs-placebo-heartburn.json',
    event: 'heartburn',
    exposed: 'Nicotine Lozenge',
    control: 'Placebo Control',
    why_relevant: 'lozenge vs placebo heartburn 31/260 vs 1/189 (RD ~+11.4pp)'
  },
  {
    nct: 'NCT00332644',
    title: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms',
    enrollment: 1504,
    design: 'same flagged 6-arm record',
    extract: 'kills/extract-NCT00332644-patch-vs-placebo-heartburn.json',
    event: 'heartburn',
    exposed: 'Nicotine Patch',
    control: 'Placebo Control',
    why_relevant: 'patch vs placebo heartburn 2/262 vs 1/189 (near-null, contrasts with lozenge)'
  },
  {
    nct: 'NCT00332644',
    title: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms',
    enrollment: 1504,
    design: 'same flagged 6-arm record',
    extract: 'kills/extract-NCT00332644-patch-vs-placebo-nausea.json',
    event: 'nausea',
    exposed: 'Nicotine Patch',
    control: 'Placebo Control',
    why_relevant: 'patch vs placebo nausea 25/262 vs 16/189'
  }
];

const report = {
  schema: 'drwho.skeptic.omission.v1',
  kill_id: 'K-0006',
  generated_at: new Date().toISOString(),
  method: 'TOOL-0002 (registered) blind searches + study/extract on hasResults candidates; own textbook RR/OR/RD/CI and exact BigInt Fisher; no TOOL-0001 import',
  searches: [
    { db: 'ctgov', query: 'nicotine nausea adverse events', status: 'COMPLETED', max: 50, hits: 14, out: 'kills/omission-ctgov-1.json' },
    { db: 'epmc', query: 'nicotine replacement adverse events nausea randomized', max: 50, hits: 50, out: 'kills/omission-epmc-1.json' },
    { db: 'ctgov', query: 'nicotine patch placebo nausea', status: 'COMPLETED', max: 50, hits: 5, out: 'kills/omission-ctgov-2.json' },
    { db: 'ctgov', query: 'nicotine gum placebo adverse events', status: 'COMPLETED', max: 50, hits: 3, out: 'kills/omission-ctgov-3.json' },
    { db: 'ctgov', query: 'nicotine lozenge placebo', status: 'COMPLETED', max: 50, hits: 23, out: 'kills/omission-ctgov-4.json' },
    { db: 'ctgov', query: 'combination nicotine replacement therapy placebo', status: 'COMPLETED', max: 50, hits: 25, out: 'kills/omission-ctgov-5.json' },
    { db: 'epmc', query: 'nicotine lozenge randomized placebo adverse events', max: 50, hits: 50, out: 'kills/omission-epmc-2.json' },
    { db: 'epmc', query: 'nicotine patch randomized placebo nausea', max: 50, hits: 50, out: 'kills/omission-epmc-3.json' },
    { db: 'epmc', query: 'nicotine gum adverse events randomized controlled trial', max: 50, hits: 50, out: 'kills/omission-epmc-4.json' },
    { db: 'ctgov', query: 'nicotine replacement therapy adverse events', status: 'COMPLETED', max: 50, hits: 50, out: 'kills/omission-ctgov-6.json' },
    { db: 'ctgov', query: 'nicotine lozenge adverse events', status: 'COMPLETED', max: 50, hits: 23, out: 'kills/omission-ctgov-7.json' },
    { db: 'ctgov', query: 'nicotine patch heartburn', status: 'COMPLETED', max: 50, hits: 0, out: 'kills/omission-ctgov-8.json' }
  ],
  studies: [],
  summary: {}
};

for (const s of STUDIES) {
  const ex = JSON.parse(fs.readFileSync(path.join(ROOT, s.extract), 'utf8'));
  const { a, b, c, d } = ex;
  const eff = effects(a, b, c, d);
  const rec = {
    nct: s.nct,
    title: s.title,
    enrollment: s.enrollment,
    design: s.design,
    event: s.event,
    exposed_arm: s.exposed,
    control_arm: s.control,
    why_relevant: s.why_relevant,
    extract_artifact: s.extract,
    extract_sha256: sha256(fs.readFileSync(path.join(ROOT, s.extract))),
    provenance: ex.provenance,
    counts: eff.counts,
    effects: { rr: eff.rr, or: eff.or, rd: eff.rd, fisher: eff.fisher },
    qualifies_n_ge_200: s.enrollment >= 200,
    design_caveat: /SINGLE_GROUP/.test(s.design) ? 'CT.gov interventionModel anomaly; confirm against publication' : null
  };
  report.studies.push(rec);
}
report.summary = {
  searches_total: report.searches.length,
  hits_total: report.searches.reduce((x, s) => x + s.hits, 0),
  distinct_studies_found_relevant: [...new Set(STUDIES.map((s) => s.nct))].length,
  distinct_studies_list: [...new Set(STUDIES.map((s) => s.nct))],
  distinct_studies_with_n_ge_200: [...new Set(STUDIES.filter((s) => s.enrollment >= 200).map((s) => s.nct))].length,
  distinct_studies_with_n_ge_200_list: [...new Set(STUDIES.filter((s) => s.enrollment >= 200).map((s) => s.nct))],
  verdict_basis: 'N>=200 first-hand recomputable 2x2 found for pure nicotine vs placebo (NCT00392379, NCT01506908, NCT02351167) and for same-trial oral vs transdermal (NCT00332644), none present in sources/, evidence/ or the scout ledger inspected_ncts'
};
const outPath = path.join(ROOT, 'kills', 'omission-K0006.json');
const out = JSON.stringify(report, null, 2) + '\n';
fs.writeFileSync(outPath, out, 'utf8');
console.log(JSON.stringify({ summary: report.summary, artifact: { path: 'kills/omission-K0006.json', sha256: sha256(Buffer.from(out)) } }, null, 2));
for (const s of report.studies) {
  const e = s.effects;
  console.log(`${s.nct} ${s.event}: a=${s.counts.a} b=${s.counts.b} c=${s.counts.c} d=${s.counts.d} | RR=${e.rr.estimate ?? e.rr.status} RD=${e.rd.estimate.toFixed(4)} p=${e.fisher.p_two_sided.toExponential(3)} | n=${s.enrollment}`);
}
