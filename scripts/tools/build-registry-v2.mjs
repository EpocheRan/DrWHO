#!/usr/bin/env node
/** Build registry v2 epoch 0 from the immutable baseline cards/tools/reports. */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib.mjs';
import { hashBytes } from '../core/workspace.mjs';

const invPath = path.join(ROOT, 'audit', 'protected-files.v1.json');
if (!fs.existsSync(invPath)) throw new Error('missing protected inventory; regenerate it first');
const inv = JSON.parse(fs.readFileSync(invPath, 'utf8'));
const baseline = new Map(inv.entries.map((e) => [e.path, e.bytes_sha256]));
const registryPath = path.join(ROOT, 'tools', 'registry.json');
const old = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
const contractsFile = path.join(ROOT, 'tools', 'calibration', 'contracts.json');
const contracts = fs.existsSync(contractsFile)
  ? new Map(JSON.parse(fs.readFileSync(contractsFile, 'utf8')).contracts.map((c) => [c.tool_id, c])) : new Map();
const tools = Array.isArray(old.tools) ? [...old.tools].sort() : [];
const entries = [];
for (const toolId of tools) {
  const cardRel = `tools/cards/${toolId}.json`;
  if (!fs.existsSync(path.join(ROOT, cardRel))) throw new Error(`missing card ${cardRel}`);
  const bytes = fs.readFileSync(path.join(ROOT, cardRel));
  const cardHash = hashBytes(bytes);
  if (baseline.get(cardRel) && baseline.get(cardRel) !== cardHash) throw new Error(`card ${cardRel} differs from protected baseline`);
  const card = JSON.parse(bytes.toString('utf8'));
  const artifactRel = typeof card.artifact === 'string' ? card.artifact : card.artifact && card.artifact.path;
  const reportRel = card.provenance && card.provenance.calibration_report;
  if (!artifactRel || !reportRel) throw new Error(`card ${toolId} lacks artifact/report binding`);
  const artifactHash = hashBytes(fs.readFileSync(path.join(ROOT, artifactRel)));
  const reportHash = hashBytes(fs.readFileSync(path.join(ROOT, reportRel)));
  entries.push({
    tool_id: toolId,
    version: card.version,
    card: cardRel,
    card_sha256: cardHash,
    artifact: artifactRel,
    artifact_sha256: artifactHash,
    report: reportRel,
    report_sha256: reportHash,
    result_modes: Array.isArray(card.validity_domain?.allowed_result_modes) ? card.validity_domain.allowed_result_modes : [],
    can_verify_passport: card.validity_domain?.can_verify_passport === true,
    registry_epoch: 'EPOCH-0',
    binding_seq: 1,
    assurance: 'retroactive_snapshot',
    source_baseline: inv.baseline_ref,
    registered_at: card.registration?.registered_at || card.calibrated_at || null,
    report_semantic_digest: contracts.get(toolId)?.report_semantic_digest || null,
    replayable: contracts.get(toolId)?.replayable === true,
    runtime_dependencies: contracts.get(toolId)?.runtime_dependencies || [],
    calibration_dependencies: contracts.get(toolId)?.calibration_dependencies || [],
  });
}
const doc = {
  schema: 'drwho.tool_registry.v2',
  epoch: 'EPOCH-0',
  tools,
  entries,
  epoch_note: 'Epoch 0 is a migration-time retroactive snapshot. It is not proof of the original issuance-time card state.',
};
fs.writeFileSync(registryPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(`registry v2: ${entries.length} entries, epoch EPOCH-0`);
