#!/usr/bin/env node
/**
 * Build the portable kit from the single release manifest.
 *
 * Builds in a staging directory, bootstraps a throwaway target from that staged
 * kit, runs judge and registry checks, then atomically replaces dist/. A failed
 * build leaves the previous dist untouched.
 *
 * Usage: node scripts/build-portable.mjs [--check]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT } from './lib.mjs';
import { loadReleaseManifest, verifyReleaseManifest } from './core/workspace.mjs';

const checkOnly = process.argv.includes('--check');
const DIST_ROOT = path.join(ROOT, 'dist', 'drwho-portable');
const STAGE = path.join(ROOT, 'dist', `.stage-${process.pid}`);
const manifest = loadReleaseManifest(ROOT);
const problems = verifyReleaseManifest(ROOT, manifest);
if (problems.length) {
  console.error(`refused: release manifest is stale or tampered:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}

function hashFile(file) {
  return 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function copyRel(relPath) {
  const src = path.join(ROOT, relPath);
  const dst = path.join(STAGE, 'kit', relPath);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
function listFiles(root, rel = '', out = []) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = path.posix.join(rel.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) listFiles(root, child, out);
    else if (entry.isFile()) out.push(child);
  }
  return out.sort();
}
function compareTrees(a, b) {
  const af = listFiles(a);
  const bf = listFiles(b);
  const diffs = [];
  const aset = new Set(af); const bset = new Set(bf);
  for (const f of af) if (!bset.has(f)) diffs.push(`only in new build: ${f}`);
  for (const f of bf) if (!aset.has(f)) diffs.push(`only in existing dist: ${f}`);
  for (const f of af) if (bset.has(f) && hashFile(path.join(a, f)) !== hashFile(path.join(b, f))) diffs.push(`changed: ${f}`);
  return diffs;
}
function runNode(script, args, cwd) {
  const proc = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', timeout: 180000 });
  return { status: proc.status, output: `${proc.stdout || ''}${proc.stderr || ''}` };
}

fs.rmSync(STAGE, { recursive: true, force: true });
try {
  fs.mkdirSync(path.join(STAGE, 'kit'), { recursive: true });
  for (const entry of manifest.files) copyRel(entry.path);
  copyRel('release/manifest.json');

  fs.writeFileSync(path.join(STAGE, 'bootstrap.cmd'), [
    '@echo off',
    'setlocal',
    'set "TARGET=%~1"',
    'if "%TARGET%"=="" set "TARGET=%CD%\\DrWHO"',
    'echo [DrWHO] bootstrapping to %TARGET%',
    'node "%~dp0kit\\scripts\\init-workspace.mjs" --target "%TARGET%" --with-core-tools',
    'if errorlevel 1 exit /b 1',
    'node "%TARGET%\\scripts\\judge.mjs"',
    'if errorlevel 1 exit /b 1',
    'echo [DrWHO] ready. Open %TARGET% as the DSH workspace.',
    'endlocal',
    '',
  ].join('\r\n'), 'utf8');
  fs.writeFileSync(path.join(STAGE, 'bootstrap.sh'), [
    '#!/usr/bin/env sh',
    'set -e',
    'TARGET="${1:-$PWD/DrWHO}"',
    'echo "[DrWHO] bootstrapping -> $TARGET"',
    'node "$(dirname "$0")/kit/scripts/init-workspace.mjs" --target "$TARGET" --with-core-tools',
    'node "$TARGET/scripts/judge.mjs"',
    'echo "[DrWHO] ready. Open $TARGET as the DSH workspace."',
    '',
  ].join('\n'), 'utf8');
  const readme = [
    '# DrWHO 便携发行包',
    '',
    `基于 release manifest（engine ${manifest.engine_commit}）生成；不要手工编辑本目录。`,
    '',
    '## 先决条件',
    '',
    '- Node.js ≥ 18（只使用内置模块）',
    '- 可选：DeepSeek Harness 用于多代理编排',
    '',
    '## 自举',
    '',
    '```powershell',
    '.\\bootstrap.cmd <新目录>',
    'sh ./bootstrap.sh <新目录>',
    '```',
    '',
    '构建时已实际执行 init → judge → registry 检查；失败时不会替换旧 dist。',
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(STAGE, 'README.md'), readme, 'utf8');

  const tmpTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-dist-target-'));
  try {
    const init = runNode(path.join(STAGE, 'kit', 'scripts', 'init-workspace.mjs'), ['--target', tmpTarget, '--with-core-tools'], STAGE);
    if (init.status !== 0) throw new Error(`staged bootstrap failed:\n${init.output}`);
    const judge = runNode(path.join(tmpTarget, 'scripts', 'judge.mjs'), ['--root', tmpTarget], tmpTarget);
    if (judge.status !== 0) throw new Error(`staged judge failed:\n${judge.output}`);
    const registry = runNode(path.join(tmpTarget, 'scripts', 'registry.mjs'), ['list'], tmpTarget);
    if (registry.status !== 0 || !/TOOL-0001/.test(registry.output)) throw new Error(`staged registry check failed:\n${registry.output}`);
  } finally {
    fs.rmSync(tmpTarget, { recursive: true, force: true });
  }

  // v7 D5：归档条件硬门。完整构建（非 --check）在替换 dist 之前跑一次归档回归；
  // 没有研究库时显式 SKIPPED（纯引擎克隆仍可独立构建），但发行记录必须留档。
  if (!checkOnly) {
    const studiesLib = process.env.DRWHO_STUDIES_DIR || path.resolve(ROOT, '..', 'DrWho-studies');
    const archivesDir = path.join(studiesLib, 'archives');
    const hasArchives = fs.existsSync(archivesDir) && fs.readdirSync(archivesDir).length > 0;
    if (hasArchives) {
      const archiv = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'architecture', 'run.mjs')], {
        cwd: ROOT, encoding: 'utf8', timeout: 900000,
        env: { ...process.env, ARCH_ARCHIVES: '1', DRWHO_STUDIES_DIR: studiesLib },
      });
      if (archiv.status !== 0) {
        throw new Error(`archive regression failed (archives under ${studiesLib}):\n${(archiv.stdout || '') + (archiv.stderr || '')}`);
      }
      console.log(`archive regression: PASS (${studiesLib})`);
    } else {
      console.log('archive regression: SKIPPED (archives_not_available; pure engine build remains valid)');
    }
  }

  if (checkOnly) {
    if (!fs.existsSync(DIST_ROOT)) throw new Error('dist is missing; run without --check');
    const diffs = compareTrees(STAGE, DIST_ROOT);
    if (diffs.length) {
      console.error(`dist --check: FAIL (${diffs.length} difference(s))`);
      for (const d of diffs.slice(0, 30)) console.error(`  - ${d}`);
      fs.rmSync(STAGE, { recursive: true, force: true });
      process.exit(1);
    }
    console.log('dist --check: PASS');
    fs.rmSync(STAGE, { recursive: true, force: true });
    process.exit(0);
  }

  const backup = path.join(ROOT, 'dist', `.backup-${process.pid}`);
  if (fs.existsSync(DIST_ROOT)) fs.renameSync(DIST_ROOT, backup);
  try {
    fs.renameSync(STAGE, DIST_ROOT);
  } catch (error) {
    if (fs.existsSync(backup)) fs.renameSync(backup, DIST_ROOT);
    throw error;
  }
  fs.rmSync(backup, { recursive: true, force: true });
  const files = listFiles(DIST_ROOT);
  const treeHash = 'sha256:' + crypto.createHash('sha256').update(files.map((f) => `${f}\0${hashFile(path.join(DIST_ROOT, f))}`).join('\n')).digest('hex');
  console.log(`portable dist -> ${path.relative(ROOT, DIST_ROOT)}`);
  console.log(`  files=${files.length} tree_hash=${treeHash}`);
} catch (error) {
  fs.rmSync(STAGE, { recursive: true, force: true });
  console.error(`build-portable: FAIL\n${error.message}`);
  process.exit(1);
}
