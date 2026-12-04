#!/usr/bin/env node
/**
 * v8 四阶置信度光谱（confidence-spectrum.mjs）。
 *
 * 认识论定位（不得漂移）：
 *   L3 锚定铁证 = 一手 A/B + 本地重算 + （高功效 或 预注册 holdout）。只有 L3 可 status="verified"。
 *   L2 方向性弱信号 = 一手 A/B 但欠功效/无 holdout/锁后探索。只能 directional_signal / post_freeze_exploratory。
 *   L1 结构线索 = 二手/机制/动物/跨界桥梁。prior <= 0.25。
 *   L0 哲人猜想 = LLM/未溯源/合龙猜想。prior <= 0.10。
 *
 * 合成法则（INV-V8-03）：跨独立 lineage 的弱信号可以合流，但
 *   - 同一 lineage 只取 max(logBF)，绝不累加（防同源回声室）；
 *   - max_composite_tier = L2，永远不得合成 L3；
 *   - independent_lineages >= 2 才可 triangulated。
 *
 * 纯函数，无文件/网络访问。
 */

export const EPISTEMIC_TIERS = Object.freeze(['L3', 'L2', 'L1', 'L0']);

export const DEFAULT_CONFIDENCE_PARAMS = Object.freeze({
  verified_tier: 'L3',
  directional_status: 'directional_signal',
  post_freeze_status: 'post_freeze_exploratory',
  prior_cap: { L1: 0.25, L2_composite: 0.50, L0: 0.10 },
  max_composite_tier: 'L2',
  same_lineage_discount: 0.25,
  power_ok: 0.80,
});

export class SpectrumError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'SpectrumError';
    this.code = code;
  }
}

const PRIMARY_TYPES = new Set(['primary_data', 'primary_text']);
const RELIABILITY_ORDER = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 };

function tierIndex(tier) {
  return EPISTEMIC_TIERS.indexOf(tier);
}

/** 取较低（更弱）的 tier：maxTier 是不可逾越的上限。 */
export function capTier(tier, maxTier) {
  const t = tierIndex(tier);
  const m = tierIndex(maxTier);
  if (t < 0) throw new SpectrumError('invalid_tier', `unknown tier ${tier}`);
  if (m < 0) throw new SpectrumError('invalid_tier', `unknown tier cap ${maxTier}`);
  return t >= m ? maxTier : tier;
}

export function priorCapFor(tier) {
  if (tier === 'L1') return DEFAULT_CONFIDENCE_PARAMS.prior_cap.L1;
  if (tier === 'L2') return DEFAULT_CONFIDENCE_PARAMS.prior_cap.L2_composite;
  if (tier === 'L0') return DEFAULT_CONFIDENCE_PARAMS.prior_cap.L0;
  return null;
}

export function assertPriorCap(tier, prior, params = DEFAULT_CONFIDENCE_PARAMS) {
  const cap = tier === 'L2'
    ? (params.prior_cap && params.prior_cap.L2_composite) ?? 0.50
    : tier === 'L1'
      ? (params.prior_cap && params.prior_cap.L1) ?? 0.25
      : tier === 'L0' ? (params.prior_cap && params.prior_cap.L0) ?? 0.10 : null;
  if (cap === null) return true;
  if (typeof prior !== 'number' || !Number.isFinite(prior)) throw new SpectrumError('prior_missing', `${tier} requires a finite prior`);
  if (prior > cap + 1e-12) throw new SpectrumError('prior_cap_exceeded', `${tier} prior ${prior} exceeds the cap ${cap}`);
  return true;
}

/**
 * 由证据生成机制判定 tier。
 * @returns {{tier:string, reasons:string[]}}
 */
export function classifyEvidenceTier(input = {}, params = DEFAULT_CONFIDENCE_PARAMS) {
  const reasons = [];
  const sourceType = String(input.source_type || '');
  const reliability = String(input.reliability || '');
  const recomputed = input.recomputed_locally === true;
  const powerOk = typeof input.power_at_target === 'number' && input.power_at_target >= params.power_ok;
  const holdout = input.holdout === true && input.pre_registered === true;
  const compositeRefs = Array.isArray(input.composite_refs) ? input.composite_refs : [];
  const observed = input.observational === true;
  const reliabilityRank = RELIABILITY_ORDER[reliability];

  let tier;
  if (sourceType === 'llm_generated') {
    tier = 'L0';
    reasons.push('llm_generated_material_is_never_evidence');
  } else if (sourceType === 'tertiary' || reliabilityRank === undefined || reliabilityRank >= 3) {
    tier = 'L0';
    reasons.push('untraced_or_tertiary_source');
  } else if (sourceType === 'secondary' || reliabilityRank === 2) {
    tier = 'L1';
    reasons.push('secondary_or_mechanism_clue');
  } else if (!PRIMARY_TYPES.has(sourceType)) {
    tier = 'L1';
    reasons.push('non_primary_source_type');
  } else if (!recomputed) {
    tier = 'L2';
    reasons.push('no_local_recompute');
  } else if (powerOk || holdout) {
    tier = 'L3';
    reasons.push(powerOk ? 'power_at_target_ok' : 'pre_registered_holdout');
  } else {
    tier = 'L2';
    reasons.push(observed ? 'observational_no_holdout' : 'underpowered_without_holdout');
  }

  if (compositeRefs.length > 0) {
    const capped = capTier(tier, params.max_composite_tier || 'L2');
    if (capped !== tier) reasons.push('composite_evidence_caps_at_L2');
    tier = capped;
  }
  if (input.shape_tier) tier = capTier(tier, input.shape_tier);
  if (input.prior !== undefined) assertPriorCap(tier, input.prior, params);
  return { tier, reasons };
}

/**
 * 反虚标：tier 与 status 必须一一对应。
 * @param {string} tier
 * @param {string} status
 * @param {{composite_refs?:string[], params?:object}} [options]
 */
export function assertTierStatus(tier, status, options = {}) {
  const params = options.params || DEFAULT_CONFIDENCE_PARAMS;
  if (!EPISTEMIC_TIERS.includes(tier)) throw new SpectrumError('invalid_tier', `unknown tier ${tier}`);
  const composite = Array.isArray(options.composite_refs) && options.composite_refs.length > 0;
  if (tier === 'L3') {
    if (status !== 'verified') throw new SpectrumError('l3_requires_verified', 'L3 evidence must be status="verified"');
    if (composite) throw new SpectrumError('composite_requires_two_lineages', 'composite evidence may never be L3');
    return true;
  }
  if (status === 'verified') throw new SpectrumError('only_l3_may_be_verified', `only L3 may be verified (got ${tier})`);
  if (tier === 'L2') {
    const allowed = [params.directional_status || 'directional_signal', params.post_freeze_status || 'post_freeze_exploratory'];
    if (!allowed.includes(status)) throw new SpectrumError('l2_status_invalid', `L2 status must be ${allowed.join('/')} (got ${status})`);
    return true;
  }
  if (status !== 'hypothesis') throw new SpectrumError('tier_mismatch', `${tier} evidence must stay status="hypothesis" (got ${status})`);
  return true;
}

/* ------------------------------------------------------------------ *
 * 派生血统 + 合成证据
 * ------------------------------------------------------------------ */

function lineageKey(item) {
  return String((item && (item.dataset_id || item.nct_id || item.source_id)) || '').trim();
}

/**
 * 从 dataset_id/nct_id/source_id 派生 lineage。同一 dataset 只能一个 lineage；
 * 不同 source 落在同一 dataset 上只是同一 lineage 的多个切片。
 * @param {Array<{dataset_id?:string, nct_id?:string, source_id?:string, discount?:number}>} items
 * @returns {Array<{lineage_id:string, dataset_ids:string[], source_ids:string[], discount:number}>}
 */
export function deriveLineages(items, params = DEFAULT_CONFIDENCE_PARAMS) {
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const key = lineageKey(item);
    if (!key) throw new SpectrumError('lineage_key_missing', 'every lineage contributor needs dataset_id/nct_id/source_id');
    if (!groups.has(key)) groups.set(key, { datasetIds: new Set(), sourceIds: new Set(), discount: null });
    const group = groups.get(key);
    if (item.dataset_id) group.datasetIds.add(String(item.dataset_id));
    else if (item.nct_id) group.datasetIds.add(String(item.nct_id));
    if (item.source_id) group.sourceIds.add(String(item.source_id));
    if (typeof item.discount === 'number') group.discount = item.discount;
  }
  const discount = (params.prior_cap && params.same_lineage_discount) ?? params.same_lineage_discount ?? 0.25;
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, group], index) => ({
      lineage_id: `LIN-${String(index + 1).padStart(4, '0')}`,
      key,
      dataset_ids: [...group.datasetIds].sort(),
      source_ids: [...group.sourceIds].sort(),
      discount: typeof group.discount === 'number' ? group.discount : discount,
    }));
}

/**
 * 合成证据梯度：score = Σ_g discount(g) * max_{i∈g} logBF_i。
 * @param {Array<{hypothesis_id:string, dataset_id?:string, nct_id?:string, source_id?:string, contrast_id?:string, logBF:number}>} items
 */
export function compositeEvidence(items, policy = {}) {
  const params = { ...DEFAULT_CONFIDENCE_PARAMS, ...(policy.confidence || policy || {}) };
  const byHypothesis = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const hypothesisId = String(item && item.hypothesis_id || '');
    if (!hypothesisId) throw new SpectrumError('hypothesis_id_missing', 'composite evidence needs hypothesis_id');
    if (typeof item.logBF !== 'number' || !Number.isFinite(item.logBF)) {
      throw new SpectrumError('logbf_invalid', `logBF must be finite for ${hypothesisId}`);
    }
    if (!byHypothesis.has(hypothesisId)) byHypothesis.set(hypothesisId, []);
    byHypothesis.get(hypothesisId).push(item);
  }
  const results = [];
  for (const [hypothesisId, list] of [...byHypothesis.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const lineages = deriveLineages(list, params);
    let score = 0;
    const contributors = [];
    for (const lineage of lineages) {
      const members = list.filter((item) => {
        const key = lineageKey(item);
        return lineage.dataset_ids.includes(key) || lineage.source_ids.includes(key) || (item.dataset_id && lineage.dataset_ids.includes(item.dataset_id));
      });
      if (members.length === 0) continue;
      const best = members.reduce((m, item) => (item.logBF > m.logBF ? item : m), members[0]);
      score += lineage.discount * best.logBF;
      for (const member of members) if (member.contrast_id) contributors.push(member.contrast_id);
    }
    const independent = lineages.length;
    const maxTier = independent >= 2 ? (params.max_composite_tier || 'L2') : 'L1';
    results.push({
      hypothesis_id: hypothesisId,
      score,
      max_tier: maxTier,
      independent_lineages: independent,
      triangulated: independent >= 2,
      lineages: lineages.map((l) => ({ lineage_id: l.lineage_id, dataset_ids: l.dataset_ids, source_ids: l.source_ids, discount: l.discount })),
      contributors: [...new Set(contributors)].sort(),
    });
  }
  return results;
}

/** 同源虚增检测：同一 lineage 在 composite 里被当成多个独立贡献者。 */
export function detectSameLineageInflation(declaredLineages) {
  const list = Array.isArray(declaredLineages) ? declaredLineages : [];
  const seen = new Map();
  const problems = [];
  for (const lineage of list) {
    const ids = [...(lineage.dataset_ids || []), ...(lineage.source_ids || [])].map(String);
    for (const id of ids) {
      if (seen.has(id) && seen.get(id) !== lineage.lineage_id) {
        problems.push(`same_lineage_inflation: ${id} is counted under both ${seen.get(id)} and ${lineage.lineage_id}`);
      } else {
        seen.set(id, lineage.lineage_id);
      }
    }
  }
  return problems;
}
