#!/usr/bin/env node
/** v7 DIGR 因子（PR-09B）。实施方案 §3.6。纯函数。 */
import { sePrior, powerAtTarget, powerBinary } from './mde.mjs';

/** 草稿符号分布 → 归一化香农熵（log3）。仅 observed 类别参与；三类别齐全时最大 1。 */
export function normalizedEntropy(signs) {
  const list = Array.isArray(signs) ? signs : [];
  if (list.length === 0) return 0;
  const counts = new Map();
  for (const s of list) {
    if (!['+', '-', '0'].includes(String(s))) throw new Error(`invalid draft sign ${s}`);
    counts.set(String(s), (counts.get(String(s)) || 0) + 1);
  }
  let h = 0;
  for (const n of counts.values()) {
    const p = n / list.length;
    h -= p * (Math.log(p) / Math.log(3));
  }
  return h;
}

/** 一个候选问题的先验功效；power_inputs 必须可回查 recon v3。 */
export function powerForCandidate(candidate, reconRecord) {
  const powerInputs = candidate && candidate.power_inputs;
  if (!powerInputs || typeof powerInputs !== 'object') throw new Error('power_inputs_missing');
  const reg = candidate.regime_power || powerInputs;
  const metric = powerInputs.metric_kind || reg.metric_kind || 'continuous_mean';
  const header = powerInputs.endpoint_header;
  const denom = reconRecord && Array.isArray(reconRecord.denom_by_outcome)
    ? reconRecord.denom_by_outcome.find((d) => d && d.endpoint_header === header) : null;
  if (!denom) throw new Error(`denom_missing:${header}`);
  const input = {
    metric_kind: metric,
    n1: denom.n_exposed,
    n2: denom.n_comparator,
    sigma_prior: powerInputs.sigma_prior,
    p0: powerInputs.p0,
  };
  const se = sePrior(input);
  const theta = Math.abs(powerInputs.theta_target);
  if (!(theta > 0)) throw new Error('theta_target_missing');
  const power = metric === 'binary_event_rate'
    ? powerBinary({ p0: input.p0, theta_target: theta, n1: input.n1, n2: input.n2 })
    : powerAtTarget({ theta_target: theta, se });
  return { power, se, mde80: se * (1.959963984540054 + 0.8416212335729143) };
}

export function isOpenCrack(crackDocs, ref) {
  return (Array.isArray(crackDocs) ? crackDocs : []).some((c) => c && c.doc && c.doc.crack_id === ref && c.doc.status === 'open');
}

/** SP 中以 cell_id 引用、且 high_value 未 verified 的格子数（Leverage 的图结构计数）。 */
export function countUnattackedHighValue(spaceEntry, targetCells) {
  if (!spaceEntry || !Array.isArray(spaceEntry.doc && spaceEntry.doc.cells)) return 0;
  const ids = new Set(Array.isArray(targetCells) ? targetCells.map(String) : []);
  return spaceEntry.doc.cells.filter((c) => c && ids.has(String(c.cell_id)) && c.high_value === true && c.status !== 'verified').length;
}
