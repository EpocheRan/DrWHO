#!/usr/bin/env node
/**
 * DrWHO deterministic judge.
 * Final authority on artifacts, types, write scopes, anchors and the history chain.
 *
 * Usage: node scripts/judge.mjs [--task T-0001] [--root <workspace>]
 *
 * 设计原则（P0 修复后）：
 *  1. 只验「可复算的事实」，不验自述字符串。
 *  2. 锚定物缺失即失败——不再有 `if (existsSync)` 静默放行。
 *  3. 局部校验（--task）不得覆写全局裁判报告。
 *  4. 契约（schemas/）真正被加载执行，而不是摆设。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, readJson, readJsonSafe, readText, sha256, canonical, walk, rel,
  requireFields, isSha256, validate, inside,
} from './lib.mjs';

const args = process.argv.slice(2);
const taskFilter = valueOf('--task');
const rootArg = valueOf('--root');
const WS = rootArg ? path.resolve(rootArg) : ROOT;

function valueOf(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

const errors = [];
const warnings = [];
const counts = { evidence: 0, tools: 0, hypotheses: 0, tasks: 0, history: 0, sources: 0, probes: 0, commitments: 0, debts: 0, kills: 0, cracks: 0, reviews: 0, inferences: 0 };
const errorsAt = (where, list) => list.forEach((m) => errors.push(`${where}: ${m}`));

const manifest = readJsonSafe(path.join(WS, 'team', 'manifest.json')) || { roles: {} };
const roleScopes = manifest.roles || {};

const schemas = {
  evidence: readJsonSafe(path.join(WS, 'schemas', 'evidence_passport.schema.json')),
  hypothesis: readJsonSafe(path.join(WS, 'schemas', 'hypothesis.schema.json')),
  tool: readJsonSafe(path.join(WS, 'schemas', 'tool_card.schema.json')),
  task: readJsonSafe(path.join(WS, 'schemas', 'task_card.schema.json')),
  commitment: readJsonSafe(path.join(WS, 'schemas', 'commitment.schema.json')),
  debt: readJsonSafe(path.join(WS, 'schemas', 'debt.schema.json')),
  kill: readJsonSafe(path.join(WS, 'schemas', 'kill.schema.json')),
  crack: readJsonSafe(path.join(WS, 'schemas', 'crack.schema.json')),
  review: readJsonSafe(path.join(WS, 'schemas', 'review.schema.json')),
  inference: readJsonSafe(path.join(WS, 'schemas', 'inference.schema.json')),
};
for (const [name, schema] of Object.entries(schemas)) {
  if (!schema) warnings.push(`schemas: ${name} schema is missing; falling back to field checks only`);
}

const registry = readJsonSafe(path.join(WS, 'tools', 'registry.json'));
const registeredTools = new Set(registry && Array.isArray(registry.tools) ? registry.tools : []);

/* ---------- 实质校验辅助（D-0001 / D-0010） ---------- */
function findAbsolutePaths(value, at = '$', out = []) {
  if (typeof value === 'string') {
    if (/(^|[^A-Za-z])[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value)) out.push({ at, sample: value.slice(0, 120) });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => findAbsolutePaths(v, `${at}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) findAbsolutePaths(v, `${at}.${k}`, out);
  }
  return out;
}
const ADMIRALTY_RULES = {
  primary_data: ['A', 'B'],
  primary_text: ['A', 'B'],
  secondary: ['C', 'D'],
  tertiary: ['D', 'E', 'F'],
  llm_generated: ['D', 'E', 'F'],
};
function readInside(rootDir, relPath) {
  const abs = path.join(rootDir, relPath);
  if (!inside(rootDir, abs) || !fs.existsSync(abs)) return null;
  return { abs, text: readText(abs) };
}

/* ---------- history chain (parsed first: probes need frozen anchors) ---------- */
const historyFile = path.join(WS, 'history', 'events.jsonl');
const headFile = path.join(WS, 'history', 'HEAD.json');
const historyLines = fs.existsSync(historyFile) ? readText(historyFile).split(/\r?\n/).filter(Boolean) : [];
const historyEvents = [];
historyLines.forEach((line, i) => {
  try { historyEvents.push(JSON.parse(line)); } catch { historyEvents.push(null); }
});

/* ---------- evidence passports ---------- */
const evidenceIndex = new Map();
let verifiedCount = 0;
let verifiedSparseCount = 0;
let evidenceWithResult = 0;
// 只把 evidence/CL-XXXX.json 当护照；重算脚本与其结果文件可以是任意名字，不被误判。
for (const file of walk(path.join(WS, 'evidence'), (p) => /^CL-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.evidence++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.evidence) validate(schemas.evidence, doc, where, errors);

  requireFields(doc, ['claim_id', 'text_span', 'locator', 'source_type', 'reliability', 'credibility', 'status'], where, errors);
  if (doc.claim_id) evidenceIndex.set(doc.claim_id, doc);

  if (doc.text_span !== undefined && (typeof doc.text_span !== 'string' || doc.text_span.length === 0)) {
    errors.push(`${where}: text_span must be a non-empty verbatim span`);
  }
  if (doc.locator) requireFields(doc.locator, ['url', 'fetched_at'], `${where}.locator`, errors);
  if (!/^[A-F]$/.test(String(doc.reliability))) errors.push(`${where}: reliability must be A-F`);
  if (!(Number.isInteger(doc.credibility) && doc.credibility >= 1 && doc.credibility <= 6)) {
    errors.push(`${where}: credibility must be an integer 1-6`);
  }
  if (doc.status === 'verified') {
    if (doc.recomputed_locally !== true) errors.push(`${where}: verified passport must set recomputed_locally=true`);
    if (!doc.recompute || !isSha256(doc.recompute.script_hash) || !isSha256(doc.recompute.result_hash)) {
      errors.push(`${where}: verified passport needs recompute.script_hash and recompute.result_hash`);
    }
    // 蓝图 5.3：C 级（二手）只能当线索，D 级（三手/未溯源）只能进待验证队列。
    if (!['primary_data', 'primary_text'].includes(doc.source_type)) {
      errors.push(`${where}: verified passport must come from a primary source (got ${doc.source_type})`);
    }
    if (!['A', 'B'].includes(String(doc.reliability))) {
      errors.push(`${where}: verified passport requires reliability A or B (got ${doc.reliability})`);
    }
    // 铁律 6：未登记工具不得产出证据。
    if (!doc.tool_id) errors.push(`${where}: verified passport must name tool_id (unregistered tools may not produce evidence)`);
    else if (!registeredTools.has(doc.tool_id)) errors.push(`${where}: tool_id ${doc.tool_id} is not registered in tools/registry.json`);
  }
  if (doc.source_type === 'llm_generated' && doc.status !== 'hypothesis') {
    errors.push(`${where}: llm_generated evidence must stay status="hypothesis"`);
  }
  if (doc.source_id) {
    const sourceFile = path.join(WS, 'sources', `${doc.source_id}.json`);
    if (!fs.existsSync(sourceFile)) errors.push(`${where}: source_id ${doc.source_id} has no sources/${doc.source_id}.json`);
  }

  // D-0001：verified 护照必须绑定真实的重算工件与真实原文子串，且不得泄露本机路径。
  if (doc.status === 'verified') {
    if (!doc.source_id) {
      errors.push(`${where}: verified passport must name source_id so its text_span can be anchored`);
    } else {
      const source = readJsonSafe(path.join(WS, 'sources', `${doc.source_id}.json`));
      if (source) {
        if (source.source_status !== 'fetched') {
          errors.push(`${where}: source ${doc.source_id} is ${source.source_status}, not fetched — it cannot anchor verified evidence`);
        } else if (typeof source.text !== 'string' || source.text.length === 0) {
          errors.push(`${where}: source ${doc.source_id} has no text field; text_span cannot be verified as a verbatim substring`);
        } else if (typeof doc.text_span === 'string' && !source.text.includes(doc.text_span)) {
          errors.push(`${where}: text_span is not a verbatim substring of sources/${doc.source_id}.json (D-0001)`);
        }
      }
    }
    if (doc.recompute && typeof doc.recompute.script_path === 'string') {
      const script = readInside(WS, doc.recompute.script_path);
      if (!script) errors.push(`${where}: recompute.script_path ${doc.recompute.script_path} is missing or outside the workspace (D-0001)`);
      else if (sha256(script.text) !== doc.recompute.script_hash) errors.push(`${where}: recompute.script_hash does not match ${doc.recompute.script_path} bytes (D-0001)`);
    } else if (doc.recompute) {
      errors.push(`${where}: recompute.script_path is required for verified evidence — a hash without a file cannot be checked (D-0001)`);
    }
    if (doc.recompute && typeof doc.recompute.result_path === 'string') {
      const resultFile = readInside(WS, doc.recompute.result_path);
      if (!resultFile) errors.push(`${where}: recompute.result_path ${doc.recompute.result_path} is missing or outside the workspace (D-0001)`);
      else if (sha256(resultFile.text) !== doc.recompute.result_hash) errors.push(`${where}: recompute.result_hash does not match ${doc.recompute.result_path} bytes (D-0001)`);
    } else if (doc.recompute) {
      errors.push(`${where}: recompute.result_path is required for verified evidence (D-0001)`);
    }
  }

  // source_type × Admiralty 分级一致性（D-0001）
  const allowedReliability = ADMIRALTY_RULES[doc.source_type];
  if (allowedReliability && !allowedReliability.includes(String(doc.reliability))) {
    errors.push(`${where}: source_type ${doc.source_type} is inconsistent with reliability ${doc.reliability} (allowed ${allowedReliability.join('/')}) (D-0001)`);
  }
  if (['secondary', 'tertiary'].includes(doc.source_type) && doc.status === 'verified') {
    errors.push(`${where}: ${doc.source_type} sources may not be verified — they are leads, not evidence (D-0001)`);
  }
  for (const hit of findAbsolutePaths(doc)) {
    errors.push(`${where}: contains a local absolute path at ${hit.at} (${hit.sample}) (D-0001)`);
  }

  // 稀疏/重度混杂降权（C-0006）：单臂 n<20 或 RR CI 上下限比值 >10 的护照必须显式标 sparse_underpowered。
  if (doc.status === 'verified') {
    verifiedCount++;
    let expectedSparse = null;
    if (doc.recompute && typeof doc.recompute.result_path === 'string') {
      const resultFile = readInside(WS, doc.recompute.result_path);
      if (resultFile) {
        const res = readJsonSafe(resultFile.abs);
        const inputStudy = res && res.input && Array.isArray(res.input.studies) ? res.input.studies[0] : null;
        const rrCi = res && res.results && Array.isArray(res.results.studies) && res.results.studies[0]
          ? res.results.studies[0].rr && res.results.studies[0].rr.ci95 : null;
        if (inputStudy && ['a', 'b', 'c', 'd'].every((k) => Number.isInteger(inputStudy[k]))) {
          evidenceWithResult++;
          const n1 = inputStudy.a + inputStudy.b;
          const n2 = inputStudy.c + inputStudy.d;
          const ratio = Array.isArray(rrCi) && rrCi[0] > 0 ? rrCi[1] / rrCi[0] : null;
          expectedSparse = Math.min(n1, n2) < 20 || (ratio !== null && ratio > 10);
        }
      }
    }
    if (expectedSparse !== null) {
      if (doc.sparse_underpowered !== expectedSparse) {
        errors.push(`${where}: sparse_underpowered must be ${expectedSparse} (single arm n<20 or RR CI upper/lower >10) — got ${doc.sparse_underpowered} (C-0006)`);
      }
      if (expectedSparse === true) verifiedSparseCount++;
    } else if (doc.sparse_underpowered !== undefined && typeof doc.sparse_underpowered !== 'boolean') {
      errors.push(`${where}: sparse_underpowered must be boolean when present`);
    }
  }
  // 矛盾必须进裂缝，不许取平均。
  for (const cr of doc.contradictions || []) {
    if (!fs.existsSync(path.join(WS, 'map', 'cracks', `${cr}.json`))) {
      errors.push(`${where}: contradiction ${cr} has no map/cracks/${cr}.json — contradictions must be recorded as cracks`);
    }
  }
}

/* ---------- tool cards ---------- */
const toolIds = new Set();
for (const file of walk(path.join(WS, 'tools', 'cards'), (p) => p.endsWith('.json'))) {
  counts.tools++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.tool) validate(schemas.tool, doc, where, errors);
  requireFields(doc, ['tool_id', 'measures', 'level', 'inputs', 'outputs', 'validity_domain', 'known_failure_modes', 'calibration', 'calibrated_at', 'version'], where, errors);
  if (doc.tool_id) {
    if (!/^TOOL-[0-9]{4}$/.test(doc.tool_id)) errors.push(`${where}: tool_id must match ^TOOL-[0-9]{4}$`);
    toolIds.add(doc.tool_id);
  }
  if (!['A_new_data', 'B_reencoding', 'C_inference', 'D_verification'].includes(doc.level)) {
    errors.push(`${where}: level must be one of A_new_data/B_reencoding/C_inference/D_verification`);
  }
  if (!doc.validity_domain || !doc.validity_domain.description) errors.push(`${where}: validity_domain.description is required`);
  if (!Array.isArray(doc.known_failure_modes) || doc.known_failure_modes.length === 0) {
    errors.push(`${where}: known_failure_modes must not be empty`);
  }
  if (doc.calibration) {
    if (!(Number.isInteger(doc.calibration.known_answer_tests) && doc.calibration.known_answer_tests >= 1)) {
      errors.push(`${where}: calibration.known_answer_tests must be >= 1`);
    }
    if (!['pass', 'fail', 'pending'].includes(doc.calibration.metamorphic)) errors.push(`${where}: calibration.metamorphic invalid`);
    if (!['pass', 'fail', 'pending'].includes(doc.calibration.cross_tool)) errors.push(`${where}: calibration.cross_tool invalid`);
    if (doc.calibration.metamorphic !== 'pass' || doc.calibration.cross_tool !== 'pass') {
      warnings.push(`${where}: tool is registered but not fully calibrated (cannot produce evidence)`);
    }
  }
  if (doc.calibration_period && doc.validity_domain?.period &&
      String(doc.calibration_period) === String(doc.validity_domain.period)) {
    warnings.push(`${where}: calibration_period equals validity_domain.period (calibration data may overlap research data)`);
  }
}

if (registry && Array.isArray(registry.tools)) {
  for (const id of registry.tools) {
    if (!/^TOOL-[0-9]{4}$/.test(String(id))) errors.push(`tools/registry.json: "${id}" is not a valid tool_id`);
    if (!toolIds.has(id)) errors.push(`tools/registry.json: ${id} has no tool card`);
  }
}

/* ---------- hypotheses ---------- */
for (const file of walk(path.join(WS, 'hypotheses'), (p) => p.endsWith('.json'))) {
  counts.hypotheses++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.hypothesis) validate(schemas.hypothesis, doc, where, errors);
  requireFields(doc, ['hypothesis_id', 'type', 'statement', 'falsifiers', 'falsifier_hash'], where, errors);
  if (!['behavioral', 'institutional', 'data_artifact'].includes(doc.type)) {
    errors.push(`${where}: type must be behavioral/institutional/data_artifact`);
  }
  if (!Array.isArray(doc.falsifiers) || doc.falsifiers.length === 0) errors.push(`${where}: falsifiers must not be empty`);
  if (!isSha256(doc.falsifier_hash)) {
    errors.push(`${where}: falsifier_hash must be sha256:<64 hex>`);
  } else if (Array.isArray(doc.falsifiers)) {
    // 证伪条件在跑之前就 hash，事后改动必须被抓住（防 HARKing）。
    const expected = sha256(canonical(doc.falsifiers));
    if (doc.falsifier_hash !== expected) {
      errors.push(`${where}: falsifier_hash does not match the falsifiers (conditions changed after freezing?)`);
    }
  }
  if (Array.isArray(doc.support_refs)) {
    for (const ref of doc.support_refs) {
      const ev = evidenceIndex.get(ref);
      if (!ev) errors.push(`${where}: support_ref "${ref}" has no evidence passport`);
      else if (ev.status !== 'verified') errors.push(`${where}: support_ref "${ref}" is not verified`);
    }
  }
  if (doc.statement_refs) errors.push(`${where}: statement_refs is forbidden — only verified evidence may support a hypothesis`);
}

/* ---------- task cards + write scopes ---------- */
const tasksDir = path.join(WS, 'team', 'tasks');
const taskDocs = [];
for (const file of walk(tasksDir, (p) => p.endsWith('.json'))) {
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${rel(file, WS)}: invalid JSON`); continue; }
  taskDocs.push({ file, doc });
}
const taskIds = new Set(taskDocs.map((t) => t.doc.task_id).filter(Boolean));

/** 归一化写作用域：拒绝绝对路径与 '..' 穿越，按 POSIX 规则前缀比较。 */
function normalizedScope(raw) {
  const unix = String(raw).replace(/\\/g, '/');
  if (unix.startsWith('/') || /^[A-Za-z]:/.test(unix)) return { ok: false, reason: 'absolute path' };
  // 显式拒绝 '..'：path.posix.normalize 会把它消解成别的前缀（probes/../ledger/ → ledger/），
  // 单靠 normalize 之后的 startsWith 检查会先报「越权」而掩盖「穿越」这个真实原因。
  if (unix.split('/').includes('..')) return { ok: false, reason: 'contains a ".." segment' };
  const norm = path.posix.normalize(unix);
  if (norm === '..' || norm.startsWith('../') || norm.includes('/../')) return { ok: false, reason: 'escapes the workspace' };
  return { ok: true, norm: norm.endsWith('/') ? norm : norm + '/' };
}

for (const { file, doc } of taskDocs) {
  const where = rel(file, WS);
  if (taskFilter && doc.task_id !== taskFilter) continue;
  counts.tasks++;
  if (schemas.task) validate(schemas.task, doc, where, errors);
  requireFields(doc, ['task_id', 'type', 'owner_role', 'state', 'acceptance', 'write_scopes'], where, errors);

  const allowed = roleScopes[doc.owner_role] || [];
  if (!Array.isArray(doc.write_scopes) || doc.write_scopes.length === 0) {
    errors.push(`${where}: write_scopes must be a non-empty array`);
  } else {
    for (const scope of doc.write_scopes) {
      const n = normalizedScope(scope);
      if (!n.ok) { errors.push(`${where}: write scope "${scope}" ${n.reason}`); continue; }
      const ok = allowed.some((prefix) => n.norm === prefix || n.norm.startsWith(prefix));
      if (!ok) errors.push(`${where}: write scope "${scope}" is outside role ${doc.owner_role} (${allowed.join(', ') || 'none'})`);
    }
  }

  if (doc.state === 'done' && doc.acceptance?.verdict !== 'pass') {
    errors.push(`${where}: task is done but acceptance.verdict is not "pass"`);
  }
  if (doc.state === 'done') {
    for (const out of doc.output_artifacts || []) {
      if (!fs.existsSync(path.join(WS, out))) errors.push(`${where}: output artifact ${out} does not exist`);
    }
  }
  for (const a of doc.input_artifacts || []) {
    if (!a || typeof a.path !== 'string') continue;
    const abs = path.join(WS, a.path);
    if (!inside(WS, abs)) { errors.push(`${where}: input artifact ${a.path} is outside the workspace`); continue; }
    if (!fs.existsSync(abs)) { errors.push(`${where}: input artifact ${a.path} does not exist`); continue; }
    if (a.hash !== null && a.hash !== undefined && a.hash !== '') {
      if (sha256(readText(abs)) !== a.hash) errors.push(`${where}: input artifact ${a.path} hash does not match its content`);
    }
  }
  for (const dep of doc.blocked_by || []) {
    if (!taskIds.has(dep)) errors.push(`${where}: blocked_by "${dep}" has no task card`);
  }
}

/* ---------- history hash chain ---------- */
if (!fs.existsSync(historyFile)) {
  errors.push('history/events.jsonl: missing — the append-only ledger cannot be silently absent');
}
{
  let prev = 'GENESIS';
  historyLines.forEach((line, i) => {
    counts.history++;
    const ev = historyEvents[i];
    if (!ev) { errors.push(`history/events.jsonl:${i + 1}: invalid JSON`); return; }
    if (ev.seq !== i + 1) errors.push(`history/events.jsonl:${i + 1}: seq mismatch (${ev.seq})`);
    if (ev.prev_hash !== prev) errors.push(`history/events.jsonl:${i + 1}: prev_hash mismatch`);
    if (ev.payload_path === undefined) errors.push(`history/events.jsonl:${i + 1}: missing payload_path`);
    const body = ev.sig === 2
      ? { seq: ev.seq, at: ev.at, type: ev.type, payload_path: ev.payload_path, payload_hash: ev.payload_hash }
      : { seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash };
    const expected = sha256(prev + canonical(body));
    if (ev.hash !== expected) errors.push(`history/events.jsonl:${i + 1}: hash mismatch`);
    if (ev.payload_path) {
      const payloadFile = path.join(WS, ev.payload_path);
      // 缺失即失败：锚定物被删/改名不能被静默接受。
      if (!fs.existsSync(payloadFile)) {
        errors.push(`history/events.jsonl:${i + 1}: anchored payload is missing (${ev.payload_path})`);
      } else {
        const actual = sha256(readText(payloadFile));
        if (actual !== ev.payload_hash) errors.push(`history/events.jsonl:${i + 1}: payload_hash does not match ${ev.payload_path}`);
      }
    }
    prev = ev.hash;
  });

  // 链头锚点：检测尾部截断（删掉最新事件后剩余链仍自洽）。
  if (!fs.existsSync(headFile)) {
    errors.push('history/HEAD.json: missing — chain head is not anchored (run node scripts/historian.mjs seal)');
  } else {
    const head = readJsonSafe(headFile);
    if (!head) errors.push('history/HEAD.json: invalid JSON');
    else {
      if (head.count !== historyLines.length) errors.push(`history/HEAD.json: count ${head.count} != ${historyLines.length} events (truncated?)`);
      if (head.head_hash !== prev) errors.push('history/HEAD.json: head_hash does not match the chain (truncated or rewritten?)');
    }
  }
}

/* ---------- ledger: commitments / debts ---------- */
for (const file of walk(path.join(WS, 'ledger', 'commitments'), (p) => p.endsWith('.json'))) {
  counts.commitments++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.commitment) validate(schemas.commitment, doc, where, errors);
  if (doc.status === 'settled' && !doc.settled_by) {
    errors.push(`${where}: settled commitment needs settled_by (外部结算) — 自开自结不算结算`);
  }
  if (doc.status === 'settled' && !doc.settlement) errors.push(`${where}: settled commitment needs a settlement artifact`);
  if (doc.deadline && Date.parse(doc.deadline) < Date.now() && doc.status === 'open') {
    warnings.push(`${where}: commitment is past its deadline and still open`);
  }
}
for (const file of walk(path.join(WS, 'ledger', 'debts'), (p) => p.endsWith('.json'))) {
  counts.debts++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.debt) validate(schemas.debt, doc, where, errors);
  if (doc.status === 'closed' && !doc.closure) {
    errors.push(`${where}: closed debt needs a closure record (what changed + proof)`);
  }
}

/* ---------- sources ---------- */
// 只把 src-*.json 当作「来源记录」；sources/scout/ 下的检索原始输出与 scout 账本不是来源记录。
for (const file of walk(path.join(WS, 'sources'), (p) => /(^|[\\/])src-[A-Za-z0-9-]+\.json$/.test(p))) {
  counts.sources++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireFields(doc, ['url', 'fetched_at', 'source_status'], where, errors);
  if (!['fetched', 'blocked', 'snippet'].includes(doc.source_status)) {
    errors.push(`${where}: source_status must be fetched/blocked/snippet`);
  }
  // D-0001：verified 证据要靠 sources 的原文做逐字校验，抓取成功就必须留下正文。
  if (doc.source_status === 'fetched') {
    if (typeof doc.text !== 'string' || doc.text.length === 0) {
      errors.push(`${where}: fetched source must carry non-empty text (verified evidence text_span is checked against it)`);
    }
    if (!['pmid', 'doi', 'nct_id'].some((k) => typeof doc[k] === 'string' && doc[k].length > 0)) {
      warnings.push(`${where}: fetched source has no pmid/doi/nct_id — provenance is weaker than an A/B primary source`);
    }
  }
}

/* ---------- probes: frozen design + recomputation from raw ---------- */
/*
 * 探针链是 Phase 0/1 全部结论的上游。这里强制：
 *  - design 先冻结（design_hash 与 design 文件一致）；
 *  - design.R / result.R / raw 世界数三者一致（不许 2 个世界冒充 1000）；
 *  - 引擎源码必须存在且 script_hash 对得上（不许删掉源码跳过校验）；
 *  - 文件名必须是 <probe_id>-result.json（不许借别人的 design/raw）；
 *  - 正控按 class 逐机制重算功效（不许用池化均值掩盖某个机制失效）；
 *  - 预注册锚点 frozen_seq/hash 必须真的在 history 链上。
 * convention: probes/<probe_id>-{design,raw,result}.json + <probe_id>-engine.mjs，
 * world.kind ∈ {noise, power}，可选的 world.class = "power_<k>"。
 */
for (const file of walk(path.join(WS, 'probes'), (p) => p.endsWith('-result.json'))) {
  counts.probes++;
  const where = rel(file, WS);
  const result = readJsonSafe(file);
  if (!result) { errors.push(`${where}: invalid JSON`); continue; }

  requireFields(result, ['probe_id', 'alpha', 'R', 'fdr_noise', 'power', 'verdict', 'design_hash', 'result_hash', 'script_hash'], where, errors);
  const probeId = result.probe_id;
  if (!probeId) continue;
  if (!/^[A-Z0-9-]+$/.test(String(probeId))) errors.push(`${where}: probe_id must be A-Z0-9-`);
  if (path.basename(file) !== `${probeId}-result.json`) {
    errors.push(`${where}: file name must be ${probeId}-result.json — a result may not borrow another probe's design/raw`);
  }
  if (!['pass', 'fail'].includes(result.verdict)) errors.push(`${where}: verdict must be pass/fail`);

  const designPath = path.join(WS, 'probes', `${probeId}-design.json`);
  const rawPath = path.join(WS, 'probes', `${probeId}-raw.json`);
  const enginePath = path.join(WS, 'probes', `${probeId}-engine.mjs`);
  const design = readJsonSafe(designPath);
  const raw = readJsonSafe(rawPath);

  if (!design) {
    errors.push(`${where}: probes/${probeId}-design.json is missing — a result without a frozen design cannot be cited`);
  } else {
    const { design_hash, ...designBody } = design;
    const expectedDesignHash = sha256(canonical(designBody));
    if (design_hash !== expectedDesignHash) errors.push(`${where}: design_hash does not match probes/${probeId}-design.json`);
    if (result.design_hash !== expectedDesignHash) errors.push(`${where}: result.design_hash does not match probes/${probeId}-design.json`);
    if (typeof design.R !== 'number' || !Number.isInteger(design.R) || design.R < 1) errors.push(`${where}: design.R must be a positive integer`);
    else if (result.R !== design.R) errors.push(`${where}: result.R ${result.R} != design.R ${design.R}`);
    if (design.suite_required === true && !fs.existsSync(path.join(WS, 'probes', `${probeId}-suite.json`))) {
      errors.push(`${where}: design requires a recomputable suite (suite_required) but probes/${probeId}-suite.json is missing`);
    }
  }

  if (!raw) {
    errors.push(`${where}: probes/${probeId}-raw.json is missing — declared numbers cannot be recomputed`);
  } else {
    if (result.result_hash !== sha256(canonical(raw))) {
      errors.push(`${where}: result_hash does not match probes/${probeId}-raw.json`);
    }
    if (!fs.existsSync(enginePath)) {
      errors.push(`${where}: probes/${probeId}-engine.mjs is missing — script_hash cannot be checked, and an unreproducible probe is not evidence`);
    } else if (result.script_hash !== sha256(readText(enginePath))) {
      errors.push(`${where}: script_hash does not match probes/${probeId}-engine.mjs`);
    }

    const alpha = design ? design.alpha : result.alpha;
    const mechanisms = design ? design.n_mechanisms : undefined;
    const R = design ? design.R : result.R;
    const worlds = Array.isArray(raw.worlds) ? raw.worlds : [];
    if (!worlds.length) errors.push(`${where}: raw.worlds is empty`);

    let noiseN = 0, noiseDiscovered = 0, powerN = 0, powerDiscovered = 0, malformed = 0;
    const powerClassTotals = new Map();
    const powerClassOwn = new Map();
    for (const world of worlds) {
      const pValues = world && world.p_values;
      if (!Array.isArray(pValues) || pValues.length === 0 || (mechanisms && pValues.length !== mechanisms) ||
          pValues.some((p) => typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1)) {
        malformed++;
        continue;
      }
      const discovered = pValues.some((p) => p < alpha / pValues.length);
      if (world.kind === 'noise') { noiseN++; if (discovered) noiseDiscovered++; }
      else if (world.kind === 'power') {
        powerN++;
        if (discovered) powerDiscovered++;
        if (typeof world.class === 'string') {
          powerClassTotals.set(world.class, (powerClassTotals.get(world.class) || 0) + 1);
          const m = /^power_(\d+)$/.exec(world.class);
          if (m) {
            const k = Number(m[1]);
            if (k >= 1 && k <= pValues.length && pValues[k - 1] < alpha / pValues.length) {
              powerClassOwn.set(k, (powerClassOwn.get(k) || 0) + 1);
            }
          }
        }
      } else malformed++;
    }
    if (malformed) errors.push(`${where}: ${malformed} world(s) have malformed kind/p_values`);

    if (typeof R === 'number' && R > 0) {
      if (!noiseN || !powerN) errors.push(`${where}: raw must contain both noise and power control worlds`);
      if (noiseN !== R) errors.push(`${where}: ${noiseN} noise worlds but design.R is ${R}`);
      if (powerClassTotals.size > 0) {
        for (const [cls, n] of powerClassTotals) {
          if (n !== R) errors.push(`${where}: class ${cls} has ${n} worlds but design.R is ${R}`);
        }
        const expectedPower = R * powerClassTotals.size;
        if (powerN !== expectedPower) errors.push(`${where}: ${powerN} power worlds but expected ${expectedPower} (${powerClassTotals.size} classes x R)`);
      } else if (powerN !== R) {
        errors.push(`${where}: ${powerN} power worlds but design.R is ${R}`);
      }
    }

    const acceptance = (design && design.acceptance) || {};
    const fdrMax = typeof acceptance.fdr_noise_max === 'number' ? acceptance.fdr_noise_max : 0.075;
    const powerMin = typeof acceptance.power_min === 'number' ? acceptance.power_min : 0.8;

    if (noiseN && powerN) {
      const fdr = noiseDiscovered / noiseN;
      const power = powerDiscovered / powerN;
      const TOL = 0.005;
      if (!(Math.abs(fdr - result.fdr_noise) <= TOL)) errors.push(`${where}: fdr_noise declared ${result.fdr_noise} but raw recomputes ${fdr.toFixed(4)}`);
      if (!(Math.abs(power - result.power) <= TOL)) errors.push(`${where}: power declared ${result.power} but raw recomputes ${power.toFixed(4)}`);
      if (result.verdict === 'pass' && !(fdr <= fdrMax && power >= powerMin)) {
        errors.push(`${where}: verdict "pass" but recomputed fdr=${fdr.toFixed(4)} power=${power.toFixed(4)} fails the frozen gates (fdr<=${fdrMax}, power>=${powerMin})`);
      }
      // 逐机制：某个机制悄悄失效不能用其他机制的平均值掩盖。
      if (powerClassTotals.size > 0) {
        const perMechanism = [];
        for (const cls of powerClassTotals.keys()) {
          const m = /^power_(\d+)$/.exec(cls);
          if (!m) continue;
          const k = Number(m[1]);
          const hits = powerClassOwn.get(k) || 0;
          const rate = hits / powerClassTotals.get(cls);
          perMechanism.push({ k, rate });
          if (rate < powerMin) {
            errors.push(`${where}: mechanism ${k} own-signal power ${rate.toFixed(3)} < ${powerMin} (coverage-broken engine)`);
          }
        }
        if (result.verdict === 'pass' && perMechanism.some((m) => m.rate < powerMin)) {
          errors.push(`${where}: verdict "pass" but a per-mechanism power gate failed`);
        }
      }
    }

    // 预注册锚点：必须真的在链上，不能被删、不能被截断掉。
    const hasFrozen = result.frozen_seq !== undefined || result.frozen_hash !== undefined;
    if (hasFrozen) {
      if (typeof result.frozen_seq !== 'number' || !isSha256(result.frozen_hash)) {
        errors.push(`${where}: frozen_seq / frozen_hash are malformed`);
      } else {
        const anchor = historyEvents.find((ev) => ev && ev.seq === result.frozen_seq);
        if (!anchor) errors.push(`${where}: frozen_seq ${result.frozen_seq} is not in history/events.jsonl`);
        else {
          if (anchor.hash !== result.frozen_hash) errors.push(`${where}: frozen_hash does not match history event seq ${result.frozen_seq}`);
          if (anchor.payload_path !== rel(designPath, WS)) {
            errors.push(`${where}: history seq ${result.frozen_seq} anchors ${anchor.payload_path}, not the probe design`);
          }
        }
      }
    } else if (design && design.frozen_required === true) {
      errors.push(`${where}: design requires a pre-registration anchor but result.frozen_seq/frozen_hash are missing`);
    } else {
      warnings.push(`${where}: probe has no pre-registration anchor (legacy; new probes must set frozen_seq/frozen_hash)`);
    }
  }
}

/* ---------- probe suites v2: gates must be recomputable ---------- */
/*
 * suite.json 里 G3–G6 原本是自述字符串：G5 改成 "pass"、G6 矩阵随便填，
 * judge 都看不见（K-0002 F-02 / D-0005）。v2 约定要求每道闸门携带可复算的
 * 原始输入，judge 自己重算：
 *   G3: m1/m2 的逐世界 p 值 → 噪声发现数
 *   G4: KS 的样本 → D 统计量（及渐近 p 值）
 *   G5: 参考实现的逐世界判定 → 与 t 检验的一致率
 *   G6: 判别矩阵各引擎的 transform 枚举 + 声明的 verdict → 从 raw 重算
 * 没有 suite_version:2 的旧件只告警（不可机械校验），不得当作证据。
 */
const ENGINE_TRANSFORMS = new Set(['identity', 'always_false', 'always_true', 'mechanism_1_only', 'bonferroni_2', 'one_sided']);

function decideByEngine(pValues, transform, alpha, mechanisms) {
  if (!Array.isArray(pValues)) return false;
  const K = mechanisms || pValues.length;
  switch (transform) {
    case 'always_true': return true;
    case 'always_false': return false;
    case 'mechanism_1_only': return typeof pValues[0] === 'number' && pValues[0] < alpha / K;
    case 'bonferroni_2': return pValues.some((p) => typeof p === 'number' && p < alpha / 2);
    case 'one_sided': return pValues.some((p) => typeof p === 'number' && p * 0.5 < alpha / K);
    default: return pValues.some((p) => typeof p === 'number' && p < alpha / K);
  }
}
function mechanismDetected(world, transform, k, alpha, mechanisms) {
  const K = mechanisms || (world.p_values || []).length;
  const p = (world.p_values || [])[k - 1];
  if (typeof p !== 'number') return false;
  switch (transform) {
    case 'always_true': return true;
    case 'always_false': return false;
    case 'mechanism_1_only': return k === 1 && p < alpha / K;
    case 'bonferroni_2': return p < alpha / 2;
    case 'one_sided': return p * 0.5 < alpha / K;
    default: return p < alpha / K;
  }
}

/* ---------- raw ↔ suite value binding helpers (D-0008) ---------- */
function sameNumberArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function sameNestedNumberArrays(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameNumberArray(a[i], b[i])) return false;
  return true;
}
function sameBoolArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] === true) !== (b[i] === true)) return false;
  return true;
}

for (const file of walk(path.join(WS, 'probes'), (p) => p.endsWith('-suite.json'))) {
  const where = rel(file, WS);
  const suite = readJsonSafe(file);
  if (!suite) { errors.push(`${where}: invalid JSON`); continue; }
  const probeId = suite.probe_id;
  if (!probeId) { errors.push(`${where}: missing probe_id`); continue; }
  if (path.basename(file) !== `${probeId}-suite.json`) errors.push(`${where}: file name must be ${probeId}-suite.json`);
  if (suite.suite_version !== 2) {
    warnings.push(`${where}: legacy suite without suite_version 2 — its gates are self-attested and cannot be recomputed`);
    continue;
  }

  const design = readJsonSafe(path.join(WS, 'probes', `${probeId}-design.json`));
  const raw = readJsonSafe(path.join(WS, 'probes', `${probeId}-raw.json`));
  if (!design || !raw) { errors.push(`${where}: suite needs both ${probeId}-design.json and ${probeId}-raw.json`); continue; }
  const alpha = design.alpha;
  const K = design.n_mechanisms;
  const worlds = Array.isArray(raw.worlds) ? raw.worlds : [];
  const noiseWorlds = worlds.filter((w) => w.kind === 'noise');
  const powerWorlds = worlds.filter((w) => w.kind === 'power');
  const gates = suite.gates || {};

  // D-0010：suite 的阈值必须能回绑 design（只对新探针强制，避免误伤已冻结的 P0-0003）。
  if (design.dryrun && design.dryrun.anchor_required === true) {
    const designGates = design.gates || {};
    const bind = (gate, key, suiteValue, designValue) => {
      if (typeof designValue !== 'number') {
        errors.push(`${where}: design.gates.${gate}.${key} is missing — suite thresholds must be traceable to the frozen design (D-0010)`);
      } else if (suiteValue !== designValue) {
        errors.push(`${where}: suite ${gate}.${key} ${suiteValue} != design.gates.${gate}.${key} ${designValue} (D-0010)`);
      }
    };
    if (gates.G3) bind('G3', 'k', gates.G3.k, designGates.G3?.k ?? designGates.G1?.k_G1);
    if (gates.G4) bind('G4', 'p_threshold', gates.G4.p_threshold, designGates.G4?.p_threshold);
    if (gates.G5) bind('G5', 'threshold', gates.G5.threshold, designGates.G5?.threshold);
    if (gates.G6) {
      bind('G6', 'fdr_max', gates.G6.fdr_max, designGates.G6?.fdr_max);
      bind('G6', 'power_min', gates.G6.power_min, designGates.G6?.power_min);
    }
  }

  // G3 置换闸门
  const g3 = gates.G3;
  if (g3) {
    for (const key of ['m1', 'm2']) {
      const block = g3[key];
      if (!block) { errors.push(`${where}: G3.${key} missing`); continue; }
      const arr = block.p_values_by_world;
      if (!Array.isArray(arr) || arr.length !== noiseWorlds.length) {
        errors.push(`${where}: G3.${key}.p_values_by_world must cover all ${noiseWorlds.length} noise worlds`);
        continue;
      }
      const count = arr.filter((p) => Array.isArray(p) && p.some((x) => x < alpha / K)).length;
      if (count !== block.noise_discoveries) {
        errors.push(`${where}: G3.${key} declares ${block.noise_discoveries} noise discoveries but recomputes ${count}`);
      }
      const gatePass = typeof g3.k === 'number' ? count <= g3.k : true;
      if (typeof block.pass === 'boolean' && block.pass !== gatePass) {
        errors.push(`${where}: G3.${key}.pass inconsistent with recomputed count ${count} / k=${g3.k}`);
      }
      // raw ↔ suite 逐世界一致性（D-0008）：数组值必须真的来自 raw，而不只是计数对得上。
      const rawKey = `${key}_p_values`;
      if (noiseWorlds.every((w) => Array.isArray(w[rawKey]))) {
        if (!sameNestedNumberArrays(arr, noiseWorlds.map((w) => w[rawKey]))) {
          errors.push(`${where}: G3.${key}.p_values_by_world does not match raw.worlds[].${rawKey} for the noise worlds (raw↔suite tamper)`);
        }
      } else {
        warnings.push(`${where}: G3.${key} cannot be bound to raw (world.${rawKey} missing — legacy raw)`);
      }
    }
  }

  // G4 KS 均匀性闸门
  const g4 = gates.G4;
  if (g4) {
    const threshold = typeof g4.p_threshold === 'number' ? g4.p_threshold : 0.01;
    const list = Array.isArray(g4.ks) ? g4.ks : [];
    if (!list.length) errors.push(`${where}: G4.ks missing`);
    for (const ks of list) {
      const samples = ks.samples;
      if (!Array.isArray(samples) || samples.length < 10) { errors.push(`${where}: G4 samples are too small to recompute`); continue; }
      const n = samples.length;
      const xs = samples.slice().sort((a, b) => a - b);
      let D = 0;
      for (let i = 0; i < n; i++) D = Math.max(D, (i + 1) / n - xs[i], xs[i] - i / n);
      if (typeof ks.D === 'number' && Math.abs(ks.D - D) > 1e-9) {
        errors.push(`${where}: G4 D declared ${ks.D} but recomputes ${D.toFixed(6)}`);
      }
      const lambda = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * D;
      let pAsym = 0;
      for (let k = 1; k <= 100; k++) pAsym += 2 * Math.pow(-1, k - 1) * Math.exp(-2 * k * k * lambda * lambda);
      pAsym = Math.min(1, Math.max(0, pAsym));
      if (typeof ks.p_value === 'number' && Math.abs(ks.p_value - pAsym) > 0.02) {
        errors.push(`${where}: G4 p_value declared ${ks.p_value} but asymptotic recompute ${pAsym.toFixed(4)}`);
      }
      const pass = pAsym >= threshold;
      if (typeof ks.pass === 'boolean' && ks.pass !== pass) {
        errors.push(`${where}: G4.pass for ${ks.transform ?? '?'}/mech${ks.mechanism ?? '?'} inconsistent with recomputed p ${pAsym.toFixed(4)}`);
      }
      // raw ↔ suite 逐世界一致性（D-0008）：样本必须等于 raw 中 class != power_k 的该 transform p 值。
      const sampleKey = `${ks.transform}_p_values`;
      if (worlds.length > 0 && worlds.every((w) => Array.isArray(w[sampleKey])) && Number.isInteger(ks.mechanism)) {
        const expected = worlds
          .filter((w) => w.class !== `power_${ks.mechanism}`)
          .map((w) => w[sampleKey][ks.mechanism - 1]);
        if (!sameNumberArray(samples, expected)) {
          errors.push(`${where}: G4 ${ks.transform}/mech${ks.mechanism} samples do not match raw.worlds[].${sampleKey} for class != power_${ks.mechanism} (raw↔suite tamper)`);
        }
      } else {
        warnings.push(`${where}: G4 ${ks.transform ?? '?'}/mech${ks.mechanism ?? '?'} cannot be bound to raw (${sampleKey} missing — legacy raw)`);
      }
    }
    if (typeof g4.pass === 'boolean') {
      const expected = list.length > 0 && list.every((ks) => ks.pass !== false);
      if (g4.pass !== expected) errors.push(`${where}: G4.pass inconsistent with its recomputed per-check results`);
    }
  }

  // G5 交叉实现闸门
  const g5 = gates.G5;
  if (g5) {
    const decisions = g5.cross_discovered_by_world;
    if (!Array.isArray(decisions) || decisions.length !== worlds.length) {
      errors.push(`${where}: G5.cross_discovered_by_world must cover all ${worlds.length} worlds`);
    } else {
      const tDecisions = worlds.map((w) => decideByEngine(w.p_values, 'identity', alpha, K));
      const matches = tDecisions.filter((v, i) => v === decisions[i]).length;
      const agreement = worlds.length ? matches / worlds.length : 0;
      if (typeof g5.agreement === 'number' && Math.abs(g5.agreement - agreement) > 0.005) {
        errors.push(`${where}: G5 agreement declared ${g5.agreement} but recomputes ${agreement.toFixed(4)}`);
      }
      const threshold = typeof g5.threshold === 'number' ? g5.threshold : 0.95;
      if (typeof g5.pass === 'boolean' && g5.pass !== (agreement >= threshold)) {
        errors.push(`${where}: G5.pass inconsistent with recomputed agreement ${agreement.toFixed(4)}`);
      }
      // raw ↔ suite 逐世界一致性（D-0008）：判定必须等于 raw.cross_p_values 按 alpha/K 的判定。
      if (worlds.length > 0 && worlds.every((w) => Array.isArray(w.cross_p_values))) {
        const expected = worlds.map((w) => w.cross_p_values.some((p) => typeof p === 'number' && p < alpha / K));
        if (!sameBoolArray(decisions, expected)) {
          errors.push(`${where}: G5.cross_discovered_by_world does not match raw.worlds[].cross_p_values decisions (raw↔suite tamper)`);
        }
      } else {
        warnings.push(`${where}: G5 cannot be bound to raw (world.cross_p_values missing — legacy raw)`);
      }
    }
  }

  // G6 判别矩阵闸门
  const g6 = gates.G6;
  if (g6) {
    const engines = g6.engines || {};
    const fdrMax = typeof g6.fdr_max === 'number' ? g6.fdr_max : (design.acceptance?.fdr_noise_max ?? 0.075);
    const powerMin = typeof g6.power_min === 'number' ? g6.power_min : (design.acceptance?.power_min ?? 0.8);
    if (!engines.E0) errors.push(`${where}: G6.engines.E0 is required`);
    const verdicts = {};
    for (const [name, spec] of Object.entries(engines)) {
      if (!spec || !ENGINE_TRANSFORMS.has(spec.transform)) {
        errors.push(`${where}: G6.engines.${name}.transform must be one of ${[...ENGINE_TRANSFORMS].join('/')}`);
        continue;
      }
      const noiseDisc = noiseWorlds.filter((w) => decideByEngine(w.p_values, spec.transform, alpha, K)).length;
      const powerDisc = powerWorlds.filter((w) => decideByEngine(w.p_values, spec.transform, alpha, K)).length;
      const fdr = noiseWorlds.length ? noiseDisc / noiseWorlds.length : 0;
      const power = powerWorlds.length ? powerDisc / powerWorlds.length : 0;
      const classes = new Map();
      for (const w of powerWorlds) if (typeof w.class === 'string') classes.set(w.class, (classes.get(w.class) || 0) + 1);
      let mechanismsOk = true;
      for (const cls of classes.keys()) {
        const m = /^power_(\d+)$/.exec(cls);
        if (!m) continue;
        const k = Number(m[1]);
        const hits = powerWorlds.filter((w) => w.class === cls && mechanismDetected(w, spec.transform, k, alpha, K)).length;
        if (hits / classes.get(cls) < powerMin) mechanismsOk = false;
      }
      const verdict = (fdr <= fdrMax && power >= powerMin && mechanismsOk) ? 'pass' : 'fail';
      verdicts[name] = verdict;
      if (spec.verdict !== verdict) {
        errors.push(`${where}: G6.engines.${name} declares ${spec.verdict} but recomputes ${verdict} (fdr=${fdr.toFixed(4)} power=${power.toFixed(4)} perMechanismOk=${mechanismsOk})`);
      }
    }
    if (typeof g6.pass === 'boolean') {
      const expected = verdicts.E0 === 'pass' && Object.entries(verdicts).every(([n, v]) => n === 'E0' || v === 'fail');
      if (g6.pass !== expected) errors.push(`${where}: G6.pass inconsistent with the recomputed discrimination matrix`);
    }
  }
}

/* ---------- probe dry run anchor + whole-rule family budget (D-0008) ---------- */
/*
 * D-0008：family_budget 与预注册时序原本是自述，事后重写 dryrun/design 仍可过卷。
 * 对新探针（design.dryrun.anchor_required === true）强制：
 *   1. probes/<id>-dryrun.json 必须被一条 probe-dryrun 事件锚定，且 payload_hash 等于当前文件字节；
 *   2. 时序：probe-freeze 事件 < probe-dryrun 事件 < raw 文件 mtime；
 *   3. design.family_budget 只许写预注册阈值，不许写 measured_*（否则冻结必然发生在干跑之后）；
 *   4. judge 从 dryrun.per_replica 重算整条规则口径 whole_rule = (E0 败于 G1–G5) ∪ (E4 漏网)，
 *      并与 dryrun.summary、result.family_budget、result.verdict 三方交叉校验。
 * 旧探针没有该标志：只做「measured_pass=false 时 verdict 不得为 pass」的通用一致性检查。
 */
const DRYRUN_EVENT_TYPE = 'probe-dryrun';
const DRYRUN_WHOLE_RULE_GATES = ['G1', 'G2', 'G3', 'G4', 'G5'];
const DRYRUN_BANNED_DESIGN_KEYS = ['measured_rate', 'measured_failures', 'measured_pass', 'measured_replicas'];

for (const file of walk(path.join(WS, 'probes'), (p) => p.endsWith('-result.json'))) {
  const where = rel(file, WS);
  const result = readJsonSafe(file);
  if (!result) continue;
  const probeId = result.probe_id;
  if (!probeId) continue;
  const design = readJsonSafe(path.join(WS, 'probes', `${probeId}-design.json`));
  if (!design) continue;

  const resultFamilyBudget = result.family_budget;
  if (resultFamilyBudget && resultFamilyBudget.measured_pass === false && result.verdict === 'pass') {
    errors.push(`${where}: verdict "pass" contradicts family_budget.measured_pass=false (D-0008)`);
  }

  const anchorRequired = design.dryrun && design.dryrun.anchor_required === true;
  const dryrunFile = path.join(WS, 'probes', `${probeId}-dryrun.json`);
  const dryrunText = fs.existsSync(dryrunFile) ? readText(dryrunFile) : null;
  const dryrunFileHash = dryrunText === null ? null : sha256(dryrunText);
  const dryrunAnchors = historyEvents.filter((ev) => ev && ev.type === DRYRUN_EVENT_TYPE &&
    ev.payload_path === rel(dryrunFile, WS) && ev.payload_hash === dryrunFileHash);

  if (!anchorRequired) {
    if (dryrunText !== null && dryrunAnchors.length === 0) {
      warnings.push(`${where}: probes/${probeId}-dryrun.json exists but is not anchored (legacy probe; new probes must set design.dryrun.anchor_required=true)`);
    }
    continue;
  }

  if (dryrunText === null) {
    errors.push(`${where}: design requires an anchored dry run but probes/${probeId}-dryrun.json is missing`);
    continue;
  }
  const dry = readJsonSafe(dryrunFile);
  if (!dry) { errors.push(`${where}: probes/${probeId}-dryrun.json is invalid JSON`); continue; }
  if (dryrunAnchors.length !== 1) {
    errors.push(`${where}: probes/${probeId}-dryrun.json must be anchored by exactly one probe-dryrun event whose payload_hash matches the current bytes (found ${dryrunAnchors.length})`);
    continue;
  }
  const dryAnchor = dryrunAnchors[0];
  if (dry.probe_id !== probeId) errors.push(`${where}: dry run probe_id ${dry.probe_id} != ${probeId}`);
  if (!Array.isArray(dry.per_replica) || !(dry.replicas > 0) || dry.per_replica.length !== dry.replicas) {
    errors.push(`${where}: dry run needs per_replica[] with length === replicas (mechanical whole-rule recomputation impossible)`);
    continue;
  }

  const designFamilyBudget = design.family_budget || {};
  for (const banned of DRYRUN_BANNED_DESIGN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(designFamilyBudget, banned)) {
      errors.push(`${where}: design.family_budget.${banned} is forbidden — design.json is frozen before the dry run, so it may only carry pre-registered thresholds (D-0008 timing deadlock)`);
    }
  }

  // D-0010：gate_pass 不许自述，必须能从逐 replica 的诊断数值重算。
  const designGates = design.gates || {};
  const gateNumber = (name, key) => (designGates[name] && typeof designGates[name][key] === 'number' ? designGates[name][key] : null);
  const kG1 = gateNumber('G1', 'k_G1');
  const g2Min = gateNumber('G2', 'threshold');
  const kG3 = gateNumber('G3', 'k') ?? kG1;
  const g4P = gateNumber('G4', 'p_threshold');
  const g5Min = gateNumber('G5', 'threshold');
  if ([kG1, g2Min, kG3, g4P, g5Min].some((v) => v === null)) {
    errors.push(`${where}: design.gates must expose k_G1 / G2.threshold / G3.k / G4.p_threshold / G5.threshold so gate_pass can be recomputed (D-0010)`);
  } else {
    for (const per of dry.per_replica) {
      const recomputed = {
        G1: typeof per.noise_discoveries === 'number' ? per.noise_discoveries <= kG1 : undefined,
        G2: typeof per.g2_min_rate === 'number' ? per.g2_min_rate >= g2Min : undefined,
        G3: (typeof per.m1_noise_discoveries === 'number' && typeof per.m2_noise_discoveries === 'number')
          ? (per.m1_noise_discoveries <= kG3 && per.m2_noise_discoveries <= kG3) : undefined,
        G4: typeof per.min_ks_p === 'number' ? per.min_ks_p > g4P : undefined,
        G5: typeof per.g5_agreement === 'number' ? per.g5_agreement >= g5Min : undefined,
      };
      for (const gate of Object.keys(recomputed)) {
        if (recomputed[gate] === undefined) {
          errors.push(`${where}: dry run replica ${per.r} lacks diagnostics to recompute ${gate} (D-0010)`);
          continue;
        }
        if (per.gate_pass && typeof per.gate_pass[gate] === 'boolean' && per.gate_pass[gate] !== recomputed[gate]) {
          errors.push(`${where}: dry run replica ${per.r} gate_pass.${gate}=${per.gate_pass[gate]} contradicts its own diagnostics (recomputed ${recomputed[gate]}) (D-0010)`);
        }
      }
      // G6 是判别矩阵：E0 的决策指标（G1 G2）+ E4 被拒。
      const g6 = recomputed.G1 === true && recomputed.G2 === true && per.e4_verdict === 'fail';
      if (per.gate_pass && typeof per.gate_pass.G6 === 'boolean' && per.gate_pass.G6 !== g6) {
        errors.push(`${where}: dry run replica ${per.r} gate_pass.G6=${per.gate_pass.G6} contradicts recomputed ${g6} (D-0010)`);
      }
    }
  }

  // D-0010：引擎字节必须与 design.engine_sha256 绑定。
  const enginePath = path.join(WS, 'probes', `${probeId}-engine.mjs`);
  if (!fs.existsSync(enginePath)) {
    errors.push(`${where}: probes/${probeId}-engine.mjs is missing — engine bytes cannot be bound to design.engine_sha256 (D-0010)`);
  } else {
    const engineHash = sha256(readText(enginePath));
    if (!design.engine_sha256) {
      errors.push(`${where}: design.engine_sha256 is required for an anchored probe — the frozen code must be pinned (D-0010)`);
    } else if (design.engine_sha256 !== engineHash) {
      errors.push(`${where}: design.engine_sha256 does not match probes/${probeId}-engine.mjs bytes (D-0010)`);
    }
    if (result.script_hash !== engineHash) errors.push(`${where}: result.script_hash does not match the engine bytes (D-0010)`);
  }

  const threshold = typeof designFamilyBudget.whole_rule_threshold === 'number' ? designFamilyBudget.whole_rule_threshold : 0.10;
  let familyFailures = 0;
  let e4Lucky = 0;
  let wholeFailures = 0;
  let shapeOk = true;
  const seen = new Set();
  for (const per of dry.per_replica) {
    if (!per || !Number.isInteger(per.r)) { errors.push(`${where}: dry run replica needs an integer r`); shapeOk = false; break; }
    if (seen.has(per.r)) { errors.push(`${where}: dry run duplicate replica index ${per.r}`); shapeOk = false; break; }
    seen.add(per.r);
    const gatePass = per.gate_pass || {};
    for (const g of DRYRUN_WHOLE_RULE_GATES) {
      if (typeof gatePass[g] !== 'boolean') { errors.push(`${where}: dry run replica ${per.r} gate_pass.${g} must be boolean`); shapeOk = false; }
    }
    if (typeof per.e4_verdict !== 'string') { errors.push(`${where}: dry run replica ${per.r} e4_verdict is required`); shapeOk = false; }
    if (!shapeOk) break;
    const familyFail = DRYRUN_WHOLE_RULE_GATES.some((g) => gatePass[g] === false);
    const lucky = per.e4_verdict === 'pass';
    if (familyFail) familyFailures++;
    if (lucky) e4Lucky++;
    if (familyFail || lucky) wholeFailures++;
    if (Array.isArray(per.family_failing) && (per.family_failing.length > 0) !== familyFail) {
      errors.push(`${where}: dry run replica ${per.r} family_failing disagrees with gate_pass`);
    }
    if (typeof per.whole_rule_fail === 'boolean' && per.whole_rule_fail !== (familyFail || lucky)) {
      errors.push(`${where}: dry run replica ${per.r} whole_rule_fail disagrees with recomputation`);
    }
  }
  if (!shapeOk) continue;
  if (seen.size !== dry.replicas) { errors.push(`${where}: dry run replica indices cover ${seen.size} of ${dry.replicas}`); continue; }

  const n = dry.replicas;
  const wholeRate = wholeFailures / n;
  const summary = dry.summary || {};
  const familySummary = summary.family_false_failure || {};
  if (familySummary.failures !== undefined && familySummary.failures !== familyFailures) {
    errors.push(`${where}: dry run summary family_false_failure.failures ${familySummary.failures} != recomputed ${familyFailures}`);
  }
  if (typeof familySummary.rate === 'number' && Math.abs(familySummary.rate - familyFailures / n) > 1e-9) {
    errors.push(`${where}: dry run summary family_false_failure.rate ${familySummary.rate} != recomputed ${(familyFailures / n).toFixed(6)}`);
  }
  if (typeof familySummary.pass === 'boolean' && familySummary.pass !== (familyFailures / n < threshold)) {
    errors.push(`${where}: dry run summary family_false_failure.pass inconsistent with recomputed rate`);
  }
  const e4Summary = summary.e4_false_pass || {};
  if (e4Summary.count !== undefined && e4Summary.count !== e4Lucky) {
    errors.push(`${where}: dry run summary e4_false_pass.count ${e4Summary.count} != recomputed ${e4Lucky}`);
  }
  const wholeSummary = summary.whole_rule || {};
  if (wholeSummary.failures !== undefined && wholeSummary.failures !== wholeFailures) {
    errors.push(`${where}: dry run summary whole_rule.failures ${wholeSummary.failures} != recomputed ${wholeFailures}`);
  }
  if (typeof wholeSummary.rate === 'number' && Math.abs(wholeSummary.rate - wholeRate) > 1e-9) {
    errors.push(`${where}: dry run summary whole_rule.rate ${wholeSummary.rate} != recomputed ${wholeRate.toFixed(6)}`);
  }
  if (typeof wholeSummary.pass === 'boolean' && wholeSummary.pass !== (wholeRate < threshold)) {
    errors.push(`${where}: dry run summary whole_rule.pass inconsistent with recomputed rate ${wholeRate.toFixed(6)} vs threshold ${threshold}`);
  }

  if (!resultFamilyBudget) {
    errors.push(`${where}: result.family_budget is required for an anchored dry run`);
  } else {
    if (typeof resultFamilyBudget.whole_rule_measured_rate === 'number' &&
        Math.abs(resultFamilyBudget.whole_rule_measured_rate - wholeRate) > 1e-9) {
      errors.push(`${where}: result.family_budget.whole_rule_measured_rate ${resultFamilyBudget.whole_rule_measured_rate} != recomputed ${wholeRate.toFixed(6)}`);
    }
    if (resultFamilyBudget.whole_rule_measured_failures !== undefined &&
        resultFamilyBudget.whole_rule_measured_failures !== wholeFailures) {
      errors.push(`${where}: result.family_budget.whole_rule_measured_failures ${resultFamilyBudget.whole_rule_measured_failures} != recomputed ${wholeFailures}`);
    }
    if (typeof resultFamilyBudget.whole_rule_pass === 'boolean' && resultFamilyBudget.whole_rule_pass !== (wholeRate < threshold)) {
      errors.push(`${where}: result.family_budget.whole_rule_pass inconsistent with recomputed rate`);
    }
    if (typeof resultFamilyBudget.measured_pass === 'boolean' && resultFamilyBudget.measured_pass !== (wholeRate < threshold)) {
      errors.push(`${where}: result.family_budget.measured_pass must equal (whole-rule rate < ${threshold})`);
    }
    if (resultFamilyBudget.whole_rule_measured_replicas !== undefined && resultFamilyBudget.whole_rule_measured_replicas !== n) {
      errors.push(`${where}: result.family_budget.whole_rule_measured_replicas != dry run replicas`);
    }
  }

  if (wholeRate >= threshold && result.verdict !== 'fail') {
    errors.push(`${where}: verdict "${result.verdict}" contradicts whole-rule family false-failure ${wholeFailures}/${n} = ${wholeRate.toFixed(4)} >= ${threshold} (D-0009)`);
  }

  if (result.dryrun_seq !== dryAnchor.seq) errors.push(`${where}: result.dryrun_seq ${result.dryrun_seq} != anchored probe-dryrun seq ${dryAnchor.seq}`);
  if (result.dryrun_hash !== dryAnchor.hash) errors.push(`${where}: result.dryrun_hash does not match the anchored probe-dryrun event`);

  const freezeEvent = historyEvents.find((ev) => ev && ev.seq === result.frozen_seq);
  if (!freezeEvent) {
    errors.push(`${where}: result.frozen_seq ${result.frozen_seq} is not on the chain`);
  } else {
    const freezeTime = Date.parse(freezeEvent.at);
    const dryrunTime = Date.parse(dryAnchor.at);
    if (!(freezeTime < dryrunTime)) {
      errors.push(`${where}: probe-freeze event (${freezeEvent.at}) is not earlier than the probe-dryrun event (${dryAnchor.at}) — the frozen code did not precede the dry run`);
    }
    const rawFile = path.join(WS, 'probes', `${probeId}-raw.json`);
    if (fs.existsSync(rawFile)) {
      const rawMtime = fs.statSync(rawFile).mtimeMs;
      if (!(freezeTime < rawMtime)) {
        errors.push(`${where}: probe-freeze event (${freezeEvent.at}) is not earlier than the raw file mtime — pre-registration does not precede data`);
      }
      if (!(dryrunTime < rawMtime)) {
        errors.push(`${where}: probe-dryrun event (${dryAnchor.at}) is not earlier than the raw file mtime — the dry run did not precede the main data`);
      }
    }
  }
}

/* ---------- kills / cracks / reviews / inferences ---------- */
for (const file of walk(path.join(WS, 'kills'), (p) => /^K-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.kills++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.kill) validate(schemas.kill, doc, where, errors);
  requireFields(doc, ['kill_id', 'target', 'verdict', 'findings'], where, errors);
  if (!['kill', 'survive'].includes(doc.verdict)) errors.push(`${where}: verdict must be kill/survive`);
  if (!doc.checks) {
    warnings.push(`${where}: legacy kill card without the four checks (artifact/placebo/ICM/direction); new cards must set schema_version 2`);
  } else if (doc.schema_version >= 3) {
    // 第 5 道检查：omission 漏检审计（C-0006）
    const omission = doc.checks.omission;
    if (!omission || typeof omission !== 'object') {
      errors.push(`${where}: schema_version >= 3 requires checks.omission (blind-search omission audit) (C-0006)`);
    } else if (!['pass', 'fail', 'blocked'].includes(String(omission.verdict))) {
      errors.push(`${where}: checks.omission.verdict must be pass/fail/blocked (C-0006)`);
    }
  }
}

for (const file of walk(path.join(WS, 'map', 'cracks'), (p) => p.endsWith('.json'))) {
  counts.cracks++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.crack) validate(schemas.crack, doc, where, errors);
}

for (const file of walk(path.join(WS, 'writing', 'review'), (p) => p.endsWith('.json'))) {
  counts.reviews++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.review) validate(schemas.review, doc, where, errors);
  if (doc.reader_is_author === true) errors.push(`${where}: reader must not be the author`);
}

for (const file of walk(path.join(WS, 'inferences'), (p) => p.endsWith('.json'))) {
  counts.inferences++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.inference) validate(schemas.inference, doc, where, errors);
  if (Array.isArray(doc.premises) && doc.derivation_hash) {
    const expected = sha256(canonical({ premises: doc.premises, conclusion: doc.conclusion }));
    if (doc.derivation_hash !== expected) {
      errors.push(`${where}: derivation_hash does not match premises+conclusion (derivation chain changed?)`);
    }
  }
}

/* ---------- board ---------- */
const board = readJsonSafe(path.join(WS, 'team', 'board.json'));
if (!board) {
  errors.push('team/board.json: missing or invalid JSON');
} else {
  requireFields(board, ['campaign_id', 'goal_id', 'tasks'], 'team/board.json', errors);
  if (!board.goal_id) errors.push('team/board.json: goal_id must not be null — 一轮 campaign = 一个 goal');
  for (const id of board.tasks || []) {
    if (!taskIds.has(id)) errors.push(`team/board.json: task "${id}" has no card in team/tasks/`);
  }
}

/* ---------- scout coverage ledger（C-0006 防漏检机制） ---------- */
if (board && board.requires_scout === true) {
  const scoutPath = path.join(WS, 'sources', 'scout', `${board.campaign_id}-scout.json`);
  const where = rel(scoutPath, WS);
  const scout = readJsonSafe(scoutPath);
  if (!scout) {
    errors.push(`${where}: missing scout coverage ledger — an empirical campaign may not claim "no primary data" without it (C-0006)`);
  } else {
    requireFields(scout, ['schema', 'campaign_id', 'libraries', 'exposure_synonyms', 'snowballing'], where, errors);
    if (scout.campaign_id !== board.campaign_id) {
      errors.push(`${where}: campaign_id ${scout.campaign_id} != board campaign ${board.campaign_id}`);
    }
    const libs = Array.isArray(scout.libraries) ? scout.libraries : [];
    if (libs.length < 2) errors.push(`${where}: at least 2 independent primary libraries are required (C-0006)`);
    const libIds = libs.map((l) => String(l && l.id || '').toLowerCase());
    if (!libIds.includes('clinicaltrials.gov')) errors.push(`${where}: libraries must include clinicaltrials.gov (structured trial API) (C-0006)`);
    if (!libIds.some((id) => ['pubmed', 'pmc', 'europepmc', 'pubmed/pmc'].includes(id))) {
      errors.push(`${where}: libraries must include pubmed/pmc/europepmc (C-0006)`);
    }
    for (const lib of libs) {
      if (!lib || typeof lib.id !== 'string') errors.push(`${where}: each library needs an id`);
      else if (!Array.isArray(lib.queries) || lib.queries.length === 0) errors.push(`${where}: library ${lib.id} must record its queries`);
    }
    const synonyms = Array.isArray(scout.exposure_synonyms) ? scout.exposure_synonyms.join(' ').toLowerCase() : '';
    for (const term of ['patch', 'gum', 'lozenge', 'sublingual', 'pouch', 'snus']) {
      if (!synonyms.includes(term)) errors.push(`${where}: exposure synonym spectrum must include "${term}" (C-0006)`);
    }
    const snow = Array.isArray(scout.snowballing) ? scout.snowballing : [];
    if (snow.length === 0) errors.push(`${where}: snowballing record is required — a review/HTA (e.g. src-0008) must be traced to its primary RCTs (C-0006)`);
    for (const entry of snow) {
      if (!entry || typeof entry.from_source !== 'string') { errors.push(`${where}: each snowballing entry needs from_source`); continue; }
      const refs = Array.isArray(entry.extracted_primary_refs) ? entry.extracted_primary_refs : [];
      if (refs.length === 0 && entry.exhausted !== true) {
        errors.push(`${where}: snowballing from ${entry.from_source} must extract primary refs or set exhausted=true with a note (C-0006)`);
      }
    }
  }
} else if (board && verifiedCount > 0) {
  warnings.push('team/board.json: verified evidence exists but requires_scout is not enabled — empirical campaigns must set requires_scout=true (C-0006)');
}

/* ---------- campaign-level sparse evidence guard（C-0006） ---------- */
if (verifiedCount > 0 && verifiedSparseCount === verifiedCount && evidenceWithResult > 0) {
  errors.push(`evidence: all ${verifiedCount} verified passports are sparse_underpowered — a campaign may not rest its core discrimination solely on sparse evidence (C-0006)`);
}

/* ---------- report ---------- */
const reportFor = taskFilter ? `report.${taskFilter}` : 'report';
const report = {
  schema: 'drwho.judge_report.v1',
  at: new Date().toISOString(),
  workspace: WS === ROOT ? '.' : WS,
  scope: taskFilter ? `task:${taskFilter}` : 'workspace',
  status: errors.length === 0 ? 'pass' : 'fail',
  counts,
  errors,
  warnings,
};
fs.mkdirSync(path.join(WS, 'judge'), { recursive: true });
fs.writeFileSync(path.join(WS, 'judge', `${reportFor}.json`), JSON.stringify(report, null, 2) + '\n', 'utf8');

console.log(`judge: ${report.status.toUpperCase()}  scope=${report.scope}  evidence=${counts.evidence} tools=${counts.tools} hypotheses=${counts.hypotheses} tasks=${counts.tasks} history=${counts.history} sources=${counts.sources} probes=${counts.probes} commitments=${counts.commitments} debts=${counts.debts} kills=${counts.kills} cracks=${counts.cracks} reviews=${counts.reviews} inferences=${counts.inferences}`);
for (const w of warnings) console.log('  warn  ' + w);
for (const e of errors) console.log('  error ' + e);
process.exit(errors.length === 0 ? 0 : 1);
