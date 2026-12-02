#!/usr/bin/env node
/**
 * v7 先验功效与 MDE（PR-07B 最小版；PR-09A 扩展 recon v3 输入与 power mask）。
 * 语义唯一权威：plans/v7-epistemic-convergence-implementation.md §3.1。
 * 纯函数，无文件/网络访问。
 */

export const Z_ALPHA = 1.959963984540054;
export const Z_POWER = 0.8416212335729143;
export const K_MDE80 = Z_ALPHA + Z_POWER;

export class MdeInputError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'MdeInputError';
    this.code = code;
  }
}

export function normalCdf(x) {
  if (!Number.isFinite(x)) throw new MdeInputError('non_finite_input');
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p = 1 - d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? p : 1 - p;
}

/** 标准正态分位（bisection，精度 1e-10）。 */
export function qnorm(p) {
  if (!(p > 0 && p < 1)) throw new MdeInputError('qnorm_domain');
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (normalCdf(mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function requirePositive(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new MdeInputError('mde_input_invalid', `${name} must be a positive finite number`);
  }
}
function requireN(n) {
  if (!Number.isInteger(n) || n < 2) throw new MdeInputError('mde_input_invalid', `n must be an integer >= 2 (got ${n})`);
}

/** 设计期先验标准误；缺失/非法 → MdeInputError，禁止默认 σ 猜值。 */
export function sePrior({ metric_kind, n1, n2, sigma_prior, sigma_diff, n_pairs, p0 }) {
  requireN(n1);
  requireN(n2);
  if (metric_kind === 'continuous_mean' || metric_kind === 'time_curve_auc') {
    requirePositive(sigma_prior, 'sigma_prior');
    return sigma_prior * Math.sqrt(1 / n1 + 1 / n2);
  }
  if (metric_kind === 'continuous_mean_paired') {
    requirePositive(sigma_diff, 'sigma_diff');
    requireN(n_pairs);
    return sigma_diff / Math.sqrt(n_pairs);
  }
  if (metric_kind === 'binary_event_rate') {
    if (typeof p0 !== 'number' || !Number.isFinite(p0) || !(p0 > 0 && p0 < 1)) {
      throw new MdeInputError('mde_input_invalid', 'binary_event_rate requires baseline p0 in (0,1)');
    }
    for (const n of [n1, n2]) {
      if (n * p0 < 5 || n * (1 - p0) < 5) throw new MdeInputError('binary_normal_approx_invalid', `expected events < 5 for n=${n}, p0=${p0}`);
    }
    return Math.sqrt(p0 * (1 - p0) * (1 / n1 + 1 / n2));
  }
  throw new MdeInputError('mde_metric_kind_unsupported', metric_kind);
}

export function mde80(input) {
  return K_MDE80 * sePrior(input);
}

/** 双侧 z 检验在目标效应下的精确功效：Φ(t−zα)+Φ(−t−zα) ∈ (α,1)。 */
export function powerAtTarget({ theta_target, se }) {
  requirePositive(Math.abs(theta_target), 'theta_target');
  requirePositive(se, 'se');
  const t = Math.abs(theta_target) / se;
  return normalCdf(t - Z_ALPHA) + normalCdf(-t - Z_ALPHA);
}

/** 二分类专用（合并比例检验渐近功效；theta 为绝对风险差）。 */
export function powerBinary({ p0, theta_target, n1, n2 }) {
  if (typeof p0 !== 'number' || !(p0 > 0 && p0 < 1)) throw new MdeInputError('mde_input_invalid', 'p0 out of range');
  if (typeof theta_target !== 'number' || !Number.isFinite(theta_target)) throw new MdeInputError('mde_input_invalid', 'theta_target invalid');
  const p1 = p0 + theta_target;
  if (!(p1 > 0 && p1 < 1)) throw new MdeInputError('binary_p1_out_of_range', `p1=${p1}`);
  const pooled = (n1 * p0 + n2 * p0) / (n1 + n2);
  const se0 = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  const se1 = Math.sqrt((p1 * (1 - p1)) / n1 + (p0 * (1 - p0)) / n2);
  if (!(se1 > 0)) throw new MdeInputError('mde_input_invalid', 'se1=0');
  return normalCdf((theta_target - Z_ALPHA * se0) / se1);
}

/** PR-09A 的 power mask 组装（此 PR 先提供接口；recon v3 字段在 PR-09A 接入）。 */
export function buildPowerMask({ campaignId, regimes, policyParams }) {
  const out = [];
  for (const r of regimes) {
    const se = sePrior(r);
    const mde = mde80(r);
    const theta = Math.abs(r.theta_target);
    if (!(theta > 0)) continue;
    const power = r.metric_kind === 'binary_event_rate'
      ? powerBinary({ p0: r.p0, theta_target: theta, n1: r.n1, n2: r.n2 })
      : powerAtTarget({ theta_target: theta, se });
    const pruneBelow = policyParams?.mde?.prune_below_power ?? 0.10;
    const disposition = power < pruneBelow ? 'pruned_underpowered_wall' : power < 0.80 ? 'power_marginal' : 'power_ok';
    out.push({ regime_id: r.regime_id, se_prior: se, mde80: mde, power_at_target: power, w_r: power, disposition });
  }
  return { schema: 'drwho.power_mask.v1', campaign_id: campaignId, regimes: out };
}
