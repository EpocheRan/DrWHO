#!/usr/bin/env node
/** Generate the engine-side legacy scope from the immutable protected baseline. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib.mjs';

const invPath = path.join(ROOT, 'audit', 'protected-files.v1.json');
if (!fs.existsSync(invPath)) throw new Error('missing audit/protected-files.v1.json; run generate-protected-files.mjs first');
const inv = JSON.parse(fs.readFileSync(invPath, 'utf8'));
const byPath = new Map(inv.entries.map((e) => [e.path, e]));
function need(rel) {
  const e = byPath.get(rel);
  if (!e) throw new Error(`baseline inventory does not contain ${rel}`);
  return e;
}
const board = need('team/board.json');
const taskEntries = inv.entries.filter((e) => e.path.startsWith('team/tasks/')).sort((a, b) => a.path.localeCompare(b.path));
const commitmentEntries = inv.entries.filter((e) => e.path.startsWith('ledger/commitments/')).sort((a, b) => a.path.localeCompare(b.path));
const aggregate = (entries) => 'sha256:' + crypto.createHash('sha256')
  .update(entries.map((e) => `${e.path}\0${e.bytes_sha256}`).join('\n'), 'utf8').digest('hex');
const settlement = need('writing/P1-0002-final-settlement.json');
const scopePath = path.join(ROOT, 'policies', 'legacy-p1.scope.json');
const scope = JSON.parse(fs.readFileSync(scopePath, 'utf8'));
scope.migration_snapshot = {
  baseline_ref: inv.baseline_ref,
  board_sha256: board.bytes_sha256,
  tasks_sha256: aggregate(taskEntries),
  task_count: taskEntries.length,
  commitments_sha256: aggregate(commitmentEntries),
  commitment_count: commitmentEntries.length,
  sponsor_approval_sha256: settlement.bytes_sha256,
};
fs.writeFileSync(scopePath, JSON.stringify(scope, null, 2) + '\n', 'utf8');
console.log(`legacy scope: board=${board.bytes_sha256.slice(0, 18)}… tasks=${taskEntries.length} commitments=${commitmentEntries.length}`);
