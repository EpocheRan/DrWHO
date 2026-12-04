#!/usr/bin/env node
/**
 * v8 惊奇回旋（surprise.mjs）。
 *
 * 只做排序/限量/轮次审计；不做 Bonferroni、不改 L3、不新增 JSON 台账
 * （轮次内嵌在 writing/<campaign>-discovery.json 的 surprise_rounds 里）。
 *
 * 规则：
 *   - 最多 max_surprise_rounds 轮（默认 2）；
 *   - 每轮 new_contrasts <= max_new_contrasts_per_round（默认 8）；
 *   - 每轮必须有新证据（新 source_id 或新 contrast_id），否则必须 close 并落 B-* 或 PR-* 卡片；
 *   - 触发器必须属于五类之一。
 */
import { SURPRISE_TRIGGERS, DEFAULT_SURPRISE_PARAMS, deriveSurpriseTriggers } from './triggers.mjs';

export class SurpriseError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'SurpriseError';
    this.code = code;
  }
}

/**
 * @param {object} args
 * @param {object} [args.inference] IN v3（读 triangulation.surprise_candidates）
 * @param {object} [args.report] discovery report（读 surprise_rounds）
 * @param {object} [args.policyParams] policy.params.discovery
 * @returns {{triggers:Array, rounds:Array, max_rounds:number, max_new_contrasts:number}}
 */
export function detectSurprise({ inference = null, report = null, policyParams = {} } = {}) {
  const discovery = policyParams.discovery || policyParams || {};
  const z = typeof discovery.surprise_z_threshold === 'number' ? discovery.surprise_z_threshold : DEFAULT_SURPRISE_PARAMS.z_threshold;
  const maxNew = typeof discovery.max_new_contrasts_per_round === 'number'
    ? discovery.max_new_contrasts_per_round : DEFAULT_SURPRISE_PARAMS.max_new_contrasts_per_round;
  const maxRounds = typeof discovery.max_surprise_rounds === 'number'
    ? discovery.max_surprise_rounds : DEFAULT_SURPRISE_PARAMS.max_surprise_rounds;
  const candidates = inference && inference.triangulation && Array.isArray(inference.triangulation.surprise_candidates)
    ? inference.triangulation.surprise_candidates
    : [];
  const triggers = candidates
    .filter((candidate) => candidate && SURPRISE_TRIGGERS.includes(String(candidate.trigger)))
    .slice(0, maxNew)
    .map((candidate) => ({
      trigger: String(candidate.trigger),
      contrast_id: candidate.contrast_id || null,
      z_residual: typeof candidate.z_residual === 'number' ? candidate.z_residual : null,
      tier: 'L2',
    }));
  const rounds = report && Array.isArray(report.surprise_rounds) ? report.surprise_rounds : [];
  return { triggers, rounds, max_rounds: maxRounds, max_new_contrasts: maxNew, z_threshold: z };
}

/**
 * 轮次合法性审计（judge 与测试共用）。
 * @returns {string[]} error messages（空数组 = 合法）
 */
export function auditSurpriseRounds(rounds, policyParams = {}) {
  const discovery = policyParams.discovery || policyParams || {};
  const maxRounds = typeof discovery.max_surprise_rounds === 'number'
    ? discovery.max_surprise_rounds : DEFAULT_SURPRISE_PARAMS.max_surprise_rounds;
  const maxNew = typeof discovery.max_new_contrasts_per_round === 'number'
    ? discovery.max_new_contrasts_per_round : DEFAULT_SURPRISE_PARAMS.max_new_contrasts_per_round;
  const errors = [];
  const list = Array.isArray(rounds) ? rounds : [];
  if (list.length > maxRounds) {
    errors.push(`surprise_round_exceeded — ${list.length} rounds declared, the policy allows at most ${maxRounds}`);
  }
  const seenSources = new Set();
  const seenContrasts = new Set();
  list.forEach((round, index) => {
    const where = `surprise_rounds[${index}]`;
    if (!round || typeof round !== 'object') { errors.push(`${where}: invalid round`); return; }
    if (round.round !== index + 1) errors.push(`${where}: round number must be ${index + 1} (got ${round.round})`);
    const triggers = Array.isArray(round.trigger_refs) ? round.trigger_refs : [];
    if (triggers.length === 0) errors.push(`${where}: surprise_round_without_new_evidence — trigger_refs is empty`);
    if (triggers.length > maxNew) errors.push(`${where}: surprise_round_exceeded — ${triggers.length} triggers exceed max_new_contrasts_per_round ${maxNew}`);
    const sources = Array.isArray(round.new_sources) ? round.new_sources : [];
    const contrasts = Array.isArray(round.new_contrasts) ? round.new_contrasts : [];
    if (sources.length === 0 && contrasts.length === 0) {
      errors.push(`${where}: surprise_round_without_new_evidence — every surprise round needs a new source_id or a new contrast_id`);
    }
    let novel = false;
    for (const src of sources) {
      if (seenSources.has(src)) errors.push(`${where}: surprise_round_without_new_evidence — source ${src} was already used in an earlier round`);
      else { seenSources.add(src); novel = true; }
    }
    for (const contrast of contrasts) {
      if (seenContrasts.has(contrast)) errors.push(`${where}: surprise_round_without_new_evidence — contrast ${contrast} was already used in an earlier round`);
      else { seenContrasts.add(contrast); novel = true; }
    }
    if (!novel && (sources.length > 0 || contrasts.length > 0)) {
      errors.push(`${where}: surprise_round_without_new_evidence — round adds no genuinely new source/contrast`);
    }
    if (round.decision !== undefined && !['continue', 'close'].includes(String(round.decision))) {
      errors.push(`${where}: decision must be continue|close`);
    }
    if (index < list.length - 1 && round.decision === 'close') {
      errors.push(`${where}: decision=close but later rounds exist`);
    }
  });
  return errors;
}

export { deriveSurpriseTriggers, SURPRISE_TRIGGERS };
