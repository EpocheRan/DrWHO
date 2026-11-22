// Builder (Experimenter, T-0037): assembles sources/src-0035..0042 from the
// artifacts produced in this session. Deterministic: reads the stored tool
// outputs (sources/raw/tmp/*.json, sources/raw/protocol-*.json, *.meta.json)
// and writes the src-*.json source records. No numbers are typed in; every
// text field is the exact artifact bytes and every hash is computed from them.
import fs from 'node:fs';
import crypto from 'node:crypto';

const sha256 = (s) => 'sha256:' + crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const readText = (p) => fs.readFileSync(p, 'utf8');
const readJson = (p) => JSON.parse(readText(p).replace(/^\uFEFF/, ''));

const CTGOV = 'https://clinicaltrials.gov/api/v2/studies';
const CANON = (nct) => `https://clinicaltrials.gov/study/${nct}`;

function extractSource({ id, title, nct, artifactPath, command, accessNote }) {
  const text = readText(artifactPath);
  const parsed = JSON.parse(text);
  const prov = parsed.provenance;
  return {
    schema: 'drwho.source.v1',
    source_id: id,
    title,
    url: prov.url,
    canonical_url: CANON(nct),
    nct_id: nct,
    fetched_at: prov.fetched_at,
    source_status: 'fetched',
    retrieval: {
      tool_id: 'TOOL-0002',
      level: 'A_new_data',
      command,
      artifact_sha256: sha256(text),
      raw_response: {
        cache: `tools/sandbox/cache/${nct}.json`,
        raw_sha256: prov.raw_sha256,
      },
    },
    access_note: accessNote,
    text,
  };
}

function protocolSource({ id, title, nct, rawPath, metaPath, scopeNote, accessNote }) {
  const text = readText(rawPath);
  JSON.parse(text);
  const meta = readJson(metaPath);
  return {
    schema: 'drwho.source.v1',
    source_id: id,
    title,
    url: meta.url,
    canonical_url: CANON(nct),
    nct_id: nct,
    fetched_at: meta.fetched_at,
    source_status: 'fetched',
    retrieval: {
      tool_id: null,
      method: 'direct ClinicalTrials.gov API v2 GET (DesignModule + ArmsInterventionsModule)',
      command: 'node sources/raw/_fetch-protocols-T0037.mjs',
      raw_sha256: meta.raw_sha256,
      bytes: meta.bytes,
      scope_note: scopeNote,
    },
    access_note: accessNote,
    text,
  };
}

const T13 = 'Pharmacogenetics of Nicotine Addiction Treatment';
const T15 = 'A Comparative Effectiveness & Long Term Health Study in Wisconsin Smokers';

const sources = [
  {
    schema: 'drwho.source.v1',
    source_id: 'src-0035',
    title: T13,
    url: readJson('sources/raw/tmp/NCT01314001-study.json').provenance.url,
    canonical_url: CANON('NCT01314001'),
    nct_id: 'NCT01314001',
    fetched_at: readJson('sources/raw/tmp/NCT01314001-study.json').provenance.fetched_at,
    source_status: 'fetched',
    retrieval: {
      tool_id: 'TOOL-0002',
      level: 'A_new_data',
      command: 'node tools/sandbox/tool-0002.mjs study --db ctgov --id NCT01314001',
      artifact_sha256: sha256(readText('sources/raw/tmp/NCT01314001-study.json')),
      raw_response: {
        cache: 'tools/sandbox/cache/NCT01314001.json',
        raw_sha256: readJson('sources/raw/tmp/NCT01314001-study.json').provenance.raw_sha256,
      },
    },
    access_note:
      'TOOL-0002 study 归一化输出（canonical JSON）：6 个 eventGroups（按 title 对应 EG000 Placebo (Slow Metabolizers) / EG001 Placebo (Normal Metabolizers) / EG002 Nicotine Patch (Slow Metabolizers) / EG003 Nicotine Patch (Normal Metabolizers) / EG004 Varenicline (Slow Metabolizers) / EG005 Varenicline (Normal Metabolizers)）、59 条 AE、6 条 outcome。只取 EG002+EG003（透皮尼古丁）vs EG000+EG001（安慰剂），EG004/EG005（伐尼克兰）不进 2×2。注意：extract 子命令对 "Nausea" 会因重性事件 term "Severe nausea/vomiting/abdominal pain" 同样含子串 "nausea" 而报 event_ambiguity（TOOL-0002 拒绝猜），故 CL-0026/CL-0027 的 counts 取自本 study 输出中 term 精确等于 "Nausea"/"Diarrhea" 的 stats 数组，再按 strata 相加；strata 级抽取值另见 src-0037/src-0038（Diarrhea）与 CL-0026 的交叉核对。',
    text: readText('sources/raw/tmp/NCT01314001-study.json'),
  },
  protocolSource({
    id: 'src-0036',
    title: T13,
    nct: 'NCT01314001',
    rawPath: 'sources/raw/protocol-NCT01314001.json',
    metaPath: 'sources/raw/protocol-NCT01314001.json.meta.json',
    scopeNote: 'design/arms facts only; no 2x2 counts are derived from this record',
    accessNote:
      '仅供设计/分组事实锚定：allocation=RANDOMIZED、interventionModel=PARALLEL、masking=TRIPLE（whoMasked: PARTICIPANT/CARE_PROVIDER/INVESTIGATOR）、PHASE3、6 个 armGroups、enrollment=1246 ACTUAL。双模拟结构：Placebo 臂=外观相同的安慰剂片+安慰剂贴；Transdermal Nicotine 臂=安慰剂片+活性透皮尼古丁贴（21mg→14mg→7mg）。armGroups 顺序与 eventGroups 顺序不同（arm 2=Varenicline Slow 而 EG002=Patch Slow），任何臂对应必须按 title 而非索引。本记录不派生任何 2×2 计数。',
  }),
  extractSource({
    id: 'src-0037',
    title: T13,
    nct: 'NCT01314001',
    artifactPath: 'sources/raw/tmp/extract-NCT01314001-Diarrhea-slow.json',
    command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01314001 --event "Diarrhea" --exposed EG002 --control EG000',
    accessNote:
      'TOOL-0002 extract：事件 "Diarrhea"（Gastrointestinal disorders / other）；暴露组 EG002 Nicotine Patch (Slow Metabolizers) 30/227 vs 对照组 EG000 Placebo (Slow Metabolizers) 32/215。用于 CL-0027 的 strata 级交叉核对；"Nausea" 同参数会因 event_ambiguity 被工具拒绝。',
  }),
  extractSource({
    id: 'src-0038',
    title: T13,
    nct: 'NCT01314001',
    artifactPath: 'sources/raw/tmp/extract-NCT01314001-Diarrhea-normal.json',
    command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01314001 --event "Diarrhea" --exposed EG003 --control EG001',
    accessNote:
      'TOOL-0002 extract：事件 "Diarrhea"（Gastrointestinal disorders / other）；暴露组 EG003 Nicotine Patch (Normal Metabolizers) 24/191 vs 对照组 EG001 Placebo (Normal Metabolizers) 45/193。用于 CL-0027 的 strata 级交叉核对。',
  }),
  extractSource({
    id: 'src-0039',
    title: T15,
    nct: 'NCT01553084',
    artifactPath: 'sources/raw/tmp/extract-NCT01553084-Nausea.json',
    command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01553084 --event "Nausea" --exposed EG001 --control EG000',
    accessNote:
      'TOOL-0002 extract：事件 "Nausea"（Gastrointestinal disorders / other）；暴露组 EG001 Effectiveness of Combination NRT（贴片+含片）62/421 vs 对照组 EG000 Effectiveness of Nicotine Patch Only（单贴片）20/241。',
  }),
  extractSource({
    id: 'src-0040',
    title: T15,
    nct: 'NCT01553084',
    artifactPath: 'sources/raw/tmp/extract-NCT01553084-Indigestion.json',
    command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01553084 --event "Indigestion" --exposed EG001 --control EG000',
    accessNote:
      'TOOL-0002 extract：事件 "Indigestion"（Gastrointestinal disorders / other）；暴露组 EG001 Combination NRT（贴片+含片）42/421 vs 对照组 EG000 单贴片 4/241。',
  }),
  extractSource({
    id: 'src-0041',
    title: T15,
    nct: 'NCT01553084',
    artifactPath: 'sources/raw/tmp/extract-NCT01553084-Hiccups.json',
    command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01553084 --event "Hiccups" --exposed EG001 --control EG000',
    accessNote:
      'TOOL-0002 extract：事件 "Hiccups"（Gastrointestinal disorders / other）；暴露组 EG001 Combination NRT（贴片+含片）26/421 vs 对照组 EG000 单贴片 0/241（对照组零单元格）。',
  }),
  protocolSource({
    id: 'src-0042',
    title: T15,
    nct: 'NCT01553084',
    rawPath: 'sources/raw/protocol-NCT01553084.json',
    metaPath: 'sources/raw/protocol-NCT01553084.json.meta.json',
    scopeNote: 'design/arms facts only; no 2x2 counts are derived from this record',
    accessNote:
      '仅供设计/分组事实锚定：allocation=RANDOMIZED、interventionModel=PARALLEL、masking=SINGLE（仅 PARTICIPANT）、PHASE4、3 个 armGroups、enrollment=1086 ACTUAL。暴露差异是「单贴片 → 贴片+含片」：EG001 Combination NRT 同时给 Nicotine lozenge（2mg/4mg 按晨起吸烟潜伏期）+ Nicotine Patch，EG000 只给 Nicotine Patch（8 周 21mg→2 周 14mg→2 周 7mg）；不是「纯经口 vs 纯经皮」。本记录不派生任何 2×2 计数。',
  }),
];

for (const doc of sources) {
  const out = `sources/${doc.source_id}.json`;
  fs.writeFileSync(out, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(`${doc.source_id} -> ${out} text_bytes=${Buffer.byteLength(doc.text, 'utf8')} sha256=${doc.retrieval.artifact_sha256 || doc.retrieval.raw_sha256}`);
}
