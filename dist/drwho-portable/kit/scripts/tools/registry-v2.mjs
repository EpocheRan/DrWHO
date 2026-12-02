#!/usr/bin/env node
/** Registry v2 helpers. The legacy tools[] array remains the compatibility surface. */
import fs from 'node:fs';
import path from 'node:path';
import { hashBytes, readJsonArtifact } from '../core/workspace.mjs';

export function loadRegistry(engineRoot) {
  return readJsonArtifact(engineRoot, 'tools/registry.json');
}

export function loadEntries(engineRoot) {
  const registry = loadRegistry(engineRoot);
  return Array.isArray(registry.entries) ? registry.entries : [];
}

export function findEntry(engineRoot, toolId, version = null) {
  const entries = loadEntries(engineRoot).filter((e) => e.tool_id === toolId);
  if (!version) return entries.length === 1 ? entries[0] : null;
  return entries.find((e) => String(e.version) === String(version)) || null;
}

export function entryMatchesCard(engineRoot, entry) {
  if (!entry || typeof entry.card !== 'string') return false;
  const abs = path.join(engineRoot, entry.card);
  if (!fs.existsSync(abs)) return false;
  return hashBytes(fs.readFileSync(abs)) === entry.card_sha256;
}

export function validateToolBinding(engineRoot, binding) {
  const problems = [];
  if (!binding || typeof binding !== 'object') return ['binding is not an object'];
  for (const field of ['role', 'tool_id', 'tool_version', 'card_sha256', 'artifact_sha256', 'registry_epoch', 'result_schema', 'result_mode']) {
    if (binding[field] === undefined || binding[field] === null || binding[field] === '') problems.push(`missing ${field}`);
  }
  if (problems.length) return problems;
  if (!['extraction', 'inference', 'verification'].includes(binding.role)) problems.push(`invalid role ${binding.role}`);
  const entry = findEntry(engineRoot, binding.tool_id, binding.tool_version);
  if (!entry) {
    problems.push(`no registry entry for ${binding.tool_id}@${binding.tool_version}`);
    return problems;
  }
  if (entry.card_sha256 !== binding.card_sha256) problems.push('binding card_sha256 does not match registry entry');
  if (entry.artifact_sha256 !== binding.artifact_sha256) problems.push('binding artifact_sha256 does not match registry entry');
  if (String(entry.registry_epoch) !== String(binding.registry_epoch)) problems.push('binding registry_epoch does not match registry entry');
  if (!entryMatchesCard(engineRoot, entry)) problems.push(`card hash pinned by registry entry no longer matches ${entry.card}`);
  return problems;
}
