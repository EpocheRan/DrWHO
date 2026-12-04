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
import crypto from 'node:crypto';
import {
  ROOT, readJson, readJsonSafe, readText, sha256, canonical, walk, rel,
  requireFields, isSha256, validate, validateSchemaDefinition, inside,
} from './lib.mjs';
import { verifyToolCardSubstantive } from './tool-card-verify.mjs';
import { resolvePolicy } from './contracts/policy.mjs';
import { WorkspaceContext, verifyReleaseManifest, resolveCliWorkspace } from './core/workspace.mjs';
import { buildJudgeReport, writeReport } from './core/report.mjs';
import { validateLensRulePack, handlerFor } from './lenses/registry.mjs';
import { detectResultProtocol, validateV2Envelope } from './tools/protocol.mjs';
import { validateToolBinding, findEntry, entryMatchesCard } from './tools/registry-v2.mjs';
import { validateGovernance, checkBoardProjection } from './campaign/governance.mjs';
import { semanticDigest } from './tools/calibration.mjs';
import { classifyContrast, aggregateHypothesis, computeRateSnapshot } from './decision/states.mjs';
import { sePrior, mde80, powerAtTarget, powerBinary } from './power/mde.mjs';
import { compileContract, compileProjection, COMPILER_VERSION } from './campaign/compile-contract.mjs';
import { snrWeight, zResidual, logBF } from './rules/residual.mjs';
import { checkFamilyConvergence } from './rules/convergence.mjs';
import { qnorm } from './power/mde.mjs';
import { normalizedEntropy, powerForCandidate, isOpenCrack, countUnattackedHighValue } from './power/metrics.mjs';
import { validateDivergenceAgainstDrafts } from './rules/draft-divergence.mjs';
import { replaySpaceState, checkHighValueConservation } from './rules/space-topology.mjs';
import { checkClerkWorkspace, MANUSCRIPT_FILE } from './clerk/pack-workspace.mjs';
import { checkGadflyFidelity } from './clerk/gadfly.mjs';
import { resolveAnchor, manuscriptHash } from './clerk/manuscript.mjs';
import {
  probeInputPathFor, textSpanInputErrors, sourceIdentityKeys,
  evidenceLadderErrors, residualPriorErrors,
} from './rules/v801.mjs';
import {
  EPISTEMIC_TIERS, classifyEvidenceTier, assertTierStatus, deriveLineages, compositeEvidence,
  detectSameLineageInflation, capTier,
} from './rules/confidence-spectrum.mjs';
import { classifyShapeContrast, assertShapeRule } from './decision/shape.mjs';
import { auditSurpriseRounds } from './discovery/surprise.mjs';
import { SURPRISE_TRIGGERS } from './discovery/triggers.mjs';

const args = process.argv.slice(2);
const taskFilter = valueOf('--task');
const rootArg = valueOf('--root');
const reportArg = valueOf('--report');
let WS;
try {
  WS = resolveCliWorkspace({ rootArg, engineRoot: ROOT });
} catch (error) {
  console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`);
  process.exit(2);
}

function valueOf(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

const errors = [];
const warnings = [];
// Declared early: early artifact loops check policy versions before the full
// policy resolver runs after the history chain has been parsed.
let policyEntry = null;
const counts = { evidence: 0, tools: 0, hypotheses: 0, tasks: 0, history: 0, sources: 0, probes: 0, commitments: 0, debts: 0, kills: 0, cracks: 0, reviews: 0, inferences: 0, domains: 0, drafts: 0, matrices: 0, fingerprints: 0, bridges: 0, predictions: 0, spaces: 0, recon: 0, jumps: 0, tickets: 0, prefreeze: 0 };

let workspaceCtx = null;
try {
  workspaceCtx = WorkspaceContext.load({ engineRoot: ROOT, workspaceRoot: WS, mode: 'audit', reportPath: reportArg ? path.resolve(reportArg) : null });
  for (const problem of verifyReleaseManifest(ROOT, workspaceCtx.release)) {
    errors.push(`release/manifest.json: release_manifest_mismatch: ${problem}`);
  }
} catch (error) {
  errors.push(`release/manifest.json: release_manifest_mismatch: ${error.code || 'load_failed'}: ${error.message}`);
}
const errorsAt = (where, list) => list.forEach((m) => errors.push(`${where}: ${m}`));

const manifest = readJsonSafe(path.join(WS, 'team', 'manifest.json')) || { roles: {} };
const roleScopes = manifest.roles || {};

const schemaManifestPath = path.join(ROOT, 'schemas', 'manifest.json');
const schemaManifest = readJsonSafe(schemaManifestPath);
const schemaManifestFiles = new Map();
if (!schemaManifest) {
  errors.push('schemas/manifest.json: schema_missing_or_tampered — required schema manifest is missing or invalid');
} else {
  for (const entry of Array.isArray(schemaManifest.required) ? schemaManifest.required : []) {
    if (!entry || typeof entry.file !== 'string' || !isSha256(entry.bytes_sha256)) {
      errors.push('schemas/manifest.json: malformed required-schema entry');
      continue;
    }
    schemaManifestFiles.set(entry.file, entry.bytes_sha256);
    const abs = path.join(ROOT, 'schemas', entry.file);
    if (!fs.existsSync(abs)) {
      errors.push(`schemas/${entry.file}: schema_missing_or_tampered — required file is missing`);
      continue;
    }
    const actualBytes = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    if (actualBytes !== entry.bytes_sha256) {
      errors.push(`schemas/${entry.file}: schema_missing_or_tampered — bytes hash ${actualBytes} != manifest ${entry.bytes_sha256}`);
    }
  }
}

const schemas = {
  evidence: readJsonSafe(path.join(ROOT, 'schemas', 'evidence_passport.schema.json')),
  hypothesis: readJsonSafe(path.join(ROOT, 'schemas', 'hypothesis.schema.json')),
  tool: readJsonSafe(path.join(ROOT, 'schemas', 'tool_card.schema.json')),
  task: readJsonSafe(path.join(ROOT, 'schemas', 'task_card.schema.json')),
  commitment: readJsonSafe(path.join(ROOT, 'schemas', 'commitment.schema.json')),
  debt: readJsonSafe(path.join(ROOT, 'schemas', 'debt.schema.json')),
  kill: readJsonSafe(path.join(ROOT, 'schemas', 'kill.schema.json')),
  crack: readJsonSafe(path.join(ROOT, 'schemas', 'crack.schema.json')),
  review: readJsonSafe(path.join(ROOT, 'schemas', 'review.schema.json')),
  inference: readJsonSafe(path.join(ROOT, 'schemas', 'inference.schema.json')),
  domainLens: readJsonSafe(path.join(ROOT, 'schemas', 'domain_lens.schema.json')),
  matrix: readJsonSafe(path.join(ROOT, 'schemas', 'discrimination_matrix.schema.json')),
  bridge: readJsonSafe(path.join(ROOT, 'schemas', 'bridge.schema.json')),
  prediction: readJsonSafe(path.join(ROOT, 'schemas', 'prediction.schema.json')),
  constructionSpace: readJsonSafe(path.join(ROOT, 'schemas', 'construction_space.schema.json')),
  reconSnapshot: readJsonSafe(path.join(ROOT, 'schemas', 'recon_snapshot.schema.json')),
  clinicalReconV2: readJsonSafe(path.join(ROOT, 'schemas', 'clinical_recon_v2.schema.json')),
  jumpPortfolio: readJsonSafe(path.join(ROOT, 'schemas', 'jump_portfolio.schema.json')),
  freezeTicket: readJsonSafe(path.join(ROOT, 'schemas', 'freeze_ticket.schema.json')),
  prefreezeReview: readJsonSafe(path.join(ROOT, 'schemas', 'prefreeze_review.schema.json')),
  campaignGovernance: readJsonSafe(path.join(ROOT, 'schemas', 'campaign_governance.schema.json')),
  hypothesisSpec: readJsonSafe(path.join(ROOT, 'schemas', 'hypothesis_spec.schema.json')),
  clerkManifest: readJsonSafe(path.join(ROOT, 'schemas', 'clerk_manifest.schema.json')),
  discoveryReport: readJsonSafe(path.join(ROOT, 'schemas', 'discovery_report.schema.json')),
};
const SCHEMA_FILES = {
  evidence: 'evidence_passport.schema.json',
  hypothesis: 'hypothesis.schema.json',
  tool: 'tool_card.schema.json',
  task: 'task_card.schema.json',
  commitment: 'commitment.schema.json',
  debt: 'debt.schema.json',
  kill: 'kill.schema.json',
  crack: 'crack.schema.json',
  review: 'review.schema.json',
  inference: 'inference.schema.json',
  domainLens: 'domain_lens.schema.json',
  matrix: 'discrimination_matrix.schema.json',
  bridge: 'bridge.schema.json',
  prediction: 'prediction.schema.json',
  constructionSpace: 'construction_space.schema.json',
  reconSnapshot: 'recon_snapshot.schema.json',
  clinicalReconV2: 'clinical_recon_v2.schema.json',
  jumpPortfolio: 'jump_portfolio.schema.json',
  freezeTicket: 'freeze_ticket.schema.json',
  prefreezeReview: 'prefreeze_review.schema.json',
  campaignGovernance: 'campaign_governance.schema.json',
  hypothesisSpec: 'hypothesis_spec.schema.json',
  clerkManifest: 'clerk_manifest.schema.json',
  discoveryReport: 'discovery_report.schema.json',
};
for (const [name, schema] of Object.entries(schemas)) {
  const file = SCHEMA_FILES[name];
  if (!schema) {
    errors.push(`schemas/${file || name}: schema_missing_or_tampered — schema is missing or invalid JSON`);
    continue;
  }
  if (!schemaManifestFiles.has(file)) {
    errors.push(`schemas/${file}: schema_missing_or_tampered — schema is not declared in schemas/manifest.json`);
  }
  validateSchemaDefinition(schema, `schemas/${file}`, errors);
}
for (const file of schemaManifestFiles.keys()) {
  if (!Object.values(SCHEMA_FILES).includes(file)) {
    errors.push(`schemas/manifest.json: declares unknown required schema ${file}`);
  }
}

const registry = readJsonSafe(path.join(WS, 'tools', 'registry.json'));
const registeredTools = new Set(registry && Array.isArray(registry.tools) ? registry.tools : []);

/* ---------- board (parsed early: domain lens dispatch needs it) ---------- */
const board = readJsonSafe(path.join(WS, 'team', 'board.json'));

/* ---------- domain lenses（v6.2 改造一：声明式领域透镜） ----------
 * 内核只保留「所有科学都成立的认识论骨架」；学科方言（必填槽位、一级侦察源、
 * 证据卫生门、红队必检项）全部下沉到 domains/<domain_id>.json。
 * 未声明 board.domain_id 的历史战役回退到 legacy_v61：行为与 v6.1 完全一致。
 */
const lensIndex = new Map();
const DRAFT_SLOTS = ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'];
// v6.4.1：只有这个已经冻结、且两套字典逐项等价的 P22 矩阵可以保留旧字典；
// 新 v3 矩阵一律单轨，禁止同一语义在 legacy 与 dataset 两本字典里同时存在。
const LEGACY_V3_DUAL_DICT_MATRIX_IDS = new Set(['DM-P22-nicotine-oral-swallowing-closure']);

function groupingCore(spec) {
  if (!spec || typeof spec !== 'object') return null;
  const assignments = (Array.isArray(spec.term_assignments) ? spec.term_assignments : [])
    .filter((x) => x && x.term)
    .map((x) => [String(x.term).toLowerCase(), String(x.assigned_group || '')])
    .sort((a, b) => a[0].localeCompare(b[0]));
  const negatives = (Array.isArray(spec.negative_control_terms) ? spec.negative_control_terms : [])
    .map((x) => String(x).toLowerCase()).sort();
  return { zero_cell_rule: String(spec.zero_cell_rule || ''), assignments, negatives };
}

function groupingTerms(dm) {
  if (Number(dm.schema_version) >= 3) {
    const terms = new Set();
    for (const bucket of Array.isArray(dm.datasets_grouping) ? dm.datasets_grouping : []) {
      for (const a of Array.isArray(bucket.term_assignments) ? bucket.term_assignments : []) {
        if (a && a.term) terms.add(String(a.term).toLowerCase());
      }
      for (const t of Array.isArray(bucket.negative_control_terms) ? bucket.negative_control_terms : []) {
        terms.add(String(t).toLowerCase());
      }
      // excluded_with_reason is deliberately NOT part of the inference dictionary.
    }
    return terms;
  }
  const spec = dm.operational_grouping_spec || {};
  return new Set([
    ...(Array.isArray(spec.term_assignments) ? spec.term_assignments : []).map((a) => String(a && a.term).toLowerCase()),
    ...(Array.isArray(spec.negative_control_terms) ? spec.negative_control_terms : []).map((t) => String(t).toLowerCase()),
  ]);
}

function negativeControlCount(dm) {
  if (Number(dm.schema_version) >= 3) {
    const terms = new Set();
    for (const bucket of Array.isArray(dm.datasets_grouping) ? dm.datasets_grouping : []) {
      for (const t of Array.isArray(bucket.negative_control_terms) ? bucket.negative_control_terms : []) {
        terms.add(String(t).toLowerCase());
      }
    }
    return terms.size;
  }
  const spec = dm.operational_grouping_spec;
  return spec && Array.isArray(spec.negative_control_terms) ? spec.negative_control_terms.length : 0;
}
for (const file of walk(path.join(ROOT, 'domains'), (p) => /^[a-z][a-z0-9_]*\.json$/.test(path.basename(p)))) {
  counts.domains++;
  const where = rel(file, ROOT);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.domainLens) validate(schemas.domainLens, doc, where, errors);
  requireFields(doc, ['schema', 'domain_id', 'name', 'causal_ceiling', 'required_hypothesis_slots', 'scout_policy', 'evidence_hygiene', 'required_kill_checks'], where, errors);
  validateLensRulePack(doc, where, errors);
  if (doc.domain_id) {
    if (path.basename(file, '.json') !== doc.domain_id) errors.push(`${where}: file name must be ${doc.domain_id}.json`);
    if (lensIndex.has(doc.domain_id)) errors.push(`${where}: duplicate domain_id ${doc.domain_id}`);
    lensIndex.set(doc.domain_id, doc);
  }
}
const boardLens = board && board.domain_id ? lensIndex.get(board.domain_id) : null;
if (board && board.domain_id && !boardLens) {
  errors.push(`team/board.json: domain_id "${board.domain_id}" has no domains/${board.domain_id}.json (a campaign may not run under an undeclared lens)`);
}

/* ---------- v6.3：构造空间 / 表头探路 / 先验跳跃池（解析与闸门 2、3） ----------
 * 这三类工件是「问题发现内环」的产物，必须在任何结局提取之前就位：
 *   - map/spaces/SP-*.json        正交构造空间（覆盖防蒸发母表）
 *   - sources/recon/*-recon.json  零结局表头探路（禁止逐臂计数与效应量）
 *   - ledger/jumps/JP-*.json      ＞=6 个候选、四算子覆盖、JumpScore 可复算
 * 闸门 1/4/5/6 需要承诺卡/矩阵/护照索引，放在文末统一执行。
 */
const spaceIndex = new Map();
for (const file of walk(path.join(WS, 'map', 'spaces'), (p) => /^SP-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.spaces++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.constructionSpace) validate(schemas.constructionSpace, doc, where, errors);
  requireFields(doc, ['schema', 'space_id', 'domain_id', 'topic', 'axes', 'cells', 'updated_at'], where, errors);
  if (doc.space_id && path.basename(file, '.json') !== doc.space_id) errors.push(`${where}: file name must be ${doc.space_id}.json`);
  if (Array.isArray(doc.axes) && doc.axes.length < 3) errors.push(`${where}: axes has fewer than 3 orthogonal axes — a construction space needs at least 3`);
  const ids = new Set();
  for (const cell of Array.isArray(doc.cells) ? doc.cells : []) {
    if (cell && cell.cell_id) {
      if (ids.has(cell.cell_id)) errors.push(`${where}: duplicate cell_id ${cell.cell_id}`);
      ids.add(cell.cell_id);
    }
  }
  if (doc.space_id) spaceIndex.set(doc.space_id, { doc, where, ids });
  if (Number(doc.schema_version) >= 2) {
    try {
      replaySpaceState(doc);
      for (const err of checkHighValueConservation(doc)) errors.push(`${where}: ${err}`);
    } catch (e) {
      errors.push(`${where}: ${e.code || 'space_topology_invalid'}: ${e.message}`);
    }
  }
}

const RECON_LEAK_KEYS = /"(numAffected|affected|rr|or|rd|hr|p_value|ci95)"\s*:/i;
const RECON_RATIO_VS = /\b\d{1,6}\s*\/\s*\d{1,6}\b(?=[^"{}]{0,40}?\bvs\b)/i;
const RECON_EFFECT_STAT = /\b(RR|OR|RD|HR|p)\s*=\s*[-+]?\d/i;
const RECON_DIRECTION_WORDS = /\b(higher\s+than|lower\s+than|more\s+common\s+than)\b/i;
const reconDocs = [];
for (const file of walk(path.join(WS, 'sources', 'recon'), (p) => /-recon\.json$/.test(path.basename(p)))) {
  counts.recon++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireAcceptedVersion('recon_snapshot', doc, where);
  if (schemas.reconSnapshot) validate(schemas.reconSnapshot, doc, where, errors);
  const reconDomain = doc.domain_id || (doc.campaign_id === (board && board.campaign_id) ? board.domain_id : null);
  if (Number(doc.schema_version) >= 2 && reconDomain === 'clinical_rct' && schemas.clinicalReconV2) {
    validate(schemas.clinicalReconV2, doc, where, errors);
  }
  requireFields(doc, ['schema', 'recon_id', 'campaign_id', 'inspected_at', 'records', 'outcome_counts_inspected'], where, errors);
  if (doc.outcome_counts_inspected !== false) {
    errors.push(`${where}: outcome_counts_inspected must be false — the recon layer may only read headers`);
  }
  // 闸门 2：零结局泄漏。只看结构签名，不看「是否恰好出现某个数字」。
  const raw = readText(file);
  const leakHits = [];
  if (RECON_LEAK_KEYS.test(raw)) leakHits.push('outcome-count key');
  if (RECON_RATIO_VS.test(raw)) leakHits.push('a/b vs c/d pattern');
  if (RECON_EFFECT_STAT.test(raw)) leakHits.push('effect statistic');
  if (RECON_DIRECTION_WORDS.test(raw)) leakHits.push('cross-arm direction phrase');
  if (leakHits.length > 0) {
    errors.push(`${where}: recon_label_leak: ${leakHits.join(' + ')} — outcome counts, effect estimates and cross-arm directions are forbidden in sources/recon/ (v6.3)`);
  }
  reconDocs.push({ doc, where, file });
}

/* ---------- v6.4：锁前契约盲审单（PF-*） ---------- */
const prefreezeDocs = [];
for (const file of walk(path.join(WS, 'judge', 'prefreeze-reviews'), (p) => /^PF-.+\.json$/.test(path.basename(p)))) {
  counts.prefreeze++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.prefreezeReview) validate(schemas.prefreezeReview, doc, where, errors);
  requireFields(doc, ['schema', 'review_id', 'campaign_id', 'reviewer_role', 'checked_hashes', 'checks', 'verdict', 'reviewed_at'], where, errors);
  if (doc.review_id && path.basename(file, '.json') !== doc.review_id) errors.push(`${where}: file name must be ${doc.review_id}.json`);
  if (doc.verdict === 'ready_to_freeze') {
    for (const [name, verdict] of Object.entries(doc.checks || {})) {
      if (verdict !== 'pass') errors.push(`${where}: verdict is ready_to_freeze but checks.${name} is ${verdict}`);
    }
  }
  prefreezeDocs.push({ doc, where, file });
}

const jumpDocs = [];
for (const file of walk(path.join(WS, 'ledger', 'jumps'), (p) => /^JP-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.jumps++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.jumpPortfolio) validate(schemas.jumpPortfolio, doc, where, errors);
  requireFields(doc, ['schema', 'jump_id', 'campaign_id', 'space_ref', 'recon_ref', 'covered_operators', 'candidates', 'selected_question_id'], where, errors);
  if (doc.jump_id && path.basename(file, '.json') !== doc.jump_id) errors.push(`${where}: file name must be ${doc.jump_id}.json`);
  const candidates = Array.isArray(doc.candidates) ? doc.candidates : [];
  if (candidates.length < 6) errors.push(`${where}: ${candidates.length} candidate question(s) — v6.3 requires at least 6`);
  const ops = new Set((Array.isArray(doc.covered_operators) ? doc.covered_operators : []).map(String));
  for (const required of ['J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection', 'J4_voi_challenger']) {
    if (!ops.has(required)) errors.push(`${where}: covered_operators is missing ${required} (four prior-jump operators are mandatory)`);
  }
  const seen = new Set();
  for (const cand of candidates) {
    if (Number(doc.schema_version) >= 2) continue; // v2 走 §闸门 0b 的 DIGR 重算
    if (!cand || typeof cand !== 'object') continue;
    const id = String(cand.question_id || '?');
    if (seen.has(id)) errors.push(`${where}: duplicate question_id ${id}`);
    seen.add(id);
    const nums = ['V_voi', 'S_leverage', 'P_prior', 'F_recon', 'C_compute'];
    if (nums.every((k) => typeof cand[k] === 'number' && Number.isFinite(cand[k]))) {
      const expected = Number((cand.V_voi * cand.S_leverage * cand.P_prior * (cand.F_recon / cand.C_compute)).toFixed(6));
      const declared = cand.expected_jump_score;
      if (typeof declared !== 'number' || Math.abs(declared - expected) > 1e-5) {
        errors.push(`${where}: expected_jump_score mismatch for ${id}: declared ${declared}, recomputed ${expected}`);
      }
    } else {
      errors.push(`${where}: candidate ${id} is missing a numeric score factor (${nums.join('/')})`);
    }
  }
  if (Number(doc.schema_version) >= 2) {
    // v2：选中规则由闸门 0b 的 DIGR argmax 校验；此处不套用旧 JumpScore。
  } else {
  const selected = candidates.find((c) => c && String(c.question_id) === String(doc.selected_question_id));
  if (!selected) {
    errors.push(`${where}: selected_question_id ${doc.selected_question_id} is not among the candidates`);
  } else {
    if (selected.F_recon === 0) {
      errors.push(`${where}: selected_question_id has F_recon=0 — reconnaissance already proved the data wall; do not burn compute on it (v6.3)`);
    }
    if (selected.disposition && selected.disposition !== 'selected_primary') {
      errors.push(`${where}: selected_question_id ${selected.question_id} has disposition ${selected.disposition}, not selected_primary`);
    }
    const best = candidates
      .filter((c) => c && c.F_recon !== 0 && typeof c.expected_jump_score === 'number')
      .reduce((m, c) => Math.max(m, c.expected_jump_score), -Infinity);
    if (typeof selected.expected_jump_score === 'number' && selected.expected_jump_score < best - 1e-9) {
      errors.push(`${where}: selected_question_id ${selected.question_id} is not the highest-scoring non-pruned jump (${selected.expected_jump_score} < ${best})`);
    }
  }
  }
  jumpDocs.push({ doc, where });
}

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

/* ---------- campaign policy resolution（PR-03A） ----------
 * Legacy eligibility is engine-side only. A workspace that writes
 * campaign_policy: "legacy-p1" does not gain any authority.
 */
policyEntry = null;
try {
  policyEntry = resolvePolicy({ engineRoot: ROOT, board, historyEvents });
} catch (error) {
  errors.push(`team/board.json: ${error.code || 'policy_resolution_failed'}: ${error.message}`);
  policyEntry = {
    policy: { policy_id: 'unresolved', legacy: false, independence_required: false, allow_settlement: false, assurance_level: 'unknown' },
    source: 'unresolved',
    legacy_scope: null,
  };
}
if (policyEntry && policyEntry.policy && policyEntry.policy.legacy === true) {
  warnings.push(`policy: ${policyEntry.policy.policy_id} is a legacy audit policy; independence is degraded and settlement is not authorized by this report`);
}

/* ---------- v8 policy dispatch（必须在 policyEntry 解析之后定义） ---------- */
const isV8 = Boolean(policyEntry && policyEntry.policy && policyEntry.policy.policy_id === 'philosopher-v8');
const isV7Policy = Boolean(policyEntry && policyEntry.policy && policyEntry.policy.policy_id === 'full-v70');
const v8Params = (isV8 && policyEntry.policy.params) || {};
const v8DiscoveryParams = v8Params.discovery || {};
const v8ClerkParams = v8Params.clerk || {};
const v8DiscoveryMode = isV8 ? String((board && board.discovery_mode) || 'locked_decision') : null;
const v8Open = isV8 && v8DiscoveryMode === 'exploratory_open';
const v8Locked = isV8 && v8DiscoveryMode === 'locked_decision';
const clerkManifestV801 = isV8 ? readJsonSafe(path.join(WS, 'clerk_manifest.json')) : null;
const v801Strict = Boolean(isV8 && clerkManifestV801 && clerkManifestV801.engine_version === '8.0.1');
const explorationOpenedEvents = historyEvents.filter((ev) => ev && ev.type === 'exploration-opened');
const campaignOpenedEvent = board && board.campaign_id
  ? explorationOpenedEvents.filter((ev) => ev.payload_path === 'notebook/clerk/PREFREEZE-RECEIPT.md').slice(-1)[0] || null
  : null;
const discoveryReportPath = board && board.campaign_id ? path.join(WS, 'writing', `${board.campaign_id}-discovery.json`) : null;
const discoveryReport = discoveryReportPath && fs.existsSync(discoveryReportPath) ? readJsonSafe(discoveryReportPath) : null;
const discoveryReportWhere = discoveryReportPath ? rel(discoveryReportPath, WS) : 'writing/<campaign>-discovery.json';
function requireAcceptedVersion(kind, doc, where) {
  if (!policyEntry || !policyEntry.policy || policyEntry.source === 'unresolved') return;
  const accepted = policyEntry.policy.accepted_versions && policyEntry.policy.accepted_versions[kind];
  if (!Array.isArray(accepted)) {
    errors.push(`${where}: policy ${policyEntry.policy.policy_id} declares no accepted_versions for ${kind}`);
    return;
  }
  const version = doc && doc.schema_version !== undefined ? Number(doc.schema_version) : null;
  if (!accepted.includes(version)) {
    errors.push(`${where}: unsupported_artifact_version — ${kind} version ${version === null ? 'unversioned' : version} is not accepted by policy ${policyEntry.policy.policy_id}`);
  }
}
let frozenAllowedTools = null;
if (board && board.campaign_id) {
  const activeTicket = readJsonSafe(path.join(WS, 'judge', 'freeze-tickets', `${board.campaign_id}.json`));
  if (activeTicket && Array.isArray(activeTicket.allowed_tools)) frozenAllowedTools = activeTicket.allowed_tools;
}

/* ---------- evidence passports ---------- */
const evidenceIndex = new Map();
// v7：v6.3 的三道护照闸门（时序/去重/异常继承）对 v2 与 v3 同时生效。
// 旧的 `schema_version === 2` 会让 full-v641 的 v3 护照静默绕过（V7A-B）。
const isV2Plus = (doc) => !!doc && Number(doc.schema_version) >= 2;
const evidenceToolUses = [];
let verifiedCount = 0;
let verifiedSparseCount = 0;
let evidenceWithResult = 0;
const denominatorFamilies = new Map();
// 只把 evidence/CL-XXXX.json 当护照；重算脚本与其结果文件可以是任意名字，不被误判。
for (const file of walk(path.join(WS, 'evidence'), (p) => /^CL-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.evidence++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireAcceptedVersion('evidence_passport', doc, where);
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
    if (doc.tool_id && doc.recompute && typeof doc.recompute.result_path === 'string') {
      evidenceToolUses.push({ where, toolId: doc.tool_id, resultPath: doc.recompute.result_path, doc });
    }
    const bindingRequired = policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true;
    if (bindingRequired) {
      if (doc.passport_protocol !== 'drwho.evidence.tool-bindings.v1') {
        errors.push(`${where}: passport_protocol_missing — full campaigns require drwho.evidence.tool-bindings.v1`);
      }
      if (!Array.isArray(doc.tool_bindings) || doc.tool_bindings.length === 0) {
        errors.push(`${where}: tool_bindings_missing — full campaigns may not fall back to legacy tool identity`);
      } else {
        const roles = new Set();
        for (const binding of doc.tool_bindings) {
          for (const problem of validateToolBinding(ROOT, binding)) errors.push(`${where}: tool_binding_invalid: ${problem}`);
          if (binding && binding.role) roles.add(binding.role);
          if (frozenAllowedTools && !frozenAllowedTools.some((a) => a && a.tool_id === binding.tool_id
            && String(a.version) === String(binding.tool_version)
            && a.card_sha256 === binding.card_sha256
            && String(a.registry_epoch) === String(binding.registry_epoch))) {
            errors.push(`${where}: tool_epoch_outside_freeze_allowed_set — ${binding.tool_id}@${binding.tool_version} is not in the frozen allowed_tools`);
          }
        }
        if (!roles.has('inference') && !roles.has('verification')) {
          errors.push(`${where}: tool_bindings_need_verifier — extraction alone may not sign verified evidence`);
        }
      }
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

  // 证据卫生门（v6.2 改造一）：按护照声明的 domain_id 分发到对应透镜。
  // 未声明 domain_id 的存量护照 = legacy_v61，行为与 v6.1 的临床 2×2 完全一致。
  if (doc.status === 'verified') {
    verifiedCount++;
    const passportLens = doc.domain_id ? lensIndex.get(doc.domain_id) : null;
    if (doc.domain_id && !passportLens) {
      errors.push(`${where}: domain_id "${doc.domain_id}" has no domains/${doc.domain_id}.json`);
    }
    const hygiene = passportLens && passportLens.evidence_hygiene ? passportLens.evidence_hygiene : null;
    const mode = hygiene ? hygiene.mode : 'legacy_v61';
    if (mode === 'clinical_2x2' || mode === 'legacy_v61') {
      const minArmN = hygiene && typeof hygiene.min_arm_n === 'number' ? hygiene.min_arm_n : 20;
      const maxCiRatio = hygiene && typeof hygiene.max_ci_ratio === 'number' ? hygiene.max_ci_ratio : 10;
      const handler = handlerFor('clinical.sparse_2x2');
      let result = null;
      if (doc.recompute && typeof doc.recompute.result_path === 'string') {
        const resultFile = readInside(WS, doc.recompute.result_path);
        if (resultFile) result = readJsonSafe(resultFile.abs);
      }
      const findingsOut = handler ? handler.run({
        result, passport: doc, params: { min_arm_n: minArmN, max_ci_ratio: maxCiRatio },
      }) : [];
      const metadata = findingsOut.metadata || {};
      if (metadata.applicable) {
        evidenceWithResult++;
        if (metadata.expectedSparse === true) verifiedSparseCount++;
        for (const f of findingsOut) errors.push(`${where}: ${f.message}`);
      } else if (doc.sparse_underpowered !== undefined && typeof doc.sparse_underpowered !== 'boolean') {
        errors.push(`${where}: sparse_underpowered must be boolean when present`);
      }
    } else if (mode === 'accounting_identity') {
      if (typeof doc.denominator_rule !== 'string' || doc.denominator_rule.length < 4) {
        errors.push(`${where}: accounting_identity passports must declare denominator_rule (numerator/denominator caliber) (domain_lens)`);
      }
      if (hygiene.require_unit_dimension === true &&
          (typeof doc.unit_dimension !== 'string' || doc.unit_dimension.length === 0)) {
        errors.push(`${where}: accounting_identity passports must declare unit_dimension (stock vs flow, e.g. person-year) (domain_lens)`);
      }
      if (hygiene.forbid_mixed_denominator !== false && typeof doc.denominator_family === 'string') {
        const prev = denominatorFamilies.get(doc.denominator_family);
        if (prev && prev.rule !== doc.denominator_rule) {
          errors.push(`${where}: denominator_family "${doc.denominator_family}" is used with two different denominator_rule definitions (${prev.where} vs ${where}) — a cross-year series must lock one caliber (domain_lens)`);
        } else if (!prev) {
          denominatorFamilies.set(doc.denominator_family, { where, rule: doc.denominator_rule });
        }
      }
    } else if (mode === 'intervention_curve') {
      if (hygiene.require_ablation_baseline === true &&
          (typeof doc.ablation_baseline !== 'string' || doc.ablation_baseline.length < 2)) {
        errors.push(`${where}: intervention_curve passports must declare ablation_baseline (the do(X)=off reference) (domain_lens)`);
      }
    } else if (mode === 'case_specificity') {
      const minAnchors = typeof hygiene.min_specificity_anchors === 'number' ? hygiene.min_specificity_anchors : 3;
      if (!Array.isArray(doc.specificity_anchors) || doc.specificity_anchors.length < minAnchors) {
        errors.push(`${where}: case_specificity passports need at least ${minAnchors} specificity_anchors (anti-Barnum) (domain_lens)`);
      }
      if (hygiene.self_report_max_status === 'hypothesis' && doc.self_report === true) {
        errors.push(`${where}: self-report material must stay status="hypothesis" under case_specificity (domain_lens)`);
      }
    }
  }
  // v7 PR-08B：非临床透镜的可执行 handler（clinical 规则仍由上面的专用分支处理）。
  if (doc.status === 'verified') {
    const lensDoc = doc.domain_id ? lensIndex.get(doc.domain_id) : null;
    const rules = lensDoc && Array.isArray(lensDoc.rule_pack) ? lensDoc.rule_pack : [];
    const resultFile = doc.recompute && typeof doc.recompute.result_path === 'string'
      ? readInside(WS, doc.recompute.result_path) : null;
    const resultJson = resultFile ? readJsonSafe(resultFile.abs) : null;
    for (const rule of rules) {
      if (!rule || typeof rule.id !== 'string' || /^clinical\./.test(rule.id)) continue;
      const h = handlerFor(rule.id);
      if (!h) { errors.push(`${where}: lens handler ${rule.id} is not registered`); continue; }
      for (const f of h.run({ passport: doc, result: resultJson, params: rule.params || {} })) {
        errors.push(`${where}: ${f.message}`);
      }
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
const toolCardIndex = new Map();
const calibrationContracts = readJsonSafe(path.join(WS, 'tools', 'calibration', 'contracts.json')) || { contracts: [] };
const contractByTool = new Map((Array.isArray(calibrationContracts.contracts) ? calibrationContracts.contracts : []).map((c) => [c.tool_id, c]));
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
    toolCardIndex.set(doc.tool_id, doc);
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
  if (doc.tool_id && registeredTools.has(doc.tool_id)) {
    for (const issue of verifyToolCardSubstantive(doc, WS, { requireRegistered: true })) {
      errors.push(`${where}: ${issue}`);
    }
    if (policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true) {
      const contract = contractByTool.get(doc.tool_id);
      if (!contract) errors.push(`${where}: calibration_contract_missing — full campaigns require a semantic calibration contract`);
      else {
        if (contract.report !== doc.provenance?.calibration_report) errors.push(`${where}: calibration_contract_mismatch: report path`);
        if (contract.report_bytes_sha256 !== doc.provenance?.calibration_report_sha256) errors.push(`${where}: calibration_contract_mismatch: report bytes`);
        const reportAbs = path.join(WS, contract.report);
        if (!fs.existsSync(reportAbs)) errors.push(`${where}: calibration_contract_mismatch: report missing ${contract.report}`);
        else {
          const report = readJsonSafe(reportAbs);
          if (!report) errors.push(`${where}: calibration_contract_mismatch: report invalid JSON`);
          else if (semanticDigest(report) !== contract.report_semantic_digest) errors.push(`${where}: calibration_contract_mismatch: semantic digest`);
        }
      }
    }
  }
}

if (registry && Array.isArray(registry.tools)) {
  for (const id of registry.tools) {
    if (!/^TOOL-[0-9]{4}$/.test(String(id))) errors.push(`tools/registry.json: "${id}" is not a valid tool_id`);
    if (!toolIds.has(id)) errors.push(`tools/registry.json: ${id} has no tool card`);
  }
}

/* ---------- v6.4.1 · 护照 ↔ 工具有效域实质交叉校验 ---------- */
for (const use of evidenceToolUses) {
  const card = toolCardIndex.get(use.toolId);
  if (!card) {
    errors.push(`${use.where}: tool ${use.toolId} has no card; result mode cannot be checked (V641-TOOL-DOMAIN)`);
    continue;
  }
  if (card.validity_domain?.can_verify_passport !== true) {
    errors.push(`${use.where}: tool ${use.toolId} is a pure extractor (can_verify_passport=false) and cannot alone sign verified evidence (V641-TOOL-DOMAIN)`);
    continue;
  }
  const resultFile = readInside(WS, use.resultPath);
  if (!resultFile) continue;
  const resultJson = readJsonSafe(resultFile.abs);
  const protocol = detectResultProtocol(resultJson);
  if (resultJson && resultJson.tool_id && resultJson.tool_id !== use.toolId) {
    errors.push(`${use.where}: result_tool_id_mismatch — result says ${resultJson.tool_id}, passport says ${use.toolId}`);
  }
  const bindingRequired = policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true;
  if (protocol.error) {
    if (bindingRequired) errors.push(`${use.where}: ${protocol.error} — new campaigns require an identifiable v2 result protocol or registered legacy adapter`);
    else warnings.push(`${use.where}: legacy_result_mode_unknown — ${protocol.error}`);
    continue;
  }
  const allowed = Array.isArray(card.validity_domain?.allowed_result_modes) ? card.validity_domain.allowed_result_modes : [];
  if (!allowed.includes(protocol.mode)) {
    errors.push(`${use.where}: tool_validity_domain_mismatch — result structure "${protocol.mode}" is outside ${use.toolId} allowed_result_modes [${allowed.join(', ')}] (V641-TOOL-DOMAIN)`);
  }
  if (bindingRequired && protocol.legacy) {
    errors.push(`${use.where}: result_protocol_legacy_for_new_campaign — wrap the v1 result through a registered legacy-result-adapter`);
  }
  if (protocol.protocol === 'v2') {
    for (const problem of validateV2Envelope(resultJson, { tool_id: use.toolId, result_mode: protocol.mode })) {
      errors.push(`${use.where}: v2_result_envelope_invalid: ${problem}`);
    }
    if (resultJson.emitted_by === 'legacy-result-adapter') {
      const adapterMeta = readJsonSafe(path.join(ROOT, 'tools', 'adapters', 'legacy-result-adapter.json'));
      if (!adapterMeta) errors.push(`${use.where}: legacy_result_adapter_missing`);
      else {
        if (resultJson.adapter_version !== adapterMeta.version) errors.push(`${use.where}: adapter_version_mismatch`);
        if (resultJson.adapter_artifact_sha256 !== adapterMeta.artifact_sha256) errors.push(`${use.where}: adapter_artifact_hash_mismatch`);
        if (typeof resultJson.source_result_sha256 !== 'string') errors.push(`${use.where}: adapter_source_hash_missing`);
      }
    }
    const bindings = Array.isArray(use.doc.tool_bindings) ? use.doc.tool_bindings : [];
    const matching = bindings.find((b) => b && b.tool_id === use.toolId);
    if (bindingRequired && matching) {
      if (matching.result_mode !== resultJson.result_mode) errors.push(`${use.where}: binding_result_mode_mismatch`);
      if (matching.result_schema !== resultJson.result_schema) errors.push(`${use.where}: binding_result_schema_mismatch`);
    }
  }
}

/* ---------- hypotheses（v6.2：正式假说与草稿池物理隔离） ---------- */
const hypothesisIndex = new Map();
for (const file of walk(path.join(WS, 'hypotheses'), (p) => /^H-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.hypotheses++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireAcceptedVersion('hypothesis', doc, where);
  const isV2 = Number(doc.schema_version) >= 2; // v6.2/v6.4/v7 的结构化假说
  if (schemas.hypothesis) validate(schemas.hypothesis, doc, where, errors);
  requireFields(doc, ['hypothesis_id', 'statement', 'falsifiers', 'falsifier_hash'], where, errors);
  if (doc.hypothesis_id) hypothesisIndex.set(doc.hypothesis_id, { doc, where });

  if (!isV2) {
    // v1 存量（H-0001..H-0024）继续按博弈七字段校验，不改写、不重签。
    // 这里保持与 schema 校验相同的措辞，避免负测因错误文案变化而误判「换了个原因」。
    for (const field of ['type', 'agent', 'incentive', 'friction', 'proxy', 'horizon', 'sign']) {
      if (doc[field] === undefined || doc[field] === null) errors.push(`${where}: $.${field} is missing required "${field}"`);
    }
    if (!['behavioral', 'institutional', 'data_artifact'].includes(doc.type)) {
      errors.push(`${where}: type must be behavioral/institutional/data_artifact`);
    }
  }
  if (!Array.isArray(doc.falsifiers) || doc.falsifiers.length === 0) errors.push(`${where}: falsifiers must not be empty`);
  if (!isSha256(doc.falsifier_hash)) {
    errors.push(`${where}: falsifier_hash must be sha256:<64 hex>`);
  } else if (isV2) {
    // v2 的冻结对象是结构化证伪规格（含阈值与可达性），不是散文。
    if (Array.isArray(doc.falsifier_specs)) {
      const expected = sha256(canonical(doc.falsifier_specs));
      if (doc.falsifier_hash !== expected) {
        errors.push(`${where}: falsifier_hash does not match the falsifier_specs (thresholds or reachability changed after freezing?)`);
      }
    }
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
      // v6.2：若护照自己声明了透镜，则必须与假说的透镜一致（防止跨域证据混用）。
      // 未声明 domain_id 的存量护照（legacy_v61）继续可被引用，不做追溯改写。
      else if (isV2 && doc.domain_id && ev.domain_id && ev.domain_id !== doc.domain_id) {
        errors.push(`${where}: support_ref "${ref}" belongs to lens "${ev.domain_id}", not "${doc.domain_id}" — cross-domain evidence mixing is forbidden (domain_lens)`);
      }
    }
  }
  if (doc.statement_refs) errors.push(`${where}: statement_refs is forbidden — only verified evidence may support a hypothesis`);

  if (isV2) {
    // Statement 纯度锁：假说陈述严禁内嵌事后点估计/显著性，数值只准出现在 evidence/ 与 falsifier 阈值里。
    if (/\b(RR|OR|HR|p)\s*=\s*[0-9]/i.test(doc.statement) || /95%\s*CI/i.test(doc.statement)) {
      errors.push(`${where}: statement leaks posterior point estimates/CI — keep numeric results in evidence/ or falsifier thresholds`);
    }
    // 领域透镜专属槽位（V62-09）。
    if (doc.domain_id) {
      const lens = lensIndex.get(doc.domain_id);
      if (!lens) {
        errors.push(`${where}: domain_id "${doc.domain_id}" has no domains/${doc.domain_id}.json`);
      } else {
        for (const slot of lens.required_hypothesis_slots || []) {
          if (!doc.domain_slots || typeof doc.domain_slots[slot] !== 'string' || doc.domain_slots[slot].length < 2) {
            errors.push(`${where}: missing required domain slot "${slot}" for lens ${doc.domain_id} (domain_lens)`);
          }
        }
      }
    }
    // 裂缝引用必须真实存在（不许拿不存在的裂缝当解释力）。
    for (const cr of doc.crack_refs || []) {
      if (typeof cr === 'string' && !fs.existsSync(path.join(WS, 'map', 'cracks', `${cr}.json`))) {
        errors.push(`${where}: crack_ref "${cr}" has no map/cracks/${cr}.json`);
      }
    }
    // 证伪器可达性分级（v6.2 改造五）：future_dated 必须入账，全 impossible 必须降级为边界卡。
    const specs = Array.isArray(doc.falsifier_specs) ? doc.falsifier_specs : [];
    if (specs.length > 0 && specs.every((s) => s && s.reachability === 'impossible')) {
      if (doc.testability !== 'untestable_boundary') {
        errors.push(`${where}: all falsifiers impossible — must mark untestable_boundary and bind map/boundaries/B-XXXX.json (v6.2)`);
      }
    }
    if (doc.testability === 'untestable_boundary') {
      if (!doc.boundary_ref) {
        errors.push(`${where}: testability "untestable_boundary" requires boundary_ref`);
      } else if (!fs.existsSync(path.join(WS, 'map', 'boundaries', `${doc.boundary_ref}.json`))) {
        errors.push(`${where}: boundary_ref ${doc.boundary_ref} has no map/boundaries/${doc.boundary_ref}.json`);
      }
    }
    for (const spec of specs) {
      if (!spec || typeof spec !== 'object') continue;
      if (spec.reachability !== 'future_dated') continue;
      if (!spec.prediction_ref) {
        errors.push(`${where}: future_dated falsifier must bind ledger/predictions/PR-XXXX.json (falsifier ${spec.id || '?'}) (v6.2)`);
      } else if (!fs.existsSync(path.join(WS, 'ledger', 'predictions', `${spec.prediction_ref}.json`))) {
        errors.push(`${where}: future_dated falsifier must bind ledger/predictions/PR-XXXX.json — ${spec.prediction_ref} does not exist (falsifier ${spec.id || '?'}) (v6.2)`);
      }
    }
  }
}

/* ---------- Lakatosian supersedes（v6.2 改造三）：进步性问题转换，不许特设打补丁 ---------- */
for (const [id, { doc, where }] of hypothesisIndex.entries()) {
  if (!doc.supersedes) continue;
  const parent = hypothesisIndex.get(doc.supersedes);
  if (!parent) {
    errors.push(`${where}: supersedes "${doc.supersedes}" does not exist — a generation chain may not invent ancestors`);
    continue;
  }
  // 无环
  {
    const seen = new Set([id]);
    let cursor = parent.doc;
    while (cursor && cursor.supersedes) {
      if (seen.has(cursor.supersedes)) {
        errors.push(`${where}: supersedes chain contains a cycle through ${cursor.supersedes}`);
        break;
      }
      seen.add(cursor.supersedes);
      cursor = (hypothesisIndex.get(cursor.supersedes) || {}).doc;
    }
  }
  // 父节点必须已受挫：至少一条真实的反常（CR-* 裂缝或 K-* 击杀）。
  const anomalies = Array.isArray(doc.resolved_anomaly_refs) ? doc.resolved_anomaly_refs : [];
  const realAnomalies = anomalies.filter((a) => /^CR-[0-9]{4}$|^K-[0-9]{4}$/.test(String(a)));
  if (realAnomalies.length === 0) {
    errors.push(`${where}: supersedes requires resolved_anomaly_refs naming at least one real CR-* or K-* (what did the parent fail on?)`);
  }
  for (const a of realAnomalies) {
    const sub = String(a).startsWith('K-') ? 'kills' : 'map/cracks';
    if (!fs.existsSync(path.join(WS, sub, `${a}.json`))) errors.push(`${where}: resolved anomaly ${a} does not exist`);
  }
  // 解释力不退化：父假说的 support_refs 必须被保留，或由 boundary_partitions 显式分区说明。
  const parentSupport = Array.isArray(parent.doc.support_refs) ? parent.doc.support_refs : [];
  const retained = new Set([...(doc.retained_evidence_refs || []), ...(doc.support_refs || [])]);
  const partitions = doc.boundary_and_modulator && Array.isArray(doc.boundary_and_modulator.boundary_partitions)
    ? doc.boundary_and_modulator.boundary_partitions : [];
  const missing = parentSupport.filter((r) => !retained.has(r));
  if (missing.length > 0 && partitions.length === 0) {
    errors.push(`${where}: retained_evidence_refs missing parent support (${missing.join(', ')}) and boundary_and_modulator.boundary_partitions is empty — silently dropping the parent's evidence is a degenerating shift`);
  }
  if (missing.length > 0 && partitions.length > 0) {
    const partitionText = partitions.join(' ');
    const unexplained = missing.filter((r) => !partitionText.includes(r));
    if (unexplained.length > 0) {
      errors.push(`${where}: retained_evidence_refs missing parent support (${unexplained.join(', ')}) not named by any boundary partition`);
    }
  }
  if (!doc.mutation_type) {
    errors.push(`${where}: supersedes requires mutation_type (boundary_split / latent_modulator / unit_shift / functional_form)`);
  }
  // 超额新预言（防事后圆谎核心）：至少 1 条父假说没有的新预测，且带上可达证伪器。
  const parentText = JSON.stringify({
    falsifiers: parent.doc.falsifiers || [],
    specs: parent.doc.falsifier_specs || [],
    novel: parent.doc.novel_predictions || [],
    statement: parent.doc.statement || '',
  });
  const novels = (Array.isArray(doc.novel_predictions) ? doc.novel_predictions : [])
    .filter((x) => typeof x === 'string' && x.length >= 10 && !parentText.includes(x));
  const reachableNew = (Array.isArray(doc.falsifier_specs) ? doc.falsifier_specs : [])
    .some((s) => s && ['exists_now', 'collectable_in_campaign'].includes(s.reachability));
  if (novels.length === 0 || !reachableNew) {
    errors.push(`${where}: degenerating_ad_hoc_patch — supersedes must carry at least one novel_predictions entry absent from the parent and one exists_now/collectable_in_campaign falsifier`);
  }
}

/* ---------- 两相溯因（v6.2 改造二）：草稿池配额与判别矩阵 ---------- */
const draftsByCampaign = new Map();
for (const file of walk(path.join(WS, 'hypotheses', 'drafts'), (p) => /^HD-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.drafts++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  const draftShape = {
    type: 'object',
    required: ['draft_id', 'campaign_id', 'draft_slot', 'statement', 'mechanism'],
    properties: {
      draft_id: { type: 'string', pattern: '^HD-[0-9]{4}$' },
      campaign_id: { type: 'string', minLength: 2 },
      draft_slot: { type: 'string', enum: DRAFT_SLOTS },
      statement: { type: 'string', minLength: 10 },
      mechanism: { type: 'string', minLength: 10 },
    },
  };
  validate(draftShape, doc, where, errors);
  if (doc.draft_id && path.basename(file, '.json') !== doc.draft_id) errors.push(`${where}: file name must be ${doc.draft_id}.json`);
  const parts = where.split('/');
  if (doc.campaign_id && parts.length === 4 && parts[2] !== doc.campaign_id) {
    errors.push(`${where}: drafts must live in hypotheses/drafts/<campaign_id>/`);
  }
  if (doc.campaign_id) {
    if (!draftsByCampaign.has(doc.campaign_id)) draftsByCampaign.set(doc.campaign_id, []);
    draftsByCampaign.get(doc.campaign_id).push({ doc, where });
  }
}

const dmDocs = [];
for (const file of walk(path.join(WS, 'hypotheses', 'matrices'), (p) => /^DM-.+\.json$/.test(path.basename(p)))) {
  counts.matrices++;
  const where = rel(file, WS);
  const dm = readJsonSafe(file);
  if (!dm) { errors.push(`${where}: invalid JSON`); continue; }
  requireAcceptedVersion('discrimination_matrix', dm, where);
  if (schemas.matrix) validate(schemas.matrix, dm, where, errors);
  dmDocs.push({ doc: dm, where, file });
  requireFields(dm, ['schema', 'matrix_id', 'campaign_id', 'draft_count', 'regimes', 'rows', 'matrix_hash'], where, errors);
  if (Number(dm.schema_version) >= 3) {
    const hasLegacy = dm.operational_grouping_spec !== undefined && dm.operational_grouping_spec !== null;
    const hasV3 = Array.isArray(dm.datasets_grouping) && dm.datasets_grouping.length > 0;
    if (!hasV3) {
      errors.push(`${where}: v6.4 matrix must carry datasets_grouping; the legacy operational_grouping_spec is not a substitute (V641-DUAL-DICT)`);
    }
    if (hasLegacy && !LEGACY_V3_DUAL_DICT_MATRIX_IDS.has(dm.matrix_id)) {
      errors.push(`${where}: dual_grouping_dictionary — schema_version>=3 must use datasets_grouping only; operational_grouping_spec is restricted to the frozen P22 allowlist (V641-DUAL-DICT)`);
    }
    if (hasLegacy && LEGACY_V3_DUAL_DICT_MATRIX_IDS.has(dm.matrix_id) && hasV3) {
      const legacyCore = groupingCore(dm.operational_grouping_spec);
      const activeCore = dm.datasets_grouping.length === 1 ? groupingCore(dm.datasets_grouping[0]) : null;
      if (!activeCore || canonical(legacyCore) !== canonical(activeCore)) {
        errors.push(`${where}: legacy/v3 grouping dictionaries disagree — the P22 compatibility copy may not hide a second definition (V641-DUAL-DICT)`);
      }
    }
  }
  if (isSha256(dm.matrix_hash)) {
    const { matrix_hash: declaredHash, ...body } = dm;
    if (sha256(canonical(body)) !== declaredHash) {
      errors.push(`${where}: matrix_hash does not match the matrix body (freeze the matrix before looking at the data)`);
    }
  }
  const regimes = Array.isArray(dm.regimes) ? dm.regimes : [];
  const rows = Array.isArray(dm.rows) ? dm.rows : [];

  // 发散配额：草稿池必须真有 ≥6 条且覆盖四类认知槽（不许自报一个 draft_count）。
  const pool = draftsByCampaign.get(dm.campaign_id) || [];
  if (typeof dm.draft_count === 'number' && dm.draft_count !== pool.length) {
    errors.push(`${where}: draft_count ${dm.draft_count} != ${pool.length} files in hypotheses/drafts/${dm.campaign_id}/ (heterogeneous divergence quota)`);
  }
  const actualSlots = new Set(pool.map((p) => p.doc && p.doc.draft_slot).filter(Boolean));
  for (const slot of DRAFT_SLOTS) {
    if (!actualSlots.has(slot)) {
      errors.push(`${where}: draft pool must cover the "${slot}" slot (≥1 draft) — four cognitive slots are mandatory (v6.2)`);
    }
  }
  for (const ref of Array.isArray(dm.draft_refs) ? dm.draft_refs : []) {
    if (!fs.existsSync(path.join(WS, 'hypotheses', 'drafts', dm.campaign_id, `${ref}.json`))) {
      errors.push(`${where}: draft_ref ${ref} has no hypotheses/drafts/${dm.campaign_id}/${ref}.json`);
    }
  }

  // 行向量互异（V62-02）
  const vectors = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !Array.isArray(row.predictions)) continue;
    if (row.predictions.length !== regimes.length) {
      errors.push(`${where}: row ${row.hypothesis_id} has ${row.predictions.length} predictions but there are ${regimes.length} regimes`);
    }
    const h = hypothesisIndex.get(row.hypothesis_id);
    if (!h) errors.push(`${where}: row hypothesis ${row.hypothesis_id} has no hypotheses/${row.hypothesis_id}.json — only frozen hypotheses may enter a matrix`);
    else if (h.doc.campaign_id && dm.campaign_id && h.doc.campaign_id !== dm.campaign_id) {
      errors.push(`${where}: row ${row.hypothesis_id} belongs to campaign ${h.doc.campaign_id}, not ${dm.campaign_id}`);
    }
    vectors.push({ id: row.hypothesis_id, preds: row.predictions.map(String) });
  }
  for (let i = 0; i < vectors.length; i++) {
    for (let j = i + 1; j < vectors.length; j++) {
      if (vectors[i].preds.join('|') === vectors[j].preds.join('|')) {
        errors.push(`${where}: identical prediction vector between ${vectors[i].id} and ${vectors[j].id} — two stories predicting the same signs cannot be competing hypotheses (row uniqueness)`);
      }
    }
  }
  // C-1 对立判别硬锁（V62-03）：至少一对在可达情景上互斥（+ vs − 或 ± vs 0）。
  const reachableIdx = regimes.map((r, i) => (r && ['exists_now', 'collectable_in_campaign'].includes(r.reachability) ? i : -1)).filter((i) => i >= 0);
  let sharp = false;
  for (let i = 0; i < vectors.length && !sharp; i++) {
    for (let j = i + 1; j < vectors.length && !sharp; j++) {
      for (const k of reachableIdx) {
        const a = vectors[i].preds[k];
        const b = vectors[j].preds[k];
        const opposite = (a === '+' && b === '-') || (a === '-' && b === '+');
        const versusZero = ((a === '+' || a === '-') && b === '0') || ((b === '+' || b === '-') && a === '0');
        if (opposite || versusZero) { sharp = true; break; }
      }
    }
  }
  if (!sharp) {
    errors.push(`${where}: discrimination matrix lacks pairwise sharp contrast on a reachable regime (C-1) — the probe set cannot falsify either side`);
  }
}

// 草稿越权引用拦截（V62-01）：未晋升的 HD-* 不得进入结算、推导、击杀或报告。
for (const dir of ['inferences', 'kills', 'writing']) {
  for (const file of walk(path.join(WS, dir), (p) => p.endsWith('.json'))) {
    const raw = readText(file);
    if (/\bHD-[0-9]{4}\b/.test(raw)) {
      errors.push(`${rel(file, WS)}: references unpromoted draft hypothesis HD-* — promote via the discrimination matrix first`);
    }
  }
}

/* ---------- 去名词化指纹与跨界桥梁（v6.2 改造四） ---------- */
const fingerprintFiles = walk(path.join(WS, 'map', 'fingerprints'), (p) => /^FP-[0-9]{4}\.json$/.test(path.basename(p)));
const forbiddenTerms = [...new Set([
  ...(Array.isArray(board && board.forbidden_fingerprint_terms) ? board.forbidden_fingerprint_terms : []),
  ...(boardLens && Array.isArray(boardLens.forbidden_fingerprint_terms) ? boardLens.forbidden_fingerprint_terms : []),
].map((t) => String(t)).filter(Boolean))];
if (fingerprintFiles.length > 0 && forbiddenTerms.length === 0) {
  errors.push('team/board.json: forbidden_fingerprint_terms is required once map/fingerprints/ is populated — a structural fingerprint must declare which domain nouns it erased');
}
for (const file of fingerprintFiles) {
  counts.fingerprints++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  requireFields(doc, ['schema', 'fingerprint_id', 'source_cracks', 'forbidden_terms_checked', 'relational_signature'], where, errors);
  if (doc.schema !== 'drwho.fingerprint.v1') errors.push(`${where}: schema must be drwho.fingerprint.v1`);
  if (doc.fingerprint_id && path.basename(file, '.json') !== doc.fingerprint_id) errors.push(`${where}: file name must be ${doc.fingerprint_id}.json`);
  if (!Array.isArray(doc.forbidden_terms_checked) || doc.forbidden_terms_checked.length === 0) {
    errors.push(`${where}: forbidden_terms_checked must record which business nouns were erased`);
  }
  if (!doc.relational_signature || typeof doc.relational_signature !== 'object' || Array.isArray(doc.relational_signature) || Object.keys(doc.relational_signature).length === 0) {
    errors.push(`${where}: relational_signature must be a non-empty structural signature object`);
  }
  for (const cr of Array.isArray(doc.source_cracks) ? doc.source_cracks : []) {
    if (!fs.existsSync(path.join(WS, 'map', 'cracks', `${cr}.json`))) errors.push(`${where}: source_crack ${cr} has no map/cracks/${cr}.json`);
  }
  // 禁词扫描只覆盖语义载荷（relational_signature 等），不覆盖 forbidden_terms_checked 自身。
  const scanned = JSON.stringify({
    relational_signature: doc.relational_signature || {},
    structural_claims: doc.structural_claims || {},
    blind_recall_prompt: doc.blind_recall_prompt || '',
  }).toLowerCase();
  for (const term of forbiddenTerms) {
    if (scanned.includes(term.toLowerCase())) {
      errors.push(`${where}: domain noun leaked into structural fingerprint ("${term}") — erase the business vocabulary before the blind recall`);
    }
  }
}

for (const file of walk(path.join(WS, 'map', 'bridges'), (p) => /^BR-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.bridges++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.bridge) validate(schemas.bridge, doc, where, errors);
  requireFields(doc, ['schema', 'bridge_id', 'fingerprint_ref', 'crack_refs', 'source_domain', 'archetype_name', 'isomorphic_relations', 'anti_isomorphisms', 'imported_prediction'], where, errors);
  if (doc.schema !== 'drwho.bridge.v1') errors.push(`${where}: schema must be drwho.bridge.v1`);
  if (doc.bridge_id && path.basename(file, '.json') !== doc.bridge_id) errors.push(`${where}: file name must be ${doc.bridge_id}.json`);
  if (doc.fingerprint_ref && !fs.existsSync(path.join(WS, 'map', 'fingerprints', `${doc.fingerprint_ref}.json`))) {
    errors.push(`${where}: fingerprint_ref ${doc.fingerprint_ref} has no map/fingerprints/${doc.fingerprint_ref}.json — a bridge must start from an erased-noun fingerprint`);
  }
  for (const cr of Array.isArray(doc.crack_refs) ? doc.crack_refs : []) {
    if (!fs.existsSync(path.join(WS, 'map', 'cracks', `${cr}.json`))) errors.push(`${where}: crack_ref ${cr} has no map/cracks/${cr}.json`);
  }
  if (!Array.isArray(doc.isomorphic_relations) || doc.isomorphic_relations.length < 3) {
    errors.push(`${where}: isomorphic_relations requires at least 3 structural mappings (an archetype needs ≥3 shared relations)`);
  }
  if (!Array.isArray(doc.anti_isomorphisms) || doc.anti_isomorphisms.length < 2) {
    errors.push(`${where}: anti_isomorphisms requires at least 2 failure domains — a metaphor without its failure domain is not a bridge`);
  }
  if (typeof doc.imported_prediction !== 'string' || doc.imported_prediction.length < 12) {
    errors.push(`${where}: imported_prediction must export one testable prediction back into the home domain`);
  }
}

/* ---------- prediction ledger（v6.2 改造五）：到期预言必须入账 ---------- */
for (const file of walk(path.join(WS, 'ledger', 'predictions'), (p) => /^PR-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.predictions++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.prediction) validate(schemas.prediction, doc, where, errors);
  requireFields(doc, ['schema', 'prediction_id', 'family_id', 'campaign_id', 'hypothesis_id', 'due_date', 'metric_definition', 'authoritative_source', 'refute_condition', 'status'], where, errors);
  if (doc.prediction_id && path.basename(file, '.json') !== doc.prediction_id) errors.push(`${where}: file name must be ${doc.prediction_id}.json`);
  if (doc.due_date && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(doc.due_date)) errors.push(`${where}: due_date must be an ISO date (YYYY-MM-DD)`);
  const owner = doc.hypothesis_id ? hypothesisIndex.get(doc.hypothesis_id) : null;
  if (doc.hypothesis_id && !owner) errors.push(`${where}: hypothesis_id ${doc.hypothesis_id} has no hypotheses/${doc.hypothesis_id}.json`);
  if (owner) {
    const bound = (Array.isArray(owner.doc.falsifier_specs) ? owner.doc.falsifier_specs : [])
      .some((s) => s && s.prediction_ref === doc.prediction_id);
    if (!bound) errors.push(`${where}: prediction ${doc.prediction_id} is not bound by any falsifier_spec of ${doc.hypothesis_id} (orphan ledger entry)`);
  }
  if (['hit', 'miss_falsified'].includes(doc.status)) {
    if (!doc.settlement_evidence_ref) errors.push(`${where}: a settled prediction needs settlement_evidence_ref (${doc.status})`);
    else {
      const ev = evidenceIndex.get(doc.settlement_evidence_ref);
      if (!ev) errors.push(`${where}: settlement_evidence_ref ${doc.settlement_evidence_ref} has no evidence passport`);
      else if (ev.status !== 'verified') errors.push(`${where}: settlement_evidence_ref ${doc.settlement_evidence_ref} is not verified`);
    }
  }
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
      if (sha256(readText(abs)) !== a.hash) {
        const legacyAllowed = policyEntry && policyEntry.legacy_scope
          && Array.isArray(policyEntry.legacy_scope.allowed_findings)
          && policyEntry.legacy_scope.allowed_findings.includes('legacy_task_artifact_drift');
        if (legacyAllowed) warnings.push(`${where}: legacy_task_artifact_drift — input artifact ${a.path} changed after this historical task was closed; not rewritten`);
        else errors.push(`${where}: input artifact ${a.path} hash does not match its content`);
      }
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
const commitmentDocs = [];
for (const file of walk(path.join(WS, 'ledger', 'commitments'), (p) => p.endsWith('.json'))) {
  counts.commitments++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  commitmentDocs.push({ doc, where });
  requireAcceptedVersion('commitment', doc, where);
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
const sourceDocs = [];
for (const file of walk(path.join(WS, 'sources'), (p) => /(^|[\\/])src-[A-Za-z0-9-]+\.json$/.test(p))) {
  counts.sources++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  sourceDocs.push({ doc, where });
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
const killDocs = [];
for (const file of walk(path.join(WS, 'kills'), (p) => /^K-[0-9]{4}\.json$/.test(path.basename(p)))) {
  counts.kills++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  killDocs.push({ doc, where, file });
  requireAcceptedVersion('kill', doc, where);
  if (schemas.kill) validate(schemas.kill, doc, where, errors);
  requireFields(doc, ['kill_id', 'target', 'verdict', 'findings'], where, errors);
  if (!['kill', 'survive'].includes(doc.verdict)) errors.push(`${where}: verdict must be kill/survive`);
  if (!doc.checks) {
    warnings.push(`${where}: legacy kill card without the four checks (artifact/placebo/ICM/direction); new cards must set schema_version 2`);
  } else {
    if (doc.schema_version >= 3) {
      // 第 5 道检查：omission 漏检审计（C-0006）
      const omission = doc.checks.omission;
      if (!omission || typeof omission !== 'object') {
        errors.push(`${where}: schema_version >= 3 requires checks.omission (blind-search omission audit) (C-0006)`);
      } else if (!['pass', 'fail', 'blocked', 'weaken'].includes(String(omission.verdict))) {
        errors.push(`${where}: checks.omission.verdict must be pass/fail/blocked/weaken (C-0006)`);
      }
    }
    if (doc.schema_version >= 4) {
      // v6.2 改造五：2+N 透镜检查 + 真实可测分母（不再用全部假说稀释击杀率）。
      if (!doc.domain_id) {
        errors.push(`${where}: schema_version 4 requires domain_id (the 2+N checks are lens-specific)`);
      }
      const killLens = doc.domain_id ? lensIndex.get(doc.domain_id) : null;
      if (doc.domain_id && !killLens) errors.push(`${where}: domain_id "${doc.domain_id}" has no domains/${doc.domain_id}.json`);
      const requiredChecks = ['artifact', 'omission', ...((killLens && killLens.required_kill_checks) || [])]
        .filter((name) => name !== 'intra_source_completeness' || Number(doc.schema_version) >= 5);
      for (const name of requiredChecks) {
        if (!doc.checks[name] || typeof doc.checks[name] !== 'object') {
          errors.push(`${where}: schema_version 4 requires checks.${name} (2+N lens dispatch${killLens ? ` for ${doc.domain_id}` : ''})`);
        } else if (doc.checks[name].verdict !== undefined &&
                   !['pass', 'fail', 'blocked', 'weaken'].includes(String(doc.checks[name].verdict))) {
          errors.push(`${where}: checks.${name}.verdict must be pass/fail/blocked/weaken`);
        }
      }
      const kr = doc.kill_rate || {};
      const total = kr.testable_hypotheses_total;
      const killed = kr.hypotheses_killed;
      if (!Number.isInteger(total) || total < 1) {
        errors.push(`${where}: kill_rate.testable_hypotheses_total must be a positive integer (the denominator must be declared)`);
      } else {
        if (!Number.isInteger(killed) || killed < 0 || killed > total) {
          errors.push(`${where}: kill_rate.hypotheses_killed must be an integer between 0 and ${total}`);
        }
        if (typeof kr.rate === 'number' && typeof killed === 'number' && Math.abs(kr.rate - killed / total) > 1e-9) {
          errors.push(`${where}: kill_rate.rate ${kr.rate} != hypotheses_killed/testable_hypotheses_total (${killed}/${total})`);
        }
        if (Array.isArray(kr.testable_hypothesis_ids)) {
          if (kr.testable_hypothesis_ids.length !== total) {
            errors.push(`${where}: testable_hypothesis_ids has ${kr.testable_hypothesis_ids.length} entries but testable_hypotheses_total is ${total}`);
          }
          for (const id of kr.testable_hypothesis_ids) {
            const h = hypothesisIndex.get(id);
            if (!h) errors.push(`${where}: kill-rate denominator names ${id} which has no hypothesis card`);
            else if (h.doc.schema_version >= 2 && h.doc.testability === 'untestable_boundary') {
              errors.push(`${where}: kill-rate denominator includes ${id} which is marked untestable_boundary`);
            }
          }
        }
        for (const id of Array.isArray(kr.excluded_untestable_ids) ? kr.excluded_untestable_ids : []) {
          const h = hypothesisIndex.get(id);
          if (!h) errors.push(`${where}: excluded untestable ${id} has no hypothesis card`);
          else if (h.doc.testability !== 'untestable_boundary') {
            errors.push(`${where}: ${id} is excluded from the denominator but is not marked untestable_boundary`);
          }
        }
      }
    }
  }
}

/* ---------- v7 / PR-07B：kill v6 七态判定一致性（全部从 decision_inputs 重算） ---------- */
for (const { doc: kdoc, where: kw } of killDocs) {
  if (!(Number(kdoc.schema_version) >= 6)) continue;
  const inputs = Array.isArray(kdoc.decision_inputs) ? kdoc.decision_inputs : [];
  if (inputs.length === 0) errors.push(`${kw}: decision_inputs must not be empty`);
  const byHypothesis = new Map();
  for (const inp of inputs) {
    let res;
    try {
      res = classifyContrast(inp);
    } catch (e) {
      errors.push(`${kw}: ${e.code || 'decision_error'} at ${inp && inp.spec_id ? inp.spec_id : '?'}`);
      continue;
    }
    if (inp.contrast_state && inp.contrast_state !== res.state) {
      errors.push(`${kw}: contrast_state mismatch ${inp.hypothesis_id}/${inp.spec_id}: declared ${inp.contrast_state}, recomputed ${res.state}`);
    }
    const hid = String(inp.hypothesis_id || '');
    if (!byHypothesis.has(hid)) byHypothesis.set(hid, []);
    byHypothesis.get(hid).push({ spec_id: inp.spec_id, primary: inp.primary === true, state: res.state, regime_id: inp.regime_id });
  }
  const declaredStates = kdoc.hypothesis_states && typeof kdoc.hypothesis_states === 'object' ? kdoc.hypothesis_states : {};
  for (const [hid, rules] of byHypothesis.entries()) {
    const agg = aggregateHypothesis({ rules });
    const claimed = declaredStates[hid] && declaredStates[hid].state;
    if (claimed !== agg.state) {
      errors.push(`${kw}: hypothesis_state mismatch for ${hid}: declared ${claimed}, recomputed ${agg.state}`);
    }
    if (agg.state === 'inconclusive_underpowered') {
      const ok = (Array.isArray(kdoc.boundary_refs) ? kdoc.boundary_refs : []).some((ref) => {
        const b = readJsonSafe(path.join(WS, 'map', 'boundaries', `${ref}.json`));
        const listed = b && Array.isArray(b.affected_hypotheses)
          && b.affected_hypotheses.some((x) => x && x.hypothesis_id === hid);
        return listed && ['sample_size_wall', 'power_wall', 'insufficient_n'].includes(String(b.boundary_class));
      });
      if (!ok) errors.push(`${kw}: ${hid} is inconclusive_underpowered but no sample_size_wall boundary card names it (v7)`);
    }
  }
  let snapshot = null;
  try {
    snapshot = computeRateSnapshot(inputs);
  } catch (e) {
    errors.push(`${kw}: rate_snapshot_failed: ${e.code || e.message}`);
  }
  if (snapshot) {
    const declared = kdoc.discriminative_rates && typeof kdoc.discriminative_rates === 'object' ? kdoc.discriminative_rates : {};
    for (const level of ['contrast', 'hypothesis']) {
      const want = snapshot[level];
      const got = declared[level] && typeof declared[level] === 'object' ? declared[level] : {};
      if (want.not_estimable !== got.not_estimable) {
        errors.push(`${kw}: discriminative_rates.${level}.not_estimable declared ${got.not_estimable}, recomputed ${want.not_estimable}`);
      }
      if (!want.not_estimable) {
        if (Math.abs(Number(got.point) - Number(want.point)) > 1e-9) {
          errors.push(`${kw}: discriminative_rates.${level}.point declared ${got.point}, recomputed ${want.point}`);
        }
        if (typeof got.ci95_low !== 'number' || typeof got.ci95_high !== 'number') {
          errors.push(`${kw}: discriminative_rates.${level} must carry ci95_low/ci95_high`);
        }
      }
      if (Number(got.decided_count) !== want.decided_count) {
        errors.push(`${kw}: discriminative_rates.${level}.decided_count declared ${got.decided_count}, recomputed ${want.decided_count}`);
      }
    }
    if (snapshot.hypothesis.decided_count < 10) {
      warnings.push(`${kw}: decided_count < 10 — the rate is descriptive only and may not be used for a C-2 kill-rate exemption`);
    }
  }
  for (const inp of inputs.filter((x) => x && x.reachability !== 'exists_now')) {
    const refs = Array.isArray(kdoc.parked_refs) ? kdoc.parked_refs : [];
    const bound = refs.some((ref) => fs.existsSync(path.join(WS, 'ledger', 'predictions', `${ref}.json`)) || fs.existsSync(path.join(WS, ref)));
    if (!bound) errors.push(`${kw}: parked contrast ${inp.spec_id} needs parked_refs → ledger/predictions/PR-*.json`);
  }
}

/* ---------- v7 / PR-07B：promotion 契约（若存在 promotion.json 则必须自洽） ---------- */
for (const file of walk(path.join(WS, 'campaign'), (p) => path.basename(p) === 'promotion.json')) {
  const where = rel(file, WS);
  const promo = readJsonSafe(file);
  if (!promo) { errors.push(`${where}: invalid JSON`); continue; }
  requireFields(promo, ['schema', 'campaign_id', 'source_study', 'spec_path', 'spec_sha256', 'holdout_contrasts', 'power_report'], where, errors);
  if (promo.schema !== 'drwho.promotion.v1') errors.push(`${where}: schema must be drwho.promotion.v1`);
  const specPath = path.join(WS, String(promo.spec_path || ''));
  if (!inside(WS, specPath) || !fs.existsSync(specPath)) {
    errors.push(`${where}: promotion spec is missing or outside the workspace (${promo.spec_path})`);
  } else {
    if (sha256(readText(specPath)) !== promo.spec_sha256) errors.push(`${where}: promotion_artifact_drift — spec_sha256 does not match ${promo.spec_path}`);
    const spec = readJsonSafe(specPath);
    if (spec) {
      const commit = commitmentDocs.find((c) => c.doc && c.doc.campaign_id === promo.campaign_id);
      const exposed = new Set(Array.isArray(promo.outcome_exposed_datasets) ? promo.outcome_exposed_datasets : []);
      const targeted = new Set(commit && Array.isArray(commit.doc.targeted_datasets) ? commit.doc.targeted_datasets : []);
      for (const ds of targeted) {
        if (exposed.has(ds)) errors.push(`${where}: promotion_uses_exposed_outcome — ${ds} was inspected before promotion and may not be a prospective target`);
      }
      // power_report 必须能由 engine 从 spec 重算
      const report = Array.isArray(promo.power_report) ? promo.power_report : [];
      try {
        for (const r of (Array.isArray(spec.regimes) ? spec.regimes : []).filter((x) => x && x.reachability === 'exists_now' && x.prior_basis_only !== true)) {
          const p = r.power_inputs || r;
          const input = { metric_kind: r.metric_kind || 'continuous_mean', n1: p.n1, n2: p.n2, sigma_prior: p.sigma_prior, p0: p.p0 };
          const se = sePrior(input);
          const theta = Math.abs(r.theta_target || p.theta_target || 0);
          if (!(theta > 0)) throw new Error(`promotion_power_inputs_missing:${r.regime_id}`);
          const power = (r.metric_kind === 'binary_event_rate')
            ? powerBinary({ p0: p.p0, theta_target: theta, n1: p.n1, n2: p.n2 })
            : powerAtTarget({ theta_target: theta, se });
          const declared = report.find((x) => x && x.regime_id === r.regime_id);
          if (!declared) errors.push(`${where}: promotion_power_report_mismatch — missing ${r.regime_id}`);
          else if (Math.abs(Number(declared.power_at_target) - power) > 1e-9) {
            errors.push(`${where}: promotion_power_report_mismatch — ${r.regime_id} declared ${declared.power_at_target}, recomputed ${power}`);
          }
        }
      } catch (e) {
        errors.push(`${where}: ${e.code || 'promotion_power_invalid'}: ${e.message}`);
      }
    }
  }
}

const crackDocs = [];
for (const file of walk(path.join(WS, 'map', 'cracks'), (p) => p.endsWith('.json'))) {
  counts.cracks++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.crack) validate(schemas.crack, doc, where, errors);
  crackDocs.push({ doc, where });
  if (doc.status === 'bridged') {
    if (!doc.bridge_ref) {
      errors.push(`${where}: a bridged crack must name bridge_ref (no bridge, no closure)`);
    } else if (!fs.existsSync(path.join(WS, 'map', 'bridges', `${doc.bridge_ref}.json`))) {
      errors.push(`${where}: bridge_ref ${doc.bridge_ref} has no map/bridges/${doc.bridge_ref}.json`);
    } else {
      const br = readJsonSafe(path.join(WS, 'map', 'bridges', `${doc.bridge_ref}.json`));
      if (!br || !Array.isArray(br.crack_refs) || !br.crack_refs.includes(doc.crack_id)) {
        errors.push(`${where}: bridge ${doc.bridge_ref} does not list ${doc.crack_id} in crack_refs — closure must be mutual`);
      }
    }
  }
}

/* ---------- 裂缝积压逼合龙（v6.2 改造三 · 4.2） ----------
 * 消灭「32 条裂缝全躺着 open」的惰性均衡：只要本轮还有 schema_version 2 假说，
 * 且工作区存在 ≥2 条 open 裂缝，本轮假说集就必须有一条 role_in_set=synthesis，
 * 它同时关联 ≥2 条裂缝，并在 boundary_and_modulator 里给出符号切换条件。
 */
if (board) {
  const openCracks = crackDocs.filter((c) => c.doc && c.doc.status === 'open');
  const sessionHyps = [...hypothesisIndex.values()].filter((h) => Number(h.doc.schema_version) >= 2 && h.doc.campaign_id === board.campaign_id);
  if (sessionHyps.length > 0 && openCracks.length >= 2) {
    const syntheses = sessionHyps.filter((h) => h.doc.role_in_set === 'synthesis').filter((h) => {
      const refs = new Set(Array.isArray(h.doc.crack_refs) ? h.doc.crack_refs : []);
      const bm = h.doc.boundary_and_modulator || {};
      return refs.size >= 2 && typeof bm.switching_condition === 'string' && bm.switching_condition.length >= 4;
    });
    if (syntheses.length === 0) {
      errors.push(`team/board.json: campaign ${board.campaign_id} has ${openCracks.length} open cracks but no synthesis hypothesis — at least one role_in_set="synthesis" hypothesis must bind ≥2 cracks and give a switching_condition (v6.2 crack backlog gate)`);
    }
  }
}

for (const file of walk(path.join(WS, 'writing', 'review'), (p) => p.endsWith('.json'))) {
  counts.reviews++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  if (schemas.review) validate(schemas.review, doc, where, errors);
  if (doc.reader_is_author === true) errors.push(`${where}: reader must not be the author`);
  // v8：Reader 盲读门只在 locked_decision 结算时生效（exploratory_open 不结算）。
  const readerGate = Boolean(board && (board.campaign_policy === 'full-v70'
    || (board.campaign_policy === 'philosopher-v8' && board.discovery_mode === 'locked_decision')));
  if (readerGate && doc.recreated !== true) errors.push(`${where}: reader reconstruction failed — recreated must be true before settlement`);
  if (readerGate && doc.status !== undefined && doc.status !== 'pass') errors.push(`${where}: reader review status=${doc.status} — a failed/pending review cannot gate a settlement`);
  if (readerGate && doc.verdict !== undefined && !['recreated', 'pass'].includes(String(doc.verdict))) {
    const mismatches = Array.isArray(doc.mismatches) ? doc.mismatches : [];
    const onlyMetadata = mismatches.length > 0
      && mismatches.every((m) => m && m.affects_scientific_reconstruction === false);
    if (onlyMetadata) {
      warnings.push(`${where}: reader verdict=${doc.verdict} is metadata-only (all mismatches declare affects_scientific_reconstruction=false); fix before next archive, not a settlement blocker`);
    } else {
      errors.push(`${where}: reader verdict=${doc.verdict} — needs_correction/blocked reviews cannot gate a settlement`);
    }
  }
}

const inferenceDocs = [];
for (const file of walk(path.join(WS, 'inferences'), (p) => p.endsWith('.json'))) {
  counts.inferences++;
  const where = rel(file, WS);
  const doc = readJsonSafe(file);
  if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
  inferenceDocs.push({ doc, where, file });
  if (schemas.inference) validate(schemas.inference, doc, where, errors);
  const infVersion = Number(doc.schema_version || 1);
  if (infVersion < 2 && Array.isArray(doc.premises) && doc.derivation_hash) {
    const expected = sha256(canonical({ premises: doc.premises, conclusion: doc.conclusion }));
    if (doc.derivation_hash !== expected) {
      errors.push(`${where}: derivation_hash does not match premises+conclusion (derivation chain changed?)`);
    }
  }
  if (infVersion >= 2) {
    const freezeEv = historyEvents.find((ev) => ev && ev.type === 'campaign-freeze'
      && ev.payload_path === `judge/freeze-tickets/${doc.campaign_id}.json`);
    if (v8Open) {
      // v8 exploratory_open：没有冻结票据，freeze_seq 必须指向链上 exploration-opened 事件。
      if (!campaignOpenedEvent) {
        errors.push(`${where}: exploration_opened_missing — an exploratory_open campaign must first run historian.mjs open-exploration (v8)`);
      } else if (doc.freeze_seq !== campaignOpenedEvent.seq) {
        errors.push(`${where}: freeze_seq must equal the on-chain exploration-opened seq for exploratory_open (expected ${campaignOpenedEvent.seq}, got ${doc.freeze_seq})`);
      }
    } else if (!freezeEv || doc.freeze_seq !== freezeEv.seq) {
      errors.push(`${where}: freeze_seq must equal the on-chain campaign-freeze seq`);
    }
    const mask = readJsonSafe(path.join(WS, 'judge', `power-mask-${doc.campaign_id}.json`));
    for (const c of Array.isArray(doc.contrasts) ? doc.contrasts : []) {
      let expectedWeight = null;
      try { expectedWeight = snrWeight({ se: c.se, reference_effect: Math.max(Math.abs(c.theta_target), c.delta0) }); }
      catch (e) { errors.push(`${where}: ${e.code || 'residual_error'} at ${c.contrast_id || '?'}`); continue; }
      if (Math.abs(expectedWeight - c.info_weight) > 1e-12) {
        errors.push(`${where}: info_weight_mismatch ${c.contrast_id} declared ${c.info_weight}, recomputed ${expectedWeight}`);
      }
      const m = mask && Array.isArray(mask.regimes) ? mask.regimes.find((r) => r.regime_id === c.regime_id) : null;
      if (m && typeof m.theta_target === 'number' && Math.abs(m.theta_target - c.theta_target) > 1e-12) {
        errors.push(`${where}: theta_target_power_mask_mismatch ${c.contrast_id}`);
      }
    }
    for (const r of Array.isArray(doc.residuals) ? doc.residuals : []) {
      const c = (Array.isArray(doc.contrasts) ? doc.contrasts : []).find((x) => x.contrast_id === r.contrast_id);
      if (!c) { errors.push(`${where}: residual refers to unknown contrast ${r.contrast_id}`); continue; }
      try {
        const z = zResidual({ theta_hat: c.theta_hat, se: c.se, mu: r.mu, tau: r.tau });
        const bf = logBF({ theta_hat: c.theta_hat, se: c.se, mu: r.mu, tau: r.tau });
        if (Math.abs(z - r.z_residual) > 1e-12) errors.push(`${where}: z_residual_mismatch ${r.hypothesis_id}/${r.contrast_id}`);
        if (Math.abs(bf - r.log_bf) > 1e-9) errors.push(`${where}: log_bf_mismatch ${r.hypothesis_id}/${r.contrast_id}`);
      } catch (e) {
        errors.push(`${where}: ${e.code || 'residual_error'} at ${r.contrast_id || '?'}`);
      }
    }
    if (infVersion === 2) {
      if (Array.isArray(doc.contrasts) && Array.isArray(doc.residuals)
        && doc.derivation_hash !== sha256(canonical({ contrasts: doc.contrasts, residuals: doc.residuals }))) {
        errors.push(`${where}: derivation_hash mismatch (v2 residual tensor changed?)`);
      }
    } else if (infVersion >= 3) {
      // R3：v3 把锁后探索层与三角张量一并纳入派生哈希。
      const body = {
        contrasts: doc.contrasts,
        exploratory_contrasts: doc.exploratory_contrasts === undefined ? [] : doc.exploratory_contrasts,
        residuals: doc.residuals,
        triangulation: doc.triangulation === undefined ? {} : doc.triangulation,
      };
      if (doc.derivation_hash !== sha256(canonical(body))) {
        errors.push(`${where}: derivation_hash mismatch (v3 exploratory/triangulation tensor changed?)`);
      }
      // 锁后探索层：L2 拼图，不要求 power-mask 对齐，但必须有真实来源与层级。
      for (const ec of Array.isArray(doc.exploratory_contrasts) ? doc.exploratory_contrasts : []) {
        const ecWhere = `${where}: exploratory_contrast ${ec && ec.contrast_id ? ec.contrast_id : '?'}`;
        if (!ec || typeof ec !== 'object') { errors.push(`${ecWhere}: invalid entry`); continue; }
        if (ec.tier !== 'L2') errors.push(`${ecWhere}: l2_claim_in_confirmed_section — exploratory contrasts must be tier L2 (got ${ec.tier})`);
        if (!['post_freeze_exploratory', 'directional_signal'].includes(String(ec.status))) {
          errors.push(`${ecWhere}: tier_mismatch — exploratory contrast status must be post_freeze_exploratory`);
        }
        if (!ec.source_id || !fs.existsSync(path.join(WS, 'sources', `${ec.source_id}.json`))) {
          errors.push(`${ecWhere}: source_missing — ${ec.source_id || '(none)'} has no sources/${ec.source_id || '?'}.json`);
        }
      }
    }
  }
}

/* ---------- v7 / PR-10A：抗噪进化 + 收敛势函数（必须在 inferenceDocs 之后） ---------- */
{
  const powerMaskByCampaign = new Map();
  for (const file of walk(path.join(WS, 'judge'), (p) => /^power-mask-.+\.json$/.test(path.basename(p)))) {
    const mask = readJsonSafe(file);
    if (mask && typeof mask.campaign_id === 'string') powerMaskByCampaign.set(mask.campaign_id, mask);
  }
  const inferenceByCampaign = new Map();
  for (const { doc } of inferenceDocs) {
    if (doc.campaign_id && Number(doc.schema_version || 1) >= 2) inferenceByCampaign.set(doc.campaign_id, doc);
  }
  const policyParams = (policyEntry && policyEntry.policy && policyEntry.policy.params) || {};
  const residualParams = policyParams.residual || {};
  const alpha = typeof residualParams.alpha === 'number' ? residualParams.alpha : 0.05;
  for (const [id, { doc, where }] of hypothesisIndex.entries()) {
    if (!doc.supersedes || !(Number(doc.schema_version) >= 4)) continue;
    const inf = inferenceByCampaign.get(doc.campaign_id);
    if (!inf) { errors.push(`${where}: v4 supersedes requires inference v2 (no residual tensor, no evidence for anomaly)`); continue; }
    const mask = powerMaskByCampaign.get(doc.campaign_id);
    const anomalies = (Array.isArray(doc.resolved_anomaly_refs) ? doc.resolved_anomaly_refs : []).filter((a) => /^CR-[0-9]{4}$|^K-[0-9]{4}$/.test(String(a)));
    const parentRules = (Array.isArray(inf.residuals) ? inf.residuals : []).filter((r) => r.hypothesis_id === doc.supersedes);
    const zMin = qnorm(1 - alpha / Math.max(1, parentRules.length));
    let qualified = 0;
    for (const ref of anomalies) {
      const card = readJsonSafe(path.join(WS, String(ref).startsWith('K-') ? 'kills' : 'map/cracks', `${ref}.json`));
      const regimes = card && Array.isArray(card.regime_refs) ? card.regime_refs : [];
      for (const rid of regimes) {
        const c = (Array.isArray(inf.contrasts) ? inf.contrasts : []).find((x) => x.regime_id === rid);
        const res = parentRules.find((x) => c && x.contrast_id === c.contrast_id);
        const m = mask && Array.isArray(mask.regimes) ? mask.regimes.find((x) => x.regime_id === rid) : null;
        if (!c || !res || !m) continue;
        if (m.disposition === 'power_ok' && Math.abs(res.z_residual) >= zMin) qualified++;
      }
    }
    if (qualified === 0) {
      errors.push(`${where}: supersedes_on_underpowered_noise — no anomaly cell passes power_ok + multiplicity-adjusted z (m=${parentRules.length}, zMin=${zMin.toFixed(2)})`);
    }
    const inconclusive = anomalies.some((ref) => String(ref).startsWith('K-')
      && String((readJsonSafe(path.join(WS, 'kills', `${ref}.json`))?.hypothesis_states || {})[doc.supersedes]?.state || '').startsWith('inconclusive'));
    if (inconclusive) errors.push(`${where}: supersedes_on_inconclusive_kill — an underpowered cell may not justify a mechanism patch`);
  }
  const convergence = checkFamilyConvergence({ hypothesisIndex, inferenceByCampaign, policyParams });
  for (const item of convergence.degenerating) {
    errors.push(`${item.id}: degenerating_fragmentation — boundary_split chain ${item.chain.join(' -> ')} with monotonically falling ECS`);
  }
  for (const item of convergence.warnings) {
    warnings.push(`${item.id}: degenerating_fragmentation_risk — ECS dropped ${Math.round((1 - item.childEcs / item.parentEcs) * 100)}% vs ${item.parent}`);
  }
  for (const [id, { doc, where }] of hypothesisIndex.entries()) {
    if (!doc.convergence_claim || doc.convergence_claim.status !== 'progressive_synthesis') continue;
    const ok = convergence.progressive.some((x) => x.id === id);
    if (!ok) errors.push(`${where}: false_progressive_claim — ECS did not increase or the child is not a synthesis`);
  }
}

/* ---------- board（v6.2：domain_id 必填于新战役；历史 idle/P16 允许缺省） ---------- */
if (!board) {
  errors.push('team/board.json: missing or invalid JSON');
} else {
  requireFields(board, ['campaign_id', 'goal_id', 'tasks'], 'team/board.json', errors);
  if (!board.goal_id) errors.push('team/board.json: goal_id must not be null — 一轮 campaign = 一个 goal');
  for (const id of board.tasks || []) {
    if (!taskIds.has(id)) errors.push(`team/board.json: task "${id}" has no card in team/tasks/`);
  }
  const sessionHypotheses = [...hypothesisIndex.values()].filter((h) => Number(h.doc.schema_version) >= 2 && h.doc.campaign_id === board.campaign_id);
  if (!board.domain_id && sessionHypotheses.length > 0) {
    warnings.push('team/board.json: board has no domain_id while schema_version 2 hypotheses exist — the active lens cannot be dispatched for this campaign');
  }
  // 承诺卡必须与本轮透镜一致（v6.2 改造一）。
  if (board.domain_id) {
    const active = commitmentDocs.filter((c) => c.doc.campaign_id === board.campaign_id);
    for (const c of active) {
      if (c.doc.domain_id !== board.domain_id) {
        errors.push(`${c.where}: commitment must declare domain_id "${board.domain_id}" to match team/board.json (domain_lens)`);
      }
    }
  }
}

/* ---------- campaign governance + board projection（full policies only） ---------- */
if (board && policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true) {
  const governance = validateGovernance(WS, ROOT, board, errors);
  checkBoardProjection(WS, board, errors);
  if (governance && schemas.campaignGovernance) validate(schemas.campaignGovernance, governance, 'campaign/governance.json', errors);
}

/* ---------- 异构双模型编队（v6.2 改造六 / D-0002） ----------
 * manifest.independence.enforce_heterogeneous_critic 打开后：
 *  - 同一战役的 Skeptic / Reader 任务必须记录 model_route，且 provider+model 不得
 *    与 Abducer / Experimenter 相同（V62-12）；
 *  - 若环境暂时只有一条路由，board 必须显式声明 degraded_single_model=true 并
 *    关联一张未结债务卡（严禁静默同模型互审）。
 */
if (board && manifest.independence && manifest.independence.enforce_heterogeneous_critic === true
    && policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true) {
  const campaignTasks = taskDocs.filter((t) => (board.tasks || []).includes(t.doc.task_id));
  if (board.degraded_single_model === true) {
    const ref = board.degraded_single_model_ref;
    if (!ref) {
      errors.push('team/board.json: degraded_single_model requires degraded_single_model_ref pointing at an open debt card (D-0002)');
    } else {
      const debt = readJsonSafe(path.join(WS, 'ledger', 'debts', `${ref}.json`));
      if (!debt) errors.push(`team/board.json: degraded_single_model_ref ${ref} has no ledger/debts/${ref}.json`);
      else if (debt.status !== 'open') errors.push(`team/board.json: degraded_single_model_ref ${ref} is ${debt.status}, not an open debt — model homogeneity must stay visible`);
    }
  } else {
    // v8：哲人院建造者 / 牛虻与读者批评者；Clerk 是格式代理，不参与异构比较。
    const builders = campaignTasks.filter((t) => ['Abducer', 'Experimenter', 'Philosopher', 'Explorer', 'BridgeWeaver'].includes(t.doc.owner_role));
    const critics = campaignTasks.filter((t) => ['Skeptic', 'Reader', 'Gadfly'].includes(t.doc.owner_role));
    for (const c of critics) {
      const where = rel(c.file, WS);
      const route = c.doc.model_route;
      if (!route || typeof route !== 'object' || !route.provider || !route.model) {
        errors.push(`${where}: heterogeneous critic violation — ${c.doc.owner_role} task ${c.doc.task_id} must record model_route.provider+model`);
        continue;
      }
      const clash = builders.find((b) => b.doc.model_route &&
        b.doc.model_route.provider === route.provider && b.doc.model_route.model === route.model);
      if (clash) {
        errors.push(`${where}: heterogeneous critic violation — ${c.doc.owner_role} ${c.doc.task_id} shares model_route ${route.provider}/${route.model} with ${clash.doc.owner_role} ${clash.doc.task_id} (D-0002)`);
      }
    }
    for (const b of builders) {
      if (!b.doc.model_route) warnings.push(`${rel(b.file, WS)}: builder task has no model_route — heterogeneous review cannot be verified`);
    }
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
    const libIds = libs.map((l) => String(l && l.id || '').toLowerCase());
    if (boardLens) {
      // v6.2 改造一：侦察源改由透镜声明，彻底消除 D-0013 的临床硬编码。
      const policy = boardLens.scout_policy || {};
      const minLibs = typeof policy.min_libraries === 'number' ? policy.min_libraries : 2;
      if (libs.length < minLibs) {
        errors.push(`${where}: lens ${boardLens.domain_id} requires at least ${minLibs} independent primary libraries (domain_lens)`);
      }
      const aliases = policy.library_aliases && typeof policy.library_aliases === 'object' ? policy.library_aliases : {};
      for (const requiredLibrary of policy.required_libraries || []) {
        const req = String(requiredLibrary).toLowerCase();
        const alt = Array.isArray(aliases[requiredLibrary]) ? aliases[requiredLibrary].map((a) => String(a).toLowerCase()) : [];
        const present = libIds.some((id) => id.includes(req) || alt.some((a) => id.includes(a)));
        if (!present) {
          errors.push(`${where}: lens ${boardLens.domain_id} requires primary library "${requiredLibrary}"${alt.length ? ` (aliases: ${alt.join('/')})` : ''} (domain_lens)`);
        }
      }
    } else {
      if (libs.length < 2) errors.push(`${where}: at least 2 independent primary libraries are required (C-0006)`);
      if (!libIds.includes('clinicaltrials.gov')) errors.push(`${where}: libraries must include clinicaltrials.gov (structured trial API) (C-0006)`);
      if (!libIds.some((id) => ['pubmed', 'pmc', 'europepmc', 'pubmed/pmc'].includes(id))) {
        errors.push(`${where}: libraries must include pubmed/pmc/europepmc (C-0006)`);
      }
    }
    for (const lib of libs) {
      if (!lib || typeof lib.id !== 'string') errors.push(`${where}: each library needs an id`);
      else if (!Array.isArray(lib.queries) || lib.queries.length === 0) errors.push(`${where}: library ${lib.id} must record its queries`);
    }
    const synonyms = Array.isArray(scout.exposure_synonyms) ? scout.exposure_synonyms.join(' ').toLowerCase() : '';
    // 默认六词是 C-0006 给尼古丁 campaign 的防漏检下限；新暴露域（如饮料-结石、国考）在 board 上
    // 声明 required_exposure_terms 后按自己的谱系校验，无需伪造尼古丁同义词。
    // 透镜模式：board 声明 → 透镜声明 → 通用下限（≥3 个同义词）。
    const boardTerms = Array.isArray(board.required_exposure_terms) ? board.required_exposure_terms : [];
    const lensTerms = boardLens && boardLens.scout_policy && Array.isArray(boardLens.scout_policy.required_exposure_terms)
      ? boardLens.scout_policy.required_exposure_terms : [];
    const requiredTerms = boardTerms.length > 0
      ? boardTerms
      : (boardLens ? lensTerms : ['patch', 'gum', 'lozenge', 'sublingual', 'pouch', 'snus']);
    for (const raw of requiredTerms) {
      const term = String(raw).toLowerCase();
      if (!synonyms.includes(term)) errors.push(`${where}: exposure synonym spectrum must include "${term}" (C-0006)`);
    }
    if (boardLens && requiredTerms.length === 0 && (Array.isArray(scout.exposure_synonyms) ? scout.exposure_synonyms.length : 0) < 3) {
      errors.push(`${where}: lens ${boardLens.domain_id} requires at least 3 exposure synonyms (pin the spectrum with board.required_exposure_terms) (domain_lens)`);
    }
    const snow = Array.isArray(scout.snowballing) ? scout.snowballing : [];
    const snowballingRequired = boardLens
      ? !(boardLens.scout_policy && boardLens.scout_policy.require_snowballing === false)
      : true;
    if (snowballingRequired && snow.length === 0) {
      errors.push(`${where}: snowballing record is required — a review/HTA (e.g. src-0008) must be traced to its primary RCTs (C-0006)`);
    }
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

/* ================================================================== *
 * v6.3 六大闸门（只在 schema_version 2 / freeze_policy v6.3 的战役上生效；
 * P0–P19 存量工件没有 schema_version 2，一律走 v6.2 路径，行为不变）
 * ================================================================== */

/* ---------- 闸门 1 · 构造空间与覆盖防蒸发（V63-01 / V63-02） ---------- */
for (const { doc: c, where } of commitmentDocs) {
  if (c.schema_version !== 2) continue;
  const space = c.space_ref ? spaceIndex.get(c.space_ref) : null;
  if (!c.space_ref) {
    errors.push(`${where}: space_ref missing — a v6.3 commitment must bind a construction space`);
    continue;
  }
  if (!space) {
    errors.push(`${where}: space_ref "${c.space_ref}" missing (no map/spaces/${c.space_ref}.json)`);
    continue;
  }
  const targeted = new Set(Array.isArray(c.targeted_cells) ? c.targeted_cells : []);
  for (const cellId of targeted) {
    if (!space.ids.has(cellId)) errors.push(`${where}: targeted_cell "${cellId}" does not exist in ${c.space_ref}`);
  }
  const parked = new Map((Array.isArray(c.parked_high_value_cells) ? c.parked_high_value_cells : [])
    .map((p) => [String(p && p.cell_id), String(p && p.defer_reason || '')]));
  for (const cell of Array.isArray(space.doc.cells) ? space.doc.cells : []) {
    if (!cell || cell.high_value !== true || cell.status === 'verified') continue;
    if (targeted.has(cell.cell_id)) continue;
    const reason = parked.get(cell.cell_id);
    if (!reason || reason.length < 6) {
      errors.push(`${where}: high_value cell ${cell.cell_id} silently dropped from parked_high_value_cells — every unattacked high-value cell must be parked with a defer_reason (v6.3 coverage accounting)`);
    }
  }
}

/* ---------- 闸门 4 · 冻结票据与物理因果时钟（V63-06 / V63-07） ---------- */
const settleDocs = [];
for (const file of walk(path.join(WS, 'writing'), (p) => /-settlement\.json$/.test(path.basename(p)))) {
  const doc = readJsonSafe(file);
  if (doc && doc.campaign_id) settleDocs.push({ doc, where: rel(file, WS), file });
}
for (const { doc: c, where } of commitmentDocs) {
  if (c.schema_version !== 2) continue;
  const camp = c.campaign_id;
  if (v8Open) {
    // v8 exploratory_open：不签票，但必须有链上 opening 事件把锁前回执钉死。
    if (!campaignOpenedEvent) {
      errors.push(`${where}: exploration_opened_missing — exploratory_open has no on-chain exploration-opened event; run node scripts/historian.mjs open-exploration ${camp}`);
    } else if (campaignOpenedEvent.payload_path !== 'notebook/clerk/PREFREEZE-RECEIPT.md') {
      errors.push(`${where}: exploration_opened_anchor_invalid — the opening event must anchor notebook/clerk/PREFREEZE-RECEIPT.md (not a mutable manifest)`);
    }
    continue;
  }
  const ticketPath = path.join(WS, 'judge', 'freeze-tickets', `${camp}.json`);
  const ticketWhere = rel(ticketPath, WS);
  const ticket = readJsonSafe(ticketPath);
  if (!ticket) {
    errors.push(`${ticketWhere}: missing freeze ticket — run node scripts/historian.mjs freeze-campaign ${camp} before extracting any outcome (v6.3)${v8Locked ? ' [locked_mode_requires_freeze]' : ''}`);
    continue;
  }
  counts.tickets++;
  if (schemas.freezeTicket) validate(schemas.freezeTicket, ticket, ticketWhere, errors);
  if (ticket.campaign_id !== camp) errors.push(`${ticketWhere}: campaign_id ${ticket.campaign_id} != ${camp}`);
  const freezeEv = historyEvents.find((ev) => ev && ev.type === 'campaign-freeze' && ev.payload_path === ticketWhere);
  if (!freezeEv) {
    errors.push(`${ticketWhere}: no campaign-freeze event on the chain anchors this ticket — the freeze is not physical (v6.3)`);
    continue;
  }
  const freezeAt = Date.parse(freezeEv.at);
  for (const [eventType, binding, label] of [
    ['recon-sealed', ticket.recon_snapshot, 'recon snapshot'],
    ['prefreeze-review', ticket.prefreeze_review, 'prefreeze review'],
  ]) {
    if (!binding || typeof binding.path !== 'string' || typeof binding.sha256 !== 'string') continue;
    const anchored = historyEvents.filter((ev) => ev && ev.type === eventType
      && ev.payload_path === binding.path && ev.payload_hash === binding.sha256);
    if (anchored.length !== 1) {
      errors.push(`${ticketWhere}: ${eventType}_not_anchored_exactly_once — ${label} must have exactly one matching chain event (found ${anchored.length})`);
    } else if (!(anchored[0].seq < freezeEv.seq)) {
      errors.push(`${ticketWhere}: ${eventType}_postdates_freeze — ${label} event must precede campaign-freeze`);
    }
  }
  if (policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true && verifiedCount > 0) {
    const outcomeEvents = historyEvents.filter((ev) => ev && ev.type === 'outcome-extracted' && ev.seq > freezeEv.seq);
    if (outcomeEvents.length === 0) {
      errors.push(`${ticketWhere}: outcome_extraction_not_on_chain — verified evidence exists but no outcome-extracted event follows the freeze`);
    }
  }
  const bindings = [ticket.commitment, ticket.jump_portfolio, ticket.discrimination_matrix, ticket.governance, ...(Array.isArray(ticket.hypotheses) ? ticket.hypotheses : []), ...(ticket.power_mask ? [ticket.power_mask] : [])];
  for (const b of bindings) {
    if (!b || typeof b.path !== 'string' || typeof b.sha256 !== 'string') continue;
    const abs = path.join(WS, b.path);
    if (!fs.existsSync(abs)) { errors.push(`${ticketWhere}: bound artifact ${b.path} is missing (v6.3)`); continue; }
    if (sha256(readText(abs)) !== b.sha256) {
      errors.push(`${ticketWhere}: mutated_after_campaign_freeze: ${b.path} bytes changed since FT-${camp} (v6.3)`);
    }
  }
  if (isV8) {
    // v8：锁前回执与 Philosopher ack 入票；clerk_manifest.json 不入票（锁后要追加 CL/IN/K）。
    if (ticket.freeze_policy !== 'v8.0') errors.push(`${ticketWhere}: freeze_policy must be v8.0 for philosopher-v8 (got ${ticket.freeze_policy})`);
    if (ticket.discovery_mode !== 'locked_decision') errors.push(`${ticketWhere}: discovery_mode must be locked_decision on a v8 freeze ticket`);
    if (!ticket.receipt || !ticket.ack) {
      errors.push(`${ticketWhere}: receipt_ack_missing — a v8 locked_decision ticket must bind PREFREEZE-RECEIPT.md and PREFREEZE-RECEIPT.ack`);
    } else {
      for (const binding of [ticket.receipt, ticket.ack]) {
        if (!binding || typeof binding.path !== 'string' || !isSha256(binding.sha256)) {
          errors.push(`${ticketWhere}: receipt_ack_mismatch — malformed binding`);
          continue;
        }
        const abs = path.join(WS, binding.path);
        if (!fs.existsSync(abs)) errors.push(`${binding.path}: receipt_ack_missing — the signed pre-freeze document is missing`);
        else if (sha256(readText(abs)) !== binding.sha256) {
          errors.push(`${binding.path}: mutated_after_campaign_freeze — the signed pre-freeze document changed after FT-${camp}`);
        }
      }
    }
  }
  if (policyEntry && policyEntry.policy && policyEntry.policy.independence_required === true) {
    if (!Array.isArray(ticket.allowed_tools) || ticket.allowed_tools.length === 0) {
      errors.push(`${ticketWhere}: tool_epoch_outside_freeze_allowed_set — full campaign ticket must bind frozen allowed_tools[]`);
    } else {
      for (const allowed of ticket.allowed_tools) {
        const entry = findEntry(ROOT, allowed.tool_id, allowed.version);
        if (!entry) errors.push(`${ticketWhere}: allowed tool ${allowed.tool_id}@${allowed.version} has no registry entry`);
        else {
          if (entry.card_sha256 !== allowed.card_sha256) errors.push(`${ticketWhere}: allowed tool card hash mismatch for ${allowed.tool_id}`);
          if (String(entry.registry_epoch) !== String(allowed.registry_epoch)) errors.push(`${ticketWhere}: allowed tool epoch mismatch for ${allowed.tool_id}`);
          if (!entryMatchesCard(ROOT, entry)) errors.push(`${ticketWhere}: allowed tool card no longer matches its registry snapshot`);
        }
      }
    }
  }
  // v7：票据绑定的 policy_sha256 必须是引擎策略的字节哈希；power_mask 必须存在且 hash 一致。
  if (ticket.policy_sha256) {
    const policyId = ['v7.0', 'v8.0'].includes(String(ticket.freeze_policy)) ? (board && board.campaign_policy) : null;
    const policyFile = policyId ? path.join(ROOT, 'policies', `${policyId}.json`) : null;
    if (!policyFile || !fs.existsSync(policyFile)) errors.push(`${ticketWhere}: policy_sha256 bound but policy ${policyId || '?'} is missing`);
    else {
      const actual = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(policyFile)).digest('hex');
      if (actual !== ticket.policy_sha256) errors.push(`${ticketWhere}: policy_hash_mismatch — freeze policy bytes changed`);
    }
  }
  if (ticket.power_mask) {
    const maskAbs = path.join(WS, ticket.power_mask.path);
    if (!fs.existsSync(maskAbs)) errors.push(`${ticketWhere}: power mask ${ticket.power_mask.path} is missing`);
    else if (sha256(readText(maskAbs)) !== ticket.power_mask.sha256) errors.push(`${ticketWhere}: power_mask_mismatch — mask bytes changed after freeze`);
  }
  const campaignKill = killDocs.filter((k) => k.doc && k.doc.campaign_id === camp);
  for (const k of campaignKill) {
    const ev = historyEvents.find((e) => e && e.payload_path === rel(k.file, WS));
    if (!ev) continue;
    if (!(freezeEv.seq < ev.seq)) {
      errors.push(`${k.where}: chain order violated — campaign-freeze seq ${freezeEv.seq} is not before the kill event seq ${ev.seq} (v6.3)`);
    }
  }
  const anchoredKills = campaignKill
    .map((k) => historyEvents.find((e) => e && e.payload_path === rel(k.file, WS)))
    .filter(Boolean)
    .map((e) => e.seq);
  for (const s of settleDocs.filter((x) => x.doc && x.doc.campaign_id === camp)) {
    // 结算允许在 red-team 之后被“更正并再封存”：同一 payload_path 可能有多次
    // settlement 事件，必须以最后一次为准，同时保留完整历史供审计。
    const ev = historyEvents.filter((e) => e && e.payload_path === s.where).slice(-1)[0];
    if (!ev) continue;
    if (!(freezeEv.seq < ev.seq)) {
      errors.push(`${s.where}: chain order violated — campaign-freeze seq ${freezeEv.seq} is not before the settlement seq ${ev.seq} (v6.3)`);
    }
    for (const kseq of anchoredKills) {
      if (!(kseq < ev.seq)) errors.push(`${s.where}: chain order violated — kill seq ${kseq} must precede the settlement seq ${ev.seq} (v6.3)`);
    }
  }
  const campHyps = [...hypothesisIndex.values()].filter((h) => h.doc && h.doc.campaign_id === camp);
  const supportIds = new Set(campHyps.flatMap((h) => (Array.isArray(h.doc.support_refs) ? h.doc.support_refs : [])));
  const campPassports = [...evidenceIndex.entries()]
    .filter(([id, doc]) => isV2Plus(doc) && (doc.frozen_against_seq === freezeEv.seq || supportIds.has(id)))
    .map(([id, doc]) => ({ id, doc }));
  for (const { id, doc } of campPassports) {
    if (doc.epistemic_role !== 'prospective_test') continue;
    const fetchedAt = Date.parse(doc.locator && doc.locator.fetched_at);
    if (!(fetchedAt > freezeAt)) {
      errors.push(`${where}: temporal_honesty_violation: prospective evidence predates campaign-freeze — ${id} fetched_at ${doc.locator && doc.locator.fetched_at} <= FT-${camp} ${freezeEv.at} (v6.3)`);
    }
    if (doc.recompute && typeof doc.recompute.result_path === 'string') {
      const abs = path.join(WS, doc.recompute.result_path);
      if (fs.existsSync(abs) && !(fs.statSync(abs).mtimeMs > freezeAt)) {
        errors.push(`${where}: temporal_honesty_violation: prospective evidence predates campaign-freeze — ${id} recompute result mtime <= FT-${camp} (v6.3)`);
      }
    }
  }
  if (c.study_mode === 'retrospective_reanalysis') {
    const dm = dmDocs.find((d) => d.doc && d.doc.campaign_id === camp);
    const nct = dm ? negativeControlCount(dm.doc) : 0;
    if (nct < 2) {
      errors.push(`${where}: retrospective_reanalysis requires >=2 pre-registered negative control terms in the frozen matrix (got ${nct}) (v6.3)`);
    }
    for (const { id, doc } of campPassports) {
      if (doc.epistemic_role !== 'retrospective_slice') continue;
      if (doc.recompute && typeof doc.recompute.script_path === 'string') {
        const abs = path.join(WS, doc.recompute.script_path);
        if (fs.existsSync(abs) && !(fs.statSync(abs).mtimeMs > freezeAt)) {
          errors.push(`${where}: temporal_honesty_violation: retrospective slice ${id} recompute script predates campaign-freeze (v6.3)`);
        }
      }
    }
  }
}

/* ---------- 闸门 5 · 操作化分组预注册（V63-08 / v6.4 分桶） ---------- */
for (const { doc: dm, where } of dmDocs) {
  const isV3 = Number(dm.schema_version) >= 3;
  if (!isV3 && (dm.schema_version !== 2 || !dm.operational_grouping_spec)) continue;
  const dict = groupingTerms(dm);
  for (const { doc: inf, where: iw } of inferenceDocs) {
    if (!inf) continue;
    if (inf.campaign_id && inf.campaign_id !== dm.campaign_id) continue;
    const used = Array.isArray(inf.grouping_terms_used) ? inf.grouping_terms_used : [];
    for (const term of used) {
      if (!dict.has(String(term).toLowerCase())) {
        errors.push(`${iw}: unregistered_post_hoc_grouping: term "${term}" is not in the frozen ${isV3 ? 'datasets_grouping' : 'operational_grouping_spec'} of ${dm.matrix_id} (v6.3/v6.4)`);
      }
    }
  }
}

/* ---------- 闸门 6 · 护照全局唯一性与源异常继承（V63-09 / V63-10） ---------- */
const contrastIndex = new Map();
for (const [id, doc] of evidenceIndex.entries()) {
  if (!isV2Plus(doc) || !doc.contrast_key) continue;
  const key = canonical(doc.contrast_key);
  const prev = contrastIndex.get(key);
  if (!prev) { contrastIndex.set(key, { id, doc }); continue; }
  const mutuallySuperseding = doc.supersedes_claim === prev.id || prev.doc.supersedes_claim === id;
  const bothActive = doc.status !== 'retracted' && prev.doc.status !== 'retracted';
  if (bothActive && !mutuallySuperseding) {
    errors.push(`${id}: duplicate_contrast_passport — ${id} and ${prev.id} share the same contrast_key without a supersedes_claim (v6.3)`);
  }
}
const anomalyIndex = new Map();
for (const { doc } of reconDocs) {
  for (const rec of Array.isArray(doc.records) ? doc.records : []) {
    if (!rec || !rec.dataset_id || !Array.isArray(rec.design_anomalies_noted) || rec.design_anomalies_noted.length === 0) continue;
    const cur = anomalyIndex.get(rec.dataset_id) || [];
    anomalyIndex.set(rec.dataset_id, [...new Set([...cur, ...rec.design_anomalies_noted])]);
  }
}
for (const { doc } of sourceDocs) {
  if (!doc || typeof doc.nct_id !== 'string' || !Array.isArray(doc.design_anomalies) || doc.design_anomalies.length === 0) continue;
  const cur = anomalyIndex.get(doc.nct_id) || [];
  anomalyIndex.set(doc.nct_id, [...new Set([...cur, ...doc.design_anomalies])]);
}
for (const [id, doc] of evidenceIndex.entries()) {
  if (!isV2Plus(doc) || !doc.contrast_key) continue;
  const ds = doc.contrast_key.dataset_id;
  const anomalies = anomalyIndex.get(ds);
  if (anomalies && anomalies.length > 0 && (!Array.isArray(doc.inherited_anomalies) || doc.inherited_anomalies.length === 0)) {
    errors.push(`${id}: dropped_source_anomaly_warning — dataset ${ds} has recorded design anomaly(ies) (${anomalies.join('; ').slice(0, 160)}) but inherited_anomalies is empty (v6.3)`);
  }
}

/* ================================================================== *
 * v6.4 闸门（只在矩阵 schema_version >= 3 的战役上生效；P0–P21 走 v6.3 路径）
 * ================================================================== */
const matrixByCampaign = new Map(dmDocs.map((d) => [d.doc.campaign_id, d]));
const commitByCampaign = new Map(commitmentDocs.map((d) => [d.doc.campaign_id, d]));
const isV64 = (camp) => {
  const dm = matrixByCampaign.get(camp);
  return !!(dm && dm.doc && Number(dm.doc.schema_version) >= 3);
};
const reconDocsForCampaign = (camp) => reconDocs.filter((r) => r.doc && r.doc.campaign_id === camp);

function findReconRecord(camp, datasetId) {
  for (const r of reconDocsForCampaign(camp)) {
    for (const rec of Array.isArray(r.doc.records) ? r.doc.records : []) {
      if (rec && rec.dataset_id === datasetId) return { doc: r.doc, where: r.where, file: r.file, record: rec };
    }
  }
  return null;
}

/* 闸门 0 · 单源契约：H/DM 必须与 spec 编译投影一致（PR-08A / INV-07） */
for (const { doc: dm, where: mw } of dmDocs) {
  if (!(Number(dm.schema_version) >= 4)) continue;
  const camp = dm.campaign_id;
  const ref = dm.compiled_from;
  if (!ref || typeof ref.spec_path !== 'string') {
    errors.push(`${mw}: compiled_from_missing — v7 matrices must be compiled from a hypothesis_spec`);
    continue;
  }
  const specAbs = path.join(WS, ref.spec_path);
  if (!inside(WS, specAbs) || !fs.existsSync(specAbs)) {
    errors.push(`${mw}: compiled_spec_missing ${ref.spec_path}`);
    continue;
  }
  const specText = readText(specAbs);
  if (sha256(specText) !== ref.spec_sha256) {
    errors.push(`${mw}: compiled_spec_drift — ${ref.spec_path} bytes changed after compilation`);
    continue;
  }
  let compiled;
  try {
    const commitment = commitByCampaign.get(camp)?.doc || null;
    const recon = reconDocsForCampaign(camp)[0]?.doc || null;
    const drafts = (draftsByCampaign.get(camp) || []).map((d) => d.doc);
    const specDoc = JSON.parse(specText);
    // CLI 会把 spec 的工作区相对路径写入 compiled_from；judge 重算必须使用同一来源路径。
    specDoc.compiled_from_path = ref.spec_path;
    const policyParams = JSON.parse(JSON.stringify((policyEntry && policyEntry.policy && policyEntry.policy.params) || {}));
    // v7.0.1 的 MCID 来源闸门只约束“即将冻结”的新契约。已冻结战役在规则
    // 生效前就已签票，不能因为重算时新规则上线而制造 compiled_artifact_drift。
    if (fs.existsSync(path.join(WS, 'judge', 'freeze-tickets', `${camp}.json`)) && policyParams.mde) {
      policyParams.mde.require_target_effect_basis = false;
    }
    compiled = compileContract({
      spec: specDoc, recon, commitment, drafts,
      policyParams,
    });
  } catch (error) {
    errors.push(`${mw}: ${error.code || 'compile_failed'} at ${error.jsonPath || '$'}: ${error.message}`);
    continue;
  }
  if (Number(dm.compiler_version || 0) !== COMPILER_VERSION) errors.push(`${mw}: compiler_version_mismatch`);
  // CLI 会在编译后写入 spec 字节哈希；judge 重算时必须使用同一绑定值，
  // 否则 compiled_from.spec_sha256 会永远呈现 null 与真实哈希的伪漂移。
  compiled.matrix.compiled_from.spec_sha256 = ref.spec_sha256;
  for (const h of compiled.hypotheses) {
    const actual = hypothesisIndex.get(h.hypothesis_id);
    if (!actual) { errors.push(`${mw}: compiled hypothesis ${h.hypothesis_id} is missing`); continue; }
    if (canonical(compileProjection(actual.doc)) !== canonical(compileProjection(h.doc))) {
      errors.push(`${mw}: compiled_artifact_drift — ${h.hypothesis_id} does not match its spec projection`);
    }
  }
  const { matrix_hash: actualHash, ...actualBody } = dm;
  const { matrix_hash: expectedHash, ...expectedBody } = compiled.matrix;
  if (canonical(actualBody) !== canonical(expectedBody)) {
    errors.push(`${mw}: compiled_artifact_drift — ${dm.matrix_id} does not match its spec projection`);
  }
  const mask = readJsonSafe(path.join(WS, 'judge', `power-mask-${camp}.json`));
  if (!mask) errors.push(`${mw}: power_mask_missing — run compile-contract --write`);
  else if (mask.campaign_id !== camp) errors.push(`${mw}: power_mask_campaign_mismatch`);
}

/* 闸门 0a · v7 工件版本准入（只有策略显式声明该 kind 时才检查，避免 full-v641 误伤） */
{
  const accepted = (policyEntry && policyEntry.policy && policyEntry.policy.accepted_versions) || {};
  const check = (kind, doc, where) => {
    if (!Array.isArray(accepted[kind])) return;
    const version = doc && doc.schema_version !== undefined ? Number(doc.schema_version) : null;
    if (!accepted[kind].includes(version)) {
      errors.push(`${where}: unsupported_artifact_version — ${kind} version ${version === null ? 'unversioned' : version} is not accepted by policy ${policyEntry.policy.policy_id}`);
    }
  };
  for (const [doc, where] of jumpDocs.map((j) => [j.doc, j.where])) check('jump_portfolio', doc, where);
  for (const [doc, where] of reconDocs.map((r) => [r.doc, r.where])) check('recon_snapshot', doc, where);
  for (const [doc, where] of inferenceDocs.map((i) => [i.doc, i.where])) check('inference', doc, where);
  for (const [, entry] of spaceIndex) check('construction_space', entry.doc, entry.where);
}

/* 闸门 0b · JP v2 DIGR（PR-09B / V7D）：全部因子由 judge 从 divergence/recon/SP/CR 重算 */
for (const { doc: jp, where: jw } of jumpDocs) {
  if (!(Number(jp.schema_version) >= 2)) continue;
  const divPath = jp.divergence_ref ? path.join(WS, String(jp.divergence_ref)) : null;
  if (!divPath || !inside(WS, divPath) || !fs.existsSync(divPath)) {
    errors.push(`${jw}: divergence_missing ${jp.divergence_ref || '?'}`);
    continue;
  }
  if (sha256(readText(divPath)) !== jp.divergence_sha256) errors.push(`${jw}: divergence_sha256_mismatch`);
  const div = readJsonSafe(divPath);
  const pool = draftsByCampaign.get(jp.campaign_id) || [];
  const poolIds = pool.map((p) => p.doc && p.doc.draft_id).filter(Boolean);
  if (!div || !Array.isArray(div.draft_ids) || div.draft_ids.length < 6) errors.push(`${jw}: divergence needs >=6 draft ids`);
  for (const id of poolIds) {
    if (!div || !Array.isArray(div.draft_ids) || !div.draft_ids.includes(id)) errors.push(`${jw}: divergence not covering ${id}`);
  }
  const reconCamp = reconDocsForCampaign(jp.campaign_id)[0] && reconDocsForCampaign(jp.campaign_id)[0].doc;
  const campaignFrozen = fs.existsSync(path.join(WS, 'judge', 'freeze-tickets', `${jp.campaign_id}.json`));
  if (!campaignFrozen) {
    const draftDocs = (draftsByCampaign.get(jp.campaign_id) || []).map((p) => p.doc);
    for (const msg of validateDivergenceAgainstDrafts({ jump: jp, divergence: div, drafts: draftDocs })) {
      errors.push(`${jw}: ${msg}`);
    }
  }
  const spaceEntry = spaceIndex.get(
    (commitByCampaign.get(jp.campaign_id) && commitByCampaign.get(jp.campaign_id).doc.space_ref) || '',
  );
  const candidates = Array.isArray(jp.candidates) ? jp.candidates : [];
  const scored = [];
  for (const cand of candidates) {
    const q = div && Array.isArray(div.questions) ? div.questions.find((x) => x && x.question_id === cand.question_id) : null;
    if (!q || !Array.isArray(q.signs)) { errors.push(`${jw}: divergence question ${cand.question_id} missing sign table`); continue; }
    for (const id of poolIds) if (!q.signs.some((s) => s && s.draft_id === id)) errors.push(`${jw}: divergence question ${cand.question_id} missing sign for ${id}`);
    let hSplit;
    try { hSplit = normalizedEntropy(q.signs.map((s) => s.sign)); }
    catch (e) { errors.push(`${jw}: ${e.message}`); continue; }
    const dsId = cand.power_inputs && cand.power_inputs.dataset_id;
    const rec = reconCamp && Array.isArray(reconCamp.records) ? reconCamp.records.find((r) => r.dataset_id === dsId) : null;
    if (!rec) { errors.push(`${jw}: candidate ${cand.question_id} power_inputs dataset not in recon`); continue; }
    let power;
    try { power = powerForCandidate(cand, rec); }
    catch (e) { errors.push(`${jw}: ${e.message} for ${cand.question_id}`); continue; }
    const leverage = 1
      + 0.5 * (Array.isArray(cand.linked_crack_refs) ? cand.linked_crack_refs.filter((ref) => isOpenCrack(crackDocs, ref)).length : 0)
      + 0.3 * countUnattackedHighValue(spaceEntry, cand.target_cells);
    const fRecon = cand.f_recon === undefined ? cand.F_recon : cand.f_recon;
    const cCompute = cand.c_compute === undefined ? cand.C_compute : cand.c_compute;
    if (fRecon !== 0 && fRecon !== 1) errors.push(`${jw}: candidate ${cand.question_id} f_recon must be 0/1`);
    if (!(cCompute > 0)) { errors.push(`${jw}: candidate ${cand.question_id} c_compute must be > 0`); continue; }
    const eigr = hSplit * power.power * leverage * (fRecon === 1 ? 1 : 0) / cCompute;
    // JP 已在 campaign-freeze 中冻结。SP 在结算后会回写格状态，
    // 不得用事后 verified 状态反推并判红已冻结的 DIGR；冻结前由
    // historian 的 jump-digr 闸门完成权威复算，票据再绑定 JP 字节。
    if (!campaignFrozen && Math.abs(Number(cand.eigr) - eigr) > 1e-9) errors.push(`${jw}: eigr_mismatch for ${cand.question_id} declared ${cand.eigr}, recomputed ${eigr}`);
    const pruned = fRecon !== 1 ? 'pruned_zero_recon'
      : power.power < 0.10 ? (isV8 ? 'parked_weak_signal' : 'pruned_underpowered_wall')
        : hSplit === 0 ? 'pruned_consensus_no_information' : null;
    if (pruned && String(cand.disposition) !== pruned) errors.push(`${jw}: candidate ${cand.question_id} should be ${pruned}, declared ${cand.disposition}`);
    if (!pruned && cand.question_id === jp.selected_question_id && cand.disposition !== 'selected_primary') {
      errors.push(`${jw}: selected candidate ${cand.question_id} disposition must be selected_primary`);
    }
    if (!pruned && cand.question_id !== jp.selected_question_id && cand.disposition === 'selected_primary') {
      errors.push(`${jw}: non-selected candidate ${cand.question_id} may not claim selected_primary`);
    }
    if (!pruned) scored.push({ id: cand.question_id, eigr });
  }
  const selected = candidates.find((c) => c && c.question_id === jp.selected_question_id);
  if (!selected) errors.push(`${jw}: selected_question_id not among candidates`);
  else if (!scored.some((s) => s.id === selected.question_id)) errors.push(`${jw}: selected_question_id is pruned — no informative question selected`);
  else {
    const best = scored.reduce((m, s) => (s.eigr > m.eigr ? s : m), scored[0]);
    if (Math.abs(best.eigr - scored.find((s) => s.id === selected.question_id).eigr) > 1e-9) {
      errors.push(`${jw}: selected_question_id is not the highest non-pruned DIGR (${best.id} ${best.eigr} > ${selected.question_id})`);
    }
  }
}

/* 闸门 0c · recon v3 零泄漏先验（PR-09A / V7D） */
for (const { doc: r, where: rw } of reconDocs) {
  if (!(Number(r.schema_version) >= 3)) continue;
  for (const rec of Array.isArray(r.records) ? r.records : []) {
    const headers = new Set((Array.isArray(rec.outcome_measures_headers) ? rec.outcome_measures_headers : []).map((h) => h && h.title));
    for (const d of Array.isArray(rec.denom_by_outcome) ? rec.denom_by_outcome : []) {
      if (!headers.has(d.endpoint_header)) errors.push(`${rw}: denom_by_outcome endpoint ${d.endpoint_header} is not an outcome header`);
      if (!(Number.isInteger(d.n_exposed) && d.n_exposed >= 2)) errors.push(`${rw}: denom n_exposed invalid for ${d.endpoint_header}`);
      if (!(Number.isInteger(d.n_comparator) && d.n_comparator >= 2)) errors.push(`${rw}: denom n_comparator invalid for ${d.endpoint_header}`);
      if (d.denominator_source === 'participant_flow_milestone' && (!rec.participant_flow_headers || rec.participant_flow_headers.has_flow_module !== true)) {
        errors.push(`${rw}: denominator_source participant_flow_milestone needs a flow module`);
      }
    }
    for (const kind of ['prior_sd_reference', 'prior_baseline_rate']) {
      for (const p of Array.isArray(rec[kind]) ? rec[kind] : []) {
        const srcPath = path.join(WS, 'sources', `${p.source_id}.json`);
        const src = readJsonSafe(srcPath);
        if (!src || src.source_status !== 'fetched') { errors.push(`${rw}: ${kind} source ${p.source_id} is missing or not fetched`); continue; }
        if (p.text_span_anchor && (typeof src.text !== 'string' || !src.text.includes(p.text_span_anchor))) {
          errors.push(`${rw}: ${kind} text_span_anchor is not a verbatim substring of sources/${p.source_id}.json`);
        }
        if (p.pre_trial !== true) warnings.push(`${rw}: ${kind} source ${p.source_id} is not pre_trial — it may not be the sole basis for a primary attack`);
      }
    }
  }
}

/* 闸门 1 · 显式臂序与 H↔DM 双向镜像（V64-01 / V64-02） */
for (const { doc: dm, where: mw, file: dmFile } of dmDocs) {
  if (!(Number(dm.schema_version) >= 3)) continue;
  const camp = dm.campaign_id;
  const regimes = Array.isArray(dm.regimes) ? dm.regimes : [];
  const rows = Array.isArray(dm.rows) ? dm.rows : [];
  for (const reg of regimes) {
    if (!reg || typeof reg !== 'object') continue;
    for (const f of ['dataset_id', 'exposed_arm', 'comparator_arm']) {
      if (typeof reg[f] !== 'string' || reg[f].length < 2) errors.push(`${mw}: v6.4 regime ${reg.regime_id || '?'} must declare ${f} (explicit arm order)`);
    }
    if (typeof reg.dataset_id !== 'string') continue;
    const found = findReconRecord(camp, reg.dataset_id);
    if (!found) {
      errors.push(`${mw}: dataset ${reg.dataset_id} has no record in sources/recon/ for ${camp} (v6.4 arm order must be compiled from recon)`);
      continue;
    }
    const labels = Array.isArray(found.record.arm_or_series_labels) ? found.record.arm_or_series_labels : [];
    if (reg.exposed_arm && !labels.includes(reg.exposed_arm)) {
      errors.push(`${mw}: arm_label_not_in_recon: exposed_arm "${reg.exposed_arm}" is not in ${reg.dataset_id} arm_or_series_labels [${labels.join(', ')}] (v6.4)`);
    }
    if (reg.comparator_arm && !labels.includes(reg.comparator_arm)) {
      errors.push(`${mw}: arm_label_not_in_recon: comparator_arm "${reg.comparator_arm}" is not in ${reg.dataset_id} arm_or_series_labels [${labels.join(', ')}] (v6.4)`);
    }
  }
  for (const row of rows) {
    if (!row || !Array.isArray(row.predictions)) continue;
    const h = hypothesisIndex.get(row.hypothesis_id);
    if (!h) continue;
    if (!(Number(h.doc.schema_version) >= 3)) {
      errors.push(`${mw}: v6.4 matrix row ${row.hypothesis_id} must reference a schema_version >= 3 hypothesis carrying matrix_predictions`);
      continue;
    }
    if (!Array.isArray(row.cell_orders) || row.cell_orders.length !== regimes.length) {
      errors.push(`${mw}: v6.4 row ${row.hypothesis_id} must carry cell_orders for every regime (${regimes.length})`);
      continue;
    }
    const preds = new Map((Array.isArray(h.doc.matrix_predictions) ? h.doc.matrix_predictions : [])
      .map((p) => [String(p && p.regime_id), String(p && p.expected_order)]));
    for (let i = 0; i < regimes.length; i++) {
      const rid = String(regimes[i] && regimes[i].regime_id);
      const fromH = preds.get(rid);
      const fromDm = String(row.cell_orders[i]);
      if (fromH === undefined) {
        errors.push(`${mw}: contract_direction_conflict: H ${row.hypothesis_id} has no matrix_predictions entry for regime ${rid} (v6.4)`);
      } else if (fromH !== fromDm) {
        errors.push(`${mw}: contract_direction_conflict: H card and DM disagree on expected_order for ${row.hypothesis_id}/${rid} — H=${fromH}, DM=${fromDm} (V64-01; CR-0039 class)`);
      }
    }
  }
}

/* 闸门 2 · 承诺数据集对齐 + 探路物理先序（V64-03 / V64-04） */
for (const { doc: dm, where: mw, file: dmFile } of dmDocs) {
  if (!(Number(dm.schema_version) >= 3)) continue;
  const camp = dm.campaign_id;
  const c = commitByCampaign.get(camp);
  const existsNow = new Set((Array.isArray(dm.regimes) ? dm.regimes : [])
    .filter((r) => r && r.reachability === 'exists_now' && typeof r.dataset_id === 'string')
    .map((r) => r.dataset_id));
  const targeted = new Set((c && Array.isArray(c.doc.targeted_datasets)) ? c.doc.targeted_datasets : []);
  if (!c) {
    errors.push(`${mw}: v6.4 must bind exactly one commitment for campaign ${camp}`);
  } else if (targeted.size === 0) {
    errors.push(`${mw}: targeted_datasets is missing from commitment ${c.doc.commitment_id} — v6.4 matrices must compile exists_now datasets from the commitment (V64-03)`);
  } else {
    for (const ds of existsNow) if (!targeted.has(ds)) errors.push(`${mw}: untargeted_dataset_in_matrix: exists_now dataset ${ds} is not in ${c.doc.commitment_id}.targeted_datasets (V64-03)`);
    for (const ds of targeted) if (!existsNow.has(ds)) errors.push(`${mw}: targeted_dataset_not_in_matrix: ${c.doc.commitment_id}.targeted_datasets has ${ds} but no reachable regime uses it (V64-03)`);
  }
  const dmMtime = fs.statSync(dmFile).mtimeMs;
  for (const r of reconDocsForCampaign(camp)) {
    if (!r.doc.records || !Array.isArray(r.doc.records)) continue;
    const dsInMatrix = r.doc.records.some((rec) => rec && existsNow.has(rec.dataset_id));
    if (!dsInMatrix) continue;
    if (!(fs.statSync(r.file).mtimeMs < dmMtime)) {
      errors.push(`${mw}: recon_postdates_matrix: ${r.where} was modified after ${mw} — freeze the full-modal recon before writing the matrix/dictionary (V64-04)`);
    }
    for (const row of Array.isArray(dm.rows) ? dm.rows : []) {
      const h = hypothesisIndex.get(row && row.hypothesis_id);
      if (h && !(fs.statSync(r.file).mtimeMs < fs.statSync(h.where ? path.join(WS, h.where) : dmFile).mtimeMs)) {
        errors.push(`${mw}: recon_postdates_matrix: ${r.where} was modified after ${h.where} — hypotheses may not be written before the recon snapshot is frozen (V64-04)`);
      }
    }
  }
}

/* 闸门 3 · 分桶 100% 表头术语穷尽（V64-05） */
for (const { doc: dm, where: mw } of dmDocs) {
  if (!(Number(dm.schema_version) >= 3)) continue;
  const camp = dm.campaign_id;
  const buckets = Array.isArray(dm.datasets_grouping) ? dm.datasets_grouping : [];
  for (const bucket of buckets) {
    if (!bucket || typeof bucket.dataset_id !== 'string') continue;
    const found = findReconRecord(camp, bucket.dataset_id);
    if (!found) {
      errors.push(`${mw}: datasets_grouping dataset ${bucket.dataset_id} has no recon record`);
      continue;
    }
    const campaignLens = lensIndex.get(dm.domain_id || (commitByCampaign.get(camp) && commitByCampaign.get(camp).doc.domain_id) || '');
    const coverageRule = campaignLens && Array.isArray(campaignLens.rule_pack)
      ? campaignLens.rule_pack.find((r) => r.id === 'clinical.source_term_coverage') : null;
    if (!coverageRule) continue;
    const handler = handlerFor('clinical.source_term_coverage');
    if (!handler) { errors.push(`${mw}: lens handler clinical.source_term_coverage is not registered`); continue; }
    for (const fi of handler.run({ reconRecord: found.record, bucket, params: coverageRule.params || {} })) {
      errors.push(`${mw}: ${fi.message}`);
    }
  }
}

/* 闸门 4 · 锁前契约盲审 + 票据 PF/recon 绑定（V64-06） */
for (const { doc: c, where: cw } of commitmentDocs) {
  if (!isV64(c.campaign_id)) continue;
  if (v8Open) continue; // v8 exploratory_open 不冻结：由 clerk-provenance 与 exploration-opened 事件守门
  const camp = c.campaign_id;
  const ticketPath = path.join(WS, 'judge', 'freeze-tickets', `${camp}.json`);
  const ticket = readJsonSafe(ticketPath);
  if (!ticket) {
    errors.push(`${rel(ticketPath, WS)}: missing freeze ticket — run historian.mjs freeze-campaign ${camp} (V64)`);
    continue;
  }
  const pfBinding = ticket.prefreeze_review;
  const pfPath = pfBinding && pfBinding.path ? path.join(WS, pfBinding.path) : path.join(WS, 'judge', 'prefreeze-reviews', `PF-${camp}.json`);
  const pfWhere = rel(pfPath, WS);
  const pf = readJsonSafe(pfPath);
  if (!pf) {
    errors.push(`${pfWhere}: missing_or_failed_prefreeze_review: v6.4 campaign ${camp} has no lock-before-freeze contract audit (V64-06)`);
    continue;
  }
  if (schemas.prefreezeReview) validate(schemas.prefreezeReview, pf, pfWhere, errors);
  if (pf.campaign_id !== camp) errors.push(`${pfWhere}: campaign_id ${pf.campaign_id} != ${camp}`);
  if (pf.verdict !== 'ready_to_freeze') {
    errors.push(`${pfWhere}: missing_or_failed_prefreeze_review: verdict=${pf.verdict} — a campaign may not freeze with a defective contract (V64-06)`);
  }
  const pfLens = lensIndex.get(c.domain_id || board.domain_id || '');
  if (pfLens && Array.isArray(pfLens.rule_pack) && pfLens.rule_pack.some((x) => x.id === 'clinical.prefreeze_checks')) {
    const handler = handlerFor('clinical.prefreeze_checks');
    if (handler) {
      for (const fi of handler.run({ prefreeze: pf })) errors.push(`${pfWhere}: ${fi.message}`);
    }
  }
  for (const [name, state] of Object.entries(pf.checks || {})) {
    if (state !== 'pass') errors.push(`${pfWhere}: missing_or_failed_prefreeze_review: checks.${name}=${state} (V64-06)`);
  }
  if (pfBinding && sha256(readText(pfPath)) !== pfBinding.sha256) errors.push(`${pfWhere}: prefreeze_review bytes changed after the freeze ticket was signed`);
  const recon = reconDocsForCampaign(camp).find((r) => r.doc.records && r.doc.records.length > 0);
  const reconPath = ticket.recon_snapshot && ticket.recon_snapshot.path
    ? path.join(WS, ticket.recon_snapshot.path)
    : (recon ? recon.file : null);
  const reconRel = reconPath ? rel(reconPath, WS) : null;
  const checked = pf.checked_hashes || {};
  const expected = {
    commitment_sha256: sha256(readText(path.join(WS, ticket.commitment.path))),
    matrix_sha256: sha256(readText(path.join(WS, ticket.discrimination_matrix.path))),
    recon_sha256: reconPath && fs.existsSync(reconPath) ? sha256(readText(reconPath)) : null,
  };
  for (const [field, actual] of Object.entries(expected)) {
    if (!actual) { errors.push(`${pfWhere}: ${field.replace('_sha256', '')} file is missing for v6.4 campaign ${camp}`); continue; }
    if (checked[field] !== actual) errors.push(`${pfWhere}: prefreeze hash mismatch for ${field} — the contract reviewed is not the contract being frozen (V64-06)`);
  }
  for (const hb of Array.isArray(ticket.hypotheses) ? ticket.hypotheses : []) {
    if (!hb || !hb.id) continue;
    const actual = sha256(readText(path.join(WS, hb.path)));
    if (!checked.hypotheses_sha256 || checked.hypotheses_sha256[hb.id] !== actual) {
      errors.push(`${pfWhere}: prefreeze hash mismatch for hypothesis ${hb.id} (V64-06)`);
    }
  }
  if (ticket.prefreeze_review && sha256(readText(pfPath)) !== ticket.prefreeze_review.sha256) errors.push(`${pfWhere}: ticket prefreeze_review hash does not match the file`);
  if (!ticket.prefreeze_review) errors.push(`${pfWhere}: freeze ticket must bind prefreeze_review path+sha256 (V64-06)`);
  if (!ticket.recon_snapshot) errors.push(`${pfWhere}: freeze ticket must bind recon_snapshot path+sha256 (V64-04)`);
  const freezeEv = historyEvents.find((ev) => ev && ev.type === 'campaign-freeze' && ev.payload_path === rel(ticketPath, WS));
  if (freezeEv) {
    const reviewedAt = Date.parse(pf.reviewed_at);
    const pfMtime = fs.statSync(pfPath).mtimeMs;
    if ((Number.isFinite(reviewedAt) && reviewedAt >= Date.parse(freezeEv.at)) || pfMtime >= Date.parse(freezeEv.at)) {
      errors.push(`${pfWhere}: prefreeze_review_postdates_freeze: the audit must exist before the freeze ticket (V64-06)`);
    }
  }
  if (reconRel && !ticket.recon_snapshot) errors.push(`${pfWhere}: recon ${reconRel} is not bound into the freeze ticket`);
}

/* 闸门 5 · 定量证伪判据结构（V64-07） */
for (const [, { doc: h, where: hw }] of hypothesisIndex.entries()) {
  if (!(Number(h.schema_version) >= 3)) continue;
  const specs = Array.isArray(h.falsifier_specs) ? h.falsifier_specs : [];
  if (specs.length === 0) errors.push(`${hw}: v6.4 hypothesis needs falsifier_specs`);
  for (const spec of specs) {
    const rule = spec && spec.decision_rule;
    if (!rule || typeof rule !== 'object') {
      errors.push(`${hw}: decision_rule missing for falsifier ${spec && spec.id} — prose "exceeds control" is not a quantitative decision rule (V64-07)`);
      continue;
    }
    for (const f of ['metric', 'operator', 'threshold', 'uncertainty_gate']) {
      if (rule[f] === undefined || rule[f] === null) errors.push(`${hw}: decision_rule missing ${f} for falsifier ${spec.id} (V64-07)`);
    }
  }
}

/* 闸门 6 · 全模态 recon / 源内漏挖 / 摘要回读（V64-08 / 09 / 10） */
for (const { doc: r, where: rw } of reconDocs) {
  if (!(Number(r.schema_version) >= 2)) continue;
  const campaignLens = lensIndex.get(r.domain_id || (r.campaign_id === (board && board.campaign_id) ? board.domain_id : null)
    || (commitByCampaign.get(r.campaign_id) && commitByCampaign.get(r.campaign_id).doc.domain_id) || '');
  const fullModalRule = campaignLens && Array.isArray(campaignLens.rule_pack)
    ? campaignLens.rule_pack.find((x) => x.id === 'clinical.recon_full_modal') : null;
  if (!fullModalRule) continue;
  const handler = handlerFor('clinical.recon_full_modal');
  if (!handler) { errors.push(`${rw}: lens handler clinical.recon_full_modal is not registered`); continue; }
  for (const fi of handler.run({ recon: r })) errors.push(`${rw}: ${fi.message}`);
}
function deepFind(value, key, seen = new Set()) {
  if (!value || typeof value !== 'object') return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (!Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, key)) return value[key];
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    const hit = deepFind(child, key, seen);
    if (hit !== undefined) return hit;
  }
  return undefined;
}
for (const { doc: k, where: kw, file: kf } of killDocs) {
  if (!(Number(k.schema_version) >= 5)) continue;
  const killLens = lensIndex.get(k.domain_id || '');
  const intraRule = killLens && Array.isArray(killLens.rule_pack)
    ? killLens.rule_pack.find((x) => x.id === 'clinical.intra_source_completeness') : null;
  if (intraRule) {
    const handler = handlerFor('clinical.intra_source_completeness');
    if (!handler) errors.push(`${kw}: lens handler clinical.intra_source_completeness is not registered`);
    else for (const fi of handler.run({ kill: k })) errors.push(`${kw}: ${fi.message}`);
  }
  const recPath = typeof k.recompute_result_path === 'string'
    ? path.join(WS, k.recompute_result_path)
    : path.join(WS, 'kills', `recompute-${String(k.kill_id || '').replace(/^K-/, 'K')}.json`);
  const rec = readJsonSafe(recPath);
  if (!rec) {
    errors.push(`${kw}: v6.4 kill card needs a real recompute result file (${rel(recPath, WS)}) for hand-authored summary verification (V64-10)`);
    continue;
  }
  const summary = k.recomputed && typeof k.recomputed === 'object' ? k.recomputed : null;
  if (!summary) { errors.push(`${kw}: v6.4 kill card must carry recomputed summary (V64-10)`); continue; }
  const bindings = summary.bindings && typeof summary.bindings === 'object' ? summary.bindings : null;
  if (bindings) {
    for (const [key, dotPath] of Object.entries(bindings)) {
      let value = rec;
      for (const part of String(dotPath).split('.')) value = value && typeof value === 'object' ? value[part] : undefined;
      if (value === undefined) errors.push(`${kw}: hand_authored_recompute_mismatch: binding ${key} path ${dotPath} not found (V64-10)`);
      else if (JSON.stringify(summary[key]) !== JSON.stringify(value)) errors.push(`${kw}: hand_authored_recompute_mismatch: ${key}=${JSON.stringify(summary[key])} but ${dotPath}=${JSON.stringify(value)} (V64-10)`);
    }
  } else {
    for (const [key, value] of Object.entries(summary)) {
      if (key === 'source') continue;
      if (value !== null && typeof value === 'object') continue;
      const actual = deepFind(rec, key);
      if (actual !== undefined && JSON.stringify(actual) !== JSON.stringify(value)) {
        errors.push(`${kw}: hand_authored_recompute_mismatch: ${key}=${JSON.stringify(value)} but ${rel(recPath, WS)} has ${JSON.stringify(actual)} (V64-10)`);
      }
    }
  }
}


/* ================================================================== *
 * v8 机器哲人闸门（只在 philosopher-v8 下生效）
 * ================================================================== */
const v8ErrorsStart = errors.length;
if (isV8) {
  const campaignId = board && board.campaign_id;
  const wherePrefix = 'team/board.json';
  const v8Settlements = settleDocs.filter((s) => s.doc && s.doc.campaign_id === campaignId);

  /* ---------- 0. discovery_mode 与 Sponsor 批准 ---------- */
  if (!['exploratory_open', 'locked_decision'].includes(String(v8DiscoveryMode))) {
    errors.push(`${wherePrefix}: discovery_mode must be exploratory_open|locked_decision under philosopher-v8 (got ${v8DiscoveryMode})`);
  }
  if (typeof board.sponsor_approval_ref !== 'string' || board.sponsor_approval_ref.length < 4) {
    errors.push(`${wherePrefix}: sponsor_approval_ref is required under philosopher-v8 — the enabled policy needs a real, readable Sponsor approval record (C-10)`);
  } else if (!fs.existsSync(path.join(WS, board.sponsor_approval_ref))) {
    errors.push(`${wherePrefix}: sponsor_approval_ref ${board.sponsor_approval_ref} has no readable file`);
  }
  if (v8Open && v8Settlements.length > 0) {
    errors.push(`${wherePrefix}: exploratory_mode_cannot_settle — exploratory_open campaigns may never file a settlement (${v8Settlements.length} found)`);
  }
  for (const forbidden of ['BRIEF.json', 'access-log.json', 'lineages.json', 'surprise.json', 'tension-pool.json']) {
    for (const candidate of [path.join(WS, forbidden), path.join(WS, 'writing', forbidden), path.join(WS, 'notebook', forbidden)]) {
      if (fs.existsSync(candidate)) {
        errors.push(`${rel(candidate, WS)}: new_json_expansion_forbidden — v8 only adds clerk_manifest.json and writing/<campaign>-discovery.json`);
      }
    }
  }

  /* ---------- 1. Clerk 分权闸门（INV-V8-04） ---------- */
  const clerkManifest = readJsonSafe(path.join(WS, 'clerk_manifest.json'));
  const hasFinalStamp = Boolean(clerkManifest && clerkManifest.final_receipt_sha256 !== null && clerkManifest.final_receipt_sha256 !== undefined);
  const requireFinalReceipt = Boolean(v8Locked && (v8Settlements.length > 0 || hasFinalStamp));
  const clerkResult = checkClerkWorkspace(WS, { requireFinal: requireFinalReceipt });
  for (const warning of clerkResult.warnings) warnings.push(warning);
  for (const clerkError of clerkResult.errors) errors.push(clerkError);
  if (clerkResult.manifest && schemas.clerkManifest) {
    validate(schemas.clerkManifest, clerkResult.manifest, 'clerk_manifest.json', errors);
  }
  if (v8Locked && v8Settlements.length > 0) {
    if (!clerkManifest || !clerkManifest.final_receipt_sha256) {
      errors.push('clerk_manifest.json: final_receipt_ack_missing — locked_decision settlement needs FINAL-RECEIPT.md/.ack bound in clerk_manifest.final_*');
    }
  }

  /* ---------- 1b. v8.0.1：Gadfly 转录 / 结案对账 / 原文输入 / 假说先验 ---------- */
  if (v801Strict) {
    const campaignKills = killDocs.filter((k) => k.doc && k.doc.campaign_id === campaignId);
    const gadfly = checkGadflyFidelity(WS, campaignKills, { strict: true });
    for (const error of gadfly.errors) errors.push(error);
    for (const warning of gadfly.warnings) warnings.push(warning);

    for (const error of evidenceLadderErrors(v8Settlements, evidenceIndex)) errors.push(error);

    for (const [id, doc] of evidenceIndex.entries()) {
      if (!doc || Number(doc.schema_version) < 4 || !doc.recompute || typeof doc.recompute.script_path !== 'string') continue;
      const inputAbs = typeof doc.recompute.input_path === 'string'
        ? path.join(WS, doc.recompute.input_path)
        : probeInputPathFor(doc.recompute.script_path, WS);
      const where = `evidence/${id}.json`;
      for (const error of textSpanInputErrors({ textSpan: doc.text_span, inputPath: inputAbs })) {
        errors.push(`${where}: ${error}`);
      }
    }

    for (const error of residualPriorErrors(inferenceDocs, hypothesisIndex)) errors.push(error);
  } else if (isV8) {
    warnings.push('clerk_manifest.json: legacy v8 manifest has no engine_version=8.0.1; v8.0.1 Gadfly/ladder/span/prior audits are skipped (migrate and re-settle to enable them)');
  }

  /* ---------- 2. 四阶置信度光谱（INV-V8-01/02） ---------- */
  const powerMaskV8 = readJsonSafe(path.join(WS, 'judge', `power-mask-${campaignId}.json`));
  const commitmentV8 = commitByCampaign.get(campaignId) ? commitByCampaign.get(campaignId).doc : null;
  const holdoutV8 = commitmentV8 && commitmentV8.holdout_declaration ? commitmentV8.holdout_declaration : null;
  const campaignHypsV8 = [...hypothesisIndex.entries()].filter(([, h]) => h.doc && h.doc.campaign_id === campaignId);
  const hypothesisGeneratedAt = (() => {
    const stamps = campaignHypsV8.map(([, h]) => (h.doc.generated_at ? Date.parse(h.doc.generated_at) : NaN)).filter(Number.isFinite);
    if (stamps.length) return Math.min(...stamps);
    const commitmentAt = commitmentV8 && commitmentV8.created_at ? Date.parse(commitmentV8.created_at) : NaN;
    return Number.isFinite(commitmentAt) ? commitmentAt : null;
  })();
  const tierGuard = (where, fn) => {
    try { fn(); } catch (error) { errors.push(`${where}: ${error.code || 'tier_mismatch'}: ${error.message}`); }
  };
  for (const [claimId, doc] of evidenceIndex.entries()) {
    if (!doc || Number(doc.schema_version) < 4) continue;
    const where = `evidence/${claimId}.json`;
    const tier = String(doc.epistemic_tier || '');
    if (!EPISTEMIC_TIERS.includes(tier)) {
      errors.push(`${where}: tier_mismatch — epistemic_tier must be L3/L2/L1/L0 (got ${doc.epistemic_tier || 'absent'})`);
      continue;
    }
    tierGuard(where, () => assertTierStatus(tier, doc.status, { composite_refs: doc.composite_refs, params: v8Params.confidence }));
    if (Array.isArray(doc.composite_refs) && doc.composite_refs.length > 0 && tier === 'L3') {
      errors.push(`${where}: composite_requires_two_lineages — composite evidence may never be capped up to L3 (max_composite_tier=L2)`);
    }
    if (tier === 'L3') {
      const anchor = resolveAnchor(WS, doc.source_note_anchor);
      if (!anchor.ok) {
        errors.push(`${where}: source_note_anchor_missing — L3 evidence needs a notebook/ source-note anchor (${anchor.reason || 'missing'})`);
      }
      const basis = doc.tier_basis || {};
      const regimeId = basis.regime_id;
      const maskRegime = powerMaskV8 && Array.isArray(powerMaskV8.regimes)
        ? powerMaskV8.regimes.find((r) => r && r.regime_id === regimeId) : null;
      if (!regimeId || !maskRegime) {
        errors.push(`${where}: tier_mismatch — L3 tier_basis.regime_id ${regimeId || '(missing)'} has no power-mask record`);
      } else {
        const recomputedPower = typeof maskRegime.power_at_target === 'number' ? maskRegime.power_at_target : maskRegime.w_r;
        if (typeof basis.power_at_target === 'number' && typeof recomputedPower === 'number'
          && Math.abs(basis.power_at_target - recomputedPower) > 1e-9) {
          errors.push(`${where}: tier_mismatch — tier_basis.power_at_target ${basis.power_at_target} != recomputed ${recomputedPower}`);
        }
        const powered = typeof recomputedPower === 'number' && recomputedPower >= 0.80;
        const holdoutOk = basis.pre_registered === true && basis.holdout === true
          && holdoutV8 && typeof holdoutV8.dataset_id === 'string'
          && String(basis.holdout_ref || '') === String(holdoutV8.dataset_id);
        if (!powered && !holdoutOk) {
          errors.push(`${where}: tier_mismatch — L3 requires power_at_target >= 0.80 or a pre-registered holdout declared in the commitment`);
        }
        if (basis.holdout_ref && holdoutV8 && basis.holdout_ref !== holdoutV8.dataset_id) {
          errors.push(`${where}: holdout_mismatch — tier_basis.holdout_ref ${basis.holdout_ref} != commitment holdout ${holdoutV8.dataset_id}`);
        }
      }
      // 时间序防污染：holdout 数据集的结局抓取若早于 H 生成时间，就不是留出测试。
      if (holdoutV8 && holdoutV8.dataset_id && Number.isFinite(hypothesisGeneratedAt)) {
        for (const { doc: source } of sourceDocs) {
          if (!source || !sourceIdentityKeys(source).includes(String(holdoutV8.dataset_id))) continue;
          const fetchedAt = Date.parse(source.fetched_at);
          if (Number.isFinite(fetchedAt) && fetchedAt < hypothesisGeneratedAt) {
            errors.push(`${where}: holdout_contaminated — sources for holdout ${holdoutV8.dataset_id} were fetched before the hypothesis was generated`);
          }
        }
      }
    }
    if (doc.prior !== undefined) tierGuard(where, () => assertTierStatus(tier, doc.status, { params: v8Params.confidence }));
  }

  /* ---------- 3. inference v3：派生血统 + 合成证据（INV-V8-03） ---------- */
  const sourceByIdV8 = new Map(sourceDocs.filter((s) => s.doc && s.doc.source_id).map((s) => [s.doc.source_id, s.doc]));
  const datasetKeyFor = (contrast) => {
    if (contrast && typeof contrast.dataset_id === 'string' && contrast.dataset_id) return contrast.dataset_id;
    const source = contrast && sourceByIdV8.get(contrast.source_id);
    if (source && typeof source.nct_id === 'string' && source.nct_id) return source.nct_id;
    return null;
  };
  for (const { doc: inf, where: iw } of inferenceDocs) {
    if (!inf || Number(inf.schema_version) < 3) continue;
    if (inf.campaign_id && inf.campaign_id !== campaignId) continue;
    const triangulation = inf.triangulation || {};
    const contrasts = Array.isArray(inf.contrasts) ? inf.contrasts : [];
    const residuals = Array.isArray(inf.residuals) ? inf.residuals : [];
    const contrastById = new Map(contrasts.map((c) => [c.contrast_id, c]));
    const lineageItems = [];
    for (const contrast of contrasts) {
      const key = datasetKeyFor(contrast);
      if (key) lineageItems.push({ dataset_id: key, source_id: contrast.source_id });
    }
    const expectedLineages = deriveLineages(lineageItems);
    const declaredLineages = Array.isArray(triangulation.lineages) ? triangulation.lineages : [];
    const sameSet = (a, b) => {
      const A = [...new Set((a || []).map(String))].sort();
      const B = [...new Set((b || []).map(String))].sort();
      return JSON.stringify(A) === JSON.stringify(B);
    };
    for (const lineage of expectedLineages) {
      const hits = declaredLineages.filter((d) => sameSet(d.dataset_ids, lineage.dataset_ids));
      if (hits.length === 0) {
        errors.push(`${iw}: triangulation_lineage_mismatch — derived lineage ${lineage.dataset_ids.join(',')} is missing from triangulation.lineages`);
      } else if (hits.length > 1) {
        errors.push(`${iw}: same_lineage_inflation — lineage ${lineage.dataset_ids.join(',')} is declared ${hits.length} times (slices of one dataset are not independent lineages)`);
      }
    }
    for (const lineage of declaredLineages) {
      if (!expectedLineages.some((expected) => sameSet(expected.dataset_ids, lineage.dataset_ids))) {
        errors.push(`${iw}: triangulation_lineage_mismatch — declared lineage ${lineage.lineage_id || '?'} cannot be derived from the contrasts`);
      }
    }
    for (const problem of detectSameLineageInflation(declaredLineages)) errors.push(`${iw}: ${problem}`);
    // 合成证据：同一 lineage 只取 max(logBF)
    const compositeInputs = residuals
      .map((residual) => {
        const contrast = contrastById.get(residual.contrast_id);
        const key = contrast ? datasetKeyFor(contrast) : null;
        if (!key || typeof residual.log_bf !== 'number') return null;
        return {
          hypothesis_id: residual.hypothesis_id,
          dataset_id: key,
          contrast_id: residual.contrast_id,
          logBF: residual.log_bf,
        };
      })
      .filter(Boolean);
    const computedComposite = compositeEvidence(compositeInputs, policyEntry.policy.params || {});
    const declaredComposite = Array.isArray(triangulation.composite_evidence) ? triangulation.composite_evidence : [];
    for (const entry of declaredComposite) {
      if (!entry || typeof entry.hypothesis_id !== 'string') { errors.push(`${iw}: composite evidence entry without hypothesis_id`); continue; }
      const computed = computedComposite.find((c) => c.hypothesis_id === entry.hypothesis_id);
      if (!computed) { errors.push(`${iw}: composite_requires_two_lineages — ${entry.hypothesis_id} has no residual tensor evidence`); continue; }
      if (String(entry.max_tier) === 'L3') {
        errors.push(`${iw}: composite_requires_two_lineages — composite evidence for ${entry.hypothesis_id} may never claim L3 (max_composite_tier=L2)`);
      }
      if (typeof entry.score === 'number' && Math.abs(entry.score - computed.score) > 1e-6) {
        errors.push(`${iw}: composite_score_mismatch — ${entry.hypothesis_id} declared ${entry.score}, recomputed ${computed.score}`);
      }
      if (Number.isInteger(entry.independent_lineages) && entry.independent_lineages !== computed.independent_lineages) {
        errors.push(`${iw}: composite_requires_two_lineages — ${entry.hypothesis_id} declared ${entry.independent_lineages} lineage(s), recomputed ${computed.independent_lineages}`);
      }
      if (entry.max_tier && entry.max_tier !== computed.max_tier) {
        errors.push(`${iw}: tier_mismatch — ${entry.hypothesis_id} max_tier ${entry.max_tier} != recomputed ${computed.max_tier}`);
      }
    }
    const surpriseCandidates = triangulation.surprise_candidates;
    if (surpriseCandidates !== undefined && !Array.isArray(surpriseCandidates)) {
      errors.push(`${iw}: triangulation.surprise_candidates must be an array`);
    }
  }

  /* ---------- 4. 三层发现报告 + 惊奇回旋（§5.1/§5.3） ---------- */
  if (v8Locked && v8Settlements.length > 0 && !discoveryReport) {
    errors.push(`${discoveryReportWhere}: discovery_report_missing — locked_decision may not settle without its three-layer discovery report`);
  }
  if (discoveryReport) {
    if (discoveryReport.campaign_id !== campaignId) errors.push(`${discoveryReportWhere}: campaign_id ${discoveryReport.campaign_id} != ${campaignId}`);
    if (discoveryReport.discovery_mode !== v8DiscoveryMode) {
      errors.push(`${discoveryReportWhere}: discovery_mode ${discoveryReport.discovery_mode} != board ${v8DiscoveryMode}`);
    }
    const confirmed = Array.isArray(discoveryReport.confirmed) ? discoveryReport.confirmed : [];
    const triangulated = Array.isArray(discoveryReport.triangulated) ? discoveryReport.triangulated : [];
    const frontier = Array.isArray(discoveryReport.frontier) ? discoveryReport.frontier : [];
    if (v8Open && confirmed.length > 0) {
      errors.push(`${discoveryReportWhere}: l2_claim_in_confirmed_section — exploratory_open must keep confirmed=[] (nothing is verified without a freeze)`);
    }
    for (const claim of confirmed) {
      if (!claim || claim.tier !== 'L3') {
        errors.push(`${discoveryReportWhere}: l2_claim_in_confirmed_section — confirmed claims must be tier L3 (got ${claim && claim.tier})`);
        continue;
      }
      for (const ref of Array.isArray(claim.evidence_refs) ? claim.evidence_refs : []) {
        const passport = evidenceIndex.get(ref);
        if (!passport) { errors.push(`${discoveryReportWhere}: confirmed claim ${claim.claim_id} references unknown evidence ${ref}`); continue; }
        if (passport.epistemic_tier !== 'L3' || passport.status !== 'verified') {
          errors.push(`${discoveryReportWhere}: l2_claim_in_confirmed_section — ${claim.claim_id} cites ${ref} (${passport.epistemic_tier}/${passport.status}) which is not L3 verified`);
        }
      }
    }
    for (const claim of triangulated) {
      if (!claim) continue;
      if (claim.tier !== 'L2') errors.push(`${discoveryReportWhere}: tier_mismatch — triangulated claims must be L2 (got ${claim.tier})`);
      const lineages = Number(claim.independent_lineages);
      if (!(lineages >= 2)) errors.push(`${discoveryReportWhere}: composite_requires_two_lineages — ${claim.claim_id} claims triangulation with ${claim.independent_lineages} lineage(s)`);
      for (const ref of Array.isArray(claim.evidence_refs) ? claim.evidence_refs : []) {
        if (!evidenceIndex.has(ref)) errors.push(`${discoveryReportWhere}: triangulated claim ${claim.claim_id} references unknown evidence ${ref}`);
      }
    }
    for (const claim of frontier) {
      if (!claim) continue;
      if (!['L0', 'L1'].includes(String(claim.tier))) {
        errors.push(`${discoveryReportWhere}: tier_mismatch — frontier claims are L0/L1 conjectures (got ${claim.tier}); L2 belongs to triangulated and L3 to confirmed`);
      }
    }
    const surpriseErrors = auditSurpriseRounds(discoveryReport.surprise_rounds, v8Params);
    for (const surpriseError of surpriseErrors) errors.push(`${discoveryReportWhere}: ${surpriseError}`);
    const rounds = Array.isArray(discoveryReport.surprise_rounds) ? discoveryReport.surprise_rounds : [];
    const lastRound = rounds[rounds.length - 1];
    if (rounds.length >= (v8DiscoveryParams.max_surprise_rounds || 2) && lastRound && lastRound.decision === 'continue') {
      errors.push(`${discoveryReportWhere}: surprise_round_exceeded — the last allowed round may not continue (max_surprise_rounds=${v8DiscoveryParams.max_surprise_rounds || 2})`);
    }
    if (schemas.discoveryReport) validate(schemas.discoveryReport, discoveryReport, discoveryReportWhere, errors);
  }

  /* ---------- 5. 形态证据（§4.4：软降级，不设 L2 封顶） ---------- */
  for (const [hypothesisId, entry] of campaignHypsV8) {
    const hyp = entry.doc;
    const shape = hyp.prediction_shape;
    if (!shape || shape === 'monotone') continue;
    const hypWhere = `hypotheses/${hypothesisId}.json`;
    const shapeSpecs = (Array.isArray(hyp.falsifier_specs) ? hyp.falsifier_specs : []).filter((spec) => spec && spec.shape_rule);
    if (shapeSpecs.length === 0) {
      errors.push(`${hypWhere}: non_monotone_shape_missing — prediction_shape=${shape} needs a pre-registered shape_rule (curve_family/windows/turning point/tool)`);
      continue;
    }
    for (const spec of shapeSpecs) {
      tierGuard(hypWhere, () => assertShapeRule(spec.shape_rule));
      const tool = toolCardIndex.get(String(spec.shape_rule.tool_id));
      if (!tool) {
        errors.push(`${hypWhere}: non_monotone_shape_missing — shape_rule.tool_id ${spec.shape_rule.tool_id} is not a registered tool card`);
      } else {
        const modes = (tool.validity_domain && Array.isArray(tool.validity_domain.allowed_result_modes)) ? tool.validity_domain.allowed_result_modes : [];
        if (!modes.includes('continuous_or_curve')) {
          errors.push(`${hypWhere}: tool_validity_domain_mismatch — ${spec.shape_rule.tool_id} cannot certify curve-shape results (allowed: ${modes.join(',') || 'none'})`);
        }
      }
      // 软降级审计：形状结果若存在，必须来自同一工具且不得虚标 L3。
      if (spec.shape_rule.shape_result) {
        try {
          const verdict = classifyShapeContrast({ shape_rule: spec.shape_rule, tool_result: spec.shape_rule.shape_result });
          if (verdict.tier === 'L3' && !(spec.shape_rule.power_at_target >= 0.80 || spec.shape_rule.pre_registered === true)) {
            errors.push(`${hypWhere}: tier_mismatch — an untested shape may not claim L3 (soft degrade to frontier)`);
          }
        } catch (error) {
          errors.push(`${hypWhere}: ${error.code || 'shape_error'}: ${error.message}`);
        }
      }
    }
  }

  /* ---------- 6. 构造空间演化（§5.4：地图必须活） ---------- */
  for (const [, spaceEntry] of spaceIndex) {
    const space = spaceEntry.doc;
    if (!space || space.campaign_id && space.campaign_id !== campaignId) continue;
    if (Number(space.schema_version) < 2 || !Array.isArray(space.evolution_log)) continue;
    const cellIds = new Set((Array.isArray(space.cells) ? space.cells : []).map((c) => String(c && c.cell_id)));
    for (const step of space.evolution_log) {
      if (!step || typeof step !== 'object') continue;
      const triggers = Array.isArray(step.trigger_refs) ? step.trigger_refs : [];
      if (triggers.length === 0) {
        errors.push(`${spaceEntry.where}: evolution_log entry (${step.op || '?'}) needs trigger_refs pointing at IN-*/CR-* — a map may not self-rotate without evidence`);
      }
      for (const ref of triggers) {
        if (!/^(IN|CR)-[0-9]{4}$/.test(String(ref))) {
          errors.push(`${spaceEntry.where}: evolution trigger_ref ${ref} must be an IN-* inference or CR-* crack`);
          continue;
        }
        const exists = String(ref).startsWith('IN-')
          ? inferenceDocs.some((i) => i.doc && i.doc.inference_id === ref)
          : crackDocs.some((c) => c.doc && c.doc.crack_id === ref);
        if (!exists) errors.push(`${spaceEntry.where}: evolution trigger_ref ${ref} does not exist`);
      }
      if (step.op === 'cell_refine') {
        if (!step.parent_cell_id || !Array.isArray(step.child_cell_ids) || step.child_cell_ids.length < 2) {
          errors.push(`${spaceEntry.where}: cell_refine needs parent_cell_id and >=2 child_cell_ids (conservation of coverage)`);
        } else {
          for (const child of step.child_cell_ids) {
            if (!cellIds.has(String(child))) errors.push(`${spaceEntry.where}: cell_refine child cell ${child} does not exist in the space`);
          }
        }
      }
      if (step.op === 'axis_rotate') {
        if (!step.reason && !step.rationale) errors.push(`${spaceEntry.where}: axis_rotate needs a reason`);
      }
    }
  }
}
if (isV8 && errors.length > v8ErrorsStart) {
  // 便于人工核对：v8 闸门确实执行过（不改变退出码语义）。
  warnings.push(`policy: philosopher-v8 gates ran with ${errors.length - v8ErrorsStart} finding(s)`);
}


const reportFor = taskFilter ? `report.${taskFilter}` : 'report';
const selectedPolicy = policyEntry && policyEntry.policy ? policyEntry.policy : {};
const independenceStatus = !selectedPolicy.independence_required
  ? 'degraded_single_model'
  : (board && board.degraded_single_model === true ? 'degraded_single_model' : 'heterogeneous_required');
const report = buildJudgeReport({
  workspace: WS === ROOT ? '.' : WS,
  scope: taskFilter ? `task:${taskFilter}` : 'workspace',
  status: errors.length === 0 ? 'pass' : 'fail',
  counts,
  errors,
  warnings,
  policyEntry,
  independenceStatus,
  assuranceLevel: selectedPolicy.assurance_level,
});
const defaultReportAbs = path.join(WS, 'judge', `${reportFor}.json`);
const reportAbs = reportArg ? path.resolve(reportArg) : defaultReportAbs;
writeReport(report, reportAbs);
report.output = reportAbs;

console.log(`judge: ${report.status.toUpperCase()}  scope=${report.scope}  evidence=${counts.evidence} tools=${counts.tools} hypotheses=${counts.hypotheses} tasks=${counts.tasks} history=${counts.history} sources=${counts.sources} probes=${counts.probes} commitments=${counts.commitments} debts=${counts.debts} kills=${counts.kills} cracks=${counts.cracks} reviews=${counts.reviews} inferences=${counts.inferences} domains=${counts.domains} drafts=${counts.drafts} matrices=${counts.matrices} fingerprints=${counts.fingerprints} bridges=${counts.bridges} predictions=${counts.predictions} spaces=${counts.spaces} recon=${counts.recon} jumps=${counts.jumps} tickets=${counts.tickets}`);
for (const w of warnings) console.log('  warn  ' + w);
for (const e of errors) console.log('  error ' + e);
process.exit(errors.length === 0 ? 0 : 1);
