#!/usr/bin/env node
/** v7.0.1 回归：MCID 来源、草稿方向、Maximin null baseline、DIGR 复算。 */
import assert from 'node:assert/strict';
import { validateTargetEffectBasis } from '../../scripts/rules/target-effect.mjs';
import { validateDivergenceAgainstDrafts } from '../../scripts/rules/draft-divergence.mjs';
import { computeMaximin } from '../../scripts/rules/maximin.mjs';
import { computeCandidateDigr, validateJumpPortfolioForFreeze } from '../../scripts/rules/jump-digr.mjs';

let n = 0;
function ok(name, fn) { fn(); n++; console.log(`ok ${name}`); }

const basis = {
  kind: 'protocol_margin', source_ref: 'NCT-UNIT protocol §sample size',
  value: 3, unit: '%', rationale: 'protocol prespecified non-inferiority margin of three percentage points',
};
const regime = {
  target_effect: { value: 3, unit: '%', basis },
  power_inputs: { sigma_prior: 2 },
};
ok('MCID basis accepted when anchored', () => {
  assert.deepEqual(validateTargetEffectBasis({ regime, requireBasis: true }), []);
});
ok('MCID basis missing rejected', () => {
  const bad = { ...regime, target_effect: { value: 3, unit: '%' } };
  assert.equal(validateTargetEffectBasis({ regime: bad, requireBasis: true })[0].code, 'target_effect_basis_missing');
});
ok('MCID inflated target rejected', () => {
  const bad = {
    ...regime,
    target_effect: { value: 5, unit: '%', basis: { ...basis, kind: 'prior_scale_multiple', value: 5, multiple: 2 } },
  };
  assert.equal(validateTargetEffectBasis({ regime: bad, requireBasis: true, maxSdMultiple: 2 })[0].code, 'target_effect_basis_implausible');
});

const jump = { candidates: [{ question_id: 'Q1', power_inputs: { endpoint_header: 'Change in CRP' } }] };
const divergence = { questions: [{ question_id: 'Q1', signs: [{ draft_id: 'HD-0001', sign: '+' }] }] };
ok('draft direction accepted when explicit', () => {
  const drafts = [{ draft_id: 'HD-0001', draft_predictions: [{ question_id: 'Q1', sign: '+' }] }];
  assert.deepEqual(validateDivergenceAgainstDrafts({ jump, divergence, drafts }), []);
});
ok('draft direction mismatch rejected', () => {
  const drafts = [{ draft_id: 'HD-0001', draft_predictions: [{ question_id: 'Q1', sign: '-' }] }];
  assert.match(validateDivergenceAgainstDrafts({ jump, divergence, drafts })[0], /draft_direction_mismatch/);
});
ok('draft direction missing rejected', () => {
  const drafts = [{ draft_id: 'HD-0001' }];
  assert.match(validateDivergenceAgainstDrafts({ jump, divergence, drafts })[0], /draft_direction_missing/);
});

const matrixNull = {
  regimes: [{ regime_id: 'R1', reachability: 'exists_now' }],
  rows: [
    { hypothesis_id: 'H-0001', cell_orders: ['exposed_lt_comparator'] },
    { hypothesis_id: 'H-0002', cell_orders: ['indistinguishable'] },
  ],
};
const hypsNull = [
  { hypothesis_id: 'H-0001', role_in_set: 'contender', matrix_predictions: [{ regime_id: 'R1', expected_order: 'exposed_lt_comparator' }] },
  { hypothesis_id: 'H-0002', role_in_set: 'null_or_artifact', matrix_predictions: [{ regime_id: 'R1', expected_order: 'indistinguishable' }] },
];
ok('maximin permits one null baseline with powered separator', () => {
  const m = computeMaximin({ matrix: matrixNull, hypotheses: hypsNull, powerWeights: [{ regime_id: 'R1', w_r: 0.9, se_prior: 1 }] });
  assert.equal(m.pure_null_baseline_count, 1);
  assert.equal(m.conjunctive_ok, true);
  assert.equal(m.min_pair_distance, 1);
});
ok('maximin rejects two null baselines', () => {
  const m = computeMaximin({
    matrix: { ...matrixNull, rows: [
      { hypothesis_id: 'H-0001', cell_orders: ['indistinguishable'] },
      { hypothesis_id: 'H-0002', cell_orders: ['indistinguishable'] },
    ] },
    hypotheses: hypsNull.map((h) => ({ ...h, role_in_set: 'null_or_artifact' })),
    powerWeights: [{ regime_id: 'R1', w_r: 0.9, se_prior: 1 }],
  });
  assert.equal(m.conjunctive_ok, false);
});
ok('maximin uses power-mask SE instead of silently using 1', () => {
  const matrixSameOrder = {
    regimes: [{ regime_id: 'R1', reachability: 'exists_now' }],
    rows: [
      { hypothesis_id: 'H-0001', cell_orders: ['exposed_lt_comparator'] },
      { hypothesis_id: 'H-0002', cell_orders: ['exposed_lt_comparator'] },
    ],
  };
  const h = [
    { hypothesis_id: 'H-0001', role_in_set: 'contender', matrix_predictions: [{ regime_id: 'R1', expected_order: 'exposed_lt_comparator', predicted_center: -6 }] },
    { hypothesis_id: 'H-0002', role_in_set: 'contender', matrix_predictions: [{ regime_id: 'R1', expected_order: 'exposed_lt_comparator', predicted_center: 6 }] },
  ];
  const withSe = computeMaximin({ matrix: matrixSameOrder, hypotheses: h, powerWeights: [{ regime_id: 'R1', w_r: 0.9, se_prior: 0.2 }] });
  assert.equal(withSe.missing_se_cells, 0);
  assert.ok(withSe.pairs[0].distance > 0.7);
  const noSe = computeMaximin({ matrix: matrixSameOrder, hypotheses: h, powerWeights: [{ regime_id: 'R1', w_r: 0.9 }] });
  assert.equal(noSe.missing_se_cells, 1);
});

ok('DIGR replay computes positive eigr with frozen SP state', () => {
  const candidate = {
    question_id: 'Q1', target_cells: ['C01'], linked_crack_refs: [], f_recon: 1, c_compute: 1,
    _signs: [{ draft_id: 'HD-0001', sign: '+' }, { draft_id: 'HD-0002', sign: '-' }],
    power_inputs: { dataset_id: 'NCT-UNIT-1', endpoint_header: 'Change in CRP', metric_kind: 'continuous_mean', theta_target: 2, sigma_prior: 1 },
  };
  const reconRecord = {
    dataset_id: 'NCT-UNIT-1',
    denom_by_outcome: [{ endpoint_header: 'Change in CRP', n_exposed: 16, n_comparator: 17 }],
  };
  const spaceDoc = { cells: [{ cell_id: 'C01', high_value: true, status: 'unexplored_blank' }] };
  const row = computeCandidateDigr({ candidate, reconRecord, spaceDoc, crackDocs: [] });
  assert.ok(row.eigr > 0);
  assert.equal(row.leverage, 1.3);
});

ok('DIGR freeze replay catches a hand-edited eigr', () => {
  const reconRecord = {
    dataset_id: 'NCT-UNIT-1',
    denom_by_outcome: [{ endpoint_header: 'Change in CRP', n_exposed: 16, n_comparator: 17 }],
  };
  const spaceDoc = { cells: [{ cell_id: 'C01', high_value: true, status: 'unexplored_blank' }] };
  const candidates = [];
  const questions = [];
  const drafts = [];
  for (let i = 0; i < 6; i++) {
    const id = `HD-000${i + 1}`;
    const signs = i === 0 ? ['+', '-', '0', '+', '-', '0'] : ['+', '+', '+', '+', '+', '+'];
    const candidate = {
      question_id: `Q${i + 1}`, target_cells: ['C01'], linked_crack_refs: [], f_recon: 1, c_compute: 1,
      power_inputs: { dataset_id: 'NCT-UNIT-1', endpoint_header: 'Change in CRP', metric_kind: 'continuous_mean', theta_target: 2, sigma_prior: 1 },
    };
    const row = computeCandidateDigr({
      candidate: { ...candidate, _signs: signs.map((sign, j) => ({ draft_id: `HD-000${j + 1}`, sign })) },
      reconRecord, spaceDoc, crackDocs: [],
    });
    candidates.push({ ...candidate, eigr: row.eigr, disposition: 'parked_frontier' });
    questions.push({ question_id: candidate.question_id, signs: signs.map((sign, j) => ({ draft_id: `HD-000${j + 1}`, sign })) });
    drafts.push({ draft_id: id, draft_predictions: signs.map((sign, j) => ({ question_id: `Q${j + 1}`, sign })) });
  }
  const best = candidates.reduce((m, c) => (c.eigr > m.eigr ? c : m), candidates[0]);
  best.disposition = 'selected_primary';
  const jump = {
    schema: 'drwho.jump_portfolio.v2', schema_version: 2, jump_id: 'JP-0001', campaign_id: 'C',
    divergence_ref: 'ledger/divergence/D.json', divergence_sha256: 'sha256:' + '0'.repeat(64),
    candidates, selected_question_id: best.question_id,
  };
  const divergence = { schema: 'drwho.jump_divergence.v1', draft_ids: drafts.map((d) => d.draft_id), questions };
  const base = validateJumpPortfolioForFreeze({
    jump, recon: { records: [reconRecord] }, spaceDoc, crackDocs: [],
    divergence, divergenceText: '{}', poolIds: drafts.map((d) => d.draft_id),
  });
  assert.ok(!base.errors.some((e) => e.includes('eigr_mismatch')));
  const tampered = { ...jump, candidates: candidates.map((c) => (c.question_id === best.question_id ? { ...c, eigr: c.eigr + 0.01 } : c)) };
  const bad = validateJumpPortfolioForFreeze({
    jump: tampered, recon: { records: [reconRecord] }, spaceDoc, crackDocs: [],
    divergence, divergenceText: '{}', poolIds: drafts.map((d) => d.draft_id),
  });
  assert.ok(bad.errors.some((e) => e.includes('eigr_mismatch')));
});

console.log(`v7 guard tests: ${n}/${n} PASS`);
