#!/usr/bin/env node
/** Legacy v1 tool-result semantics isolated from the generic protocol layer. */
export const LEGACY_TOOL_MODES = Object.freeze({
  'TOOL-0001': 'binary_2x2',
  'TOOL-0003': 'aggregate_scalar',
  'TOOL-0004': 'continuous_or_curve',
  'TOOL-0002': 'extraction_only',
});

export const LEGACY_SCHEMA_MODES = Object.freeze({
  'drwho.tool0001.result.v1': 'binary_2x2',
  'drwho.tool0003.result.v1': 'aggregate_scalar',
  'drwho.tool0004.result.v1': 'continuous_or_curve',
});

export function detectLegacyResultMode(result) {
  if (!result || typeof result !== 'object') return null;
  if (LEGACY_SCHEMA_MODES[result.schema]) return LEGACY_SCHEMA_MODES[result.schema];
  if (LEGACY_TOOL_MODES[result.tool_id]) return LEGACY_TOOL_MODES[result.tool_id];
  if (result.results && Array.isArray(result.results.studies)) return 'binary_2x2';
  if ('auc_a' in result || 'auc_diff' in result || 'md' in result) return 'continuous_or_curve';
  if ('tauMean' in result || 'results' in result) return 'aggregate_scalar';
  return null;
}
