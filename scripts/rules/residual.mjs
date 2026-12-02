#!/usr/bin/env node
/** v7 残差张量与 logBF（PR-10A）。唯一权威：实施方案 §3.4。纯函数。 */
export class ResidualError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ResidualError';
    this.code = code;
  }
}

/** 信噪比饱和权重（不是 Fisher 信息；reference_effect 由设计参数决定）。 */
export function snrWeight({ se, reference_effect }) {
  if (!(se > 0)) throw new ResidualError('se_not_positive');
  if (!(reference_effect > 0)) return 0;
  return 1 / (1 + Math.pow(se / reference_effect, 2));
}

export function zResidual({ theta_hat, se, mu, tau }) {
  if (!(se > 0) || !(tau > 0)) throw new ResidualError('variance_not_positive');
  return (theta_hat - mu) / Math.sqrt(se * se + tau * tau);
}

/** 精确共轭 BF：H1: θ~N(μ,τ²) vs H0: θ=0。log 尺度。 */
export function logBF({ theta_hat, se, mu, tau }) {
  if (!(se > 0) || !(tau > 0)) throw new ResidualError('variance_not_positive');
  const v = se * se;
  const t2 = tau * tau;
  return 0.5 * Math.log(v / (v + t2))
    - 0.5 * Math.pow(theta_hat - mu, 2) / (v + t2)
    + 0.5 * Math.pow(theta_hat / se, 2);
}
