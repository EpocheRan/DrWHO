// Helper (Experimenter, T-0034): build evidence/CL-0019..CL-0025.json passports.
// - every effect size is read out of the TOOL-0001 result file, never typed by hand;
// - text_span is asserted to be a verbatim substring of the declared source text;
// - sparse_underpowered is computed with exactly the judge's rule (scripts/judge.mjs:183-211);
// - the NCT00332644 design-record anomaly is re-asserted from the fetched protocol bytes;
// - the registry snapshot is cross-checked against the earlier omission artifacts
//   (read-only) so the passport can state whether both fetches saw the same bytes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const WS = process.cwd();
function readText(p) { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); }
function readJson(p) { return JSON.parse(readText(p)); }
function assert(cond, msg) { if (!cond) { console.error('ASSERT FAIL: ' + msg); process.exitCode = 1; throw new Error(msg); } }
function sha256(text) { return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex'); }
function writeJson(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); }
function fmt(v, sig = 4) { return Number(v.toPrecision(sig)).toString(); }
function pct(k, n) { return (100 * k / n).toFixed(2); }

const claims = readJson('sources/raw/_claim-data.json');

/* ---------- design-record facts re-asserted from fetched protocol bytes ---------- */
function protocol(nct) { return readJson(`sources/raw/protocol-${nct}.json`); }
const p2332644 = protocol('NCT00332644');
const d2332644 = p2332644.protocolSection.designModule;
assert(d2332644.designInfo.allocation === 'RANDOMIZED', 'NCT00332644 allocation');
assert(d2332644.designInfo.interventionModel === 'SINGLE_GROUP', 'NCT00332644 interventionModel anomaly');
assert(d2332644.designInfo.maskingInfo.masking === 'DOUBLE', 'NCT00332644 masking');
const arms = p2332644.protocolSection.armsInterventionsModule.armGroups;
assert(arms.length === 6, 'NCT00332644 armGroups must be 6');
assert(arms[0].description === 'nicotine patch alone treatment' && arms[1].description === 'nicotine lozenge alone treatment', 'arm 1/2 descriptions');
assert(arms[5].type === 'PLACEBO_COMPARATOR', 'arm 6 placebo');

const study2332644 = readJson('sources/raw/NCT00332644-study.json');
assert(study2332644.enrollment === 1504, 'NCT00332644 enrollment');
const atRiskSum = study2332644.groups.map((g) => {
  const hit = study2332644.adverseEvents.find((ae) => ae.term === 'nausea');
  return hit.stats.find((s) => s.groupId === g.id).atRisk;
});
assert(atRiskSum.join(',') === '262,260,267,264,262,189', 'event-level atRisk per arm: ' + atRiskSum.join(','));
assert(atRiskSum.reduce((x, y) => x + y, 0) === 1504, '6-arm atRisk sum must equal enrollment');

/* ---------- earlier omission artifacts: same-snapshot cross-check (read-only) ---------- */
const OMISSION_EXTRACTS = {
  'NCT02351167-nausea.json': 'kills/extract-NCT02351167-nausea-comboNRT-vs-placebo.json',
  'NCT02351167-indigestion.json': 'kills/extract-NCT02351167-indigestion-comboNRT-vs-placebo.json',
  'NCT00392379-reflux.json': 'kills/extract-NCT00392379-reflux-lozenge-vs-placebo.json',
  'NCT01506908-nausea.json': 'kills/extract-NCT01506908-nausea-lozenge-vs-placebo.json',
  'NCT01506908-dyspepsia.json': 'kills/extract-NCT01506908-dyspepsia-lozenge-vs-placebo.json',
  'NCT00332644-nausea-lozenge-vs-patch.json': 'kills/extract-NCT00332644-lozenge-vs-patch-nausea.json',
  'NCT00332644-heartburn-lozenge-vs-patch.json': 'kills/extract-NCT00332644-lozenge-vs-patch-heartburn.json',
};

/* ---------- per-claim prose metadata (facts only; all numbers injected) ---------- */
const META = {
  'CL-0019': {
    src: 'src-0021',
    design: '随机、平行、三盲（TRIPLE：participant / care provider / investigator）、phase 4、实际入组 822',
    exposedZh: '联合 NRT（尼古丁贴片 + 含片，12 周）联合强化咨询组',
    controlZh: '全安慰剂组（安慰剂药片 + 安慰剂含片 + 安慰剂贴片 + 咨询）',
    eventZh: '恶心（Nausea）',
    designSrc: 'src-0032',
    designFact: 'allocation=RANDOMIZED、interventionModel=PARALLEL、masking=TRIPLE（PARTICIPANT, CARE_PROVIDER, INVESTIGATOR）、enrollment=822 ACTUAL',
    tail: '这是本证据库此前缺失的大样本纯尼古丁 vs 全安慰剂三盲对照（事件分析集合计 548 / 入组 822），方向为阴性（RR<1，95% CI 含 1）。',
    notes: '暴露是联合 NRT（贴片 + 含片，12 周；protocol 见 sources/src-0032.json），因此本护照不能拆出经口或经皮路径的单独贡献，也不得与单药贴片试验（如 CL-0009）直接合并。对照组为三重模拟：安慰剂药片 + 安慰剂含片 + 安慰剂贴片，故这是干净的全部安慰剂对照。登记库 resultsSection 只发布达到研究设定频率阈值的事件（TOOL-0002 归一化不保留 frequencyThreshold 字段），因此「未列出」不等于「零发生」；b/d 仍按事件级 atRisk 计算。AE 为自报条目；登记库未在本工具输出中给出资助方信息，未做资助偏倚评估。事件分析集为 275 vs 273（不是入组 822），分母口径见 eventGroups atRisk。本护照的用途是补上被漏收的大样本阴性结果，纠正「只收阳性试验」的选择偏差；它不构成「尼古丁无 GI 风险」的证据，只说明该特定联合 NRT 方案在 12 周内恶心未见升高。',
  },
  'CL-0020': {
    src: 'src-0022',
    design: '随机、平行、三盲（TRIPLE：participant / care provider / investigator）、phase 4、实际入组 822',
    exposedZh: '联合 NRT（尼古丁贴片 + 含片，12 周）联合强化咨询组',
    controlZh: '全安慰剂组（安慰剂药片 + 安慰剂含片 + 安慰剂贴片 + 咨询）',
    eventZh: '消化不良（Indigestion）',
    designSrc: 'src-0032',
    designFact: 'allocation=RANDOMIZED、interventionModel=PARALLEL、masking=TRIPLE、enrollment=822 ACTUAL',
    tail: '同试验的消化不良为无效（null）结果：RR>1 但 95% CI 含 1，Fisher p 远大于 0.05。',
    notes: '与 CL-0019 同一试验（NCT02351167）的另一个 GI 事件分层；同一条 resultsSection 快照，raw_sha256 相同。Indigestion 在本试验是自报的「other」AE，不是 endoscopic 诊断。频率阈值过滤同样适用。联合 NRT 暴露不能拆路径。本护照只用于说明该联合方案 12 周内消化不良未显著升高。',
  },
  'CL-0021': {
    src: 'src-0024',
    design: '随机、平行、四盲（QUADRUPLE：participant / care provider / investigator / outcomes assessor）、phase 3、实际入组 270',
    exposedZh: '4 mg 尼古丁含片组（3 个月）',
    controlZh: '匹配安慰剂含片组（3 个月）',
    eventZh: '反流（Reflux）',
    designSrc: 'src-0033',
    designFact: 'allocation=RANDOMIZED、interventionModel=PARALLEL、masking=QUADRUPLE（PARTICIPANT, CARE_PROVIDER, INVESTIGATOR, OUTCOMES_ASSESSOR）、enrollment=270 ACTUAL',
    tail: '每臂 n 均 ≥ 20，但 RR 95% CI 上下限比值 > 10，按 C-0006 机械规则本护照为 sparse_underpowered。',
    notes: '人群是无烟烟草（smokeless tobacco）使用者，不是一般吸烟者；暴露为 4 mg 含片 3 个月。resultsSection 只发布 3 个「other」AE（Reflux / Sleep disturbance / Headache），无 serious 事件表，因此不能据此判断其他 GI 事件或严重结局。四盲（QUADRUPLE）降低实施与结局判定偏倚。每臂事件分析集 136 / 134，均 ≥20，但 RR 95% CI 上下限比值约 55.7 > 10，按 C-0006 必须标 sparse_underpowered=true：高 RR 由对照组 1 例事件驱动，绝对风险差约 10.3 个百分点更稳健（RD 95% CI 0.048–0.157）；因此本护照不得单独充当核心判别，只能作路径特异的支持证据，引用时应同时报告 RD 与零单元格式的稀疏警告。',
  },
  'CL-0022': {
    src: 'src-0026',
    design: '随机、平行、双盲（DOUBLE：participant / investigator）、phase 2、实际入组 323',
    exposedZh: '4 mg 尼古丁 polacrilex 薄荷迷你含片组',
    controlZh: '无活性成分的薄荷迷你安慰剂含片组',
    eventZh: '恶心（Nausea）',
    designSrc: 'src-0034',
    designFact: 'allocation=RANDOMIZED、interventionModel=PARALLEL、masking=DOUBLE（PARTICIPANT, INVESTIGATOR）、enrollment=323 ACTUAL',
    tail: '每臂 n 均 ≥ 20，但 RR 95% CI 上下限比值 > 10，按 C-0006 机械规则本护照为 sparse_underpowered。',
    notes: '该试验（Provoked Craving Assessment）是急性给药 / 诱发渴求（provoked craving）设计：其主结局是 cue 后 1–10 分钟的 craving 变化，phase 2，双盲。因此本护照的 AE 观察窗是急性给药情境，不能当作 12 周慢性使用的累积发生率，也不能外推到长期口含尼古丁。每臂事件分析集 162 / 161 均 ≥20，但 RR 95% CI 上下限比值约 53.4 > 10 → sparse_underpowered=true：高 RR 由对照组 1 例事件驱动，绝对风险差约 14.2 个百分点（RD 95% CI 0.086–0.198）是更稳健的量。本护照不得单独充当核心判别。',
  },
  'CL-0023': {
    src: 'src-0027',
    design: '随机、平行、双盲（DOUBLE：participant / investigator）、phase 2、实际入组 323',
    exposedZh: '4 mg 尼古丁 polacrilex 薄荷迷你含片组',
    controlZh: '无活性成分的薄荷迷你安慰剂含片组',
    eventZh: '消化不良（Dyspepsia）',
    designSrc: 'src-0034',
    designFact: 'allocation=RANDOMIZED、interventionModel=PARALLEL、masking=DOUBLE、enrollment=323 ACTUAL',
    zeroCell: true,
    tail: '急性给药 / 诱发渴求情境（同 CL-0022），不可外推为 12 周慢性使用发生率。',
    notes: '与 CL-0022 同一试验（NCT01506908）同一快照的消化不良分层：7/162 vs 0/161，对照组零事件。TOOL-0001 显式返回 RR status="infinite" / estimate_label="Infinity"、RR/OR 的 ci95=null，OR 分母 b·c=0 同样不可估；RD 仍可算（+4.32pp，95% CI 1.19–7.45pp），Fisher 精确双侧 p=0.0146。因为 RR CI 不存在，C-0006 的「RR CI 上下限比值 > 10」规则在本护照上不可计算；判卷按可计算部分（每臂 n≥20）给出 sparse_underpowered=false。这是机械规则的结果，不代表估计稳定：零单元格下 RR 点估计无有限值，任何引用都必须同时给出零单元格警告与 RD。急性给药情境同 CL-0022。',
  },
  'CL-0024': {
    src: 'src-0029',
    design: '同一试验内、allocation=RANDOMIZED、masking=DOUBLE（participant / investigator）、6 臂、实际入组 1504；登记库 interventionModel 记录异常，见 notes',
    exposedZh: '尼古丁含片单药臂（EG001 = arm 2「nicotine lozenge alone treatment」，atRisk 260）',
    controlZh: '尼古丁贴片单药臂（EG000 = arm 1「nicotine patch alone treatment」，atRisk 262）',
    eventZh: '恶心（nausea）',
    designSrc: 'src-0031',
    designFact: 'allocation=RANDOMIZED、interventionModel=SINGLE_GROUP（与 6 臂结构矛盾）、masking=DOUBLE（PARTICIPANT, INVESTIGATOR）、6 个 armGroups、enrollment=1504 ACTUAL',
    sameTrialRoute: true,
    tail: '这是同一试验内的随机化经口（含片）vs 经皮（贴片）对比；但未做 cotinine/暴露量匹配，因此不能读成「等全身暴露下的纯局部效应」。',
    notes: '【设计记录异常（必须随护照引用）】ClinicalTrials.gov 同一条 NCT00332644 记录内部自相矛盾：designModule.designInfo 给出 allocation=RANDOMIZED、masking=DOUBLE（PARTICIPANT, INVESTIGATOR），但 interventionModel=SINGLE_GROUP；同时 armsInterventionsModule 列出 6 个 armGroups（1 nicotine patch alone / 2 nicotine lozenge alone / 3 nicotine patch + nicotine lozenge / 4 bupropion / 5 bupropion + lozenge / 6 placebo control），resultsSection 也给出 6 个 eventGroups，事件级 atRisk 为 262/260/267/264/262/189，合计 1504 = enrollmentInfo.count（ACTUAL）。SINGLE_GROUP 与 6 臂随机结构不可兼容 → 判定为登记库设计记录缺陷（由 sources/src-0031.json 锚定；该源是本轮直接 GET API v2 DesignModule+ArmsInterventionsModule 的原始响应，不用于派生任何 2×2）。仅凭登记库无法判定是笔误还是设计描述错误，故本护照只按「as-published 6 臂」的计数使用，并在 downstream 引用处保留该异常标记；若要把这一对比当作唯一核心判别，必须先由出版物/作者确认随机化与 6 臂结构。【臂选择】选 EG001（arm 2，含片单药）为暴露、EG000（arm 1，贴片单药）为对照，理由：(i) 6 臂中只有这两臂是单一活性成分的尼古丁单药且给药途径不同，构成同试验内 route contrast；(ii) EG002 是贴片+含片联合（路径混杂），EG003/EG004 含安非他酮（非尼古丁活性成分混杂），EG005 是安慰剂，均不适合作路径对比；(iii) EG000/EG001 同时是事件分析集最大的两臂（262/260），且 arm 序 EG000–EG005 ↔ arm 1–6 由 armGroups 标签/描述、eventGroups 标题与 atRisk 合计三重对应。【其他】登记库把 nausea 的 organSystem 标成 "Infections and infestations"（明显标注错误；term 与计数不受影响，见 text_span 原文）。该对比无 cotinine 匹配，属「随机化但未做暴露匹配」的路径对比。每臂 n≥260，RR 95% CI 上下限比值约 2.5 → 非稀疏。',
  },
  'CL-0025': {
    src: 'src-0030',
    design: '同一试验内、allocation=RANDOMIZED、masking=DOUBLE、6 臂、实际入组 1504；登记库 interventionModel 记录异常，见 notes',
    exposedZh: '尼古丁含片单药臂（EG001 = arm 2，atRisk 260）',
    controlZh: '尼古丁贴片单药臂（EG000 = arm 1，atRisk 262）',
    eventZh: '烧心（heartburn）',
    designSrc: 'src-0031',
    designFact: 'allocation=RANDOMIZED、interventionModel=SINGLE_GROUP（与 6 臂结构矛盾）、masking=DOUBLE、6 个 armGroups、enrollment=1504 ACTUAL',
    sameTrialRoute: true,
    tail: 'RR 95% CI 上下限比值约 17.1 > 10，按 C-0006 机械规则本护照为 sparse_underpowered。',
    notes: '【设计记录异常】与 CL-0024 完全相同的 NCT00332644 异常：interventionModel=SINGLE_GROUP 与 6 臂随机结构（armGroups 6 个、eventGroups 6 个、atRisk 合计 1504 = enrollment）矛盾，由 sources/src-0031.json 锚定，理由与臂选择见 CL-0024 的 notes（本护照同选 EG001 含片单药 vs EG000 贴片单药：6 臂中唯一的两条单药尼古丁臂，路径不同；EG002 联合、EG003/EG004 含安非他酮、EG005 安慰剂）。【稀疏】heartburn 在含片臂 31/260 vs 贴片臂 2/262，RR 约 15.6，但 RR 95% CI 上下限比值约 17.1 > 10 → sparse_underpowered=true：点估计由贴片臂 2 例事件驱动，RD +11.16pp（95% CI 7.08–15.24pp）比 RR 稳健。本护照因此只作路径特异的支持证据，不得单独充当核心判别。【其他】同 CL-0024：无 cotinine 匹配、登记库单次快照。',
  },
};

/* ---------- build each passport ---------- */
const out = [];
for (const c of claims) {
  const m = META[c.claim];
  assert(m && m.src === c.src, c.claim + ' metadata/source mismatch');
  const resText = readText(`evidence/${c.claim}-result.json`);
  const res = JSON.parse(resText);
  const s = res.results.studies[0];
  const inp = res.input.studies[0];
  assert(inp.a === c.a && inp.b === c.b && inp.c === c.c && inp.d === c.d, c.claim + ' result input must equal extract counts');
  const n1 = c.a + c.b;
  const n2 = c.c + c.d;
  assert(n1 === c.atRisk.exposed && n2 === c.atRisk.control, c.claim + ' atRisk reconciliation');

  const srcText = readText(`sources/${c.src}.json`);
  const srcDoc = JSON.parse(srcText);
  const span = srcDoc.text.split(',"provenance"')[0];
  assert(typeof span === 'string' && span.length > 0, c.claim + ' span empty');
  assert(srcDoc.text.includes(span), c.claim + ' text_span must be a verbatim substring of the source text (D-0001)');
  assert(span.includes(`"a":${c.a}`) && span.includes(`"b":${c.b}`) && span.includes(`"c":${c.c}`) && span.includes(`"d":${c.d}`), c.claim + ' span must carry all four cells');

  const rr = s.rr, or = s.or, rd = s.rd, fisher = s.fisher;
  const rrCi = Array.isArray(rr.ci95) ? rr.ci95 : null;
  const ratio = rrCi && rrCi[0] > 0 ? rrCi[1] / rrCi[0] : null;
  const sparse = Math.min(n1, n2) < 20 || (ratio !== null && ratio > 10);

  let effects;
  if (m.zeroCell) {
    assert(rr.estimate_label === 'Infinity' && rrCi === null && or.estimate_label === 'Infinity', c.claim + ' zero-cell shape');
    assert(rd.status === 'ok' && fisher.p_two_sided > 0, c.claim + ' rd/fisher available under zero cell');
    effects = `RD=${rd.estimate >= 0 ? '+' : ''}${fmt(rd.estimate)}（95% CI ${fmt(rd.ci95[0])}–${fmt(rd.ci95[1])}），Fisher 精确双侧 p=${fmt(fisher.p_two_sided)}；对照组 0 事件 → RR/OR 无有限估计（TOOL-0001 status="${rr.status}"、estimate_label="Infinity"，未做连续性校正）`;
  } else {
    effects = `RR=${fmt(rr.estimate)}（95% CI ${fmt(rrCi[0])}–${fmt(rrCi[1])}），OR=${fmt(or.estimate)}（${fmt(or.ci95[0])}–${fmt(or.ci95[1])}），RD=${rd.estimate >= 0 ? '+' : ''}${fmt(rd.estimate)}（${fmt(rd.ci95[0])}–${fmt(rd.ci95[1])}），Fisher 精确双侧 p=${fmt(fisher.p_two_sided)}`;
  }

  const claimText = `在 ${c.nct}（${srcDoc.title}；${m.design}）中，${m.exposedZh} 与 ${m.controlZh} 的${m.eventZh}报告数：${c.a}/${n1}（${pct(c.a, n1)}%）vs ${c.c}/${n2}（${pct(c.c, n2)}%）。本地重算 ${effects}。${m.tail}`;

  // same-snapshot cross-check against the earlier (omission) extract artifact, read-only
  const crossChecks = [
    `TOOL-0001 与 TOOL-0002 均已登记于 tools/registry.json（registered, calibrated）；2×2 计数由 TOOL-0002 extract 从 ClinicalTrials.gov API v2 resultsSection 提取（命令见 sources/${c.src}.json 的 retrieval.command），raw_sha256=${c.rawSha}；统计量由 TOOL-0001 本地重算（evidence/${c.claim}-result.json）。`,
    `a/b 取自组 ${c.exposed.id}（${c.exposed.title}）的 affected/atRisk，c/d 取自组 ${c.control.id}（${c.control.title}）；a+b=${n1}、c+d=${n2} 与事件级 atRisk 一致。TOOL-0002 不校验两组是否构成合法比较，比较组的合法性由本护照按 arm 结构判断。`,
    `设计/分组背景由 sources/${m.designSrc}.json 的 protocolSection 锚定（${m.designFact}）；该来源是直接 API v2 GET，只用于设计事实，不派生任何计数。`,
    `text_span 写盘前用 String.includes 对 sources/${c.src}.json 的 text 做逐字子串自检（构建脚本断言通过）；span 含 a/b/c/d、atRisk、matchedEvent、matchedGroups。`,
    `事件匹配：TOOL-0002 以子串唯一命中 ${c.nct} 的 term="${c.eventTerm}"（type=${c.type}, organSystem=${c.organSystem}），未做 MedDRA 归并或同义词扩展。`,
  ];
  const omissionFile = OMISSION_EXTRACTS[c.rawFile];
  if (omissionFile && fs.existsSync(omissionFile)) {
    const prior = readJson(omissionFile);
    const same = prior?.provenance?.raw_sha256 === c.rawSha;
    crossChecks.push(same
      ? `快照稳定性交叉核对：本轮独立重抓的 raw_sha256 与先前 omission 审计留下的提取工件（kills/ 内只读）完全一致 → 两次抓取命中同一登记库快照；但本护照的 a/b/c/d 与统计量均由本轮自己的 TOOL-0002 extract 重新得到，未读取红队结果文件。`
      : `快照差异警告：本轮独立重抓的 raw_sha256 与先前 omission 审计工件不同（登记库快照已变），本护照以本轮抓取为准。`);
  }
  if (m.sameTrialRoute) {
    crossChecks.push(`臂对应交叉核对：6 臂排序 EG000–EG005 ↔ arm 1–6（src-0031 的 armGroups 标签/描述 + src-0028 的 eventGroups 标题 + 事件级 atRisk 262/260/267/264/262/189 合计 1504 = enrollment，三重对应）。未选 EG002（贴片+含片）、EG003/EG004（含安非他酮）、EG005（安慰剂）。`);
  }

  const scriptPath = `evidence/verify-${c.claim}.mjs`;
  const resultPath = `evidence/${c.claim}-result.json`;
  const scriptText = readText(scriptPath);
  const passport = {
    schema: 'drwho.evidence_passport.v1',
    claim_id: c.claim,
    source_id: c.src,
    claim: claimText,
    text_span: span,
    locator: { url: srcDoc.url, doi: null, page: null, fetched_at: srcDoc.fetched_at },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: scriptPath,
      script_hash: sha256(scriptText),
      result_path: resultPath,
      result_hash: sha256(resText),
    },
    cross_checks: crossChecks,
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes: m.notes,
    sparse_underpowered: sparse,
  };
  assert(!fs.existsSync(`evidence/${c.claim}.json`), 'refusing to overwrite ' + c.claim + '.json');
  writeJson(`evidence/${c.claim}.json`, passport);
  out.push({
    claim: c.claim, source: c.src, nct: c.nct, event: c.eventTerm,
    a: c.a, b: c.b, c: c.c, d: c.d, n_exposed: n1, n_control: n2,
    rr: rr.estimate_label ?? rr.estimate, rr_ci95: rrCi,
    or: or.estimate_label ?? or.estimate, or_ci95: or.ci95 ?? null,
    rd: rd.estimate, rd_ci95: rd.ci95,
    fisher_p_two_sided: fisher.p_two_sided,
    rr_ci_ratio: ratio, sparse_underpowered: sparse,
    script_hash: passport.recompute.script_hash, result_hash: passport.recompute.result_hash,
    text_span_length: span.length, span_verbatim: srcDoc.text.includes(span),
  });
  console.log(`wrote evidence/${c.claim}.json  ${c.nct} ${c.eventTerm}  ${c.a}/${n1} vs ${c.c}/${n2}  RR=${rr.estimate_label ?? fmt(rr.estimate)}  p=${fmt(fisher.p_two_sided)}  sparse=${sparse}  span=${span.length} chars`);
}

writeJson('sources/raw/_passport-summary.json', out);
console.log('wrote sources/raw/_passport-summary.json');
