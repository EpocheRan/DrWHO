#!/usr/bin/env node
/** Generate the deterministic release manifest consumed by init/build. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../lib.mjs';
import { collectMediaPaths } from './media.mjs';

const hash = (bytes) => 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
const files = collectMediaPaths(ROOT).map((relPath) => {
  const bytes = fs.readFileSync(path.join(ROOT, relPath));
  const mutable = relPath.startsWith('tools/cards/') || relPath === 'tools/registry.json';
  return { path: relPath, size: bytes.length, bytes_sha256: hash(bytes), ...(mutable ? { mutable: true, mutable_reason: 'workspace registration state' } : {}) };
});
const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
const manifest = {
  schema: 'drwho.release_manifest.v1',
  engine_version: '6.5.0-dev',
  engine_commit: git.status === 0 ? git.stdout.trim() : 'unknown',
  hash_policy: 'bytes-v1',
  files,
};
const out = path.join(ROOT, 'release', 'manifest.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`release manifest: ${files.length} files, ${hash(fs.readFileSync(out))}`);
