#!/usr/bin/env node
/**
 * v8 非线性形态判定（shape.mjs）。
 *
 * 蓝图 §02 修正 3：u_shaped / threshold_saturation / biphasic_time_course 不再被拒之门外。
 * 防 p-hacking 的做法不是封顶 tier，而是**预注册曲线族/窗口/切点 + 软降级**：
 *   - 没有逐点 SE（shape_se）→ inconclusive_shape_untested，绝不 refuted；
 *   - 切点落在预注册窗口之外 → inconclusive_shape_untested；
 *   - delta0 固定由 shape_se × 1.96 反推，delta1 来自 target_effect.basis。
 *
 * v7 的 classifyContrast 仍然拒绝 non_monotone（由调用方决定走哪条分支）。
 */
import { aggregateHypothesis } from './states.mjs';

export const SHAPE_KINDS = Object.freeze(['monotone', 'u_shaped', 'threshold_saturation', 'biphasic_time_course']);
export const SHAPE_STATES = Object.freeze([
  'corroborated',
  'corroborated_subthreshold',
  'refuted_directional',
  'inconclusive_shape_untested',
  'untested_parked',
]);

export class ShapeError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ShapeError';
    this.code = code;
  }
}

const Z95 = 1.959963984540054;

/**
 * 校验 shape_rule 的预注册结构；缺项直接报 non_monotone_shape_missing（V8-25）。
 */
export function assertShapeRule(shapeRule) {
  if (!shapeRule || typeof shapeRule !== 'object') {
    throw new ShapeError('non_monotone_shape_missing', 'a non-monotone prediction needs a pre-registered shape_rule');
  }
  if (!SHAPE_KINDS.includes(String(shapeRule.shape_kind)) || shapeRule.shape_kind === 'monotone') {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.shape_kind must be u_shaped/threshold_saturation/biphasic_time_course');
  }
  if (typeof shapeRule.curve_family !== 'string' || shapeRule.curve_family.length < 2) {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.curve_family is required');
  }
  if (!Array.isArray(shapeRule.pre_registered_windows) || shapeRule.pre_registered_windows.length < 2) {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.pre_registered_windows must list at least two time points');
  }
  if (typeof shapeRule.turning_point_in_range !== 'boolean') {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.turning_point_in_range (boolean) is required');
  }
  if (typeof shapeRule.shape_metric !== 'string' || shapeRule.shape_metric.length < 4) {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.shape_metric is required');
  }
  if (typeof shapeRule.tool_id !== 'string' || !/^TOOL-[0-9]{4}$/.test(shapeRule.tool_id)) {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.tool_id must be a registered TOOL-XXXX');
  }
  if (!(Number.isFinite(shapeRule.delta1) && shapeRule.delta1 > 0)) {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.delta1 must be a positive number derived from the target effect');
  }
  if (shapeRule.expected_sign !== undefined && !['positive', 'negative'].includes(shapeRule.expected_sign)) {
    throw new ShapeError('non_monotone_shape_missing', 'shape_rule.expected_sign must be positive/negative when declared');
  }
  return true;
}

/**
 * 由工具结果判定形态对比状态。
 *
 * @param {object} args
 * @param {object} args.shape_rule 预注册形态规则
 * @param {{shape_metric:number, shape_se:number|null, turning_point?:number|null, turning_point_in_range?:boolean}} args.tool_result
 * @param {{tier?:string, power_at_target?:number, pre_registered?:boolean, replicate?:boolean}} [args.evidence]
 * @returns {{state:string, tier:string, reason:string, delta0:number|null, delta1:number, z:number|null, shape_metric:number|null}}
 */
export function classifyShapeContrast({ shape_rule, tool_result, evidence = {} }) {
  assertShapeRule(shape_rule);
  const result = tool_result || {};
  const metric = typeof result.shape_metric === 'number' && Number.isFinite(result.shape_metric) ? result.shape_metric : null;
  const se = typeof result.shape_se === 'number' && Number.isFinite(result.shape_se) && result.shape_se > 0 ? result.shape_se : null;
  const expectedSign = shape_rule.expected_sign === 'positive' ? 1 : shape_rule.expected_sign === 'negative' ? -1 : null;
  const highTier = (Number(evidence.power_at_target) >= 0.80 || evidence.pre_registered === true && evidence.replicate === true)
    ? 'L3' : 'L2';
  const tier = evidence.tier || highTier;
  if (metric === null) {
    return { state: 'inconclusive_shape_untested', tier, reason: 'shape_metric_missing', delta0: null, delta1: shape_rule.delta1, z: null, shape_metric: null };
  }
  if (se === null) {
    return { state: 'inconclusive_shape_untested', tier, reason: 'shape_se_missing_soft_degrade', delta0: null, delta1: shape_rule.delta1, z: null, shape_metric: metric };
  }
  const observedTurningInRange = result.turning_point_in_range === undefined
    ? true : result.turning_point_in_range === true;
  if (!observedTurningInRange || shape_rule.turning_point_in_range === false) {
    return { state: 'inconclusive_shape_untested', tier, reason: 'turning_point_out_of_pre_registered_window', delta0: Z95 * se, delta1: shape_rule.delta1, z: metric / se, shape_metric: metric };
  }
  const delta0 = Z95 * se;
  const z = metric / se;
  const direction = Math.sign(metric);
  const directionMatches = expectedSign === null || direction === expectedSign;
  if (Math.abs(metric) <= delta0) {
    return { state: 'inconclusive_shape_untested', tier, reason: 'shape_metric_inside_null_band', delta0, delta1: shape_rule.delta1, z, shape_metric: metric };
  }
  if (!directionMatches) {
    return { state: 'refuted_directional', tier, reason: 'shape_direction_opposes_preregistration', delta0, delta1: shape_rule.delta1, z, shape_metric: metric };
  }
  if (Math.abs(metric) >= shape_rule.delta1) {
    return { state: 'corroborated', tier, reason: 'shape_exceeds_mcid', delta0, delta1: shape_rule.delta1, z, shape_metric: metric };
  }
  return { state: 'corroborated_subthreshold', tier, reason: 'shape_above_rope_below_mcid', delta0, delta1: shape_rule.delta1, z, shape_metric: metric };
}

/**
 * 形态规则永远是候选规则（primary=false）：L2 形态证据不得单独把假说判为 refuted。
 * 返回直接可喂给 aggregateHypothesis 的规则对象。
 */
export function shapeRuleForAggregation(rule, verdict) {
  if (!verdict || !SHAPE_STATES.includes(verdict.state)) {
    throw new ShapeError('invalid_shape_verdict', `unknown shape verdict ${verdict && verdict.state}`);
  }
  return {
    spec_id: rule.spec_id || rule.id || 'SHAPE',
    primary: false,
    state: verdict.state === 'refuted_directional' && verdict.tier !== 'L3' ? 'inconclusive_shape_untested' : verdict.state,
    tier: verdict.tier,
  };
}

/** 便捷：形态规则 + 已有 primary 规则 → 假说级状态（L2 形态不参与 refuted）。 */
export function aggregateWithShape({ primaryRules = [], shapeRule = null, shapeVerdict = null }) {
  const rules = [...primaryRules];
  if (shapeRule && shapeVerdict) rules.push(shapeRuleForAggregation(shapeRule, shapeVerdict));
  return aggregateHypothesis({ rules });
}
