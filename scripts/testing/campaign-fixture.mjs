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
