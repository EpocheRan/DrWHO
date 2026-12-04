#!/usr/bin/env node
/** v8 非线性形态判定单元测试（5 项）：软降级而非封顶，L2 形态不得单独证伪假说。 */
import { classifyShapeContrast, aggregateWithShape, assertShapeRule, shapeRuleForAggregation } from '../../scripts/decision/shape.mjs';
import { classifyContrast } from '../../scripts/decision/states.mjs';

let failures = 0;
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok ${name}`); }
  catch (error) { failures++; console.error(`@@ ${name} — ${error && error.message ? error.message : error}`); }
}
function assert(condition, message) { if (!condition) throw new Error(message || 'assertion failed'); }
function throwsWith(fn, code) {
  try { fn(); } catch (error) {
    assert(error.code === code, `expected ${code}, got ${error.code}: ${error.message}`);
    return;
  }
  throw new Error(`expected ${code} to throw`);
}

const shapeRule = {
  id: 'H-0001-F1',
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

check('1 pre-registered U shape with a real tool result corroborates', () => {
  const verdict = classifyShapeContrast({ shape_rule: shapeRule, tool_result: { shape_metric: -6.2, shape_se: 1.0, turning_point_in_range: true } });
  assert(verdict.state === 'corroborated', `expected corroborated, got ${verdict.state}`);
  assert(Math.abs(verdict.delta0 - 1.959963984540054) < 1e-12, 'delta0 must be 1.96*shape_se');
});

check('2 missing point-level SE soft-degrades to inconclusive, never refuted', () => {
  const verdict = classifyShapeContrast({ shape_rule: shapeRule, tool_result: { shape_metric: -8, shape_se: null, turning_point_in_range: true } });
  assert(verdict.state === 'inconclusive_shape_untested', `expected inconclusive, got ${verdict.state}`);
  assert(/soft_degrade|shape_se/.test(verdict.reason), `reason should mention the soft degrade, got ${verdict.reason}`);
});

check('3 turning point outside the pre-registered window is inconclusive', () => {
  const verdict = classifyShapeContrast({ shape_rule: shapeRule, tool_result: { shape_metric: -6, shape_se: 0.5, turning_point_in_range: false } });
  assert(verdict.state === 'inconclusive_shape_untested', `expected inconclusive, got ${verdict.state}`);
});

check('4 an L2 shape verdict never refutes the hypothesis', () => {
  const verdict = classifyShapeContrast({ shape_rule: shapeRule, tool_result: { shape_metric: 6, shape_se: 0.5, turning_point_in_range: true } });
  assert(verdict.state === 'refuted_directional', `opposite shape should be refuted_directional, got ${verdict.state}`);
  assert(verdict.tier === 'L2', `expected L2, got ${verdict.tier}`);
  const aggregated = aggregateWithShape({
    primaryRules: [{ spec_id: 'H-0001-F2', primary: true, state: 'corroborated' }],
    shapeRule, shapeVerdict: verdict,
  });
  assert(aggregated.state !== 'refuted', `an L2 shape may not refute a hypothesis (got ${aggregated.state})`);
  const asRule = shapeRuleForAggregation(shapeRule, verdict);
  assert(asRule.primary === false, 'shape rules must never be primary');
});

check('5 a high-power shape result can reach L3, but the rule must be complete', () => {
  const verdict = classifyShapeContrast({
    shape_rule: shapeRule,
    tool_result: { shape_metric: -6.2, shape_se: 1.0, turning_point_in_range: true },
    evidence: { power_at_target: 0.9, pre_registered: true },
  });
  assert(verdict.tier === 'L3', `expected L3, got ${verdict.tier}`);
  const broken = { ...shapeRule };
  delete broken.curve_family;
  throwsWith(() => assertShapeRule(broken), 'non_monotone_shape_missing');
});

check('6 v7 classifyContrast still rejects non_monotone', () => {
  throwsWith(() => classifyContrast({
    predicted: 'non_monotone', reachability: 'exists_now', null_band: { delta0: 1, delta1: 2 },
    theta_hat: 0, ci_low: -1, ci_high: 1, polarity: 'lower_is_better',
  }), 'non_monotone_not_supported_v7');
});

console.log(`\nshape-states: ${passed}/${passed + failures} passed`);
process.exit(failures === 0 ? 0 : 1);
