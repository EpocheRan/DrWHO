#!/usr/bin/env node
/**
 * TOOL-0002 — ClinicalTrials.gov API v2 + Europe PMC 结构化检索与结果表提取器（DrWHO / P1）
 * ================================================================================
 *
 * 目的：把两个一级数据库（ClinicalTrials.gov API v2、Europe PMC REST）的**原始 JSON**
 * 归一化成确定性结构，并从 CT.gov 的 resultsSection 不良事件表里，按「事件名 + 两个
 * 试验组」提取可直接喂给 TOOL-0001 的 2×2 计数（a/b/c/d）。本工具**不做任何统计推断**：
 * 不计算 RR/OR/CI/p 值——那是 TOOL-0001 的职责；本工具只做检索、归一化、匹配与计数。
 *
 * 命令：
 *   node tools/sandbox/tool-0002.mjs search --db ctgov --query "<term>" \
 *        [--status COMPLETED] [--max N] [--out <json>]
 *   node tools/sandbox/tool-0002.mjs search --db epmc  --query "<term>" [--max N] [--out <json>]
 *   node tools/sandbox/tool-0002.mjs study  --db ctgov --id NCT00000000 [--out <json>]
 *   node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT00000000 \
 *        --event "<substring>" --exposed <group id|title> --control <group id|title> [--out <json>]
 *   node tools/sandbox/tool-0002.mjs --selftest
 *
 * 端点：
 *   CT.gov  search : GET https://clinicaltrials.gov/api/v2/studies
 *                    ?query.term=…&filter.overallStatus=…&pageSize=…&fields=…
 *                    [?pageToken=…]      （循环 nextPageToken 直到 --max 或耗尽）
 *   CT.gov  study  : GET https://clinicaltrials.gov/api/v2/studies/<NCT>?fields=…
 *   EPMC    search : GET https://www.ebi.ac.uk/europepmc/webservices/rest/search
 *                    ?query=…&format=json&pageSize=…
 *
 * 网络契约：
 *   - 仅允许 https 且 host 在 allow-list（clinicaltrials.gov / www.ebi.ac.uk）内，防 SSRF。
 *   - 每次请求 AbortController 20s 超时；User-Agent: DrWHO-TOOL-0002/1.1.1。
 *   - 网络错误、超时、HTTP 429/408/5xx、响应体不是 JSON：各重试 2 次（最多 3 次尝试），
 *     300ms/600ms 退避；其它 4xx 立即失败。
 *   - 原始响应体逐字节写入 tools/sandbox/cache/<NCT|query-<sha256前16位>>.json，
 *     同目录写 <same>.meta.json（url / fetched_at / raw_sha256 / command / cache_path）。
 *   - provenance.raw_sha256 = "sha256:" + SHA-256(raw bytes)，供证据护照 recompute 引用。
 *   缓存是**写入式审计副本**，本版本不读缓存（无 TTL、无 stale 读路径）；
 *   谁若直接读取 cache/ 内容，必须自行检查 fetched_at。
 *
 * 归一化：
 *   search ctgov → [{nct,title,status,enrollment,hasResults}]   （按 NCT 去重，保序）
 *   search epmc  → [{pmid,pmcid,doi,title,year,isOpenAccess}]
 *   study  ctgov → {nct,title,enrollment,groups,adverseEvents,outcomes,provenance}
 *     groups       : [{id,title}]
 *     adverseEvents: [{type:"serious"|"other",term,organSystem,stats:[{groupId,affected,atRisk}]}]
 *                    事件显示名解析顺序：subTitle → description → term（都是 CT.gov v2 的真实字段）。
 *     outcomes     : [{title,units,groups:[{id,title}],measurements}]
 *                    measurements = classes[].categories[].measurements[] 的展平，
 *                    每项 {classTitle,categoryTitle,groupId,value}；value 保持原样（不转数字）。
 *   extract ctgov → {a,b,c,d,atRisk,matchedEvent,matchedGroups,provenance}
 *     a = 暴露组 affected，b = 暴露组 atRisk − affected；
 *     c = 对照组 affected，d = 对照组 atRisk − affected。
 *     事件按 term 不区分大小写**子串**匹配，必须唯一命中；组按 id 或 title 不区分大小写
 *     **精确**匹配（id 命中优先）。任何不唯一/找不到/计数非法 → exit 2，绝不猜。
 *
 * 判定规则（extract，故意保守）：
 *   - 事件 0 命中 → event_not_found；>1 命中 → event_ambiguity（candidates 列全部候选）。
 *   - 组找不到 → group_not_found；多个 title 精确命中 → group_ambiguity；id 与 title 同时
 *     命中不同组 → id 优先（id 是 CT.gov 的稳定主键）。
 *   - exposed 与 control 解析到同一组 → exposed_equals_control（退化 2×2 无意义）。
 *   - affected/atRisk 必须是非负整数；affected > atRisk → affected_exceeds_at_risk；
 *     atRisk <= 0 → zero_at_risk；事件缺少该组 stats → group_missing_from_event_stats。
 *
 * 确定性：
 *   - 所有落盘/标准输出 JSON 用本文件自写的 canonicalJson：对象递归按键排序、数组保序、
 *     数字走 ECMA-262 Number::toString（最短往返、不截断）、拒绝 undefined/NaN/Infinity。
 *   - 同一输入（同一份原始响应）在同一 Node 构建下输出逐字节相同；网络命令的
 *     provenance.fetched_at 是抓取时刻，天然随运行变化，不参与确定性承诺。
 *
 * 退出码：
 *   0 = 成功 / 自检全过
 *   1 = 自检有 FAIL，或未预期的内部错误（bug）
 *   2 = 用法错误 / ToolError（含 no_results_section、歧义、无结果段、HTTP 失败）
 *
 * 零第三方依赖：只 import node:fs / node:path / node:crypto / node:url，网络用全局 fetch。
 * 自检（--selftest）完全离线：只读 tools/sandbox/fixtures/，并用 offline guard 断言
 * 自检期间 fetch 调用次数为 0。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const TOOL_ID = 'TOOL-0002';
export const TOOL_VERSION = '1.1.1';
export const USER_AGENT = 'DrWHO-TOOL-0002/1.1.1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(HERE, 'fixtures');
const CACHE_DIR = path.join(HERE, 'cache');

const CTGOV_API_BASE = 'https://clinicaltrials.gov/api/v2';
const CTGOV_STUDIES_URL = `${CTGOV_API_BASE}/studies`;
const EPMC_SEARCH_URL = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const ALLOWED_HOSTS = new Set(['clinicaltrials.gov', 'www.ebi.ac.uk']);

const CTGOV_SEARCH_FIELDS = 'NCTId,BriefTitle,OverallStatus,EnrollmentCount,HasResults';
const CTGOV_STUDY_FIELDS = 'NCTId,BriefTitle,EnrollmentCount,ResultsSection';

const TIMEOUT_MS = 20000;
const RETRIES = 2; // 失败后重试 2 次 => 最多 3 次尝试
const PAGE_SIZE = 100; // CT.gov pageSize 上限 1000，这里取保守的 100
const MAX_PAGES = 200; // 防 page-token 死循环
const EPMC_PAGE_SIZE_CAP = 1000;
const MAX_MAX = 10000;
const DEFAULT_MAX = 50;

const CTGOV_STATUSES = new Set([
  'ACTIVE_NOT_RECRUITING',
  'COMPLETED',
  'ENROLLING_BY_INVITATION',
  'NOT_YET_RECRUITING',
  'RECRUITING',
  'SUSPENDED',
  'TERMINATED',
  'UNKNOWN',
  'WITHDRAWN',
  'AVAILABLE',
  'NO_LONGER_AVAILABLE',
  'TEMPORARILY_NOT_AVAILABLE',
  'APPROVED_FOR_MARKETING',
  'WITHHELD',
]);

/* ====================================================================== *
 * 0. 错误类型 + 确定性序列化 + 基础工具
 * ====================================================================== */

/** 领域错误：code 进 JSON 的 "error" 字段，CLI 统一转成 exit 2。 */
export class ToolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.details = details && typeof details === 'object' ? details : null;
  }
}

/**
 * 递归按键排序的确定性 JSON 序列化。
 * 拒绝 undefined / 非有限数：宁可抛错，也不让特殊值静默变成 null 或 0。
 */
export function canonicalJson(value) {
  const t = typeof value;
  if (value === null) return 'null';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonicalJson(): non-finite number in output');
    return JSON.stringify(value);
  }
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalJson(v)).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  throw new Error(`canonicalJson(): unsupported ${t}`);
}

/** SHA-256 hex（不含前缀）。 */
export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function toStrOrNull(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  return String(value);
}

function loadFixture(name) {
  const file = path.join(FIXTURES_DIR, name);
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text);
}

/** 从错误构造稳定 JSON 负载：error 必在，message 必在，details 合并但不得覆盖前两者。 */
export function errorPayload(err) {
  if (!(err instanceof ToolError)) {
    return { error: 'internal_error', message: String(err && err.message ? err.message : err) };
  }
  const payload = { error: err.code, message: err.message };
  for (const [key, value] of Object.entries(err.details || {})) {
    if (key === 'error' || key === 'message') continue;
    payload[key] = value;
  }
  return payload;
}

/* ====================================================================== *
 * 1. URL 构造与安全校验
 * ====================================================================== */

/** 只允许 https 且 host 在 allow-list 内。 */
export function assertSafeUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new ToolError('unsafe_url', `not a valid absolute URL: ${JSON.stringify(raw)}`, {
      url: toStrOrNull(raw),
    });
  }
  if (url.protocol !== 'https:') {
    throw new ToolError('unsafe_url', `refusing non-https URL: ${url.toString()}`, {
      url: url.toString(),
      protocol: url.protocol,
    });
  }
  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new ToolError('unsafe_url', `host is not allow-listed: ${url.hostname}`, {
      url: url.toString(),
      host: url.hostname,
    });
  }
  return url;
}

function requireNonEmptyString(value, label) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length === 0) {
    throw new ToolError('missing_value', `${label} must be a non-empty string`, {
      field: label,
      value: toStrOrNull(value),
    });
  }
  return s;
}

function requirePageSize(value) {
  if (!Number.isInteger(value) || value < 1 || value > 1000) {
    throw new ToolError('invalid_page_size', `pageSize must be an integer in [1,1000] (got ${JSON.stringify(value)})`, {
      page_size: Number.isInteger(value) ? value : null,
    });
  }
  return value;
}

/** CT.gov v2 studies 检索 URL（参数插入顺序固定）。 */
export function buildCtgovSearchUrl(params) {
  const query = requireNonEmptyString(params.query, 'query');
  const pageSize = requirePageSize(params.pageSize);
  const url = new URL(CTGOV_STUDIES_URL);
  url.searchParams.set('query.term', query);
  if (params.status !== null && params.status !== undefined) {
    url.searchParams.set('filter.overallStatus', String(params.status));
  }
  url.searchParams.set('pageSize', String(pageSize));
  url.searchParams.set('fields', CTGOV_SEARCH_FIELDS);
  if (params.pageToken !== null && params.pageToken !== undefined) {
    url.searchParams.set('pageToken', String(params.pageToken));
  }
  return url.toString();
}

/** CT.gov v2 单研究 URL。 */
export function buildCtgovStudyUrl(nct) {
  const id = normalizeNctInput(nct);
  return `${CTGOV_STUDIES_URL}/${id}?fields=${encodeURIComponent(CTGOV_STUDY_FIELDS)}`;
}

/** Europe PMC search URL。 */
export function buildEpmcSearchUrl(params) {
  const query = requireNonEmptyString(params.query, 'query');
  const pageSize = requirePageSize(params.pageSize);
  const url = new URL(EPMC_SEARCH_URL);
  url.searchParams.set('query', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('pageSize', String(pageSize));
  return url.toString();
}

/** 查询缓存键：query-<sha256(url) 前 16 位>。 */
export function queryCacheKey(url) {
  assertSafeUrl(url);
  return 'query-' + sha256Hex(url).slice(0, 16);
}

/* ====================================================================== *
 * 2. HTTP（超时 / 重试 / UA / 原始响应缓存）
 * ====================================================================== */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function assertSafeCacheKey(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(key)) {
    throw new Error(`internal: unsafe cache key ${JSON.stringify(key)}`);
  }
  return key;
}

/**
 * 原始响应落盘：<key>.json（逐字节原文）+ <key>.meta.json（审计元数据）。
 * 返回相对工具目录的路径，供 meta 自描述。
 */
function writeCache(cacheKey, rawText, meta) {
  assertSafeCacheKey(cacheKey);
  const rawRel = `cache/${cacheKey}.json`;
  const metaRel = `cache/${cacheKey}.meta.json`;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, `${cacheKey}.json`), rawText, 'utf8');
    fs.writeFileSync(
      path.join(CACHE_DIR, `${cacheKey}.meta.json`),
      canonicalJson({ ...meta, cache_path: rawRel }) + '\n',
      'utf8',
    );
  } catch (err) {
    throw new ToolError('cache_write_failed', `cannot persist raw response into tools/sandbox/cache/: ${err.message}`, {
      cache_key: cacheKey,
  });
  }
  return { raw: rawRel, meta: metaRel };
}

/**
 * 带 20s 超时、UA、2 次重试的 JSON GET。
 * 返回 { url, fetched_at, raw_sha256, cache_path, json }；原始文本已写 cache/。
 */
async function httpGetJson(rawUrl, options) {
  const url = assertSafeUrl(rawUrl).toString();
  const command = options && options.command ? String(options.command) : 'unknown';
  const cacheKey = options && options.cacheKey ? options.cacheKey : queryCacheKey(url);
  const attempts = [];

  for (let attempt = 1; attempt <= RETRIES + 1; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: controller.signal,
      });
      const text = await response.text();

      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        attempts.push({ attempt, http_status: response.status, retryable });
        if (retryable && attempt <= RETRIES) {
          await sleep(300 * attempt);
          continue;
        }
        throw new ToolError(
          'http_error',
          `GET ${url} failed with HTTP ${response.status} after ${attempt} attempt(s)`,
          { url, http_status: response.status, attempts, response_prefix: text.slice(0, 200) },
        );
      }

      let json;
      try {
        json = JSON.parse(text);
      } catch (err) {
        attempts.push({ attempt, http_status: response.status, parse_error: true, retryable: true });
        if (attempt <= RETRIES) {
          await sleep(300 * attempt);
          continue;
        }
        throw new ToolError('invalid_json', `response from ${url} is not JSON: ${err.message}`, {
          url,
          http_status: response.status,
          attempts,
        });
      }

      const fetchedAt = new Date().toISOString();
      const rawSha256 = 'sha256:' + sha256Hex(text);
      const cache = writeCache(cacheKey, text, {
        command,
        fetched_at: fetchedAt,
        raw_sha256: rawSha256,
        url,
      });
      return {
        url,
        fetched_at: fetchedAt,
        raw_sha256: rawSha256,
        cache_path: cache.raw,
        json,
      };
    } catch (err) {
      if (err instanceof ToolError) throw err;
      const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
      attempts.push({ attempt, error: aborted ? 'timeout' : String((err && err.message) || err), retryable: true });
      if (attempt <= RETRIES) {
        await sleep(300 * attempt);
        continue;
      }
      const code = aborted ? 'http_timeout' : 'network_error';
      throw new ToolError(
        code,
        `${aborted ? 'request timed out' : 'network failure'} after ${attempt} attempt(s) for ${url}: ${(err && err.message) || err}`,
        { url, timeout_ms: TIMEOUT_MS, attempts },
      );
    } finally {
      clearTimeout(timer);
    }
  }
  // 不可达：上面的循环要么 return 要么 throw
  throw new ToolError('network_error', `unreachable retry state for ${url}`, { url });
}

function provenanceOf(fetched) {
  return {
    url: fetched.url,
    fetched_at: fetched.fetched_at,
    raw_sha256: fetched.raw_sha256,
  };
}

/* ====================================================================== *
 * 3. 输入归一化
 * ====================================================================== */

/** 强校验 NCT 号：NCT + 8 位数字（大小写不敏感），返回大写。 */
export function normalizeNctInput(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^NCT\d{8}$/i.test(raw)) {
    throw new ToolError(
      'invalid_nct_id',
      `NCT id must match /^NCT\\d{8}$/ (got ${JSON.stringify(value)})`,
      { id: toStrOrNull(value) },
    );
  }
  return raw.toUpperCase();
}

/** --max 解析：正整数，1..MAX_MAX。 */
export function normalizeMaxInput(value, fallback) {
  if (value === null || value === undefined) return fallback;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) {
    throw new ToolError('invalid_max', `--max must be a positive integer (got ${JSON.stringify(value)})`, {
      max: toStrOrNull(value),
    });
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_MAX) {
    throw new ToolError('invalid_max', `--max must be in [1, ${MAX_MAX}] (got ${n})`, { max: n });
  }
  return n;
}

/** --status 解析：转成 CT.gov overallStatus 枚举；未知值直接拒绝（不交给 API 猜）。 */
export function normalizeStatusInput(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!CTGOV_STATUSES.has(s)) {
    throw new ToolError('invalid_status', `unknown CT.gov overallStatus ${JSON.stringify(value)}`, {
      status: toStrOrNull(value),
      allowed: [...CTGOV_STATUSES].sort(),
    });
  }
  return s;
}

function normalizeEnrollment(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** 解析事件显示名：subTitle → description → term（都是 CT.gov v2 的真实字段）。 */
function resolveEventTerm(event) {
  for (const candidate of [event.subTitle, event.description, event.term]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate;
  }
  return null;
}

function normalizeStatsArray(stats) {
  if (!Array.isArray(stats)) return [];
  return stats.map((stat) => ({
    groupId: toStrOrNull(stat && stat.groupId),
    affected: stat && stat.numAffected !== undefined ? stat.numAffected : null,
    atRisk: stat && stat.numAtRisk !== undefined ? stat.numAtRisk : null,
  }));
}

function normalizeEvent(event, type) {
  const term = resolveEventTerm(event || {});
  if (term === null) {
    throw new ToolError('api_schema_drift', `adverse event of type ${type} has no subTitle/description/term`, {
      event_type: type,
    });
  }
  return {
    type,
    term,
    organSystem: toStrOrNull(event.organSystem),
    stats: normalizeStatsArray(event.stats),
  };
}

function normalizeOutcomeMeasure(measure) {
  const groups = Array.isArray(measure.groups)
    ? measure.groups.map((g) => ({ id: toStrOrNull(g && g.id), title: toStrOrNull(g && g.title) }))
    : [];
  const measurements = [];
  for (const cls of Array.isArray(measure.classes) ? measure.classes : []) {
    const classTitle = toStrOrNull(cls && cls.title);
    for (const category of Array.isArray(cls && cls.categories) ? cls.categories : []) {
      const categoryTitle = toStrOrNull(category && category.title);
      for (const measurement of Array.isArray(category && category.measurements) ? category.measurements : []) {
        measurements.push({
          classTitle,
          categoryTitle,
          groupId: toStrOrNull(measurement && measurement.groupId),
          value: measurement && measurement.value !== undefined ? measurement.value : null,
          spread: measurement && measurement.spread !== undefined ? measurement.spread : null,
          lowerLimit: measurement && measurement.lowerLimit !== undefined ? measurement.lowerLimit : null,
          upperLimit: measurement && measurement.upperLimit !== undefined ? measurement.upperLimit : null,
        });
      }
    }
  }
  return {
    title: toStrOrNull(measure.title),
    units: toStrOrNull(measure.unitOfMeasure),
    paramType: toStrOrNull(measure.paramType),
    dispersionType: toStrOrNull(measure.dispersionType),
    timeFrame: toStrOrNull(measure.timeFrame),
    description: toStrOrNull(measure.description),
    populationDescription: toStrOrNull(measure.populationDescription),
    groups,
    measurements,
  };
}

/**
 * v1.1：提取 outcomeMeasuresModule（主疗效/连续型结局表），不再只抽 AE。
 * 返回所有已发布 measure 的标题、参数类型、离散度类型、时间窗与逐组测量值。
 */
export function extractOutcomeMeasures(raw) {
  let study = raw;
  if (study && Array.isArray(study.studies)) study = study.studies[0];
  if (!study || typeof study !== 'object') throw new ToolError('api_schema_drift', 'study response is not an object', {});
  const nct = toStrOrNull(study.protocolSection && study.protocolSection.identificationModule && study.protocolSection.identificationModule.nctId);
  const module = study.resultsSection && study.resultsSection.outcomeMeasuresModule;
  if (!module) throw new ToolError('no_outcome_module', `study ${nct || '?'} has no outcomeMeasuresModule`, { nct });
  const measures = Array.isArray(module.outcomeMeasures) ? module.outcomeMeasures : [];
  return {
    nct,
    measure_count: measures.length,
    outcomes: measures.map(normalizeOutcomeMeasure),
  };
}

/**
 * v1.1：提取 participantFlowModule（退组/完成流），供红队检查差异退组。
 */
export function extractParticipantFlow(raw) {
  let study = raw;
  if (study && Array.isArray(study.studies)) study = study.studies[0];
  if (!study || typeof study !== 'object') throw new ToolError('api_schema_drift', 'study response is not an object', {});
  const nct = toStrOrNull(study.protocolSection && study.protocolSection.identificationModule && study.protocolSection.identificationModule.nctId);
  const module = study.resultsSection && study.resultsSection.participantFlowModule;
  if (!module) throw new ToolError('no_flow_module', `study ${nct || '?'} has no participantFlowModule`, { nct });
  const milestones = (items) => (Array.isArray(items) ? items : []).map((m) => ({
    type: toStrOrNull(m && m.type),
    title: toStrOrNull(m && m.title),
    description: toStrOrNull(m && m.description),
    achievements: (Array.isArray(m && m.achievements) ? m.achievements : []).map((a) => ({
      groupId: toStrOrNull(a && a.groupId),
      numSubjects: a && a.numSubjects !== undefined ? a.numSubjects : null,
      numUnits: a && a.numUnits !== undefined ? a.numUnits : null,
      comment: toStrOrNull(a && a.comment),
    })),
  }));
  const dropWithdraws = (items) => (Array.isArray(items) ? items : []).map((d) => ({
    type: toStrOrNull(d && d.type),
    reasons: (Array.isArray(d && d.reasons) ? d.reasons : []).map((r) => ({
      groupId: toStrOrNull(r && r.groupId),
      numSubjects: r && r.numSubjects !== undefined ? r.numSubjects : null,
      reason: toStrOrNull(r && r.reason),
    })),
  }));
  const periods = (Array.isArray(module.periods) ? module.periods : []).map((p) => ({
    title: toStrOrNull(p && p.title),
    milestones: milestones(p && p.milestones),
    drop_withdraws: dropWithdraws(p && p.dropWithdraws),
  }));
  const allMilestones = [...milestones(module.recruitmentDetails), ...milestones(module.preAssignmentDetails), ...milestones(module.postAssignmentDetails), ...periods.flatMap((p) => p.milestones)];
  const allDropWithdraws = [...dropWithdraws(module.dropWithdraws), ...periods.flatMap((p) => p.drop_withdraws)];
  return {
    nct,
    recruiting: milestones(module.recruitmentDetails),
    pre_assignment: milestones(module.preAssignmentDetails),
    post_assignment: milestones(module.postAssignmentDetails),
    groups: Array.isArray(module.groups) ? module.groups.map((g) => ({ id: toStrOrNull(g && g.id), title: toStrOrNull(g && g.title), description: toStrOrNull(g && g.description) })) : [],
    period_count: periods.length,
    periods,
    milestones: allMilestones,
    drop_withdraws: allDropWithdraws,
  };
}

/**
 * CT.gov 单研究归一化。接受单研究对象，也接受 {studies:[...]} 包装（防御性）。
 * 无 resultsSection → ToolError("no_results_section")。
 */
export function normalizeStudy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolError('api_schema_drift', 'study response is not an object', {});
  }
  let study = raw;
  if (Array.isArray(study.studies)) {
    if (study.studies.length === 0) {
      throw new ToolError('api_schema_drift', 'study response wrapper contains zero studies', {});
    }
    study = study.studies[0];
  }

  const protocol = study.protocolSection || {};
  const nct = toStrOrNull(protocol.identificationModule && protocol.identificationModule.nctId);
  if (nct === null || !/^NCT\d{8}$/i.test(nct)) {
    throw new ToolError('api_schema_drift', 'study response is missing protocolSection.identificationModule.nctId', {
      nct: nct,
    });
  }

  const results = study.resultsSection;
  if (!results || typeof results !== 'object') {
    throw new ToolError('no_results_section', `study ${nct.toUpperCase()} has no resultsSection`, {
      nct: nct.toUpperCase(),
      has_results: study.hasResults === true,
    });
  }

  const title = toStrOrNull(protocol.identificationModule && protocol.identificationModule.briefTitle);
  const enrollment = normalizeEnrollment(
    protocol.designModule && protocol.designModule.enrollmentInfo
      ? protocol.designModule.enrollmentInfo.count
      : null,
  );

  const aeModule = results.adverseEventsModule;
  const eventGroups = aeModule && Array.isArray(aeModule.eventGroups) ? aeModule.eventGroups : [];
  const groups = eventGroups.map((g) => ({ id: toStrOrNull(g && g.id), title: toStrOrNull(g && g.title) }));

  const adverseEvents = [];
  if (aeModule && typeof aeModule === 'object') {
    for (const event of Array.isArray(aeModule.seriousEvents) ? aeModule.seriousEvents : []) {
      adverseEvents.push(normalizeEvent(event, 'serious'));
    }
    for (const event of Array.isArray(aeModule.otherEvents) ? aeModule.otherEvents : []) {
      adverseEvents.push(normalizeEvent(event, 'other'));
    }
  }

  const outcomeModule = results.outcomeMeasuresModule;
  const outcomeMeasures = outcomeModule && Array.isArray(outcomeModule.outcomeMeasures)
    ? outcomeModule.outcomeMeasures
    : [];
  const outcomes = outcomeMeasures.map(normalizeOutcomeMeasure);

  return {
    nct: nct.toUpperCase(),
    title,
    enrollment,
    groups,
    adverseEvents,
    outcomes,
  };
}

/* ====================================================================== *
 * 4. 检索响应归一化
 * ====================================================================== */

function ctgovStudySummary(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolError('api_schema_drift', `studies[${index}] is not an object`, { index });
  }
  const protocol = raw.protocolSection || {};
  const nct = toStrOrNull(protocol.identificationModule && protocol.identificationModule.nctId);
  if (nct === null || !/^NCT\d{8}$/i.test(nct)) {
    throw new ToolError('api_schema_drift', `studies[${index}] is missing protocolSection.identificationModule.nctId`, {
      index,
      nct,
    });
  }
  return {
    nct: nct.toUpperCase(),
    title: toStrOrNull(protocol.identificationModule && protocol.identificationModule.briefTitle),
    status: toStrOrNull(protocol.statusModule && protocol.statusModule.overallStatus),
    enrollment: normalizeEnrollment(
      protocol.designModule && protocol.designModule.enrollmentInfo
        ? protocol.designModule.enrollmentInfo.count
        : null,
    ),
    hasResults: typeof raw.hasResults === 'boolean' ? raw.hasResults : null,
  };
}

export function normalizeCtgovSearchResponse(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolError('api_schema_drift', 'CT.gov search response is not an object', {});
  }
  if (!Array.isArray(raw.studies)) {
    throw new ToolError('api_schema_drift', 'CT.gov search response is missing studies[]', {
      keys: Object.keys(raw).sort(),
    });
  }
  return {
    items: raw.studies.map(ctgovStudySummary),
    nextPageToken: typeof raw.nextPageToken === 'string' && raw.nextPageToken.length > 0
      ? raw.nextPageToken
      : null,
  };
}

function normalizeEpmcYear(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d{4}$/.test(value.trim())) return Number(value.trim());
  return null;
}

function normalizeEpmcFlag(value) {
  if (value === true || value === 'Y' || value === 'y' || value === 'true') return true;
  if (value === false || value === 'N' || value === 'n' || value === 'false') return false;
  return null;
}

export function normalizeEpmcItem(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolError('api_schema_drift', `resultList.result[${index}] is not an object`, { index });
  }
  return {
    pmid: toStrOrNull(raw.pmid),
    pmcid: toStrOrNull(raw.pmcid),
    doi: toStrOrNull(raw.doi),
    title: toStrOrNull(raw.title),
    year: normalizeEpmcYear(raw.pubYear),
    isOpenAccess: normalizeEpmcFlag(raw.isOpenAccess),
  };
}

export function normalizeEpmcSearchResponse(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolError('api_schema_drift', 'Europe PMC response is not an object', {});
  }
  const list = raw.resultList;
  if (!list || !Array.isArray(list.result)) {
    throw new ToolError('api_schema_drift', 'Europe PMC response is missing resultList.result[]', {
      keys: Object.keys(raw).sort(),
    });
  }
  return {
    items: list.result.map(normalizeEpmcItem),
    hitCount: Number.isSafeInteger(raw.hitCount) ? raw.hitCount : null,
  };
}

/* ====================================================================== *
 * 5. 事件/组匹配与 2×2 提取
 * ====================================================================== */

function eventCandidate(event) {
  return { organSystem: event.organSystem, term: event.term, type: event.type };
}

/** 按 term 不区分大小写子串匹配；必须唯一命中，否则抛错（candidates 列全部命中）。 */
export function matchEvent(adverseEvents, query) {
  const needle = requireNonEmptyString(query, '--event').toLowerCase();
  const hits = adverseEvents.filter(
    (event) => typeof event.term === 'string' && event.term.toLowerCase().includes(needle),
  );
  if (hits.length === 0) {
    throw new ToolError('event_not_found', `no adverse event term contains ${JSON.stringify(query)}`, {
      query: String(query).trim(),
      candidates: [],
    });
  }
  if (hits.length > 1) {
    throw new ToolError('event_ambiguity', `event substring ${JSON.stringify(query)} matches ${hits.length} adverse events`, {
      query: String(query).trim(),
      candidates: hits.map(eventCandidate),
    });
  }
  return hits[0];
}

/**
 * 组匹配：id 或 title，精确、不区分大小写。id 命中优先于 title 命中。
 * 0 命中 → group_not_found；title 多命中 → group_ambiguity。
 */
export function matchGroup(groups, spec, which) {
  const needle = requireNonEmptyString(spec, which === 'exposed' ? '--exposed' : '--control').toLowerCase();
  const idHits = groups.filter((g) => typeof g.id === 'string' && g.id.toLowerCase() === needle);
  const titleHits = groups.filter((g) => typeof g.title === 'string' && g.title.toLowerCase() === needle);
  const hits = idHits.length > 0 ? idHits : titleHits;
  if (hits.length === 0) {
    throw new ToolError('group_not_found', `no group id or title matches ${JSON.stringify(spec)} for ${which}`, {
      which,
      query: String(spec).trim(),
      available: groups.map((g) => ({ id: g.id, title: g.title })),
    });
  }
  if (hits.length > 1) {
    throw new ToolError('group_ambiguity', `${hits.length} groups match ${which} ${JSON.stringify(spec)}`, {
      which,
      query: String(spec).trim(),
      candidates: hits.map((g) => ({ id: g.id, title: g.title })),
    });
  }
  return hits[0];
}

function statForGroup(event, group, which) {
  const stat = event.stats.find((s) => s.groupId === group.id);
  if (!stat) {
    throw new ToolError(
      'group_missing_from_event_stats',
      `group ${group.id} has no stats entry for event ${JSON.stringify(event.term)}`,
      {
        which,
        group_id: group.id,
        event: { organSystem: event.organSystem, term: event.term, type: event.type },
        available_group_ids: event.stats.map((s) => s.groupId),
      },
    );
  }
  return stat;
}

const STAT_FIELD_API_NAMES = { affected: 'numAffected', atRisk: 'numAtRisk' };

function validateCount(stat, field, which, groupId) {
  const value = stat[field];
  if (!Number.isInteger(value) || value < 0) {
    const apiField = STAT_FIELD_API_NAMES[field] || field;
    throw new ToolError('invalid_stat', `${apiField} for group ${groupId} is not a non-negative integer`, {
      which,
      group_id: groupId,
      field: apiField,
      value: value === undefined ? null : value,
    });
  }
  return value;
}

function validateAtRisk(stat, which, groupId) {
  const atRisk = validateCount(stat, 'atRisk', which, groupId);
  if (atRisk <= 0) {
    throw new ToolError('zero_at_risk', `atRisk for group ${groupId} is ${atRisk}; a 2x2 cell cannot be formed`, {
      which,
      group_id: groupId,
      at_risk: atRisk,
    });
  }
  return atRisk;
}

function validateAffected(stat, atRisk, which, groupId) {
  const affected = validateCount(stat, 'affected', which, groupId);
  if (affected > atRisk) {
    throw new ToolError(
      'affected_exceeds_at_risk',
      `affected (${affected}) > atRisk (${atRisk}) for group ${groupId}`,
      { which, group_id: groupId, affected, at_risk: atRisk },
    );
  }
  return affected;
}

/**
 * 纯函数提取：输入 normalizeStudy() 的输出 + 事件子串 + 两个组标识，输出 a/b/c/d。
 * 不做任何统计计算。所有失败都是 ToolError（CLI → exit 2）。
 */
export function computeExtraction(study, options) {
  const event = matchEvent(study.adverseEvents, options.eventQuery);
  const exposedGroup = matchGroup(study.groups, options.exposed, 'exposed');
  const controlGroup = matchGroup(study.groups, options.control, 'control');
  if (exposedGroup.id !== null && exposedGroup.id === controlGroup.id) {
    throw new ToolError('exposed_equals_control', 'exposed and control resolve to the same group', {
      group: { id: exposedGroup.id, title: exposedGroup.title },
    });
  }

  const exposedStat = statForGroup(event, exposedGroup, 'exposed');
  const controlStat = statForGroup(event, controlGroup, 'control');

  const exposedAtRisk = validateAtRisk(exposedStat, 'exposed', exposedGroup.id);
  const controlAtRisk = validateAtRisk(controlStat, 'control', controlGroup.id);
  const exposedAffected = validateAffected(exposedStat, exposedAtRisk, 'exposed', exposedGroup.id);
  const controlAffected = validateAffected(controlStat, controlAtRisk, 'control', controlGroup.id);

  return {
    a: exposedAffected,
    b: exposedAtRisk - exposedAffected,
    c: controlAffected,
    d: controlAtRisk - controlAffected,
    atRisk: { exposed: exposedAtRisk, control: controlAtRisk },
    matchedEvent: {
      type: event.type,
      term: event.term,
      organSystem: event.organSystem,
    },
    matchedGroups: {
      exposed: { id: exposedGroup.id, title: exposedGroup.title },
      control: { id: controlGroup.id, title: controlGroup.title },
    },
  };
}

/** 按 nct 去重（保序，保留首次出现）。 */
export function dedupeByNct(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (seen.has(item.nct)) continue;
    seen.add(item.nct);
    out.push(item);
  }
  return out;
}

/**
 * 通用分页收集器：loadPage({token,pageSize}) → {items,nextPageToken}。
 * 直到 --max 或 nextPageToken 耗尽；超过 MAX_PAGES 视为 page-token 链异常并失败。
 */
export async function runPagedSearch(options) {
  const max = options.max;
  const loadPage = options.loadPage;
  if (!Number.isSafeInteger(max) || max < 1) throw new Error('runPagedSearch(): max must be a positive safe integer');
  if (typeof loadPage !== 'function') throw new Error('runPagedSearch(): loadPage must be a function');

  const items = [];
  let token = null;
  let pages = 0;
  while (items.length < max) {
    if (pages >= MAX_PAGES) {
      throw new ToolError(
        'pagination_limit_exceeded',
        `stopped after ${MAX_PAGES} pages with ${items.length}/${max} items; the page-token chain may be looping`,
        { pages, collected: items.length, max },
      );
    }
    const pageSize = Math.min(max - items.length, PAGE_SIZE);
    const page = await loadPage({ token, pageSize });
    pages += 1;
    if (!page || !Array.isArray(page.items)) {
      throw new ToolError('api_schema_drift', 'page loader returned no items array', { page_index: pages });
    }
    for (const item of page.items) {
      if (items.length >= max) break;
      items.push(item);
    }
    const nextToken = typeof page.nextPageToken === 'string' && page.nextPageToken.length > 0
      ? page.nextPageToken
      : null;
    token = nextToken;
    if (token === null) break;
  }
  return { items, pages, truncated: token !== null, exhausted: token === null };
}

/* ====================================================================== *
 * 6. 实时检索（唯一会走网络的路径）
 * ====================================================================== */

async function searchCtgovLive(params) {
  const collected = await runPagedSearch({
    max: params.max,
    loadPage: async ({ token, pageSize }) => {
      const url = buildCtgovSearchUrl({
        query: params.query,
        status: params.status,
        pageSize,
        pageToken: token,
      });
      const fetched = await httpGetJson(url, { cacheKey: queryCacheKey(url), command: 'search-ctgov' });
      const parsed = normalizeCtgovSearchResponse(fetched.json);
      return { items: parsed.items, nextPageToken: parsed.nextPageToken };
    },
  });
  return dedupeByNct(collected.items).slice(0, params.max);
}

async function searchEpmcLive(params) {
  const pageSize = Math.min(params.max, EPMC_PAGE_SIZE_CAP);
  const url = buildEpmcSearchUrl({ query: params.query, pageSize });
  const fetched = await httpGetJson(url, { cacheKey: queryCacheKey(url), command: 'search-epmc' });
  const parsed = normalizeEpmcSearchResponse(fetched.json);
  return parsed.items.slice(0, params.max);
}

async function fetchCtgovStudy(nct, command) {
  const url = buildCtgovStudyUrl(nct);
  return httpGetJson(url, { cacheKey: nct, command });
}

/* ====================================================================== *
 * 7. CLI 命令实现
 * ====================================================================== */

async function runSearch(args) {
  const db = args.db === null || args.db === undefined ? null : String(args.db).trim().toLowerCase();
  if (db === null) {
    throw new ToolError('missing_value', '--db is required for search (ctgov|epmc)', { field: '--db' });
  }
  const query = requireNonEmptyString(args.query, '--query');
  const max = normalizeMaxInput(args.max, DEFAULT_MAX);

  if (db === 'ctgov') {
    const status = normalizeStatusInput(args.status);
    return searchCtgovLive({ query, status, max });
  }
  if (db === 'epmc') {
    if (args.status !== null && args.status !== undefined) {
      throw new ToolError('invalid_option', '--status is only supported for --db ctgov', { db: 'epmc' });
    }
    return searchEpmcLive({ query, max });
  }
  throw new ToolError('unsupported_db', `unsupported --db ${JSON.stringify(args.db)} for search (use ctgov or epmc)`, {
    db: toStrOrNull(args.db),
  });
}

async function runStudy(args) {
  const db = args.db === null || args.db === undefined ? null : String(args.db).trim().toLowerCase();
  if (db !== 'ctgov') {
    throw new ToolError('unsupported_db', 'study is only implemented for --db ctgov', { db: toStrOrNull(args.db) });
  }
  const nct = normalizeNctInput(args.id);
  const fetched = await fetchCtgovStudy(nct, 'study');
  const study = normalizeStudy(fetched.json);
  return { ...study, provenance: provenanceOf(fetched) };
}

async function runExtract(args) {
  const db = args.db === null || args.db === undefined ? null : String(args.db).trim().toLowerCase();
  if (db !== 'ctgov') {
    throw new ToolError('unsupported_db', 'extract is only implemented for --db ctgov', { db: toStrOrNull(args.db) });
  }
  const nct = normalizeNctInput(args.id);
  const eventQuery = requireNonEmptyString(args.event, '--event');
  const exposed = requireNonEmptyString(args.exposed, '--exposed');
  const control = requireNonEmptyString(args.control, '--control');

  const fetched = await fetchCtgovStudy(nct, 'extract');
  const study = normalizeStudy(fetched.json);
  const result = computeExtraction(study, { eventQuery, exposed, control });
  return { ...result, provenance: provenanceOf(fetched) };
}

async function runExtractOutcome(args) {
  const db = args.db === null || args.db === undefined ? null : String(args.db).trim().toLowerCase();
  if (db !== 'ctgov') throw new ToolError('unsupported_db', 'extract-outcome is only implemented for --db ctgov', { db: toStrOrNull(args.db) });
  const nct = normalizeNctInput(args.id);
  const fetched = await fetchCtgovStudy(nct, 'extract-outcome');
  return { ...extractOutcomeMeasures(fetched.json), provenance: provenanceOf(fetched) };
}

async function runExtractFlow(args) {
  const db = args.db === null || args.db === undefined ? null : String(args.db).trim().toLowerCase();
  if (db !== 'ctgov') throw new ToolError('unsupported_db', 'extract-flow is only implemented for --db ctgov', { db: toStrOrNull(args.db) });
  const nct = normalizeNctInput(args.id);
  const fetched = await fetchCtgovStudy(nct, 'extract-flow');
  return { ...extractParticipantFlow(fetched.json), provenance: provenanceOf(fetched) };
}

async function runCommand(args) {
  if (args.command === 'search') return runSearch(args);
  if (args.command === 'study') return runStudy(args);
  if (args.command === 'extract') return runExtract(args);
  if (args.command === 'extract-outcome') return runExtractOutcome(args);
  if (args.command === 'extract-flow') return runExtractFlow(args);
  throw new ToolError('unknown_command', `unknown command ${JSON.stringify(args.command)}`, {
    command: toStrOrNull(args.command),
  });
}

/* ====================================================================== *
 * 8. 自检（完全离线，只读 fixtures/）
 * ====================================================================== */

function check(checks, label, pass, detail) {
  checks.push({
    label,
    pass: !!pass,
    detail: detail === undefined ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)),
  });
}

function catchError(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

/** 离线 guard：自检期间任何 fetch 调用都会被计数并拒绝。 */
function installOfflineGuard() {
  const realFetch = globalThis.fetch;
  const state = {
    calls: 0,
    restore() {
      globalThis.fetch = realFetch;
    },
  };
  try {
    globalThis.fetch = function offlineGuardFetch() {
      state.calls += 1;
      return Promise.reject(new Error('TOOL-0002 selftest is offline; network access attempted'));
    };
  } catch {
    // 如果运行环境不让改写全局 fetch，guard 退化为“不计数”；自检本身仍然不发起网络请求。
  }
  return state;
}

function fixtureStudy() {
  return normalizeStudy(loadFixture('ctgov-study-sample.json'));
}

/** 从 fixture 复制一份再改，用于负向边界用例。 */
function mutateFixture(mutator) {
  const raw = JSON.parse(JSON.stringify(loadFixture('ctgov-study-sample.json')));
  mutator(raw);
  return normalizeStudy(raw);
}

function seriousEvent(raw) {
  return raw.resultsSection.adverseEventsModule.seriousEvents[0];
}

function selftestCases() {
  const cases = [];

  /* ------------------------------------------------------------------ *
   * Case 1 — CT.gov search 归一化（fixture 第 1 页）
   * ----------------------------------------------------------------
   * fixture: 2 条研究 + nextPageToken="TOKEN-P2"。
   * 归一化字段：nct/title/status/enrollment/hasResults。
   * 缺 studies[] → api_schema_drift（不静默返回空数组）。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'CT.gov search normalization: 2 studies from fixture page 1',
    known_answer: true,
    derivation:
      'ctgov-search-page1.json has studies[0]=NCT00000001/COMPLETED/120/hasResults=true and ' +
      'studies[1]=NCT00000002/RECRUITING/40/hasResults=false, nextPageToken="TOKEN-P2"; ' +
      'missing studies[] must raise api_schema_drift instead of returning [].',
    run() {
      const checks = [];
      const parsed = normalizeCtgovSearchResponse(loadFixture('ctgov-search-page1.json'));
      check(checks, 'items length = 2', parsed.items.length === 2, parsed.items.length);
      const first = parsed.items[0];
      check(
        checks,
        'item0 = {NCT00000001, COMPLETED, 120, hasResults=true}',
        first.nct === 'NCT00000001' &&
          first.title === 'Nicotine Lozenge Versus Placebo for Gastric Symptoms' &&
          first.status === 'COMPLETED' &&
          first.enrollment === 120 &&
          first.hasResults === true,
        first,
      );
      const second = parsed.items[1];
      check(
        checks,
        'item1 = {NCT00000002, RECRUITING, 40, hasResults=false}',
        second.nct === 'NCT00000002' &&
          second.status === 'RECRUITING' &&
          second.enrollment === 40 &&
          second.hasResults === false,
        second,
      );
      check(checks, 'nextPageToken = TOKEN-P2', parsed.nextPageToken === 'TOKEN-P2', parsed.nextPageToken);
      const drift = catchError(() => normalizeCtgovSearchResponse({}));
      check(
        checks,
        'missing studies[] raises api_schema_drift',
        drift instanceof ToolError && drift.code === 'api_schema_drift',
        drift && drift.code,
      );
      const nctDrift = catchError(() =>
        normalizeCtgovSearchResponse({ studies: [{ protocolSection: { identificationModule: {} } }] }),
      );
      check(
        checks,
        'study without nctId raises api_schema_drift',
        nctDrift instanceof ToolError && nctDrift.code === 'api_schema_drift',
        nctDrift && nctDrift.code,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 2 — CT.gov 分页：token 链 / --max 截断 / NCT 去重
   * ----------------------------------------------------------------
   * page1: [NCT…001, NCT…002] + TOKEN-P2；page2: [NCT…003, NCT…002 重复]，无 token。
   * max=10 → 2 页、原始 4 条、去重后 3 条，token 链 [null,"TOKEN-P2"]。
   * max=2  → 只抓 1 页、2 条、truncated=true（第 2 页不再请求）。
   * 空页 → 0 条、1 页、exhausted=true。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'CT.gov pagination: token chain, --max stop, duplicate NCT collapse',
    known_answer: true,
    derivation:
      'page1 has 2 items + TOKEN-P2; page2 has 2 items (NCT00000002 repeated) and no token. ' +
      'max=10 -> 2 pages, 4 raw items, dedupe -> [001,002,003]; max=2 -> 1 page only; ' +
      'empty page -> 0 items, 1 page, exhausted=true.',
    async run() {
      const checks = [];
      const page1 = normalizeCtgovSearchResponse(loadFixture('ctgov-search-page1.json'));
      const page2 = normalizeCtgovSearchResponse(loadFixture('ctgov-search-page2.json'));
      const makeLoader = () => {
        const calls = [];
        const pages = new Map([
          [null, page1],
          ['TOKEN-P2', page2],
        ]);
        return {
          calls,
          loadPage: async ({ token, pageSize }) => {
            calls.push({ token, pageSize });
            const page = pages.get(token);
            if (!page) throw new Error(`unexpected page token: ${token}`);
            return { items: page.items, nextPageToken: page.nextPageToken };
          },
        };
      };

      const full = makeLoader();
      const fullResult = await runPagedSearch({ max: 10, loadPage: full.loadPage });
      check(checks, 'max=10: 2 pages fetched', fullResult.pages === 2, fullResult.pages);
      check(checks, 'max=10: 4 raw items before dedupe', fullResult.items.length === 4, fullResult.items.length);
      check(
        checks,
        'token chain = [null, TOKEN-P2]',
        full.calls.length === 2 && full.calls[0].token === null && full.calls[1].token === 'TOKEN-P2',
        full.calls,
      );
      const deduped = dedupeByNct(fullResult.items);
      check(
        checks,
        'dedupe -> [NCT00000001, NCT00000002, NCT00000003]',
        deduped.length === 3 &&
          deduped.map((item) => item.nct).join(',') === 'NCT00000001,NCT00000002,NCT00000003',
        deduped.map((item) => item.nct),
      );

      const capped = makeLoader();
      const cappedResult = await runPagedSearch({ max: 2, loadPage: capped.loadPage });
      check(
        checks,
        'max=2: stops after 1 page (no second request)',
        cappedResult.pages === 1 && capped.calls.length === 1,
        { pages: cappedResult.pages, calls: capped.calls.length },
      );
      check(
        checks,
        'max=2: 2 items with truncated=true',
        cappedResult.items.length === 2 && cappedResult.truncated === true,
        { items: cappedResult.items.length, truncated: cappedResult.truncated },
      );

      const empty = await runPagedSearch({ max: 5, loadPage: async () => ({ items: [], nextPageToken: null }) });
      check(
        checks,
        'empty page -> 0 items / 1 page / exhausted',
        empty.items.length === 0 && empty.pages === 1 && empty.exhausted === true,
        { items: empty.items.length, pages: empty.pages, exhausted: empty.exhausted },
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 3 — CT.gov study 归一化（fixture 全字段手算对照）
   * ----------------------------------------------------------------
   * 2 个 eventGroup；seriousEvents 2 条（term 分别取 subTitle / description 回退）；
   * otherEvents 2 条（第 2 条只有 term，测 term 回退）；1 个 outcomeMeasure，
   * classes[].categories[].measurements[] 展平为 4 条。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'CT.gov study normalization: groups, 4 adverse events, outcome measurements',
    known_answer: true,
    derivation:
      'ctgov-study-sample.json: groups EG000/EG001; serious events "Nausea" (subTitle) and ' +
      '"Gastric ulcer" (description fallback); other events "Headache" (subTitle) and ' +
      '"Headache (tension-type)" (term fallback); stats EG000=3/60, EG001=0/60 for Nausea; ' +
      'outcome OM0001 has 1 class x 2 categories x 2 measurements = 4 measurements, ' +
      'first = {classTitle:"Measure Type: BINARY", categoryTitle:"Gastric pain present", groupId:"OG000", value:"18"}.',
    run() {
      const checks = [];
      const study = fixtureStudy();
      check(checks, 'nct = NCT00000001', study.nct === 'NCT00000001', study.nct);
      check(
        checks,
        'title = "Nicotine Lozenge Versus Placebo for Gastric Symptoms"',
        study.title === 'Nicotine Lozenge Versus Placebo for Gastric Symptoms',
        study.title,
      );
      check(checks, 'enrollment = 120', study.enrollment === 120, study.enrollment);
      check(
        checks,
        'groups = [{EG000,Nicotine lozenge},{EG001,Placebo lozenge}]',
        study.groups.length === 2 &&
          study.groups[0].id === 'EG000' &&
          study.groups[0].title === 'Nicotine lozenge' &&
          study.groups[1].id === 'EG001' &&
          study.groups[1].title === 'Placebo lozenge',
        study.groups,
      );
      check(
        checks,
        'adverseEvents: 4 events, types [serious,serious,other,other]',
        study.adverseEvents.length === 4 &&
          study.adverseEvents.map((event) => event.type).join(',') === 'serious,serious,other,other',
        study.adverseEvents.map((event) => event.type),
      );
      check(
        checks,
        'event terms = [Nausea, Gastric ulcer, Headache, Headache (tension-type)]',
        study.adverseEvents.map((event) => event.term).join('|') ===
          'Nausea|Gastric ulcer|Headache|Headache (tension-type)',
        study.adverseEvents.map((event) => event.term),
      );
      check(
        checks,
        'first event organSystem = Gastrointestinal disorders',
        study.adverseEvents[0].organSystem === 'Gastrointestinal disorders',
        study.adverseEvents[0].organSystem,
      );
      check(
        checks,
        'Nausea stats = [{EG000,3,60},{EG001,0,60}]',
        canonicalJson(study.adverseEvents[0].stats) ===
          canonicalJson([
            { groupId: 'EG000', affected: 3, atRisk: 60 },
            { groupId: 'EG001', affected: 0, atRisk: 60 },
          ]),
        study.adverseEvents[0].stats,
      );
      check(checks, 'outcomes length = 1', study.outcomes.length === 1, study.outcomes.length);
      const outcome = study.outcomes[0];
      check(
        checks,
        'outcome title/units = gastric pain / Participants',
        outcome.title === 'Participants with gastric pain at 12 weeks' && outcome.units === 'Participants',
        { title: outcome.title, units: outcome.units },
      );
      check(
        checks,
        'outcome groups = 2 (OG000/OG001)',
        outcome.groups.length === 2 && outcome.groups[0].id === 'OG000' && outcome.groups[1].id === 'OG001',
        outcome.groups,
      );
      check(checks, 'outcome measurements = 4', outcome.measurements.length === 4, outcome.measurements.length);
      check(
        checks,
        'measurement[0] = {classTitle,categoryTitle,OG000,"18"}',
        canonicalJson(outcome.measurements[0]) ===
          canonicalJson({
            classTitle: 'Measure Type: BINARY',
            categoryTitle: 'Gastric pain present',
            groupId: 'OG000',
            value: '18',
            spread: null,
            lowerLimit: null,
            upperLimit: null,
          }),
        outcome.measurements[0],
      );
      check(
        checks,
        'two normalizations serialize byte-identically',
        canonicalJson(fixtureStudy()) === canonicalJson(study),
        null,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 4 — extract 已知答案：Nausea / Gastric ulcer / tension-type
   * ----------------------------------------------------------------
   * Nausea: EG000 3/60 vs EG001 0/60 → a=3,b=57,c=0,d=60。
   * 组可用 id（小写）或 title（大写）匹配，结果必须一致。
   * Gastric ulcer: 1/60 vs 0/60 → a=1,b=59,c=0,d=60。
   * tension: 5/60 vs 4/60 → a=5,b=55,c=4,d=56。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'extract known answers: a/b/c/d for three events + id/title group mapping',
    known_answer: true,
    derivation:
      'Nausea EG000 3/60 vs EG001 0/60 -> {a:3,b:57,c:0,d:60}; ' +
      'Gastric ulcer 1/60 vs 0/60 -> {a:1,b:59,c:0,d:60}; ' +
      'tension-type 5/60 vs 4/60 -> {a:5,b:55,c:4,d:56}; ' +
      'mapping by lowercase id vs uppercase title must agree.',
    run() {
      const checks = [];
      const study = fixtureStudy();

      const byId = computeExtraction(study, { eventQuery: 'nausea', exposed: 'eg000', control: 'eg001' });
      check(
        checks,
        'Nausea by id: {a:3,b:57,c:0,d:60}',
        byId.a === 3 && byId.b === 57 && byId.c === 0 && byId.d === 60,
        { a: byId.a, b: byId.b, c: byId.c, d: byId.d },
      );
      check(
        checks,
        'Nausea atRisk = {exposed:60, control:60}',
        byId.atRisk.exposed === 60 && byId.atRisk.control === 60,
        byId.atRisk,
      );
      check(
        checks,
        'matchedEvent = serious/Nausea/Gastrointestinal disorders',
        byId.matchedEvent.type === 'serious' &&
          byId.matchedEvent.term === 'Nausea' &&
          byId.matchedEvent.organSystem === 'Gastrointestinal disorders',
        byId.matchedEvent,
      );

      const byTitle = computeExtraction(study, {
        eventQuery: 'NAUSEA',
        exposed: 'NICOTINE LOZENGE',
        control: 'placebo lozenge',
      });
      check(
        checks,
        'uppercase title mapping gives identical counts and group ids',
        canonicalJson({ a: byTitle.a, b: byTitle.b, c: byTitle.c, d: byTitle.d }) ===
          canonicalJson({ a: 3, b: 57, c: 0, d: 60 }) &&
          byTitle.matchedGroups.exposed.id === 'EG000' &&
          byTitle.matchedGroups.control.id === 'EG001',
        byTitle.matchedGroups,
      );

      const ulcer = computeExtraction(study, { eventQuery: 'gastric', exposed: 'EG000', control: 'EG001' });
      check(
        checks,
        'Gastric ulcer: {a:1,b:59,c:0,d:60}, term from description fallback',
        ulcer.a === 1 && ulcer.b === 59 && ulcer.c === 0 && ulcer.d === 60 &&
          ulcer.matchedEvent.term === 'Gastric ulcer',
        { counts: { a: ulcer.a, b: ulcer.b, c: ulcer.c, d: ulcer.d }, term: ulcer.matchedEvent.term },
      );

      const tension = computeExtraction(study, { eventQuery: 'tension', exposed: 'EG000', control: 'EG001' });
      check(
        checks,
        'tension-type: {a:5,b:55,c:4,d:56}',
        tension.a === 5 && tension.b === 55 && tension.c === 4 && tension.d === 56,
        { a: tension.a, b: tension.b, c: tension.c, d: tension.d },
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 5 — 事件匹配失败：多命中 / 零命中 / 空查询 / 大小写
   * ----------------------------------------------------------------
   * "headache" 同时命中 "Headache" 与 "Headache (tension-type)" → event_ambiguity，
   * candidates 顺序 = 文档顺序（serious 在前，other 在后）。
   * "zzz" → event_not_found；"" / "   " → missing_value（--event 空）。
   * "HEADACHE (TENSION" 只命中后者 → 唯一。子串匹配不区分大小写。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'event matching: ambiguity lists candidates, empty query and no-hit fail',
    known_answer: true,
    derivation:
      'substring "headache" matches 2 events -> event_ambiguity with 2 candidates (document order); ' +
      '"zzz" -> event_not_found with candidates []; "  " -> missing_value; ' +
      '"HEADACHE (TENSION" -> unique match.',
    run() {
      const checks = [];
      const study = fixtureStudy();

      const ambiguous = catchError(() => matchEvent(study.adverseEvents, 'headache'));
      check(
        checks,
        '"headache" -> event_ambiguity',
        ambiguous instanceof ToolError && ambiguous.code === 'event_ambiguity',
        ambiguous && ambiguous.code,
      );
      check(
        checks,
        'ambiguity candidates = [Headache, Headache (tension-type)]',
        ambiguous &&
          Array.isArray(ambiguous.details.candidates) &&
          ambiguous.details.candidates.length === 2 &&
          ambiguous.details.candidates[0].term === 'Headache' &&
          ambiguous.details.candidates[1].term === 'Headache (tension-type)',
        ambiguous && ambiguous.details && ambiguous.details.candidates,
      );

      const missing = catchError(() => matchEvent(study.adverseEvents, 'zzz'));
      check(
        checks,
        '"zzz" -> event_not_found with empty candidates',
        missing instanceof ToolError &&
          missing.code === 'event_not_found' &&
          Array.isArray(missing.details.candidates) &&
          missing.details.candidates.length === 0,
        missing && missing.code,
      );

      const empty = catchError(() => matchEvent(study.adverseEvents, '   '));
      check(
        checks,
        'blank query -> missing_value (never "match everything")',
        empty instanceof ToolError && empty.code === 'missing_value',
        empty && empty.code,
      );

      const unique = computeExtraction(study, {
        eventQuery: 'HEADACHE (TENSION',
        exposed: 'EG000',
        control: 'EG001',
      });
      check(
        checks,
        '"HEADACHE (TENSION" -> unique match, {a:5,b:55,c:4,d:56}',
        unique.matchedEvent.term === 'Headache (tension-type)' &&
          unique.a === 5 && unique.b === 55 && unique.c === 4 && unique.d === 56,
        { term: unique.matchedEvent.term, a: unique.a, b: unique.b, c: unique.c, d: unique.d },
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 6 — 组映射失败：找不到 / 只做精确匹配 / 同组 / title 歧义
   * ----------------------------------------------------------------
   * "EG999" -> group_not_found（available 含 2 个组）；
   * "lozenge" 只是子串，不是精确 id/title -> group_not_found；
   * exposed 与 control 同为 EG000 -> exposed_equals_control；
   * 两个组 title 都是 "shared"（大小写不同）-> group_ambiguity。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'group mapping: exact-only, not-found, same-group and title ambiguity failures',
    known_answer: true,
    derivation:
      'matchGroup by id or title exact/case-insensitive; "EG999" -> group_not_found with available; ' +
      '"lozenge" (substring) -> group_not_found; exposed=control=EG000 -> exposed_equals_control; ' +
      'two groups titled shared/SHARED -> group_ambiguity.',
    run() {
      const checks = [];
      const study = fixtureStudy();

      const notFound = catchError(() =>
        computeExtraction(study, { eventQuery: 'nausea', exposed: 'EG999', control: 'EG001' }),
      );
      check(
        checks,
        'unknown exposed group -> group_not_found',
        notFound instanceof ToolError && notFound.code === 'group_not_found',
        notFound && notFound.code,
      );
      check(
        checks,
        'group_not_found lists both available groups',
        notFound &&
          Array.isArray(notFound.details.available) &&
          notFound.details.available.length === 2,
        notFound && notFound.details && notFound.details.available,
      );

      const substring = catchError(() =>
        computeExtraction(study, { eventQuery: 'nausea', exposed: 'lozenge', control: 'EG001' }),
      );
      check(
        checks,
        'partial title "lozenge" is NOT a match -> group_not_found',
        substring instanceof ToolError && substring.code === 'group_not_found',
        substring && substring.code,
      );

      const same = catchError(() =>
        computeExtraction(study, { eventQuery: 'nausea', exposed: 'EG000', control: 'eg000' }),
      );
      check(
        checks,
        'exposed == control (id/title equivalent) -> exposed_equals_control',
        same instanceof ToolError && same.code === 'exposed_equals_control',
        same && same.code,
      );

      const ambiguousGroup = catchError(() =>
        matchGroup(
          [
            { id: 'GA', title: 'Shared arm' },
            { id: 'GB', title: 'SHARED ARM' },
          ],
          'shared arm',
          'exposed',
        ),
      );
      check(
        checks,
        'two exact title hits -> group_ambiguity',
        ambiguousGroup instanceof ToolError && ambiguousGroup.code === 'group_ambiguity',
        ambiguousGroup && ambiguousGroup.code,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 7 — 计数守卫：atRisk 边界 / affected>atRisk / 非法值 / 缺 stats
   * ----------------------------------------------------------------
   * 对 Nausea 的 stats 做单点改动，逐条断言失败码与细节：
   *   EG001 atRisk=0 → zero_at_risk(control)；EG000 atRisk=0 → zero_at_risk(exposed)；
   *   EG000 affected=61 > 60 → affected_exceeds_at_risk(exposed,61,60)；
   *   numAffected="3" → invalid_stat(field=numAffected)；
   *   numAtRisk=null → invalid_stat(field=atRisk)；
   *   numAffected=-1 → invalid_stat；
   *   删掉 EG001 stats → group_missing_from_event_stats(control)。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'count guards: zero atRisk, affected>atRisk, invalid values, missing stats',
    known_answer: true,
    derivation:
      'mutating Nausea stats one field at a time must yield exactly: zero_at_risk for atRisk=0 ' +
      '(control and exposed), affected_exceeds_at_risk for 61>60, invalid_stat for string/-1 ' +
      'numAffected and null numAtRisk, group_missing_from_event_stats when EG001 stats are deleted.',
    run() {
      const checks = [];

      const zeroControl = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats[1].numAtRisk = 0;
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'control atRisk=0 -> zero_at_risk(control)',
        zeroControl instanceof ToolError &&
          zeroControl.code === 'zero_at_risk' &&
          zeroControl.details.which === 'control',
        zeroControl && zeroControl.code,
      );

      const zeroExposed = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats[0].numAtRisk = 0;
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'exposed atRisk=0 -> zero_at_risk(exposed)',
        zeroExposed instanceof ToolError &&
          zeroExposed.code === 'zero_at_risk' &&
          zeroExposed.details.which === 'exposed',
        zeroExposed && zeroExposed.code,
      );

      const exceeds = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats[0].numAffected = 61;
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'affected 61 > atRisk 60 -> affected_exceeds_at_risk',
        exceeds instanceof ToolError &&
          exceeds.code === 'affected_exceeds_at_risk' &&
          exceeds.details.which === 'exposed' &&
          exceeds.details.affected === 61 &&
          exceeds.details.at_risk === 60,
        exceeds && exceeds.details,
      );

      const stringAffected = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats[0].numAffected = '3';
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'string numAffected -> invalid_stat(field=numAffected)',
        stringAffected instanceof ToolError &&
          stringAffected.code === 'invalid_stat' &&
          stringAffected.details.field === 'numAffected',
        stringAffected && stringAffected.details,
      );
      // 边界：CT.gov 字段名与归一化键名不同，错误里保留 API 字段名便于溯源

      const nullAtRisk = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats[1].numAtRisk = null;
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'null numAtRisk -> invalid_stat(field=numAtRisk)',
        nullAtRisk instanceof ToolError &&
          nullAtRisk.code === 'invalid_stat' &&
          nullAtRisk.details.field === 'numAtRisk',
        nullAtRisk && nullAtRisk.details,
      );

      const negative = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats[0].numAffected = -1;
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'negative numAffected -> invalid_stat',
        negative instanceof ToolError && negative.code === 'invalid_stat',
        negative && negative.code,
      );

      const missingStats = catchError(() =>
        computeExtraction(
          mutateFixture((raw) => {
            seriousEvent(raw).stats = seriousEvent(raw).stats.filter((stat) => stat.groupId !== 'EG001');
          }),
          { eventQuery: 'nausea', exposed: 'EG000', control: 'EG001' },
        ),
      );
      check(
        checks,
        'missing EG001 stats -> group_missing_from_event_stats(control)',
        missingStats instanceof ToolError &&
          missingStats.code === 'group_missing_from_event_stats' &&
          missingStats.details.which === 'control',
        missingStats && missingStats.code,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 8 — 无 resultsSection → no_results_section
   * ----------------------------------------------------------------
   * fixture 只有 protocolSection、hasResults=false。
   * normalizeStudy 必须抛 no_results_section；errorPayload 的稳定 JSON 里
   * "error" 字段必须逐字为 "no_results_section"（CLI 据此 exit 2）。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'study without resultsSection -> no_results_section (exit-2 contract)',
    known_answer: true,
    derivation:
      'ctgov-study-no-results.json has hasResults=false and no resultsSection; ' +
      'normalizeStudy must raise ToolError code no_results_section and errorPayload ' +
      'must serialize with "error":"no_results_section".',
    run() {
      const checks = [];
      const err = catchError(() => normalizeStudy(loadFixture('ctgov-study-no-results.json')));
      check(
        checks,
        'normalizeStudy raises no_results_section',
        err instanceof ToolError && err.code === 'no_results_section',
        err && err.code,
      );
      const payload = err instanceof ToolError ? errorPayload(err) : {};
      const text = canonicalJson(payload);
      check(
        checks,
        'error payload contains "error":"no_results_section"',
        text.includes('"error":"no_results_section"'),
        text,
      );
      check(
        checks,
        'error payload keeps nct for audit',
        payload.nct === 'NCT00000009',
        payload.nct,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 9 — Europe PMC 归一化（已知答案）
   * ----------------------------------------------------------------
   * 3 条：PMC 记录（pmid+pmcid+doi+OA）、MEDLINE 无 pmcid 且 isOpenAccess=N、
   * 仅 PMC 记录（无 pmid/doi）。pubYear 字符串 -> 整数年份。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'Europe PMC normalization: pmid/pmcid/doi/year/isOpenAccess',
    known_answer: true,
    derivation:
      'epmc-sample.json: record0 = pmid 12345678 / PMC1234567 / 10.1000/abc / 2021 / OA=Y; ' +
      'record1 = pmid 23456789 / no pmcid / 2019 / OA=N; record2 = no pmid / PMC7654321 / no doi / 2020 / OA=Y. ' +
      'isOpenAccess Y/N mapped to true/false; pubYear string mapped to integer.',
    run() {
      const checks = [];
      const parsed = normalizeEpmcSearchResponse(loadFixture('epmc-sample.json'));
      check(checks, 'items length = 3', parsed.items.length === 3, parsed.items.length);
      check(checks, 'hitCount = 3', parsed.hitCount === 3, parsed.hitCount);

      const first = parsed.items[0];
      check(
        checks,
        'record0 = {12345678, PMC1234567, 10.1000/abc, 2021, true}',
        canonicalJson(first) ===
          canonicalJson({
            pmid: '12345678',
            pmcid: 'PMC1234567',
            doi: '10.1000/abc',
            title: 'Nicotine lozenge and gastric symptoms: a randomized trial',
            year: 2021,
            isOpenAccess: true,
          }),
        first,
      );
      check(
        checks,
        'record1: no pmcid, year 2019, OA=false',
        parsed.items[1].pmcid === null &&
          parsed.items[1].year === 2019 &&
          parsed.items[1].isOpenAccess === false,
        parsed.items[1],
      );
      check(
        checks,
        'record2: no pmid/doi, pmcid PMC7654321, year 2020, OA=true',
        parsed.items[2].pmid === null &&
          parsed.items[2].doi === null &&
          parsed.items[2].pmcid === 'PMC7654321' &&
          parsed.items[2].year === 2020 &&
          parsed.items[2].isOpenAccess === true,
        parsed.items[2],
      );
      const drift = catchError(() => normalizeEpmcSearchResponse({ resultList: {} }));
      check(
        checks,
        'missing resultList.result[] -> api_schema_drift',
        drift instanceof ToolError && drift.code === 'api_schema_drift',
        drift && drift.code,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 10 — URL 构造、allow-list 与 CLI 输入校验
   * ----------------------------------------------------------------
   * CT.gov search 参数：query.term/filter.overallStatus/pageSize/fields[/pageToken]；
   * study path = /api/v2/studies/NCT…，fields 包含 ResultsSection；
   * EPMC 参数 query/format/pageSize；http:// 与非 allow-list host → unsafe_url；
   * NCT 必须 NCT+8 位；--max 正整数；--status 转枚举。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'URL builders, https allow-list, and CLI input validation',
    derivation:
      'buildCtgovSearchUrl must emit query.term/filter.overallStatus/pageSize/fields and ' +
      'pageToken only when present; buildCtgovStudyUrl must target /api/v2/studies/<NCT>; ' +
      'buildEpmcSearchUrl must emit query/format/pageSize; http:// and evil hosts must be ' +
      'unsafe_url; normalizeNctInput/normalizeMaxInput/normalizeStatusInput must reject bad input.',
    run() {
      const checks = [];

      const searchUrl = buildCtgovSearchUrl({
        query: 'nicotine lozenge',
        status: 'COMPLETED',
        pageSize: 25,
        pageToken: 'A B',
      });
      const search = new URL(searchUrl);
      check(
        checks,
        'CT.gov search host/path = clinicaltrials.gov/api/v2/studies',
        search.hostname === 'clinicaltrials.gov' && search.pathname === '/api/v2/studies',
        searchUrl,
      );
      check(
        checks,
        'search params = query.term/filter.overallStatus/pageSize/fields/pageToken',
        search.searchParams.get('query.term') === 'nicotine lozenge' &&
          search.searchParams.get('filter.overallStatus') === 'COMPLETED' &&
          search.searchParams.get('pageSize') === '25' &&
          search.searchParams.get('fields') === CTGOV_SEARCH_FIELDS &&
          search.searchParams.get('pageToken') === 'A B',
        Object.fromEntries(search.searchParams),
      );
      const noToken = new URL(buildCtgovSearchUrl({ query: 'x', status: null, pageSize: 1, pageToken: null }));
      check(
        checks,
        'no status/token -> those params absent',
        !noToken.searchParams.has('filter.overallStatus') && !noToken.searchParams.has('pageToken'),
        Object.fromEntries(noToken.searchParams),
      );

      const studyUrl = new URL(buildCtgovStudyUrl('nct00000001'));
      check(
        checks,
        'study URL = /api/v2/studies/NCT00000001 with ResultsSection field',
        studyUrl.pathname === '/api/v2/studies/NCT00000001' &&
          studyUrl.searchParams.get('fields') === CTGOV_STUDY_FIELDS,
        studyUrl.toString(),
      );

      const epmc = new URL(buildEpmcSearchUrl({ query: 'nicotine', pageSize: 50 }));
      check(
        checks,
        'EPMC URL = ebi.ac.uk search with query/format=json/pageSize',
        epmc.hostname === 'www.ebi.ac.uk' &&
          epmc.pathname === '/europepmc/webservices/rest/search' &&
          epmc.searchParams.get('query') === 'nicotine' &&
          epmc.searchParams.get('format') === 'json' &&
          epmc.searchParams.get('pageSize') === '50',
        epmc.toString(),
      );

      const httpErr = catchError(() => assertSafeUrl('http://clinicaltrials.gov/api/v2/studies'));
      check(
        checks,
        'http:// rejected -> unsafe_url',
        httpErr instanceof ToolError && httpErr.code === 'unsafe_url',
        httpErr && httpErr.code,
      );
      const evilErr = catchError(() => assertSafeUrl('https://evil.example/api'));
      check(
        checks,
        'non allow-listed host rejected -> unsafe_url',
        evilErr instanceof ToolError && evilErr.code === 'unsafe_url',
        evilErr && evilErr.code,
      );
      const allowed = catchError(() => assertSafeUrl('https://clinicaltrials.gov/api/v2/studies'));
      check(checks, 'allow-listed https URL accepted', allowed === null, allowed && allowed.code);

      check(
        checks,
        'NCT id: lowercase normalized, malformed rejected',
        normalizeNctInput('nct00000001') === 'NCT00000001' &&
          ['NCT123', 'NCT000000001', '00000000', 'NCT0000000A'].every(
            (bad) => catchError(() => normalizeNctInput(bad)) instanceof ToolError,
          ),
        null,
      );
      check(
        checks,
        '--max: default 50, "25" -> 25, 0/abc/1.5 rejected',
        normalizeMaxInput(null, 50) === 50 &&
          normalizeMaxInput('25', 50) === 25 &&
          ['0', 'abc', '1.5', '-1', '10001'].every(
            (bad) => catchError(() => normalizeMaxInput(bad, 50)) instanceof ToolError,
          ),
        null,
      );
      check(
        checks,
        '--status: completed -> COMPLETED, ACTIVE-NOT-RECRUITING -> ACTIVE_NOT_RECRUITING, BOGUS rejected',
        normalizeStatusInput('completed') === 'COMPLETED' &&
          normalizeStatusInput('ACTIVE-NOT-RECRUITING') === 'ACTIVE_NOT_RECRUITING' &&
          catchError(() => normalizeStatusInput('BOGUS')) instanceof ToolError,
        null,
      );
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 11 — 确定性序列化
   * ----------------------------------------------------------------
   * canonicalJson 递归排序键、数组保序、浮点走最短往返表示（0.1+0.2 精确打印
   * 0.30000000000000004、1e21 -> "1e+21"、1e-7 -> "1e-7"），拒绝 NaN/Infinity/undefined。
   * 同一 fixture 两次归一化的 canonical JSON 逐字节相同。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'canonical JSON: recursive key sort, float passthrough, special values rejected',
    derivation:
      'canonicalJson({b:...,a:...}) sorts keys; arrays keep order; numbers use ECMA-262 ' +
      'Number::toString (0.30000000000000004, 1e-7, 1e+21); NaN/Infinity/undefined throw; ' +
      'two runs over the same fixture are byte-identical.',
    run() {
      const checks = [];
      check(
        checks,
        'nested keys sorted, array order preserved',
        canonicalJson({ b: [1, { d: 4, c: 3 }], a: 2 }) === '{"a":2,"b":[1,{"c":3,"d":4}]}',
        canonicalJson({ b: [1, { d: 4, c: 3 }], a: 2 }),
      );
      check(
        checks,
        '0.1+0.2 prints 0.30000000000000004 (no truncation)',
        canonicalJson(0.1 + 0.2) === '0.30000000000000004',
        canonicalJson(0.1 + 0.2),
      );
      check(
        checks,
        '1e-7 / 1e21 keep IEEE shortest-round-trip form',
        canonicalJson({ a: 1e-7, z: 1e21 }) === '{"a":1e-7,"z":1e+21}',
        canonicalJson({ a: 1e-7, z: 1e21 }),
      );
      check(
        checks,
        'NaN/Infinity/undefined rejected',
        [Number.NaN, Number.POSITIVE_INFINITY, undefined].every(
          (value) => catchError(() => canonicalJson({ value })) !== null,
        ),
        null,
      );
      check(
        checks,
        'fixture normalization serializes identically across two runs',
        canonicalJson(fixtureStudy()) === canonicalJson(fixtureStudy()),
        null,
      );
      return checks;
    },
  });

  return cases;
}

/** 运行离线自检；返回 { ok, lines }，不直接退出（CLI 负责退出码）。 */
export async function runSelftest() {
  const guard = installOfflineGuard();
  const lines = [`${TOOL_ID} selftest v${TOOL_VERSION}`, ''];
  let failedCases = 0;
  let crashedCases = 0;
  let totalChecks = 0;
  let passedChecks = 0;
  let knownAnswerCases = 0;
  let knownAnswerPassed = 0;

  try {
    const cases = selftestCases();
    for (let index = 0; index < cases.length; index++) {
      const testCase = cases[index];
      let checks = [];
      let crash = null;
      try {
        checks = await testCase.run();
      } catch (err) {
        crash = err;
        crashedCases += 1;
      }
      const casePass = crash === null && Array.isArray(checks) && checks.every((x) => x.pass);
      if (!casePass) failedCases += 1;
      if (testCase.known_answer === true) {
        knownAnswerCases += 1;
        if (casePass) knownAnswerPassed += 1;
      }
      lines.push(`[Case ${index + 1}] ${testCase.name}`);
      lines.push(`  derivation: ${testCase.derivation}`);
      if (crash) {
        lines.push(`  FAIL  case crashed: ${(crash && crash.message) || crash}`);
      } else {
        for (const item of checks) {
          totalChecks += 1;
          if (item.pass) passedChecks += 1;
          lines.push(`  ${item.pass ? 'PASS' : 'FAIL'}  ${item.label}${item.detail ? ' — ' + item.detail : ''}`);
        }
      }
      lines.push(`  => case ${casePass ? 'PASS' : 'FAIL'}`);
      lines.push('');
    }

    const offlinePass = guard.calls === 0;
    totalChecks += 1;
    if (offlinePass) passedChecks += 1;
    lines.push('[Global] --selftest must not use the network');
    lines.push(`  ${offlinePass ? 'PASS' : 'FAIL'}  fetch calls during selftest = ${guard.calls}`);
    lines.push(`Summary: cases ${cases.length - failedCases}/${cases.length} PASS; ` +
      `checks ${passedChecks}/${totalChecks} PASS; known-answer cases ${knownAnswerPassed}/${knownAnswerCases} PASS.`);
    const ok = failedCases === 0 && crashedCases === 0 && offlinePass;
    lines.push(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
    return { ok, lines };
  } finally {
    guard.restore();
  }
}

/* ====================================================================== *
 * 9. CLI
 * ====================================================================== */

const USAGE = [
  'TOOL-0002 — ClinicalTrials.gov API v2 + Europe PMC structured retrieval/extraction (zero dependency)',
  '',
  'Usage:',
  '  node tools/sandbox/tool-0002.mjs search --db ctgov --query "<term>" [--status COMPLETED] [--max N] [--out <json>]',
  '  node tools/sandbox/tool-0002.mjs search --db epmc  --query "<term>" [--max N] [--out <json>]',
  '  node tools/sandbox/tool-0002.mjs study  --db ctgov --id NCT00000000 [--out <json>]',
  '  node tools/sandbox/tool-0002.mjs extract --db ctgov --id NCT00000000 --event "<substring>"',
  '                                       --exposed <group id|title> --control <group id|title> [--out <json>]',
  '  node tools/sandbox/tool-0002.mjs extract-outcome --db ctgov --id NCT00000000 [--out <json>]',
  '  node tools/sandbox/tool-0002.mjs extract-flow    --db ctgov --id NCT00000000 [--out <json>]',
  '  node tools/sandbox/tool-0002.mjs --selftest',
  '',
  'Defaults: --max 50 (1..10000); CT.gov pageSize 100; EPMC pageSize capped at 1000.',
  'Output: deterministic canonical JSON (keys sorted) to stdout and, with --out, also to the file.',
  'Raw responses: tools/sandbox/cache/<NCT|query-sha256>.json with .meta.json sidecar.',
  'Exit codes: 0 ok / self-test pass; 1 self-test fail or internal error; 2 usage or ToolError',
  '            (no_results_section / event_ambiguity / group_not_found / zero_at_risk / HTTP failure ...).',
].join('\n');

const VALUE_FLAGS = new Set([
  '--db',
  '--query',
  '--status',
  '--max',
  '--id',
  '--event',
  '--exposed',
  '--control',
  '--out',
]);

function parseArgs(argv) {
  const args = {
    command: null,
    db: null,
    query: null,
    status: null,
    max: null,
    id: null,
    event: null,
    exposed: null,
    control: null,
    out: null,
    selftest: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--selftest') {
      args.selftest = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    if (arg.startsWith('--')) {
      if (!VALUE_FLAGS.has(arg)) throw new Error(`unknown flag: ${arg}`);
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a value`);
      args[arg.slice(2)] = argv[++i];
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`unknown flag: ${arg}`);
    if (args.command !== null) throw new Error(`unexpected extra positional argument: ${arg}`);
    args.command = arg;
  }
  return args;
}

function writeOutputFile(outPath, text) {
  try {
    const absolute = path.resolve(String(outPath));
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text, 'utf8');
  } catch (err) {
    throw new ToolError('output_write_failed', `cannot write --out file ${JSON.stringify(outPath)}: ${err.message}`, {
      path: toStrOrNull(outPath),
    });
  }
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`TOOL-0002 usage error: ${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(USAGE + '\n');
    return 0;
  }
  if (args.selftest) {
    if (args.command !== null) {
      process.stderr.write(`TOOL-0002 usage error: --selftest cannot be combined with a command\n\n${USAGE}\n`);
      return 2;
    }
    const { ok, lines } = await runSelftest();
    process.stdout.write(lines.join('\n') + '\n');
    return ok ? 0 : 1;
  }
  if (args.command === null) {
    process.stderr.write(`TOOL-0002 usage error: no command given (use --selftest or search/study/extract/extract-outcome/extract-flow)\n\n${USAGE}\n`);
    return 2;
  }

  let payload;
  try {
    payload = await runCommand(args);
  } catch (err) {
    if (err instanceof ToolError) {
      process.stdout.write(canonicalJson(errorPayload(err)) + '\n');
      return 2;
    }
    process.stderr.write(`TOOL-0002 internal error: ${(err && err.stack) || err}\n`);
    return 1;
  }

  const text = canonicalJson(payload) + '\n';
  if (args.out !== null && args.out !== undefined) {
    try {
      writeOutputFile(args.out, text);
    } catch (err) {
      if (err instanceof ToolError) {
        process.stdout.write(canonicalJson(errorPayload(err)) + '\n');
        return 2;
      }
      process.stderr.write(`TOOL-0002 internal error: ${(err && err.stack) || err}\n`);
      return 1;
    }
  }
  process.stdout.write(text);
  return 0;
}

const modulePath = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isMain = invokedPath.length > 0 &&
  (process.platform === 'win32'
    ? invokedPath.toLowerCase() === modulePath.toLowerCase()
    : invokedPath === modulePath);

if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`TOOL-0002 fatal: ${(err && err.stack) || err}\n`);
      process.exitCode = 1;
    },
  );
}
