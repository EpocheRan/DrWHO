#!/usr/bin/env node
/**
 * v7 E2E fixture: build a complete full-v641 campaign (PR-07A).
 *
 * 只供测试使用。用真实 historian freeze-campaign 签票，绝不用手写链事件伪造冻结。
 * 该模块也被 tests/studies/run.mjs 的 E2E-FULL-V641 使用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256, canonical } from '../lib.mjs';
import { normalizedEntropy, powerForCandidate, countUnattackedHighValue } from '../power/metrics.mjs';
import { sePrior, powerAtTarget } from '../power/mde.mjs';
import { snrWeight, zResidual, logBF } from '../rules/residual.mjs';
import { deriveLineages, compositeEvidence } from '../rules/confidence-spectrum.mjs';
import { manuscriptHash, sliceLines } from '../clerk/manuscript.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ENGINE_ROOT = path.resolve(HERE, '..', '..');

export const E2E_CAMPAIGN = 'E2E-V641';
export const E2E_DS = 'NCT00000064';

function writeText(dir, relPath, text) {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}
function writeJson(dir, relPath, obj) {
  writeText(dir, relPath, JSON.stringify(obj, null, 2) + '\n');
}
function touch(dir, relPath, isoTime) {
  const t = new Date(isoTime);
  fs.utimesSync(path.join(dir, relPath), t, t);
}
function runNode(root, script, args, cwd = root) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], {
    cwd, encoding: 'utf8', timeout: 120000,
  });
}

export function setBoard(dir, over = {}) {
  const p = path.join(dir, 'team', 'board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  Object.assign(b, over);
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
  return b;
}

function space(dir) {
  writeJson(dir, 'map/spaces/SP-0001.json', {
    schema: 'drwho.construction_space.v1',
    space_id: 'SP-0001',
    domain_id: 'clinical_rct',
    topic: 'v7 e2e contract space',
    updated_at: '2026-12-02T00:00:00Z',
    axes: [
      { axis_id: 'A1', name: 'route', orthogonality_rationale: 'route is independent of the response layer', levels: ['film', 'lozenge'] },
      { axis_id: 'A2', name: 'layer', orthogonality_rationale: 'layer is independent of route', levels: ['oral contact', 'systemic'] },
      { axis_id: 'A3', name: 'host', orthogonality_rationale: 'host tolerance is independent of both', levels: ['naive', 'smoker'] },
    ],
    cells: [
      { cell_id: 'C01', coordinates: { A1: 'film', A2: 'oral contact', A3: 'naive' }, status: 'contested_crack', high_value: true, summary: 'film oral contact mirror cell' },
      { cell_id: 'C02', coordinates: { A1: 'lozenge', A2: 'oral contact', A3: 'naive' }, status: 'unexplored_blank', high_value: true, summary: 'lozenge comparator mirror cell' },
      { cell_id: 'C03', coordinates: { A1: 'film', A2: 'systemic', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'systemic blank cell' },
      { cell_id: 'C04', coordinates: { A1: 'lozenge', A2: 'systemic', A3: 'smoker' }, status: 'unexplored_blank', high_value: false, summary: 'systemic blank cell' },
      { cell_id: 'C05', coordinates: { A1: 'film', A2: 'oral contact', A3: 'smoker' }, status: 'unexplored_blank', high_value: false, summary: 'host blank cell' },
      { cell_id: 'C06', coordinates: { A1: 'lozenge', A2: 'oral contact', A3: 'smoker' }, status: 'unexplored_blank', high_value: false, summary: 'host blank cell' },
    ],
  });
}

function commitment(dir) {
  writeJson(dir, 'ledger/commitments/C-0001.json', {
    schema: 'drwho.commitment.v1',
    schema_version: 2,
    commitment_id: 'C-0001',
    campaign_id: E2E_CAMPAIGN,
    domain_id: 'clinical_rct',
    space_ref: 'SP-0001',
    jump_ref: 'JP-0001',
    study_mode: 'prospective_blind_test',
    targeted_cells: ['C01'],
    parked_high_value_cells: [{ cell_id: 'C02', defer_reason: 'lozenge comparator mirror deferred to the next campaign' }],
    targeted_datasets: [E2E_DS],
    phase: 2,
    created_at: '2026-12-02T00:00:00Z',
    goal_id: 'goal-e2e-v641',
    public_question: 'Does the film reduce oral contact events relative to the lozenge?',
    hard_core: ['explicit arm order must be compiled from recon, not typed as bare signs'],
    falsifiers: ['if film does not reduce oral contact events, the local contact story fails'],
    status: 'open',
  });
}

const score = (c) => Number((c.V_voi * c.S_leverage * c.P_prior * (c.F_recon / c.C_compute)).toFixed(6));

function jump(dir) {
  const base = [
    { question_id: 'Q1', operator: 'J2_boundary_bypass', target_cells: ['C01'], question_text: 'does short contact film lower oral events than lozenge', decision_stake: 'route advice', prior_basis: 'contact time', V_voi: 0.9, S_leverage: 0.9, P_prior: 0.6, F_recon: 1, C_compute: 1, disposition: 'selected_primary' },
    { question_id: 'Q2', operator: 'J1_crack_refraction', target_cells: ['C01'], question_text: 'does baseline tolerance gate the film-lozenge gap', decision_stake: 'host stratification', prior_basis: 'receptor tolerance', V_voi: 0.7, S_leverage: 0.7, P_prior: 0.5, F_recon: 0, C_compute: 1, disposition: 'pruned_zero_recon' },
    { question_id: 'Q3', operator: 'J3_bridge_projection', target_cells: ['C02'], question_text: 'does buccal AUC predict the oral event gap', decision_stake: 'mechanism test', prior_basis: 'exposure bridge', V_voi: 0.8, S_leverage: 0.8, P_prior: 0.5, F_recon: 1, C_compute: 2, disposition: 'parked_frontier' },
    { question_id: 'Q4', operator: 'J4_voi_challenger', target_cells: ['C03'], question_text: 'does film taste better than lozenge', decision_stake: 'no clinical decision', prior_basis: 'trivial preference', V_voi: 0.2, S_leverage: 0.2, P_prior: 0.5, F_recon: 1, C_compute: 1, disposition: 'rejected_low_voi' },
    { question_id: 'Q5', operator: 'J2_boundary_bypass', target_cells: ['C04'], question_text: 'does swallowing volume explain the residual gap', decision_stake: 'mechanism', prior_basis: 'salivary swallowing', V_voi: 0.85, S_leverage: 0.8, P_prior: 0.55, F_recon: 1, C_compute: 2, disposition: 'parked_frontier' },
    { question_id: 'Q6', operator: 'J1_crack_refraction', target_cells: ['C05'], question_text: 'does the 30 minute tail differ between film and lozenge', decision_stake: 'dosing advice', prior_basis: 'time curve', V_voi: 0.8, S_leverage: 0.7, P_prior: 0.5, F_recon: 1, C_compute: 1.5, disposition: 'parked_frontier' },
  ];
  writeJson(dir, 'ledger/jumps/JP-0001.json', {
    schema: 'drwho.jump_portfolio.v1',
    jump_id: 'JP-0001',
    campaign_id: E2E_CAMPAIGN,
    space_ref: 'SP-0001',
    recon_ref: 'E2E-V641-recon',
    generated_at: '2026-12-02T00:00:00Z',
    covered_operators: ['J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection', 'J4_voi_challenger'],
    candidates: base.map((c) => ({ ...c, expected_jump_score: score(c) })),
    selected_question_id: 'Q1',
  });
}

function recon(dir) {
  const doc = {
    schema: 'drwho.recon_snapshot.v2',
    schema_version: 2,
    recon_id: 'E2E-V641-recon',
    campaign_id: E2E_CAMPAIGN,
    domain_id: 'clinical_rct',
    inspected_at: '2026-12-02T00:00:00Z',
    outcome_counts_inspected: false,
    scope_note: 'headers only; no per-arm counts were read',
    records: [{
      dataset_id: E2E_DS,
      design_metadata: 'RANDOMIZED / OPEN',
      total_enrollment_or_rows: 321,
      arm_or_series_labels: ['Film', 'Lozenge'],
      available_covariate_headers: ['Age', 'Sex'],
      endpoint_terms_present: ['Nausea', 'Hiccups', 'Throat irritation'],
      adverse_event_terms_present: [
        { term: 'Nausea', organ_system: 'Gastrointestinal disorders' },
        { term: 'Hiccups', organ_system: 'Respiratory, thoracic and mediastinal disorders' },
        { term: 'Throat irritation', organ_system: 'Respiratory, thoracic and mediastinal disorders' },
        { term: 'Headache', organ_system: 'Nervous system disorders' },
        { term: 'Dizziness', organ_system: 'Nervous system disorders' },
      ],
      outcome_measures_headers: [{ title: 'Craving relief', measure_type: 'MEAN', param_type: 'MEAN', unit: 'mmHg', time_frame: '0-30 min' }],
      participant_flow_headers: { has_flow_module: true, drop_withdraw_reasons_listed: ['Adverse event'] },
      reporting_threshold_meta: 'frequencyThreshold=1',
      design_anomalies_noted: ['module casing mismatch between armGroups and eventGroups'],
    }],
  };
  writeJson(dir, 'sources/recon/E2E-V641-recon.json', doc);
  touch(dir, 'sources/recon/E2E-V641-recon.json', '2026-12-02T00:00:00Z');
}

function drafts(dir) {
  const slots = ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'];
  for (let i = 0; i < 8; i++) {
    const n = String(i + 1).padStart(4, '0');
    writeJson(dir, `hypotheses/drafts/${E2E_CAMPAIGN}/HD-${n}.json`, {
      schema: 'drwho.hypothesis_draft.v1',
      draft_id: `HD-${n}`,
      campaign_id: E2E_CAMPAIGN,
      draft_slot: slots[i % slots.length],
      statement: `Draft ${i + 1}: competing explanation for the oral-contact contrast (${slots[i % slots.length]}).`,
      mechanism: `Mechanism ${i + 1}: a competing pathway in the ${slots[i % slots.length]} slot.`,
      confidence: 0.4,
    });
  }
}

function matrix(dir) {
  const body = {
    schema: 'drwho.discrimination_matrix.v3',
    schema_version: 3,
    matrix_id: 'DM-E2E-V641',
    campaign_id: E2E_CAMPAIGN,
    domain_id: 'clinical_rct',
    draft_count: 8,
    draft_refs: ['HD-0001', 'HD-0002', 'HD-0003', 'HD-0004', 'HD-0005', 'HD-0006', 'HD-0007', 'HD-0008'],
    covered_draft_slots: ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'],
    datasets_grouping: [{
      dataset_id: E2E_DS,
      zero_cell_rule: 'haldane_anscombe_0_5',
      negative_control_terms: ['Headache', 'Dizziness'],
      term_assignments: [
        { term: 'Nausea', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'mouth and throat contact surface' },
        { term: 'Throat irritation', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'pharyngeal contact surface' },
      ],
      excluded_with_reason: [{ term: 'Hiccups', reason: 'phrenic reflex, not a direct mucosal contact event' }],
    }],
    regimes: [
      { regime_id: 'R1', dataset_id: E2E_DS, exposed_arm: 'Film', comparator_arm: 'Lozenge', metric_kind: 'binary_event_rate', description: 'oral event rate', reachability: 'exists_now' },
      { regime_id: 'R2', dataset_id: E2E_DS, exposed_arm: 'Film', comparator_arm: 'Lozenge', metric_kind: 'time_curve_auc', description: 'craving AUC', reachability: 'exists_now' },
    ],
    rows: [
      { hypothesis_id: 'H-0092', predictions: ['-', '-'], cell_orders: ['exposed_lt_comparator', 'exposed_lt_comparator'] },
      { hypothesis_id: 'H-0093', predictions: ['+', '+'], cell_orders: ['exposed_gt_comparator', 'exposed_gt_comparator'] },
    ],
    prediction_semantics: 'exposed_lt_comparator = film lower than lozenge',
  };
  writeJson(dir, 'hypotheses/matrices/DM-E2E-V641.json', { ...body, matrix_hash: sha256(canonical(body)) });
  touch(dir, 'hypotheses/matrices/DM-E2E-V641.json', '2026-12-02T00:10:00Z');
}

function hypothesisDoc(id, role, statement, preds, specId) {
  const specs = [{
    id: specId,
    predicate: role === 'contender' ? 'film oral event rate is not lower than lozenge' : 'film oral event rate is not higher than lozenge',
    reachability: 'exists_now',
    evidence_mode: 'A_counterfactual_contrast',
    decision_rule: { metric: 'rd', baseline_or_null: '0', operator: 'ci_excludes_null', threshold: 0, uncertainty_gate: 'ci95_excludes_threshold' },
  }];
  return {
    schema: 'drwho.hypothesis.v3',
    schema_version: 3,
    hypothesis_id: id,
    campaign_id: E2E_CAMPAIGN,
    domain_id: 'clinical_rct',
    role_in_set: role,
    testability: 'testable',
    statement,
    system_and_unit: 'trial arm × event term',
    generative_mechanism: 'longer buccal contact increases salivary swallowing of the active agent',
    boundary_and_modulator: { modulator: 'contact time', switching_condition: 'when contact time goes to zero the local term vanishes' },
    observable_signature: 'film has fewer oral contact events than lozenge at similar systemic exposure',
    domain_slots: {
      exposure_and_route: 'oral film vs lozenge',
      comparator_and_blinding: 'open label active comparator',
      biological_pathway: 'local contact and salivary swallowing',
      endpoint_window: 'acute 5 day window',
    },
    matrix_predictions: preds,
    falsifiers: [role === 'contender' ? 'film oral event rate is not lower than lozenge' : 'film oral event rate is not higher than lozenge'],
    falsifier_specs: specs,
    falsifier_hash: sha256(canonical(specs)),
  };
}

function hypotheses(dir) {
  writeJson(dir, 'hypotheses/H-0092.json', hypothesisDoc('H-0092', 'contender', '口含膜比含片减少口腔接触事件，因为短接触减少唾液吞咽。', [
    { regime_id: 'R1', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'Film has fewer oral events than lozenge.' },
    { regime_id: 'R2', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'Film has a lower craving AUC tail than lozenge.' },
  ], 'H-0092-F1'));
  writeJson(dir, 'hypotheses/H-0093.json', hypothesisDoc('H-0093', 'null_or_artifact', '口含膜与含片的口腔事件差别是开放标签报告偏倚造成。', [
    { regime_id: 'R1', expected_order: 'exposed_gt_comparator', plain_direction_sentence: 'Film reports more oral events than lozenge.' },
    { regime_id: 'R2', expected_order: 'exposed_gt_comparator', plain_direction_sentence: 'Film has a higher craving tail than lozenge.' },
  ], 'H-0093-F1'));
  touch(dir, 'hypotheses/H-0092.json', '2026-12-02T00:20:00Z');
  touch(dir, 'hypotheses/H-0093.json', '2026-12-02T00:20:00Z');
}

function prefreeze(dir) {
  const h = (p) => sha256(fs.readFileSync(path.join(dir, p), 'utf8'));
  writeJson(dir, `judge/prefreeze-reviews/PF-${E2E_CAMPAIGN}.json`, {
    schema: 'drwho.prefreeze_review.v1',
    review_id: `PF-${E2E_CAMPAIGN}`,
    campaign_id: E2E_CAMPAIGN,
    reviewer_role: 'PreFreezeAuditor',
    reviewed_at: '2026-12-02T00:30:00Z',
    checked_hashes: {
      recon_sha256: h('sources/recon/E2E-V641-recon.json'),
      commitment_sha256: h('ledger/commitments/C-0001.json'),
      matrix_sha256: h('hypotheses/matrices/DM-E2E-V641.json'),
      hypotheses_sha256: { 'H-0092': h('hypotheses/H-0092.json'), 'H-0093': h('hypotheses/H-0093.json') },
    },
    checks: {
      prose_vs_matrix_direction_match: 'pass',
      exhaustive_recon_term_partition: 'pass',
      quantitative_decision_rules_bound: 'pass',
      intra_source_outcome_headers_checked: 'pass',
      intra_source_outcome_headers_accounted: 'pass',
    },
    verdict: 'ready_to_freeze',
    notes: ['e2e fixture'],
  });
  touch(dir, `judge/prefreeze-reviews/PF-${E2E_CAMPAIGN}.json`, '2026-12-02T00:30:00Z');
}

/** 写入完整契约并签出真实冻结票据；返回 ticket/事件信息。 */
export function seedV641Campaign(dir, opts = {}) {
  setBoard(dir, {
    campaign_id: E2E_CAMPAIGN,
    goal_id: 'goal-e2e-v641',
    campaign_policy: 'full-v641',
    domain_id: 'clinical_rct',
    requires_scout: false,
    degraded_single_model: false,
    state: 'open',
    tasks: [],
    settlements: [],
    next_task: null,
  });
  space(dir);
  commitment(dir);
  jump(dir);
  recon(dir);
  drafts(dir);
  matrix(dir);
  hypotheses(dir);
  const gov = runNode(dir, 'campaign/create-governance.mjs', ['--root', dir], dir);
  if (gov.status !== 0) throw new Error(`create-governance failed: ${gov.stdout || ''}${gov.stderr || ''}`);
  prefreeze(dir);
  if (opts.freeze === false) return { dir };
  return freezeV641(dir);
}

export function freezeV641(dir, campaignId = E2E_CAMPAIGN) {
  const proc = runNode(dir, 'historian.mjs', ['freeze-campaign', campaignId, '--root', dir], dir);
  const ticketPath = path.join(dir, 'judge', 'freeze-tickets', `${campaignId}.json`);
  const eventsFile = path.join(dir, 'history', 'events.jsonl');
  const events = fs.existsSync(eventsFile)
    ? fs.readFileSync(eventsFile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const freezeEv = events.filter((ev) => ev && ev.type === 'campaign-freeze').slice(-1)[0] || null;
  const ticket = fs.existsSync(ticketPath) ? JSON.parse(fs.readFileSync(ticketPath, 'utf8')) : null;
  return {
    status: proc.status,
    output: `${proc.stdout || ''}${proc.stderr || ''}`,
    ticketExists: fs.existsSync(ticketPath),
    ticketHash: fs.existsSync(ticketPath) ? sha256(fs.readFileSync(ticketPath, 'utf8')) : null,
    eventCount: events.filter((ev) => ev && ev.type === 'campaign-freeze').length,
    chainEvent: !!freezeEv,
    freezeSeq: freezeEv ? freezeEv.seq : null,
    freezeAt: freezeEv ? freezeEv.at : null,
    allowedToolsCount: ticket && Array.isArray(ticket.allowed_tools) ? ticket.allowed_tools.length : 0,
  };
}

/** 冻结后写一张 v3 护照（status=hypothesis）；返回 doc 与事件信息。 */
export function addV3Passport(dir, { claimId = 'CL-9901', overrides = {} } = {}) {
  const events = fs.readFileSync(path.join(dir, 'history', 'events.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const freezeEv = events.filter((ev) => ev && ev.type === 'campaign-freeze').slice(-1)[0];
  const reconDoc = JSON.parse(fs.readFileSync(path.join(dir, 'sources/recon/E2E-V641-recon.json'), 'utf8'));
  const anomalies = reconDoc.records[0].design_anomalies_noted || [];
  const span = 'Nausea';
  writeJson(dir, 'sources/src-9901.json', {
    url: 'https://example.org/e2e',
    fetched_at: new Date(Date.now() + 60000).toISOString(),
    source_status: 'fetched',
    text: `header-only fixture text mentions ${span} and Throat irritation`,
  });
  const doc = {
    schema: 'drwho.evidence_passport.v3',
    schema_version: 3,
    claim_id: claimId,
    source_id: 'src-9901',
    domain_id: 'clinical_rct',
    epistemic_role: 'prospective_test',
    frozen_against_seq: freezeEv.seq,
    text_span: span,
    locator: { url: 'https://example.org/e2e', fetched_at: new Date(Date.now() + 60000).toISOString() },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 2,
    contrast_key: {
      dataset_id: E2E_DS,
      exposed_arm: 'Film',
      control_arm: 'Lozenge',
      endpoint_term: 'Nausea',
    },
    inherited_anomalies: [...anomalies],
    status: 'hypothesis',
    ...overrides,
  };
  writeJson(dir, `evidence/${claimId}.json`, doc);
  return doc;
}

export function applyV3Tamper(dir, kind, claimId = 'CL-9901') {
  if (kind === 'duplicate_contrast') {
    const base = JSON.parse(fs.readFileSync(path.join(dir, 'evidence', `${claimId}.json`), 'utf8'));
    writeJson(dir, 'evidence/CL-9902.json', { ...base, claim_id: 'CL-9902' });
    return;
  }
  if (kind === 'dropped_anomaly') {
    const p = path.join(dir, 'evidence', `${claimId}.json`);
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    doc.inherited_anomalies = [];
    writeJson(dir, `evidence/${claimId}.json`, doc);
    return;
  }
  if (kind === 'prospective_before_freeze') {
    const p = path.join(dir, 'evidence', `${claimId}.json`);
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    doc.locator.fetched_at = '2020-01-01T00:00:00.000Z';
    writeJson(dir, `evidence/${claimId}.json`, doc);
    return;
  }
  throw new Error(`unknown tamper kind ${kind}`);
}

/** 在 fixture 内启用某个尚未全局激活的 policy（只改工作区副本）。 */
export function enablePolicyInFixture(dir, policyId) {
  const p = path.join(dir, 'policies', `${policyId}.json`);
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  doc.enabled = true;
  writeJson(dir, `policies/${policyId}.json`, doc);
}

export function runJudgeOn(dir, reportPath, judgeRoot = ENGINE_ROOT) {
  return runNode(judgeRoot, 'judge.mjs', ['--root', dir, '--report', reportPath], judgeRoot);
}

/* ---------------- PR-10 v7 convergence fixture（IN v2 + supersedes + power mask） ---------------- */

function appendSignedEvent(dir, type, relPath) {
  const file = path.join(dir, 'history', 'events.jsonl');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  const seq = lines.length + 1;
  const prev = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
  const payloadHash = sha256(fs.readFileSync(path.join(dir, relPath), 'utf8'));
  const at = new Date().toISOString();
  const body = { seq, at, type, payload_path: relPath, payload_hash: payloadHash };
  const ev = { sig: 2, ...body, hash: sha256(prev + canonical(body)), prev_hash: prev };
  fs.appendFileSync(file, JSON.stringify(ev) + '\n', 'utf8');
  const head = JSON.parse(fs.readFileSync(path.join(dir, 'history', 'HEAD.json'), 'utf8'));
  head.count = seq;
  head.head_hash = ev.hash;
  head.at = at;
  fs.writeFileSync(path.join(dir, 'history', 'HEAD.json'), JSON.stringify(head, null, 2) + '\n', 'utf8');
  return ev;
}

function v3Hypothesis() {
  return {
    schema: 'drwho.hypothesis.v4', schema_version: 4, hypothesis_id: 'H-0001', campaign_id: V7_CAMP,
    domain_id: 'clinical_rct', role_in_set: 'contender', testability: 'testable',
    statement: 'Parent mechanism predicts a positive parent contrast.',
    system_and_unit: 'trial arm pair', generative_mechanism: 'parent mechanism description',
    boundary_and_modulator: { modulator: 'host', switching_condition: 'host severity flips the sign' },
    observable_signature: 'parent signature', domain_slots: {
      exposure_and_route: 'film vs lozenge', comparator_and_blinding: 'open label',
      biological_pathway: 'local contact', endpoint_window: '12 months',
    },
    matrix_predictions: [
      { regime_id: 'R1', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'film lower' },
      { regime_id: 'R2', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'film lower' },
    ],
    falsifiers: ['parent contrast is not positive'], falsifier_specs: [{
      id: 'F-P', predicate: 'parent contrast is not positive', reachability: 'exists_now',
      evidence_mode: 'A_counterfactual_contrast',
      decision_rule: { metric: 'md', operator: '<', threshold: 0, uncertainty_gate: 'ci95_excludes_threshold', unit: 'mg/L' },
    }], falsifier_hash: null, compiled_from: { spec_path: null, spec_sha256: null, compiler_version: 1 },
  };
}

function v4Child(evidence = true) {
  const specs = [{
    id: 'F-C', predicate: 'child contrast is not lower than the parent bound', reachability: 'exists_now',
    evidence_mode: 'A_counterfactual_contrast',
    decision_rule: { metric: 'md', operator: '<', threshold: 0, uncertainty_gate: 'ci95_excludes_threshold', unit: 'mg/L' },
  }];
  return {
    schema: 'drwho.hypothesis.v4', schema_version: 4, hypothesis_id: 'H-0002', campaign_id: V7_CAMP,
    domain_id: 'clinical_rct', role_in_set: 'synthesis', testability: 'testable',
    statement: 'Child synthesis unifies the parent crack without boundary cutting.',
    system_and_unit: 'trial arm pair', generative_mechanism: 'latent modulator synthesis',
    boundary_and_modulator: { modulator: 'host', switching_condition: 'host severity flips the sign' },
    observable_signature: 'child signature', domain_slots: {
      exposure_and_route: 'film vs lozenge', comparator_and_blinding: 'open label',
      biological_pathway: 'local contact', endpoint_window: '12 months',
    },
    matrix_predictions: [
      { regime_id: 'R1', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'film lower' },
      { regime_id: 'R2', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'film lower' },
    ],
    falsifiers: ['child contrast is not lower than the parent bound'], falsifier_specs: specs, falsifier_hash: sha256(canonical(specs)),
    supersedes: 'H-0001', mutation_type: 'latent_modulator', resolved_anomaly_refs: ['CR-0001'],
    novel_predictions: ['A host-stratified sign flip appears only under severe baseline.'], crack_refs: ['CR-0001'],
    compiled_from: { spec_path: null, spec_sha256: null, compiler_version: 1 },
    ...(evidence ? { convergence_claim: { status: 'progressive_synthesis' } } : {}),
  };
}

export function seedV7ConvergenceArtifacts(dir, opts = {}) {
  seedV7Artifacts(dir);
  // power mask（v7 冻结票据会绑定它；此处直接作为判卷输入）
  writeJson(dir, 'judge/power-mask-P99-V7.json', {
    schema: 'drwho.power_mask.v1', campaign_id: V7_CAMP, compiler_version: 1,
    regimes: [{ regime_id: 'R1', w_r: 0.9, disposition: 'power_ok', theta_target: 2 }],
    maximin: { pairs: [], min_pair_distance: 1, conjunctive_ok: true },
  });
  // 冻结事件（只用于 IN v2 的 freeze_seq 校验；本 fixture 不涉及 commitment 票据门）
  writeJson(dir, 'judge/freeze-tickets/P99-V7.json', { schema: 'drwho.freeze_ticket.v1', ticket_id: 'FT-P99-V7', campaign_id: V7_CAMP });
  const freezeEv = appendSignedEvent(dir, 'campaign-freeze', 'judge/freeze-tickets/P99-V7.json');
  const contrast = { contrast_id: 'C1', regime_id: 'R1', dataset_id: 'NCT-V7-1', theta_hat: 2.5, se: 1, ci_low: 0.5, ci_high: 4.5, unit: 'mg/L', theta_target: 2, delta0: 1 };
  const w = 1 / (1 + Math.pow(1 / Math.max(2, 1), 2)); // se=1, ref=max(2,1)=2 -> 0.8
  contrast.info_weight = w;
  const z = (2.5 - 0) / Math.sqrt(1 + 1);
  const bf = 0.5 * Math.log(1 / (1 + 1)) - 0.5 * Math.pow(2.5 - 0, 2) / 2 + 0.5 * Math.pow(2.5 / 1, 2);
  const residuals = [{ hypothesis_id: 'H-0001', contrast_id: 'C1', mu: 0, tau: 1, z_residual: z, log_bf: bf, counted_in_evolution: true }];
  const hypothesisEvidence = opts.childEvidence === false ? {} : {
    'H-0002': { corroborated: [
      { contrast_id: 'C1', info_weight: w, dataset_id: 'NCT-V7-1' },
      { contrast_id: 'C2', info_weight: w, dataset_id: 'NCT-V7-2' },
    ] },
  };
  writeJson(dir, 'inferences/IN-0001.json', {
    schema: 'drwho.inference.v2', schema_version: 2, inference_id: 'IN-0001', campaign_id: V7_CAMP,
    freeze_seq: freezeEv.seq,
    contrasts: [contrast],
    residuals,
    hypothesis_evidence: hypothesisEvidence,
    derivation_hash: sha256(canonical({ contrasts: [contrast], residuals })),
  });
  const cr = JSON.parse(fs.readFileSync(path.join(dir, 'map/cracks/CR-0001.json'), 'utf8'));
  cr.regime_refs = ['R1'];
  writeJson(dir, 'map/cracks/CR-0001.json', cr);
  const parent = v3Hypothesis();
  parent.falsifier_hash = sha256(canonical(parent.falsifier_specs));
  writeJson(dir, 'hypotheses/H-0001.json', parent);
  const child = v4Child(opts.childEvidence !== false);
  writeJson(dir, 'hypotheses/H-0002.json', child);
  return { freezeSeq: freezeEv.seq, contrast, residuals };
}


const V7_CAMP = 'P99-V7';

function bytesSha256(file) {
  return 'sha256:' + cryptoHash(file);
}
import crypto from 'node:crypto';
function cryptoHash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function seedV7Artifacts(dir) {
  // board：清掉测试基座任务卡，避免 board projection stale
  const tasksDir = path.join(dir, 'team/tasks');
  if (fs.existsSync(tasksDir)) {
    for (const name of fs.readdirSync(tasksDir)) if (/^T-[0-9]{4}\.json$/.test(name)) fs.rmSync(path.join(tasksDir, name), { force: true });
  }
  setBoard(dir, {
    campaign_id: V7_CAMP, goal_id: 'goal-p99-v7', campaign_policy: 'full-v70', domain_id: 'clinical_rct',
    requires_scout: false, degraded_single_model: false, state: 'open', tasks: [], settlements: [], next_task: null,
  });
  const policyHash = bytesSha256(path.join(dir, 'policies/full-v70.json'));
  const lensHash = bytesSha256(path.join(dir, 'domains/clinical_rct.json'));
  writeJson(dir, 'campaign/governance.json', {
    schema: 'drwho.campaign_governance.v1',
    campaign_id: V7_CAMP, goal_id: 'goal-p99-v7',
    policy: { id: 'full-v70', version: '7.0.0', sha256: policyHash },
    domain: { id: 'clinical_rct', lens_sha256: lensHash },
    independence: { mode: 'heterogeneous_required', critic_roles: ['Skeptic', 'Reader'] },
    allowed_tools: [], approved_at: '2026-12-02T00:00:00Z',
  });
  writeJson(dir, 'sources/src-0001.json', {
    url: 'https://example.org/v7-methods', fetched_at: '2026-12-02T00:00:00Z',
    source_status: 'fetched', text: 'Prior methods literature reports a CRP change SD 1.0 mg/L in stable cohorts.',
  });
  writeJson(dir, 'sources/recon/v7-recon.json', {
    schema: 'drwho.recon_snapshot.v3', schema_version: 3, recon_id: 'v7-recon', campaign_id: V7_CAMP,
    domain_id: 'clinical_rct', inspected_at: '2026-12-02T00:00:00Z', outcome_counts_inspected: false,
    records: [{
      dataset_id: 'NCT-V7-1', design_metadata: 'RANDOMIZED / OPEN', total_enrollment_or_rows: 100,
      arm_or_series_labels: ['Film', 'Lozenge'], available_covariate_headers: ['Age'],
      adverse_event_terms_present: [{ term: 'Nausea', organ_system: 'Gastrointestinal disorders' }],
      outcome_measures_headers: [{ title: 'Change in CRP', measure_type: 'MEAN', param_type: 'MEAN', unit: 'mg/L', time_frame: 'Mean of 6- and 12-months', estimand_kind: 'change_from_baseline' }],
      participant_flow_headers: { has_flow_module: true, drop_withdraw_reasons_listed: [] },
      design_anomalies_noted: ['open label'],
      denom_by_outcome: [{ endpoint_header: 'Change in CRP', n_exposed: 16, n_comparator: 17, denominator_source: 'outcome_group_denom' }],
      prior_sd_reference: [{ value: 1, unit: 'mg/L', source_id: 'src-0001', applicable_to: ['Change in CRP'], pre_trial: true, text_span_anchor: 'SD 1.0 mg/L' }],
    }],
  });
  for (let i = 1; i <= 6; i++) {
    writeJson(dir, `hypotheses/drafts/${V7_CAMP}/HD-000${i}.json`, {
      schema: 'drwho.hypothesis_draft.v1', draft_id: `HD-000${i}`, campaign_id: V7_CAMP,
      draft_slot: ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'][i % 4],
      statement: `Draft ${i}: competing v7 explanation.`, mechanism: `Mechanism ${i}: v7 fixture mechanism.`, confidence: 0.4,
    });
  }
  writeJson(dir, 'map/cracks/CR-0001.json', {
    schema: 'drwho.crack.v1', crack_id: 'CR-0001', claim_a: 'a', claim_b: 'b', statement: 'fixture open crack',
    evidence_refs: [], status: 'open', bridge_ref: null,
  });
  const qdefs = [
    { id: 'Q1', op: 'J2_boundary_bypass', signs: ['+', '-', '0', '+', '-', '+'] },
    { id: 'Q2', op: 'J1_crack_refraction', signs: ['+', '+', '-', '-', '0', '+'] },
    { id: 'Q3', op: 'J3_bridge_projection', signs: ['-', '+', '-', '0', '+', '-'] },
    { id: 'Q4', op: 'J4_voi_challenger', signs: ['+', '-', '+', '-', '0', '+'] },
    { id: 'Q5', op: 'J2_boundary_bypass', signs: ['0', '+', '-', '+', '-', '0'] },
    { id: 'Q6', op: 'J1_crack_refraction', signs: ['+', '-', '0', '-', '+', '+'] },
  ];
  // v7.0.1：草稿必须显式记录方向，divergence 不再允许由 Lead 手填符号。
  for (let di = 0; di < 6; di++) {
    const draftPath = path.join(dir, `hypotheses/drafts/${V7_CAMP}/HD-000${di + 1}.json`);
    const draft = JSON.parse(fs.readFileSync(draftPath, 'utf8'));
    draft.draft_predictions = qdefs.map((q) => ({ question_id: q.id, sign: q.signs[di] }));
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2) + '\n', 'utf8');
  }
  const divergence = {
    schema: 'drwho.jump_divergence.v1', jump_id: 'JP-0001', campaign_id: V7_CAMP,
    draft_ids: Array.from({ length: 6 }, (_, i) => `HD-000${i + 1}`),
    questions: qdefs.map((q) => ({ question_id: q.id, signs: q.signs.map((sign, i) => ({ draft_id: `HD-000${i + 1}`, sign })) })),
    recorded_at: '2026-12-02T00:00:00Z',
  };
  writeJson(dir, 'ledger/jumps/v7-divergence.json', divergence);
  const chosen = qdefs.map((q, i) => {
    const hSplit = normalizedEntropy(q.signs);
    const leverage = 1 + 0.5 * (i === 0 ? 1 : 0); // Q1 linked to CR-0001（无 commitment 时 high_value 计数为 0）
    const cCompute = 1;
    const se = sePrior({ metric_kind: 'continuous_mean', n1: 16, n2: 17, sigma_prior: 1 });
    const power = powerAtTarget({ theta_target: 2, se });
    const eigr = hSplit * power * leverage / cCompute;
    return { q, hSplit, leverage, eigr };
  });
  const best = chosen.reduce((m, x) => (x.eigr > m.eigr ? x : m), chosen[0]);
  writeJson(dir, 'ledger/jumps/JP-0001.json', {
    schema: 'drwho.jump_portfolio.v2', schema_version: 2, jump_id: 'JP-0001', campaign_id: V7_CAMP,
    space_ref: 'SP-0001', recon_ref: 'v7-recon', divergence_ref: 'ledger/jumps/v7-divergence.json',
    divergence_sha256: sha256(fs.readFileSync(path.join(dir, 'ledger/jumps/v7-divergence.json'), 'utf8')),
    generated_at: '2026-12-02T00:00:00Z',
    covered_operators: ['J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection', 'J4_voi_challenger'],
    candidates: chosen.map(({ q, eigr, leverage }) => ({
      question_id: q.id, operator: q.op, target_cells: ['C01a'], question_text: `v7 candidate question ${q.id}`,
      decision_stake: 'fixture decision', prior_basis: 'fixture prior basis',
      power_inputs: { dataset_id: 'NCT-V7-1', endpoint_header: 'Change in CRP', metric_kind: 'continuous_mean', theta_target: 2, sigma_prior: 1 },
      f_recon: 1, c_compute: 1, eigr, linked_crack_refs: q.id === 'Q1' ? ['CR-0001'] : [],
      disposition: 'parked_frontier',
    })).map((c) => (c.question_id === best.q.id ? { ...c, disposition: 'selected_primary' } : c)),
    selected_question_id: best.q.id,
  });
  // SP v2：一次合法 cell_refine（C01 → C01a/C01b），高价值格有映射
  writeJson(dir, 'map/spaces/SP-0001.json', {
    schema: 'drwho.construction_space.v1', schema_version: 2, space_id: 'SP-0001', domain_id: 'clinical_rct',
    topic: 'v7 topology fixture', updated_at: '2026-12-02T00:00:00Z',
    axes: [
      { axis_id: 'A1', name: 'route', orthogonality_rationale: 'route independent of layer', levels: ['film', 'lozenge'] },
      { axis_id: 'A2', name: 'layer', orthogonality_rationale: 'layer independent of route', levels: ['oral', 'systemic'] },
      { axis_id: 'A3', name: 'host', orthogonality_rationale: 'host independent', levels: ['naive', 'smoker'] },
    ],
    cells: [
      { cell_id: 'C01a', coordinates: { A1: 'film', A2: 'oral', A3: 'naive' }, status: 'contested_crack', high_value: true, summary: 'refined child cell' },
      { cell_id: 'C01b', coordinates: { A1: 'film', A2: 'oral', A3: 'smoker' }, status: 'unexplored_blank', high_value: false, summary: 'refined child cell' },
      { cell_id: 'C02', coordinates: { A1: 'lozenge', A2: 'oral', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'comparator cell' },
      { cell_id: 'C03', coordinates: { A1: 'lozenge', A2: 'systemic', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'blank cell' },
      { cell_id: 'C04', coordinates: { A1: 'film', A2: 'systemic', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'blank cell' },
      { cell_id: 'C05', coordinates: { A1: 'film', A2: 'oral', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'blank cell' },
      { cell_id: 'C06', coordinates: { A1: 'lozenge', A2: 'oral', A3: 'smoker' }, status: 'unexplored_blank', high_value: false, summary: 'blank cell' },
    ],
    evolution_log: [{
      op: 'cell_refine', at: '2026-12-02T00:00:00Z', reason: 'contested cell split by host severity',
      before: { axis_ids: ['A1', 'A2', 'A3'], cell_ids: ['C01', 'C02', 'C03', 'C04', 'C05', 'C06'], high_value_cell_ids: ['C01'] },
      after: { axis_ids: ['A1', 'A2', 'A3'], cell_ids: ['C01a', 'C01b', 'C02', 'C03', 'C04', 'C05', 'C06'] },
      parent_cell_id: 'C01', child_cell_ids: ['C01a', 'C01b'],
      cell_mapping: [{ from: 'C01', to: 'C01a' }], retired_high_value: [], artifact_refs: ['CR-0001'],
    }],
  });
}

/* ================================================================== *
 * v8 机器哲人 E2E fixture（PR-13C / PR-14 的测试底座）
 *
 * seedV8Campaign 用**真实脚本**搭起一套可判卷的 v8 战役：
 *   board(policy=philosopher-v8, discovery_mode) → SP → recon(v3, 双数据集)
 *   → HD/divergence → spec → commitment → governance → compile-contract
 *   → PreFreezeAuditor(PF) → notebook/NOTES.md + OBS → clerk_manifest
 *   → PREFREEZE-RECEIPT(+ack, pack-workspace --finalize-pre)
 *   → historian freeze-campaign（locked）或 open-exploration（open）
 *   → 开牌：L3 护照 + L2 锁后探索 + IN v3 三角张量 + 三层发现报告
 *   → FINAL-RECEIPT(+ack) + settlement。
 * 任何一步失败都抛错，绝不用手写链事件伪造冻结。
 * ================================================================== */

export const V8_CAMPAIGN = 'E2E-V8';
export const V8_DS = 'NCT00000088';
export const V8_DS2 = 'NCT00000089';
export const V8_SPEC = 'hypotheses/spec/SPEC-E2E-V8.json';
export const V8_NOTES = 'notebook/NOTES.md';
export const V8_OBS = 'notebook/observations/OBS-0001.md';
export const V8_REPORT = 'notebook/REPORT.md';
export const V8_DISCOVERY = `writing/${V8_CAMPAIGN}-discovery.json`;
export const V8_TICKET = `judge/freeze-tickets/${V8_CAMPAIGN}.json`;

const V8_PRE_ARTIFACTS = [
  'map/spaces/SP-0001.json',
  'ledger/jumps/JP-0001.json',
  'ledger/commitments/C-0001.json',
  V8_SPEC,
  `hypotheses/matrices/DM-${V8_CAMPAIGN}.json`,
  'hypotheses/H-0092.json',
  'hypotheses/H-0093.json',
];

const futureIso = (hours) => new Date(Date.now() + hours * 3600 * 1000).toISOString();
const pastDate = (hours) => new Date(Date.now() - hours * 3600 * 1000);

function fileHash(dir, relPath) {
  return sha256(fs.readFileSync(path.join(dir, relPath), 'utf8'));
}

function lineOfNeedle(text, needle) {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => line.includes(needle));
  if (index < 0) throw new Error(`v8 fixture anchor needle missing: ${needle}`);
  return index + 1;
}

function anchorIn(manuscriptText, needle, span = 4) {
  const start = lineOfNeedle(manuscriptText, needle);
  const end = Math.min(manuscriptText.split('\n').length, start + span);
  return { path: V8_NOTES, start_line: start, end_line: end };
}

function evidenceAnchor(observationText, needle, span = 2) {
  const start = lineOfNeedle(observationText, needle);
  const end = Math.min(observationText.split('\n').length, start + span);
  return { path: V8_OBS, start_line: start, end_line: end };
}

function removeSeedTasks(dir) {
  const tasksDir = path.join(dir, 'team', 'tasks');
  if (!fs.existsSync(tasksDir)) return;
  for (const name of fs.readdirSync(tasksDir)) {
    if (/^T-[0-9]{4}\.json$/.test(name)) fs.rmSync(path.join(tasksDir, name), { force: true });
  }
}

function writeV8Space(dir) {
  writeJson(dir, 'map/spaces/SP-0001.json', {
    schema: 'drwho.construction_space.v1',
    schema_version: 2,
    space_id: 'SP-0001',
    campaign_id: V8_CAMPAIGN,
    domain_id: 'clinical_rct',
    topic: 'sleep and cardiac remodelling construction space (v8 fixture)',
    updated_at: '2026-12-01T00:00:00Z',
    axes: [
      { axis_id: 'A1', name: 'exposure route', orthogonality_rationale: 'route is independent of the physiological layer', levels: ['device', 'drug'] },
      { axis_id: 'A2', name: 'response layer', orthogonality_rationale: 'response layer is independent of route', levels: ['haemodynamic', 'structural'] },
      { axis_id: 'A3', name: 'host state', orthogonality_rationale: 'host state is independent of both route and layer', levels: ['naive', 'comorbid'] },
    ],
    cells: [
      { cell_id: 'C01', coordinates: { A1: 'device', A2: 'haemodynamic', A3: 'naive' }, status: 'unexplored_blank', high_value: true, summary: 'device haemodynamic primary cell' },
      { cell_id: 'C02', coordinates: { A1: 'device', A2: 'structural', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'device structural secondary cell' },
      { cell_id: 'C03', coordinates: { A1: 'drug', A2: 'haemodynamic', A3: 'comorbid' }, status: 'unexplored_blank', high_value: false, summary: 'drug haemodynamic cell' },
      { cell_id: 'C04', coordinates: { A1: 'drug', A2: 'structural', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'drug structural cell' },
      { cell_id: 'C05', coordinates: { A1: 'device', A2: 'structural', A3: 'comorbid' }, status: 'unexplored_blank', high_value: false, summary: 'device structural comorbid cell' },
      { cell_id: 'C06', coordinates: { A1: 'drug', A2: 'haemodynamic', A3: 'naive' }, status: 'unexplored_blank', high_value: false, summary: 'drug haemodynamic naive cell' },
    ],
  });
}

function v8ReconDoc() {
  return {
    schema: 'drwho.recon_snapshot.v3',
    schema_version: 3,
    recon_id: `${V8_CAMPAIGN}-recon`,
    campaign_id: V8_CAMPAIGN,
    domain_id: 'clinical_rct',
    inspected_at: '2026-12-01T00:00:00Z',
    outcome_counts_inspected: false,
    scope_note: 'headers only; no per-arm counts were read',
    records: [
      {
        dataset_id: V8_DS,
        design_metadata: 'RANDOMIZED / OPEN',
        total_enrollment_or_rows: 321,
        arm_or_series_labels: ['Film', 'Lozenge'],
        available_covariate_headers: ['Age', 'Sex', 'Baseline SBP'],
        endpoint_terms_present: ['Nausea', 'Headache', 'Change in SBP', 'Change in LVEF'],
        adverse_event_terms_present: [
          { term: 'Nausea', organ_system: 'Gastrointestinal disorders' },
          { term: 'Headache', organ_system: 'Nervous system disorders' },
        ],
        outcome_measures_headers: [
          { title: 'Change in SBP', measure_type: 'MEAN', param_type: 'MEAN', unit: 'mmHg', time_frame: '6 months', estimand_kind: 'change_from_baseline' },
          { title: 'Change in LVEF', measure_type: 'MEAN', param_type: 'MEAN', unit: '%', time_frame: '12 months', estimand_kind: 'change_from_baseline' },
        ],
        participant_flow_headers: { has_flow_module: true, drop_withdraw_reasons_listed: ['Adverse event', 'Lost to follow-up'] },
        reporting_threshold_meta: 'frequencyThreshold=1',
        design_anomalies_noted: ['open label outcome reporting'],
        denom_by_outcome: [
          { endpoint_header: 'Change in SBP', n_exposed: 16, n_comparator: 17, denominator_source: 'outcome_group_denom' },
          { endpoint_header: 'Change in LVEF', n_exposed: 14, n_comparator: 15, denominator_source: 'outcome_group_denom' },
        ],
        prior_sd_reference: [
          { value: 6, unit: 'mmHg', source_id: 'src-0001', applicable_to: ['Change in SBP'], pre_trial: true, text_span_anchor: 'SD 6 mmHg' },
        ],
      },
      {
        dataset_id: V8_DS2,
        design_metadata: 'RANDOMIZED / SHAM-CONTROLLED',
        total_enrollment_or_rows: 140,
        arm_or_series_labels: ['CPAP', 'Sham'],
        available_covariate_headers: ['Age', 'Sex', 'Baseline SBP'],
        endpoint_terms_present: ['Nausea', 'Fatigue', 'Change in SBP'],
        adverse_event_terms_present: [
          { term: 'Nausea', organ_system: 'Gastrointestinal disorders' },
          { term: 'Fatigue', organ_system: 'General disorders' },
        ],
        outcome_measures_headers: [
          { title: 'Change in SBP', measure_type: 'MEAN', param_type: 'MEAN', unit: 'mmHg', time_frame: '12 months', estimand_kind: 'change_from_baseline' },
        ],
        participant_flow_headers: { has_flow_module: true, drop_withdraw_reasons_listed: ['Adverse event'] },
        reporting_threshold_meta: 'frequencyThreshold=1',
        design_anomalies_noted: ['sham device adherence not reported'],
        denom_by_outcome: [
          { endpoint_header: 'Change in SBP', n_exposed: 20, n_comparator: 20, denominator_source: 'outcome_group_denom' },
        ],
        prior_sd_reference: [
          { value: 5, unit: 'mmHg', source_id: 'src-0001', applicable_to: ['Change in SBP'], pre_trial: true, text_span_anchor: 'SD 6 mmHg' },
        ],
      },
    ],
  };
}

function writeV8Recon(dir) {
  writeJson(dir, `sources/recon/${V8_CAMPAIGN}-recon.json`, v8ReconDoc());
  // recon v3 的先验 SD 必须能回读到一条 pre-trial 的一手方法学来源。
  writeJson(dir, 'sources/src-0001.json', {
    url: 'https://example.org/v8-methods',
    doi: '10.0000/v8.fixture.methods',
    fetched_at: '2026-11-30T00:00:00Z',
    source_status: 'fetched',
    text: 'In stable sleep cohorts the six-month change in systolic blood pressure had SD 6 mmHg in the control arm.',
  });
  const t = pastDate(6);
  fs.utimesSync(path.join(dir, `sources/recon/${V8_CAMPAIGN}-recon.json`), t, t);
}

function v8QuestionDefs() {
  return [
    { id: 'Q1', op: 'J2_boundary_bypass', signs: ['+', '-', '0', '+', '-', '+'], target: ['C01'], theta: 6, sigma: 6, cCompute: 1, fRecon: 1 },
    { id: 'Q2', op: 'J1_crack_refraction', signs: ['+', '+', '-', '-', '0', '+'], target: ['C02'], theta: 6, sigma: 6, cCompute: 1, fRecon: 0 },
    { id: 'Q3', op: 'J3_bridge_projection', signs: ['-', '+', '-', '0', '+', '-'], target: ['C03'], theta: 3, sigma: 6, cCompute: 2, fRecon: 1 },
    { id: 'Q4', op: 'J4_voi_challenger', signs: ['+', '-', '+', '-', '0', '+'], target: ['C04'], theta: 2, sigma: 6, cCompute: 1.5, fRecon: 1 },
    { id: 'Q5', op: 'J2_boundary_bypass', signs: ['0', '+', '-', '+', '-', '0'], target: ['C05'], theta: 9, sigma: 6, cCompute: 3, fRecon: 1 },
    { id: 'Q6', op: 'J1_crack_refraction', signs: ['+', '-', '0', '-', '+', '+'], target: ['C06'], theta: 1, sigma: 6, cCompute: 1, fRecon: 1 },
  ];
}

function writeV8DraftsAndDivergence(dir) {
  const slots = ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'];
  const qdefs = v8QuestionDefs();
  for (let i = 0; i < 6; i++) {
    const n = String(i + 1).padStart(4, '0');
    writeJson(dir, `hypotheses/drafts/${V8_CAMPAIGN}/HD-${n}.json`, {
      schema: 'drwho.hypothesis_draft.v1',
      draft_id: `HD-${n}`,
      campaign_id: V8_CAMPAIGN,
      draft_slot: slots[i % slots.length],
      statement: `Draft ${i + 1}: a competing explanation for the sleep-device effect (${slots[i % slots.length]}).`,
      mechanism: `Mechanism ${i + 1}: a competing pathway in the ${slots[i % slots.length]} slot.`,
      confidence: 0.4,
      draft_predictions: qdefs.map((q) => ({ question_id: q.id, sign: q.signs[i] })),
    });
  }
  writeJson(dir, 'ledger/jumps/v8-divergence.json', {
    schema: 'drwho.jump_divergence.v1',
    jump_id: 'JP-0001',
    draft_ids: Array.from({ length: 6 }, (_, i) => `HD-000${i + 1}`),
    questions: qdefs.map((q) => ({ question_id: q.id, signs: q.signs.map((sign, i) => ({ draft_id: `HD-000${i + 1}`, sign })) })),
    recorded_at: '2026-12-01T00:00:00Z',
  });
}

function writeV8Jump(dir) {
  const qdefs = v8QuestionDefs();
  const recon = v8ReconDoc();
  const reconRecord = recon.records.find((r) => r.dataset_id === V8_DS);
  const spaceDoc = JSON.parse(fs.readFileSync(path.join(dir, 'map/spaces/SP-0001.json'), 'utf8'));
  const candidates = qdefs.map((q) => {
    const powerInputs = {
      dataset_id: V8_DS,
      endpoint_header: 'Change in SBP',
      metric_kind: 'continuous_mean',
      theta_target: q.theta,
      sigma_prior: q.sigma,
    };
    const hSplit = normalizedEntropy(q.signs);
    const power = powerForCandidate({ power_inputs: powerInputs }, reconRecord);
    const leverage = 1 + 0.3 * countUnattackedHighValue({ doc: spaceDoc }, q.target);
    const eigr = hSplit * power.power * leverage * (q.fRecon === 1 ? 1 : 0) / q.cCompute;
    const pruned = q.fRecon !== 1 ? 'pruned_zero_recon'
      : power.power < 0.10 ? 'parked_weak_signal'
        : hSplit === 0 ? 'pruned_consensus_no_information' : null;
    return { q, powerInputs, hSplit, leverage, eigr, pruned };
  });
  const scored = candidates.filter((c) => !c.pruned);
  const best = scored.reduce((m, c) => (c.eigr > m.eigr ? c : m), scored[0]);
  writeJson(dir, 'ledger/jumps/JP-0001.json', {
    schema: 'drwho.jump_portfolio.v2',
    schema_version: 2,
    jump_id: 'JP-0001',
    campaign_id: V8_CAMPAIGN,
    space_ref: 'SP-0001',
    recon_ref: `${V8_CAMPAIGN}-recon`,
    divergence_ref: 'ledger/jumps/v8-divergence.json',
    divergence_sha256: sha256(fs.readFileSync(path.join(dir, 'ledger/jumps/v8-divergence.json'), 'utf8')),
    generated_at: '2026-12-01T00:00:00Z',
    covered_operators: ['J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection', 'J4_voi_challenger'],
    candidates: candidates.map(({ q, powerInputs, hSplit, leverage, eigr, pruned }) => ({
      question_id: q.id,
      operator: q.op,
      target_cells: q.target,
      question_text: `v8 candidate question ${q.id}: does the sleep-device contrast move the haemodynamic endpoint`,
      decision_stake: 'v8 fixture decision stake',
      prior_basis: 'v8 fixture prior basis (sleep / cardiac mechanism)',
      power_inputs: powerInputs,
      f_recon: q.fRecon,
      c_compute: q.cCompute,
      eigr,
      eigr_factors: { h_split: hSplit, power: powerForCandidate({ power_inputs: powerInputs }, reconRecord).power, leverage, f_recon: q.fRecon, c_compute: q.cCompute },
      linked_crack_refs: [],
      tier: pruned === 'parked_weak_signal' ? 'L1' : (q.fRecon === 1 && q.theta > 4 ? 'L2' : 'L2'),
      advisory: true,
      disposition: pruned || (q.id === best.q.id ? 'selected_primary' : 'parked_frontier'),
    })),
    selected_question_id: best.q.id,
  });
}

function writeV8Commitment(dir, mode) {
  writeJson(dir, 'ledger/commitments/C-0001.json', {
    schema: 'drwho.commitment.v1',
    schema_version: 2,
    commitment_id: 'C-0001',
    campaign_id: V8_CAMPAIGN,
    domain_id: 'clinical_rct',
    space_ref: 'SP-0001',
    jump_ref: 'JP-0001',
    study_mode: 'prospective_blind_test',
    discovery_mode: mode,
    tier_policy: 'L3',
    tension_refs: [],
    targeted_cells: ['C01'],
    parked_high_value_cells: [],
    targeted_datasets: [V8_DS, V8_DS2],
    holdout_declaration: {
      dataset_id: V8_DS,
      regime_id: 'R1',
      first_accessed_at: futureIso(2),
      generated_at: '2026-12-01T00:00:00Z',
      note: 'only header-level recon was inspected before the freeze; outcomes are read after it',
    },
    phase: 2,
    created_at: '2026-12-01T00:00:00Z',
    goal_id: 'goal-v8-e2e',
    public_question: 'Does a nightly device intervention lower six-month systolic blood pressure relative to its comparator?',
    hard_core: ['explicit arm order must be compiled from recon, not typed as bare signs'],
    falsifiers: ['if the device does not lower systolic blood pressure, the haemodynamic story fails'],
    status: 'open',
  });
}

function v8SpecDoc() {
  const base = (regimeId, dataset, exposed, comparator, header, unit, polarity, n1, n2, sigma, target, delta0, delta1) => ({
    regime_id: regimeId,
    dataset_id: dataset,
    exposed_arm: exposed,
    comparator_arm: comparator,
    reachability: 'exists_now',
    metric_kind: 'continuous_mean',
    estimand_kind: 'change_from_baseline',
    endpoint_header: header,
    unit,
    benefit_polarity: polarity,
    null_band: { delta0, delta1 },
    target_effect: {
      value: target,
      unit,
      basis: {
        kind: 'prior_scale_multiple',
        source_ref: 'sources/src-0001.json',
        value: target,
        unit,
        multiple: Number((target / sigma).toFixed(4)),
        rationale: 'anchor the target effect to the pre-trial dispersion so the MCID cannot be inflated after seeing n',
      },
    },
    power_inputs: { n1, n2, sigma_prior: sigma },
  });
  const shapeRule = {
    shape_kind: 'u_shaped',
    curve_family: 'quadratic',
    pre_registered_windows: [0, 6, 12],
    turning_point_in_range: true,
    shape_metric: 'early_slope_diff_minus_late_slope_diff',
    tool_id: 'TOOL-0005',
    expected_sign: 'negative',
    delta1: 4,
    unit: 'mmHg/month',
  };
  const decisionRule = (unit) => ({ metric: 'md', baseline_or_null: '0', operator: 'ci_excludes_null', threshold: 0, uncertainty_gate: 'ci95_excludes_threshold', unit });
  return {
    schema: 'drwho.hypothesis_spec.v1',
    spec_id: 'SPEC-E2E-V8',
    campaign_id: V8_CAMPAIGN,
    domain_id: 'clinical_rct',
    campaign_policy: 'philosopher-v8',
    space_ref: 'SP-0001',
    jump_ref: 'JP-0001',
    recon_ref: `${V8_CAMPAIGN}-recon`,
    compiler_version: 1,
    regimes: [
      base('R1', V8_DS, 'Film', 'Lozenge', 'Change in SBP', 'mmHg', 'lower_is_better', 16, 17, 6, 6, 1, 4),
      base('R2', V8_DS, 'Film', 'Lozenge', 'Change in LVEF', '%', 'higher_is_better', 14, 15, 4, 3, 0.5, 2),
      base('R3', V8_DS2, 'CPAP', 'Sham', 'Change in SBP', 'mmHg', 'lower_is_better', 20, 20, 5, 5, 1, 3.5),
    ],
    datasets_grouping: [
      {
        dataset_id: V8_DS,
        zero_cell_rule: 'haldane_anscombe_0_5',
        negative_control_terms: ['Headache'],
        term_assignments: [{ term: 'Nausea', assigned_group: 'contact_layer', anatomical_or_structural_basis: 'upper gastrointestinal contact surface' }],
        excluded_with_reason: [],
      },
      {
        dataset_id: V8_DS2,
        zero_cell_rule: 'haldane_anscombe_0_5',
        negative_control_terms: ['Fatigue'],
        term_assignments: [{ term: 'Nausea', assigned_group: 'contact_layer', anatomical_or_structural_basis: 'upper gastrointestinal contact surface' }],
        excluded_with_reason: [],
      },
    ],
    hypotheses: [
      {
        hypothesis_id: 'H-0092',
        role_in_set: 'contender',
        testability: 'testable',
        statement: '夜间装置干预通过降低夜间交感张力，使其六个月收缩压相对对照下降，且曲线呈预注册的 U 型剂量-时程。',
        system_and_unit: 'randomised arm × six-month change in systolic blood pressure',
        generative_mechanism: 'nocturnal device support lowers sympathetic tone and thereby nocturnal blood pressure load',
        boundary_and_modulator: { modulator: 'nocturnal adherence', switching_condition: 'when adherence collapses the haemodynamic benefit vanishes' },
        observable_signature: 'exposed arm has a lower six-month SBP change and a U-shaped time course',
        domain_slots: {
          exposure_and_route: 'nightly device vs its comparator',
          comparator_and_blinding: 'active comparator, open label',
          biological_pathway: 'nocturnal sympathetic load',
          endpoint_window: 'six months',
        },
        prediction_shape: 'u_shaped',
        tier_floor: 'L2',
        generated_at: '2026-12-01T00:00:00Z',
        predicted: [
          { regime_id: 'R1', value: 'benefit' },
          { regime_id: 'R2', value: 'benefit' },
          { regime_id: 'R3', value: 'benefit' },
        ],
        predicted_center: [
          { regime_id: 'R1', value: -6, unit: 'mmHg' },
          { regime_id: 'R2', value: 3, unit: '%' },
          { regime_id: 'R3', value: -5, unit: 'mmHg' },
        ],
        falsifiers: [
          { id: 'H-0092-F1', predicate: 'The six-month systolic blood pressure contrast is not lower in the exposed arm.', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast', regime_id: 'R1', decision_rule: decisionRule('mmHg'), shape_rule: shapeRule },
          { id: 'H-0092-F2', predicate: 'The nocturnal device contrast is not lower in the comparator-controlled arm.', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast', regime_id: 'R3', decision_rule: decisionRule('mmHg') },
        ],
      },
      {
        hypothesis_id: 'H-0093',
        role_in_set: 'null_or_artifact',
        testability: 'testable',
        statement: '所观察到的血压差只是开放标签报告偏倚与昼夜采样时点差异造成的表观差异，而非装置机制。',
        system_and_unit: 'randomised arm × six-month change in systolic blood pressure',
        generative_mechanism: 'unblinded reporting inflates the apparent between-arm difference',
        boundary_and_modulator: { modulator: 'blinding status', switching_condition: 'with a blinded comparator the difference disappears' },
        observable_signature: 'exposed arm shows a higher reported SBP change and a monotone reporting drift',
        domain_slots: {
          exposure_and_route: 'nightly device vs its comparator',
          comparator_and_blinding: 'open label active comparator',
          biological_pathway: 'reporting bias',
          endpoint_window: 'six months',
        },
        generated_at: '2026-12-01T00:00:00Z',
        predicted: [
          { regime_id: 'R1', value: 'harm' },
          { regime_id: 'R2', value: 'harm' },
          { regime_id: 'R3', value: 'harm' },
        ],
        falsifiers: [
          { id: 'H-0093-F1', predicate: 'The exposed arm does not show a higher reported SBP change than the comparator.', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast', regime_id: 'R1', decision_rule: decisionRule('mmHg') },
        ],
      },
    ],
  };
}

function writeV8Notes(dir) {
  const notes = [
    '# QUESTION',
    '',
    '夜间装置干预是否通过降低夜间交感张力，使六个月收缩压下降，并且这种下降沿预注册的 U 型时程出现？',
    '',
    '# HARD CORE',
    '',
    '- 臂序从 recon 表头编译，不接受裸正负号。',
    '- 主终点是六个月收缩压组间差，同表次要终点是 LVEF 与第二队列的 CPAP 对照。',
    '',
    '# TENSIONS',
    '- 开放标签报告偏倚与真实血流动力学收益无法在同表内分离。',
    '',
    '# SPACE',
    '',
    '三条正交轴：暴露路径、反应层、宿主状态。主攻格是设备×血流动力学×naive。',
    '',
    '# JUMPS',
    '',
    'J1 裂隙折射、J2 绕墙、J3 跨界投射、J4 VoI 挑战共同生成六个候选问题；低功效候选不剪掉，挂成 parked_weak_signal。',
    '',
    '# COMMITMENT',
    '',
    '主攻 R1/R3；R2 作为同表次要终点在锁后作为 L2 拼图。holdout 数据集为第一队列，冻结前只看表头。',
    '',
    '# HYPOTHESES',
    '',
    '## H-0092',
    '- role: contender；prediction_shape: u_shaped；tier_floor: L2。',
    '## H-0093',
    '- role: null_or_artifact；预测开放标签报告偏倚造成表观差异。',
    '',
    '# TIER INTENT',
    '',
    'L3 只留给锁后一手重算的 R1 主对比；R2 与第二队列的锁后追加只到 L2；U 型形态若无逐点 SE 就软降级为 inconclusive_shape_untested。',
    '',
    '# SOURCE NOTES',
    '',
    `- [S1] notebook/observations/OBS-0001.md#L12-L18 | 主对比的本地重算数字`,
    '',
  ].join('\n');
  writeText(dir, V8_NOTES, notes);
  const observation = [
    '# OBS-0001',
    '# SOURCE',
    'src-9901 | NCT00000088 | primary_text | reliability B',
    '# TOOL',
    'TOOL-0004 | result_path: probes/OBS-0001-recompute.json | result_sha256: pending',
    '# CLAIM',
    'CL-9901 | six-month change in systolic blood pressure between arms',
    '# RESULT',
    'md=-6.4 | ci95_low=-10.50 | ci95_high=-2.30 | se=2.09 | unit=mmHg',
    '# LINES',
    'notebook/NOTES.md#L6-L8',
    '# NOTES',
    'The primary contrast is recomputed locally from the publicly posted summary statistics; the interval is the Welch interval.',
    '',
  ].join('\n');
  writeText(dir, V8_OBS, observation);
  writeText(dir, V8_REPORT, [
    '# REPORT',
    '',
    '三层发现：L3 主对比、L2 锁后拼图、L0/L1 前沿猜想。惊奇回旋只追问了一轮（残差 z 触发），第二轮没有新增证据，因此关闭并落预言账。',
    '',
    '## CONFIRMED (L3)',
    '- D-0001 主对比在锁后一手重算中方向与不确定区间一致。',
    '',
    '## TRIANGULATED (L2)',
    '- D-0002 两个独立数据集的锁后弱信号同向，合成梯度最高只到 L2。',
    '',
    '## FRONTIER (L0/L1)',
    '- D-0003 若夜间依从性是切换变量，则需要一个新的分层判决实验。',
    '',
    '## LIMITATIONS',
    '- 开放标签、无逐点 SE；U 型形态结论只能软降级。',
    '',
  ].join('\n'));
  writeText(dir, 'notebook/SURPRISE-LOG.md', [
    '# SURPRISE LOG',
    '',
    '第 1 轮：残差 |z| 超过 1.96，触发一轮残差追问，新增来源 src-9902 与对比 C-LVEF-LATE。',
    '第 2 轮：没有新增证据，按规则关闭，落到预言账与边界卡。',
    '',
  ].join('\n'));
  return { notes, observation };
}

function writeV8ClerkManifest(dir, { notes, observation, mode }) {
  const manuscriptHashValue = manuscriptHash(notes);
  const numericAnchor = evidenceAnchor(observation, 'md=-6.4');
  const artifacts = V8_PRE_ARTIFACTS.map((relPath) => ({
    path: relPath,
    kind: relPath.startsWith('map/spaces/') ? 'space'
      : relPath.startsWith('ledger/jumps/') ? 'jump_portfolio'
        : relPath.startsWith('ledger/commitments/') ? 'commitment'
          : relPath.startsWith('hypotheses/spec/') ? 'hypothesis_spec'
            : relPath.startsWith('hypotheses/matrices/') ? 'discrimination_matrix' : 'hypothesis',
    sha256: fileHash(dir, relPath),
    source_note_anchor: anchorIn(notes, relPath.startsWith('map/spaces/') ? '# SPACE'
      : relPath.startsWith('ledger/jumps/') ? '# JUMPS'
        : relPath.startsWith('ledger/commitments/') ? '# COMMITMENT' : '# HYPOTHESES'),
    generated_fields: relPath.startsWith('hypotheses/H-') ? ['falsifier_specs', 'matrix_predictions']
      : relPath.startsWith('hypotheses/matrices/') ? ['regimes', 'rows', 'datasets_grouping']
        : ['ids', 'axes', 'cells'],
  }));
  const artifactMap = Object.fromEntries(artifacts.map((a) => [a.path, a.sha256]));
  writeJson(dir, 'clerk_manifest.json', {
    schema: 'drwho.clerk_manifest.v1',
    engine_version: '8.0.1',
    campaign_id: V8_CAMPAIGN,
    manuscript_path: V8_NOTES,
    manuscript_sha256: manuscriptHashValue,
    pre_freeze_receipt_path: 'notebook/clerk/PREFREEZE-RECEIPT.md',
    pre_freeze_receipt_sha256: sha256('pending-receipt'),
    pre_freeze_ack_path: 'notebook/clerk/PREFREEZE-RECEIPT.ack',
    pre_freeze_ack_sha256: null,
    final_receipt_path: 'notebook/clerk/FINAL-RECEIPT.md',
    final_receipt_sha256: null,
    final_ack_path: 'notebook/clerk/FINAL-RECEIPT.ack',
    final_ack_sha256: null,
    pre_freeze_artifacts: [...V8_PRE_ARTIFACTS],
    post_freeze_artifacts: [],
    post_freeze_notes_path: 'notebook/SURPRISE-LOG.md',
    artifacts,
    artifact_sha256_map: artifactMap,
    format_edits: [
      { path: 'ledger/jumps/JP-0001.json', field: 'generated_at', kind: 'default_metadata' },
      { path: 'hypotheses/H-0093.json', field: 'compiled_from.spec_path', kind: 'formatting' },
    ],
    semantic_decisions: [
      { id: 'DEC-1', question: 'Which arm is exposed in R3?', status: 'resolved', resolution_ref: `${V8_NOTES}#L40` },
    ],
    numeric_anchors: [
      { artifact: 'evidence/CL-9901.json', field: 'claim.md', anchor: `${V8_OBS}#L${numericAnchor.start_line}-L${numericAnchor.end_line}`, text: '-6.4' },
    ],
  });
}

function writeV8PF(dir) {
  const h = (p) => fileHash(dir, p);
  writeJson(dir, `judge/prefreeze-reviews/PF-${V8_CAMPAIGN}.json`, {
    schema: 'drwho.prefreeze_review.v1',
    review_id: `PF-${V8_CAMPAIGN}`,
    campaign_id: V8_CAMPAIGN,
    reviewer_role: 'PreFreezeAuditor',
    reviewed_at: pastDate(2).toISOString(),
    checked_hashes: {
      recon_sha256: h(`sources/recon/${V8_CAMPAIGN}-recon.json`),
      commitment_sha256: h('ledger/commitments/C-0001.json'),
      matrix_sha256: h(`hypotheses/matrices/DM-${V8_CAMPAIGN}.json`),
      hypotheses_sha256: { 'H-0092': h('hypotheses/H-0092.json'), 'H-0093': h('hypotheses/H-0093.json') },
    },
    checks: {
      prose_vs_matrix_direction_match: 'pass',
      exhaustive_recon_term_partition: 'pass',
      quantitative_decision_rules_bound: 'pass',
      intra_source_outcome_headers_checked: 'pass',
      intra_source_outcome_headers_accounted: 'pass',
    },
    verdict: 'ready_to_freeze',
    notes: ['v8 fixture: the contract was audited before the freeze'],
  });
  const t = pastDate(2);
  fs.utimesSync(path.join(dir, `judge/prefreeze-reviews/PF-${V8_CAMPAIGN}.json`), t, t);
}

function readEvents(dir) {
  const file = path.join(dir, 'history', 'events.jsonl');
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
    : [];
}

function v8ToolBinding(toolId, role, resultSchema, resultMode) {
  const registry = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'tools', 'registry.json'), 'utf8'));
  const entry = (Array.isArray(registry.entries) ? registry.entries : []).find((e) => e.tool_id === toolId);
  if (!entry) throw new Error(`v8 fixture: ${toolId} is not registered in the engine registry`);
  return {
    role,
    tool_id: toolId,
    tool_version: entry.version,
    card_sha256: entry.card_sha256,
    artifact_sha256: entry.artifact_sha256,
    registry_epoch: entry.registry_epoch,
    result_schema: resultSchema,
    result_mode: resultMode,
  };
}

function writeV8SourcesAndEvidence(dir, { mode, againstSeq }) {
  const mask = JSON.parse(fs.readFileSync(path.join(dir, 'judge', `power-mask-${V8_CAMPAIGN}.json`), 'utf8'));
  const maskRegime = (id) => (Array.isArray(mask.regimes) ? mask.regimes.find((r) => r && r.regime_id === id) : null) || {};
  const fetchedAt = futureIso(2);
  const sources = {
    'src-9901': { url: 'https://example.org/v8-primary', fetched_at: fetchedAt, source_status: 'fetched', nct_id: V8_DS, text: 'The six-month change in systolic blood pressure was lower in the film arm; the primary contrast is SBP change -6.4 mmHg with a Welch interval.' },
    'src-9902': { url: 'https://example.org/v8-cpap', fetched_at: fetchedAt, source_status: 'fetched', nct_id: V8_DS2, text: 'The CPAP arm reported a lower six-month SBP change than sham; the contrast is SBP change -5.1 mmHg.' },
    'src-9903': { url: 'https://example.org/v8-lvef', fetched_at: fetchedAt, source_status: 'fetched', nct_id: V8_DS, text: 'The exploratory LVEF slice is reported post hoc and stays directional only.' },
    'src-9904': { url: 'https://example.org/v8-cpap-late', fetched_at: fetchedAt, source_status: 'fetched', nct_id: V8_DS2, text: 'The late CPAP slice is reported post hoc and stays directional only.' },
  };
  for (const [id, doc] of Object.entries(sources)) writeJson(dir, `sources/${id}.json`, doc);
  // 本地重算：脚本 + v2 结果信封 + 结果字节哈希
  const scriptText = [
    "#!/usr/bin/env node",
    "// v8 fixture recompute: Welchs interval from published summary statistics.",
    "const md = -6.4; const se = 2.09; const z = 1.959963984540054;",
    "console.log(JSON.stringify({ md, ci95: [md - z * se, md + z * se] }));",
    '',
  ].join('\n');
  writeText(dir, 'probes/OBS-0001-recompute.mjs', scriptText);
  writeJson(dir, 'probes/OBS-0001-input.json', {
    contrasts: [{ contrast_id: 'C-SBP', kind: 'lsmean', a: { mean: -6.4, se: 2.09 }, b: { mean: 0, se: 0 } }],
  });
  const resultDoc = {
    protocol_version: 2,
    tool_id: 'TOOL-0004',
    tool_version: '1.0.0',
    result_schema: 'drwho.tool0004.result.v1',
    result_mode: 'continuous_or_curve',
    emitted_by: 'v8-fixture',
    results: [{ op: 'twoGroupMean', ok: true, value: { md: -6.4, se: 2.09, ci95: [-10.5, -2.3] } }],
  };
  writeText(dir, 'probes/OBS-0001-recompute.json', JSON.stringify(resultDoc, null, 2) + '\n');
  const observation = fs.readFileSync(path.join(dir, V8_OBS), 'utf8')
    .replace('result_sha256: pending', `result_sha256: ${sha256(fs.readFileSync(path.join(dir, 'probes/OBS-0001-recompute.json'), 'utf8'))}`);
  writeText(dir, V8_OBS, observation);
  const evidenceAnchorSpan = evidenceAnchor(observation, 'md=-6.4');
  const l3 = {
    schema: 'drwho.evidence_passport.v4',
    schema_version: 4,
    claim_id: 'CL-9901',
    source_id: 'src-9901',
    domain_id: 'clinical_rct',
    epistemic_role: 'prospective_test',
    frozen_against_seq: againstSeq,
    tool_id: 'TOOL-0004',
    passport_protocol: 'drwho.evidence.tool-bindings.v1',
    tool_bindings: [v8ToolBinding('TOOL-0004', 'verification', 'drwho.tool0004.result.v1', 'continuous_or_curve')],
    text_span: 'SBP change -6.4 mmHg',
    locator: { url: 'https://example.org/v8-primary', fetched_at: fetchedAt },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 2,
    epistemic_tier: 'L3',
    status: 'verified',
    recomputed_locally: true,
    recompute: {
      script_path: 'probes/OBS-0001-recompute.mjs',
      input_path: 'probes/OBS-0001-input.json',
      script_hash: sha256(scriptText),
      result_path: 'probes/OBS-0001-recompute.json',
      result_hash: sha256(fs.readFileSync(path.join(dir, 'probes/OBS-0001-recompute.json'), 'utf8')),
    },
    tier_basis: {
      source_type: 'primary_text',
      reliability: 'B',
      regime_id: 'R1',
      mask_sha256: sha256(fs.readFileSync(path.join(dir, 'judge', `power-mask-${V8_CAMPAIGN}.json`), 'utf8')),
      power_at_target: maskRegime('R1').power_at_target,
      pre_registered: true,
      holdout: true,
      holdout_ref: V8_DS,
      recomputed_locally: true,
      first_accessed_at: fetchedAt,
    },
    lineage_id: 'LIN-0001',
    generated_at: fetchedAt,
    contrast_key: { dataset_id: V8_DS, exposed_arm: 'Film', control_arm: 'Lozenge', endpoint_term: 'Change in SBP' },
    inherited_anomalies: ['open label outcome reporting'],
    source_note_anchor: evidenceAnchorSpan,
    numeric_anchors: { md: { anchor: `${V8_OBS}#L${evidenceAnchorSpan.start_line}-L${evidenceAnchorSpan.end_line}`, text: '-6.4' } },
    composite_refs: [],
  };
  writeJson(dir, 'evidence/CL-9901.json', l3);
  const l2 = (claimId, sourceId, datasetId, endpointTerm, regimeId, exposedArm, controlArm, tierBasis) => ({
    schema: 'drwho.evidence_passport.v4',
    schema_version: 4,
    claim_id: claimId,
    source_id: sourceId,
    domain_id: 'clinical_rct',
    epistemic_role: 'prospective_test',
    frozen_against_seq: againstSeq,
    text_span: endpointTerm,
    locator: { url: `https://example.org/${sourceId}`, fetched_at: fetchedAt },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 3,
    epistemic_tier: 'L2',
    status: 'post_freeze_exploratory',
    recomputed_locally: false,
    tier_basis: tierBasis,
    lineage_id: regimeId === 'R2' ? 'LIN-0001' : 'LIN-0002',
    generated_at: fetchedAt,
    contrast_key: { dataset_id: datasetId, exposed_arm: exposedArm, control_arm: controlArm, endpoint_term: endpointTerm },
    inherited_anomalies: datasetId === V8_DS ? ['open label outcome reporting'] : ['sham device adherence not reported'],
    source_note_anchor: evidenceAnchor(observation, 'md=-6.4'),
    numeric_anchors: {},
    composite_refs: [],
    notes: 'post-freeze exploratory L2 slice; keeps the triangulation open without inflating the tier',
  });
  writeJson(dir, 'evidence/CL-9902.json', l2('CL-9902', 'src-9903', V8_DS, 'Change in LVEF', 'R2', 'Film', 'Lozenge', {
    regime_id: 'R2', power_at_target: maskRegime('R2').power_at_target, pre_registered: false, holdout: false, recomputed_locally: false,
  }));
  writeJson(dir, 'evidence/CL-9903.json', l2('CL-9903', 'src-9904', V8_DS2, 'Change in SBP', 'R3', 'CPAP', 'Sham', {
    regime_id: 'R3', power_at_target: maskRegime('R3').power_at_target, pre_registered: false, holdout: false, recomputed_locally: false,
  }));
  return { mask, observation, fetchedAt };
}

function writeV8Inference(dir, { againstSeq, observation }) {
  const mask = JSON.parse(fs.readFileSync(path.join(dir, 'judge', `power-mask-${V8_CAMPAIGN}.json`), 'utf8'));
  const regime = (id) => (Array.isArray(mask.regimes) ? mask.regimes.find((r) => r && r.regime_id === id) : null) || {};
  const r1 = regime('R1');
  const r3 = regime('R3');
  const contrast = (contrastId, regimeId, datasetId, sourceId, thetaHat, thetaTarget, delta0, maskRegime) => {
    const se = maskRegime.se_prior;
    const reference = Math.max(Math.abs(thetaTarget), delta0);
    return {
      contrast_id: contrastId,
      regime_id: regimeId,
      dataset_id: datasetId,
      source_id: sourceId,
      theta_hat: thetaHat,
      se,
      ci_low: thetaHat - 1.959963984540054 * se,
      ci_high: thetaHat + 1.959963984540054 * se,
      unit: maskRegime.unit,
      theta_target: thetaTarget,
      delta0,
      info_weight: snrWeight({ se, reference_effect: reference }),
      tier: 'L3',
    };
  };
  const contrasts = [
    contrast('C-SBP', 'R1', V8_DS, 'src-9901', -6.4, 6, 1, r1),
    contrast('C-SBP-CPAP', 'R3', V8_DS2, 'src-9902', -5.1, 5, 1, r3),
  ];
  const residualFor = (contrastDoc, hypothesisId, mu) => ({
    hypothesis_id: hypothesisId,
    contrast_id: contrastDoc.contrast_id,
    mu,
    tau: 1,
    z_residual: zResidual({ theta_hat: contrastDoc.theta_hat, se: contrastDoc.se, mu, tau: 1 }),
    log_bf: logBF({ theta_hat: contrastDoc.theta_hat, se: contrastDoc.se, mu, tau: 1 }),
    counted_in_evolution: true,
  });
  const residuals = [
    residualFor(contrasts[0], 'H-0092', -6),
    residualFor(contrasts[1], 'H-0092', -5),
  ];
  const exploratoryContrasts = [
    { contrast_id: 'C-LVEF-LATE', regime_id: 'R2', tier: 'L2', status: 'post_freeze_exploratory', dataset_id: V8_DS, source_id: 'src-9903' },
    { contrast_id: 'C-SBP-CPAP-LATE', regime_id: 'R3', tier: 'L2', status: 'post_freeze_exploratory', dataset_id: V8_DS2, source_id: 'src-9904' },
  ];
  const lineageItems = contrasts.map((c) => ({ dataset_id: c.dataset_id, source_id: c.source_id }));
  const lineages = deriveLineages(lineageItems);
  const compositeItems = residuals.map((r) => {
    const c = contrasts.find((x) => x.contrast_id === r.contrast_id);
    return { hypothesis_id: r.hypothesis_id, dataset_id: c.dataset_id, contrast_id: r.contrast_id, logBF: r.log_bf };
  });
  const composite = compositeEvidence(compositeItems, { confidence: { same_lineage_discount: 0.25, max_composite_tier: 'L2' } });
  const triangulation = {
    formula_version: 1,
    lineages: lineages.map((l) => ({ lineage_id: l.lineage_id, dataset_ids: l.dataset_ids, source_ids: l.source_ids, discount: l.discount })),
    composite_evidence: composite.map((c) => ({
      hypothesis_id: c.hypothesis_id,
      score: c.score,
      max_tier: c.max_tier,
      independent_lineages: c.independent_lineages,
      contributors: c.contributors,
    })),
    surprise_candidates: [{
      contrast_id: 'C-SBP',
      z_residual: residuals[0].z_residual,
      tier: 'L2',
      trigger: 'residual_z',
      followup_required: true,
    }],
  };
  const derivationBody = { contrasts, exploratory_contrasts: exploratoryContrasts, residuals, triangulation };
  const inference = {
    schema: 'drwho.inference.v3',
    schema_version: 3,
    inference_id: 'IN-0001',
    campaign_id: V8_CAMPAIGN,
    freeze_seq: againstSeq,
    contrasts,
    exploratory_contrasts: exploratoryContrasts,
    residuals,
    triangulation,
    grouping_terms_used: ['Nausea'],
    status: 'verified',
    derivation_hash: sha256(canonical(derivationBody)),
  };
  writeJson(dir, 'inferences/IN-0001.json', inference);
  return { inference, composite: composite[0], lineages };
}

function writeV8Discovery(dir, { mode, compositeScore }) {
  const confirmed = mode === 'locked_decision'
    ? [{
      claim_id: 'D-0001',
      tier: 'L3',
      statement: '锁后一手重算的收缩压主对比方向与不确定区间一致，支持夜间装置的血流动力学收益。',
      evidence_refs: ['CL-9901'],
      decision: 'corroborated_primary',
      holdout_ref: V8_DS,
    }]
    : [];
  writeJson(dir, V8_DISCOVERY, {
    schema: 'drwho.discovery_report.v1',
    campaign_id: V8_CAMPAIGN,
    discovery_mode: mode,
    confirmed,
    triangulated: [{
      claim_id: 'D-0002',
      tier: 'L2',
      statement: '两个独立数据集的锁后弱信号同向，合成证据梯度支持但不足以升到 L3。',
      evidence_refs: ['CL-9902', 'CL-9903'],
      independent_lineages: 2,
      composite_score: Number((compositeScore || 0).toFixed(6)),
    }],
    frontier: [{
      claim_id: 'D-0003',
      tier: 'L0',
      statement: '若夜间依从性是切换变量，则 U 型时程应随依从性分层而改变切点位置。',
      crack_refs: [],
      bridge_ref: null,
      minimal_test: '在依从性分层内重新估计早期与晚期斜率差，并预注册切点窗口。',
    }],
    contradictions: [],
    surprise_rounds: [{
      round: 1,
      trigger_refs: ['C-SBP'],
      new_sources: ['src-9902'],
      new_contrasts: ['C-LVEF-LATE'],
      decision: 'close',
      reason: '残差 |z| 触发一轮追问；第二轮没有新增证据，按规则关闭并登记边界。',
    }],
    limitations: ['开放标签', '没有逐点 SE，形态结论只能软降级', '第二队列是 sham 对照，不是阳性对照'],
  });
}

function writeV8Tasks(dir, mode) {
  const builderRoute = { provider: 'deepseek-official', model: 'deepseek-flash', context: 'fresh-subagent' };
  const criticRoute = { provider: 'kimi-coding', model: 'k3.1-pro', context: 'fresh-subagent' };
  const specs = [
    { task_id: 'T-0001', type: 'experiment', owner_role: 'Explorer', write_scopes: ['sources/', 'probes/', 'notebook/observations/'], model_route: builderRoute },
    { task_id: 'T-0002', type: 'abduce', owner_role: 'Philosopher', write_scopes: ['notebook/', 'writing/'], model_route: builderRoute },
    { task_id: 'T-0003', type: 'write', owner_role: 'Clerk', write_scopes: ['hypotheses/', 'ledger/', 'map/', 'evidence/', 'inferences/', 'writing/', 'notebook/clerk/'], model_route: builderRoute },
    { task_id: 'T-0004', type: 'redteam', owner_role: 'Gadfly', write_scopes: ['notebook/review/'], model_route: criticRoute },
    ...(mode === 'locked_decision' ? [
      { task_id: 'T-0005', type: 'audit', owner_role: 'PreFreezeAuditor', write_scopes: ['judge/prefreeze-reviews/'], model_route: criticRoute },
      { task_id: 'T-0006', type: 'eval', owner_role: 'Reader', write_scopes: ['writing/review/'], model_route: criticRoute },
    ] : []),
  ];
  for (const s of specs) {
    writeJson(dir, `team/tasks/${s.task_id}.json`, {
      schema: 'drwho.task_card.v1',
      task_id: s.task_id,
      campaign_id: V8_CAMPAIGN,
      type: s.type,
      owner_role: s.owner_role,
      state: 'done',
      input_artifacts: [],
      output_artifacts: [],
      acceptance: { kind: 'deterministic', verdict: 'pass' },
      blocked_by: [],
      write_scopes: s.write_scopes,
      model_route: s.model_route,
      rejections: [],
    });
  }
  return specs.map((s) => s.task_id);
}

/**
 * 搭起一套完整 v8 战役。
 * @param {string} dir fixture workspace
 * @param {{mode?:'locked_decision'|'exploratory_open', discoveryReport?:boolean, finalizeFinal?:boolean, settle?:boolean}} [opts]
 */
export function seedV8Campaign(dir, opts = {}) {
  const mode = opts.mode || 'locked_decision';
  removeSeedTasks(dir);
  const taskIds = writeV8Tasks(dir, mode);
  writeText(dir, 'campaign/sponsor-approval.md', [
    `# Sponsor approval — ${V8_CAMPAIGN}`,
    '',
    'Human Sponsor approves philosopher-v8 for this campaign, including the enabled exploratory_open / locked_decision modes, L2 post-freeze appendices and the TOOL-0005 soft-degrade rule (C-10).',
    '',
    `signed_at: ${new Date().toISOString()}`,
    '',
  ].join('\n'));
  setBoard(dir, {
    campaign_id: V8_CAMPAIGN,
    goal_id: 'goal-v8-e2e',
    campaign_policy: 'philosopher-v8',
    domain_id: 'clinical_rct',
    discovery_mode: mode,
    requires_scout: false,
    degraded_single_model: false,
    sponsor_approval_ref: 'campaign/sponsor-approval.md',
    state: 'open',
    tasks: taskIds,
    settlements: [],
    next_task: null,
  });
  writeJson(dir, 'campaign/governance.json', {}); // 先占位，create-governance 会覆盖
  writeV8Space(dir);
  writeV8Commitment(dir, mode);
  writeV8DraftsAndDivergence(dir);
  writeV8Jump(dir);
  writeV8Recon(dir);
  writeJson(dir, V8_SPEC, v8SpecDoc());
  const gov = runNode(dir, 'campaign/create-governance.mjs', ['--root', dir], dir);
  if (gov.status !== 0) throw new Error(`v8 create-governance failed: ${gov.stdout || ''}${gov.stderr || ''}`);
  const compile = runNode(dir, 'campaign/compile-contract.mjs', ['--root', dir, '--spec', V8_SPEC, '--write'], dir);
  if (compile.status !== 0) throw new Error(`v8 compile-contract failed: ${compile.stdout || ''}${compile.stderr || ''}`);
  if (mode === 'locked_decision') writeV8PF(dir);
  const pre = writeV8Notes(dir);
  writeV8ClerkManifest(dir, { notes: pre.notes, observation: pre.observation, mode });
  let proc = runNode(dir, 'clerk/pack-workspace.mjs', ['--root', dir, '--emit-pre-receipt'], dir);
  if (proc.status !== 0) throw new Error(`v8 emit-pre-receipt failed: ${proc.stdout || ''}${proc.stderr || ''}`);
  const receiptHash = fileHash(dir, 'notebook/clerk/PREFREEZE-RECEIPT.md');
  writeText(dir, 'notebook/clerk/PREFREEZE-RECEIPT.ack', [
    `approved_receipt_sha256: ${receiptHash}`,
    'approved_by: Philosopher',
    `approved_at: ${new Date().toISOString()}`,
    'note: I confirm this receipt faithfully transcribes my pre-freeze manuscript; it does not assert that any conclusion is true.',
    '',
  ].join('\n'));
  proc = runNode(dir, 'clerk/pack-workspace.mjs', ['--root', dir, '--finalize-pre'], dir);
  if (proc.status !== 0) throw new Error(`v8 pack-workspace --finalize-pre failed: ${proc.stdout || ''}${proc.stderr || ''}`);

  let againstSeq = null;
  if (mode === 'locked_decision') {
    proc = runNode(dir, 'historian.mjs', ['freeze-campaign', V8_CAMPAIGN, '--root', dir], dir);
    if (proc.status !== 0) throw new Error(`v8 freeze-campaign failed: ${proc.stdout || ''}${proc.stderr || ''}`);
    const freezeEv = readEvents(dir).filter((ev) => ev && ev.type === 'campaign-freeze').slice(-1)[0];
    againstSeq = freezeEv.seq;
  } else {
    proc = runNode(dir, 'historian.mjs', ['open-exploration', V8_CAMPAIGN, '--root', dir], dir);
    if (proc.status !== 0) throw new Error(`v8 open-exploration failed: ${proc.stdout || ''}${proc.stderr || ''}`);
    const openEv = readEvents(dir).filter((ev) => ev && ev.type === 'exploration-opened').slice(-1)[0];
    againstSeq = openEv.seq;
  }

  const { observation } = writeV8SourcesAndEvidence(dir, { mode, againstSeq });
  const { composite } = writeV8Inference(dir, { againstSeq, observation });
  if (opts.discoveryReport !== false) writeV8Discovery(dir, { mode, compositeScore: composite.score });
  const outcome = runNode(dir, 'historian.mjs', ['outcome', 'probes/OBS-0001-recompute.json', '--root', dir], dir);
  if (outcome.status !== 0) throw new Error(`v8 outcome anchor failed: ${outcome.stdout || ''}${outcome.stderr || ''}`);

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'clerk_manifest.json'), 'utf8'));
  const postList = ['evidence/CL-9901.json', 'evidence/CL-9902.json', 'evidence/CL-9903.json', 'inferences/IN-0001.json'];
  const reportRel = V8_REPORT;
  const reportText = fs.existsSync(path.join(dir, reportRel)) ? fs.readFileSync(path.join(dir, reportRel), 'utf8') : '';
  const postRecords = [
    { path: 'evidence/CL-9901.json', kind: 'evidence', source_note_anchor: evidenceAnchor(observation, 'md=-6.4'), generated_fields: ['claim.md', 'tier_basis'] },
    { path: 'evidence/CL-9902.json', kind: 'evidence', source_note_anchor: evidenceAnchor(observation, '# RESULT'), generated_fields: ['claim.md', 'tier_basis'] },
    { path: 'evidence/CL-9903.json', kind: 'evidence', source_note_anchor: evidenceAnchor(observation, '# RESULT'), generated_fields: ['claim.md', 'tier_basis'] },
    { path: 'inferences/IN-0001.json', kind: 'inference', source_note_anchor: { path: reportRel, start_line: 1, end_line: Math.min(4, Math.max(1, reportText.split('\n').length)) }, generated_fields: ['contrasts', 'triangulation'] },
  ];
  if (opts.discoveryReport !== false) {
    postList.push(V8_DISCOVERY);
    postRecords.push({
      path: V8_DISCOVERY,
      kind: 'discovery_report',
      source_note_anchor: { path: reportRel, start_line: Math.max(1, lineOfNeedle(reportText, '## CONFIRMED') - 1), end_line: Math.max(1, lineOfNeedle(reportText, '## CONFIRMED')) + 2 },
      generated_fields: ['confirmed', 'triangulated', 'frontier', 'surprise_rounds'],
    });
  }
  manifest.post_freeze_artifacts = postList;
  for (const record of postRecords) {
    record.sha256 = fileHash(dir, record.path);
    const existing = manifest.artifacts.find((a) => a.path === record.path);
    if (existing) Object.assign(existing, record);
    else manifest.artifacts.push(record);
    manifest.artifact_sha256_map[record.path] = record.sha256;
  }
  writeJson(dir, 'clerk_manifest.json', manifest);

  proc = runNode(dir, 'clerk/pack-workspace.mjs', ['--root', dir, '--emit-final-receipt'], dir);
  if (proc.status !== 0) throw new Error(`v8 emit-final-receipt failed: ${proc.stdout || ''}${proc.stderr || ''}`);
  const finalReceiptHash = fileHash(dir, 'notebook/clerk/FINAL-RECEIPT.md');
  writeText(dir, 'notebook/clerk/FINAL-RECEIPT.ack', [
    `approved_receipt_sha256: ${finalReceiptHash}`,
    'approved_by: Philosopher',
    `approved_at: ${new Date().toISOString()}`,
    'note: I confirm this final receipt faithfully transcribes my post-freeze observations; it does not assert that any conclusion is true.',
    '',
  ].join('\n'));
  if (opts.finalizeFinal !== false) {
    proc = runNode(dir, 'clerk/pack-workspace.mjs', ['--root', dir, '--finalize-final'], dir);
    if (proc.status !== 0) throw new Error(`v8 pack-workspace --finalize-final failed: ${proc.stdout || ''}${proc.stderr || ''}`);
  }

  if (mode === 'locked_decision' && opts.settle !== false) {
    writeJson(dir, `writing/${V8_CAMPAIGN}-settlement.json`, {
      campaign_id: V8_CAMPAIGN,
      status: 'settled',
      settled_by: 'Human Sponsor',
      decision: 'corroborated_primary',
      note: 'L3 primary contrast settled; L2 triangulation and L0 frontier left open for the next campaign.',
      evidence_ladder: {
        L3: ['CL-9901'],
        L2: ['CL-9902', 'CL-9903'],
        L1: [],
        boundaries: [],
        cracks: [],
      },
      settled_at: new Date().toISOString(),
    });
    const settlement = runNode(dir, 'historian.mjs', ['append', 'seed-payload', `writing/${V8_CAMPAIGN}-settlement.json`, '--root', dir], dir);
    if (settlement.status !== 0) throw new Error(`v8 settlement anchor failed: ${settlement.stdout || ''}${settlement.stderr || ''}`);
  }
  return {
    campaignId: V8_CAMPAIGN,
    mode,
    againstSeq,
    ticketExists: fs.existsSync(path.join(dir, V8_TICKET)),
    preReceiptHash: receiptHash,
    finalReceiptHash,
    compositeScore: composite.score,
    lineages: composite.independent_lineages,
  };
}

/** 重签 FINAL 回执（锁后追加/改写 post-freeze 工件后的标准动作；不碰冻结票据）。 */
export function resignV8FinalReceipt(dir) {
  let proc = runNode(dir, 'clerk/pack-workspace.mjs', ['--root', dir, '--emit-final-receipt'], dir);
  if (proc.status !== 0) throw new Error(`v8 re-emit-final-receipt failed: ${proc.stdout || ''}${proc.stderr || ''}`);
  const finalHash = fileHash(dir, 'notebook/clerk/FINAL-RECEIPT.md');
  writeText(dir, 'notebook/clerk/FINAL-RECEIPT.ack', [
    `approved_receipt_sha256: ${finalHash}`,
    'approved_by: Philosopher',
    `approved_at: ${new Date().toISOString()}`,
    'note: re-signing after a post-freeze change; the pre-freeze receipt is untouched.',
    '',
  ].join('\n'));
  proc = runNode(dir, 'clerk/pack-workspace.mjs', ['--root', dir, '--finalize-final'], dir);
  if (proc.status !== 0) throw new Error(`v8 re-finalize-final failed: ${proc.stdout || ''}${proc.stderr || ''}`);
  return finalHash;
}

/** locked 结算后追加一个 L2 post-freeze 工件（V8-31/V8-29 用）：重签 FINAL receipt 但不碰冻结票据。 */
export function appendV8PostArtifact(dir, { claimId = 'CL-9904', sourceId = 'src-9905' } = {}) {
  const fetchedAt = futureIso(3);
  writeJson(dir, `sources/${sourceId}.json`, {
    url: `https://example.org/${sourceId}`,
    fetched_at: fetchedAt,
    source_status: 'fetched',
    nct_id: V8_DS,
    text: 'A post-freeze exploratory slice that is filed after the lock; it may never enter confirmed.',
  });
  const doc = {
    schema: 'drwho.evidence_passport.v4',
    schema_version: 4,
    claim_id: claimId,
    source_id: sourceId,
    domain_id: 'clinical_rct',
    epistemic_role: 'prospective_test',
    frozen_against_seq: null,
    text_span: 'post-freeze exploratory slice',
    locator: { url: `https://example.org/${sourceId}`, fetched_at: fetchedAt },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 3,
    epistemic_tier: 'L2',
    status: 'post_freeze_exploratory',
    recomputed_locally: false,
    tier_basis: { regime_id: 'R2', pre_registered: false, holdout: false, recomputed_locally: false },
    generated_at: fetchedAt,
    contrast_key: { dataset_id: V8_DS, exposed_arm: 'Film', control_arm: 'Lozenge', endpoint_term: 'Change in SBP (night window)' },
    inherited_anomalies: ['open label outcome reporting'],
    source_note_anchor: { path: V8_OBS, start_line: lineOfNeedle(fs.readFileSync(path.join(dir, V8_OBS), 'utf8'), '# RESULT'), end_line: lineOfNeedle(fs.readFileSync(path.join(dir, V8_OBS), 'utf8'), '# RESULT') + 1 },
    numeric_anchors: {},
    composite_refs: [],
    notes: 'post-freeze L2 appendix appended after the lock; the freeze ticket does not bind the manifest',
  };
  writeJson(dir, `evidence/${claimId}.json`, doc);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'clerk_manifest.json'), 'utf8'));
  const relPath = `evidence/${claimId}.json`;
  const record = {
    path: relPath,
    kind: 'evidence',
    sha256: fileHash(dir, relPath),
    source_note_anchor: doc.source_note_anchor,
    generated_fields: ['claim.md', 'tier_basis'],
  };
  manifest.post_freeze_artifacts = [...new Set([...(manifest.post_freeze_artifacts || []), relPath])];
  const existing = manifest.artifacts.find((a) => a.path === relPath);
  if (existing) Object.assign(existing, record);
  else manifest.artifacts.push(record);
  manifest.artifact_sha256_map[relPath] = record.sha256;
  writeJson(dir, 'clerk_manifest.json', manifest);
  const finalHash = resignV8FinalReceipt(dir);
  return { claimId, relPath, finalHash };
}

/** 写入合法的 FP→BR 跨界桥梁（V8-18/19/27 用）。 */
export function addV8BridgeScenario(dir, { fingerprintLeak = false, dropAntiIsomorphism = false } = {}) {
  const boardPath = path.join(dir, 'team', 'board.json');
  const board = JSON.parse(fs.readFileSync(boardPath, 'utf8'));
  board.forbidden_fingerprint_terms = ['CPAP', 'blood pressure', 'sleep apnea'];
  fs.writeFileSync(boardPath, JSON.stringify(board, null, 2) + '\n', 'utf8');
  writeJson(dir, 'map/cracks/CR-0001.json', {
    schema: 'drwho.crack.v1',
    crack_id: 'CR-0001',
    claim_a: 'the device reduces nocturnal load',
    claim_b: 'the device does not change nocturnal load',
    statement: 'two reliable datasets disagree about the direction of the nocturnal load change',
    evidence_refs: [],
    status: 'open',
    bridge_ref: null,
  });
  writeJson(dir, 'map/fingerprints/FP-0001.json', {
    schema: 'drwho.fingerprint.v1',
    fingerprint_id: 'FP-0001',
    source_cracks: ['CR-0001'],
    forbidden_terms_checked: ['CPAP', 'blood pressure', 'sleep apnea'],
    relational_signature: {
      stock: 'load accumulates between resets',
      flow: 'throughput is limited by the narrowest gate',
      feedback: 'a delayed negative feedback damps the inflow',
      time_constant: 'the damping time constant scales with the buffer',
      ...(fingerprintLeak ? { note: 'CPAP is the prototype' } : {}),
    },
  });
  writeJson(dir, 'map/bridges/BR-0001.json', {
    schema: 'drwho.bridge.v1',
    bridge_id: 'BR-0001',
    fingerprint_ref: 'FP-0001',
    crack_refs: ['CR-0001'],
    source_domain: 'control theory',
    archetype_name: 'delayed negative feedback with a bounded buffer',
    isomorphic_relations: [
      'stock accumulation maps onto nocturnal load accumulation',
      'the narrowest gate maps onto the adherence bottleneck',
      'delayed damping maps onto next-morning compensation',
    ],
    anti_isomorphisms: dropAntiIsomorphism
      ? ['the buffered system has no circadian reset']
      : ['the buffered system has no circadian reset', 'the prototype allows instantaneous setpoint changes while biology does not'],
    imported_prediction: 'A stepwise adherence intervention should shift the turning point of the U-shaped curve rather than its amplitude.',
  });
}


