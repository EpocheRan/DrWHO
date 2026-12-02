#!/usr/bin/env node
/**
 * TOOL-0002 独立重实现 —— Calibrator 交叉比对关专用。
 * ================================================================================
 * 硬约束（可被报告脚本机器校验）：
 *   - 本文件**不 import 被测实现**，import 列表只允许 node:fs / node:path / node:crypto。
 *   - 语义依据是工具卡/工具 docstring 里公开的**输出契约**（事件显示名解析顺序
 *     subTitle → description → term；组按 id 或 title 精确匹配、id 优先；事件按 term
 *     不区分大小写子串唯一命中；a=暴露 affected，b=暴露 atRisk−affected，c/d 同理），
 *     不照抄被测实现的代码结构。
 *   - 输入只接受**已抓取的原始响应字节**（fixtures/ 与 cache/），本文件不联网。
 *
 * 与主实现相比刻意不同的实现路径：先解析成「纯表格」（groups/events/stats 展开成
 * 数组与 map），再做匹配与计数；序列化、哈希、归一化各自独立实现，便于逐字节比对。
 */

import fs from 'node:fs';
import crypto from 'node:crypto';

/* ---------------------------------------------------------------------- *
 * 0. 独立序列化 / 哈希
 * ---------------------------------------------------------------------- */

/** 递归按键排序的确定性 JSON（数组保序；拒绝 undefined/NaN/Infinity）。 */
export function stableJson(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error('stableJson(): non-finite number');
    return JSON.stringify(value);
  }
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
  }
  throw new Error(`stableJson(): unsupported ${t}`);
}

/** SHA-256 hex。 */
export function sha256Hex(bufferOrText) {
  const h = crypto.createHash('sha256');
  if (Buffer.isBuffer(bufferOrText)) h.update(bufferOrText);
  else h.update(String(bufferOrText), 'utf8');
  return h.digest('hex');
}

/** 文件级 raw_sha256，格式与工具 provenance 一致："sha256:"+hex。 */
export function rawSha256OfFile(absPath) {
  return 'sha256:' + sha256Hex(fs.readFileSync(absPath));
}

/** 读完整个文件当 UTF-8 文本再哈希（用于核对「工具对文本哈希」与「字节哈希」一致）。 */
export function textSha256OfFile(absPath) {
  return 'sha256:' + sha256Hex(fs.readFileSync(absPath, 'utf8'));
}

export function readJsonFile(absPath) {
  return JSON.parse(fs.readFileSync(absPath, 'utf8'));
}

/* ---------------------------------------------------------------------- *
 * 1. 基础强转（与公开契约一致：字符串原样、null/undefined→null、其余 String()）
 * ---------------------------------------------------------------------- */

function asStr(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  return String(value);
}

function asCount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/* ---------------------------------------------------------------------- *
 * 2. CT.gov 单研究：解析成纯表格
 * ---------------------------------------------------------------------- */

/** 事件显示名：subTitle → description → term，取第一个 trim 后非空的字符串（原样保留）。 */
function resolvedEventLabel(event) {
  for (const candidate of [event.subTitle, event.description, event.term]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate;
  }
  return null;
}

function parseStats(stats) {
  if (!Array.isArray(stats)) return [];
  return stats.map((entry) => {
    if (!entry || typeof entry !== 'object') return { groupId: null, affected: null, atRisk: null };
    return {
      groupId: asStr(entry.groupId),
      affected: entry.numAffected !== undefined ? entry.numAffected : null,
      atRisk: entry.numAtRisk !== undefined ? entry.numAtRisk : null,
    };
  });
}

function parseEvent(event, type) {
  if (!event || typeof event !== 'object') return { type, label: null, organSystem: null, stats: [] };
  return {
    type,
    label: resolvedEventLabel(event),
    organSystem: asStr(event.organSystem),
    stats: parseStats(event.stats),
  };
}

function parseOutcome(measure) {
  const source = measure && typeof measure === 'object' ? measure : {};
  const groups = Array.isArray(source.groups)
    ? source.groups.map((g) => ({ id: asStr(g && g.id), title: asStr(g && g.title) }))
    : [];
  const measurements = [];
  const classes = Array.isArray(source.classes) ? source.classes : [];
  for (const cls of classes) {
    const classTitle = asStr(cls && cls.title);
    const categories = Array.isArray(cls && cls.categories) ? cls.categories : [];
    for (const category of categories) {
      const categoryTitle = asStr(category && category.title);
      const rows = Array.isArray(category && category.measurements) ? category.measurements : [];
      for (const row of rows) {
        measurements.push({
          classTitle,
          categoryTitle,
          groupId: asStr(row && row.groupId),
          value: row && row.value !== undefined ? row.value : null,
          spread: row && row.spread !== undefined ? row.spread : null,
          lowerLimit: row && row.lowerLimit !== undefined ? row.lowerLimit : null,
          upperLimit: row && row.upperLimit !== undefined ? row.upperLimit : null,
        });
      }
    }
  }
  return {
    title: asStr(source.title),
    units: asStr(source.unitOfMeasure),
    paramType: asStr(source.paramType),
    dispersionType: asStr(source.dispersionType),
    timeFrame: asStr(source.timeFrame),
    description: asStr(source.description),
    populationDescription: asStr(source.populationDescription),
    groups,
    measurements,
  };
}

/**
 * 解析单研究原始响应 → {ok:true, study} 或 {ok:false, error:{code,...}}。
 * 输出结构与主实现的 normalizeStudy() 公开契约逐字段一致（便于字节比对）。
 */
export function parseStudy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'study response is not an object' } };
  }
  let node = raw;
  if (Array.isArray(node.studies)) {
    if (node.studies.length === 0) {
      return { ok: false, error: { code: 'api_schema_drift', reason: 'wrapper has zero studies' } };
    }
    node = node.studies[0];
  }
  const protocol = node.protocolSection && typeof node.protocolSection === 'object' ? node.protocolSection : {};
  const nct = asStr(protocol.identificationModule && protocol.identificationModule.nctId);
  if (nct === null || !/^NCT\d{8}$/i.test(nct)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'missing/invalid nctId', nct } };
  }
  const results = node.resultsSection;
  if (!results || typeof results !== 'object') {
    return {
      ok: false,
      error: { code: 'no_results_section', nct: nct.toUpperCase(), has_results: node.hasResults === true },
    };
  }

  const title = asStr(protocol.identificationModule && protocol.identificationModule.briefTitle);
  const enrollment = asCount(
    protocol.designModule && protocol.designModule.enrollmentInfo
      ? protocol.designModule.enrollmentInfo.count
      : null,
  );

  const ae = results.adverseEventsModule && typeof results.adverseEventsModule === 'object'
    ? results.adverseEventsModule
    : {};
  const groups = (Array.isArray(ae.eventGroups) ? ae.eventGroups : []).map((g) => ({
    id: asStr(g && g.id),
    title: asStr(g && g.title),
  }));

  const events = [];
  for (const event of Array.isArray(ae.seriousEvents) ? ae.seriousEvents : []) events.push(parseEvent(event, 'serious'));
  for (const event of Array.isArray(ae.otherEvents) ? ae.otherEvents : []) events.push(parseEvent(event, 'other'));

  const outcomeModule = results.outcomeMeasuresModule && typeof results.outcomeMeasuresModule === 'object'
    ? results.outcomeMeasuresModule
    : {};
  const outcomes = (Array.isArray(outcomeModule.outcomeMeasures) ? outcomeModule.outcomeMeasures : []).map(parseOutcome);

  return {
    ok: true,
    study: {
      nct: nct.toUpperCase(),
      title,
      enrollment,
      groups,
      adverseEvents: events.map((e) => ({
        type: e.type,
        term: e.label,
        organSystem: e.organSystem,
        stats: e.stats,
      })),
      outcomes,
    },
  };
}

/* ---------------------------------------------------------------------- *
 * 3. 2×2 提取：独立匹配与计数
 * ---------------------------------------------------------------------- */

function fail(code, details) {
  return { ok: false, error: { code, ...details } };
}

function requireQuery(spec, field) {
  const text = typeof spec === 'string' ? spec.trim() : '';
  if (text.length === 0) return { ok: false, error: { code: 'missing_value', field } };
  return { ok: true, text };
}

function findEvent(events, queryText) {
  const needle = queryText.toLowerCase();
  const hits = events.filter((e) => typeof e.term === 'string' && e.term.toLowerCase().includes(needle));
  if (hits.length === 0) return { ok: false, error: { code: 'event_not_found', candidates: [] } };
  if (hits.length > 1) {
    return {
      ok: false,
      error: {
        code: 'event_ambiguity',
        candidates: hits.map((e) => ({ organSystem: e.organSystem, term: e.term, type: e.type })),
      },
    };
  }
  return { ok: true, event: hits[0] };
}

function findGroup(groups, specText, which) {
  const needle = specText.toLowerCase();
  const byId = groups.filter((g) => typeof g.id === 'string' && g.id.toLowerCase() === needle);
  const byTitle = groups.filter((g) => typeof g.title === 'string' && g.title.toLowerCase() === needle);
  const hits = byId.length > 0 ? byId : byTitle;
  if (hits.length === 0) {
    return { ok: false, error: { code: 'group_not_found', which, available: groups.map((g) => ({ id: g.id, title: g.title })) } };
  }
  if (hits.length > 1) {
    return { ok: false, error: { code: 'group_ambiguity', which, candidates: hits.map((g) => ({ id: g.id, title: g.title })) } };
  }
  return { ok: true, group: hits[0] };
}

function statFor(event, group, which) {
  const hit = event.stats.find((s) => s.groupId === group.id);
  if (!hit) {
    return {
      ok: false,
      error: {
        code: 'group_missing_from_event_stats',
        which,
        group_id: group.id,
        event: { organSystem: event.organSystem, term: event.term, type: event.type },
      },
    };
  }
  return { ok: true, stat: hit };
}

function countCell(stat, field, which, groupId) {
  const value = stat[field];
  if (!Number.isInteger(value) || value < 0) {
    const apiField = field === 'affected' ? 'numAffected' : 'numAtRisk';
    return { ok: false, error: { code: 'invalid_stat', which, group_id: groupId, field: apiField, value: value === undefined ? null : value } };
  }
  return { ok: true, value };
}

function checkAtRisk(stat, which, groupId) {
  const got = countCell(stat, 'atRisk', which, groupId);
  if (!got.ok) return got;
  if (got.value <= 0) return { ok: false, error: { code: 'zero_at_risk', which, group_id: groupId, at_risk: got.value } };
  return got;
}

function checkAffected(stat, atRisk, which, groupId) {
  const got = countCell(stat, 'affected', which, groupId);
  if (!got.ok) return got;
  if (got.value > atRisk) {
    return { ok: false, error: { code: 'affected_exceeds_at_risk', which, group_id: groupId, affected: got.value, at_risk: atRisk } };
  }
  return got;
}

/**
 * 独立 2×2 提取。输入可以是原始响应（raw）或 parseStudy() 的 study。
 * 返回 {ok:true, ...} 或 {ok:false, error:{code,...}}，语义与公开契约一致。
 */
export function extract2x2(rawOrStudy, options) {
  let study = rawOrStudy;
  if (!study || !Array.isArray(study.adverseEvents)) {
    const parsed = parseStudy(rawOrStudy);
    if (!parsed.ok) return parsed;
    study = parsed.study;
  }

  const query = requireQuery(options.event, '--event');
  if (!query.ok) return query;
  const exposedSpec = requireQuery(options.exposed, '--exposed');
  if (!exposedSpec.ok) return exposedSpec;
  const controlSpec = requireQuery(options.control, '--control');
  if (!controlSpec.ok) return controlSpec;

  const eventHit = findEvent(study.adverseEvents, query.text);
  if (!eventHit.ok) return eventHit;
  const exposedHit = findGroup(study.groups, exposedSpec.text, 'exposed');
  if (!exposedHit.ok) return exposedHit;
  const controlHit = findGroup(study.groups, controlSpec.text, 'control');
  if (!controlHit.ok) return controlHit;

  const exposedGroup = exposedHit.group;
  const controlGroup = controlHit.group;
  if (exposedGroup.id !== null && exposedGroup.id === controlGroup.id) {
    return fail('exposed_equals_control', { group: { id: exposedGroup.id, title: exposedGroup.title } });
  }

  const event = eventHit.event;
  const exposedStat = statFor(event, exposedGroup, 'exposed');
  if (!exposedStat.ok) return exposedStat;
  const controlStat = statFor(event, controlGroup, 'control');
  if (!controlStat.ok) return controlStat;

  const exposedAtRisk = checkAtRisk(exposedStat.stat, 'exposed', exposedGroup.id);
  if (!exposedAtRisk.ok) return exposedAtRisk;
  const controlAtRisk = checkAtRisk(controlStat.stat, 'control', controlGroup.id);
  if (!controlAtRisk.ok) return controlAtRisk;
  const exposedAffected = checkAffected(exposedStat.stat, exposedAtRisk.value, 'exposed', exposedGroup.id);
  if (!exposedAffected.ok) return exposedAffected;
  const controlAffected = checkAffected(controlStat.stat, controlAtRisk.value, 'control', controlGroup.id);
  if (!controlAffected.ok) return controlAffected;

  return {
    ok: true,
    a: exposedAffected.value,
    b: exposedAtRisk.value - exposedAffected.value,
    c: controlAffected.value,
    d: controlAtRisk.value - controlAffected.value,
    atRisk: { exposed: exposedAtRisk.value, control: controlAtRisk.value },
    matchedEvent: { type: event.type, term: event.term, organSystem: event.organSystem },
    matchedGroups: {
      exposed: { id: exposedGroup.id, title: exposedGroup.title },
      control: { id: controlGroup.id, title: controlGroup.title },
    },
  };
}

/* ---------------------------------------------------------------------- *
 * 4. 检索响应归一化（独立实现）
 * ---------------------------------------------------------------------- */

function parseSearchSummary(study) {
  if (!study || typeof study !== 'object' || Array.isArray(study)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'study entry is not an object' } };
  }
  const protocol = study.protocolSection && typeof study.protocolSection === 'object' ? study.protocolSection : {};
  const nct = asStr(protocol.identificationModule && protocol.identificationModule.nctId);
  if (nct === null || !/^NCT\d{8}$/i.test(nct)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'search study missing nctId' } };
  }
  return {
    ok: true,
    item: {
      nct: nct.toUpperCase(),
      title: asStr(protocol.identificationModule && protocol.identificationModule.briefTitle),
      status: asStr(protocol.statusModule && protocol.statusModule.overallStatus),
      enrollment: asCount(
        protocol.designModule && protocol.designModule.enrollmentInfo
          ? protocol.designModule.enrollmentInfo.count
          : null,
      ),
      hasResults: typeof study.hasResults === 'boolean' ? study.hasResults : null,
    },
  };
}

export function parseCtgovSearch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'search response is not an object' } };
  }
  if (!Array.isArray(raw.studies)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'search response lacks studies[]' } };
  }
  const items = [];
  for (const study of raw.studies) {
    const parsed = parseSearchSummary(study);
    if (!parsed.ok) return parsed;
    items.push(parsed.item);
  }
  return {
    ok: true,
    items,
    nextPageToken: typeof raw.nextPageToken === 'string' && raw.nextPageToken.length > 0 ? raw.nextPageToken : null,
  };
}

function parseEpmcYear(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d{4}$/.test(value.trim())) return Number(value.trim());
  return null;
}

function parseEpmcOpenAccess(value) {
  if (value === true || value === 'Y' || value === 'y' || value === 'true') return true;
  if (value === false || value === 'N' || value === 'n' || value === 'false') return false;
  return null;
}

export function parseEpmcSearch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'EPMC response is not an object' } };
  }
  const list = raw.resultList;
  if (!list || !Array.isArray(list.result)) {
    return { ok: false, error: { code: 'api_schema_drift', reason: 'EPMC response lacks resultList.result[]' } };
  }
  const items = list.result.map((entry) => {
    const row = entry && typeof entry === 'object' ? entry : {};
    return {
      pmid: asStr(row.pmid),
      pmcid: asStr(row.pmcid),
      doi: asStr(row.doi),
      title: asStr(row.title),
      year: parseEpmcYear(row.pubYear),
      isOpenAccess: parseEpmcOpenAccess(row.isOpenAccess),
    };
  });
  return { ok: true, items, hitCount: Number.isSafeInteger(raw.hitCount) ? raw.hitCount : null };
}

/* ---------------------------------------------------------------------- *
 * 5. 分页收集（独立循环）
 * ---------------------------------------------------------------------- */

/** 按 --max 收集分页；pageSize 上限 100（公开契约）。 */
export async function collectPaged(max, loadPage) {
  if (!Number.isSafeInteger(max) || max < 1) throw new Error('collectPaged(): max must be a positive safe integer');
  const items = [];
  let token = null;
  let pages = 0;
  while (items.length < max) {
    if (pages >= 200) throw new Error('collectPaged(): pagination_limit_exceeded');
    const pageSize = Math.min(max - items.length, 100);
    const page = await loadPage({ token, pageSize });
    pages += 1;
    if (!page || !Array.isArray(page.items)) throw new Error('collectPaged(): page has no items array');
    for (const item of page.items) {
      if (items.length >= max) break;
      items.push(item);
    }
    const next = typeof page.nextPageToken === 'string' && page.nextPageToken.length > 0 ? page.nextPageToken : null;
    token = next;
    if (token === null) break;
  }
  return { items, pages, truncated: token !== null, exhausted: token === null };
}

/** 按 nct 去重（保序，保留首次出现）——独立实现。 */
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
