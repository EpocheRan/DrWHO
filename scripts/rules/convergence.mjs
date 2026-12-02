#!/usr/bin/env node
/** v7 ECS（启发式解释压缩分）与代际收敛检查（PR-10B）。实施方案 §3.5。纯函数。 */

export function ecsForHypothesis({ hypothesis, inference, policyParams = {} }) {
  const evidence = (inference && inference.hypothesis_evidence && inference.hypothesis_evidence[hypothesis.hypothesis_id]) || {};
  const corroborated = Array.isArray(evidence.corroborated) ? evidence.corroborated : [];
  const datasets = [...new Set(corroborated.map((c) => c.dataset_id))].sort();
  const clusters = Math.min(2, datasets.length);
  const meanWeight = corroborated.length
    ? corroborated.reduce((s, c) => s + Number(c.info_weight || 0), 0) / corroborated.length
    : 0;
  const gain = meanWeight * (1 + (policyParams.cross_dataset_bonus ?? 0.5) * Math.max(0, clusters - 1));
  const partitions = hypothesis.boundary_and_modulator && Array.isArray(hypothesis.boundary_and_modulator.boundary_partitions)
    ? hypothesis.boundary_and_modulator.boundary_partitions.length : 0;
  const modulators = Array.isArray(hypothesis.latent_modulators) ? hypothesis.latent_modulators.length : 0;
  const rules = Array.isArray(hypothesis.falsifier_specs) ? hypothesis.falsifier_specs.length : 0;
  const complexity = 1.0 + 0.5 * modulators + (policyParams.lambda_partitions ?? 1.2) * partitions + (policyParams.lambda_rules ?? 0.2) * rules;
  return {
    empirical_gain: gain,
    model_complexity: complexity,
    ecs: gain / complexity,
    dataset_clusters: clusters,
    corroborated_count: corroborated.length,
  };
}

/**
 * 只有同一工作区内、且 child 已有 IN v2（结算/红队阶段）时评估。
 * 返回 {ecs: Map, progressive: [], degenerating: [], warnings: []}。
 */
export function checkFamilyConvergence({ hypothesisIndex, inferenceByCampaign = new Map(), policyParams = {} }) {
  const ecs = new Map();
  for (const [id, entry] of hypothesisIndex.entries()) {
    const doc = entry.doc;
    const inf = doc.campaign_id ? inferenceByCampaign.get(doc.campaign_id) : null;
    ecs.set(id, ecsForHypothesis({ hypothesis: doc, inference: inf, policyParams }));
  }
  const progressive = [];
  const degenerating = [];
  const warnings = [];
  const dropRatio = policyParams.ecs_drop_ratio ?? 0.20;
  for (const [id, entry] of hypothesisIndex.entries()) {
    const child = entry.doc;
    if (!child.supersedes) continue;
    const parent = hypothesisIndex.get(child.supersedes);
    if (!parent) continue;
    if (child.supersedes !== parent.doc.hypothesis_id) continue;
    const parentEcs = ecs.get(parent.doc.hypothesis_id).ecs;
    const childEcs = ecs.get(id).ecs;
    if (childEcs > parentEcs) {
      const synthesis = child.role_in_set === 'synthesis' || (Array.isArray(child.crack_refs) && child.crack_refs.length >= 2);
      if (synthesis) progressive.push({ id, parent: parent.doc.hypothesis_id, parentEcs, childEcs });
    }
    if (parentEcs > 0 && childEcs > 0 && childEcs < (1 - dropRatio) * parentEcs) {
      warnings.push({ id, parent: parent.doc.hypothesis_id, parentEcs, childEcs, reason: 'ecs_drop_over_20pct' });
    }
    // 连续两代 boundary_split 且两代 ECS>0 单调下降 → 退化
    const grand = parent.doc.supersedes ? hypothesisIndex.get(parent.doc.supersedes) : null;
    if (grand && child.mutation_type === 'boundary_split' && parent.doc.mutation_type === 'boundary_split') {
      const grandEcs = ecs.get(grand.doc.hypothesis_id).ecs;
      const grandParentEcs = grand.doc.supersedes && hypothesisIndex.get(grand.doc.supersedes)
        ? ecs.get(grand.doc.supersedes).ecs : grandEcs;
      if (grandEcs > 0 && parentEcs > 0 && childEcs > 0 && childEcs < parentEcs && parentEcs < grandEcs) {
        degenerating.push({ id, chain: [grand.doc.hypothesis_id, parent.doc.hypothesis_id, id] });
      }
    }
  }
  return { ecs, progressive, degenerating, warnings };
}
