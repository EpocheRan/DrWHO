#!/usr/bin/env node
/**
 * Replay a tool calibration in a throwaway workspace and compare semantics,
 * never bytes or timestamps. Original reports are never overwritten.
 *
 * Usage: node scripts/tools/replay-calibration.mjs TOOL-0001 [--keep]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../lib.mjs';
import { semanticDigest, normalizeGates } from './calibration.mjs';

const toolId = process.argv[2];
const keep = process.argv.includes('--keep');
if (!/^TOOL-[0-9]{4}$/.test(String(toolId))) {
  console.error('usage: node scripts/tools/replay-calibration.mjs TOOL-0001 [--keep]');
  process.exit(2);
}
const contracts = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'calibration', 'contracts.json'), 'utf8'));
const contract = contracts.contracts.find((c) => c.tool_id === toolId);
if (!contract) { console.error(`no calibration contract for ${toolId}`); process.exit(2); }
if (contract.replayable !== true) {
  console.error(`replay skipped: ${toolId} is legacy_not_independently_replayable — ${contract.replay_note}`);
  process.exit(3);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-calibration-replay-'));
try {
  const init = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'init-workspace.mjs'), '--target', tmp, '--with-core-tools'], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000,
  });
  if (init.status !== 0) throw new Error(`fixture init failed: ${init.stdout || ''}${init.stderr || ''}`);
  const [nodeBin, ...scriptParts] = contract.replay_command;
  if (nodeBin !== 'node') throw new Error(`unsupported calibration command ${contract.replay_command.join(' ')}`);
  const scriptRel = scriptParts[0];
  const proc = spawnSync(process.execPath, [path.join(tmp, scriptRel)], {
    cwd: tmp, encoding: 'utf8', timeout: 600000,
  });
  if (proc.status !== 0) throw new Error(`calibration replay failed (exit ${proc.status}):\n${proc.stdout || ''}${proc.stderr || ''}`);
  const replayRel = contract.report;
  const replayReport = JSON.parse(fs.readFileSync(path.join(tmp, replayRel), 'utf8'));
  const replayDigest = semanticDigest(replayReport);
  const replayGates = normalizeGates(replayReport);
  if (replayDigest !== contract.report_semantic_digest) {
    throw new Error(`semantic digest mismatch: replay ${replayDigest} != contract ${contract.report_semantic_digest}`);
  }
  if (JSON.stringify(replayGates) !== JSON.stringify(contract.gates)) {
    throw new Error(`normalized gate summary mismatch for ${toolId}`);
  }
  console.log(`calibration replay: PASS ${toolId} semantic=${replayDigest}`);
} catch (error) {
  console.error(`calibration replay: FAIL\n${error.message}`);
  process.exit(1);
} finally {
  if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
  else console.log(`replay workspace kept: ${tmp}`);
}
