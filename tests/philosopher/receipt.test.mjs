#!/usr/bin/env node
/**
 * v8 Clerk 回执协议测试（4 组）：
 *  1. 手稿哈希口径（UTF-8 / 去 BOM / CRLF→LF）
 *  2. receipt hash + ack 批准 → --finalize-pre 通过
 *  3. Clerk 改阈值（改工件字节）后 --check 变红（clerk_semantic_drift）
 *  4. 锁后修改手稿 → manuscript_sha256_mismatch；ack 哈希不符 → 拒绝
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, sha256 } from '../../scripts/lib.mjs';
import { manuscriptHash } from '../../scripts/clerk/manuscript.mjs';

let failures = 0;
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok ${name}`); }
  catch (error) { failures++; console.error(`@@ ${name} — ${error && error.stack ? error.stack : error}`); }
}
function assert(condition, message) { if (!condition) throw new Error(message || 'assertion failed'); }

const PACK = path.join(ROOT, 'scripts', 'clerk', 'pack-workspace.mjs');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-clerk-'));
function pack(dir, args) {
  return spawnSync(process.execPath, [PACK, '--root', dir, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
}
function writeText(dir, relPath, text) {
  const abs = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
}
function writeJson(dir, relPath, doc) {
  writeText(dir, relPath, JSON.stringify(doc, null, 2) + '\n');
}
function hashOf(dir, relPath) { return sha256(fs.readFileSync(path.join(dir, relPath), 'utf8')); }

const NOTES = [
  '# QUESTION',
  'Does the device lower blood pressure in the fixture world?',
  '',
  '# HARD CORE',
  '- arm order is compiled from recon',
  '',
  '# TENSIONS',
  '- open label reporting',
  '',
  '# SPACE',
  'three orthogonal axes',
  '',
  '# JUMPS',
  'J1..J4 generate six candidate questions',
  '',
  '# COMMITMENT',
  'primary cell C01, holdout dataset NCT00000088',
  '',
  '# HYPOTHESES',
  '## H-0001',
  '- role: contender; predicted: benefit',
  '',
  '# TIER INTENT',
  'L3 only for the pre-registered primary contrast',
  '',
  '# SOURCE NOTES',
  '- [S1] notebook/observations/OBS-0001.md#L1-L2 | primary recompute',
  '',
].join('\n');

function freshWorkspace(name) {
  const dir = path.join(tmpRoot, name);
  writeText(dir, 'history/WORKSPACE.json', JSON.stringify({ schema: 'drwho.workspace_identity.v1', workspace_id: 'ws-clerk-fixture-1' }, null, 2) + '\n');
  writeJson(dir, 'team/board.json', { schema: 'drwho.board.v2', campaign_id: 'CLERK-FIX', goal_id: 'goal-clerk', tasks: [] });
  writeText(dir, 'notebook/NOTES.md', NOTES);
  writeText(dir, 'notebook/observations/OBS-0001.md', '# OBS-0001\nmd=-6.4 | unit=mmHg\n');
  writeJson(dir, 'map/spaces/SP-0001.json', { space_id: 'SP-0001', axes: ['A1', 'A2', 'A3'], cells: [] });
  writeJson(dir, 'hypotheses/H-0001.json', { hypothesis_id: 'H-0001', falsifier_specs: [{ id: 'F1', decision_rule: { threshold: 0 } }] });
  const anchorHash = sha256('# HYPOTHESES\n## H-0001\n- role: contender; predicted: benefit\n\n\n');
  const notesLines = NOTES.split('\n');
  const start = notesLines.findIndex((l) => l === '# HYPOTHESES') + 1;
  const manifest = {
    schema: 'drwho.clerk_manifest.v1',
    campaign_id: 'CLERK-FIX',
    manuscript_path: 'notebook/NOTES.md',
    manuscript_sha256: manuscriptHash(NOTES),
    pre_freeze_receipt_path: 'notebook/clerk/PREFREEZE-RECEIPT.md',
    pre_freeze_receipt_sha256: sha256('pending-receipt'),
    pre_freeze_ack_path: 'notebook/clerk/PREFREEZE-RECEIPT.ack',
    pre_freeze_ack_sha256: null,
    final_receipt_path: 'notebook/clerk/FINAL-RECEIPT.md',
    final_receipt_sha256: null,
    final_ack_path: 'notebook/clerk/FINAL-RECEIPT.ack',
    final_ack_sha256: null,
    pre_freeze_artifacts: ['map/spaces/SP-0001.json', 'hypotheses/H-0001.json'],
    post_freeze_artifacts: [],
    post_freeze_notes_path: 'notebook/SURPRISE-LOG.md',
    artifacts: [
      { path: 'map/spaces/SP-0001.json', kind: 'space', sha256: hashOf(dir, 'map/spaces/SP-0001.json'), source_note_anchor: { path: 'notebook/NOTES.md', start_line: start, end_line: start + 3 }, generated_fields: ['axes', 'cells'] },
      { path: 'hypotheses/H-0001.json', kind: 'hypothesis', sha256: hashOf(dir, 'hypotheses/H-0001.json'), source_note_anchor: { path: 'notebook/NOTES.md', start_line: start, end_line: start + 3 }, generated_fields: ['falsifier_specs'] },
    ],
    artifact_sha256_map: {
      'map/spaces/SP-0001.json': hashOf(dir, 'map/spaces/SP-0001.json'),
      'hypotheses/H-0001.json': hashOf(dir, 'hypotheses/H-0001.json'),
    },
    format_edits: [{ path: 'hypotheses/H-0001.json', field: 'created_at', kind: 'default_metadata' }],
    semantic_decisions: [{ id: 'DEC-1', question: 'which arm is exposed?', status: 'resolved', resolution_ref: 'notebook/NOTES.md#L40' }],
    numeric_anchors: [{ artifact: 'hypotheses/H-0001.json', field: 'threshold', anchor: 'notebook/observations/OBS-0001.md#L2-L2', text: '-6.4' }],
  };
  writeJson(dir, 'clerk_manifest.json', manifest);
  return dir;
}

check('1 manuscript hash normalizes BOM and CRLF', () => {
  const lf = '# QUESTION\nabc\n';
  const crlf = '\uFEFF# QUESTION\r\nabc\r\n';
  assert(manuscriptHash(lf) === manuscriptHash(crlf), 'BOM/CRLF must not change the manuscript hash');
  assert(/^sha256:[0-9a-f]{64}$/.test(manuscriptHash(lf)), 'manuscript hash shape');
});

check('2 receipt + ack are bound and --finalize-pre/--check pass', () => {
  const dir = freshWorkspace('ok');
  let proc = pack(dir, ['--emit-pre-receipt']);
  assert(proc.status === 0, `emit-pre-receipt failed: ${proc.stdout}${proc.stderr}`);
  const receiptHash = hashOf(dir, 'notebook/clerk/PREFREEZE-RECEIPT.md');
  writeText(dir, 'notebook/clerk/PREFREEZE-RECEIPT.ack', [
    `approved_receipt_sha256: ${receiptHash}`,
    'approved_by: Philosopher',
    'approved_at: 2026-12-04T00:00:00Z',
    'note: faithful transcription only',
    '',
  ].join('\n'));
  proc = pack(dir, ['--finalize-pre']);
  assert(proc.status === 0, `finalize-pre failed: ${proc.stdout}${proc.stderr}`);
  proc = pack(dir, ['--check']);
  assert(proc.status === 0, `check failed: ${proc.stdout}${proc.stderr}`);
});

check('3 a Clerk edit to a scientific threshold turns the receipt red', () => {
  const dir = freshWorkspace('tamper');
  let proc = pack(dir, ['--emit-pre-receipt']);
  const receiptHash = hashOf(dir, 'notebook/clerk/PREFREEZE-RECEIPT.md');
  writeText(dir, 'notebook/clerk/PREFREEZE-RECEIPT.ack', [
    `approved_receipt_sha256: ${receiptHash}`,
    'approved_by: Philosopher',
    'approved_at: 2026-12-04T00:00:00Z',
    '',
  ].join('\n'));
  proc = pack(dir, ['--finalize-pre']);
  assert(proc.status === 0, `finalize-pre failed: ${proc.stdout}${proc.stderr}`);
  // Clerk silently changes a threshold after the receipt was signed.
  const hypPath = path.join(dir, 'hypotheses/H-0001.json');
  const hyp = JSON.parse(fs.readFileSync(hypPath, 'utf8'));
  hyp.falsifier_specs[0].decision_rule.threshold = 1;
  fs.writeFileSync(hypPath, JSON.stringify(hyp, null, 2) + '\n', 'utf8');
  proc = pack(dir, ['--check']);
  const output = `${proc.stdout}${proc.stderr}`;
  assert(proc.status === 2, `check should fail with exit 2, got ${proc.status}: ${output}`);
  assert(/clerk_semantic_drift|clerk_artifact_drift/.test(output), `expected a drift error, got: ${output}`);
});

check('4 editing the manuscript after signing breaks manuscript_sha256; wrong ack is refused', () => {
  const dir = freshWorkspace('notes');
  let proc = pack(dir, ['--emit-pre-receipt']);
  const receiptHash = hashOf(dir, 'notebook/clerk/PREFREEZE-RECEIPT.md');
  writeText(dir, 'notebook/clerk/PREFREEZE-RECEIPT.ack', [
    'approved_receipt_sha256: sha256:' + '0'.repeat(64),
    'approved_by: Philosopher',
    'approved_at: 2026-12-04T00:00:00Z',
    '',
  ].join('\n'));
  proc = pack(dir, ['--finalize-pre']);
  assert(proc.status === 2 && /receipt_ack_mismatch/.test(`${proc.stdout}${proc.stderr}`), 'a wrong ack must be refused');
  writeText(dir, 'notebook/clerk/PREFREEZE-RECEIPT.ack', [
    `approved_receipt_sha256: ${receiptHash}`,
    'approved_by: Philosopher',
    'approved_at: 2026-12-04T00:00:00Z',
    '',
  ].join('\n'));
  proc = pack(dir, ['--finalize-pre']);
  assert(proc.status === 0, `finalize-pre should recover: ${proc.stdout}${proc.stderr}`);
  fs.appendFileSync(path.join(dir, 'notebook/NOTES.md'), '\n# LATE THOUGHT\nthis belongs in SURPRISE-LOG.md, not the locked manuscript\n', 'utf8');
  proc = pack(dir, ['--check']);
  assert(proc.status === 2 && /manuscript_sha256_mismatch/.test(`${proc.stdout}${proc.stderr}`), 'a post-signature manuscript edit must be caught');
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`\nreceipt: ${passed}/${passed + failures} passed`);
process.exit(failures === 0 ? 0 : 1);
