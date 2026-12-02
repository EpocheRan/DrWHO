#!/usr/bin/env node
/** Trusted lens handler registry. Only engine-shipped handlers can be selected. */
import { CLINICAL_HANDLERS } from './handlers/clinical.mjs';
import { MACRO_HANDLERS } from './handlers/macro.mjs';
import { SYSTEM_HANDLERS } from './handlers/system.mjs';
import { CASE_HANDLERS } from './handlers/case.mjs';

export const HANDLERS = new Map(Object.entries({
  ...CLINICAL_HANDLERS,
  ...MACRO_HANDLERS,
  ...SYSTEM_HANDLERS,
  ...CASE_HANDLERS,
}));

export function validateLensRulePack(lens, where, errors) {
  const pack = Array.isArray(lens.rule_pack) ? lens.rule_pack : [];
  for (const rule of pack) {
    if (!rule || typeof rule.id !== 'string') {
      errors.push(`${where}: rule_pack entries need an id`);
      continue;
    }
    const handler = HANDLERS.get(rule.id);
    if (!handler) {
      errors.push(`${where}: unknown lens handler "${rule.id}" (fail-closed)`);
      continue;
    }
    if (Number(rule.version) !== handler.version) {
      errors.push(`${where}: lens handler ${rule.id} version ${rule.version} != engine handler version ${handler.version}`);
    }
    for (const key of Object.keys(rule.params || {})) {
      if (!handler.params[key]) errors.push(`${where}: handler ${rule.id} rejects unknown param "${key}"`);
    }
    for (const [key, schema] of Object.entries(handler.params)) {
      const value = rule.params ? rule.params[key] : undefined;
      if (value === undefined) continue;
      if (schema.type === 'integer' && !Number.isInteger(value)) errors.push(`${where}: handler ${rule.id}.${key} must be an integer`);
      if (schema.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) errors.push(`${where}: handler ${rule.id}.${key} must be a finite number`);
      if (schema.type === 'array' && !Array.isArray(value)) errors.push(`${where}: handler ${rule.id}.${key} must be an array`);
      if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(`${where}: handler ${rule.id}.${key} below minimum ${schema.minimum}`);
      if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(`${where}: handler ${rule.id}.${key} above maximum ${schema.maximum}`);
    }
  }
  for (const rule of pack) {
    if (rule && rule.id === 'clinical.sparse_2x2') {
      const base = lens.evidence_hygiene || {};
      if (rule.params && base.min_arm_n !== undefined && rule.params.min_arm_n !== base.min_arm_n) {
        errors.push(`${where}: sparse_2x2 params disagree with evidence_hygiene (single source required)`);
      }
    }
  }
}

export function handlerFor(ruleId) {
  return HANDLERS.get(ruleId) || null;
}
