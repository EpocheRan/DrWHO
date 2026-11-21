#!/usr/bin/env node
/**
 * DrWHO tool registry: cards, validity domains, calibration gates.
 * Usage:
 *   node scripts/registry.mjs list
 *   node scripts/registry.mjs check <tool_id>
 *   node scripts/registry.mjs register <card.json>
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, readJsonSafe, walk, inside } from './lib.mjs';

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

function problems(card) {
  const out = [];
  const required = ['tool_id', 'measures', 'level', 'inputs', 'outputs', 'validity_domain', 'known_failure_modes', 'calibration', 'calibrated_at', 'version'];
  for (const field of required) if (card[field] === undefined || card[field] === null) out.push(`missing ${field}`);
  if (!card.validity_domain?.description) out.push('validity_domain.description missing');
  if (!Array.isArray(card.known_failure_modes) || card.known_failure_modes.length === 0) out.push('known_failure_modes empty');
  if (!card.calibration) out.push('calibration missing');
  else {
    if (!(Number.isInteger(card.calibration.known_answer_tests) && card.calibration.known_answer_tests >= 1)) out.push('known_answer_tests < 1');
    if (card.calibration.metamorphic !== 'pass') out.push('metamorphic gate not passed');
    if (card.calibration.cross_tool !== 'pass') out.push('cross_tool gate not passed');
  }
  return out;
}

function list() {
  const registry = loadRegistry();
  const registered = new Set(registry.tools || []);
  for (const file of walk(cardsDir, (p) => p.endsWith('.json'))) {
    const card = readJsonSafe(file);
    if (!card) continue;
    const state = registered.has(card.tool_id) ? 'registered' : 'unregistered';
    const gate = card.calibration?.metamorphic === 'pass' && card.calibration?.cross_tool === 'pass' ? 'calibrated' : 'NOT-CALIBRATED';
    console.log(`${card.tool_id}  ${state.padEnd(12)} ${gate.padEnd(15)} ${card.measures}`);
  }
  console.log(`total: ${(registry.tools || []).length} registered`);
}

function check(toolId) {
  if (!toolId) { console.error('usage: node scripts/registry.mjs check <tool_id>'); process.exit(2); }
  const file = cardPath(toolId);
  const card = readJsonSafe(file);
  if (!card) { console.error(`no card for ${toolId}`); process.exit(1); }
  const issues = problems(card);
  if (issues.length) { issues.forEach((i) => console.error(`  - ${i}`)); process.exit(1); }
  console.log(`${toolId}: card valid, gates passed, validity domain = ${card.validity_domain.description}`);
}

function register(payloadArg) {
  if (!payloadArg) { console.error('usage: node scripts/registry.mjs register <card.json>'); process.exit(2); }
  const payloadFile = path.resolve(payloadArg);
  const card = readJson(payloadFile);
  if (!/^TOOL-[0-9]{4}$/.test(String(card.tool_id || ''))) {
    console.error(`refused: tool_id "${card.tool_id}" must match ^TOOL-[0-9]{4}$`);
    process.exit(2);
  }
  const issues = problems(card);
  if (issues.length) {
    issues.forEach((i) => console.error(`  - ${i}`));
    console.error('registration refused: three-gate calibration must pass first');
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
  console.log(`  (calibrated at ${card.calibrated_at}; validity: ${card.validity_domain.description})`);
}

if (command === 'list') list();
else if (command === 'check') check(arg);
else if (command === 'register') register(arg);
else {
  console.error('usage: node scripts/registry.mjs list | check <tool_id> | register <card.json>');
  process.exit(2);
}
