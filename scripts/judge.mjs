#!/usr/bin/env node
/**
 * DrWHO deterministic judge.
 * Final authority on artifacts, types, write scopes and the history hash chain.
 * Usage: node scripts/judge.mjs [--task T-0001] [--root <workspace>]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, readJson, readJsonSafe, readText, sha256, canonical, walk, rel,
  requireFields, isSha256,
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
const counts = { evidence: 0, tools: 0, hypotheses: 0, tasks: 0, history: 0, sources: 0 };
const errorsAt = (where, list) => list.forEach((m) => errors.push(`${where}: ${m}`));

const manifest = readJsonSafe(path.join(WS, 'team', 'manifest.json')) || { roles: {} };
const roleScopes = manifest.roles || {};

/* ---------- evidence passports ---------- */
const evidenceIndex = new Map();
for (const file of walk(path.join(WS, 'evidence'), (p) => p.endsWith('.json'))) {
  counts.evidence++;
  const doc = readJsonSafe(file);
  const where = rel(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }

  requireFields(doc, ['claim_id', 'text_span', 'locator', 'source_type', 'reliability', 'credibility', 'status'], where, errors);
  if (doc.claim_id) evidenceIndex.set(doc.claim_id, doc);

  if (doc.text_span !== undefined && (typeof doc.text_span !== 'string' || doc.text_span.length === 0)) {
    errors.push(`${where}: text_span must be a non-empty verbatim span`);
  }
  if (doc.locator) {
    requireFields(doc.locator, ['url', 'fetched_at'], `${where}.locator`, errors);
  }
  if (!/^[A-F]$/.test(String(doc.reliability))) errors.push(`${where}: reliability must be A-F`);
  if (!(Number.isInteger(doc.credibility) && doc.credibility >= 1 && doc.credibility <= 6)) {
    errors.push(`${where}: credibility must be an integer 1-6`);
  }
  if (doc.status === 'verified') {
    if (doc.recomputed_locally !== true) errors.push(`${where}: verified passport must set recomputed_locally=true`);
    if (!doc.recompute || !isSha256(doc.recompute.script_hash) || !isSha256(doc.recompute.result_hash)) {
      errors.push(`${where}: verified passport needs recompute.script_hash and recompute.result_hash`);
    }
  }
  if (doc.source_type === 'llm_generated' && doc.status !== 'hypothesis') {
    errors.push(`${where}: llm_generated evidence must stay status="hypothesis"`);
  }
}

/* ---------- tool cards ---------- */
const toolIds = new Set();
for (const file of walk(path.join(WS, 'tools', 'cards'), (p) => p.endsWith('.json'))) {
  counts.tools++;
  const doc = readJsonSafe(file);
  const where = rel(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireFields(doc, ['tool_id', 'measures', 'level', 'inputs', 'outputs', 'validity_domain', 'known_failure_modes', 'calibration', 'calibrated_at', 'version'], where, errors);
  if (doc.tool_id) toolIds.add(doc.tool_id);
  if (!['A_new_data', 'B_reencoding', 'C_inference', 'D_verification'].includes(doc.level)) {
    errors.push(`${where}: level must be one of A_new_data/B_reencoding/C_inference/D_verification`);
  }
  if (!doc.validity_domain || !doc.validity_domain.description) {
    errors.push(`${where}: validity_domain.description is required`);
  }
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
}

const registry = readJsonSafe(path.join(WS, 'tools', 'registry.json'));
if (registry && Array.isArray(registry.tools)) {
  for (const id of registry.tools) {
    if (!toolIds.has(id)) errors.push(`tools/registry.json: ${id} has no tool card`);
  }
}

/* ---------- hypotheses ---------- */
for (const file of walk(path.join(WS, 'hypotheses'), (p) => p.endsWith('.json'))) {
  counts.hypotheses++;
  const doc = readJsonSafe(file);
  const where = rel(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireFields(doc, ['hypothesis_id', 'type', 'statement', 'falsifiers', 'falsifier_hash'], where, errors);
  if (!['behavioral', 'institutional', 'data_artifact'].includes(doc.type)) {
    errors.push(`${where}: type must be behavioral/institutional/data_artifact`);
  }
  if (!Array.isArray(doc.falsifiers) || doc.falsifiers.length === 0) errors.push(`${where}: falsifiers must not be empty`);
  if (!isSha256(doc.falsifier_hash)) errors.push(`${where}: falsifier_hash must be sha256:<64 hex>`);
  if (Array.isArray(doc.support_refs)) {
    for (const ref of doc.support_refs) {
      const ev = evidenceIndex.get(ref);
      if (!ev) errors.push(`${where}: support_ref "${ref}" has no evidence passport`);
      else if (ev.status !== 'verified') errors.push(`${where}: support_ref "${ref}" is not verified`);
    }
  }
  if (doc.statement_refs) {
    errors.push(`${where}: statement_refs is forbidden — only verified evidence may support a hypothesis`);
  }
}

/* ---------- task cards + write scopes ---------- */
const tasksDir = path.join(WS, 'team', 'tasks');
for (const file of walk(tasksDir, (p) => p.endsWith('.json'))) {
  const doc = readJsonSafe(file);
  const where = rel(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (taskFilter && doc.task_id !== taskFilter) continue;
  counts.tasks++;
  requireFields(doc, ['task_id', 'type', 'owner_role', 'state', 'acceptance', 'write_scopes'], where, errors);

  const allowed = roleScopes[doc.owner_role] || [];
  for (const scope of doc.write_scopes || []) {
    const ok = allowed.some((prefix) => String(scope).startsWith(prefix));
    if (!ok) errors.push(`${where}: write scope "${scope}" is outside role ${doc.owner_role} (${allowed.join(', ') || 'none'})`);
  }
  if (doc.state === 'done' && doc.acceptance?.verdict !== 'pass') {
    errors.push(`${where}: task is done but acceptance.verdict is not "pass"`);
  }
}

/* ---------- history hash chain ---------- */
const historyFile = path.join(WS, 'history', 'events.jsonl');
if (fs.existsSync(historyFile)) {
  let prev = 'GENESIS';
  const lines = readText(historyFile).split(/\r?\n/).filter(Boolean);
  lines.forEach((line, i) => {
    counts.history++;
    let ev;
    try { ev = JSON.parse(line); } catch { errors.push(`history/events.jsonl:${i + 1}: invalid JSON`); return; }
    if (ev.prev_hash !== prev) errors.push(`history/events.jsonl:${i + 1}: prev_hash mismatch`);
    const expected = sha256(prev + canonical({ seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash }));
    if (ev.hash !== expected) errors.push(`history/events.jsonl:${i + 1}: hash mismatch`);
    if (ev.payload_path) {
      const payloadFile = path.join(WS, ev.payload_path);
      if (fs.existsSync(payloadFile)) {
        const actual = sha256(readText(payloadFile));
        if (actual !== ev.payload_hash) errors.push(`history/events.jsonl:${i + 1}: payload_hash does not match ${ev.payload_path}`);
      }
    }
    prev = ev.hash;
  });
}

/* ---------- sources ---------- */
for (const file of walk(path.join(WS, 'sources'), (p) => p.endsWith('.json'))) {
  counts.sources++;
  const doc = readJsonSafe(file);
  const where = rel(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireFields(doc, ['url', 'fetched_at', 'source_status'], where, errors);
  if (!['fetched', 'blocked', 'snippet'].includes(doc.source_status)) {
    errors.push(`${where}: source_status must be fetched/blocked/snippet`);
  }
}

/* ---------- report ---------- */
const report = {
  schema: 'drwho.judge_report.v1',
  at: new Date().toISOString(),
  workspace: WS === ROOT ? '.' : WS,
  status: errors.length === 0 ? 'pass' : 'fail',
  counts,
  errors,
  warnings,
};
fs.mkdirSync(path.join(WS, 'judge'), { recursive: true });
fs.writeFileSync(path.join(WS, 'judge', 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

console.log(`judge: ${report.status.toUpperCase()}  evidence=${counts.evidence} tools=${counts.tools} hypotheses=${counts.hypotheses} tasks=${counts.tasks} history=${counts.history} sources=${counts.sources}`);
for (const w of warnings) console.log('  warn  ' + w);
for (const e of errors) console.log('  error ' + e);
process.exit(errors.length === 0 ? 0 : 1);
