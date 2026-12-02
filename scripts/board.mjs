#!/usr/bin/env node
/** Reconcile the board projection from debts, tasks and declared state. */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';
import { projectBoard } from './campaign/governance.mjs';
import { assertWritableWorkspace, resolveCliWorkspace } from './core/workspace.mjs';

const args = process.argv.slice(2);
const rootAt = args.indexOf('--root');
let WS;
try {
  WS = resolveCliWorkspace({ rootArg: rootAt >= 0 ? args[rootAt + 1] : null, engineRoot: ROOT });
} catch (error) {
  console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`);
  process.exit(2);
}
const write = args.includes('--write');
const boardPath = path.join(WS, 'team', 'board.json');
if (!fs.existsSync(boardPath)) {
  console.error('board: missing team/board.json');
  process.exit(2);
}
const board = JSON.parse(fs.readFileSync(boardPath, 'utf8'));
if (board.schema !== 'drwho.board.v2') {
  console.error('board: only drwho.board.v2 supports projection reconciliation');
  process.exit(2);
}
const projected = projectBoard(WS);
const differences = [];
const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
if (!same(board.open_debts, projected.open_debts)) differences.push(`open_debts board=${JSON.stringify(board.open_debts)} projected=${JSON.stringify(projected.open_debts)}`);
if (!same(board.closed_debts, projected.closed_debts)) differences.push(`closed_debts board=${JSON.stringify(board.closed_debts)} projected=${JSON.stringify(projected.closed_debts)}`);
if (!same(board.tasks, projected.tasks)) differences.push(`tasks board=${JSON.stringify(board.tasks)} projected=${JSON.stringify(projected.tasks)}`);

if (write) {
  try { assertWritableWorkspace(WS); } catch (error) { console.error(`refused: ${error.message}`); process.exit(2); }
  board.open_debts = projected.open_debts;
  board.closed_debts = projected.closed_debts;
  board.tasks = projected.tasks;
  board.derived = {
    ...(board.derived || {}),
    source: 'ledger/debts + team/tasks + history settlements',
    task_count: projected.task_count,
    generated_at: new Date().toISOString(),
  };
  fs.writeFileSync(boardPath, JSON.stringify(board, null, 2) + '\n', 'utf8');
  console.log(`board reconciled: open=${projected.open_debts.length} closed=${projected.closed_debts.length} tasks=${projected.task_count}`);
  process.exit(0);
}

if (differences.length) {
  console.error(`board projection: FAIL (${differences.length} difference(s))`);
  for (const d of differences) console.error(`  - ${d}`);
  process.exit(1);
}
console.log(`board projection: PASS (open=${projected.open_debts.length} tasks=${projected.task_count})`);
