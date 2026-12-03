#!/usr/bin/env node
/**
 * v7.0.1 目标效应（MCID）来源闸门。
 *
 * 设计缺陷：允许作者先看样本量、再随意抬高 target_effect 直到 power_ok，
 * 会把“测不出”改写成“目标很小/很大”的假功效。这里要求 target_effect
 * 必须绑定一个可审计的来源，且 prior_scale_multiple 不得超过策略上限。
 */

export const BASIS_KINDS = Object.freeze([
  'protocol_margin',
  'published_mcid',
  'prior_scale_multiple',
  'expert_elicitation',
]);

export function validateTargetEffectBasis({ regime, requireBasis = false, maxSdMultiple = 2.0 } = {}) {
  const errors = [];
  if (!regime || !regime.target_effect) {
    errors.push({ code: 'target_effect_missing', message: 'target_effect required' });
    return errors;
  }
  const target = regime.target_effect;
  if (!requireBasis) return errors;
  const basis = target.basis;
  if (!basis || typeof basis !== 'object') {
    errors.push({
      code: 'target_effect_basis_missing',
      message: 'target_effect.basis is required for full-v70: anchor the MCID to a protocol margin, published MCID, prior scale multiple or elicitation',
    });
    return errors;
  }
  if (!BASIS_KINDS.includes(basis.kind)) {
    errors.push({ code: 'target_effect_basis_kind_invalid', message: `unknown target_effect.basis.kind "${basis.kind}"` });
  }
  if (typeof basis.source_ref !== 'string' || basis.source_ref.length < 3) {
    errors.push({ code: 'target_effect_basis_source_missing', message: 'target_effect.basis.source_ref must identify the source/registry/protocol' });
  }
  if (typeof basis.rationale !== 'string' || basis.rationale.length < 20) {
    errors.push({ code: 'target_effect_basis_rationale_missing', message: 'target_effect.basis.rationale must explain why this MCID is clinically credible' });
  }
  if (typeof basis.value !== 'number' || !Number.isFinite(basis.value) || Math.abs(basis.value) <= 0) {
    errors.push({ code: 'target_effect_basis_value_missing', message: 'target_effect.basis.value must be a non-zero number' });
  } else if (Math.abs(Math.abs(basis.value) - Math.abs(target.value)) > 1e-9) {
    errors.push({ code: 'target_effect_basis_value_mismatch', message: `basis.value ${basis.value} != target_effect.value ${target.value}` });
  }
  if (basis.unit !== target.unit) {
    errors.push({ code: 'target_effect_basis_unit_mismatch', message: `basis.unit ${basis.unit} != target_effect.unit ${target.unit}` });
  }
  if (basis.kind === 'prior_scale_multiple') {
    const sigma = regime.power_inputs && regime.power_inputs.sigma_prior;
    if (!(Number(sigma) > 0)) {
      errors.push({ code: 'target_effect_basis_sigma_missing', message: 'prior_scale_multiple requires power_inputs.sigma_prior > 0' });
    } else if (!(Number(basis.multiple) > 0)) {
      errors.push({ code: 'target_effect_basis_multiple_missing', message: 'prior_scale_multiple requires basis.multiple > 0' });
    } else {
      const cap = Math.min(Number(basis.multiple), Number(maxSdMultiple) > 0 ? Number(maxSdMultiple) : 2.0);
      if (Math.abs(target.value) > cap * sigma + 1e-12) {
        errors.push({
          code: 'target_effect_basis_implausible',
          message: `|target_effect| ${Math.abs(target.value)} exceeds ${cap} × sigma_prior ${sigma}; do not inflate the MCID to buy power`,
        });
      }
    }
  }
  return errors;
}
