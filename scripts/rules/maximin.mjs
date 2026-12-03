#!/usr/bin/env node
/**
 * v7 Maximin 正交闸门（PR-10A，compiler/historian/judge 共用）。
 * 唯一权威：plans/v7-epistemic-convergence-implementation.md §3.3。
 */

export const DEFAULT_DELTA = Object.freeze({
  opposite_direction: 1.0,
  direction_vs_null: 0.7,
  non_monotone_vs_direction: 0.5,
  non_monotone_vs_null: 0.3,
});

export class MaximinError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'MaximinError';
    this.code = code;
  }
}

const DIRECTIONAL = new Set(['exposed_gt_comparator', 'exposed_lt_comparator']);
const NULLISH = new Set(['indistinguishable']);

export function deltaFor(a, b, deltaTable = DEFAULT_DELTA) {
  if (a === b) return 0;
  if (DIRECTIONAL.has(a) && DIRECTIONAL.has(b)) return deltaTable.opposite_direction;
  if ((DIRECTIONAL.has(a) && NULLISH.has(b)) || (NULLISH.has(a) && DIRECTIONAL.has(b))) return deltaTable.direction_vs_null;
  if ((a === 'non_monotone' && DIRECTIONAL.has(b)) || (b === 'non_monotone' && DIRECTIONAL.has(a))) return deltaTable.non_monotone_vs_direction;
  if ((a === 'non_monotone' && NULLISH.has(b)) || (b === 'non_monotone' && NULLISH.has(a))) return deltaTable.non_monotone_vs_null;
  return 0;
}

function numericDelta(muA, muB, se) {
  if (typeof muA !== 'number' || typeof muB !== 'number' || !(se > 0)) return 0;
  // 正态近似：该格把两者分开的概率（简化：Φ(|Δμ|/SE − zα)，用 z 表避免引入依赖）
  const z = Math.abs(muA - muB) / se - 1.959963984540054;
  // 只用 logistic 近似 Φ 的单调形状即可（数值比较用，不签证据）
  return 1 / (1 + Math.exp(-1.702 * z));
}

/**
 * @param {object} args
 * @param {{rows:Array<{hypothesis_id:string, cell_orders:string[]}>, regimes:Array<{regime_id:string,reachability:string}>}} args.matrix
 * @param {Array<{hypothesis_id:string, matrix_predictions?:Array<{regime_id:string, expected_order:string, predicted_center?:number}>, predicted_center?:number}>} args.hypotheses
 * @param {Array<{regime_id:string, w_r:number}>|Map<string,number>} args.powerWeights
 * @param {object} args.policyParams
 */
export function computeMaximin({ matrix, hypotheses, powerWeights, policyParams }) {
  const params = policyParams || {};
  const deltaTable = { ...DEFAULT_DELTA, ...(params.delta || {}) };
  const minPairDistance = typeof params.min_pair_distance === 'number' ? params.min_pair_distance : 0.70;
  const separatorWeight = typeof params.separator_min_weight === 'number' ? params.separator_min_weight : 0.80;
  const separatorDelta = typeof params.separator_min_delta === 'number' ? params.separator_min_delta : 0.70;
  const eps = typeof params.epsilon === 'number' ? params.epsilon : 1e-9;
  const regimes = Array.isArray(matrix?.regimes) ? matrix.regimes : [];
  const rows = Array.isArray(matrix?.rows) ? matrix.rows : [];
  const weightMap = powerWeights instanceof Map
    ? new Map([...powerWeights.entries()].map(([id, value]) => [id, typeof value === 'number'
      ? { w: Number(value), se: undefined }
      : { w: Number(value && value.w_r), se: Number(value && value.se_prior) }]))
    : new Map((Array.isArray(powerWeights) ? powerWeights : []).map((x) => [x.regime_id, {
      w: Number(x.w_r), se: Number(x.se_prior),
    }]));
  const reachable = regimes
    .map((r, i) => {
      const meta = weightMap.get(r.regime_id) || { w: 0, se: undefined };
      return { ...r, index: i, w: meta.w, se_prior: meta.se };
    })
    .filter((r) => r.reachability === 'exists_now' && r.w > 0);

  const hById = new Map((Array.isArray(hypotheses) ? hypotheses : []).map((h) => [h.hypothesis_id, h]));
  const orders = new Map();
  for (const row of rows) {
    const h = hById.get(row.hypothesis_id);
    const byRegime = new Map((Array.isArray(h?.matrix_predictions) ? h.matrix_predictions : [])
      .map((p) => [String(p.regime_id), p]));
    orders.set(row.hypothesis_id, (row.cell_orders || []).map((cell, i) => {
      const rid = String(regimes[i] && regimes[i].regime_id);
      const mp = byRegime.get(rid);
      return { cell: String(cell), order: String(cell), center: mp && typeof mp.predicted_center === 'number' ? mp.predicted_center : undefined };
    }));
  }

  const pairs = [];
  let noPoweredCell = true;
  let conjunctiveOk = true;
  let missingSeCells = 0;
  const pureNullIds = new Set(rows.filter((row) => {
    const h = hById.get(row.hypothesis_id);
    return h && h.role_in_set === 'null_or_artifact'
      && (row.cell_orders || []).every((c) => c === 'indistinguishable');
  }).map((row) => row.hypothesis_id));
  const gatedDistances = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = orders.get(rows[i].hypothesis_id) || [];
      const b = orders.get(rows[j].hypothesis_id) || [];
      let num = 0;
      let den = 0;
      let separator = false;
      let hasPowerOk = false;
      for (const r of reachable) {
        const ca = a[r.index];
        const cb = b[r.index];
        if (!ca || !cb) continue;
        let d = deltaFor(ca.order, cb.order, deltaTable);
        if (ca.center !== undefined && cb.center !== undefined) {
          // 不再用 `r.se || 1` 伪造尺度：SE 必须来自 power mask；缺失时只保留符号距离。
          if (!(Number(r.se_prior) > 0)) missingSeCells++;
          else d = Math.max(d, numericDelta(ca.center, cb.center, r.se_prior));
        }
        if (r.w >= 0.80) hasPowerOk = true;
        num += r.w * d;
        den += r.w;
        if (r.w >= separatorWeight && d >= separatorDelta) separator = true;
      }
      const distance = den > 0 ? num / den : 0;
      const nullBaselinePair = pureNullIds.has(rows[i].hypothesis_id) || pureNullIds.has(rows[j].hypothesis_id);
      // 一条全零 null_or_artifact 是基准线而非“竞争者”。允许它不被全局
      // min_pair_distance 惩罚，但必须仍有至少一个高功效分水岭格，否则一律拒签。
      if (!nullBaselinePair) {
        gatedDistances.push(distance);
        if (distance + eps < minPairDistance) conjunctiveOk = false;
      }
      if (!separator) conjunctiveOk = false;
      if (hasPowerOk) noPoweredCell = false;
      pairs.push({
        a: rows[i].hypothesis_id, b: rows[j].hypothesis_id,
        distance, separator, null_baseline_pair: nullBaselinePair, minPairDistance,
      });
    }
  }
  if (pureNullIds.size > 1) conjunctiveOk = false;
  const minDistance = gatedDistances.length ? Math.min(...gatedDistances) : (pureNullIds.size > 0 ? 1 : 0);
  const strawman = rows.every((row) => (row.cell_orders || []).every((c) => c === 'indistinguishable'));
  return {
    schema: 'drwho.maximin.v1',
    pairs,
    min_pair_distance: minDistance,
    conjunctive_ok: conjunctiveOk,
    no_powered_cell: noPoweredCell,
    strawman,
    pure_null_baseline_count: pureNullIds.size,
    missing_se_cells: missingSeCells,
    delta_table: deltaTable,
    thresholds: { min_pair_distance: minPairDistance, separator_min_weight: separatorWeight, separator_min_delta: separatorDelta },
  };
}
