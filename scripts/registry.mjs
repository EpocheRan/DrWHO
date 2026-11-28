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
import {
  bindRegisteredCard, verifyToolCardSubstantive,
} from './tool-card-verify.mjs';

const [command, arg] = process.argv.slice(2);
const cardsDir = path.join(ROOT, 'tools', 'cards');
const registryFile = path.join(ROOT, 'tools', 'registry.json');
fs.mkdirSync(cardsDir, { recursive: true });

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
  return verifyToolCardSubstantive(card, ROOT, { requireRegistered: true });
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
  if (issues.length) {
    issues.forEach((i) => console.error(`  - ${i}`));
    process.exit(1);
  }
  console.log(`${toolId}: substantive check passed; version=${card.version}; artifact=${card.artifact.sha256}; report=${card.provenance.calibration_report_sha256}`);
  console.log(`  validity: can_verify_passport=${card.validity_domain.can_verify_passport}; modes=${(card.validity_domain.allowed_result_modes || []).join(',') || '(none)'}`);
}

function register(payloadArg) {
  if (!payloadArg) { console.error('usage: node scripts/registry.mjs register <card.json>'); process.exit(2); }
  const payloadFile = path.resolve(payloadArg);
  const draft = readJson(payloadFile);
  if (!/^TOOL-[0-9]{4}$/.test(String(draft.tool_id || ''))) {
    console.error(`refused: tool_id "${draft.tool_id}" must match ^TOOL-[0-9]{4}$`);
    process.exit(2);
  }
  let card;
  try {
    card = bindRegisteredCard(draft, ROOT);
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
  fs.writeFileSync(target, JSON.stringify(card, null, 2) + '\n', 'utf8');
  const registry = loadRegistry();
  const tools = new Set(registry.tools || []);
  tools.add(card.tool_id);
  registry.tools = [...tools].sort();
  saveRegistry(registry);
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
