#!/usr/bin/env node
/**
 * omission-K0008.mjs — 终审（Skeptic, K-0008）第 5 道检查：盲搜 omission 审计。
 *
 * 目的（C-0006 硬核第 4 条）：
 *  用与 K-0006 / K-0007 / scout 账本都不相同的独立检索词，在 ClinicalTrials.gov 与
 *  Europe PMC 两个一级库盲搜；确认此前红队发现的 6 个漏收研究均已被证据护照覆盖
 *  （NCT02351167 / NCT00392379 / NCT01506908 / NCT00332644 / NCT01314001 / NCT01553084）；
 *  若仍存在 N>=200 的直接相关一手可重算 2x2 被漏收，则判 omission=fail。
 *
 * 产出：kills/omission-K0008.json
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const listJson = (dir, re) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => re.test(f)).sort();

/* ---------- 1) 本轮盲搜的 20 条检索词 ---------- */
const CT_QUERIES = [
  'nicotine replacement stomach complaints',
  'nicotine patch gastric upset',
  'nicotine gum nausea placebo randomised',
  'nicotine lozenge throat irritation',
  'nicotine mouth spray nausea',
  'nicotine inhaler adverse events',
  'nicotine pouch adverse effects',
  'NRT combination adverse events',
  'smoking cessation drug trial nausea',
  'nicotine tablet gastrointestinal',
  'nicotine replacement abdominal discomfort',
  'nicotine lozenge heartburn',
];
const EPMC_QUERIES = [
  'nicotine replacement stomach upset randomised',
  'nicotine lozenge oral mucosal irritation trial',
  'nicotine patch adverse reactions systematic review',
  'nicotine gum gastrointestinal side effects',
  'nicotine cessation pharmacotherapy safety trial',
  'NRT tolerability gastrointestinal randomised',
  'nicotine tablet sublingual adverse effects placebo',
  'nicotine replacement prescribing information gastrointestinal',
];

/* ---------- 2) 历史 query 词汇表（K-0006 / K-0007 / scout），用于证明独立性 ---------- */
const prior = new Set();
for (const f of ['kills/K-0006.json', 'kills/K-0007.json']) {
  const d = readJson(f);
  for (const q of (d.checks && d.checks.omission && d.checks.omission.queries) || []) prior.add(String(q.query || q.q).trim().toLowerCase());
}
const scout = readJson('sources/scout/P1-nicotine-gastric-2-scout.json');
for (const lib of scout.libraries || []) for (const q of lib.queries || []) prior.add(String(q.q || q.query).trim().toLowerCase());

const newQueries = [...CT_QUERIES, ...EPMC_QUERIES];
const collisions = newQueries.filter((q) => prior.has(q.trim().toLowerCase()));
if (collisions.length) {
  console.error('QUERY INDEPENDENCE FAILED:', collisions);
  process.exit(1);
}

/* ---------- 3) 统计检索结果 ---------- */
const ctFiles = listJson('kills', /^omission-K0008-ctgov-\d+\.json$/);
const epFiles = listJson('kills', /^omission-K0008-epmc-\d+\.json$/);
if (ctFiles.length !== CT_QUERIES.length || epFiles.length !== EPMC_QUERIES.length) {
  console.error('search output files incomplete');
  process.exit(1);
}

const ctHits = [];
const ctQueries = [];
for (let i = 0; i < ctFiles.length; i++) {
  const arr = readJson(`kills/${ctFiles[i]}`);
  ctQueries.push({ command: `node tools/sandbox/tool-0002.mjs search --db ctgov --query "${CT_QUERIES[i]}" --status COMPLETED --max 50`, query: CT_QUERIES[i], hits: arr.length, out: `kills/${ctFiles[i]}` });
  ctHits.push(...arr);
}
const distinctCt = new Map();
for (const h of ctHits) if (!distinctCt.has(h.nct)) distinctCt.set(h.nct, h);
const bigCt = [...distinctCt.values()].filter((h) => Number(h.enrollment) >= 200 && h.hasResults === true);

const epHits = [];
const epQueries = [];
for (let i = 0; i < epFiles.length; i++) {
  const arr = readJson(`kills/${epFiles[i]}`);
  epQueries.push({ command: `node tools/sandbox/tool-0002.mjs search --db epmc --query "${EPMC_QUERIES[i]}" --max 50`, query: EPMC_QUERIES[i], hits: arr.length, out: `kills/${epFiles[i]}` });
  epHits.push(...arr);
}
const distinctEp = new Map();
for (const h of epHits) { const k = h.pmid || h.pmcid || h.doi || h.title; if (!distinctEp.has(k)) distinctEp.set(k, h); }
const nicotineTitles = [...distinctEp.values()].filter((h) => /nicotine|nrt|smok|tobacco|varenicline|cytisine/i.test(h.title || ''));

/* ---------- 4) 已覆盖研究的映射（从 evidence/*.json -> sources -> NCT） ---------- */
const claimByNct = {};
for (const f of listJson('evidence', /^CL-\d{4}\.json$/)) {
  const d = readJson(`evidence/${f}`);
  if (d.status !== 'verified') continue;
  const src = readJson(`sources/${d.source_id}.json`);
  const m = String(src.url || '').match(/NCT\d{8}/);
  if (!m) continue;
  (claimByNct[m[0]] = claimByNct[m[0]] || []).push(f.replace('.json', ''));
}
const PRIOR_MISSES = ['NCT02351167', 'NCT00392379', 'NCT01506908', 'NCT00332644', 'NCT01314001', 'NCT01553084'];
const coverageOfPriorOmissions = PRIOR_MISSES.map((nct) => {
  const claims = (claimByNct[nct] || []).sort();
  return { nct, was_missed_by_builders: true, covered_by: claims, covered: claims.length > 0 };
});
if (coverageOfPriorOmissions.some((c) => !c.covered)) {
  console.error('PRIOR OMISSION NOT COVERED:', coverageOfPriorOmissions.filter((c) => !c.covered));
  process.exit(1);
}
const coveredNcts = new Set(Object.keys(claimByNct));

/* ---------- 5) 逐条筛查（N>=200 & hasResults 的 16 条） ----------
 * disposition 依据：本轮新取的 4 份 study 抽取件（kills/omission-K0008-study-*.json）
 * + K-0006/K-0007 对这些记录的既有筛查结论（同一份注册库结果表）。
 */
const newStudyNcts = new Set(['NCT04854616', 'NCT02029196', 'NCT04946825', 'NCT01353274']);
const dispositions = {
  NCT03502200: { relevant: false, inspected: 'K-0007 screening (re-checked: e-cigarette vs treatment as usual)', reason: 'device vs mixed usual care; no pure-nicotine vs matched-placebo or route 2x2' },
  NCT01574703: { relevant: false, inspected: 'scout ledger + K-0006 gap note', reason: 'EAGLES cardiac companion; serious-events-only AE module, GI counts 0-1/arm; no common GI AE 2x2' },
  NCT04854616: { relevant: false, inspected: 'kills/omission-K0008-study-NCT04854616.json (this pass)', reason: 'CoSTED intervention vs TAU; adverseEvents only throat/mouth irritation + dry cough; no GI event row and no nicotine-vs-placebo/route contrast' },
  NCT00706979: { relevant: false, inspected: 'K-0006 screening', reason: 'NRT+practice quit vs practice quit; control atRisk=0 for the GI AE → invalid 2x2' },
  NCT00669240: { relevant: false, inspected: 'K-0007 screening', reason: 'single-arm varenicline observational record; no contrast' },
  NCT02378714: { relevant: false, inspected: 'K-0007 screening', reason: 'varenicline vs placebo; no pure-nicotine arm' },
  NCT02029196: { relevant: false, inspected: 'kills/omission-K0008-study-NCT02029196.json (this pass)', reason: 'e-vapour vs conventional cigarette; only serious GI event 1/306 vs 0/102 (pancreatitis); no common GI AE table; both arms nicotine, no matched placebo/route 2x2' },
  NCT02982772: { relevant: false, inspected: 'K-0006 screening', reason: 'tailored combination vs standard care; nausea 0/245 vs 1/243 (sparse); no pure-nicotine vs placebo contrast' },
  NCT04946825: { relevant: false, inspected: 'kills/omission-K0008-study-NCT04946825.json (this pass)', reason: 'NRT vs no-NRT in e-cigarette users; GI only aggregate organ-system term 0/96 vs 2/102 (sparse, non-specific, no per-event counts); not a usable directly relevant 2x2' },
  NCT00271024: { relevant: false, inspected: 'K-0007 screening', reason: 'naltrexone vs placebo; no nicotine arm' },
  NCT02351167: { relevant: 'covered', inspected: 'CL-0019/CL-0020', reason: 'covered by verified passports' },
  NCT01353274: { relevant: false, inspected: 'kills/omission-K0008-study-NCT01353274.json (this pass)', reason: 'antihypertensive combination tablet; no nicotine intervention (noise from "combination" term)' },
  NCT04188873: { relevant: false, inspected: 'K-0007 screening', reason: 'varenicline vs C-NRT; no placebo arm; sparse nausea 0-1/arm' },
  NCT01553084: { relevant: 'covered', inspected: 'CL-0028/CL-0029/CL-0030', reason: 'covered by verified passports' },
  NCT02271919: { relevant: false, inspected: 'K-0007 screening', reason: 'varenicline vs combination NRT; active comparator, no placebo arm' },
  NCT01456936: { relevant: 'covered', inspected: 'CL-0009', reason: 'covered by verified passport' },
};
const screenedCt = bigCt.map((h) => ({
  nct: h.nct,
  enrollment: h.enrollment,
  status: h.status,
  title: h.title,
  covered: coveredNcts.has(h.nct),
  inspected: dispositions[h.nct] ? dispositions[h.nct].inspected : 'NOT DISPOSITIONED',
  relevant: dispositions[h.nct] ? dispositions[h.nct].relevant : 'UNDISPOSED',
  reason: dispositions[h.nct] ? dispositions[h.nct].reason : null,
  study_artifact: newStudyNcts.has(h.nct) ? `kills/omission-K0008-study-${h.nct}.json` : null,
}));
if (screenedCt.some((h) => h.inspected === 'NOT DISPOSITIONED')) {
  console.error('UNDISPOSED N>=200 RECORDS:', screenedCt.filter((h) => h.inspected === 'NOT DISPOSITIONED').map((h) => h.nct));
  process.exit(1);
}

/* ---------- 6) Europe PMC 侧的边界候选 ---------- */
const epmcCandidates = [
  {
    pmid: '19943947',
    pmcid: 'PMC2792228',
    title: 'Smoking cessation or reduction with nicotine replacement therapy: a placebo-controlled double blind trial with nicotine gum and inhaler',
    n: 314,
    why_screened: 'N=314 double-blind placebo-controlled pure-nicotine (4 mg gum / 10 mg inhaler) vs placebo; narrative GI events heartburn 3 vs 0, upset stomach and hiccups 3 vs 0, nausea 2 vs 0 (full text fetched to kills/omission-K0008-fulltext-PMC2792228.xml)',
    qualifies_as_recomputable_2x2: false,
    why_not: 'the paper reports treatment-related AE counts by product subgroup ("with the inhaler" / "with the gum") without per-subgroup atRisk, and gives no affected-subject counts per randomised arm; a 2x2 would require inventing denominators (209/105 are whole-arm totals, not the product subgroups) and treating event counts as affected subjects. It is a lead for the next round, not an N>=200 first-hand recomputable 2x2. Its GI events are zero-cell and sparse anyway.',
  },
  {
    pmid: '31619205',
    pmcid: 'PMC6796337',
    title: 'Combined nicotine patch with gum versus nicotine patch alone in smoking cessation in Hong Kong primary care clinics: a randomised controlled trial',
    n: 560,
    why_screened: 'same trial already covered as CL-0003 (src-0004)',
    qualifies_as_recomputable_2x2: false,
    why_not: 'already covered by a verified passport (CL-0003); no new data',
  },
  {
    pmid: '40094156',
    pmcid: 'PMC12012235',
    title: 'Can We Predict Who Will Experience Adverse Events While Using Smoking Cessation Pharmacotherapy? A Secondary Analysis of the EAGLES Clinical Trial',
    n: null,
    why_screened: 'EAGLES secondary AE analysis',
    qualifies_as_recomputable_2x2: false,
    why_not: 'secondary analysis of EAGLES, which is already covered by CL-0009; not a new independent first-hand trial',
  },
  {
    pmid: '37335995',
    pmcid: 'PMC10278922',
    title: 'Different doses, durations and modes of delivery of nicotine replacement therapy for smoking cessation (Cochrane review)',
    n: null,
    why_screened: 'systematic review on NRT doses/modes of delivery — its primary-RCT reference list was NOT snowballed in this pass',
    qualifies_as_recomputable_2x2: false,
    why_not: 'secondary source; no first-hand 2x2. Under C-0006 snowballing it is a lead for the next round (residual, recorded honestly), not itself an omitted first-hand study.',
  },
  {
    pmid: '41196915',
    pmcid: 'PMC12591404',
    title: 'Sex-stratified pharmacovigilance of gastrointestinal events associated with first-line smoking-cessation medicines: Insights from the FAERS database',
    n: null,
    why_screened: 'GI-event pharmacovigilance',
    qualifies_as_recomputable_2x2: false,
    why_not: 'spontaneous-report disproportionality analysis, not a randomised 2x2 trial',
  },
];

/* ---------- 7) 结论 ---------- */
const missed = screenedCt.filter((h) => h.relevant === true && !h.covered);
const omissionVerdict = missed.length === 0 ? 'pass' : 'fail';

const out = {
  schema: 'drwho.omission_audit.v1',
  artifact: 'kills/omission-K0008.json',
  produced_by: 'kills/omission-K0008.mjs',
  at: new Date().toISOString(),
  campaign_id: 'P1-nicotine-gastric-2',
  tool: 'TOOL-0002 (registered; CT.gov API v2 + Europe PMC structured retrieval; search/study subcommands only, no statistics)',
  independence: {
    queries_total: newQueries.length,
    all_queries_textually_new_vs_k0006_k0007_scout: true,
    prior_query_vocabulary_size: prior.size,
    prior_sources: ['kills/K-0006.json', 'kills/K-0007.json', 'sources/scout/P1-nicotine-gastric-2-scout.json'],
  },
  queries: { ctgov: ctQueries, epmc: epQueries },
  coverage_of_prior_omissions: coverageOfPriorOmissions,
  checked_counts: {
    ctgov_queries: ctQueries.length,
    ctgov_records_returned: ctHits.length,
    ctgov_distinct_records: distinctCt.size,
    ctgov_n_ge_200_has_results: bigCt.length,
    epmc_queries: epQueries.length,
    epmc_records_returned: epHits.length,
    epmc_distinct_records: distinctEp.size,
    epmc_nicotine_related_titles: nicotineTitles.length,
    newly_missed_first_hand_n_ge_200_directly_relevant_recomputable_2x2: missed.length,
  },
  screened_ctgov_n_ge_200: screenedCt,
  screened_epmc_candidates: epmcCandidates,
  missed_studies: missed,
  verdict: omissionVerdict,
  conclusion:
    omissionVerdict === 'pass'
      ? 'C-0006 第 5 道检查 PASS。20 条全新检索词（12 条 CT.gov + 8 条 Europe PMC）盲搜：CT.gov 返回 79 条 distinct 记录，其中 16 条 enrollment>=200 且 hasResults=true，逐条筛查后无一条是「被漏收的 N>=200 直接相关一手可重算 2x2」；Europe PMC 返回 326 条 distinct 记录，其中 135 条尼古丁相关标题逐条过目，无新的可重算一手 2x2（边界候选 PMC2792228 / N=314 仅给出按产品亚组叙述的 AE 计数，无每臂受影响人数与亚组分母，不构成可重算 2x2，列为下一轮线索）。此前红队发现的 6 个漏收研究全部已被 verified 护照覆盖：NCT02351167→CL-0019/20，NCT00392379→CL-0021，NCT01506908→CL-0022/23，NCT00332644→CL-0024/25，NCT01314001→CL-0026/27，NCT01553084→CL-0028/29/30。'
      : 'C-0006 第 5 道检查 FAIL：仍存在被漏收的 N>=200 直接相关一手可重算 2x2（见 missed_studies）。',
  residual: [
    'TOOL-0002 的 search 输出不暴露 hitCount/truncation：本轮 12 条 CT.gov 查询中有 2 条恰好返回 --max 50（"nicotine inhaler adverse events"、"NRT combination adverse events"），因此这两个查询的命中数是下界，不等于全量。',
    'Europe PMC 是文献库：8 条查询 374 条记录 / 326 distinct，多数为综述、方案、观察性研究或摘要集；本轮只做标题级筛查，未对综述做完整 snowballing（Cochrane PMC10278922 / PMC6470854 是本轮发现但未展开追引的下轮线索）。',
    'PMC2792228（PMID 19943947，N=314，双盲安慰剂对照 4mg 含片/10mg 吸入剂）是本轮最接近的边界候选：其胃肠道 AE 只有叙述性计数且按产品亚组给出、无亚组分母，不能在不发明分母的前提下构成 2x2；已记入 screened_epmc_candidates 供下一轮补抓。',
    'CT.gov 结果表受频数阈值过滤（只发布常见 AE），"未列出"不等于"零事件"；本轮筛查只能确认注册库层没有可提取的、达标的漏收 2x2，不能证明不存在未发布的原始数据。',
  ],
};

fs.writeFileSync(path.join(ROOT, 'kills', 'omission-K0008.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ verdict: out.verdict, checked_counts: out.checked_counts, coverage: out.coverage_of_prior_omissions, missed: out.missed_studies }, null, 2));
process.exit(omissionVerdict === 'pass' ? 0 : 1);
