#!/usr/bin/env node
/**
 * v8 惊奇触发器（triggers.mjs）。
 *
 * 五类触发器（蓝图 §01⑤ / §04；**不做 Bonferroni**：多指标不抬高门槛）：
 *   residual_z               残差张量里 |z| >= surprise_z_threshold（默认 1.96）
 *   within_between_divergence 组内显著变化但组间差落在 ROPE 内
 *   same_table_divergence     同一张表里相关终点方向劈叉
 *   cross_lineage_conflict    跨血统/观察-干预幅度冲突（来自 CR-*）
 *   gadfly_unmined            牛虻指出的未挖模块/漏检
 *
 * 触发器只生产 L2 追问候选；永远不改动已确证的 L3 结论。纯函数。
 */

export const SURPRISE_TRIGGERS = Object.freeze([
  'residual_z',
  'within_between_divergence',
  'same_table_divergence',
  'cross_lineage_conflict',
  'gadfly_unmined',
]);

export const DEFAULT_SURPRISE_PARAMS = Object.freeze({
  z_threshold: 1.96,
  max_new_contrasts_per_round: 8,
  max_surprise_rounds: 2,
});

function num(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function dedupeByKey(items) {
  const seen = new Map();
  for (const item of items) {
    const key = item.contrast_id || item.crack_ref || item.gadfly_ref || item.id || JSON.stringify(item);
    if (!seen.has(key)) seen.set(key, item);
  }
  return [...seen.values()];
}

/**
 * @param {object} args
 * @param {Array<object>} [args.residuals]
 * @param {Array<object>} [args.contrasts]
 * @param {Array<string>} [args.crackRefs]
 * @param {Array<object>} [args.gadflyFindings]
 * @param {number} [args.zThreshold]
 * @returns {Array<{trigger:string, contrast_id?:string, crack_ref?:string, z_residual?:number, reason:string}>}
 */
export function deriveSurpriseTriggers({
  residuals = [], contrasts = [], crackRefs = [], cracks, gadflyFindings = [], zThreshold = 1.96,
} = {}) {
  const out = [];
  for (const residual of Array.isArray(residuals) ? residuals : []) {
    if (!residual) continue;
    if (num(residual.z_residual) && Math.abs(residual.z_residual) >= zThreshold) {
      out.push({
        trigger: 'residual_z',
        contrast_id: residual.contrast_id || null,
        hypothesis_id: residual.hypothesis_id || null,
        z_residual: residual.z_residual,
        reason: `|z|=${Math.abs(residual.z_residual).toFixed(2)} >= ${zThreshold}`,
      });
    }
  }
  for (const contrast of Array.isArray(contrasts) ? contrasts : []) {
    if (!contrast) continue;
    if (contrast.within_arm_signal === true && contrast.between_arm_null === true) {
      out.push({
        trigger: 'within_between_divergence',
        contrast_id: contrast.contrast_id || null,
        reason: 'within-arm change is significant while the between-arm contrast sits inside the ROPE',
      });
    }
    if (contrast.same_table_discordance === true) {
      out.push({
        trigger: 'same_table_divergence',
        contrast_id: contrast.contrast_id || null,
        reason: 'two endpoints in the same table move in opposite directions',
      });
    }
  }
  const cracksIn = Array.isArray(cracks) ? cracks : crackRefs;
  for (const crack of Array.isArray(cracksIn) ? cracksIn : []) {
    const ref = typeof crack === 'string' ? crack : (crack && (crack.crack_ref || crack.crack_id));
    if (!ref) continue;
    out.push({ trigger: 'cross_lineage_conflict', crack_ref: ref, reason: 'open crack across independent lineages' });
  }
  for (const finding of Array.isArray(gadflyFindings) ? gadflyFindings : []) {
    if (!finding) continue;
    out.push({
      trigger: 'gadfly_unmined',
      gadfly_ref: finding.id || finding.kill_id || null,
      contrast_id: finding.contrast_id || null,
      reason: String(finding.finding || finding.reason || 'Gadfly flagged an unmined source module'),
    });
  }
  return dedupeByKey(out);
}

/** 触发器 → L2 追问候选（永不提升 tier）。 */
export function triggersToCandidates(triggers, { maxNew = 8 } = {}) {
  const list = Array.isArray(triggers) ? triggers : [];
  return list.slice(0, maxNew).map((trigger, index) => ({
    candidate_id: `SQ-${String(index + 1).padStart(4, '0')}`,
    tier: 'L2',
    status: 'post_freeze_exploratory',
    trigger: trigger.trigger,
    contrast_id: trigger.contrast_id || null,
    crack_ref: trigger.crack_ref || null,
    followup_required: true,
    reason: trigger.reason,
  }));
}
