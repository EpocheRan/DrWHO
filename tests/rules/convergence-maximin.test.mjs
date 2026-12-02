#!/usr/bin/env node
/** PR-10A 纯函数测试：残差/BF + Maximin + ECS。 */
import assert from 'node:assert/strict';
import { snrWeight, zResidual, logBF } from '../../scripts/rules/residual.mjs';
import { computeMaximin } from '../../scripts/rules/maximin.mjs';
import { ecsForHypothesis, checkFamilyConvergence } from '../../scripts/rules/convergence.mjs';

let n = 0;
function ok(name, fn) { fn(); n++; console.log(`ok ${name}`); }

// logBF：τ→0 退化为点 BF；μ=0、τ∞ 稀释
ok('logBF conjugate sanity', () => {
  const bf = Math.exp(logBF({ theta_hat: 2.5, se: 1, mu: 2, tau: 1e-6 }));
  // τ→0 时 BF 退化为点似然比：exp(-0.5(0.5)^2)/exp(-0.5(2.5)^2) = exp(3) ≈ 20.09
  assert.ok(Math.abs(bf - Math.exp(3)) < 1e-2, `bf ${bf}`);
  assert.ok(logBF({ theta_hat: 5, se: 1, mu: 0, tau: 1e6 }) < 0.1);
});
ok('snrWeight bounds', () => {
  assert.equal(snrWeight({ se: 1, reference_effect: 1 }), 0.5);
  assert.equal(snrWeight({ se: 100, reference_effect: 1 }) < 0.001, true);
});
ok('zResidual finite', () => {
  assert.equal(zResidual({ theta_hat: 0, se: 1, mu: 0, tau: 1 }), 0);
});

// Maximin：归一化后不受 regime 数量膨胀；G2 需要高功效单格
const matrix = {
  regimes: [
    { regime_id: 'R1', reachability: 'exists_now' },
    { regime_id: 'R2', reachability: 'exists_now' },
  ],
  rows: [
    { hypothesis_id: 'H-0001', cell_orders: ['exposed_lt_comparator', 'exposed_lt_comparator'] },
    { hypothesis_id: 'H-0002', cell_orders: ['exposed_gt_comparator', 'exposed_gt_comparator'] },
  ],
};
const hyps = [
  { hypothesis_id: 'H-0001', matrix_predictions: [{ regime_id: 'R1', expected_order: 'exposed_lt_comparator' }, { regime_id: 'R2', expected_order: 'exposed_lt_comparator' }] },
  { hypothesis_id: 'H-0002', matrix_predictions: [{ regime_id: 'R1', expected_order: 'exposed_gt_comparator' }, { regime_id: 'R2', expected_order: 'exposed_gt_comparator' }] },
];
ok('maximin opposite directions pass', () => {
  const m = computeMaximin({ matrix, hypotheses: hyps, powerWeights: [{ regime_id: 'R1', w_r: 0.9 }, { regime_id: 'R2', w_r: 0.9 }] });
  assert.equal(m.min_pair_distance, 1);
  assert.equal(m.conjunctive_ok, true);
});
ok('maximin low-power cells cannot fake a separator', () => {
  const m = computeMaximin({ matrix, hypotheses: hyps, powerWeights: [{ regime_id: 'R1', w_r: 0.1 }, { regime_id: 'R2', w_r: 0.1 }] });
  assert.equal(m.conjunctive_ok, false);
});

// ECS：跨数据集/合龙
ok('ECS progressive and degeneration', () => {
  const inf = {
    hypothesis_evidence: {
      'H-0002': { corroborated: [
        { contrast_id: 'C1', info_weight: 0.9, dataset_id: 'A' },
        { contrast_id: 'C2', info_weight: 0.9, dataset_id: 'B' },
      ] },
    },
  };
  const parent = { hypothesis_id: 'H-0001', campaign_id: 'P', falsifier_specs: [{ id: 'f1' }], matrix_predictions: [] };
  const child = { hypothesis_id: 'H-0002', campaign_id: 'P', supersedes: 'H-0001', role_in_set: 'synthesis', crack_refs: ['CR-1', 'CR-2'], mutation_type: 'latent_modulator', falsifier_specs: [{ id: 'f1' }, { id: 'f2' }], matrix_predictions: [] };
  const idx = new Map([['H-0001', { doc: parent }], ['H-0002', { doc: child }]]);
  const conv = checkFamilyConvergence({ hypothesisIndex: idx, inferenceByCampaign: new Map([['P', inf]]), policyParams: {} });
  assert.equal(conv.progressive.length, 1);
  const ecsChild = ecsForHypothesis({ hypothesis: child, inference: inf }).ecs;
  assert.ok(ecsChild > 0);
});

console.log(`rules tests: ${n}/${n} PASS`);
