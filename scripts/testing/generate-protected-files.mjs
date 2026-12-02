#!/usr/bin/env node
/**
 * Generate the protected-file inventory from an immutable Git object, never
 * from the current worktree. This prevents a drifted checkout from certifying
 * itself as the historical baseline.
 *
 * Usage: node scripts/testing/generate-protected-files.mjs [--ref main@c79acc5] [--out path]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../lib.mjs';

const args = process.argv.slice(2);
const valueOf = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
};
const ref = valueOf('--ref', 'main@c79acc5');
const outFile = path.resolve(valueOf('--out', path.join(ROOT, 'audit', 'protected-files.v1.json')));
const [branchName, commitRef] = ref.includes('@') ? ref.split('@') : [null, ref];
if (!commitRef) throw new Error(`invalid --ref ${ref}: expected <branch>@<commit> or <commit>`);

const protectedPrefixes = [
  'sources/', 'evidence/', 'probes/', 'history/', 'writing/', 'map/',
  'hypotheses/', 'kills/', 'ledger/', 'team/tasks/', 'failures/',
  'tools/sandbox/', 'tools/cards/', 'tools/calibration/',
];
const protectedExact = new Set(['team/board.json', 'tools/registry.json']);

function git(argsList, input = undefined) {
  const proc = spawnSync('git', argsList, {
    cwd: ROOT, input, encoding: null, maxBuffer: 64 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(`git ${argsList.join(' ')} failed: ${(proc.stderr || '').toString('utf8')}`);
  }
  return proc.stdout;
}

if (branchName) {
  const isAncestor = spawnSync('git', ['merge-base', '--is-ancestor', commitRef, branchName], { cwd: ROOT });
  if (isAncestor.status !== 0) throw new Error(`${commitRef} is not an ancestor of ${branchName}`);
}
const listing = git(['ls-tree', '-r', '-z', commitRef]).toString('utf8').split('\0').filter(Boolean);
const entries = [];
for (const line of listing) {
  const tab = line.indexOf('\t');
  if (tab < 0) continue;
  const meta = line.slice(0, tab).split(/\s+/);
  const relPath = line.slice(tab + 1).replace(/\\/g, '/');
  const mode = meta[0];
  const object = meta[2];
  if (mode !== '100644' && mode !== '100755') continue; // regular files only
  if (!protectedPrefixes.some((p) => relPath.startsWith(p)) && !protectedExact.has(relPath)) continue;
  const bytes = git(['cat-file', 'blob', object]);
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
  entries.push({
    path: relPath,
    git_blob: object,
    size: bytes.length,
    bytes_sha256: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'),
    text_sha256: 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
    classification: relPath.startsWith('tools/') ? 'tool_baseline' : 'protected_research',
  });
}
entries.sort((a, b) => a.path.localeCompare(b.path));
const doc = {
  schema: 'drwho.protected_files.v1',
  baseline_ref: ref,
  rule: 'bytes_sha256 hashes raw Git blob bytes; text_sha256 hashes UTF-8 text after a leading BOM is removed (legacy readText semantics).',
  entries,
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(`protected inventory: ${entries.length} files from ${ref} -> ${path.relative(ROOT, outFile)}`);
