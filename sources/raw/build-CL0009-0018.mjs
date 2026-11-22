#!/usr/bin/env node
/**
 * Deterministic builder for the P1-2 / T-0028 evidence chain.
 *
 * Inputs (all already fetched, kept verbatim under sources/raw/):
 *   sources/raw/NCT01456936-study.json      TOOL-0002 study output (canonical JSON)
 *   sources/raw/NCT01456936-protocol.json   CT.gov v2 protocolSection response (design)
 *   sources/raw/NCT02355665-study.json      TOOL-0002 study output
 *   sources/raw/NCT02355665-protocol-full.json  CT.gov v2 protocolSection response (route)
 *   sources/raw/NCT00682461-study.json      TOOL-0002 study output
 *   sources/raw/NCT00682461-protocol.json   CT.gov v2 protocolSection response (design)
 *   sources/raw/NCT01509586-study.json      TOOL-0002 study output
 *   sources/raw/NCT01509586-protocol.json   CT.gov v2 protocolSection response (design)
 *   sources/raw/ncbi-pmc-7012347.xml        PMC full-text XML (PMID 31658113)
 *   sources/raw/ncbi-pmc-3467658.xml        PMC full-text XML (PMID 23015605)
 *   sources/raw/ncbi-pmc-10358817.xml       PMC full-text XML (PMID 37485406)
 *
 * Outputs:
 *   sources/src-0009 .. src-0019
 *   evidence/verify-CL-0009 .. verify-CL-0016 (+ result files)
 *   evidence/CL-0009 .. CL-0018
 *
 * The builder asserts every text_span is a verbatim substring of its source text
 * before writing, and computes the sparse_underpowered flag by the judge rule
 * (min(n1,n2)<20 or RR CI upper/lower > 10).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { computeResult, canonicalJson } from '../../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const WS = path.resolve(HERE, '..', '..');
const RAW = path.join(WS, 'sources', 'raw');
const SRC = path.join(WS, 'sources');
const EV = path.join(WS, 'evidence');

const sha256 = (text) => 'sha256:' + crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const writeJson = (abs, doc) => fs.writeFileSync(abs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
const readRaw = (name) => fs.readFileSync(path.join(RAW, name), 'utf8');
const studyOf = (name) => JSON.parse(readRaw(name));

function eventObjectSpan(studyText, term) {
  const j = JSON.parse(studyText);
  const ev = j.adverseEvents.find((e) => e.term === term);
  if (!ev) throw new Error('event not found: ' + term);
  const span = JSON.stringify(ev);
  if (!studyText.includes(span)) throw new Error('event span not verbatim: ' + term);
  return { span, event: ev };
}
function excerpt(xml, startNeedle, endNeedle) {
  const i = xml.indexOf(startNeedle);
  if (i < 0) throw new Error('start not found: ' + startNeedle.slice(0, 40));
  const j = xml.indexOf(endNeedle, i);
  if (j < 0) throw new Error('end not found for: ' + startNeedle.slice(0, 40));
  return xml.slice(i, j + endNeedle.length);
}
function summarize(a, b, c, d, label) {
  const s = computeResult([{ study: label, a, b, c, d }]).results.studies[0];
  const rrCi = s.rr.ci95;
  return {
    s,
    n1: a + b,
    n2: c + d,
    rr: s.rr.estimate,
    rrci: rrCi,
    or: s.or.estimate,
    orci: s.or.ci95,
    rd: s.rd.estimate,
    rdci: s.rd.ci95,
    p: s.fisher.p_two_sided,
    sparse: Math.min(a + b, c + d) < 20 || (rrCi[1] / rrCi[0]) > 10,
  };
}
const f3 = (x) => x.toFixed(3);
const f4 = (x) => x.toFixed(4);
const f4s = (x) => (x >= 0 ? '+' : '\u2212') + Math.abs(x).toFixed(4);
const pTxt = (p) => (p < 0.001 ? p.toPrecision(3) : p.toFixed(3));
const pct = (k, n) => ((k / n) * 100).toFixed(2);

function standardClaim({ design, exposed, control, outcome, a, b, c, d, id, extra }) {
  const r = summarize(a, b, c, d, id + ' ' + outcome);
  if ((r.s.flags || []).length > 0) throw new Error(id + ' unexpected sparse flags ' + JSON.stringify(r.s.flags));
  return {
    r,
    claim:
      `在 ${design} 中，${exposed} 与 ${control} 的${outcome}报告数：${a}/${r.n1}（${pct(a, r.n1)}%）vs ${c}/${r.n2}（${pct(c, r.n2)}%）。` +
      `本地重算 RR=${f3(r.rr)}（95% CI ${f3(r.rrci[0])}\u2013${f3(r.rrci[1])}），OR=${f3(r.or)}（${f3(r.orci[0])}\u2013${f3(r.orci[1])}），` +
      `RD=${f4s(r.rd)}（${f4(r.rdci[0])}\u2013${f4(r.rdci[1])}），Fisher 精确双侧 p=${pTxt(r.p)}。${extra || ''}`,
  };
}

/* ------------------------------------------------------------------ sources */
const sources = [];

const eaglesStudyText = readRaw('NCT01456936-study.json');
const eaglesStudy = studyOf('NCT01456936-study.json');
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0009',
  title: eaglesStudy.title,
  url: eaglesStudy.provenance.url,
  canonical_url: 'https://clinicaltrials.gov/study/NCT01456936',
  nct_id: 'NCT01456936',
  fetched_at: eaglesStudy.provenance.fetched_at,
  source_status: 'fetched',
  access_note:
    'TOOL-0002 (registered, level A_new_data) `study --db ctgov --id NCT01456936` output. text is the tool\'s canonical normalized JSON of the ClinicalTrials.gov API v2 resultsSection response; raw response bytes are cached at tools/sandbox/cache/NCT01456936.json with raw_sha256 ' +
    eaglesStudy.provenance.raw_sha256 +
    '. Contains eventGroups EG000-EG003 (Varenicline / Bupropion / NRT Patch / Placebo) and event-level atRisk.',
  text: eaglesStudyText,
});

const eaglesProtocolText = readRaw('NCT01456936-protocol.json');
const eaglesProtocol = JSON.parse(eaglesProtocolText);
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0010',
  title: eaglesProtocol.protocolSection.identificationModule.briefTitle,
  url: 'https://clinicaltrials.gov/api/v2/studies/NCT01456936?fields=NCTId,BriefTitle,protocolSection.armsInterventionsModule,protocolSection.designModule',
  canonical_url: 'https://clinicaltrials.gov/study/NCT01456936',
  nct_id: 'NCT01456936',
  fetched_at: '2026-11-22T15:53:16+08:00',
  source_status: 'fetched',
  access_note:
    'Direct GET of ClinicalTrials.gov API v2 protocolSection (TOOL-0002 study only passes resultsSection through, and its validity_domain excludes protocol fields). text is the verbatim response body: designModule masking=DOUBLE and armsInterventionsModule with "Triple dummy placebo for each treatment arm"; the placebo arm description states blinded placebos are provided for varenicline, bupropion and transdermal nicotine patch (NRT).',
  text: eaglesProtocolText,
});

const msprayStudyText = readRaw('NCT02355665-study.json');
const msprayStudy = studyOf('NCT02355665-study.json');
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0011',
  title: msprayStudy.title,
  url: msprayStudy.provenance.url,
  canonical_url: 'https://clinicaltrials.gov/study/NCT02355665',
  nct_id: 'NCT02355665',
  fetched_at: msprayStudy.provenance.fetched_at,
  source_status: 'fetched',
  access_note:
    'TOOL-0002 `study --db ctgov --id NCT02355665` output; raw response cached at tools/sandbox/cache/NCT02355665.json with raw_sha256 ' +
    msprayStudy.provenance.raw_sha256 +
    '. Event groups EG000 Placebo / EG001 Nicotine; common-AE table with event-level atRisk.',
  text: msprayStudyText,
});

const msprayProtocolText = readRaw('NCT02355665-protocol-full.json');
const msprayProtocol = JSON.parse(msprayProtocolText);
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0012',
  title: msprayProtocol.protocolSection.identificationModule.briefTitle,
  url: 'https://clinicaltrials.gov/api/v2/studies/NCT02355665?fields=NCTId,BriefTitle,protocolSection',
  canonical_url: 'https://clinicaltrials.gov/study/NCT02355665',
  nct_id: 'NCT02355665',
  fetched_at: '2026-11-22T15:53:26+08:00',
  source_status: 'fetched',
  access_note:
    'Direct GET of ClinicalTrials.gov API v2 protocolSection (route confirmation required by T-0028; TOOL-0002 does not expose protocol fields). text is the verbatim response body. Route evidence inside the text: armsInterventionsModule labels the experimental arm "Nicotine" with description "Nicotine Spray"; referencesModule cites "Efficacy and Safety of a Nicotine Mouth Spray for Smoking Cessation: A Randomized, Multicenter, Controlled Study in a Naturalistic Setting" (Nides et al., Nicotine Tob Res 2020); secondary safety outcomes include visual mouth inspection of buccal and sublingual mucosa. Design: RANDOMIZED, PARALLEL, masking TRIPLE.',
  text: msprayProtocolText,
});

const oralStudyText = readRaw('NCT00682461-study.json');
const oralStudy = studyOf('NCT00682461-study.json');
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0013',
  title: oralStudy.title,
  url: oralStudy.provenance.url,
  canonical_url: 'https://clinicaltrials.gov/study/NCT00682461',
  nct_id: 'NCT00682461',
  fetched_at: oralStudy.provenance.fetched_at,
  source_status: 'fetched',
  access_note:
    'TOOL-0002 `study --db ctgov --id NCT00682461` output; raw response cached at tools/sandbox/cache/NCT00682461.json with raw_sha256 ' +
    oralStudy.provenance.raw_sha256 +
    '. Event groups EG000 "Nicotine Mouth Strip (2.5 mg)" / EG001 "Nicotine Lozenge (2.0 mg)"; oral-tolerability AE table with per-arm atRisk=100.',
  text: oralStudyText,
});

const oralProtocolText = readRaw('NCT00682461-protocol.json');
const oralProtocol = JSON.parse(oralProtocolText);
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0014',
  title: oralProtocol.protocolSection.identificationModule.briefTitle,
  url: 'https://clinicaltrials.gov/api/v2/studies/NCT00682461?fields=NCTId,BriefTitle,protocolSection.armsInterventionsModule,protocolSection.designModule,protocolSection.descriptionModule',
  canonical_url: 'https://clinicaltrials.gov/study/NCT00682461',
  nct_id: 'NCT00682461',
  fetched_at: '2026-11-22T15:58:53+08:00',
  source_status: 'fetched',
  access_note:
    'Direct GET of ClinicalTrials.gov API v2 protocolSection. text is the verbatim response body: designModule RANDOMIZED / PARALLEL / masking NONE / PHASE1; arms are "Marketed formulation" (ACTIVE_COMPARATOR, marketed NRT product) vs "prototype" (EXPERIMENTAL, nicotine prototype). The resultsSection event-group titles shown in src-0013 name the two oral dosage forms (mouth strip 2.5 mg vs lozenge 2.0 mg).',
  text: oralProtocolText,
});

const smokelessStudyText = readRaw('NCT01509586-study.json');
const smokelessStudy = studyOf('NCT01509586-study.json');
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0015',
  title: smokelessStudy.title,
  url: smokelessStudy.provenance.url,
  canonical_url: 'https://clinicaltrials.gov/study/NCT01509586',
  nct_id: 'NCT01509586',
  fetched_at: smokelessStudy.provenance.fetched_at,
  source_status: 'fetched',
  access_note:
    'TOOL-0002 `study --db ctgov --id NCT01509586` output; raw response cached at tools/sandbox/cache/NCT01509586.json with raw_sha256 ' +
    smokelessStudy.provenance.raw_sha256 +
    '. Event groups EG000 "PREP (Potentially Reduced Exposure Product) Group" / EG001 "Cigarette Group"; common-AE table with event-level atRisk.',
  text: smokelessStudyText,
});

const smokelessProtocolText = readRaw('NCT01509586-protocol.json');
const smokelessProtocol = JSON.parse(smokelessProtocolText);
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0016',
  title: smokelessProtocol.protocolSection.identificationModule.briefTitle,
  url: 'https://clinicaltrials.gov/api/v2/studies/NCT01509586?fields=NCTId,BriefTitle,protocolSection.armsInterventionsModule,protocolSection.designModule,protocolSection.descriptionModule',
  canonical_url: 'https://clinicaltrials.gov/study/NCT01509586',
  nct_id: 'NCT01509586',
  fetched_at: '2026-11-22T15:58:54+08:00',
  source_status: 'fetched',
  access_note:
    'Direct GET of ClinicalTrials.gov API v2 protocolSection. text is the verbatim response body: designModule RANDOMIZED / PARALLEL / masking NONE; PREP intervention description = "a smokeless, spit-free tobacco product" (provides both nicotine and tobacco in pouch form); comparison arm is the smokers\' own cigarettes (NO_INTERVENTION).',
  text: smokelessProtocolText,
});

/* ---- PMC7012347 (PMID 31658113): nicotine mint lozenge vs placebo, Table 3 */
const lozengeXml = readRaw('ncbi-pmc-7012347.xml');
const lozengeTable = excerpt(lozengeXml, '<table-wrap id="T3"', '</table-wrap>');
const lozengeHeadStart = lozengeTable.indexOf('<thead>');
const nauseaRowEnd = lozengeTable.indexOf('>Nausea</td>', lozengeHeadStart);
const nauseaRowClose = lozengeTable.indexOf('</tr>', nauseaRowEnd) + '</tr>'.length;
const lozengeSpan = lozengeTable.slice(lozengeHeadStart, nauseaRowClose);
for (const token of ['Nicotine (n\u2009=\u2009241)', 'Placebo (n\u2009=\u2009242)', 'Nicotine (n\u2009=\u2009119)', 'Placebo (n\u2009=\u2009118)', 'Nausea']) {
  if (!lozengeSpan.includes(token)) throw new Error('lozenge span missing ' + token);
}
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0017',
  title: 'A Multicenter, Randomized, Double-blind, Parallel, Placebo-controlled Clinical Study to Evaluate the Efficacy and Safety of a Nicotine Mint Lozenge (2 and 4 mg) in Smoking Cessation.',
  url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=7012347&retmode=xml',
  canonical_url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7012347/',
  pmid: '31658113',
  doi: '10.1097/adm.0000000000000547',
  fetched_at: '2026-11-22T15:56:41+08:00',
  source_status: 'fetched',
  access_note:
    'PMC full-text XML fetched via NCBI E-utilities efetch (db=pmc&id=7012347). text is a verbatim excerpt: the complete Table 3 "Adverse Events by Preferred Term" table-wrap, including the arm headers (2 mg stratum Nicotine n=241 / 2 mg Placebo n=242; 4 mg stratum Nicotine n=119 / 4 mg Placebo n=118) and the Nausea row (15, 10, 7, 8). Randomized double-blind placebo-controlled trial.',
  text: lozengeTable,
});

/* ---- PMC3467658 (PMID 23015605): crossover mouth spray vs lozenge */
const sprayXml = readRaw('ncbi-pmc-3467658.xml');
const sprayPara = excerpt(sprayXml, '<p>A total of 414 treatment-emergent adverse events', '</p>');
if (!sprayPara.includes('nausea (29, 4, 15)')) throw new Error('spray paragraph lacks nausea counts');
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0018',
  title: 'Effects of nicotine mouth spray on urges to smoke, a randomised clinical trial.',
  url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=3467658&retmode=xml',
  canonical_url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3467658/',
  pmid: '23015605',
  doi: '10.1136/bmjopen-2012-001618',
  fetched_at: '2026-11-22T15:56:42+08:00',
  source_status: 'fetched',
  access_note:
    'PMC full-text XML fetched via NCBI E-utilities efetch (db=pmc&id=3467658). text is a verbatim excerpt: the "Adverse events" paragraph of the results section. The study is a randomised CROSS-OVER trial (mouth spray 2 mg vs lozenge 2 mg or 4 mg) in 200 volunteer smokers; AE counts are "number of subjects reporting" per treatment with no independent per-arm denominator, so they cannot be turned into a valid 2x2.',
  text: sprayPara,
});

/* ---- PMC10358817 (PMID 37485406): gum vs patch, no GI counts */
const gumXml = readRaw('ncbi-pmc-10358817.xml');
const gumPara = excerpt(gumXml, '<p>The primary outcome of the smoking abstinence rate was less for the nicotine gum group', '</p>');
if (!gumPara.includes('side effect profile noticed as 2.0%')) throw new Error('gum paragraph lacks side-effect sentence');
sources.push({
  schema: 'drwho.source.v1',
  source_id: 'src-0019',
  title: 'Comparative evaluation of the efficacy of nicotine chewing gum and nicotine patches as nicotine replacement therapy using salivary cotinine levels as a biochemical validation measure.',
  url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=10358817&retmode=xml',
  canonical_url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10358817/',
  pmid: '37485406',
  doi: '10.4103/indianjpsychiatry.indianjpsychiatry_291_23',
  fetched_at: '2026-11-22T15:56:40+08:00',
  source_status: 'fetched',
  access_note:
    'PMC full-text XML fetched via NCBI E-utilities efetch (db=pmc&id=10358817). text is a verbatim excerpt of the results discussion paragraph. No nausea / dyspepsia / abdominal-pain / vomiting / reflux / heartburn counts exist anywhere in this full text (case-insensitive scan of the fetched XML); tolerability is reported only as "side effect profile noticed as 2.0%" plus patch-related skin itchiness and rashes.',
  text: gumPara,
});

assertUniqueSourceIds(sources);
for (const s of sources) {
  if (!s.text || !s.text.length) throw new Error('empty text: ' + s.source_id);
}
function assertUniqueSourceIds(arr) {
  const seen = new Set();
  for (const s of arr) {
    if (seen.has(s.source_id)) throw new Error('duplicate source id ' + s.source_id);
    seen.add(s.source_id);
  }
}
for (const s of sources) writeJson(path.join(SRC, s.source_id + '.json'), s);
console.log('wrote', sources.length, 'sources:', sources.map((s) => s.source_id).join(', '));

/* ------------------------------------------------------- verified passports */
const CTGOV = 'TOOL-0002';
const PASSPORTS = [
  {
    id: 'CL-0009',
    source_id: 'src-0009',
    studyText: eaglesStudyText,
    term: 'Nausea',
    a: 199, b: 1823, c: 137, d: 1877,
    design: 'EAGLES 随机双盲三模拟（triple-dummy）四臂试验（NCT01456936，实际入组 8144；两臂均同时服用对应口服安慰剂）',
    exposed: '纯经皮尼古丁贴片臂（NRT Patch，EG002，事件分析集 atRisk=2022）',
    control: '安慰剂臂（Placebo，EG003，事件分析集 atRisk=2014）',
    outcome: '恶心（Nausea）',
    extra: '这是双安慰剂/三模拟设计内部、无伐尼克兰或安非他酮活性成分混杂的纯尼古丁贴片 vs 安慰剂对比。',
    locator: { url: 'https://clinicaltrials.gov/study/NCT01456936', doi: null },
    cross_checks: [
      'TOOL-0001 已登记于 tools/registry.json；数表由 TOOL-0002（已登记，level A_new_data）从 ClinicalTrials.gov API v2 resultsSection 提取，raw_sha256 见 sources/src-0009.json 的 access_note',
      'a/b 取自 EG002（NRT Patch）的 affected/atRisk，c/d 取自 EG003（Placebo）；a+b=2022、c+d=2014 与事件级 atRisk 一致',
      '设计背景由 sources/src-0010.json 的 protocolSection 锚定：masking=DOUBLE，interventions 注明 "Triple dummy placebo for each treatment arm"',
      'text_span 写盘前用 String.includes 对 sources/src-0009.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes:
      '限制：resultsSection 受 frequencyThreshold（约 5%）过滤，只发布 11 个常见「other」AE；Dyspepsia / Abdominal pain / Reflux / Heartburn 未列出（见 scout 账本），因此本护照只覆盖恶心。登记库单次快照；EAGLES 由产业资助；AE 为自发报告。RR 显著但绝对差仅约 3.0 个百分点。',
  },
  {
    id: 'CL-0010',
    source_id: 'src-0011',
    studyText: msprayStudyText,
    term: 'Nausea',
    a: 59, b: 538, c: 26, d: 575,
    design: '随机、双盲、三盲（masking TRIPLE）、平行、安慰剂对照试验 NCT02355665（实际入组 1198）',
    exposed: '经口尼古丁口腔喷雾（Nicotine mouth spray，EG001，事件分析集 atRisk=597）',
    control: '匹配安慰剂喷雾（Placebo，EG000，事件分析集 atRisk=601）',
    outcome: '恶心（Nausea）',
    extra:
      '给药途径由 sources/src-0012.json 的 protocolSection 确认（手臂描述 "Nicotine Spray"；referencesModule 引用论文题为 "Efficacy and Safety of a Nicotine Mouth Spray..."；安全性结局含颊/舌下黏膜视检），属经口（口腔喷雾）制剂，不是经皮贴片。',
    locator: { url: 'https://clinicaltrials.gov/study/NCT02355665', doi: null },
    cross_checks: [
      'TOOL-0001 已登记；数表由 TOOL-0002 从 ClinicalTrials.gov API v2 resultsSection 提取，raw_sha256 见 sources/src-0011.json 的 access_note',
      'a/b 取自 EG001（Nicotine, atRisk=597），c/d 取自 EG000（Placebo, atRisk=601）；a+b=597、c+d=601 与事件级 atRisk 一致',
      '给药途径为「经口/口腔喷雾」而非经皮，依据 sources/src-0012.json 的 protocolSection（T-0028 要求先确认途径才可作为经口 vs 安慰剂证据）',
      'text_span 写盘前用 String.includes 对 sources/src-0011.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes:
      '限制：resultsSection 只发布达到频率阈值的常见 AE；serious GI 行只有 1 vs 0（稀疏，不可用）。产业资助（Johnson & Johnson / McNeil）。本对比回答「经口尼古丁喷雾 vs 匹配安慰剂」的恶心风险，不能外推到贴片。',
  },
  {
    id: 'CL-0011',
    source_id: 'src-0013',
    studyText: oralStudyText,
    term: 'Nausea',
    a: 11, b: 89, c: 14, d: 86,
    design: '随机、开放标签（masking NONE）、平行 I 期口腔耐受性试验 NCT00682461（n=200）',
    exposed: '尼古丁口腔薄膜 2.5 mg（Nicotine Mouth Strip，EG000，atRisk=100）',
    control: '尼古丁含片 2.0 mg（Nicotine Lozenge，EG001，atRisk=100）',
    outcome: '恶心（Nausea）',
    extra: '这是经口制剂之间的头对头对比，不能当作「经口 vs 贴片」的证据。',
    locator: { url: 'https://clinicaltrials.gov/study/NCT00682461', doi: null },
    cross_checks: [
      'TOOL-0001 已登记；数表由 TOOL-0002 从 ClinicalTrials.gov API v2 resultsSection 提取，raw_sha256 见 sources/src-0013.json 的 access_note',
      'a/b 取自 EG000（Mouth Strip, atRisk=100），c/d 取自 EG001（Lozenge, atRisk=100）；a+b=c+d=100',
      '设计（RANDOMIZED/PARALLEL/masking NONE/PHASE1）由 sources/src-0014.json 的 protocolSection 锚定',
      'text_span 写盘前用 String.includes 对 sources/src-0013.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes:
      '限制：开放标签（masking NONE）→ AE 报告可能受期望偏倚；每组仅 n=100、事件数 11 vs 14，统计功效低（按 C-0006 机械规则仍不构成 sparse：n≥20 且 RR CI 比值 4.39≤10，但解释时须说明功效有限）；两种经口剂型的剂量不同（2.5 mg vs 2.0 mg），非等剂量对比。',
  },
  {
    id: 'CL-0012',
    source_id: 'src-0015',
    studyText: smokelessStudyText,
    term: 'nausea',
    a: 93, b: 533, c: 82, d: 528,
    design: '随机、开放标签（masking NONE）、平行自然主义试验 NCT01509586（n=1236）',
    exposed: '无烟（非燃烧）口含烟草制品 PREP 组（EG000，atRisk=626）',
    control: '继续吸卷烟组（Cigarette Group，EG001，atRisk=610）',
    outcome: '恶心（nausea）',
    extra: '暴露是无烟烟草制品（smokeless, spit-free tobacco pouch，同时提供尼古丁与烟草），不是纯尼古丁，也不是 NRT 制剂。',
    locator: { url: 'https://clinicaltrials.gov/study/NCT01509586', doi: null },
    cross_checks: [
      'TOOL-0001 已登记；数表由 TOOL-0002 从 ClinicalTrials.gov API v2 resultsSection 提取，raw_sha256 见 sources/src-0015.json 的 access_note',
      'a/b 取自 EG000（PREP, atRisk=626），c/d 取自 EG001（Cigarette, atRisk=610）；a+b=626、c+d=610',
      '暴露性质（无烟、spit-free 烟草制品；对照组为不干预的继续吸烟）由 sources/src-0016.json 的 protocolSection 锚定',
      'text_span 写盘前用 String.includes 对 sources/src-0015.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes:
      '限制：暴露不是纯尼古丁（含烟草），且为开放标签、自然主义行为试验；对照组继续吸烟而非安慰剂，因此该对比只能读作「非燃烧烟草 vs 燃烧烟草」，不能当作「纯尼古丁 vs 无尼古丁」的证据。',
  },
  {
    id: 'CL-0013',
    source_id: 'src-0013',
    studyText: oralStudyText,
    term: 'Dyspepsia',
    a: 6, b: 94, c: 8, d: 92,
    design: '随机、开放标签（masking NONE）、平行 I 期口腔耐受性试验 NCT00682461（n=200）',
    exposed: '尼古丁口腔薄膜 2.5 mg（Nicotine Mouth Strip，EG000，atRisk=100）',
    control: '尼古丁含片 2.0 mg（Nicotine Lozenge，EG001，atRisk=100）',
    outcome: '消化不良（Dyspepsia）',
    extra: '经口 vs 经口，不能替代「经口 vs 贴片」。',
    locator: { url: 'https://clinicaltrials.gov/study/NCT00682461', doi: null },
    cross_checks: [
      'TOOL-0001 已登记；数表由 TOOL-0002 提取，raw_sha256 见 sources/src-0013.json 的 access_note',
      'a/b 取自 EG000，c/d 取自 EG001；a+b=c+d=100',
      'text_span 写盘前用 String.includes 对 sources/src-0013.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes: '限制：开放标签；事件数 6 vs 8 很小（RR CI 比值 7.71≤10，按机械规则非 sparse，但统计功效很低），只作方向性参考。',
  },
  {
    id: 'CL-0014',
    source_id: 'src-0015',
    studyText: smokelessStudyText,
    term: 'heartburn',
    a: 68, b: 558, c: 51, d: 559,
    design: '随机、开放标签（masking NONE）、平行自然主义试验 NCT01509586（n=1236）',
    exposed: '无烟（非燃烧）口含烟草制品 PREP 组（EG000，atRisk=626）',
    control: '继续吸卷烟组（Cigarette Group，EG001，atRisk=610）',
    outcome: '烧心（heartburn）',
    extra: '暴露是无烟烟草制品而非纯尼古丁。',
    locator: { url: 'https://clinicaltrials.gov/study/NCT01509586', doi: null },
    cross_checks: [
      'TOOL-0001 已登记；数表由 TOOL-0002 提取，raw_sha256 见 sources/src-0015.json 的 access_note',
      'a/b 取自 EG000，c/d 取自 EG001；a+b=626、c+d=610',
      'text_span 写盘前用 String.includes 对 sources/src-0015.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes: '限制：暴露含烟草、开放标签、对照为继续吸烟；不能当作纯尼古丁的胃食管反流证据。',
  },
  {
    id: 'CL-0015',
    source_id: 'src-0017',
    studyText: lozengeTable,
    span: lozengeSpan,
    a: 15, b: 226, c: 10, d: 232,
    design: '随机、双盲、平行、安慰剂对照薄荷尼古丁含片试验（PMID 31658113 / PMC7012347）低依赖层（2 mg 分层）',
    exposed: '尼古丁含片 2 mg（Nicotine，n=241）',
    control: '匹配安慰剂含片 2 mg（2 mg Placebo，n=242）',
    outcome: '恶心（Nausea）',
    extra: '经口（含片）vs 匹配安慰剂，属 H-0002 所需的经口-安慰剂 2×2。',
    locator: { url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7012347/', doi: '10.1097/adm.0000000000000547' },
    cross_checks: [
      'TOOL-0001 已登记；2×2 由 Table 3 表头分母（Nicotine n=241 / 2 mg Placebo n=242）与 Nausea 行（15 / 10）逐格读出；text_span 覆盖表头与 Nausea 行',
      'a+b=241、c+d=242 与表头 n 一致；未使用对照组一栏之外的任何数字',
      'text_span 写盘前用 String.includes 对 sources/src-0017.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes:
      '限制：单个随机双盲试验的 2 mg 分层；事件数 15 vs 10，统计功效有限（RR CI 比值 4.76≤10，按机械规则非 sparse）；试验为产业资助的注册研究。',
  },
  {
    id: 'CL-0016',
    source_id: 'src-0017',
    studyText: lozengeTable,
    span: lozengeSpan,
    a: 7, b: 112, c: 8, d: 110,
    design: '随机、双盲、平行、安慰剂对照薄荷尼古丁含片试验（PMID 31658113 / PMC7012347）高依赖层（4 mg 分层）',
    exposed: '尼古丁含片 4 mg（Nicotine，n=119）',
    control: '匹配安慰剂含片 4 mg（4 mg Placebo，n=118）',
    outcome: '恶心（Nausea）',
    extra: '经口（含片）vs 匹配安慰剂；与 CL-0015 属同一试验的独立 4 mg 分层随机化。',
    locator: { url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7012347/', doi: '10.1097/adm.0000000000000547' },
    cross_checks: [
      'TOOL-0001 已登记；2×2 由 Table 3 表头分母（Nicotine n=119 / 4 mg Placebo n=118）与 Nausea 行（7 / 8）逐格读出',
      'a+b=119、c+d=118 与表头 n 一致',
      'text_span 写盘前用 String.includes 对 sources/src-0017.json 的 text 做逐字子串自检（构建脚本断言通过）',
    ],
    notes: '限制：4 mg 分层 n 更小、事件数 7 vs 8 很小（RR CI 比值 7.13≤10，按机械规则非 sparse，但功效很低）；方向与 2 mg 分层相反，提示噪声/剂量差异。',
  },
];

const STUDY_LABELS = {
  'CL-0009': 'NCT01456936 Nausea NRT patch vs placebo',
  'CL-0010': 'NCT02355665 Nausea mouth spray vs placebo',
  'CL-0011': 'NCT00682461 Nausea mouth strip vs lozenge',
  'CL-0012': 'NCT01509586 nausea PREP vs cigarette',
  'CL-0013': 'NCT00682461 Dyspepsia mouth strip vs lozenge',
  'CL-0014': 'NCT01509586 heartburn PREP vs cigarette',
  'CL-0015': 'PMC7012347 Nausea 2 mg lozenge vs placebo',
  'CL-0016': 'PMC7012347 Nausea 4 mg lozenge vs placebo',
};

for (const p of PASSPORTS) {
  const source = sources.find((s) => s.source_id === p.source_id);
  if (!source) throw new Error('missing source ' + p.source_id);
  const studyLabel = STUDY_LABELS[p.id];
  if (!studyLabel) throw new Error('missing study label ' + p.id);
  let span = p.span;
  if (!span) span = eventObjectSpan(p.studyText, p.term).span;
  if (!source.text.includes(span)) throw new Error(p.id + ': span not in source text');
  const r = summarize(p.a, p.b, p.c, p.d, p.id);
  if ((r.s.flags || []).length) throw new Error(p.id + ': unexpected flags ' + JSON.stringify(r.s.flags));
  const { claim } = standardClaim({
    design: p.design, exposed: p.exposed, control: p.control, outcome: p.outcome,
    a: p.a, b: p.b, c: p.c, d: p.d, id: p.id, extra: p.extra,
  });

  /* verify script */
  const script =
`#!/usr/bin/env node
/**
 * ${p.id} — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: ${p.exposed} vs ${p.control}, ${p.outcome} ${p.a}/${r.n1} vs ${p.c}/${r.n2}.
 * 2x2: a=${p.a}, b=${p.b}, c=${p.c}, d=${p.d}.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * ${p.id}-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = '${p.id}';
const STUDIES = [
  { study: '${studyLabel}', a: ${p.a}, b: ${p.b}, c: ${p.c}, d: ${p.d} },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
`;
  const scriptPath = path.join(EV, 'verify-' + p.id + '.mjs');
  fs.writeFileSync(scriptPath, script, 'utf8');

  /* result file (identical bytes to what the verify script writes) */
  const resultText = canonicalJson(computeResult([{ study: studyLabel, a: p.a, b: p.b, c: p.c, d: p.d }])) + '\n';
  const resultPath = path.join(EV, p.id + '-result.json');
  fs.writeFileSync(resultPath, resultText, 'utf8');

  const passport = {
    schema: 'drwho.evidence_passport.v1',
    claim_id: p.id,
    source_id: p.source_id,
    claim,
    text_span: span,
    locator: {
      url: p.locator.url,
      doi: p.locator.doi,
      page: null,
      fetched_at: source.fetched_at,
    },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-' + p.id + '.mjs',
      script_hash: sha256(script),
      result_path: 'evidence/' + p.id + '-result.json',
      result_hash: sha256(resultText),
    },
    cross_checks: p.cross_checks,
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes: p.notes,
    sparse_underpowered: r.sparse,
  };
  if (p.id.startsWith('CL-0015') || p.id.startsWith('CL-0016')) {
    // EPMC full text is primary_TEXT, not registry primary_data.
    passport.source_type = 'primary_text';
    passport.reliability = 'B';
  }
  writeJson(path.join(EV, p.id + '.json'), passport);
  console.log('wrote', p.id, '| RR', r.rr.toFixed(3), 'CI ratio', (r.rrci[1] / r.rrci[0]).toFixed(3), '| sparse', r.sparse, '| span', span.length, 'chars');
}

/* ----------------------------------------------------- hypothesis passports */
const hyps = [
  {
    id: 'CL-0017',
    source_id: 'src-0018',
    claim:
      '交叉设计随机试验（PMID 23015605 / PMC3467658，200 名吸烟者，随机交叉比较 2 mg 尼古丁口腔喷雾 vs 2 mg 与 4 mg 尼古丁含片）报告的治疗期不良事件按「报告人数」计：恶心 29（喷雾 2 mg）/ 4（含片 2 mg）/ 15（含片 4 mg）。该研究是同一批受试者的交叉设计，且全文未按臂给出独立分母，无法构造可重算的独立 2×2，故只记 hypothesis，不签 verified。',
    span: sprayPara,
    doi: '10.1136/bmjopen-2012-001618',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3467658/',
    notes: '交叉设计 + 缺分母 → 不能当独立 2×2；只能作为「经口喷雾的恶心报告数高于含片」的方向性线索。依据 AGENTS.md 铁律 3 与 T-0028「只有拿到 2×2 计数才签 verified」停在 hypothesis。',
  },
  {
    id: 'CL-0018',
    source_id: 'src-0019',
    claim:
      '尼古丁口香糖 vs 尼古丁贴片对照试验（PMID 37485406 / PMC10358817）全文只把耐受性报告为「side effect profile noticed as 2.0%」以及贴片相关皮肤瘙痒/皮疹；对恶心、消化不良、腹痛、呕吐、反流、烧心等胃肠道事件没有任何分臂计数。无法定位可重算的 2×2，故只记 hypothesis，不签 verified。',
    span: gumPara,
    doi: '10.4103/indianjpsychiatry.indianjpsychiatry_291_23',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10358817/',
    notes: '「未报告分臂计数」不等于「零事件」，故不能当阴性证据；只是说明该候选无法提供 H-0002 所需的 gum vs patch 2×2。',
  },
];
for (const h of hyps) {
  const source = sources.find((s) => s.source_id === h.source_id);
  if (!source.text.includes(h.span)) throw new Error(h.id + ': hypothesis span not in source');
  const passport = {
    schema: 'drwho.evidence_passport.v1',
    claim_id: h.id,
    source_id: h.source_id,
    claim: h.claim,
    text_span: h.span,
    locator: { url: h.url, doi: h.doi, page: null, fetched_at: source.fetched_at },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 3,
    recomputed_locally: false,
    cross_checks: [
      '全文已抓取并存入 sources/' + h.source_id + '.json（source_status=fetched，text 为逐字摘录）',
      '定位不到可重算的独立 2×2 计数，按 AGENTS.md 铁律 3 与 T-0028 规则停在 hypothesis，不伪造 recompute',
      'text_span 写盘前用 String.includes 对对应 sources 原文做逐字子串自检（构建脚本断言通过）',
    ],
    contradictions: [],
    status: 'hypothesis',
    notes: h.notes,
  };
  writeJson(path.join(EV, h.id + '.json'), passport);
  console.log('wrote', h.id, 'hypothesis | span', h.span.length, 'chars');
}

console.log('done.');
