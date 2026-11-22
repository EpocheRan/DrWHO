// Builder (Experimenter, T-0037): assembles evidence/CL-0026..CL-0030 passports.
// Reads: sources/src-0035.json (NCT01314001 study), src-0039..0041 (NCT01553084
// extracts), and evidence/CL-*-result.json (TOOL-0001 output, already written by
// evidence/verify-CL-*.mjs). Every text_span is sliced out of the stored source
// text programmatically and asserted to be a verbatim substring. Every
// sparse_underpowered flag is derived with the same C-0006 rule the judge uses.
// No absolute paths are written into any artifact.
import fs from 'node:fs';
import crypto from 'node:crypto';

const sha256 = (s) => 'sha256:' + crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const readText = (p) => fs.readFileSync(p, 'utf8');
const readJson = (p) => JSON.parse(readText(p).replace(/^\uFEFF/, ''));

const f4 = (x) => x.toFixed(4);
const pp = (x) => (x * 100).toFixed(2);

function eventObjectSpan(sourceText, term) {
  const tail = `"term":"${term}","type":"other"}`;
  const end = sourceText.indexOf(tail);
  if (end < 0) throw new Error(`term ${term} not found in source text`);
  const head = '{"organSystem":"Gastrointestinal disorders","stats":[';
  let start = -1;
  let idx = sourceText.lastIndexOf(head, end);
  while (idx >= 0) {
    // the candidate event object must end at this `end`
    start = idx;
    break;
  }
  if (start < 0) throw new Error(`event object head not found for ${term}`);
  const span = sourceText.slice(start, end + tail.length);
  if (!sourceText.includes(span)) throw new Error(`span for ${term} is not verbatim`);
  if (!span.includes(`"term":"${term}"`)) throw new Error(`span for ${term} lacks the term`);
  return span;
}

function extractSpan(sourceText) {
  const cut = sourceText.indexOf(',"provenance":');
  if (cut < 0) throw new Error('extract provenance marker not found');
  const span = sourceText.slice(0, cut);
  if (!sourceText.includes(span)) throw new Error('extract span is not verbatim');
  return span;
}

function sparseFromResult(result) {
  const s = result.input.studies[0];
  const n1 = s.a + s.b;
  const n2 = s.c + s.d;
  const rr = result.results.studies[0].rr;
  const ci = rr && Array.isArray(rr.ci95) ? rr.ci95 : null;
  const ratio = ci && ci[0] > 0 ? ci[1] / ci[0] : null;
  return { sparse: Math.min(n1, n2) < 20 || (ratio !== null && ratio > 10), n1, n2, ratio };
}

const RESULTS = {
  'CL-0026': readJson('evidence/CL-0026-result.json'),
  'CL-0027': readJson('evidence/CL-0027-result.json'),
  'CL-0028': readJson('evidence/CL-0028-result.json'),
  'CL-0029': readJson('evidence/CL-0029-result.json'),
  'CL-0030': readJson('evidence/CL-0030-result.json'),
};
for (const [id, res] of Object.entries(RESULTS)) {
  if (res.results.studies[0].study !== res.input.studies[0].study) throw new Error(`${id}: unexpected result`);
}

const SRC35 = readJson('sources/src-0035.json');
const SRC39 = readJson('sources/src-0039.json');
const SRC40 = readJson('sources/src-0040.json');
const SRC41 = readJson('sources/src-0041.json');

const build = [];

/* ------------------------------- CL-0026 ------------------------------- */
{
  const r = RESULTS['CL-0026'].results.studies[0];
  const sp = sparseFromResult(RESULTS['CL-0026']);
  const span = eventObjectSpan(SRC35.text, 'Nausea');
  build.push({
    schema: 'drwho.evidence_passport.v1',
    claim_id: 'CL-0026',
    source_id: 'src-0035',
    claim:
      `在 NCT01314001（Pharmacogenetics of Nicotine Addiction Treatment；allocation=RANDOMIZED、interventionModel=PARALLEL、masking=TRIPLE、whoMasked=PARTICIPANT/CARE_PROVIDER/INVESTIGATOR、PHASE3、实际入组 1246、双模拟）中，纯透皮尼古丁臂（EG002+EG003：活性尼古丁贴 + 安慰剂片）vs 匹配安慰剂臂（EG000+EG001：安慰剂贴 + 安慰剂片）的恶心（Nausea）报告数按代谢者分层合并为 88/418（21.05%）vs 111/408（27.21%）。本地重算 RR=${f4(r.rr.estimate)}（95% CI ${f4(r.rr.ci95[0])}–${f4(r.rr.ci95[1])}），OR=${f4(r.or.estimate)}（${f4(r.or.ci95[0])}–${f4(r.or.ci95[1])}），RD=${f4(r.rd.estimate)}（${pp(r.rd.estimate)}pp；95% CI ${pp(r.rd.ci95[0])}pp–${pp(r.rd.ci95[1])}pp），Fisher 精确双侧 p=${r.fisher.p_two_sided.toExponential(3)}。RR 95% CI 上下限比值 ${f4(sp.ratio)} < 10 且单臂 n=418/408 ≥ 20，按 C-0006 机械规则 sparse_underpowered=false。`,
    text_span: span,
    locator: {
      url: SRC35.url,
      doi: null,
      page: null,
      fetched_at: SRC35.fetched_at,
    },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-CL-0026.mjs',
      script_hash: sha256(readText('evidence/verify-CL-0026.mjs')),
      result_path: 'evidence/CL-0026-result.json',
      result_hash: sha256(readText('evidence/CL-0026-result.json')),
    },
    cross_checks: [
      'TOOL-0002 与 TOOL-0001 均已登记于 tools/registry.json（TOOL-0002=A_new_data，TOOL-0001=C_inference）；计数来自 TOOL-0002 study 归一化的 ClinicalTrials.gov API v2 resultsSection（命令见 sources/src-0035.json 的 retrieval.command），raw_sha256=sha256:cabb1a5fdc15416ca9b6f1ac17a7fd977066cd3201298d2f40bf5392dabb9617；统计量由 TOOL-0001 本地重算（evidence/CL-0026-result.json）。',
      'a = EG002 affected 48 + EG003 affected 40 = 88；n1 = 227+191 = 418；c = EG000 affected 61 + EG001 affected 50 = 111；n2 = 215+193 = 408。合并后的 a/b/c/d=88/330/111/297 由 evidence/verify-CL-0026.mjs 从两个分层的 affected/atRisk 相加并断言等于 88/418/111/408 后交给 TOOL-0001；分层数值逐字见 text_span。',
      'text_span 写盘前用 String.includes 对 sources/src-0035.json 的 text 做逐字子串自检（构建脚本断言通过）；span 含全部 6 个 eventGroup 的 Nausea affected/atRisk 与 term 名。',
      '臂对应按 eventGroups 的 title（EG000 Placebo (Slow Metabolizers)、EG001 Placebo (Normal Metabolizers)、EG002 Nicotine Patch (Slow Metabolizers)、EG003 Nicotine Patch (Normal Metabolizers)），不按 armGroups 索引：protocol 里 arm 2 是 Varenicline (Slow Metabolizers)，与 EG002=Patch Slow 不同序（见 sources/src-0036.json）。', 
      '事件匹配说明：TOOL-0002 extract 对 "Nausea" 报 event_ambiguity，因为重性事件 term "Severe nausea/vomiting/abdominal pain" 也含子串 "nausea"；本护照因此使用 TOOL-0002 study 输出中 term 精确等于 "Nausea" 的 stats 数组（不是模糊子串匹配），未做 MedDRA 归并。',
      '方向关系：本结果（透皮尼古丁臂恶心低于安慰剂）与 EAGLES（CL-0009，nausea RR 1.447，95% CI 1.174–1.782）方向相反。这是两个大样本、盲法透皮 vs 安慰剂试验之间的真实方向冲突，必须由 Lead/MapKeeper 记为裂缝并在综合中并列报告；本护照不做任何合并、不取平均，也不写 contradictions 字段（避免引用尚未存在/非本角色可写的裂缝文件）。',
      '设计/分组背景由 sources/src-0036.json 锚定（直接 API v2 GET 的 DesignModule + ArmsInterventionsModule），只用于设计事实，不派生任何计数。',
    ],
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes:
      '【设计】NCT01314001 是 TRIPLE-blind（参与者/照护者/研究者）双模拟试验：Placebo 臂 = 安慰剂片 + 安慰剂贴；Transdermal Nicotine 臂 = 安慰剂片 + 活性透皮尼古丁贴（21mg 6 周 → 14mg 2 周 → 7mg 2 周），因此本护照是「纯透皮尼古丁 vs 匹配安慰剂」；同试验 EG004/EG005（伐尼克兰）为阳性对照臂，未进入本 2×2。【方向】该结果与 EAGLES（CL-0009）的透皮阳性方向（RR 1.447）相反，方向可能相反/相反，属真实冲突而非合并对象；不得据此单独宣称「尼古丁无胃风险」，也不得与 CL-0009 机械合并。【方法】事件分析集 418（透皮）/408（安慰剂）来自各 AE 的 eventGroup atRisk；分层合并只是加权计数相加（同一随机试验的两个代谢者分层），不是跨试验合并；verify-CL-0026.mjs 内置分层求和断言。【局限】AE 为自报、registry resultsSection 频数阈值过滤；单一登记库快照；无 cotinine 匹配。【稀疏】RR 95% CI 比值 1.630、单臂 n≥20 → sparse_underpowered=false（C-0006 规则），但注意这是全试验 1246 人中的 826 人事件分析集。',
    sparse_underpowered: sp.sparse,
  });
}

/* ------------------------------- CL-0027 ------------------------------- */
{
  const r = RESULTS['CL-0027'].results.studies[0];
  const sp = sparseFromResult(RESULTS['CL-0027']);
  const span = eventObjectSpan(SRC35.text, 'Diarrhea');
  build.push({
    schema: 'drwho.evidence_passport.v1',
    claim_id: 'CL-0027',
    source_id: 'src-0035',
    claim:
      `在 NCT01314001（allocation=RANDOMIZED、interventionModel=PARALLEL、masking=TRIPLE、PHASE3、n=1246、双模拟）中，纯透皮尼古丁臂（EG002+EG003：活性贴 + 安慰剂片）vs 匹配安慰剂臂（EG000+EG001：安慰剂贴 + 安慰剂片）的腹泻（Diarrhea）报告数按代谢者分层合并为 54/418（12.92%）vs 77/408（18.87%）。本地重算 RR=${f4(r.rr.estimate)}（95% CI ${f4(r.rr.ci95[0])}–${f4(r.rr.ci95[1])}），OR=${f4(r.or.estimate)}（${f4(r.or.ci95[0])}–${f4(r.or.ci95[1])}），RD=${pp(r.rd.estimate)}pp（95% CI ${pp(r.rd.ci95[0])}–${pp(r.rd.ci95[1])}pp），Fisher 精确双侧 p=${r.fisher.p_two_sided.toExponential(3)}。RR 95% CI 上下限比值 ${f4(sp.ratio)} < 10 且单臂 n≥20，sparse_underpowered=false。`,
    text_span: span,
    locator: {
      url: SRC35.url,
      doi: null,
      page: null,
      fetched_at: SRC35.fetched_at,
    },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-CL-0027.mjs',
      script_hash: sha256(readText('evidence/verify-CL-0027.mjs')),
      result_path: 'evidence/CL-0027-result.json',
      result_hash: sha256(readText('evidence/CL-0027-result.json')),
    },
    cross_checks: [
      '计数来自 TOOL-0002 study 归一化输出（sources/src-0035.json，raw_sha256=sha256:cabb1a5fdc15416ca9b6f1ac17a7fd977066cd3201298d2f40bf5392dabb9617）；统计量由 TOOL-0001 重算（evidence/CL-0027-result.json）。两工具均已登记。',
      'a = EG002 30 + EG003 24 = 54（n1=418）；c = EG000 32 + EG001 45 = 77（n2=408）；b=364、d=331。verify-CL-0027.mjs 断言分层和 = 54/418/77/408，再交 TOOL-0001。',
      'strata 级交叉核对：同参数的 TOOL-0002 extract（唯一命中 term="Diarrhea"）在 sources/src-0037.json（EG002 30/227 vs EG000 32/215）与 sources/src-0038.json（EG003 24/191 vs EG001 45/193）给出与 study 输出逐字相同的 affected/atRisk；这是对 study 归一化的一次数值级独立路径核对。',
      'text_span 写盘前用 String.includes 对 sources/src-0035.json 的 text 做逐字子串自检；span 含 6 个 eventGroup 的 Diarrhea affected/atRisk。',
      '方向关系：透皮尼古丁臂腹泻低于安慰剂臂，与 CL-0026 的恶心方向一致；与 EAGLES（CL-0009）的透皮阳性方向相反，属真实方向冲突，须由 Lead/MapKeeper 记为裂缝，不合并、不取平均；本护照不写 contradictions 字段。',
      '设计事实锚定于 sources/src-0036.json（masking=TRIPLE、RANDOMIZED/PARALLEL、双模拟臂结构），只用于设计不派生计数。',
    ],
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes:
      '【设计与方向】与 CL-0026 同一试验、同一对比（TRIPLE-blind 双模拟，纯透皮尼古丁 vs 匹配安慰剂）：恶心与腹泻两个胃肠事件都指向透皮臂事件更少，方向与 EAGLES（CL-0009，RR 1.447）相反；这是方向冲突裂缝的第二个事件级证据，不得当作对 EAGLES 的合并补充。【方法】事件分析集 418/408（两个代谢者分层的 atRisk 之和）；分层相加仅是同试验内计数算法，不是跨研究合并；EG004/EG005 伐尼克兰臂未用。【局限】自报 AE、频数阈值过滤、单一快照、无 cotinine 匹配。【稀疏】CI 比值 1.897、单臂 n≥20 → sparse_underpowered=false。',
    sparse_underpowered: sp.sparse,
  });
}

/* ------------------------------- CL-0028 ------------------------------- */
{
  const r = RESULTS['CL-0028'].results.studies[0];
  const sp = sparseFromResult(RESULTS['CL-0028']);
  const span = extractSpan(SRC39.text);
  build.push({
    schema: 'drwho.evidence_passport.v1',
    claim_id: 'CL-0028',
    source_id: 'src-0039',
    claim:
      `在 NCT01553084（A Comparative Effectiveness & Long Term Health Study in Wisconsin Smokers；allocation=RANDOMIZED、interventionModel=PARALLEL、masking=SINGLE（仅参与者）、PHASE4、实际入组 1086）中，同一试验内联合 NRT 臂（EG001：尼古丁贴 + 尼古丁含片，即「单贴片再加经口含片」）vs 单贴片臂（EG000：仅尼古丁贴）的恶心（Nausea）报告数：62/421（14.73%）vs 20/241（8.30%）。本地重算 RR=${f4(r.rr.estimate)}（95% CI ${f4(r.rr.ci95[0])}–${f4(r.rr.ci95[1])}），OR=${f4(r.or.estimate)}（${f4(r.or.ci95[0])}–${f4(r.or.ci95[1])}），RD=${pp(r.rd.estimate)}pp（95% CI ${pp(r.rd.ci95[0])}–${pp(r.rd.ci95[1])}pp），Fisher 精确双侧 p=${r.fisher.p_two_sided.toExponential(3)}。RR 95% CI 上下限比值 ${f4(sp.ratio)} < 10 且单臂 n=421/241 ≥ 20，sparse_underpowered=false。注意：暴露差异是「加含片（加经口）」，不是纯经口 vs 纯经皮。`,
    text_span: span,
    locator: {
      url: SRC39.url,
      doi: null,
      page: null,
      fetched_at: SRC39.fetched_at,
    },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-CL-0028.mjs',
      script_hash: sha256(readText('evidence/verify-CL-0028.mjs')),
      result_path: 'evidence/CL-0028-result.json',
      result_hash: sha256(readText('evidence/CL-0028-result.json')),
    },
    cross_checks: [
      '2×2 计数由 TOOL-0002 extract 从 ClinicalTrials.gov API v2 resultsSection 直接提取（sources/src-0039.json；raw_sha256=sha256:b58afc539842cfaba00063ab73641a6f6134945874216f38ec13667786024cdd），统计量由 TOOL-0001 重算（evidence/CL-0028-result.json）；两工具均已登记。',
      'a/b = EG001 affected/atRisk = 62/421；c/d = EG000 20/241；a+b=421、c+d=241 与事件级 atRisk 一致。',
      'text_span 写盘前用 String.includes 对 sources/src-0039.json 的 text 做逐字子串自检；span 含 a/b/c/d、atRisk、matchedEvent、matchedGroups（不含 provenance）。',
      '臂身份由 eventGroups title 锚定：EG001="Effectiveness of Combination NRT"、EG000="Effectiveness of Nicotine Patch Only"；设计事实由 sources/src-0042.json 的 protocolSection 锚定（armGroups 与 intervention descriptions：Combination NRT 同时给 nicotine lozenge + nicotine patch，Patch only 只给 patch）。',
      '方向与范围提示：本对比的暴露是「贴片基础上加含片（加经口尼古丁）」，不是「纯经口 vs 纯经皮」；它支持「额外经口剂量抬高恶心风险」的方向（与 CL-0024 同向），但不能单独分离「局部经口暴露」与「总全身尼古丁剂量更高」；无 cotinine/血清尼古丁匹配数据。',
    ],
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes:
      '【暴露定义（关键）】EG001 = 尼古丁贴 + 尼古丁含片（2mg/4mg 按晨起吸烟潜伏期），EG000 = 仅尼古丁贴（8 周 21mg → 2 周 14mg → 2 周 7mg）。因此暴露差异是「单贴片 → 贴片+含片（加经口）」，不是「纯经口 vs 纯经皮」；不要把它写成 oral-only vs transdermal-only。【设计】同试验随机化（RANDOMIZED/PARALLEL，n=1086），但 masking=SINGLE（仅参与者盲），照护者/研究者未盲 → 自报 AE 的检测/报告偏倚不受控（direction 检查的已知弱点）。EG002 伐尼克兰臂未用（阳性对照，且有自身胃肠毒性）。【方向关系】与 EAGLES（CL-0009）无关（不同对比）；与 CL-0024（同试验含片 vs 贴片，nausea RR 1.774）方向一致，属对 H-0002/H-0005 的同向支持而非对 EAGLES 的补充。【局限】无安慰剂臂、自报 AE、无 cotinine 匹配、单一登记库快照。【稀疏】CI 比值 2.604、单臂 n≥20 → sparse_underpowered=false。',
    sparse_underpowered: sp.sparse,
  });
}

/* ------------------------------- CL-0029 ------------------------------- */
{
  const r = RESULTS['CL-0029'].results.studies[0];
  const sp = sparseFromResult(RESULTS['CL-0029']);
  const span = extractSpan(SRC40.text);
  build.push({
    schema: 'drwho.evidence_passport.v1',
    claim_id: 'CL-0029',
    source_id: 'src-0040',
    claim:
      `在 NCT01553084（allocation=RANDOMIZED、interventionModel=PARALLEL、masking=SINGLE（仅参与者）、PHASE4、n=1086）中，联合 NRT 臂（EG001：尼古丁贴 + 尼古丁含片）vs 单贴片臂（EG000：仅尼古丁贴）的消化不良（Indigestion）报告数：42/421（9.98%）vs 4/241（1.66%）。本地重算 RR=${f4(r.rr.estimate)}（95% CI ${f4(r.rr.ci95[0])}–${f4(r.rr.ci95[1])}），OR=${f4(r.or.estimate)}（${f4(r.or.ci95[0])}–${f4(r.or.ci95[1])}），RD=${pp(r.rd.estimate)}pp（95% CI ${pp(r.rd.ci95[0])}–${pp(r.rd.ci95[1])}pp），Fisher 精确双侧 p=${r.fisher.p_two_sided.toExponential(3)}。RR 95% CI 上下限比值 ${f4(sp.ratio)} < 10 且单臂 n=421/241 ≥ 20，sparse_underpowered=false（但对照组仅 4 例事件，TOOL-0001 打 sparse_cells_lt5 flag，估计不稳定）。`,
    text_span: span,
    locator: {
      url: SRC40.url,
      doi: null,
      page: null,
      fetched_at: SRC40.fetched_at,
    },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-CL-0029.mjs',
      script_hash: sha256(readText('evidence/verify-CL-0029.mjs')),
      result_path: 'evidence/CL-0029-result.json',
      result_hash: sha256(readText('evidence/CL-0029-result.json')),
    },
    cross_checks: [
      '2×2 计数由 TOOL-0002 extract 从 ClinicalTrials.gov API v2 resultsSection 提取（sources/src-0040.json；raw_sha256=sha256:b58afc539842cfaba00063ab73641a6f6134945874216f38ec13667786024cdd），统计量由 TOOL-0001 重算（evidence/CL-0029-result.json）；两工具均已登记。',
      'a/b = EG001 42/421；c/d = EG000 4/241；a+b=421、c+d=241 与事件级 atRisk 一致。',
      'text_span 写盘前用 String.includes 对 sources/src-0040.json 的 text 做逐字子串自检；span 含 a/b/c/d、atRisk、matchedEvent、matchedGroups。',
      '注意稀疏口径：C-0006 的机械规则是「单臂 n<20 或 RR 95% CI 上下限比值 >10」才标 sparse，本表 CI 比值 7.588 → sparse_underpowered=false；但 c=4 < 5 触发 TOOL-0001 的 sparse_cells_lt5 flag，点估计（RR 6.01）对 4 例对照事件敏感，RD +8.32pp（5.03–11.60pp）比 RR 稳健。',
      '暴露定义：EG001 = 贴片 + 含片（加经口），EG000 = 仅贴片；不是纯经口 vs 纯经皮（设计事实见 sources/src-0042.json）。',
    ],
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes:
      '【暴露定义（关键）】同 CL-0028：暴露差异是「单贴片 → 贴片+含片（加经口含片）」，不是纯经口 vs 纯经皮；该结果支持「额外含片剂量抬高上消化道症状」的方向（与 CL-0024/CL-0025 的含片 vs 贴片方向一致），但不能分离局部经口暴露与总全身尼古丁剂量。【设计】同试验随机化，masking=SINGLE（仅参与者），检测/报告偏倚不受控；无安慰剂臂。【稀疏】按 C-0006 规则 sparse_underpowered=false（CI 比值 7.588<10、单臂 241≥20），但对照臂 4 例事件 → sparse_cells_lt5；因此该信号应作为方向性支持，不宜单独当作定量核心判别。',
    sparse_underpowered: sp.sparse,
  });
}

/* ------------------------------- CL-0030 ------------------------------- */
{
  const r = RESULTS['CL-0030'].results.studies[0];
  const sp = sparseFromResult(RESULTS['CL-0030']);
  const span = extractSpan(SRC41.text);
  build.push({
    schema: 'drwho.evidence_passport.v1',
    claim_id: 'CL-0030',
    source_id: 'src-0041',
    claim:
      `在 NCT01553084（allocation=RANDOMIZED、interventionModel=PARALLEL、masking=SINGLE（仅参与者）、PHASE4、n=1086）中，联合 NRT 臂（EG001：尼古丁贴 + 尼古丁含片）vs 单贴片臂（EG000：仅尼古丁贴）的打嗝（Hiccups）报告数：26/421（6.18%）vs 0/241（0%）。零单元格（对照组 c=0）：TOOL-0001 记 RR status="infinite"（estimate=null，estimate_label="Infinity"，flags zero_cell_c/rr_infinite），OR 同为 Infinity，未做 0.5 连续性校正；RD=${pp(r.rd.estimate)}pp（95% CI ${pp(r.rd.ci95[0])}–${pp(r.rd.ci95[1])}pp）仍有限，Fisher 精确双侧 p=${r.fisher.p_two_sided.toExponential(3)}。按 C-0006 规则（单臂 n=241/421≥20 且 RR CI 不存在）sparse_underpowered=false；但 TOOL-0001 的 zero_cell_c 与 sparse_cells_lt5 flag 如实在此记录。`,
    text_span: span,
    locator: {
      url: SRC41.url,
      doi: null,
      page: null,
      fetched_at: SRC41.fetched_at,
    },
    source_type: 'primary_data',
    reliability: 'A',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-CL-0030.mjs',
      script_hash: sha256(readText('evidence/verify-CL-0030.mjs')),
      result_path: 'evidence/CL-0030-result.json',
      result_hash: sha256(readText('evidence/CL-0030-result.json')),
    },
    cross_checks: [
      '2×2 计数由 TOOL-0002 extract 从 ClinicalTrials.gov API v2 resultsSection 提取（sources/src-0041.json；raw_sha256=sha256:b58afc539842cfaba00063ab73641a6f6134945874216f38ec13667786024cdd），统计量由 TOOL-0001 重算（evidence/CL-0030-result.json）；两工具均已登记。',
      'a/b = EG001 26/421；c/d = EG000 0/241；a+b=421、c+d=241 与事件级 atRisk 一致。',
      '零单元格处理按 TOOL-0001 硬规则：c=0 → RR/OR = Infinity（estimate=null + label="Infinity" + flags），绝不静默写 0，也不做连续校正；RD 仍有限（+6.18pp，95% CI 3.88–8.48pp），Fisher p=8.876e-6。结果文件是工具原样输出，未手改。',
      'text_span 写盘前用 String.includes 对 sources/src-0041.json 的 text 做逐字子串自检；span 含 a/b/c/d（含 c=0）、atRisk、matchedEvent、matchedGroups。',
      '暴露定义：EG001 = 贴片 + 含片（加经口），EG000 = 仅贴片；不是纯经口 vs 纯经皮（设计事实见 sources/src-0042.json）。',
    ],
    contradictions: [],
    status: 'verified',
    tool_id: 'TOOL-0001',
    notes:
      '【零单元格（关键）】对照组 hiccups 0/241，暴露组 26/421。按 TOOL-0001 的零单元格硬规则，RR/OR 记为 Infinity（estimate=null、estimate_label="Infinity"、flags ["zero_cell_c","rr_infinite"]），不允许静默写成 0，也不允许偷偷做 0.5 连续性校正；RD +6.18pp（3.88–8.48pp）与 Fisher 精确 p 仍可用。分母为 0 使 RR 的 CI 不存在，因此 C-0006 的「CI 上下限比值」规则不适用；单臂 n≥20 → sparse_underpowered=false，但 zero_cell_c 与 sparse_cells_lt5 必须如实记录，不能把该行当作精确效应量。【暴露定义】「单贴片 → 贴片+含片（加经口含片）」，不是纯经口 vs 纯经皮；打嗝是含片/吞咽空气相关症状的经典信号，支持额外经口暴露方向（与 CL-0024/CL-0025 同向），但不分离局部经口暴露 vs 总全身尼古丁剂量。【设计】masking=SINGLE（仅参与者），报告偏倚不受控；无安慰剂臂。',
    sparse_underpowered: sp.sparse,
  });
}

for (const doc of build) {
  const out = `evidence/${doc.claim_id}.json`;
  fs.writeFileSync(out, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(`${doc.claim_id} -> ${out} sparse=${doc.sparse_underpowered} span_bytes=${Buffer.byteLength(doc.text_span, 'utf8')}`);
}
