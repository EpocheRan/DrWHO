#!/usr/bin/env node
/** Build semantic calibration contracts from real report bytes and declared deps. */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib.mjs';
import { calibrationContract, verifyCalibrationReport } from './calibration.mjs';

const deps = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'calibration', 'dependencies.json'), 'utf8'));
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'registry.json'), 'utf8'));
const tools = Array.isArray(registry.tools) ? registry.tools : [];
const contracts = [];
for (const toolId of tools) {
  const cardPath = path.join(ROOT, 'tools', 'cards', `${toolId}.json`);
  if (!fs.existsSync(cardPath)) throw new Error(`missing card ${cardPath}`);
  const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  const problems = verifyCalibrationReport(ROOT, card);
  if (problems.length) throw new Error(`${toolId} calibration report invalid:\n  - ${problems.join('\n  - ')}`);
  const contract = calibrationContract(ROOT, card);
  const dep = deps.tools?.[toolId] || {};
  contracts.push({
    ...contract,
    replayable: dep.replayable === true,
    replay_command: dep.replay_command || null,
    runtime_dependencies: dep.runtime_dependencies || [],
    calibration_dependencies: dep.calibration_dependencies || [],
    replay_note: dep.reason || null,
  });
}
const out = { schema: 'drwho.calibration_contracts.v1', generated_from: 'actual report bytes at build time', contracts };
fs.writeFileSync(path.join(ROOT, 'tools', 'calibration', 'contracts.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`calibration contracts: ${contracts.length} tools`);
