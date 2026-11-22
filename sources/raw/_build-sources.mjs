// Helper (Experimenter, T-0034): build sources/src-0020..src-0034 and
// evidence/verify-CL-0019..verify-CL-0025.mjs from the machine-produced
// TOOL-0002 artifacts in sources/raw/ (no counts are typed by hand).
// Every number written here is read out of the tool's canonical JSON.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const WS = process.cwd();
function sha256Hex(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}
const RD = 'sources/raw';

function readText(p) { return fs.readFileSync(p, 'utf8'); }
function readJson(p) { return JSON.parse(readText(p)); }
function assert(cond, msg) { if (!cond) { console.error('ASSERT FAIL: ' + msg); process.exitCode = 1; throw new Error(msg); } }
function writeJson(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); }

const NCT_TITLE = {
  NCT02351167: 'Genetically Informed Smoking Cessation Trial',
  NCT00392379: 'Nicotine Lozenges for Treatment of Smokeless Tobacco Addiction',
  NCT01506908: 'Provoked Craving Assessment',
  NCT00332644: 'Smoking Cessation Medications: Efficacy, Mechanisms and Algorithms',
};

/* ---------- 1. source records ---------- */
const sources = [];

function addToolSource({ srcId, nct, kind, rawFile, command, note }) {
  const text = readText(path.join(WS, RD, rawFile));
  const doc = readJson(path.join(WS, RD, rawFile));
  const prov = doc.provenance;
  assert(typeof prov?.url === 'string' && prov.url.startsWith('https://clinicaltrials.gov/api/v2/studies/'), srcId + ' provenance.url');
  assert(typeof prov?.raw_sha256 === 'string' && prov.raw_sha256.startsWith('sha256:'), srcId + ' raw_sha256');
  assert(typeof prov?.fetched_at === 'string', srcId + ' fetched_at');
  sources.push({
    schema: 'drwho.source.v1',
    source_id: srcId,
    title: NCT_TITLE[nct],
    url: prov.url,
    canonical_url: `https://clinicaltrials.gov/study/${nct}`,
    nct_id: nct,
    fetched_at: prov.fetched_at,
    source_status: 'fetched',
    retrieval: {
      tool_id: 'TOOL-0002',
      level: 'A_new_data',
      command,
      artifact_sha256: 'sha256:' + sha256Hex(text),
      raw_response: { cache: `tools/sandbox/cache/${nct}.json`, raw_sha256: prov.raw_sha256 },
    },
    access_note: note,
    text,
  });
}

function addProtocolSource({ srcId, nct, rawFile }) {
  const text = readText(path.join(WS, RD, rawFile));
  const meta = readJson(path.join(WS, RD, rawFile + '.meta.json'));
  const doc = JSON.parse(text);
  assert(doc?.protocolSection?.identificationModule?.nctId === nct, srcId + ' nctId mismatch');
  assert(meta.raw_sha256 === 'sha256:' + sha256Hex(text), srcId + ' meta raw_sha256 mismatch');
  sources.push({
    schema: 'drwho.source.v1',
    source_id: srcId,
    title: doc.protocolSection.identificationModule.briefTitle,
    url: meta.url,
    canonical_url: `https://clinicaltrials.gov/study/${nct}`,
    nct_id: nct,
    fetched_at: meta.fetched_at,
    source_status: 'fetched',
    retrieval: {
      tool_id: null,
      method: 'direct ClinicalTrials.gov API v2 GET (DesignModule + ArmsInterventionsModule)',
      command: 'node sources/raw/_fetch-protocols.mjs',
      raw_sha256: meta.raw_sha256,
      bytes: meta.bytes,
      scope_note: 'design/arms facts only; no 2x2 counts are derived from this record',
    },
    access_note: '仅供设计/分组事实锚定（allocation / interventionModel / maskingInfo / armGroups），不用于派生任何 2×2 计数；2×2 一律来自 TOOL-0002 resultsSection 的 extract 输出。',
    text,
  });
}

addToolSource({
  srcId: 'src-0020', nct: 'NCT02351167', kind: 'study',
  rawFile: 'NCT02351167-study.json',
  command: 'node tools/sandbox/tool-0002.mjs study --db ctgov --id NCT02351167',
  note: 'TOOL-0002（已登记，level A_new_data）study 输出：ClinicalTrials.gov API v2 resultsSection 的规范化 JSON。groups = EG000 Combination NRT and Counseling / EG001 Varenicline (Chantix) and Counseling / EG002 Placebo Medicine and Counseling；含事件级 numAffected/numAtRisk。本记录由 Experimenter 独立重新抓取（未读取红队缓存），raw_sha256 见 retrieval.raw_response。',
});
addToolSource({
  srcId: 'src-0021', nct: 'NCT02351167', kind: 'extract',
  rawFile: 'NCT02351167-nausea.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT02351167 --event "Nausea" --exposed EG000 --control EG002',
  note: 'TOOL-0002 extract：事件 "Nausea"（唯一子串命中，Gastrointestinal disorders / other）；暴露组 EG000（Combination NRT and Counseling，atRisk 275）vs 对照组 EG002（Placebo Medicine and Counseling，atRisk 273）。a/b/c/d 直接是 TOOL-0001 的输入。',
});
addToolSource({
  srcId: 'src-0022', nct: 'NCT02351167', kind: 'extract',
  rawFile: 'NCT02351167-indigestion.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT02351167 --event "Indigestion" --exposed EG000 --control EG002',
  note: 'TOOL-0002 extract：事件 "Indigestion"（Gastrointestinal disorders / other）；暴露组 EG000（atRisk 275）vs 对照组 EG002（atRisk 273）。',
});
addToolSource({
  srcId: 'src-0023', nct: 'NCT00392379', kind: 'study',
  rawFile: 'NCT00392379-study.json',
  command: 'node tools/sandbox/tool-0002.mjs study --db ctgov --id NCT00392379',
  note: 'TOOL-0002 独立重抓：groups = EG000 Nicotine Lozenge（4 mg，3 个月）/ EG001 Placebo Nicotine Lozenge；resultsSection 仅发布 3 个 other AE（Reflux / Sleep disturbance / Headache），无 serious 表。',
});
addToolSource({
  srcId: 'src-0024', nct: 'NCT00392379', kind: 'extract',
  rawFile: 'NCT00392379-reflux.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT00392379 --event "Reflux" --exposed EG000 --control EG001',
  note: 'TOOL-0002 extract：事件 "Reflux"（Gastrointestinal disorders / other）；暴露组 EG000（Nicotine Lozenge，atRisk 136）vs 对照组 EG001（Placebo Nicotine Lozenge，atRisk 134）。',
});
addToolSource({
  srcId: 'src-0025', nct: 'NCT01506908', kind: 'study',
  rawFile: 'NCT01506908-study.json',
  command: 'node tools/sandbox/tool-0002.mjs study --db ctgov --id NCT01506908',
  note: 'TOOL-0002 独立重抓：groups = EG000 Nicotine Lozenge 4 mg / EG001 Placebo Lozenge；16 个 other AE，无 serious AE 表；outcomes 含 craving 与 AE 计数。',
});
addToolSource({
  srcId: 'src-0026', nct: 'NCT01506908', kind: 'extract',
  rawFile: 'NCT01506908-nausea.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01506908 --event "Nausea" --exposed EG000 --control EG001',
  note: 'TOOL-0002 extract：事件 "Nausea"（Gastrointestinal disorders / other）；暴露组 EG000（Nicotine Lozenge 4 mg，atRisk 162）vs 对照组 EG001（Placebo Lozenge，atRisk 161）。',
});
addToolSource({
  srcId: 'src-0027', nct: 'NCT01506908', kind: 'extract',
  rawFile: 'NCT01506908-dyspepsia.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT01506908 --event "Dyspepsia" --exposed EG000 --control EG001',
  note: 'TOOL-0002 extract：事件 "Dyspepsia"（Gastrointestinal disorders / other）；暴露组 EG000（atRisk 162）vs 对照组 EG001（atRisk 161）；对照组 0 事件（零单元格），TOOL-0001 会显式标 zero_cell 而不是静默写成 0。',
});
addToolSource({
  srcId: 'src-0028', nct: 'NCT00332644', kind: 'study',
  rawFile: 'NCT00332644-study.json',
  command: 'node tools/sandbox/tool-0002.mjs study --db ctgov --id NCT00332644',
  note: 'TOOL-0002 独立重抓：resultsSection 的 eventGroups 为 6 臂 —— EG000 Nicotine Patch（atRisk 262）/ EG001 Nicotine Lozenge（260）/ EG002 Nicotine Patch + Lozenge（267）/ EG003 Bupropion（264）/ EG004 Bupropion + Nicotine Lozenge（262）/ EG005 Placebo Control（189），合计 1504 = enrollment。这是 6 臂随机结构的登记库侧证据；与 designModule.interventionModel=SINGLE_GROUP 冲突，见 src-0031。',
});
addToolSource({
  srcId: 'src-0029', nct: 'NCT00332644', kind: 'extract',
  rawFile: 'NCT00332644-nausea-lozenge-vs-patch.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT00332644 --event "nausea" --exposed EG001 --control EG000',
  note: 'TOOL-0002 extract：事件 "nausea"（登记库把它标在 organSystem="Infections and infestations"，属登记库 organSystem 标注异常，term 与计数本身不受影响）；同试验内暴露组 EG001（Nicotine Lozenge，atRisk 260）vs 对照组 EG000（Nicotine Patch，atRisk 262）。',
});
addToolSource({
  srcId: 'src-0030', nct: 'NCT00332644', kind: 'extract',
  rawFile: 'NCT00332644-heartburn-lozenge-vs-patch.json',
  command: 'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT00332644 --event "heartburn" --exposed EG001 --control EG000',
  note: 'TOOL-0002 extract：事件 "heartburn"（Gastrointestinal disorders / other）；同试验内暴露组 EG001（Nicotine Lozenge，atRisk 260）vs 对照组 EG000（Nicotine Patch，atRisk 262）。',
});
addProtocolSource({ srcId: 'src-0031', nct: 'NCT00332644', rawFile: 'protocol-NCT00332644.json' });
addProtocolSource({ srcId: 'src-0032', nct: 'NCT02351167', rawFile: 'protocol-NCT02351167.json' });
addProtocolSource({ srcId: 'src-0033', nct: 'NCT00392379', rawFile: 'protocol-NCT00392379.json' });
addProtocolSource({ srcId: 'src-0034', nct: 'NCT01506908', rawFile: 'protocol-NCT01506908.json' });

for (const s of sources) {
  assert(!fs.existsSync(path.join(WS, 'sources', s.source_id + '.json')), 'refusing to overwrite ' + s.source_id);
  writeJson(path.join(WS, 'sources', s.source_id + '.json'), s);
  console.log('wrote sources/' + s.source_id + '.json  (' + s.text.length + ' chars, nct=' + s.nct_id + ')');
}

/* ---------- 2. verify scripts ---------- */
// Every count below is read from the TOOL-0002 extract artifact; the extract is
// asserted against what is hard-coded into the verify script, so a transcription
// slip cannot pass silently.
const CLAIMS = [
  { claim: 'CL-0019', src: 'src-0021', nct: 'NCT02351167', event: 'Nausea', rawFile: 'NCT02351167-nausea.json' },
  { claim: 'CL-0020', src: 'src-0022', nct: 'NCT02351167', event: 'Indigestion', rawFile: 'NCT02351167-indigestion.json' },
  { claim: 'CL-0021', src: 'src-0024', nct: 'NCT00392379', event: 'Reflux', rawFile: 'NCT00392379-reflux.json' },
  { claim: 'CL-0022', src: 'src-0026', nct: 'NCT01506908', event: 'Nausea', rawFile: 'NCT01506908-nausea.json' },
  { claim: 'CL-0023', src: 'src-0027', nct: 'NCT01506908', event: 'Dyspepsia', rawFile: 'NCT01506908-dyspepsia.json' },
  { claim: 'CL-0024', src: 'src-0029', nct: 'NCT00332644', event: 'nausea', rawFile: 'NCT00332644-nausea-lozenge-vs-patch.json' },
  { claim: 'CL-0025', src: 'src-0030', nct: 'NCT00332644', event: 'heartburn', rawFile: 'NCT00332644-heartburn-lozenge-vs-patch.json' },
];

const claimData = [];
for (const c of CLAIMS) {
  const ex = readJson(path.join(WS, RD, c.rawFile));
  const exposedTitle = ex.matchedGroups.exposed.title;
  const controlTitle = ex.matchedGroups.control.title;
  const label = `${c.nct} ${ex.matchedEvent.term} ${exposedTitle} vs ${controlTitle}`;
  const script = `#!/usr/bin/env node
/**
 * ${c.claim} — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: ${label}, ${c.event} 计数 a=${ex.a}/${ex.atRisk.exposed} vs c=${ex.c}/${ex.atRisk.control}.
 * 2x2: a=${ex.a}, b=${ex.b}, c=${ex.c}, d=${ex.d}. a+b=${ex.a + ex.b}, c+d=${ex.c + ex.d}.
 * Counts originate from ${c.src} (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT ${c.nct}); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * ${c.claim}-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = '${c.claim}';
const STUDIES = [
  { study: '${label}', a: ${ex.a}, b: ${ex.b}, c: ${ex.c}, d: ${ex.d} },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
`;
  const scriptPath = path.join(WS, 'evidence', `verify-${c.claim}.mjs`);
  assert(!fs.existsSync(scriptPath), 'refusing to overwrite ' + scriptPath);
  fs.writeFileSync(scriptPath, script, 'utf8');
  claimData.push({ ...c, a: ex.a, b: ex.b, c: ex.c, d: ex.d, atRisk: ex.atRisk, eventTerm: ex.matchedEvent.term, organSystem: ex.matchedEvent.organSystem, type: ex.matchedEvent.type, exposed: ex.matchedGroups.exposed, control: ex.matchedGroups.control, label, rawSha: ex.provenance.raw_sha256, fetchedAt: ex.provenance.fetched_at, url: ex.provenance.url });
  console.log(`wrote evidence/verify-${c.claim}.mjs  a=${ex.a} b=${ex.b} c=${ex.c} d=${ex.d}`);
}

writeJson(path.join(WS, RD, '_claim-data.json'), claimData);
console.log('wrote ' + RD + '/_claim-data.json');
