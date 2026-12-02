#!/usr/bin/env node
/**
 * P2 七态回放（演示，不是重判）：PR-07B 验收用例。
 *
 * 数据来源：archives/P2-sleep-cardiac-1/final 的 settlement.results（10 个冻结对比）
 * 与 H-0001..H-0005 的 falsifier_specs/matrix_predictions（冻结决策规则）。
 * 这里把 P2 数值内嵌为夹具，使引擎仓对研究库保持零依赖；回放只读、不改归档。
 *
 * 回放约定（写死在 CASE 中，不隐式全局化）：
 *  - polarity 来自 settlement.direction；
 *  - predicted 由 H.matrix_predictions[regime].expected_order + polarity 推导；
 *  - δ1 = |decision_rule.threshold|；δ0 = δ1/2（P2 冻结时没有 ROPE，故这是演示约定）；
 *  - P2 早于 primary 字段，回放把每条规则都视作 primary（=“任一预注册规则被排除即 refuted”）；
 *  - 对比级比率不参与断言（P2 的 10 个 contrast 没有单一 predicted 向量）。
 *
 * 断言目标：旧 K-0001 的 5/5=100% 不再出现；忠实映射为 4 refuted + 1 inconclusive（H-0005）。
 */
import assert from 'node:assert/strict';
import { classifyContrast, aggregateHypothesis, computeRateSnapshot } from '../../scripts/decision/states.mjs';

const POLARITY = {
  R1: 'lower_is_better', R2: 'lower_is_better', R3: 'higher_is_better', R4: 'higher_is_better',
  R5: 'lower_is_better', R6: 'lower_is_better', R7: 'higher_is_better', R8: 'higher_is_better',
  R9: 'lower_is_better', R10: 'lower_is_better',
};

// settlement 冻结值（md, [ci_low, ci_high]）
const RESULTS = {
  R1: [-6.5, -18.51, 5.51],
  R2: [-1.6, -5.98, 2.78],
  R3: [-0.5, -3.01, 2.01],
  R4: [0.6, -1.21, 2.41],
  R5: [0.22, -0.11, 0.55],
  R6: [0, -0.03, 0.03],
  R7: [0.4, -0.39, 1.19],
  R8: [6.5, -2.25, 15.25],
  R9: [3.9, 0.32, 7.48],
  R10: [2.5, -6.46, 11.46],
};

// H 卡冻结规则（regime, threshold, expected_order, rule id）
const HYPOTHESES = {
  'H-0001': {
    rules: [
      ['R1', -2, 'exposed_lt_comparator', 'F-H0001-01'],
      ['R3', 3, 'exposed_gt_comparator', 'F-H0001-02'],
      ['R4', 0.3, 'exposed_gt_comparator', 'F-H0001-03'],
      ['R6', 0.02, 'indistinguishable', 'F-H0001-04'],
      ['R2', -2, 'exposed_lt_comparator', 'F-H0001-05'],
    ],
  },
  'H-0002': {
    rules: [
      ['R1', 1, 'indistinguishable', 'F-H0002-01'],
      ['R2', 2, 'indistinguishable', 'F-H0002-02'],
      ['R3', 2, 'indistinguishable', 'F-H0002-03'],
      ['R7', 0.05, 'exposed_gt_comparator', 'F-H0002-04'],
      ['R9', -0.5, 'exposed_lt_comparator', 'F-H0002-05'],
      ['R6', 0.02, 'indistinguishable', 'F-H0002-06'],
    ],
  },
  'H-0003': {
    rules: [
      ['R5', -0.5, 'exposed_lt_comparator', 'F-H0003-01'],
      ['R9', -0.5, 'exposed_lt_comparator', 'F-H0003-02'],
      ['R10', -0.3, 'exposed_lt_comparator', 'F-H0003-03'],
      ['R1', 2, 'indistinguishable', 'F-H0003-04'],
      ['R3', 2, 'indistinguishable', 'F-H0003-05'],
      ['R6', 0.02, 'indistinguishable', 'F-H0003-06'],
    ],
  },
  'H-0004': {
    rules: [
      ['R1', 1, 'indistinguishable', 'F-H0004-01'],
      ['R2', 2, 'indistinguishable', 'F-H0004-02'],
      ['R3', 2, 'indistinguishable', 'F-H0004-03'],
      ['R7', 0.05, 'indistinguishable', 'F-H0004-04'],
      ['R9', 0.3, 'indistinguishable', 'F-H0004-05'],
      ['R6', 0.02, 'indistinguishable', 'F-H0004-06'],
    ],
  },
  'H-0005': {
    rules: [
      ['R2', -2, 'exposed_lt_comparator', 'F-H0005-01'],
      ['R4', 0.3, 'exposed_gt_comparator', 'F-H0005-02'],
      ['R1', 2, 'indistinguishable', 'F-H0005-03'],
      ['R3', 2, 'indistinguishable', 'F-H0005-04'],
      ['R7', 0.05, 'indistinguishable', 'F-H0005-05'],
      ['R6', 0.02, 'indistinguishable', 'F-H0005-06'],
    ],
  },
};

function predictedFor(order, polarity) {
  if (order === 'indistinguishable') return 'null';
  if (order === 'exposed_lt_comparator') return polarity === 'lower_is_better' ? 'benefit' : 'harm';
  if (order === 'exposed_gt_comparator') return polarity === 'higher_is_better' ? 'benefit' : 'harm';
  return 'null';
}

function buildInputs() {
  const inputs = [];
  for (const [hid, spec] of Object.entries(HYPOTHESES)) {
    for (const [regime, threshold, order, specId] of spec.rules) {
      const [theta, lo, hi] = RESULTS[regime];
      const polarity = POLARITY[regime];
      const predicted = predictedFor(order, polarity);
      const abs = Math.abs(threshold);
      const nullBand = predicted === 'null'
        ? { delta0: abs || 1e-9, delta1: (abs || 1e-9) * 2 }
        : { delta0: abs / 2 || 1e-9, delta1: abs || 1e-9 };
      if (nullBand.delta1 <= nullBand.delta0) nullBand.delta1 = nullBand.delta0 * 2;
      inputs.push({
        hypothesis_id: hid, spec_id: specId, regime_id: regime, primary: true,
        theta_hat: theta, ci_low: lo, ci_high: hi, unit: 'fixture', polarity,
        predicted, null_band: nullBand, reachability: 'exists_now',
      });
    }
  }
  return inputs;
}

const inputs = buildInputs();
const snapshot = computeRateSnapshot(inputs);
const states = snapshot.states;

assert.equal(states['H-0001'].state, 'refuted');
assert.equal(states['H-0002'].state, 'refuted');
assert.equal(states['H-0003'].state, 'refuted');
assert.equal(states['H-0004'].state, 'refuted');
assert.equal(states['H-0005'].state, 'inconclusive_underpowered');

const refuted = Object.values(states).filter((s) => s.state === 'refuted').length;
const inconclusive = Object.values(states).filter((s) => s.state === 'inconclusive_underpowered').length;
assert.equal(refuted, 4);
assert.equal(inconclusive, 1);
assert.equal(snapshot.hypothesis.decided_count, 4);
assert.equal(snapshot.hypothesis.not_estimable, false);
assert.ok(snapshot.hypothesis.ci95_low < 0.5, `4/4 CP lower ${snapshot.hypothesis.ci95_low} must be < 0.5; a small-denominator 100% rate cannot justify a kill-rate exemption`);
// 旧 5/5 不得复现
assert.notEqual(`${refuted}/5`, '5/5');

// ROPE 优先级回归：完全落在 ROPE 内的 CI 必须是 refuted_null_equivalent，不是 refuted_directional
const rope = classifyContrast({
  theta_hat: 0.2, ci_low: 0.05, ci_high: 0.4, polarity: 'lower_is_better', predicted: 'benefit',
  null_band: { delta0: 0.5, delta1: 2 }, reachability: 'exists_now',
});
assert.equal(rope.state, 'refuted_null_equivalent');

// 宽 CI 不得被判 refuted（欠功效保护）
const wide = classifyContrast({
  theta_hat: -6.5, ci_low: -18.51, ci_high: 5.51, polarity: 'lower_is_better', predicted: 'benefit',
  null_band: { delta0: 1, delta1: 2 }, reachability: 'exists_now',
});
assert.equal(wide.state, 'inconclusive_underpowered');

console.log(`P2 replay: 4 refuted + 1 inconclusive; EDR=${snapshot.hypothesis.point} (CI ${snapshot.hypothesis.ci95_low.toFixed(3)}-${snapshot.hypothesis.ci95_high.toFixed(3)}), IY=${(4 / 5).toFixed(2)}`);
console.log('P2 replay: PASS (demonstration, not re-adjudication; archives unchanged)');
