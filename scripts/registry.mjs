#!/usr/bin/env node
/**
 * DrWHO tool registry (v6.4.1).
 *
 * Registration is a substantive gate: the card must point at a real sandbox artifact,
 * its byte SHA-256 and exported VERSION must match, and the referenced calibration
 * report must exist, hash-match and record enough real known-answer passes.
 *
 * Usage:
 *   node scripts/registry.mjs list
 *   node scripts/registry.mjs check <tool_id>
 *   node scripts/registry.mjs register <card.json>
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, readJsonSafe, walk, inside } from './lib.mjs';
import { assertWritableWorkspace } from './core/workspace.mjs';
import {
  bindRegisteredCard, verifyToolCardSubstantive, toolArtifactPath,
} from './tool-card-verify.mjs';
import { hashBytes } from './core/workspace.mjs';

const cliArgs = process.argv.slice(2);
const rootAt = cliArgs.indexOf('--root');
const rootArg = rootAt >= 0 ? cliArgs[rootAt + 1] : null;
if (rootAt >= 0) cliArgs.splice(rootAt, 2);
const WS = rootArg ? path.resolve(rootArg) : ROOT;
const [command, arg] = cliArgs;
const reissue = cliArgs.includes('--reissue');
const cardsDir = path.join(WS, 'tools', 'cards');
const registryFile = path.join(WS, 'tools', 'registry.json');

function loadRegistry() {
  if (!fs.existsSync(registryFile)) return { schema: 'drwho.tool_registry.v1', tools: [] };
  return readJson(registryFile);
}

function saveRegistry(registry) {
  fs.writeFileSync(registryFile, JSON.stringify(registry, null, 2) + '\n', 'utf8');
}

function cardPath(toolId) {
  // 防路径穿越：tool_id 是文件名的一部分，必须先验形再拼接。
  if (!/^TOOL-[0-9]{4}$/.test(String(toolId))) {
    console.error(`refused: tool_id "${toolId}" must match ^TOOL-[0-9]{4}$`);
    process.exit(2);
  }
  const target = path.join(cardsDir, `${toolId}.json`);
  if (!inside(cardsDir, target)) {
    console.error('refused: resolved card path escapes tools/cards/');
    process.exit(2);
  }
  return target;
}

function cardProblems(card) {
  if (!card || typeof card !== 'object') return ['card is not an object'];
  return verifyToolCardSubstantive(card, WS, { requireRegistered: true });
}

function list() {
  const registry = loadRegistry();
  const registered = new Set(registry.tools || []);
  for (const file of walk(cardsDir, (p) => p.endsWith('.json'))) {
    const card = readJsonSafe(file);
    if (!card) continue;
    const state = registered.has(card.tool_id) ? 'registered' : 'unregistered';
    const problems = cardProblems(card);
    const gate = problems.length === 0 ? 'substantive' : 'FAILED';
    console.log(`${String(card.tool_id).padEnd(10)} ${state.padEnd(12)} ${gate.padEnd(12)} ${card.version || '?'}  ${card.measures || ''}`);
    if (problems.length && !registered.has(card.tool_id)) {
      console.log(`  unregistered: ${problems.slice(0, 2).join('; ')}`);
    }
  }
  console.log(`total: ${(registry.tools || []).length} registered`);
}

function check(toolId) {
  if (!toolId) { console.error('usage: node scripts/registry.mjs check <tool_id>'); process.exit(2); }
  const file = cardPath(toolId);
  const card = readJsonSafe(file);
  if (!card) { console.error(`no card for ${toolId}`); process.exit(1); }
  const issues = cardProblems(card);
  const registry = loadRegistry();
  const entries = (Array.isArray(registry.entries) ? registry.entries : []).filter((e) => e.tool_id === toolId);
  const cardHash = hashBytes(fs.readFileSync(file));
  for (const entry of entries) {
    if (entry.card_sha256 !== cardHash) issues.push(`registry entry ${entry.tool_id}@${entry.version} card hash ${entry.card_sha256} != current ${cardHash}`);
  }
  if (issues.length) {
    issues.forEach((i) => console.error(`  - ${i}`));
    process.exit(1);
  }
  console.log(`${toolId}: substantive check passed; version=${card.version}; artifact=${card.artifact.sha256}; report=${card.provenance.calibration_report_sha256}`);
  console.log(`  validity: can_verify_passport=${card.validity_domain.can_verify_passport}; modes=${(card.validity_domain.allowed_result_modes || []).join(',') || '(none)'}`);
}

function register(payloadArg) {
  if (!payloadArg) { console.error('usage: node scripts/registry.mjs register <card.json>'); process.exit(2); }
  try {
    assertWritableWorkspace(WS);
  } catch (error) {
    console.error(`refused: ${error.code || 'workspace_write_denied'}: ${error.message}`);
    process.exit(2);
  }
  const payloadFile = path.resolve(payloadArg);
  const draft = readJson(payloadFile);
  if (!/^TOOL-[0-9]{4}$/.test(String(draft.tool_id || ''))) {
    console.error(`refused: tool_id "${draft.tool_id}" must match ^TOOL-[0-9]{4}$`);
    process.exit(2);
  }
  let card;
  try {
    card = bindRegisteredCard(draft, WS);
  } catch (error) {
    console.error(`registration refused: ${error.message}`);
    process.exit(1);
  }
  const issues = cardProblems(card);
  if (issues.length) {
    issues.forEach((i) => console.error(`  - ${i}`));
    console.error('registration refused: substantive calibration gate failed');
    process.exit(1);
  }
  const target = cardPath(card.tool_id);
  const cardText = JSON.stringify(card, null, 2) + '\n';
  const cardHash = hashBytes(Buffer.from(cardText, 'utf8'));
  const registry = loadRegistry();
  const entries = Array.isArray(registry.entries) ? registry.entries : [];
  const existing = entries.find((e) => e.tool_id === card.tool_id && String(e.version) === String(card.version));
  if (existing && existing.card_sha256 !== cardHash && !reissue) {
    console.error(`refused: ${card.tool_id}@${card.version} already exists with a different card; use --reissue`);
    process.exit(1);
  }
  fs.mkdirSync(cardsDir, { recursive: true });
  fs.writeFileSync(target, cardText, 'utf8');
  const artifactRel = toolArtifactPath(card);
  const reportRel = card.provenance && card.provenance.calibration_report;
  const entry = {
    tool_id: card.tool_id,
    version: card.version,
    card: `tools/cards/${card.tool_id}.json`,
    card_sha256: cardHash,
    artifact: artifactRel,
    artifact_sha256: hashBytes(fs.readFileSync(path.join(WS, artifactRel))),
    report: reportRel,
    report_sha256: hashBytes(fs.readFileSync(path.join(WS, reportRel))),
    result_modes: Array.isArray(card.validity_domain?.allowed_result_modes) ? card.validity_domain.allowed_result_modes : [],
    can_verify_passport: card.validity_domain?.can_verify_passport === true,
    registry_epoch: registry.epoch || 'EPOCH-0',
    binding_seq: existing ? Number(existing.binding_seq) + 1 : 1,
    assurance: existing ? 'reissued' : 'native',
    ...(existing && reissue ? { previous_card_sha256: existing.card_sha256 } : {}),
  };
  const nextEntries = existing ? entries.map((e) => (e === existing ? entry : e)) : [...entries, entry];
  const tools = new Set(registry.tools || []);
  tools.add(card.tool_id);
  saveRegistry({
    schema: 'drwho.tool_registry.v2',
    epoch: registry.epoch || 'EPOCH-0',
    tools: [...tools].sort(),
    entries: nextEntries,
    epoch_note: registry.epoch_note || 'Registry entries pin immutable card/artifact/report bytes by epoch.',
  });
  console.log(`registered ${card.tool_id} -> tools/cards/${card.tool_id}.json`);
  console.log(`  artifact ${card.artifact.sha256}`);
  console.log(`  report   ${card.provenance.calibration_report_sha256}`);
  console.log(`  validity can_verify_passport=${card.validity_domain.can_verify_passport} modes=${(card.validity_domain.allowed_result_modes || []).join(',') || '(none)'}`);
}

if (command === 'list') list();
else if (command === 'check') check(arg);
else if (command === 'register') register(arg);
else {
  console.error('usage: node scripts/registry.mjs list | check <tool_id> | register <card.json>');
  process.exit(2);
}
