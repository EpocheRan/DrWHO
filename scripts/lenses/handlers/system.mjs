#!/usr/bin/env node
/** mechanistic_system lens handlers（PR-08B）。纯函数，只读已落盘工件。 */
export const SYSTEM_HANDLERS = {
  'system.ablation_delta': {
    version: 1,
    params: { min_relative_ablation: { type: 'number', minimum: 0 } },
    run({ passport, result, params }) {
      const findings = [];
      if (!result || typeof result !== 'object') return findings;
      const inter = result.intervention;
      const ablation = result.ablation_off;
      if (!inter || !ablation) {
        findings.push({ code: 'system_ablation_missing', message: 'mechanistic results need both intervention and ablation_off (do(X)=off) arms' });
        return findings;
      }
      if (typeof inter.label !== 'string' || typeof ablation.label !== 'string') {
        findings.push({ code: 'system_ablation_label_missing', message: 'both arms need labels' });
      }
      const invariants = (arm) => JSON.stringify(arm && arm.controlled_invariants || {});
      if (invariants(inter) !== invariants(ablation)) {
        findings.push({ code: 'system_controlled_invariants_mismatch', message: 'intervention and ablation arms do not share the same controlled invariants' });
      }
      const delta = Number(inter.value) - Number(ablation.value);
      if (!Number.isFinite(delta)) {
        findings.push({ code: 'system_ablation_delta_invalid', message: 'intervention/ablation values must be finite numbers' });
        return findings;
      }
      const rel = Math.abs(ablation.value) > 1e-12 ? Math.abs(delta / ablation.value) : (Math.abs(delta) > 0 ? Infinity : 0);
      const minRel = Number(params?.min_relative_ablation ?? 0);
      if (rel < minRel) {
        findings.push({ code: 'system_ablation_effect_below_floor', message: `relative ablation delta ${rel} < ${minRel}` });
      }
      if (typeof passport.ablation_baseline === 'string' && passport.ablation_baseline !== ablation.label) {
        findings.push({ code: 'system_ablation_baseline_mismatch', message: `passport.ablation_baseline "${passport.ablation_baseline}" != result ablation label "${ablation.label}"` });
      }
      return findings;
    },
  },
  'system.budget_fairness': {
    version: 1,
    params: { tolerance: { type: 'number', minimum: 0 } },
    run({ result, params }) {
      const findings = [];
      const budget = result && result.budget;
      if (!budget) {
        findings.push({ code: 'system_budget_missing', message: 'mechanistic comparison must declare budget {total, content, template_overhead}' });
        return findings;
      }
      const tolerance = Number(params?.tolerance ?? 1e-6);
      const total = Number(budget.total);
      const content = Number(budget.content);
      const overhead = Number(budget.template_overhead);
      if (![total, content, overhead].every(Number.isFinite)) {
        findings.push({ code: 'system_budget_not_finite', message: 'budget fields must be finite numbers' });
        return findings;
      }
      if (Math.abs(total - content - overhead) > tolerance) {
        findings.push({ code: 'system_budget_unaccounted', message: `budget total ${total} != content ${content} + template_overhead ${overhead} (tolerance ${tolerance})` });
      }
      const armOverheads = Array.isArray(budget.arm_overheads) ? budget.arm_overheads : null;
      if (armOverheads && new Set(armOverheads.map((x) => Number(x))).size > 1) {
        findings.push({ code: 'system_budget_unfair', message: `template_overhead differs across arms (${armOverheads.join(', ')}) — an unfair comparison` });
      }
      return findings;
    },
  },
};
