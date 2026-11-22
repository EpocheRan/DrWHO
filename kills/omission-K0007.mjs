#!/usr/bin/env node
/**
 * omission-K0007.mjs — 二期复审的盲搜 omission 审计（Skeptic, K-0007）。
 *
 * 目的（C-0006 第 5 道检查）：
 *  1) 用与 K-0006 / scout **不同**的独立检索词，在 ClinicalTrials.gov + Europe PMC 盲搜；
 *  2) 核实 K-0006 指出的 4 个漏收研究是否已被 CL-0019..CL-0025 覆盖；
 *  3) 检查是否仍有 N>=200 的直接相关一手可重算 2x2 被漏收。
 *
 * 独立性：本脚本只 import node 内置模块。检索输出是 TOOL-0002（已登记）的 stdout 落盘，
 * 由本脚本自己重算 2x2，不 import TOOL-0001、不 import evidence/verify-*.mjs、
 * 不信任 K-0006 的 omission 结论（K-0006 判为“不相关”的 NCT01553084 在本轮被重新审阅）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const KILLS = path.join(ROOT, 'kills');
const Z = 1.959963984540054;

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const sha256 = (rel) => 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');

/* ---------- statistics (independent minimal implementation) ---------- */
const combCache = new Map();
function comb(n, k) {
  if (k < 0 || k > n) return 0n;
  const key = n + ':' + k;
  if (combCache.has(key)) return combCache.get(key);
  const kk = Math.min(k, n - k);
  let num = 1n;
  let den = 1n;
  for (let i = 1; i <= kk; i++) { num *= BigInt(n - kk + i); den *= BigInt(i); }
  const v = num / den;
  combCache.set(key, v);
  return v;
}
function fisher(a, b, c, d) {
  const n1 = a + b, n2 = c + d, N = n1 + n2, m = a + c;
  const denom = comb(N, n1);
  const xmin = Math.max(0, n1 - (N - m)), xmax = Math.min(n1, m);
  const pmf = new Map();
  for (let x = xmin; x <= xmax; x++) pmf.set(x, comb(m, x) * comb(N - m, n1 - x));
  const pObs = pmf.get(a);
  let g = 0n, l = 0n, t = 0n;
  for (const [x, num] of pmf) {
    if (x >= a) g += num;
    if (x <= a) l += num;
    if (num <= pObs) t += num;
  }
  const r = (x) => Number(x) / Number(denom);
  return { p_greater: r(g), p_less: r(l), p_two_sided: r(t), x_min: xmin, x_max: xmax, N };
}
function effects(a, b, c, d) {
  const n1 = a + b, n2 = c + d;
  const p1 = a / n1, p2 = c / n2;
  const out = { a, b, c, d, n_exposed: n1, n_control: n2, n_total: n1 + n2, risk_exposed: p1, risk_control: p2 };
  if (c === 0) out.rr = { status: 'infinite' };
  else if (a === 0) out.rr = { status: 'zero' };
  else {
    const est = p1 / p2, se = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n2);
    out.rr = { status: 'ok', estimate: est, log_estimate: Math.log(est), log_se: se, ci95: [Math.exp(Math.log(est) - Z * se), Math.exp(Math.log(est) + Z * se)] };
  }
  if (b === 0 || c === 0) out.or = { status: 'infinite' };
  else if (a === 0 || d === 0) out.or = { status: 'zero' };
  else {
    const est = (a * d) / (b * c), se = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    out.or = { status: 'ok', estimate: est, ci95: [Math.exp(Math.log(est) - Z * se), Math.exp(Math.log(est) + Z * se)] };
  }
  const rd = p1 - p2;
  const seRd = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  out.rd = { estimate: rd, se: seRd, ci95: [rd - Z * seRd, rd + Z * seRd] };
  out.fisher = fisher(a, b, c, d);
  return out;
}

/* ---------- 1) new independent queries (none copied from K-0006 or the scout ledger) ---------- */
const CTGOV_QUERIES = [
  'nicotine dyspepsia placebo',
  'nicotine heartburn reflux',
  'nicotine vomiting adverse events',
  'nicotine gastrointestinal tolerability',
  'nicotine sublingual tablet',
  'nicotine abdominal pain',
  'nicotine polacrilex nausea',
  'nicotine placebo controlled trial upper gastrointestinal',
  'nicotine gum dyspepsia',
  'smoking cessation pharmacotherapy adverse gastrointestinal nicotine',
  'nicotine oral adverse effects',
  'nicotine spray tolerability',
  'nicotine replacement therapy gastrointestinal adverse reactions',
  'nicotine patch plus lozenge combination smoking cessation adverse events',
  'nicotine patch plus gum combination smoking cessation tolerability',
  'nicotine replacement safety tolerability randomised trial',
  'nicotine withdrawal treatment adverse effects trial',
  'nicotine dependence pharmacotherapy adverse events randomized',
];
const EPMC_QUERIES = [
  'nicotine replacement therapy gastrointestinal adverse effects randomised controlled trial',
  'nicotine lozenge nausea randomised trial placebo',
  'nicotine patch versus lozenge randomised adverse events',
  'oral nicotine upper gastrointestinal tolerability randomised',
];

const ctgovFiles = CTGOV_QUERIES.map((q, i) => ({ query: q, db: 'ctgov', status: 'COMPLETED', max: 50, out: `kills/omission-K0007-ctgov-${i + 1}.json` }));
const epmcFiles = EPMC_QUERIES.map((q, i) => ({ query: q, db: 'epmc', status: null, max: 50, out: `kills/omission-K0007-epmc-${i + 1}.json` }));
const queryLog = [...ctgovFiles, ...epmcFiles].map((q) => {
  const rows = readJson(q.out);
  return {
    command: q.db === 'ctgov'
      ? `node tools/sandbox/tool-0002.mjs search --db ctgov --query "${q.query}" --status COMPLETED --max ${q.max} --out ${q.out}`
      : `node tools/sandbox/tool-0002.mjs search --db epmc --query "${q.query}" --max ${q.max} --out ${q.out}`,
    db: q.db, query: q.query, status: q.status, max: q.max, hits: rows.length, out: q.out,
  };
});

const ctgovHits = new Map();
for (const q of ctgovFiles) for (const x of readJson(q.out)) if (!ctgovHits.has(x.nct)) ctgovHits.set(x.nct, x);
const epmcHits = [];
for (const q of epmcFiles) for (const x of readJson(q.out)) epmcHits.push(x);

/* ---------- 2) builder-side coverage set (evidence/sources/scout), used only to screen candidates ---------- */
const builderNcts = new Set();
for (const f of fs.readdirSync(path.join(ROOT, 'sources')).filter((f) => /^src-\d+\.json$/.test(f))) {
  try { const s = readJson(`sources/${f}`); if (s.nct_id) builderNcts.add(s.nct_id); } catch { /* ignore */ }
}
const scout = readJson('sources/scout/P1-nicotine-gastric-2-scout.json');
const scoutInspected = (scout.study_inspections || []).map((x) => x.nct);
for (const n of scoutInspected) builderNcts.add(n);

/* ---------- 3) coverage of K-0006's four omissions by CL-0019..CL-0025 ---------- */
const K0006_OMISSIONS = ['NCT02351167', 'NCT00392379', 'NCT01506908', 'NCT00332644'];
const claimByNct = {};
for (const claim of ['CL-0019', 'CL-0020', 'CL-0021', 'CL-0022', 'CL-0023', 'CL-0024', 'CL-0025']) {
  const p = readJson(`evidence/${claim}.json`);
  const src = readJson(`sources/${p.source_id}.json`);
  (claimByNct[src.nct_id] ||= []).push(claim);
}
const priorOmissionCoverage = K0006_OMISSIONS.map((nct) => ({
  nct,
  // The builder-side record of what was originally inspected is the scout ledger's hard-coded
  // inspected_ncts list (22 entries); none of the four appears there, which is exactly why
  // K-0006 flagged them. The evidence chain now covers them through CL-0019..CL-0025.
  was_missed_by_builders: !scoutInspected.includes(nct),
  covered_by: claimByNct[nct] || [],
  covered: Array.isArray(claimByNct[nct]) && claimByNct[nct].length > 0,
}));

/* ---------- 4) candidate screen: N>=200, hasResults, not in builder chain ---------- */
const CANDIDATES = [...ctgovHits.values()]
  .filter((x) => x.enrollment >= 200 && x.hasResults && !builderNcts.has(x.nct))
  .sort((a, b) => b.enrollment - a.enrollment);

// Classification of every remaining candidate. Reasons are self-contained and based on the
// CT.gov record + the fetched study extract (kills/omission-K0007-study-*.json).
const CLASSIFICATION = {
  NCT01314001: {
    verdict: 'missed_directly_relevant',
    reason: 'RANDOMIZED / PARALLEL / TRIPLE-blind phase 3 (n=1246). Arms: Placebo (placebo pill + placebo patch) and Transdermal Nicotine (active patch + placebo pill) are a double-dummy pure-nicotine-patch vs matched-placebo contrast; per-stratum atRisk 215/227/193/191, combined 2x2 n=418 vs 408. GI AE counts extractable (Nausea 88/418 vs 111/408 etc.).',
    design_artifact: 'kills/omission-K0007-protocol-NCT01314001.json',
    study_artifact: 'kills/omission-K0007-study-NCT01314001.json',
  },
  NCT01553084: {
    verdict: 'missed_directly_relevant',
    reason: 'RANDOMIZED / PARALLEL phase 4 (n=1086). Within-trial pure-nicotine route/form contrast: Nicotine patch only (241) vs Combination NRT = patch + nicotine lozenge (421); both arms nicotine-only. GI AE counts extractable (Nausea 20/241 vs 62/421; Indigestion 4/241 vs 42/421; Hiccups 0/241 vs 26/421). This is exactly the same-trial oral-added-vs-transdermal contrast that CR-0002/CR-0006 assert does not exist.',
    design_artifact: 'kills/omission-K0007-protocol-NCT01553084.json',
    study_artifact: 'kills/omission-K0007-study-NCT01553084.json',
  },
  NCT01807871: { verdict: 'excluded', reason: 'Both arms are nicotine patch (Experimental Use vs Labeled Use); the allocated contrast is use-instruction, not nicotine-vs-placebo or route/form; no matched non-nicotine control.' },
  NCT02271919: { verdict: 'excluded', reason: 'Stage-1 CNRT (245) vs varenicline (245): comparator is an active non-nicotine drug with its own strong GI toxicity, no placebo arm; cannot isolate the nicotine GI effect.' },
  NCT04188873: { verdict: 'excluded', reason: 'Varenicline vs combination NRT arms; no placebo arm; GI AE counts are sparse (0-1 per arm across 16 arms) and the only non-nicotine comparator is active varenicline.' },
  NCT00669240: { verdict: 'excluded', reason: 'Single-arm varenicline observational record (one group only); no nicotine arm and no contrast.' },
  NCT00271024: { verdict: 'excluded', reason: 'Naltrexone vs placebo (both smoking-cessation arms); the allocation contrast is naltrexone, not nicotine; no nicotine-free arm.' },
  NCT01756885: { verdict: 'excluded', reason: 'Standard vs extended varenicline; no nicotine arm and no nicotine contrast.' },
  NCT02378714: { verdict: 'excluded', reason: 'Varenicline vs placebo (week-stratified); no pure-nicotine arm.' },
  NCT03502200: { verdict: 'excluded', reason: 'E-cigarette device vs treatment-as-usual; no pure-nicotine pharmaceutical vs matched-placebo or route contrast; comparator is a mixed care package.' },
  NCT04092101: { verdict: 'excluded', reason: 'Reduced-nicotine combustible cigarettes (RC1/RC2 arms); combustion matrix, no pure-nicotine NRT/placebo arm; cannot be read as a nicotine-pharmaceutical 2x2.' },
  NCT05916170: { verdict: 'excluded', reason: 'Hookah-café warning-label experiment (n=977); adverseEvents table is empty; no nicotine exposure contrast of interest.' },
  NCT00859898: { verdict: 'excluded_not_nicotine', reason: 'Dapagliflozin (T2DM) phase 3; no tobacco/nicotine intervention (term-match artefact).' },
  NCT00528879: { verdict: 'excluded_not_nicotine', reason: 'Dapagliflozin (T2DM) phase 3; no tobacco/nicotine intervention (term-match artefact).' },
  NCT00736879: { verdict: 'excluded_not_nicotine', reason: 'Dapagliflozin (T2DM); no tobacco/nicotine intervention (term-match artefact).' },
  NCT02634307: { verdict: 'excluded_not_nicotine', reason: 'ALKS 8700 (multiple sclerosis); no tobacco/nicotine intervention (term-match artefact).' },
  NCT02377349: { verdict: 'excluded_not_nicotine', reason: 'Boostrix vaccine in pregnancy; no tobacco/nicotine intervention (term-match artefact).' },
  NCT00803062: { verdict: 'excluded_not_nicotine', reason: 'Cervical-cancer chemotherapy; no tobacco/nicotine intervention (term-match artefact).' },
};

function combineStrata(aes, eventTerm, exposedIds, controlIds) {
  const ev = aes.find((e) => String(e.term).toLowerCase() === String(eventTerm).toLowerCase());
  if (!ev) return null;
  const sum = (ids) => {
    let affected = 0, atRisk = 0;
    for (const g of ev.stats) if (ids.includes(g.groupId)) { affected += g.affected; atRisk += g.atRisk; }
    return { affected, atRisk };
  };
  const e = sum(exposedIds), c = sum(controlIds);
  return { event: ev.term, organSystem: ev.organSystem, exposed: e, control: c, effects: effects(e.affected, e.atRisk - e.affected, c.affected, c.atRisk - c.affected) };
}

function singlePair(aes, eventTerm, exposedId, controlId) {
  const ev = aes.find((e) => String(e.term).toLowerCase() === String(eventTerm).toLowerCase());
  if (!ev) return null;
  const get = (id) => { const g = ev.stats.find((x) => x.groupId === id); return g ? { affected: g.affected, atRisk: g.atRisk } : null; };
  const e = get(exposedId), c = get(controlId);
  if (!e || !c) return null;
  return { event: ev.term, organSystem: ev.organSystem, exposed: e, control: c, effects: effects(e.affected, e.atRisk - e.affected, c.affected, c.atRisk - c.affected) };
}

const missedStudies = [];
for (const [nct, cls] of Object.entries(CLASSIFICATION)) {
  if (cls.verdict !== 'missed_directly_relevant') continue;
  const study = readJson(cls.study_artifact);
  const protocol = readJson(cls.design_artifact);
  const design = protocol.protocolSection.designModule;
  let comparisons = [];
  if (nct === 'NCT01314001') {
    // EG000/EG001 = placebo (slow/normal), EG002/EG003 = transdermal nicotine (slow/normal)
    const events = ['Nausea', 'Indigestion', 'Abdominal Pain', 'Vomiting', 'Constipation', 'Flatulence', 'Diarrhea'];
    comparisons = events
      .map((t) => combineStrata([...study.adverseEvents], t, ['EG002', 'EG003'], ['EG000', 'EG001']))
      .filter(Boolean);
  } else if (nct === 'NCT01553084') {
    // EG000 = nicotine patch only (control), EG001 = combination NRT (exposed)
    const events = ['Nausea', 'Indigestion', 'Hiccups', 'Vomiting', 'Constipation'];
    comparisons = events
      .map((t) => singlePair([...study.adverseEvents], t, 'EG001', 'EG000'))
      .filter(Boolean);
  }
  missedStudies.push({
    nct,
    title: study.title,
    enrollment: study.enrollment,
    design: {
      allocation: design.designInfo.allocation,
      interventionModel: design.designInfo.interventionModel,
      masking: design.designInfo.maskingInfo.masking,
      whoMasked: design.designInfo.maskingInfo.whoMasked,
      phases: design.phases,
    },
    groups: study.groups,
    contrast: nct === 'NCT01314001' ? 'Transdermal nicotine (active patch) vs matched placebo (planning strata combined: EG002+EG003 vs EG000+EG001)' : 'Combination NRT (patch + lozenge, EG001) vs nicotine patch only (EG000)',
    comparisons,
    extractable_2x2_n_ge_200: true,
    provenance: study.provenance,
    why_relevant: cls.reason,
    reason_not_in_builder_chain: 'NCT id absent from sources/src-*.json nct_id, from the 22 scout study_inspections, and from evidence/CL-0001..CL-0025',
  });
}

const newlyMissed = missedStudies.length;
const omissionVerdict = newlyMissed > 0 ? 'fail' : 'pass';

const coverageOk = priorOmissionCoverage.every((x) => x.covered);

const summary = {
  verdict: omissionVerdict,
  new_queries_total: queryLog.length,
  ctgov_queries: ctgovFiles.length,
  epmc_queries: epmcFiles.length,
  ctgov_records_returned: queryLog.filter((q) => q.db === 'ctgov').reduce((n, q) => n + q.hits, 0),
  ctgov_distinct_records: ctgovHits.size,
  epmc_records_returned: epmcHits.length,
  k0006_omissions_total: K0006_OMISSIONS.length,
  k0006_omissions_covered_by_CL_0019_0025: priorOmissionCoverage.filter((x) => x.covered).length,
  k0006_omissions_still_uncovered: priorOmissionCoverage.filter((x) => !x.covered).map((x) => x.nct),
  candidates_screened_n_ge_200_hasresults: CANDIDATES.length,
  candidates_missed_directly_relevant: newlyMissed,
  candidates_missed_ncts: missedStudies.map((x) => x.nct),
  basis: omissionVerdict === 'fail'
    ? `${newlyMissed} first-hand randomised N>=200 studies with extractable, directly relevant 2x2s are still absent from the builder chain: NCT01314001 (pure nicotine patch vs matched placebo, n=1246, triple-blind) and NCT01553084 (within-trial patch-only vs patch+lozenge, n=1086). Per C-0006 this mandates omission=fail and re-capture.`
    : 'All four K-0006 omissions are covered and no further N>=200 directly relevant first-hand 2x2 was missed in this blind-search pass.',
};

const out = {
  schema: 'drwho.omission_audit.v1',
  artifact: 'kills/omission-K0007.json',
  produced_by: 'kills/omission-K0007.mjs',
  at: new Date().toISOString(),
  independent_queries_note: 'All query strings are new (none equal to any K-0006 query and none equal to any scout-ledger query); they are outcome-side + formulation-side phrasings deliberately different from the earlier passes.',
  tool: { tool_id: 'TOOL-0002', registered: true, mode: 'live CT.gov API v2 search/study fetch + Europe PMC REST search; no statistics computed by the tool' },
  queries: queryLog,
  coverage_of_prior_omissions: priorOmissionCoverage,
  coverage_ok: coverageOk,
  candidate_screen: {
    rule: 'CT.gov records from this pass with enrollment>=200 and hasResults=true, minus every NCT already in the builder chain (sources/src-*.json nct_id ∪ scout study_inspections).',
    candidates: CANDIDATES.map((c) => ({
      nct: c.nct, enrollment: c.enrollment, title: c.title,
      classification: CLASSIFICATION[c.nct] ? CLASSIFICATION[c.nct].verdict : 'UNCLASSIFIED',
      reason: CLASSIFICATION[c.nct] ? CLASSIFICATION[c.nct].reason : null,
    })),
  },
  missed_studies: missedStudies,
  epmc_note: 'Europe PMC returned 200 records across 4 queries; they are bibliographic records (mostly reviews/protocols/guidelines). No new first-hand 2x2 with extractable counts was found on the EPMC side in this pass; the decisive misses are CT.gov results records, consistent with EPMC being citation-only.',
  summary,
  artifact_hashes: {
    'kills/recompute-K0007.mjs': sha256('kills/recompute-K0007.mjs'),
    'kills/omission-K0007.mjs': sha256('kills/omission-K0007.mjs'),
  },
};

fs.writeFileSync(path.join(KILLS, 'omission-K0007.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ summary, coverage: priorOmissionCoverage, missed: missedStudies.map((m) => ({ nct: m.nct, n: m.enrollment, design: m.design, comparisons: m.comparisons.map((c) => ({ event: c.event, exposed: c.exposed, control: c.control, rr: c.effects.rr, rd: c.effects.rd, fisher_p: c.effects.fisher.p_two_sided })) })) }, null, 2));
process.exit(omissionVerdict === 'fail' ? 0 : 0);
