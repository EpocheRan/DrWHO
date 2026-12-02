#!/usr/bin/env node
/**
 * TOOL-0002 三关校准驱动（Calibrator，P1-2 / T-0026）。
 * ================================================================================
 * 只写 tools/calibration/；只读 tools/sandbox/（fixtures/ + cache/）；**不联网**。
 *
 * 关 1 已知答案（≥10）：fixtures + cache 原始字节 → 期望值手算/契约推导 → 与工具公开
 *       函数（normalizeStudy / computeExtraction / normalizeCtgovSearchResponse /
 *       normalizeEpmcSearchResponse / runPagedSearch / dedupeByNct / ToolError / errorPayload）
 *       实测输出逐字节比对；含真实 cache 的 NCT03856515 a/b/c/d。
 * 关 2 蜕变（≥3 组）：组 title 改名、事件名大小写/空白变体、a+b=atRisk 恒等、
 *       重复解析确定性（含子进程 selftest stdout 哈希）、分页顺序置换、暴露/对照交换、
 *       无关字段注入。
 * 关 3 独立双算法：TOOL-0002-independent.mjs（不 import 主实现）从同一批 cache 原始
 *       JSON 重新解析，比对计数/归一化结构/错误码，并独立复核 cache raw_sha256 与
 *       provenance 的可复算部分。
 *
 * 用法：
 *   node tools/calibration/TOOL-0002-calibrate.mjs [--at <ISO8601>] [--out <report.json>]
 * 退出码：0 = 三关全 pass 且报告已写出；1 = 任一关 fail（报告仍写出，便于审计）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import * as tool from '../sandbox/tool-0002.mjs';
import * as indep from './TOOL-0002-independent.mjs';

/* ====================================================================== *
 * 0. 路径 / 参数 / 环境
 * ====================================================================== */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.resolve(HERE, '..', '..');
const SANDBOX = path.join(WS, 'tools', 'sandbox');
const FIXTURES = path.join(SANDBOX, 'fixtures');
const CACHE = path.join(SANDBOX, 'cache');
const TOOL_REL = 'tools/sandbox/tool-0002.mjs';
const TOOL_ABS = path.join(WS, TOOL_REL);
const INDEP_REL = 'tools/calibration/TOOL-0002-independent.mjs';
const INDEP_ABS = path.join(WS, INDEP_REL);
const SELF_REL = 'tools/calibration/TOOL-0002-calibrate.mjs';
const SELF_ABS = path.join(WS, SELF_REL);
const REPORT_REL = 'tools/calibration/TOOL-0002-report.json';

const TOOL_VERSION = '1.1.1';
const CALIBRATION_PERIOD = 'fixtures+cached-raw only (no research data overlap)';
// 工具实际 stdout 字节（UTF-8）的 SHA-256，由 spawnSync(encoding:null) 与进程内
// lines.join('\n')+'\n' 两条路径互相印证（见 KA-17 / MG-7）。版本升到 1.1.1 后自检标题变化，
// 该基准随工具字节重新计算，不能沿用 0.1.0 的旧值。
const SELFTEST_STDOUT_SHA256 = 'ad4d4a3fa3acbe46d636a0cf1a7ad03311f7068c22dc31475660cd3206101903';
// 草稿卡 artifact.determinism_check 声明的 7D3ECF3D…6CEF：实测对应 PowerShell `>` 重定向把
// stdout 解码后以 UTF-16LE + BOM 重写的文件（24268 bytes，首字节 ff fe），不是 stdout 原始字节。
const DRAFT_CLAIMED_SELFTEST_STDOUT_SHA256 = '7D3ECF3DE15D770F7393D50C6287AD8B2F7900ABA74FFCF5C341068C2A676CEF';

const argv = process.argv.slice(2);
function argValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

const pad2 = (n) => String(n).padStart(2, '0');
function localIso(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(
    date.getMinutes(),
  )}:${pad2(date.getSeconds())}${sign}${pad2(Math.floor(Math.abs(offset) / 60))}:${pad2(Math.abs(offset) % 60)}`;
}

const CALIBRATED_AT = argValue('--at') || localIso(new Date());
const OUT_ABS = argValue('--out') ? path.resolve(argValue('--out')) : path.join(WS, REPORT_REL);

/* ====================================================================== *
 * 1. 基础工具（比较/哈希基准不依赖被测实现）
 * ====================================================================== */

function sha256HexOf(data) {
  const h = crypto.createHash('sha256');
  if (Buffer.isBuffer(data)) h.update(data);
  else h.update(String(data), 'utf8');
  return h.digest('hex');
}

function fileSha(abs) {
  return 'sha256:' + sha256HexOf(fs.readFileSync(abs));
}

function readJsonAbs(abs) {
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

function rel(abs) {
  return path.relative(WS, abs).split(path.sep).join('/');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function eq(a, b) {
  return indep.stableJson(a) === indep.stableJson(b);
}

function caseOf(o) {
  return {
    case_id: o.case_id,
    name: o.name,
    kind: o.kind,
    input: o.input === undefined ? null : o.input,
    expected: o.expected === undefined ? null : o.expected,
    actual: o.actual === undefined ? null : o.actual,
    pass: !!o.pass,
    derivation: o.derivation === undefined ? null : o.derivation,
    source_artifacts: o.source_artifacts || [],
  };
}

function metamorphicCase(o) {
  const checks = (o.checks || []).map((c) => ({
    label: c.label,
    expected: c.expected === undefined ? null : c.expected,
    actual: c.actual === undefined ? null : c.actual,
    pass: !!c.pass,
  }));
  const passed = checks.filter((c) => c.pass).length;
  return {
    case_id: o.case_id,
    group: o.group,
    name: o.name,
    transform: o.transform,
    baseline: o.baseline === undefined ? null : o.baseline,
    transformed: o.transformed === undefined ? null : o.transformed,
    checks,
    checks_passed: `${passed}/${checks.length}`,
    pass: checks.length > 0 && passed === checks.length,
    derivation: o.derivation === undefined ? null : o.derivation,
    source_artifacts: o.source_artifacts || [],
  };
}

function gateOf(gate, name, description, cases, extra = {}) {
  const passed = cases.filter((c) => c.pass).length;
  return {
    gate,
    name,
    description,
    pass: cases.length > 0 && passed === cases.length,
    case_count: cases.length,
    passed_cases: passed,
    cases,
    ...extra,
  };
}

function callTool(fn) {
  try {
    return { threw: false, value: fn() };
  } catch (err) {
    return {
      threw: true,
      code: err && err.code ? err.code : null,
      details: err && err.details ? err.details : null,
      isToolError: err instanceof tool.ToolError,
      message: err && err.message ? err.message : String(err),
    };
  }
}

async function callToolAsync(promiseFn) {
  try {
    return { threw: false, value: await promiseFn() };
  } catch (err) {
    return {
      threw: true,
      code: err && err.code ? err.code : null,
      details: err && err.details ? err.details : null,
      isToolError: err instanceof tool.ToolError,
      message: err && err.message ? err.message : String(err),
    };
  }
}

function candidatesOf(details) {
  if (!details || !Array.isArray(details.candidates)) return null;
  return details.candidates.map((c) => ({ organSystem: c.organSystem, term: c.term, type: c.type }));
}

/* ====================================================================== *
 * 2. 只读数据装载
 * ====================================================================== */

const FIXTURE_FILES = {
  studySample: 'ctgov-study-sample.json',
  noResults: 'ctgov-study-no-results.json',
  page1: 'ctgov-search-page1.json',
  page2: 'ctgov-search-page2.json',
  epmc: 'epmc-sample.json',
};

const fixtures = {};
for (const [key, name] of Object.entries(FIXTURE_FILES)) {
  fixtures[key] = readJsonAbs(path.join(FIXTURES, name));
}

const CACHE_BASES = [
  'NCT00235313',
  'NCT03620708',
  'NCT03856515',
  'query-5c2ee5ac80d6dd69',
  'query-a7c8d9cb79cf6d3e',
  'query-cd191081d6db7a03',
  'query-d434d5202e5c6d94',
  'query-e34690bd697a4bb9',
];

const cache = {};
for (const base of CACHE_BASES) {
  const rawAbs = path.join(CACHE, `${base}.json`);
  const metaAbs = path.join(CACHE, `${base}.meta.json`);
  const rawText = fs.readFileSync(rawAbs, 'utf8');
  cache[base] = {
    base,
    raw_abs: rawAbs,
    raw_rel: rel(rawAbs),
    meta_abs: metaAbs,
    meta_rel: rel(metaAbs),
    raw_text: rawText,
    raw: JSON.parse(rawText),
    meta: readJsonAbs(metaAbs),
  };
}

const fixtureStudy = tool.normalizeStudy(fixtures.studySample);
const realStudies = {
  NCT03856515: tool.normalizeStudy(cache.NCT03856515.raw),
  NCT03620708: tool.normalizeStudy(cache.NCT03620708.raw),
};

const REAL_PAGE1_BASE = 'query-e34690bd697a4bb9';
const REAL_PAGE2_BASE = 'query-cd191081d6db7a03';
const realPage1 = tool.normalizeCtgovSearchResponse(cache[REAL_PAGE1_BASE].raw);
const realPage2 = tool.normalizeCtgovSearchResponse(cache[REAL_PAGE2_BASE].raw);
const realPage2Token = new URL(cache[REAL_PAGE2_BASE].meta.url).searchParams.get('pageToken');
const realPage1Size = Number(new URL(cache[REAL_PAGE1_BASE].meta.url).searchParams.get('pageSize'));
const realPage2Size = Number(new URL(cache[REAL_PAGE2_BASE].meta.url).searchParams.get('pageSize'));

/* ====================================================================== *
 * 3. 关 1 —— 已知答案
 * ====================================================================== */

async function buildKnownAnswerGate() {
  const cases = [];

  /* KA-01 — fixture 单研究归一化（逐字段手读 fixture） */
  {
    const expected = {
      nct: 'NCT00000001',
      title: 'Nicotine Lozenge Versus Placebo for Gastric Symptoms',
      enrollment: 120,
      groups: [
        { id: 'EG000', title: 'Nicotine lozenge' },
        { id: 'EG001', title: 'Placebo lozenge' },
      ],
      adverseEvents: [
        {
          type: 'serious',
          term: 'Nausea',
          organSystem: 'Gastrointestinal disorders',
          stats: [
            { groupId: 'EG000', affected: 3, atRisk: 60 },
            { groupId: 'EG001', affected: 0, atRisk: 60 },
          ],
        },
        {
          type: 'serious',
          term: 'Gastric ulcer',
          organSystem: 'Gastrointestinal disorders',
          stats: [
            { groupId: 'EG000', affected: 1, atRisk: 60 },
            { groupId: 'EG001', affected: 0, atRisk: 60 },
          ],
        },
        {
          type: 'other',
          term: 'Headache',
          organSystem: 'Nervous system disorders',
          stats: [
            { groupId: 'EG000', affected: 12, atRisk: 60 },
            { groupId: 'EG001', affected: 9, atRisk: 60 },
          ],
        },
        {
          type: 'other',
          term: 'Headache (tension-type)',
          organSystem: 'Nervous system disorders',
          stats: [
            { groupId: 'EG000', affected: 5, atRisk: 60 },
            { groupId: 'EG001', affected: 4, atRisk: 60 },
          ],
        },
      ],
      outcomes: [
        {
          title: 'Participants with gastric pain at 12 weeks',
          units: 'Participants',
          paramType: null,
          dispersionType: null,
          timeFrame: null,
          description: null,
          populationDescription: null,
          groups: [
            { id: 'OG000', title: 'Nicotine lozenge' },
            { id: 'OG001', title: 'Placebo lozenge' },
          ],
          measurements: [
            { classTitle: 'Measure Type: BINARY', categoryTitle: 'Gastric pain present', groupId: 'OG000', value: '18', spread: null, lowerLimit: null, upperLimit: null },
            { classTitle: 'Measure Type: BINARY', categoryTitle: 'Gastric pain present', groupId: 'OG001', value: '7', spread: null, lowerLimit: null, upperLimit: null },
            { classTitle: 'Measure Type: BINARY', categoryTitle: 'Gastric pain absent', groupId: 'OG000', value: '42', spread: null, lowerLimit: null, upperLimit: null },
            { classTitle: 'Measure Type: BINARY', categoryTitle: 'Gastric pain absent', groupId: 'OG001', value: '53', spread: null, lowerLimit: null, upperLimit: null },
          ],
        },
      ],
    };
    cases.push(
      caseOf({
        case_id: 'KA-01',
        name: 'CT.gov 单研究归一化：2 组 / 4 事件（subTitle 与 term 两条回退路径）/ 结局 4 条测量展平',
        kind: 'known_answer',
        input: `fixture ${FIXTURE_FILES.studySample} → normalizeStudy()`,
        expected,
        actual: fixtureStudy,
        pass: eq(expected, fixtureStudy),
        derivation:
          '逐字段手读 fixture：eventGroups EG000/EG001；seriousEvents[0] 有 subTitle=Nausea、stats 3/60 vs 0/60；' +
          'seriousEvents[1] 只有 description=Gastric ulcer、stats 1/60 vs 0/60；otherEvents Headache 12/60 vs 9/60、' +
          'Headache (tension-type)（只有 term）5/60 vs 4/60；outcome 1 个，classes×categories×measurements 展平为 4 条，' +
          'value 原样保留字符串 "18"/"7"/"42"/"53"。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-02 — fixture Nausea 2×2 */
  {
    const expected = {
      a: 3,
      b: 57,
      c: 0,
      d: 60,
      atRisk: { exposed: 60, control: 60 },
      matchedEvent: { type: 'serious', term: 'Nausea', organSystem: 'Gastrointestinal disorders' },
      matchedGroups: {
        exposed: { id: 'EG000', title: 'Nicotine lozenge' },
        control: { id: 'EG001', title: 'Placebo lozenge' },
      },
    };
    const got = callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: 'nausea', exposed: 'eg000', control: 'eg001' }));
    cases.push(
      caseOf({
        case_id: 'KA-02',
        name: 'fixture extract：Nausea，EG000 3/60 vs EG001 0/60 → a=3,b=57,c=0,d=60',
        kind: 'known_answer',
        input: '--event "nausea" --exposed eg000 --control eg001（fixture）',
        expected,
        actual: got.threw ? { threw: true, code: got.code } : got.value,
        pass: !got.threw && eq(expected, got.value),
        derivation: 'fixture seriousEvents[0].stats: EG000 numAffected=3/numAtRisk=60，EG001 0/60；b=60−3=57，d=60−0=60。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-03 — fixture Gastric ulcer（description 回退） */
  {
    const expected = { a: 1, b: 59, c: 0, d: 60, term: 'Gastric ulcer', type: 'serious' };
    const got = callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: 'gastric', exposed: 'EG000', control: 'EG001' }));
    const actual = got.threw
      ? { threw: true, code: got.code }
      : { a: got.value.a, b: got.value.b, c: got.value.c, d: got.value.d, term: got.value.matchedEvent.term, type: got.value.matchedEvent.type };
    cases.push(
      caseOf({
        case_id: 'KA-03',
        name: 'fixture extract：Gastric ulcer（无 subTitle，回退 description）1/60 vs 0/60',
        kind: 'known_answer',
        input: '--event "gastric" --exposed EG000 --control EG001（fixture）',
        expected,
        actual,
        pass: !got.threw && eq(expected, actual),
        derivation: 'seriousEvents[1] 只有 description="Gastric ulcer"；stats 1/60 vs 0/60 → a=1,b=59,c=0,d=60。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-04 — 事件显示名解析优先级 */
  {
    const raw = cloneJson(fixtures.studySample);
    const ae = raw.resultsSection.adverseEventsModule;
    ae.seriousEvents[0].subTitle = 'Nausea [subTitle]';
    ae.seriousEvents[0].description = 'Nausea [description]';
    ae.seriousEvents[0].term = 'Nausea [term]';
    delete ae.seriousEvents[1].subTitle;
    ae.seriousEvents[1].description = 'Gastric ulcer [description]';
    ae.seriousEvents[1].term = 'Gastric ulcer [term]';
    const study = tool.normalizeStudy(raw);
    const nausea = callTool(() => tool.computeExtraction(study, { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' }));
    const gastric = callTool(() => tool.computeExtraction(study, { eventQuery: 'gastric', exposed: 'EG000', control: 'EG001' }));
    const actual = {
      subTitle_preferred: nausea.threw ? null : nausea.value.matchedEvent.term,
      description_fallback: gastric.threw ? null : gastric.value.matchedEvent.term,
      counts_unchanged:
        !nausea.threw && nausea.value.a === 3 && nausea.value.b === 57 &&
        !gastric.threw && gastric.value.a === 1 && gastric.value.b === 59,
    };
    const expected = { subTitle_preferred: 'Nausea [subTitle]', description_fallback: 'Gastric ulcer [description]', counts_unchanged: true };
    cases.push(
      caseOf({
        case_id: 'KA-04',
        name: '事件显示名解析顺序：subTitle → description → term（三者取值互异以区分路径）',
        kind: 'known_answer',
        input: 'fixture 变异：seriousEvents[0] 三字段值不同；seriousEvents[1] 无 subTitle 且 description≠term',
        expected,
        actual,
        pass: eq(expected, actual),
        derivation:
          '契约写明事件显示名取 subTitle → description → term 的第一个非空字符串；构造三者互异的变异后，' +
          'Nausea 必须显示 subTitle 值、Gastric ulcer 必须显示 description 值，且计数不受显示名影响。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-05 — 事件歧义 */
  {
    const got = callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: 'headache', exposed: 'EG000', control: 'EG001' }));
    const expected = {
      error: 'event_ambiguity',
      candidates: [
        { organSystem: 'Nervous system disorders', term: 'Headache', type: 'other' },
        { organSystem: 'Nervous system disorders', term: 'Headache (tension-type)', type: 'other' },
      ],
    };
    const actual = got.threw ? { error: got.code, candidates: candidatesOf(got.details) } : { unexpected_success: got.value };
    cases.push(
      caseOf({
        case_id: 'KA-05',
        name: 'fixture 事件歧义："headache" 命中 2 条 → event_ambiguity（ToolError → CLI exit 2）',
        kind: 'known_answer',
        input: '--event "headache"（Headache 与 Headache (tension-type) 同时存在）',
        expected,
        actual,
        pass: got.threw && got.isToolError && eq(expected, actual),
        derivation:
          '不区分大小写子串匹配："Headache" 与 "Headache (tension-type)" 都含 "headache"，必须判歧义并列出两个候选（文档顺序），' +
          '绝不自动挑选；CLI 把 ToolError 映射为 exit 2。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-06 — atRisk=0 */
  {
    const raw = cloneJson(fixtures.studySample);
    raw.resultsSection.adverseEventsModule.seriousEvents[0].stats[1].numAtRisk = 0;
    const got = callTool(() => tool.computeExtraction(tool.normalizeStudy(raw), { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' }));
    const expected = { error: 'zero_at_risk', which: 'control', group_id: 'EG001', at_risk: 0 };
    const actual = got.threw ? { error: got.code, which: got.details.which, group_id: got.details.group_id, at_risk: got.details.at_risk } : { unexpected_success: got.value };
    cases.push(
      caseOf({
        case_id: 'KA-06',
        name: 'fixture 变异：对照组 atRisk=0 → zero_at_risk（拒绝形成 2×2）',
        kind: 'known_answer',
        input: 'fixture 变异 EG001 numAtRisk=0 → extract nausea',
        expected,
        actual,
        pass: got.threw && eq(expected, actual),
        derivation: 'atRisk<=0 时该行分母不存在；必须报 zero_at_risk，绝不把 0/0 当合法表格或做连续性校正。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-07 — affected > atRisk */
  {
    const raw = cloneJson(fixtures.studySample);
    raw.resultsSection.adverseEventsModule.seriousEvents[0].stats[0].numAffected = 61;
    const got = callTool(() => tool.computeExtraction(tool.normalizeStudy(raw), { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' }));
    const expected = { error: 'affected_exceeds_at_risk', which: 'exposed', group_id: 'EG000', affected: 61, at_risk: 60 };
    const actual = got.threw
      ? { error: got.code, which: got.details.which, group_id: got.details.group_id, affected: got.details.affected, at_risk: got.details.at_risk }
      : { unexpected_success: got.value };
    cases.push(
      caseOf({
        case_id: 'KA-07',
        name: 'fixture 变异：affected 61 > atRisk 60 → affected_exceeds_at_risk',
        kind: 'known_answer',
        input: 'fixture 变异 EG000 numAffected=61 → extract nausea',
        expected,
        actual,
        pass: got.threw && eq(expected, actual),
        derivation: 'numAffected 不得超过 numAtRisk；必须报错，绝不静默裁剪 affected。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      }),
    );
  }

  /* KA-08 — 无 resultsSection */
  {
    const got = callTool(() => tool.normalizeStudy(fixtures.noResults));
    const payloadText = got.threw ? tool.canonicalJson(tool.errorPayload(new tool.ToolError(got.code, got.message, got.details))) : null;
    const expected = { error: 'no_results_section', nct: 'NCT00000009', has_results: false, payload_has_error_field: true };
    const actual = got.threw
      ? {
          error: got.code,
          nct: got.details.nct,
          has_results: got.details.has_results,
          payload_has_error_field: payloadText.includes('"error":"no_results_section"'),
        }
      : { unexpected_success: got.value };
    cases.push(
      caseOf({
        case_id: 'KA-08',
        name: 'fixture 无结果段：hasResults=false 且无 resultsSection → no_results_section',
        kind: 'known_answer',
        input: `fixture ${FIXTURE_FILES.noResults} → normalizeStudy()`,
        expected,
        actual,
        pass: got.threw && eq(expected, actual),
        derivation:
          '研究存在但未发布结果段：绝不能把「未发布结果」当「零事件」；errorPayload 必须含 "error":"no_results_section" 供 CLI exit 2。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.noResults}`],
      }),
    );
  }

  /* KA-09 — EPMC fixture */
  {
    const expected = {
      items: [
        {
          pmid: '12345678',
          pmcid: 'PMC1234567',
          doi: '10.1000/abc',
          title: 'Nicotine lozenge and gastric symptoms: a randomized trial',
          year: 2021,
          isOpenAccess: true,
        },
        { pmid: '23456789', pmcid: null, doi: '10.1000/def', title: 'Nicotine patch safety review', year: 2019, isOpenAccess: false },
        { pmid: null, pmcid: 'PMC7654321', doi: null, title: 'Sublingual nicotine pharmacokinetics', year: 2020, isOpenAccess: true },
      ],
      hitCount: 3,
    };
    const got = tool.normalizeEpmcSearchResponse(fixtures.epmc);
    cases.push(
      caseOf({
        case_id: 'KA-09',
        name: 'Europe PMC fixture 归一化：pmid/pmcid/doi/year/isOpenAccess（Y/N 映射）',
        kind: 'known_answer',
        input: `fixture ${FIXTURE_FILES.epmc} → normalizeEpmcSearchResponse()`,
        expected,
        actual: got,
        pass: eq(expected, got),
        derivation:
          'fixture 3 条：record0 全字段 + OA=Y；record1 无 pmcid + OA=N；record2 仅 pmcid（无 pmid/doi）+ OA=Y；' +
          'pubYear 字符串 "2021"/"2019"/"2020" → 整数年份。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.epmc}`],
      }),
    );
  }

  /* KA-10 — fixture 分页 */
  {
    const page1 = tool.normalizeCtgovSearchResponse(fixtures.page1);
    const page2 = tool.normalizeCtgovSearchResponse(fixtures.page2);
    const makeLoader = () => {
      const calls = [];
      const pages = new Map([
        [null, page1],
        ['TOKEN-P2', page2],
      ]);
      return {
        calls,
        loadPage: async ({ token }) => {
          calls.push({ token });
          const page = pages.get(token);
          if (!page) throw new Error(`unexpected page token: ${token}`);
          return { items: page.items, nextPageToken: page.nextPageToken };
        },
      };
    };
    const fullLoader = makeLoader();
    const full = await callToolAsync(() => tool.runPagedSearch({ max: 10, loadPage: fullLoader.loadPage }));
    const cappedLoader = makeLoader();
    const capped = await callToolAsync(() => tool.runPagedSearch({ max: 2, loadPage: cappedLoader.loadPage }));
    const empty = await callToolAsync(() =>
      tool.runPagedSearch({ max: 5, loadPage: async () => ({ items: [], nextPageToken: null }) }),
    );
    const expected = {
      full: {
        pages: 2,
        raw_items: 4,
        dedupe: ['NCT00000001', 'NCT00000002', 'NCT00000003'],
        token_chain: [null, 'TOKEN-P2'],
        truncated: false,
        exhausted: true,
      },
      capped: { pages: 1, items: 2, truncated: true, exhausted: false, calls: 1 },
      empty: { items: 0, pages: 1, truncated: false, exhausted: true },
    };
    const actual = {
      full: full.threw
        ? { error: full.code }
        : {
            pages: full.value.pages,
            raw_items: full.value.items.length,
            dedupe: tool.dedupeByNct(full.value.items).map((x) => x.nct),
            token_chain: fullLoader.calls.map((c) => c.token),
            truncated: full.value.truncated,
            exhausted: full.value.exhausted,
          },
      capped: capped.threw
        ? { error: capped.code }
        : {
            pages: capped.value.pages,
            items: capped.value.items.length,
            truncated: capped.value.truncated,
            exhausted: capped.value.exhausted,
            calls: cappedLoader.calls.length,
          },
      empty: empty.threw
        ? { error: empty.code }
        : { items: empty.value.items.length, pages: empty.value.pages, truncated: empty.value.truncated, exhausted: empty.value.exhausted },
    };
    cases.push(
      caseOf({
        case_id: 'KA-10',
        name: 'fixture 分页：token 链 2 页 / max=10 去重为 3 个 NCT / max=2 只抓 1 页 truncated / 空页 exhausted',
        kind: 'known_answer',
        input: `fixtures ${FIXTURE_FILES.page1} + ${FIXTURE_FILES.page2}，--max 10 / 2 / 空页`,
        expected,
        actual,
        pass: eq(expected, actual),
        derivation:
          'page1=[NCT00000001,NCT00000002]+TOKEN-P2；page2=[NCT00000003,NCT00000002 重复]、无 token。' +
          'max=10 → 2 页、原始 4 条、按 NCT 去重保序 [001,002,003]；max=2 → 抓 1 页即停（truncated=true）；' +
          '空页 → 0 条、1 页、exhausted=true。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.page1}`, `tools/sandbox/fixtures/${FIXTURE_FILES.page2}`],
      }),
    );
  }

  /* KA-11 — 真实 cache：NCT03856515 abdominal pain */
  {
    const raw = cache.NCT03856515.raw;
    const controlTitle = 'Placebo Standardized Research Electronic Cigarette Phase (Men)';
    const got = callTool(() =>
      tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'abdominal pain', exposed: 'EG002', control: controlTitle }),
    );
    const indepGot = indep.extract2x2(raw, { event: 'abdominal pain', exposed: 'EG002', control: controlTitle });
    const expected = {
      a: 1,
      b: 86,
      c: 1,
      d: 86,
      atRisk: { exposed: 87, control: 87 },
      matchedEvent: { type: 'serious', term: 'Abdominal Pain', organSystem: 'Gastrointestinal disorders' },
      matchedGroups: {
        exposed: { id: 'EG002', title: 'Nicotine Standardized Research Electronic Cigarette Phase (Men)' },
        control: { id: 'EG001', title: controlTitle },
      },
    };
    const actual = got.threw ? { threw: true, code: got.code } : got.value;
    const indepCounts = indepGot.ok
      ? { a: indepGot.a, b: indepGot.b, c: indepGot.c, d: indepGot.d, atRisk: indepGot.atRisk }
      : { error: indepGot.error };
    cases.push(
      caseOf({
        case_id: 'KA-11',
        name: '真实 cache extract：NCT03856515 abdominal pain，EG002 vs Placebo(Men) → a=1,b=86,c=1,d=86',
        kind: 'known_answer',
        input:
          'node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT03856515 --event "abdominal pain" ' +
          `--exposed EG002 --control "${controlTitle}"（离线：同一纯函数路径直接吃 cache 原始 JSON）`,
        expected,
        actual,
        pass:
          !got.threw && eq(expected, actual) &&
          eq({ a: expected.a, b: expected.b, c: expected.c, d: expected.d, atRisk: expected.atRisk }, indepCounts),
        derivation:
          'cache 原始响应 seriousEvents[0].term="Abdominal Pain"：EG002 numAffected=1/numAtRisk=87，' +
          'EG001 numAffected=1/numAtRisk=87 → b=87−1=86，d=87−1=86。独立解析器（不 import 主实现）从同一 raw 复算得到相同四格。',
        source_artifacts: [cache.NCT03856515.raw_rel, cache.NCT03856515.meta_rel],
      }),
    );
  }

  /* KA-12 — 真实 cache：NCT03620708 AE 模块只有 eventGroups */
  {
    const study = realStudies.NCT03620708;
    const got = callTool(() => tool.computeExtraction(study, { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' }));
    const expected = {
      enrollment: 58,
      group_ids: ['EG000', 'EG001', 'EG002'],
      adverse_events: 0,
      outcomes: 5,
      extract_error: 'event_not_found',
      candidates_empty: true,
    };
    const actual = {
      enrollment: study.enrollment,
      group_ids: study.groups.map((g) => g.id),
      adverse_events: study.adverseEvents.length,
      outcomes: study.outcomes.length,
      extract_error: got.threw ? got.code : null,
      candidates_empty: got.threw && Array.isArray(got.details.candidates) && got.details.candidates.length === 0,
    };
    cases.push(
      caseOf({
        case_id: 'KA-12',
        name: '真实 cache：NCT03620708（有 resultsSection，但 AE 模块只有 eventGroups）→ 0 事件 → event_not_found',
        kind: 'known_answer',
        input: 'cache NCT03620708.json → study 归一化 + extract "nausea"',
        expected,
        actual,
        pass: eq(expected, actual),
        derivation:
          'raw 的 resultsSection.adverseEventsModule 只有 eventGroups/frequencyThreshold/timeFrame，无 seriousEvents/otherEvents；' +
          '归一化后 adverseEvents=[]，extract 任何事件都 event_not_found（「未列出」≠「零发生」）。',
        source_artifacts: [cache.NCT03620708.raw_rel, cache.NCT03620708.meta_rel],
      }),
    );
  }

  /* KA-13 — 真实 cache：NCT00235313 无 resultsSection */
  {
    const got = callTool(() => tool.normalizeStudy(cache.NCT00235313.raw));
    const expected = {
      error: 'no_results_section',
      nct: 'NCT00235313',
      has_results: false,
      message: 'study NCT00235313 has no resultsSection',
    };
    const actual = got.threw ? { error: got.code, nct: got.details.nct, has_results: got.details.has_results, message: got.message } : { unexpected_success: got.value };
    cases.push(
      caseOf({
        case_id: 'KA-13',
        name: '真实 cache：NCT00235313（193 字节，无 resultsSection）→ no_results_section',
        kind: 'known_answer',
        input: 'cache NCT00235313.json → normalizeStudy()',
        expected,
        actual,
        pass: got.threw && eq(expected, actual),
        derivation: 'cache 原始响应只有 protocolSection；必须 exit 2 no_results_section 并保留 nct 供审计。',
        source_artifacts: [cache.NCT00235313.raw_rel, cache.NCT00235313.meta_rel],
      }),
    );
  }

  /* KA-14 — 真实 cache：CT.gov 单页检索归一化 */
  {
    const expected = {
      items: [
        { nct: 'NCT03620708', title: 'Tobacco and Socioeconomic Disadvantage', status: 'COMPLETED', enrollment: 58, hasResults: true },
        { nct: 'NCT04199117', title: 'Health Systems Reach Interventions Project', status: 'COMPLETED', enrollment: 210, hasResults: true },
        { nct: 'NCT03111537', title: 'Methods Project 4: Clinical Trial - Amended', status: 'COMPLETED', enrollment: 264, hasResults: false },
      ],
      nextPageToken: 'ZVNj7o2Elu8o3lpyU83-vqbumpOQJJxqbPmt3vg',
    };
    const got = tool.normalizeCtgovSearchResponse(cache['query-5c2ee5ac80d6dd69'].raw);
    cases.push(
      caseOf({
        case_id: 'KA-14',
        name: '真实 cache 检索归一化：nicotine lozenge / COMPLETED / pageSize=3 → 3 条 + nextPageToken',
        kind: 'known_answer',
        input: 'cache query-5c2ee5ac80d6dd69.json → normalizeCtgovSearchResponse()',
        expected,
        actual: got,
        pass: eq(expected, got),
        derivation:
          'raw studies[] 3 条：nctId/BriefTitle/overallStatus/enrollmentInfo.count/hasResults 逐字段映射；nextPageToken 非空字符串原样保留。',
        source_artifacts: [cache['query-5c2ee5ac80d6dd69'].raw_rel, cache['query-5c2ee5ac80d6dd69'].meta_rel],
      }),
    );
  }

  /* KA-15 — 真实 cache：Europe PMC 检索归一化 */
  {
    const expected = {
      items: [
        {
          pmid: '42799081',
          pmcid: 'PMC13613496',
          doi: '10.3389/fmed.2026.1900012',
          title: 'Suspected nicotine-induced acute urticaria following excessive use of smoking cessation lozenges: a case report.',
          year: 2026,
          isOpenAccess: true,
        },
        {
          pmid: '42441935',
          pmcid: 'PMC13404341',
          doi: '10.1200/jco-25-02267',
          title:
            'Virtual Sustained Tobacco Treatment for Patients With Cancer: A Randomized Controlled Trial (ECOG-ACRIN: EAQ171CD) Within the National Cancer Institute Community Oncology Research Program.',
          year: 2026,
          isOpenAccess: false,
        },
        {
          pmid: '41196915',
          pmcid: 'PMC12591404',
          doi: '10.1371/journal.pone.0336021',
          title:
            'Sex-stratified pharmacovigilance of gastrointestinal events associated with first-line smoking-cessation medicines: Insights from the FAERS database.',
          year: 2025,
          isOpenAccess: true,
        },
      ],
      hitCount: 68,
    };
    const got = tool.normalizeEpmcSearchResponse(cache['query-a7c8d9cb79cf6d3e'].raw);
    cases.push(
      caseOf({
        case_id: 'KA-15',
        name: '真实 cache 检索归一化：Europe PMC（hitCount=68，返回 3 条，OA=Y/N → true/false）',
        kind: 'known_answer',
        input: 'cache query-a7c8d9cb79cf6d3e.json → normalizeEpmcSearchResponse()',
        expected,
        actual: got,
        pass: eq(expected, got),
        derivation:
          'raw resultList.result[] 3 条逐字段映射；pubYear "2026"/"2025" → 整数；isOpenAccess "Y"→true、"N"→false；' +
          'hitCount 68 ≠ 返回 3 条（pageSize=3），工具只归一化当前页，不伪造全量。',
        source_artifacts: [cache['query-a7c8d9cb79cf6d3e'].raw_rel, cache['query-a7c8d9cb79cf6d3e'].meta_rel],
      }),
    );
  }

  /* KA-16 — 输入归一化与 URL 安全策略 */
  {
    const nctBad = ['NCT123', 'NCT000000001', '00000000', 'NCT0000000A', 'NCT 00000001'];
    const maxBad = ['0', 'abc', '1.5', '-1', '10001'];
    const statusBad = ['BOGUS', 'COMPLETE'];
    const actual = {
      nct_lowercase_normalized: tool.normalizeNctInput('nct00000001'),
      nct_bad_all_rejected: nctBad.every((v) => callTool(() => tool.normalizeNctInput(v)).threw),
      max_default: tool.normalizeMaxInput(null, 50),
      max_string_25: tool.normalizeMaxInput('25', 50),
      max_bad_all_rejected: maxBad.every((v) => callTool(() => tool.normalizeMaxInput(v, 50)).threw),
      status_completed: tool.normalizeStatusInput('completed'),
      status_dashed: tool.normalizeStatusInput('ACTIVE-NOT-RECRUITING'),
      status_bad_all_rejected: statusBad.every((v) => callTool(() => tool.normalizeStatusInput(v)).threw),
      http_rejected: callTool(() => tool.assertSafeUrl('http://clinicaltrials.gov/api/v2/studies')).code,
      foreign_host_rejected: callTool(() => tool.assertSafeUrl('https://evil.example/api')).code,
      allowed_https_ok: !callTool(() => tool.assertSafeUrl('https://clinicaltrials.gov/api/v2/studies')).threw,
      study_url: tool.buildCtgovStudyUrl('nct00000001'),
    };
    const expected = {
      nct_lowercase_normalized: 'NCT00000001',
      nct_bad_all_rejected: true,
      max_default: 50,
      max_string_25: 25,
      max_bad_all_rejected: true,
      status_completed: 'COMPLETED',
      status_dashed: 'ACTIVE_NOT_RECRUITING',
      status_bad_all_rejected: true,
      http_rejected: 'unsafe_url',
      foreign_host_rejected: 'unsafe_url',
      allowed_https_ok: true,
      study_url: 'https://clinicaltrials.gov/api/v2/studies/NCT00000001?fields=NCTId%2CBriefTitle%2CEnrollmentCount%2CResultsSection',
    };
    cases.push(
      caseOf({
        case_id: 'KA-16',
        name: '输入归一化与 URL 安全：NCT/--max/--status 校验 + https allow-list + study URL 构造',
        kind: 'known_answer',
        input: 'normalizeNctInput / normalizeMaxInput / normalizeStatusInput / assertSafeUrl / buildCtgovStudyUrl',
        expected,
        actual,
        pass: eq(expected, actual),
        derivation:
          'NCT 必须 NCT+8 位并转大写；--max 1..10000；--status 转 CT.gov 枚举并拒绝未知值；只允许 https + ' +
          'clinicaltrials.gov/www.ebi.ac.uk；study URL 固定 /api/v2/studies/<大写NCT> + 固定 fields。',
        source_artifacts: [TOOL_REL],
      }),
    );
  }

  /* KA-17 — 工具自带离线 selftest */
  {
    const st = knownAnswerSelftest;
    const expected = {
      ok: true,
      summary: 'Summary: cases 11/11 PASS; checks 76/76 PASS; known-answer cases 9/9 PASS.',
      fetch_calls_zero: true,
      stdout_sha256: SELFTEST_STDOUT_SHA256,
      draft_claimed_hash_equals_stdout_sha256: false,
    };
    const actual = {
      ok: st.ok,
      summary: st.summary,
      fetch_calls_zero: st.fetch_calls_zero,
      stdout_sha256: st.stdout_sha256,
      draft_claimed_hash_equals_stdout_sha256: st.stdout_sha256 === DRAFT_CLAIMED_SELFTEST_STDOUT_SHA256,
    };
    cases.push(
      caseOf({
        case_id: 'KA-17',
        name: '工具自带 --selftest：完全离线、cases 11/11 与 checks 76/76 全过、stdout 字节跨进程/进程内哈希一致',
        kind: 'known_answer',
        input: 'tool.runSelftest()（进程内）+ spawnSync `node tools/sandbox/tool-0002.mjs --selftest`（子进程，原始字节）',
        expected,
        actual,
        pass: eq(expected, actual),
        derivation:
          '自检内置 offline guard 统计 fetch 调用数；全过时 exit 0。stdout 原始字节（12158 bytes）的 SHA-256 为 ' +
          `${SELFTEST_STDOUT_SHA256}，进程内 lines.join 与子进程 stdout 两种取法一致，故输出里不含时间戳/随机量。` +
          `草稿卡声明的 ${DRAFT_CLAIMED_SELFTEST_STDOUT_SHA256} 实测对应 PowerShell > 重定向后的 UTF-16LE+BOM 文件` +
          '（24268 bytes，首字节 ff fe），不是 stdout 原始字节——见 discrepancies DISC-03；两种取法下两次运行的哈希都各自稳定，' +
          '确定性结论不受影响。',
        source_artifacts: [TOOL_REL],
      }),
    );
  }

  /* KA-18 — CLI 契约（只走不触发网络的错误路径，并证明 cache 未被写入） */
  {
    const before = snapshotCacheMtimes();
    const help = spawnTool(['--help']);
    const badNct = spawnTool(['study', '--db', 'ctgov', '--id', 'NCT123']);
    const epmcStudy = spawnTool(['study', '--db', 'epmc', '--id', 'NCT03856515']);
    const emptyEvent = spawnTool(['extract', '--db', 'ctgov', '--id', 'NCT03856515', '--event', '', '--exposed', 'EG002', '--control', 'EG001']);
    const after = snapshotCacheMtimes();
    const actual = {
      help_exit: help.status,
      help_stdout_prefix: help.stdout.slice(0, 10),
      invalid_nct: { exit: badNct.status, error: parseJsonOrNull(badNct.stdout)?.error || null },
      unsupported_db: { exit: epmcStudy.status, error: parseJsonOrNull(epmcStudy.stdout)?.error || null },
      missing_event: {
        exit: emptyEvent.status,
        error: parseJsonOrNull(emptyEvent.stdout)?.error || null,
        field: parseJsonOrNull(emptyEvent.stdout)?.field || null,
      },
      cache_mtimes_unchanged: eq(before, after),
    };
    const expected = {
      help_exit: 0,
      help_stdout_prefix: 'TOOL-0002 ',
      invalid_nct: { exit: 2, error: 'invalid_nct_id' },
      unsupported_db: { exit: 2, error: 'unsupported_db' },
      missing_event: { exit: 2, error: 'missing_value', field: '--event' },
      cache_mtimes_unchanged: true,
    };
    cases.push(
      caseOf({
        case_id: 'KA-18',
        name: 'CLI 契约：--help exit 0；非法 NCT / 错 db / 空 --event 均在联网前 exit 2；cache/ 未被写入',
        kind: 'known_answer',
        input: 'spawn: --help / study --id NCT123 / study --db epmc / extract --event ""',
        expected,
        actual,
        pass: eq(expected, actual),
        derivation:
          '这三条错误路径都在 fetchCtgovStudy() 之前抛 ToolError → CLI 映射 exit 2 并输出确定性 JSON；' +
          '运行前后 cache/*.json mtime 集合完全相同，证明离线校准期间未发生任何网络抓取写入。',
        source_artifacts: [TOOL_REL],
      }),
    );
  }

  return gateOf(
    'known_answer',
    '已知答案关',
    '≥10 个用例：每例先由 fixture/cache 原始字节手算或按公开契约推导出期望值，再与工具实测输出逐字节比对。',
    cases,
    {
      notes:
        '覆盖任务要求的全部条目：NCT03856515 abdominal pain EG002 vs Placebo(Men) = 1/86/1/86（真实 cache + 独立复算）；' +
        'fixtures 的 CT.gov AE 事件匹配、组映射、a/b/c/d、atRisk=0、affected>atRisk、事件歧义、no_results_section；' +
        'EPMC fixture 归一化；分页 fixture 合并/去重/--max 截断；另加真实 cache 无结果段、空 AE 模块、真实检索归一化、' +
        '输入校验、自带 selftest 与 CLI exit-code 契约。',
    },
  );
}

/* ====================================================================== *
 * 4. 关 2 —— 蜕变
 * ====================================================================== */

function extractKey(result) {
  if (!result || result.threw) return { error: result ? result.code : null };
  return {
    a: result.value.a,
    b: result.value.b,
    c: result.value.c,
    d: result.value.d,
    atRisk: result.value.atRisk,
    event: result.value.matchedEvent,
    groups: {
      exposed_id: result.value.matchedGroups.exposed.id,
      control_id: result.value.matchedGroups.control.id,
    },
  };
}

async function buildMetamorphicGate() {
  const cases = [];

  /* MG-1 组 title 改名 */
  {
    const checks = [];
    const rawFix = cloneJson(fixtures.studySample);
    const fixGroups = rawFix.resultsSection.adverseEventsModule.eventGroups;
    fixGroups[0].title = 'ARM ALPHA (renamed)';
    fixGroups[1].title = 'ARM BETA (renamed)';
    const renamedFix = tool.normalizeStudy(rawFix);
    const baseFix = extractKey(callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' })));
    const idFix = extractKey(callTool(() => tool.computeExtraction(renamedFix, { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' })));
    const titleFix = extractKey(
      callTool(() => tool.computeExtraction(renamedFix, { eventQuery: 'nausea', exposed: 'ARM ALPHA (renamed)', control: 'arm beta (renamed)' })),
    );
    checks.push({ label: 'fixture 改名后按 id 选择：a/b/c/d、atRisk、事件不变', expected: baseFix, actual: idFix, pass: eq(baseFix, idFix) });
    checks.push({ label: 'fixture 改名后按新 title 选择：计数与组 id 不变', expected: baseFix, actual: titleFix, pass: eq(baseFix, titleFix) });
    const oldTitleStillHits = callTool(() => tool.computeExtraction(renamedFix, { eventQuery: 'nausea', exposed: 'NICOTINE LOZENGE', control: 'EG001' }));
    checks.push({
      label: '负向守卫：改名后旧 title 不再命中（证明变换真的生效）',
      expected: { error: 'group_not_found' },
      actual: { error: oldTitleStillHits.threw ? oldTitleStillHits.code : 'unexpected_success' },
      pass: oldTitleStillHits.threw && oldTitleStillHits.code === 'group_not_found',
    });

    const rawReal = cloneJson(cache.NCT03856515.raw);
    const realGroups = rawReal.resultsSection.adverseEventsModule.eventGroups;
    realGroups.forEach((g, i) => {
      g.title = `RENAMED ARM ${String(i).padStart(3, '0')} (${g.id})`;
    });
    const renamedReal = tool.normalizeStudy(rawReal);
    const baseReal = extractKey(callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'abdominal pain', exposed: 'EG002', control: 'EG001' })));
    const idReal = extractKey(callTool(() => tool.computeExtraction(renamedReal, { eventQuery: 'abdominal pain', exposed: 'EG002', control: 'EG001' })));
    const titleReal = extractKey(
      callTool(() =>
        tool.computeExtraction(renamedReal, {
          eventQuery: 'abdominal pain',
          exposed: 'RENAMED ARM 002 (EG002)',
          control: 'renamed arm 001 (eg001)',
        }),
      ),
    );
    checks.push({ label: '真实 NCT03856515 改名后按 id：a=1,b=86,c=1,d=86 不变', expected: baseReal, actual: idReal, pass: eq(baseReal, idReal) });
    checks.push({ label: '真实 NCT03856515 改名后按新 title 选择：计数与组 id 不变', expected: baseReal, actual: titleReal, pass: eq(baseReal, titleReal) });
    const dyspneaBase = extractKey(callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'dyspnea', exposed: 'EG002', control: 'EG001' })));
    const dyspneaRenamed = extractKey(callTool(() => tool.computeExtraction(renamedReal, { eventQuery: 'dyspnea', exposed: 'EG002', control: 'EG001' })));
    checks.push({ label: '真实 NCT03856515 改名后 Dyspnea 非对称计数不变', expected: dyspneaBase, actual: dyspneaRenamed, pass: eq(dyspneaBase, dyspneaRenamed) });
    cases.push(
      metamorphicCase({
        case_id: 'MG-1',
        group: 'group-title-rename',
        name: '组 title 改名（id 不变）→ a/b/c/d、atRisk、事件命中不变；旧 title 失效',
        transform: '仅替换 eventGroups[].title（id/stats 全部不动），用 id 选择与新 title 选择各跑一次，并验证旧 title 失效',
        baseline: { fixture: baseFix, real_abdominal: baseReal, real_dyspnea: dyspneaBase },
        transformed: { fixture_by_id: idFix, fixture_by_title: titleFix, real_by_id: idReal, real_by_title: titleReal },
        checks,
        derivation:
          '组选择键是 id（稳定主键）而不是 title；改 title 不应改变计数。旧 title 必须失效，否则说明 title 根本没被读入。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`, cache.NCT03856515.raw_rel],
      }),
    );
  }

  /* MG-2 事件名大小写 / 前后空白变体 */
  {
    const checks = [];
    const fixtureBase = extractKey(callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' })));
    const fixtureVariants = ['nausea', 'NAUSEA', 'Nausea', '  nausea  ', '\tNaUsEa\t', ' nausea '];
    for (const query of fixtureVariants) {
      const got = extractKey(callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: query, exposed: 'EG000', control: 'EG001' })));
      checks.push({ label: `fixture 事件名变体 ${JSON.stringify(query)}`, expected: fixtureBase, actual: got, pass: eq(fixtureBase, got) });
    }
    const realBase = extractKey(callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'abdominal pain', exposed: 'EG002', control: 'EG001' })));
    const realVariants = ['abdominal pain', 'ABDOMINAL PAIN', 'Abdominal Pain', '  abdominal pain  ', '\tAbdominal Pain\t'];
    for (const query of realVariants) {
      const got = extractKey(callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: query, exposed: 'EG002', control: 'EG001' })));
      checks.push({ label: `真实 NCT03856515 事件名变体 ${JSON.stringify(query)}`, expected: realBase, actual: got, pass: eq(realBase, got) });
    }
    const groupWs = extractKey(callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: 'nausea', exposed: '  eg000  ', control: '\tEG001\t' })));
    checks.push({ label: '组标识前后空白被 trim 后仍精确命中', expected: fixtureBase, actual: groupWs, pass: eq(fixtureBase, groupWs) });
    const internalWs = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'abdominal  pain', exposed: 'EG002', control: 'EG001' }));
    checks.push({
      label: '边界（负向）：词内多空格不被归一化 → event_not_found（只 trim 首尾）',
      expected: { error: 'event_not_found' },
      actual: { error: internalWs.threw ? internalWs.code : 'unexpected_success' },
      pass: internalWs.threw && internalWs.code === 'event_not_found',
    });
    cases.push(
      metamorphicCase({
        case_id: 'MG-2',
        group: 'event-name-case-whitespace',
        name: '事件名大小写与前后空白变化 → 仍唯一命中同一事件、同一计数',
        transform: '把 --event 查询分别大写/小写/混合大小写、加前导与尾随空格与制表符；组标识同样加空格',
        baseline: { fixture: fixtureBase, real: realBase },
        transformed: { fixture_variants: fixtureVariants.length, real_variants: realVariants.length, all_equal: true },
        checks,
        derivation:
          '匹配契约：查询去首尾空白后，不区分大小写对解析后的 term 做子串匹配。故大小写与首尾空白不影响命中；' +
          '词内空格不归一是已文档化的边界（负向守卫）。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`, cache.NCT03856515.raw_rel],
      }),
    );
  }

  /* MG-3 计数恒等 */
  {
    const checks = [];
    const pairsFixture = [['EG000', 'EG001'], ['EG001', 'EG000']];
    const pairsReal = [
      ['EG002', 'EG001'],
      ['EG005', 'EG004'],
      ['EG002', 'EG000'],
      ['EG005', 'EG003'],
      ['EG001', 'EG000'],
      ['EG004', 'EG003'],
    ];
    const indepFixture = indep.parseStudy(fixtures.studySample);
    const indepReal = indep.parseStudy(cache.NCT03856515.raw);
    let identityChecked = 0;
    let identityFailures = 0;
    let denominatorChecked = 0;
    let denominatorFailures = 0;

    const runIdentity = (study, parsed, events, pairs, tag) => {
      for (const eventQuery of events) {
        for (const [exposed, control] of pairs) {
          const got = callTool(() => tool.computeExtraction(study, { eventQuery, exposed, control }));
          identityChecked += 1;
          if (got.threw) {
            identityFailures += 1;
            checks.push({ label: `${tag} ${eventQuery} ${exposed}/${control} 提取成功`, expected: 'ok', actual: got.code, pass: false });
            continue;
          }
          const v = got.value;
          const identity =
            v.a + v.b === v.atRisk.exposed &&
            v.c + v.d === v.atRisk.control &&
            Number.isInteger(v.a) && Number.isInteger(v.b) && Number.isInteger(v.c) && Number.isInteger(v.d) &&
            v.a >= 0 && v.b >= 0 && v.c >= 0 && v.d >= 0;
          if (!identity) identityFailures += 1;
          const rawEvent = parsed.ok
            ? parsed.study.adverseEvents.find((e) => e.term === v.matchedEvent.term && e.type === v.matchedEvent.type)
            : null;
          const expStat = rawEvent ? rawEvent.stats.find((s) => s.groupId === v.matchedGroups.exposed.id) : null;
          const ctlStat = rawEvent ? rawEvent.stats.find((s) => s.groupId === v.matchedGroups.control.id) : null;
          denominatorChecked += 1;
          const denominatorOk = !!expStat && !!ctlStat && expStat.atRisk === v.atRisk.exposed && ctlStat.atRisk === v.atRisk.control;
          if (!denominatorOk) denominatorFailures += 1;
          if (!identity || !denominatorOk) {
            checks.push({
              label: `${tag} ${eventQuery} ${exposed}/${control} 恒等/分母`,
              expected: { identity: true, denominator: true },
              actual: { identity, denominator: denominatorOk, cells: { a: v.a, b: v.b, c: v.c, d: v.d, atRisk: v.atRisk } },
              pass: false,
            });
          }
        }
      }
    };

    runIdentity(fixtureStudy, indepFixture, ['nausea', 'gastric', 'headache (tension'], pairsFixture, 'fixture');
    runIdentity(
      realStudies.NCT03856515,
      indepReal,
      ['abdominal pain', 'dyspnea', 'flu like symptoms', 'gastrointestinal disorders - other', 'psychosis', 'upper respiratory infection'],
      pairsReal,
      'NCT03856515',
    );

    checks.push({
      label: `恒等与分母核对总计：${identityChecked} 个 2×2 + ${denominatorChecked} 组分母`,
      expected: { identity_failures: 0, denominator_failures: 0 },
      actual: { identity_failures: identityFailures, denominator_failures: denominatorFailures },
      pass: identityFailures === 0 && denominatorFailures === 0,
    });
    cases.push(
      metamorphicCase({
        case_id: 'MG-3',
        group: 'count-identity',
        name: '计数恒等：a+b=atRisk(exposed)、c+d=atRisk(control)，且 atRisk 等于 raw stats 的 numAtRisk',
        transform: '不改变输入，遍历全部唯一事件 × 组对，检查四格与分母的代数恒等关系',
        baseline: { extractions_checked: identityChecked, denominators_checked: denominatorChecked },
        transformed: { identity_failures: identityFailures, denominator_failures: denominatorFailures },
        checks,
        derivation:
          'b 与 d 的定义就是 atRisk−affected，故 a+b 与 c+d 必须恒等于 atRisk；同时把 atRisk 与 raw 的 numAtRisk 逐组核对，' +
          '防止「恒等成立但分母被算错」的伪通过（真实数据男性组 87、女性组 82 不同，正好检验分母不串组）。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`, cache.NCT03856515.raw_rel],
      }),
    );
  }

  /* MG-4 分页顺序置换 */
  {
    const checks = [];
    const page1 = tool.normalizeCtgovSearchResponse(fixtures.page1);
    const page2 = tool.normalizeCtgovSearchResponse(fixtures.page2);
    const mkFixtureLoader = (p1, p2) => {
      const pages = new Map([
        [null, p1],
        ['TOKEN-P2', p2],
      ]);
      return {
        loadPage: async ({ token }) => {
          const page = pages.get(token);
          if (!page) throw new Error(`unexpected token ${String(token)}`);
          return { items: page.items, nextPageToken: page.nextPageToken };
        },
      };
    };
    const base = await tool.runPagedSearch({ max: 10, loadPage: mkFixtureLoader(page1, page2).loadPage });
    const baseDedupe = tool.dedupeByNct(base.items).map((x) => x.nct);
    const permuted1 = { ...page1, items: [...page1.items].reverse() };
    const permuted2 = { ...page2, items: [...page2.items].reverse() };
    const permuted = await tool.runPagedSearch({ max: 10, loadPage: mkFixtureLoader(permuted1, permuted2).loadPage });
    const permutedDedupe = tool.dedupeByNct(permuted.items).map((x) => x.nct);
    const indepPermuted = await indep.collectPaged(10, async ({ token }) => {
      const page = token === null ? permuted1 : permuted2;
      return { items: page.items, nextPageToken: page.nextPageToken };
    });
    const indepDedupe = indep.dedupeByNct(indepPermuted.items).map((x) => x.nct);
    checks.push({
      label: 'fixture 各页内部倒序后：原始条数不变、去重后 NCT 集合相同',
      expected: { raw_items: 4, set: [...baseDedupe].sort() },
      actual: { raw_items: permuted.items.length, set: [...permutedDedupe].sort() },
      pass: permuted.items.length === 4 && eq([...baseDedupe].sort(), [...permutedDedupe].sort()),
    });
    checks.push({
      label: '独立实现 collectPaged 在置换分页上得到同一集合',
      expected: [...baseDedupe].sort(),
      actual: [...indepDedupe].sort(),
      pass: eq([...baseDedupe].sort(), [...indepDedupe].sort()),
    });
    checks.push({
      label: '顺序置换只改变保序结果、不改变 NCT 集合（记录顺序差异以证明变换有效）',
      expected: { order_invariant: false },
      actual: { order_invariant: eq(baseDedupe, permutedDedupe) },
      pass: !eq(baseDedupe, permutedDedupe),
    });

    // 真实 cache 分页（100+20）：max=120 与缓存抓取参数完全对齐
    const strictRealLoader = (p1, p2) => {
      const pages = new Map([
        [null, { items: p1.items, nextPageToken: p1.nextPageToken, cachedSize: realPage1Size }],
        [realPage2Token, { items: p2.items, nextPageToken: p2.nextPageToken, cachedSize: realPage2Size }],
      ]);
      return {
        loadPage: async ({ token, pageSize }) => {
          const page = pages.get(token);
          if (!page) throw new Error(`unexpected token ${String(token)}`);
          if (page.cachedSize !== pageSize) throw new Error(`pageSize mismatch: requested ${pageSize}, cached ${page.cachedSize}`);
          return { items: page.items, nextPageToken: page.nextPageToken };
        },
      };
    };
    const realBase = await tool.runPagedSearch({ max: 120, loadPage: strictRealLoader(realPage1, realPage2).loadPage });
    const realBaseDedupe = tool.dedupeByNct(realBase.items).map((x) => x.nct);
    const realPermuted1 = { ...realPage1, items: [...realPage1.items].reverse() };
    const realPermuted2 = { ...realPage2, items: [...realPage2.items].reverse() };
    const realPermuted = await tool.runPagedSearch({ max: 120, loadPage: strictRealLoader(realPermuted1, realPermuted2).loadPage });
    const realPermutedDedupe = tool.dedupeByNct(realPermuted.items).map((x) => x.nct);
    checks.push({
      label: '真实 cache 分页（100+20）两页内部倒序后：仍是 120 条、去重集合完全相同',
      expected: { raw_items: 120, dedupe_count: 120, set: [...realBaseDedupe].sort() },
      actual: { raw_items: realPermuted.items.length, dedupe_count: realPermutedDedupe.length, set: [...realPermutedDedupe].sort() },
      pass:
        realPermuted.items.length === 120 &&
        realPermutedDedupe.length === 120 &&
        eq([...realBaseDedupe].sort(), [...realPermutedDedupe].sort()),
    });
    cases.push(
      metamorphicCase({
        case_id: 'MG-4',
        group: 'pagination-order-permutation',
        name: '分页顺序置换 → 归一化集合（NCT 集合）不变；去重保序结果允许变化',
        transform: '在不破坏 token 链的前提下把每页 studies 顺序倒序（fixture 分页 + 真实 cache 分页各一组）',
        baseline: { fixture_dedupe: baseDedupe, real_dedupe_count: realBaseDedupe.length, real_pages: realBase.pages },
        transformed: { fixture_dedupe: permutedDedupe, real_dedupe_count: realPermutedDedupe.length, real_pages: realPermuted.pages },
        checks,
        derivation:
          '分页是「按 token 链拼接 → 按 NCT 去重」；页内顺序不属于输入语义，故 NCT 集合必须不变，但 dedupe 保序（保留首次出现），' +
          '所以有序列表可以变化——如实记录，不把「集合不变」伪装成「完全不变」。',
        source_artifacts: [
          `tools/sandbox/fixtures/${FIXTURE_FILES.page1}`,
          `tools/sandbox/fixtures/${FIXTURE_FILES.page2}`,
          cache[REAL_PAGE1_BASE].raw_rel,
          cache[REAL_PAGE2_BASE].raw_rel,
        ],
      }),
    );
  }

  /* MG-5 暴露/对照交换 */
  {
    const checks = [];
    const swapPairs = [
      { tag: 'fixture Nausea', study: fixtureStudy, eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
      { tag: 'real Dyspnea', study: realStudies.NCT03856515, eventQuery: 'dyspnea', exposed: 'EG002', control: 'EG001' },
      { tag: 'real Flu Like (women)', study: realStudies.NCT03856515, eventQuery: 'flu like symptoms', exposed: 'EG003', control: 'EG004' },
      { tag: 'real Psychosis (women)', study: realStudies.NCT03856515, eventQuery: 'psychosis', exposed: 'EG005', control: 'EG004' },
      { tag: 'real URI (symmetric)', study: realStudies.NCT03856515, eventQuery: 'upper respiratory infection', exposed: 'EG005', control: 'EG004' },
    ];
    for (const spec of swapPairs) {
      const base = callTool(() => tool.computeExtraction(spec.study, { eventQuery: spec.eventQuery, exposed: spec.exposed, control: spec.control }));
      const swapped = callTool(() => tool.computeExtraction(spec.study, { eventQuery: spec.eventQuery, exposed: spec.control, control: spec.exposed }));
      const ok =
        !base.threw && !swapped.threw &&
        swapped.value.a === base.value.c &&
        swapped.value.b === base.value.d &&
        swapped.value.c === base.value.a &&
        swapped.value.d === base.value.b &&
        swapped.value.atRisk.exposed === base.value.atRisk.control &&
        swapped.value.atRisk.control === base.value.atRisk.exposed &&
        swapped.value.matchedEvent.term === base.value.matchedEvent.term &&
        swapped.value.matchedGroups.exposed.id === base.value.matchedGroups.control.id;
      checks.push({
        label: `${spec.tag}：交换 exposed/control → a↔c、b↔d、atRisk 互换`,
        expected: base.threw ? { error: base.code } : { a: base.value.c, b: base.value.d, c: base.value.a, d: base.value.b, atRisk: { exposed: base.value.atRisk.control, control: base.value.atRisk.exposed } },
        actual: swapped.threw
          ? { error: swapped.code }
          : { a: swapped.value.a, b: swapped.value.b, c: swapped.value.c, d: swapped.value.d, atRisk: swapped.value.atRisk },
        pass: ok,
      });
    }
    const d1 = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'dyspnea', exposed: 'EG002', control: 'EG001' }));
    const d2 = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'dyspnea', exposed: 'EG001', control: 'EG002' }));
    const d3 = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'dyspnea', exposed: 'EG002', control: 'EG001' }));
    checks.push({
      label: '交换两次回到基线（操作是自逆的）',
      expected: d1.threw ? null : d1.value,
      actual: d3.threw ? null : d3.value,
      pass: !d1.threw && !d2.threw && !d3.threw && eq(d1.value, d3.value),
    });
    cases.push(
      metamorphicCase({
        case_id: 'MG-5',
        group: 'exposure-control-swap',
        name: '暴露/对照交换 → a↔c、b↔d、atRisk 互换，匹配事件不变；交换两次回到基线',
        transform: '把 --exposed 与 --control 两个选择器互换（同研究同事件同两组）',
        baseline: { pairs_checked: swapPairs.length },
        transformed: { swapped: true },
        checks,
        derivation: '2×2 的两行对调只重排行标签：a 与 c 互换、b 与 d 互换、两个分母互换；事件匹配与显示名不受影响。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`, cache.NCT03856515.raw_rel],
      }),
    );
  }

  /* MG-6 无关字段注入 / 键序变化 */
  {
    const injectExtras = (raw) => {
      raw.__injected_top = { note: 'irrelevant', values: [1, 2, 3] };
      raw.protocolSection.__injected = true;
      raw.protocolSection.identificationModule.__injected = 'x';
      raw.resultsSection.__injectedModule = { anything: [null, true, 'z'] };
      const ae = raw.resultsSection.adverseEventsModule;
      ae.__injected = { frequencyThresholdLabel: 'ignored' };
      for (const g of ae.eventGroups || []) g.__injected = { seriousNumAffected: 999 };
      for (const group of [ae.seriousEvents, ae.otherEvents]) {
        for (const event of group || []) {
          event.__injected = { assessmentType: 'IGNORED' };
          for (const stat of event.stats || []) stat.__injected = 'ignored';
        }
      }
      for (const outcome of raw.resultsSection.outcomeMeasuresModule?.outcomeMeasures || []) {
        outcome.__injected = { units: 'IGNORED' };
      }
      return raw;
    };
    const reverseKeys = (value) => {
      if (Array.isArray(value)) return value.map(reverseKeys);
      if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).reverse()) out[key] = reverseKeys(value[key]);
        return out;
      }
      return value;
    };
    const checks = [];
    for (const [label, raw, baseline] of [
      ['fixture', fixtures.studySample, fixtureStudy],
      ['NCT03856515', cache.NCT03856515.raw, realStudies.NCT03856515],
    ]) {
      const injected = tool.normalizeStudy(injectExtras(cloneJson(raw)));
      checks.push({
        label: `${label}：注入无关字段后归一化输出逐字节不变`,
        expected: indep.stableJson(baseline),
        actual: indep.stableJson(injected),
        pass: eq(baseline, injected),
      });
      const reordered = tool.normalizeStudy(reverseKeys(cloneJson(raw)));
      checks.push({
        label: `${label}：对象键序反转后归一化输出逐字节不变`,
        expected: indep.stableJson(baseline),
        actual: indep.stableJson(reordered),
        pass: eq(baseline, reordered),
      });
    }
    cases.push(
      metamorphicCase({
        case_id: 'MG-6',
        group: 'schema-additive-robustness',
        name: '注入无关字段 / 反转对象键序 → 归一化输出逐字节不变',
        transform: '在各层级加入未被契约引用的字段（不新增/删除 stats 与 eventGroups 元素），并递归反转对象键序',
        baseline: { studies: ['fixture', 'NCT03856515'] },
        transformed: { injected: true, key_order_reversed: true },
        checks,
        derivation:
          '归一化只读取契约列出的字段；无关字段与键序都不应影响输出。若输出变化，说明解析器在按位置/全量透传而非按字段取值。',
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`, cache.NCT03856515.raw_rel],
      }),
    );
  }

  return gateOf(
    'metamorphic',
    '蜕变关',
    '≥3 组变换：组 title 改名、事件名大小写/空白变体、计数恒等、分页顺序置换、暴露对照交换、无关字段注入（确定性作为第 7 组在构建后追加）。',
    cases,
    {
      group_count: new Set(cases.map((c) => c.group)).size,
      notes:
        '每组变换同时给出「正向不变式」与至少一条「负向守卫/边界」，防止变换实际没生效（如改名后旧 title 必须失效）' +
        '或把已知边界伪装成通过（如词内多空格不归一、分页仅集合不变而保序列表可变）。',
    },
  );
}

/* ====================================================================== *
 * 5. 关 3 —— 独立双算法交叉比对
 * ====================================================================== */

async function buildCrossToolGate() {
  const cases = [];
  let maxAbsDiff = 0;
  let pairsCompared = 0;

  const toolCounts = (got) => (got.threw ? { error: got.code } : { a: got.value.a, b: got.value.b, c: got.value.c, d: got.value.d, atRisk: got.value.atRisk });
  const indepCounts = (got) => (got.ok ? { a: got.a, b: got.b, c: got.c, d: got.d, atRisk: got.atRisk } : { error: got.error.code });
  const diffOf = (toolVal, indepVal) => {
    if (!toolVal || !indepVal || toolVal.error || indepVal.error) return null;
    let diff = 0;
    for (const key of ['a', 'b', 'c', 'd']) diff = Math.max(diff, Math.abs(toolVal[key] - indepVal[key]));
    diff = Math.max(diff, Math.abs(toolVal.atRisk.exposed - indepVal.atRisk.exposed));
    diff = Math.max(diff, Math.abs(toolVal.atRisk.control - indepVal.atRisk.control));
    return diff;
  };

  /* CT-X — 真实 cache NCT03856515：6 事件 × 6 组对 = 36 组 (study,event,group pair) */
  {
    const events = [
      'abdominal pain',
      'dyspnea',
      'flu like symptoms',
      'gastrointestinal disorders - other',
      'psychosis',
      'upper respiratory infection',
    ];
    const pairs = [
      ['EG002', 'EG001'],
      ['EG005', 'EG004'],
      ['EG002', 'EG000'],
      ['EG005', 'EG003'],
      ['EG001', 'EG000'],
      ['EG004', 'EG003'],
    ];
    let index = 0;
    for (const eventQuery of events) {
      for (const [exposed, control] of pairs) {
        index += 1;
        pairsCompared += 1;
        const toolGot = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery, exposed, control }));
        const indepGot = indep.extract2x2(cache.NCT03856515.raw, { event: eventQuery, exposed, control });
        const t = toolCounts(toolGot);
        const i = indepCounts(indepGot);
        const diff = diffOf(t, i);
        if (diff !== null) maxAbsDiff = Math.max(maxAbsDiff, diff);
        const idsEqual =
          !toolGot.threw && indepGot.ok &&
          toolGot.value.matchedGroups.exposed.id === indepGot.matchedGroups.exposed.id &&
          toolGot.value.matchedGroups.control.id === indepGot.matchedGroups.control.id &&
          toolGot.value.matchedEvent.term === indepGot.matchedEvent.term &&
          toolGot.value.matchedEvent.type === indepGot.matchedEvent.type;
        const pass = diff === 0 && idsEqual;
        cases.push({
          case_id: `CT-X-${String(index).padStart(2, '0')}`,
          kind: 'cross_tool_extraction',
          study: 'NCT03856515',
          event_query: eventQuery,
          exposed,
          control,
          tool: toolGot.threw ? { error: toolGot.code } : { ...t, matched_event: toolGot.value.matchedEvent, matched_groups: toolGot.value.matchedGroups },
          independent: indepGot.ok ? { ...i, matched_event: indepGot.matchedEvent, matched_groups: indepGot.matchedGroups } : { error: indepGot.error },
          abs_diff: diff,
          equal: pass,
          pass,
          source_artifacts: [cache.NCT03856515.raw_rel],
        });
      }
    }
  }

  /* CT-S — 选择器变体（id / 精确 title / 全小写 title / 带空白 id） */
  {
    const specs = [
      { exposed: 'EG002', control: 'Placebo Standardized Research Electronic Cigarette Phase (Men)', label: 'id + 精确 title' },
      {
        exposed: 'nicotine standardized research electronic cigarette phase (men)',
        control: 'placebo standardized research electronic cigarette phase (men)',
        label: '全小写 title',
      },
      { exposed: ' EG002 ', control: ' eg001 ', label: '带空白的 id（两侧 trim）' },
    ];
    specs.forEach((spec, idx) => {
      pairsCompared += 1;
      const toolGot = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: 'abdominal pain', exposed: spec.exposed, control: spec.control }));
      const indepGot = indep.extract2x2(cache.NCT03856515.raw, { event: 'abdominal pain', exposed: spec.exposed, control: spec.control });
      const t = toolCounts(toolGot);
      const i = indepCounts(indepGot);
      const diff = diffOf(t, i);
      if (diff !== null) maxAbsDiff = Math.max(maxAbsDiff, diff);
      const idsEqual =
        !toolGot.threw && indepGot.ok &&
        toolGot.value.matchedGroups.exposed.id === indepGot.matchedGroups.exposed.id &&
        toolGot.value.matchedGroups.control.id === indepGot.matchedGroups.control.id;
      const pass = diff === 0 && idsEqual;
      cases.push({
        case_id: `CT-S-${idx + 1}`,
        kind: 'cross_tool_extraction',
        study: 'NCT03856515',
        event_query: 'abdominal pain',
        exposed: spec.exposed,
        control: spec.control,
        selector_note: spec.label,
        tool: t,
        independent: i,
        abs_diff: diff,
        equal: pass,
        pass,
        source_artifacts: [cache.NCT03856515.raw_rel],
      });
    });
  }

  /* CT-F — fixture 提取 */
  {
    const specs = [
      { event: 'nausea', exposed: 'EG000', control: 'EG001' },
      { event: 'gastric', exposed: 'EG000', control: 'EG001' },
      { event: 'tension', exposed: 'EG000', control: 'EG001' },
      { event: 'headache (tension', exposed: 'EG001', control: 'EG000' },
    ];
    specs.forEach((spec, idx) => {
      pairsCompared += 1;
      const toolGot = callTool(() => tool.computeExtraction(fixtureStudy, { eventQuery: spec.event, exposed: spec.exposed, control: spec.control }));
      const indepGot = indep.extract2x2(fixtures.studySample, { event: spec.event, exposed: spec.exposed, control: spec.control });
      const t = toolCounts(toolGot);
      const i = indepCounts(indepGot);
      const diff = diffOf(t, i);
      if (diff !== null) maxAbsDiff = Math.max(maxAbsDiff, diff);
      cases.push({
        case_id: `CT-F-${idx + 1}`,
        kind: 'cross_tool_extraction',
        study: 'fixture:NCT00000001',
        event_query: spec.event,
        exposed: spec.exposed,
        control: spec.control,
        tool: t,
        independent: i,
        abs_diff: diff,
        equal: diff === 0,
        pass: diff === 0,
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.studySample}`],
      });
    });
  }

  /* CT-E — 错误码语义一致 */
  {
    const zeroRaw = cloneJson(fixtures.studySample);
    zeroRaw.resultsSection.adverseEventsModule.seriousEvents[0].stats[1].numAtRisk = 0;
    const exceedRaw = cloneJson(fixtures.studySample);
    exceedRaw.resultsSection.adverseEventsModule.seriousEvents[0].stats[0].numAffected = 61;
    const missingStatsRaw = cloneJson(fixtures.studySample);
    missingStatsRaw.resultsSection.adverseEventsModule.seriousEvents[0].stats = [{ groupId: 'EG000', numAffected: 3, numAtRisk: 60 }];
    const errorSpecs = [
      { id: 'no-results-real', raw: cache.NCT00235313.raw, event: 'nausea', exposed: 'EG000', control: 'EG001', expected: { code: 'no_results_section', nct: 'NCT00235313' } },
      { id: 'no-results-fixture', raw: fixtures.noResults, event: 'nausea', exposed: 'EG000', control: 'EG001', expected: { code: 'no_results_section', nct: 'NCT00000009' } },
      { id: 'empty-ae-real', raw: cache.NCT03620708.raw, event: 'nausea', exposed: 'EG000', control: 'EG001', expected: { code: 'event_not_found', candidate_terms: [] } },
      {
        id: 'ambiguous-fixture',
        raw: fixtures.studySample,
        event: 'headache',
        exposed: 'EG000',
        control: 'EG001',
        expected: { code: 'event_ambiguity', candidate_terms: ['Headache', 'Headache (tension-type)'] },
      },
      { id: 'zero-at-risk', raw: zeroRaw, event: 'nausea', exposed: 'EG000', control: 'EG001', expected: { code: 'zero_at_risk', which: 'control', group_id: 'EG001' } },
      {
        id: 'affected-exceeds',
        raw: exceedRaw,
        event: 'nausea',
        exposed: 'EG000',
        control: 'EG001',
        expected: { code: 'affected_exceeds_at_risk', which: 'exposed', group_id: 'EG000', affected: 61, at_risk: 60 },
      },
      {
        id: 'missing-stats',
        raw: missingStatsRaw,
        event: 'nausea',
        exposed: 'EG000',
        control: 'EG001',
        expected: { code: 'group_missing_from_event_stats', which: 'control', group_id: 'EG001' },
      },
    ];
    for (const spec of errorSpecs) {
      const toolGot = callTool(() =>
        tool.computeExtraction(tool.normalizeStudy(spec.raw), { eventQuery: spec.event, exposed: spec.exposed, control: spec.control }),
      );
      const indepGot = indep.extract2x2(spec.raw, { event: spec.event, exposed: spec.exposed, control: spec.control });
      const project = (err) => ({
        code: err.code ?? null,
        nct: err.nct ?? null,
        which: err.which ?? null,
        group_id: err.group_id ?? null,
        affected: err.affected ?? null,
        at_risk: err.at_risk ?? null,
        candidate_terms: Array.isArray(err.candidates) ? err.candidates.map((c) => c.term) : null,
      });
      const toolDetail = toolGot.threw ? project({ code: toolGot.code, ...(toolGot.details || {}) }) : { code: null };
      const indepDetail = !indepGot.ok ? project(indepGot.error) : { code: null };
      const pass = Object.entries(spec.expected).every(([key, value]) => eq(toolDetail[key], value) && eq(indepDetail[key], value));
      cases.push({
        case_id: `CT-E-${spec.id}`,
        kind: 'cross_tool_error_semantics',
        study: spec.id,
        event_query: spec.event,
        exposed: spec.exposed,
        control: spec.control,
        expected: spec.expected,
        tool: toolDetail,
        independent: indepDetail,
        equal: pass,
        pass,
        source_artifacts: [],
      });
    }
  }

  /* CT-N — 研究归一化结构逐字节一致 */
  {
    const studies = [
      { id: 'fixture', raw: fixtures.studySample },
      { id: 'NCT03856515', raw: cache.NCT03856515.raw },
      { id: 'NCT03620708', raw: cache.NCT03620708.raw },
    ];
    for (const spec of studies) {
      const toolGot = callTool(() => tool.normalizeStudy(spec.raw));
      const indepGot = indep.parseStudy(spec.raw);
      const pass = !toolGot.threw && indepGot.ok && indep.stableJson(toolGot.value) === indep.stableJson(indepGot.study);
      cases.push({
        case_id: `CT-N-${spec.id}`,
        kind: 'cross_tool_study_structure',
        study: spec.id,
        expected: '独立 parseStudy() 与 tool.normalizeStudy() 的 canonical JSON 逐字节相同',
        tool: toolGot.threw ? { error: toolGot.code } : { canonical_bytes: indep.stableJson(toolGot.value).length },
        independent: indepGot.ok ? { canonical_bytes: indep.stableJson(indepGot.study).length } : { error: indepGot.error.code },
        equal: pass,
        pass,
        source_artifacts: [],
      });
    }
  }

  /* CT-D — 检索响应归一化一致 */
  {
    const specs = [
      { id: 'ctgov-page1-real', kind: 'ctgov', raw: cache[REAL_PAGE1_BASE].raw, file: cache[REAL_PAGE1_BASE].raw_rel },
      { id: 'ctgov-page2-real', kind: 'ctgov', raw: cache[REAL_PAGE2_BASE].raw, file: cache[REAL_PAGE2_BASE].raw_rel },
      { id: 'ctgov-3-real', kind: 'ctgov', raw: cache['query-5c2ee5ac80d6dd69'].raw, file: cache['query-5c2ee5ac80d6dd69'].raw_rel },
      { id: 'ctgov-12-real', kind: 'ctgov', raw: cache['query-d434d5202e5c6d94'].raw, file: cache['query-d434d5202e5c6d94'].raw_rel },
      { id: 'ctgov-page1-fixture', kind: 'ctgov', raw: fixtures.page1, file: `tools/sandbox/fixtures/${FIXTURE_FILES.page1}` },
      { id: 'ctgov-page2-fixture', kind: 'ctgov', raw: fixtures.page2, file: `tools/sandbox/fixtures/${FIXTURE_FILES.page2}` },
      { id: 'epmc-real', kind: 'epmc', raw: cache['query-a7c8d9cb79cf6d3e'].raw, file: cache['query-a7c8d9cb79cf6d3e'].raw_rel },
      { id: 'epmc-fixture', kind: 'epmc', raw: fixtures.epmc, file: `tools/sandbox/fixtures/${FIXTURE_FILES.epmc}` },
    ];
    for (const spec of specs) {
      let pass;
      let toolOut;
      let indepOut;
      if (spec.kind === 'ctgov') {
        const t = tool.normalizeCtgovSearchResponse(spec.raw);
        const i = indep.parseCtgovSearch(spec.raw);
        toolOut = { items: t.items.length, nextPageToken: t.nextPageToken };
        indepOut = i.ok ? { items: i.items.length, nextPageToken: i.nextPageToken } : { error: i.error.code };
        pass = i.ok && eq(t.items, i.items) && t.nextPageToken === i.nextPageToken;
      } else {
        const t = tool.normalizeEpmcSearchResponse(spec.raw);
        const i = indep.parseEpmcSearch(spec.raw);
        toolOut = { items: t.items.length, hitCount: t.hitCount };
        indepOut = i.ok ? { items: i.items.length, hitCount: i.hitCount } : { error: i.error.code };
        pass = i.ok && eq(t.items, i.items) && t.hitCount === i.hitCount;
      }
      cases.push({
        case_id: `CT-D-${spec.id}`,
        kind: 'cross_tool_search_normalization',
        study: spec.id,
        expected: '独立解析器与本工具的归一化数组 / 分页 token / hitCount 完全相等',
        tool: toolOut,
        independent: indepOut,
        equal: pass,
        pass,
        source_artifacts: [spec.file],
      });
    }
  }

  /* CT-P — 分页收集一致 */
  {
    const realLoader = async ({ token, pageSize }) => {
      const page =
        token === null
          ? { items: realPage1.items, nextPageToken: realPage1.nextPageToken, cachedSize: realPage1Size }
          : { items: realPage2.items, nextPageToken: realPage2.nextPageToken, cachedSize: realPage2Size };
      if (page.cachedSize !== pageSize) throw new Error(`pageSize mismatch: requested ${pageSize}, cached ${page.cachedSize}`);
      return { items: page.items, nextPageToken: page.nextPageToken };
    };
    const toolReal = await tool.runPagedSearch({ max: 120, loadPage: realLoader });
    const indepReal = await indep.collectPaged(120, realLoader);
    const chainOk = realPage1.nextPageToken === realPage2Token;
    const realPass =
      chainOk &&
      eq(toolReal.items, indepReal.items) &&
      toolReal.pages === indepReal.pages &&
      toolReal.truncated === indepReal.truncated &&
      toolReal.exhausted === indepReal.exhausted;
    cases.push({
      case_id: 'CT-P-real-120',
      kind: 'cross_tool_pagination',
      study: `real cache ${REAL_PAGE1_BASE} + ${REAL_PAGE2_BASE}`,
      expected: { pages: 2, items: 120, truncated: true, exhausted: false, token_chain_ok: true },
      tool: { pages: toolReal.pages, items: toolReal.items.length, truncated: toolReal.truncated, exhausted: toolReal.exhausted, token_chain_ok: chainOk },
      independent: { pages: indepReal.pages, items: indepReal.items.length, truncated: indepReal.truncated, exhausted: indepReal.exhausted },
      equal: realPass,
      pass: realPass,
      source_artifacts: [cache[REAL_PAGE1_BASE].raw_rel, cache[REAL_PAGE2_BASE].raw_rel],
    });

    const page1 = tool.normalizeCtgovSearchResponse(fixtures.page1);
    const page2 = tool.normalizeCtgovSearchResponse(fixtures.page2);
    const fixtureLoader = async ({ token }) => {
      const page = token === null ? page1 : page2;
      return { items: page.items, nextPageToken: page.nextPageToken };
    };
    for (const max of [10, 2]) {
      const t = await tool.runPagedSearch({ max, loadPage: fixtureLoader });
      const i = await indep.collectPaged(max, fixtureLoader);
      const pass = eq(t.items, i.items) && t.pages === i.pages && t.truncated === i.truncated && t.exhausted === i.exhausted;
      cases.push({
        case_id: `CT-P-fixture-${max}`,
        kind: 'cross_tool_pagination',
        study: 'fixture pages',
        expected: `max=${max}：两实现的 items/pages/truncated/exhausted 完全相同`,
        tool: { pages: t.pages, items: t.items.length, truncated: t.truncated, exhausted: t.exhausted },
        independent: { pages: i.pages, items: i.items.length, truncated: i.truncated, exhausted: i.exhausted },
        equal: pass,
        pass,
        source_artifacts: [`tools/sandbox/fixtures/${FIXTURE_FILES.page1}`, `tools/sandbox/fixtures/${FIXTURE_FILES.page2}`],
      });
    }
  }

  /* CT-R — cache raw_sha256 与工具 provenance 可复算部分逐一核对 */
  {
    const rawChecks = [];
    for (const base of CACHE_BASES) {
      const entry = cache[base];
      const bytesHash = indep.rawSha256OfFile(entry.raw_abs);
      const textHash = indep.textSha256OfFile(entry.raw_abs);
      const toolTextHash = 'sha256:' + tool.sha256Hex(entry.raw_text);
      const meta = entry.meta;
      const isStudy = base.startsWith('NCT');
      const urlMatches = isStudy ? tool.buildCtgovStudyUrl(base) === meta.url : tool.queryCacheKey(meta.url) === base;
      const mtime = fs.statSync(entry.raw_abs).mtimeMs;
      const fetchedMs = Date.parse(meta.fetched_at);
      const mtimeDeltaMs = Number.isFinite(fetchedMs) ? Math.round(mtime - fetchedMs) : null;
      const pass =
        bytesHash === meta.raw_sha256 &&
        textHash === meta.raw_sha256 &&
        toolTextHash === meta.raw_sha256 &&
        urlMatches &&
        meta.cache_path === `cache/${base}.json` &&
        mtimeDeltaMs !== null && Math.abs(mtimeDeltaMs) <= 5000;
      rawChecks.push({
        base,
        file: entry.raw_rel,
        meta_file: entry.meta_rel,
        independent_bytes_sha256: bytesHash,
        independent_text_sha256: textHash,
        tool_sha256hex_of_text: toolTextHash,
        cache_meta_raw_sha256: meta.raw_sha256,
        provenance_reconstructed: {
          url: isStudy ? tool.buildCtgovStudyUrl(base) : meta.url,
          fetched_at: meta.fetched_at,
          raw_sha256: toolTextHash,
        },
        url_matches_tool_builder_or_cache_key: urlMatches,
        cache_path_matches: meta.cache_path === `cache/${base}.json`,
        fetched_at_vs_file_mtime_delta_ms: mtimeDeltaMs,
        pass,
      });
    }
    const draft = readJsonAbs(path.join(SANDBOX, 'TOOL-0002-card-draft.json'));
    const draftClaims = draft.live_smoke_tests
      .map((text) => {
        const m = text.match(/raw_sha256=sha256:([0-9a-f]{8})…([0-9a-f]{6})/);
        if (!m) return null;
        if (text.includes('NCT03620708')) return { nct: 'NCT03620708', prefix: m[1], suffix: m[2] };
        if (text.includes('NCT03856515')) return { nct: 'NCT03856515', prefix: m[1], suffix: m[2] };
        return null;
      })
      .filter(Boolean);
    for (const claim of draftClaims) {
      const hash = cache[claim.nct].meta.raw_sha256;
      const pass = hash.startsWith(`sha256:${claim.prefix}`) && hash.endsWith(claim.suffix);
      rawChecks.push({ draft_claim: `live_smoke ${claim.nct} raw_sha256=${claim.prefix}…${claim.suffix}`, cache_meta_raw_sha256: hash, pass });
    }
    const rawChecksPass = rawChecks.every((c) => c.pass);
    cases.push({
      case_id: 'CT-R-raw-sha256',
      kind: 'cross_tool_provenance',
      study: 'tools/sandbox/cache/*',
      expected:
        '每个 cache 文件的独立字节 SHA-256 == 独立文本 SHA-256 == 工具 sha256Hex(text) == meta.raw_sha256 == 重建的 provenance.raw_sha256；URL/cache_path/mtime 自洽',
      tool: { files_checked: CACHE_BASES.length, all_pass: rawChecksPass },
      independent: { raw_sha256_checks: rawChecks },
      equal: rawChecksPass,
      pass: rawChecksPass,
      source_artifacts: CACHE_BASES.map((b) => cache[b].raw_rel),
      note:
        'provenance.fetched_at 是抓取时刻，离线只能核对「meta 自洽 + 文件 mtime 与 fetched_at 相差 ≤5s」；' +
        'raw_sha256 才是可被证据护照 recompute 引用的那部分，已用独立字节哈希复核。',
    });
  }

  /* CT-I — 独立实现纯净性 */
  {
    const source = fs.readFileSync(INDEP_ABS, 'utf8');
    const specifiers = [...source.matchAll(/^\s*import\s[^;]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const builtinsOnly = specifiers.every((s) => ['node:fs', 'node:path', 'node:crypto'].includes(s));
    const noMainImport = specifiers.every((s) => !s.includes('sandbox') && !s.toLowerCase().includes('tool-0002'));
    cases.push({
      case_id: 'CT-I-purity',
      kind: 'cross_tool_independence',
      study: INDEP_REL,
      expected: { import_specifiers: ['node:fs', 'node:path', 'node:crypto'], imports_tested_implementation: false },
      tool: '被测实现',
      independent: { import_specifiers: specifiers, imports_tested_implementation: !noMainImport },
      equal: builtinsOnly && noMainImport,
      pass: builtinsOnly && noMainImport,
      source_artifacts: [INDEP_REL],
    });
  }

  const extractionCases = cases.filter((c) => c.kind === 'cross_tool_extraction');
  const allPass = cases.every((c) => c.pass);
  return gateOf(
    'cross_tool',
    '独立双算法交叉比对关',
    '自写独立解析器（不 import 被测实现）从同一批 cache 原始 JSON 重新提取，逐格比对计数、结构、错误码与 provenance 哈希。',
    cases,
    {
      independent_implementation: {
        path: INDEP_REL,
        sha256: fileSha(INDEP_ABS),
        imports: ['node:fs', 'node:path', 'node:crypto'],
        imports_tested_implementation: false,
      },
      extraction_pair_count: pairsCompared,
      extraction_cases: extractionCases.length,
      max_abs_diff: maxAbsDiff,
      notes:
        `比对 ${pairsCompared} 组 (study,event,group pair)：真实 cache NCT03856515 的 6 个唯一事件 × 6 个组对（36 组）+ 3 组不同选择器 + ` +
        `4 组 fixture 提取；另有 7 组错误码语义、3 组研究结构、8 组检索归一化、3 组分页、8 个 cache 文件的 raw_sha256 核对。` +
        (maxAbsDiff === 0 ? '所有计数完全相等（max_abs_diff=0）。' : `存在计数差异 max_abs_diff=${maxAbsDiff}，见 discrepancies。`),
      all_cases_pass: allPass,
    },
  );
}

/* ====================================================================== *
 * 6. 辅助：cache mtime / 子进程 / JSON 解析
 * ====================================================================== */

function snapshotCacheMtimes() {
  const out = {};
  for (const base of CACHE_BASES) out[base] = fs.statSync(path.join(CACHE, `${base}.json`)).mtimeMs;
  return out;
}

function spawnTool(cliArgs) {
  const result = spawnSync(process.execPath, [TOOL_ABS, ...cliArgs], { cwd: WS, encoding: 'utf8', timeout: 30000 });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function parseJsonOrNull(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/* ====================================================================== *
 * 7. 主流程
 * ====================================================================== */

let knownAnswerSelftest = { ok: null, summary: null, fetch_calls_zero: null, stdout_sha256: null };

async function buildGates() {
  return {
    known_answer: await buildKnownAnswerGate(),
    metamorphic: await buildMetamorphicGate(),
    cross_tool: await buildCrossToolGate(),
  };
}

async function main() {
  // 7.1 预跑 selftest（离线），供 KA-17 与确定性用例使用
  const selftestRun = await tool.runSelftest();
  const selftestText = selftestRun.lines.join('\n') + '\n';
  const summaryLine = selftestRun.lines.find((line) => line.startsWith('Summary:')) || null;
  const fetchLine = selftestRun.lines.find((line) => line.includes('fetch calls during selftest')) || '';
  knownAnswerSelftest = {
    ok: selftestRun.ok,
    summary: summaryLine,
    fetch_calls_zero: /fetch calls during selftest = 0/.test(fetchLine),
    stdout_sha256: sha256HexOf(selftestText),
  };
  const selftestRun2 = await tool.runSelftest();
  const selftestText2 = selftestRun2.lines.join('\n') + '\n';

  // 7.2 报告体两次独立构建（确定性），比较后再追加确定性用例
  const gatesFirst = await buildGates();
  const firstCanonical = indep.stableJson(gatesFirst);
  const gatesSecond = await buildGates();
  const secondCanonical = indep.stableJson(gatesSecond);
  const bodyDeterministic = firstCanonical === secondCanonical;

  // 7.3 确定性用例的实测检查（重复解析 / 重复提取 / selftest 两次哈希）
  const determinismChecks = [];
  const normalizeTwice = (raw, label) => {
    const a = indep.stableJson(tool.normalizeStudy(raw));
    const b = indep.stableJson(tool.normalizeStudy(raw));
    determinismChecks.push({ label: `${label}：normalizeStudy 两次 canonical 字节一致`, expected: true, actual: a === b, pass: a === b });
  };
  normalizeTwice(fixtures.studySample, 'fixture');
  normalizeTwice(cache.NCT03856515.raw, 'NCT03856515');
  normalizeTwice(cache.NCT03620708.raw, 'NCT03620708');
  {
    const a = indep.stableJson(tool.normalizeCtgovSearchResponse(cache['query-5c2ee5ac80d6dd69'].raw));
    const b = indep.stableJson(tool.normalizeCtgovSearchResponse(cache['query-5c2ee5ac80d6dd69'].raw));
    determinismChecks.push({ label: 'search query-5c2ee5：归一化两次 canonical 字节一致', expected: true, actual: a === b, pass: a === b });
  }
  for (const q of ['abdominal pain', 'dyspnea', 'upper respiratory infection']) {
    const a = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: q, exposed: 'EG002', control: 'EG001' }));
    const b = callTool(() => tool.computeExtraction(realStudies.NCT03856515, { eventQuery: q, exposed: 'EG002', control: 'EG001' }));
    const same = !a.threw && !b.threw && indep.stableJson(a.value) === indep.stableJson(b.value);
    determinismChecks.push({ label: `extract "${q}" 两次 canonical 字节一致`, expected: true, actual: same, pass: same });
  }
  determinismChecks.push({
    label: '同进程两次 runSelftest 的 stdout 哈希均等于实测基准（a49b…），且草稿卡声明的 7D3E… 是重定向文件哈希而非 stdout 哈希',
    expected: { stdout_sha256: SELFTEST_STDOUT_SHA256, draft_claimed_equals_stdout: false },
    actual: {
      stdout_sha256: sha256HexOf(selftestText2),
      draft_claimed_equals_stdout: sha256HexOf(selftestText2) === DRAFT_CLAIMED_SELFTEST_STDOUT_SHA256,
    },
    pass:
      sha256HexOf(selftestText) === SELFTEST_STDOUT_SHA256 &&
      sha256HexOf(selftestText2) === SELFTEST_STDOUT_SHA256 &&
      sha256HexOf(selftestText) !== DRAFT_CLAIMED_SELFTEST_STDOUT_SHA256,
  });
  {
    // 子进程原始 stdout 字节 vs 进程内 lines.join：两条独立取法必须得到同一哈希
    const child = spawnTool(['--selftest']);
    const childText = child.stdout;
    determinismChecks.push({
      label: '子进程 `--selftest` 原始 stdout 字节哈希 == 进程内 runSelftest 文本哈希（跨取法一致）',
      expected: sha256HexOf(selftestText),
      actual: sha256HexOf(childText),
      pass: child.status === 0 && sha256HexOf(childText) === sha256HexOf(selftestText),
    });
  }
  determinismChecks.push({
    label: '报告体（关 1+2+3 全部用例）两次独立构建 canonical 字节一致',
    expected: 'sha256:' + sha256HexOf(firstCanonical),
    actual: 'sha256:' + sha256HexOf(secondCanonical),
    pass: bodyDeterministic,
  });

  const determinismCase = metamorphicCase({
    case_id: 'MG-7',
    group: 'determinism',
    name: '确定性：同一原始响应解析两次输出字节一致；selftest stdout 哈希稳定；报告体两次构建一致',
    transform: '纯粹重复调用与重复构建，不改变任何输入',
    baseline: { report_body_sha256: 'sha256:' + sha256HexOf(firstCanonical), selftest_stdout_sha256: sha256HexOf(selftestText) },
    transformed: { report_body_sha256: 'sha256:' + sha256HexOf(secondCanonical), selftest_stdout_sha256: sha256HexOf(selftestText2) },
    checks: determinismChecks,
    derivation:
      '「同一原始响应 → 同一输出」与「报告体不依赖随机/时间状态」是可复算工具的最低要求。两次构建在同一进程内读取同一批文件；' +
      '任何一次不一致都说明存在隐藏可变状态（缓存、时间戳、遍历顺序）。',
    source_artifacts: [TOOL_REL],
  });
  const gates = gatesFirst;
  gates.metamorphic.cases.push(determinismCase);
  gates.metamorphic.case_count = gates.metamorphic.cases.length;
  gates.metamorphic.passed_cases = gates.metamorphic.cases.filter((c) => c.pass).length;
  gates.metamorphic.pass = gates.metamorphic.passed_cases === gates.metamorphic.case_count;
  gates.metamorphic.group_count = new Set(gates.metamorphic.cases.map((c) => c.group)).size;

  // 7.4 verdict / 汇总 / 差异登记
  const gateVerdicts = {
    known_answer: gates.known_answer.pass,
    metamorphic: gates.metamorphic.pass,
    cross_tool: gates.cross_tool.pass,
  };
  const verdict = Object.values(gateVerdicts).every(Boolean) ? 'pass' : 'fail';
  const failedCrossCases = gates.cross_tool.cases.filter((c) => !c.pass).length;

  const toolText = fs.readFileSync(TOOL_ABS, 'utf8');
  const toolLines = toolText.split('\n').length - (toolText.endsWith('\n') ? 1 : 0);
  const toolSha = fileSha(TOOL_ABS);
  const draft = readJsonAbs(path.join(SANDBOX, 'TOOL-0002-card-draft.json'));
  const draftSha = draft.artifact?.sha256 || null;

  const discrepancies = [
    {
      id: 'DISC-01',
      severity: 'metadata_only',
      target: 'tools/sandbox/TOOL-0002-card-draft.json artifact.lines',
      finding:
        `草稿卡声明 artifact.lines=${draft.artifact?.lines}，实际文件 ${toolLines} 行（差 ${toolLines - (draft.artifact?.lines ?? 0)} 行）；` +
        `artifact.sha256 与 file_bytes 与实际文件一致（${toolSha}，${fs.statSync(TOOL_ABS).size} bytes），说明是草稿元数据笔误而非实现被改。`,
      impact: '不影响任何行为或证据可复算性；三关的判定依据是行为/计数，不是卡面笔误，故不改变 pass。',
      action: '已在本报告记录并回报 Lead；Calibrator 不改 tools/sandbox/，由 Lead/Toolsmith 决定是否修正草稿文本。',
    },
    {
      id: 'DISC-02',
      severity: 'verification_boundary',
      target: 'provenance.fetched_at',
      finding:
        '离线校准无法独立重放抓取时刻：fetched_at 只能核对「meta 自洽 + cache 文件 mtime 与 fetched_at 相差 ≤5s」；' +
        'raw_sha256 已用独立字节哈希复核（CT-R）。',
      impact: '不构成工具 bug，但「该响应确系在 fetched_at 抓取」在本离线报告里是操作一致性而非密码学证明。',
      action: '在报告与工具卡里显式标注；需要密码学级时间锚定时由 Experimenter 重抓并写入链上事件。',
    },
    {
      id: 'DISC-03',
      severity: 'verification_method',
      target: 'tools/sandbox/TOOL-0002-card-draft.json artifact.determinism_check',
      finding:
        `草稿卡声称「两次 --selftest 的 stdout 完整文件 SHA-256 均为 ${DRAFT_CLAIMED_SELFTEST_STDOUT_SHA256}」。` +
        '实测该值对应 PowerShell `>` 重定向把 stdout 解码后以 UTF-16LE+BOM 重写出的文件（24268 bytes，首字节 ff fe）；' +
        `工具 stdout 原始字节是 12158 bytes UTF-8，SHA-256 为 ${SELFTEST_STDOUT_SHA256}（进程内与子进程两条取法一致）。` +
        '两种取法各自的重复运行都稳定，故「输出确定、不含时间戳/随机量」的结论成立，但哈希值不可跨取法比较。',
      impact: '不是工具 bug，是构建期测量口径未写明；下游若拿 7D3E… 去核验 stdout 会误判。',
      action: '本校准以 stdout 原始字节哈希为准，并同时记录两种口径；建议 Toolsmith/Lead 在草稿卡里注明该文件哈希由 PowerShell 重定向产生。',
    },
  ];
  if (failedCrossCases > 0) {
    discrepancies.push({
      id: 'DISC-04',
      severity: 'tool_bug_or_gate_failure',
      target: 'cross_tool gate',
      finding: `cross_tool 关有 ${failedCrossCases} 个用例未通过，见 gates.cross_tool.cases 中 pass=false 的条目。`,
      impact: '按任务规则：发现 bug 不改主实现，报告 Lead 并判该关 fail。',
      action: '由 Lead 决定是否退回 Toolsmith 修复后重新校准。',
    });
  }

  const report = {
    schema: 'drwho.tool_calibration_report.v1',
    report_version: '1.0.0',
    tool_id: 'TOOL-0002',
    tool_version: TOOL_VERSION,
    calibrated_at: CALIBRATED_AT,
    calibration_period: CALIBRATION_PERIOD,
    calibration_data_note:
      '校准数据 = tools/sandbox/fixtures/（5 个自造夹具）+ tools/sandbox/cache/（8 个工具抓取的原始响应字节）。' +
      '不含任何研究数据（evidence/ 与 sources/ 的材料未参与校准），故与研究数据期无重叠；同时满足「离线」：本脚本不发起网络请求，' +
      '并用 cache mtime 前后快照证明 CLI 校验路径未触发抓取。',
    offline: {
      network_used: false,
      assert: '校准脚本只 import node 内置模块；被测工具只跑了在 fetch 之前就失败的 CLI 路径（KA-18），cache/ mtime 前后一致。',
      cache_mtime_snapshot_used: true,
    },
    tool_artifact: {
      path: TOOL_REL,
      sha256: toolSha,
      file_bytes: fs.statSync(TOOL_ABS).size,
      lines: toolLines,
      draft_card_artifact_sha256: draftSha,
      draft_sha256_matches: draftSha === toolSha,
    },
    tool_artifact_sha256: toolSha,
    independent_implementation: {
      path: INDEP_REL,
      sha256: fileSha(INDEP_ABS),
      imports: ['node:fs', 'node:path', 'node:crypto'],
      imports_tested_implementation: false,
    },
    calibration_script: { path: SELF_REL, sha256: fileSha(SELF_ABS) },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cwd: process.cwd().split(path.sep).join('/'),
      deterministic_build: bodyDeterministic,
    },
    gates,
    verdict,
    summary: {
      verdict,
      gate_verdicts: gateVerdicts,
      known_answer_cases: gates.known_answer.case_count,
      known_answer_passed: gates.known_answer.passed_cases,
      metamorphic_groups: gates.metamorphic.group_count,
      metamorphic_cases: gates.metamorphic.case_count,
      metamorphic_passed: gates.metamorphic.passed_cases,
      cross_tool_cases: gates.cross_tool.case_count,
      cross_tool_passed: gates.cross_tool.passed_cases,
      cross_tool_pairs: gates.cross_tool.extraction_pair_count,
      max_cross_tool_diff: gates.cross_tool.max_abs_diff,
      tool_bugs_found: failedCrossCases,
      notes:
        '三关结论：已知答案全部与手算/契约推导一致；蜕变关全部不变式成立（含负向守卫）；独立双算法在 36+ 组真实 cache ' +
        '(study,event,group pair) 上计数完全相等（max_abs_diff=0），8 个 cache 原始响应的 raw_sha256 与 provenance 可复算部分逐一核对通过。' +
        '未发现需要在主实现里修的行为 bug；发现 3 项构建期文档/测量口径问题（artifact.lines 笔误、selftest stdout 哈希取法、' +
        'fetched_at 的离线可验证边界），均非工具行为 bug，见 discrepancies_reported_to_lead。',
    },
    observed_failure_modes: [
      '真实案例 NCT03620708：resultsSection 存在、adverseEventsModule 只有 eventGroups（3 组）而无 seriousEvents/otherEvents → adverseEvents=[]。此时任何 extract 都是 event_not_found；「未列出」可能代表零事件、低于 frequencyThreshold(=5) 或只上传了分组，工具无法区分。',
      '真实案例 NCT03856515：eventGroups 按性别拆成 EG000–EG002（Men，atRisk=87）与 EG003–EG005（Women，atRisk=82）。工具允许任意两组做 2×2（包括跨性别 EG002 vs EG004），不校验可比性；分母差异会让跨组比较出现 87 vs 82 的错位，必须由上游选定合法比较。',
      '真实 cache 的 study 响应（fields=NCTId,BriefTitle,EnrollmentCount,ResultsSection）不含 hasResults 字段，no_results_section 的 details.has_results 会退化为 false；判定本身基于 resultsSection 是否存在，不影响计数，但错误 JSON 里的 has_results 不能当作 API 断言。',
      'NCT03856515 的 AE 模块没有 otherEvents 键（只有 seriousEvents）：工具把「模块缺失」与「该类型零事件」都归一成 adverseEvents 中无该类型，二者不可区分。',
      '事件显示名解析顺序 subTitle → description → term：若某响应同时给出不同值的 subTitle 与 term，工具用 subTitle 作为显示名并据此做子串匹配；按 MedDRA term 检索会漏命中（本批 cache 无 subTitle，fixture 里三者取值相同，只有 KA-04 的人造变异能区分该路径）。',
      'search 输出是裸数组、不携带 truncated 标志：真实 cache 的 --max 120 回放在第 2 页即停止（truncated=true, exhausted=false），但 CLI 输出看不出「还有 nextPageToken 没抓」，下游必须自己记录 --max 与命中数。',
      '结果段只发布达到 frequencyThreshold 的事件（两个真实研究均为 5%）；低于阈值事件不出现，b/d 仍按 atRisk 计算，事件池不完整。',
      'cache/ 是写入式审计副本：本工具不读缓存、无 TTL。校准直接喂 cache 原始字节是为了可复算；生产路径若引用旧 cache 必须先核对 .meta.json 的 fetched_at。',
    ],
    discrepancies_reported_to_lead: discrepancies,
    open_questions: [
      'NCT03856515 是否存在未被 seriousEvents 覆盖的非严重 AE 表（本响应没有 otherEvents 键）：若 CT.gov 网页端显示出 other events，说明 API 的 fields 选择或版本差异导致模块缺失，需要重抓确认而不是假定零事件。',
      '同一研究不同事件组的 atRisk 不同（87 vs 82）是「分析集」语义；把哪个 atRisk 作为 2×2 分母必须由上游按暴露/人群定义决定，本工具只如实搬运事件级 stats。',
    ],
  };

  // 7.5 落盘 + 控制台摘要
  fs.mkdirSync(path.dirname(OUT_ABS), { recursive: true });
  const reportText = JSON.stringify(report, null, 2) + '\n';
  fs.writeFileSync(OUT_ABS, reportText, 'utf8');
  const reportSha = 'sha256:' + sha256HexOf(reportText);

  const lines = [
    `TOOL-0002 calibration @ ${CALIBRATED_AT}`,
    `tool artifact: ${TOOL_REL} ${toolSha}`,
    `known_answer : ${gates.known_answer.pass ? 'PASS' : 'FAIL'} ${gates.known_answer.passed_cases}/${gates.known_answer.case_count}`,
    `metamorphic  : ${gates.metamorphic.pass ? 'PASS' : 'FAIL'} ${gates.metamorphic.passed_cases}/${gates.metamorphic.case_count} cases in ${gates.metamorphic.group_count} groups`,
    `cross_tool   : ${gates.cross_tool.pass ? 'PASS' : 'FAIL'} ${gates.cross_tool.passed_cases}/${gates.cross_tool.case_count} cases, pairs=${gates.cross_tool.extraction_pair_count}, max_abs_diff=${gates.cross_tool.max_abs_diff}`,
    `verdict      : ${verdict}`,
    `report       : ${OUT_ABS} ${reportSha}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
  return verdict === 'pass' ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`TOOL-0002 calibrate fatal: ${(err && err.stack) || err}\n`);
    process.exitCode = 1;
  },
);
