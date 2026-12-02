#!/usr/bin/env node
/** idiographic_case lens handlers（PR-08B）。纯函数，只读已落盘工件。 */
export const CASE_HANDLERS = {
  'case.barnum_permutation': {
    version: 1,
    params: {
      min_permutations: { type: 'integer', minimum: 99 },
      alpha: { type: 'number', minimum: 0, maximum: 1 },
    },
    run({ passport, result, params }) {
      const findings = [];
      const perm = result && result.permutation;
      if (!perm) {
        findings.push({ code: 'case_permutation_missing', message: 'case-specificity needs a permutation test block {observed, permuted_scores[], alpha}' });
        return findings;
      }
      const observed = Number(perm.observed);
      const scores = Array.isArray(perm.permuted_scores) ? perm.permuted_scores.map(Number) : null;
      const minN = Number(params?.min_permutations ?? 999);
      const alpha = Number(params?.alpha ?? 0.05);
      if (!Number.isFinite(observed) || !scores || scores.length < minN) {
        findings.push({ code: 'case_permutation_underpowered', message: `permutation test needs observed score and >= ${minN} permuted scores` });
        return findings;
      }
      const hits = scores.filter((s) => s >= observed).length;
      const empirical = (1 + hits) / (scores.length + 1);
      if (typeof perm.p_value === 'number' && Math.abs(perm.p_value - empirical) > 1e-9) {
        findings.push({ code: 'case_permutation_p_mismatch', message: `permutation p declared ${perm.p_value}, recomputed ${empirical}` });
      }
      if (empirical > alpha) {
        findings.push({ code: 'case_barnum_not_rejected', message: `empirical permutation p ${empirical.toFixed(4)} > alpha ${alpha} — the mechanism may fit a generic profile (Barnum)` });
      }
      return findings;
    },
  },
  'case.anti_barnum_profile': {
    version: 1,
    params: { min_anchors: { type: 'integer', minimum: 1 } },
    run({ passport, params }) {
      const findings = [];
      const minAnchors = Number(params?.min_anchors ?? 3);
      const anchors = Array.isArray(passport.specificity_anchors) ? passport.specificity_anchors : [];
      if (anchors.length < minAnchors) {
        findings.push({ code: 'case_specificity_anchors_missing', message: `need >= ${minAnchors} specificity anchors (got ${anchors.length})` });
      }
      if (!passport.negative_profile_ref) {
        findings.push({ code: 'case_negative_profile_missing', message: 'case evidence must name a negative_profile_ref (a counterfactual profile the mechanism should NOT fit)' });
      }
      return findings;
    },
  },
};
