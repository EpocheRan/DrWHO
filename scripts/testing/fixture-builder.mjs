#!/usr/bin/env node
/**
 * PR-00A fixture builder.
 *
 * Negative tests must never be validated against the live workspace: a red real
 * workspace makes every must-fail look "caught", and live evidence makes cases
 * depend on files the test did not create. This builder creates one pristine
 * self-bootstrapped workspace as a template; each case receives a copy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function createFixtureBase(sourceRoot, baseDir) {
  fs.mkdirSync(path.dirname(baseDir), { recursive: true });
  const proc = spawnSync(process.execPath, [
    path.join(sourceRoot, 'scripts', 'init-workspace.mjs'),
    '--target', baseDir,
    '--with-core-tools',
  ], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 120000,
  });
  if (proc.status !== 0) {
    throw new Error(`fixture bootstrap failed (exit ${proc.status}): ${(proc.stdout || '')}${(proc.stderr || '')}`);
  }
  // Reports are generated artifacts and must never leak into case copies.
  const judgeDir = path.join(baseDir, 'judge');
  if (fs.existsSync(judgeDir)) {
    for (const name of fs.readdirSync(judgeDir)) {
      if (/^report(\..+)?\.json$/.test(name) || name === 'negative-tests.json') {
        fs.rmSync(path.join(judgeDir, name), { force: true });
      }
    }
  }
  return baseDir;
}

export function copyFixture(baseDir, targetDir) {
  fs.cpSync(baseDir, targetDir, { recursive: true, preserveTimestamps: false });
  return targetDir;
}
