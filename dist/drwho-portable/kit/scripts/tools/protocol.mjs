#!/usr/bin/env node
/** Tool result protocol: explicit v2 first, legacy adapter second, fail closed. */
import { detectLegacyResultMode } from '../rules/legacy/tool-results.mjs';

export const MODE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)?$/;

export function detectResultProtocol(result) {
  if (!result || typeof result !== 'object') return { mode: null, protocol: 'invalid', legacy: false, error: 'result_not_object' };
  if (result.protocol_version !== undefined) {
    if (Number(result.protocol_version) !== 2) {
      return { mode: null, protocol: `unsupported:${result.protocol_version}`, legacy: false, error: 'unsupported_result_protocol' };
    }
    if (typeof result.result_mode !== 'string' || !MODE_PATTERN.test(result.result_mode)) {
      return { mode: null, protocol: 'v2', legacy: false, error: 'invalid_result_mode' };
    }
    return { mode: result.result_mode, protocol: 'v2', legacy: false, error: null, schema: result.result_schema };
  }
  const legacyMode = detectLegacyResultMode(result);
  return { mode: legacyMode, protocol: 'legacy-v1', legacy: true, error: legacyMode ? null : 'unknown_legacy_result_mode' };
}

export function validateV2Envelope(result, expected = {}) {
  const problems = [];
  if (!result || Number(result.protocol_version) !== 2) problems.push('protocol_version must be 2');
  for (const field of ['tool_id', 'tool_version', 'result_schema', 'result_mode']) {
    if (typeof result?.[field] !== 'string' || !result[field]) problems.push(`missing ${field}`);
  }
  if (expected.tool_id && result.tool_id !== expected.tool_id) problems.push(`tool_id ${result.tool_id} != passport ${expected.tool_id}`);
  if (expected.result_mode && result.result_mode !== expected.result_mode) problems.push(`result_mode ${result.result_mode} != expected ${expected.result_mode}`);
  if (result?.adapter_version !== undefined) {
    if (result.emitted_by !== 'legacy-result-adapter') problems.push('adapter_version requires emitted_by=legacy-result-adapter');
    if (typeof result.source_result_sha256 !== 'string') problems.push('legacy adapter result must bind source_result_sha256');
  }
  return problems;
}
