#!/usr/bin/env node
/**
 * 构建跨机器可移植发行目录 dist/drwho-portable/。
 *
 *   dist/drwho-portable/
 *     preset/         DSH agent preset（安装到宿主 profile 用）
 *     kit/            自举母版：AGENTS.md + schemas + scripts + 核心工具 + 校准
 *     bootstrap.cmd   Windows 一键：自举到 ./DrWHO 并判卷
 *     bootstrap.sh    POSIX 一键
 *     README.md       30 行以内的安装/启动说明
 *
 * 用法：node scripts/build-portable.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist', 'drwho-portable');
const KIT = path.join(DIST, 'kit');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(KIT, { recursive: true });

let files = 0;
const copyFile = (rel, dstRel) => {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) return false;
  const dst = path.join(DIST, dstRel || rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  files++;
  return true;
};
const copyTree = (rel, dstRel = rel, filter = () => true) => {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) return 0;
  let count = 0;
  const walk = (from, to) => {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const s = path.join(from, e.name);
      const t = path.join(to, e.name);
      const r = path.relative(ROOT, s);
      if (e.isDirectory()) {
        if (filter(r, true)) { fs.mkdirSync(t, { recursive: true }); walk(s, t); }
      } else if (filter(r, false)) {
        fs.mkdirSync(path.dirname(t), { recursive: true });
        fs.copyFileSync(s, t);
        count++;
      }
    }
  };
  walk(src, path.join(DIST, dstRel));
  files += count;
  return count;
};

/* preset */
copyTree('presets/drwho', 'preset', (rel, isDir) => isDir || !rel.includes('node_modules'));

/* kit：规则、契约、脚本、说明 */
for (const f of ['AGENTS.md', '.gitignore', '.gitattributes', '.editorconfig']) copyFile(f, path.join('kit', f));
copyTree('schemas', 'kit/schemas', (rel, isDir) => isDir || rel.endsWith('.json'));
copyTree('domains', 'kit/domains', (rel, isDir) => isDir || rel.endsWith('.json'));
for (const f of ['lib.mjs', 'judge.mjs', 'historian.mjs', 'registry.mjs', 'predictions.mjs', 'test-judge.mjs', 'init-workspace.mjs']) {
  copyFile(path.join('scripts', f), path.join('kit', 'scripts', f));
}
copyFile(path.join('team', 'conventions.md'), path.join('kit', 'team', 'conventions.md'));
copyTree('docs', 'kit/docs', (rel, isDir) => isDir || rel.endsWith('.html'));

/* kit：核心工具与校准（跳过 cache） */
copyTree('tools/sandbox', 'kit/tools/sandbox', (rel, isDir) => isDir || (!rel.split(path.sep).includes('cache')));
copyTree('tools/calibration', 'kit/tools/calibration', (rel, isDir) => isDir || (!rel.split(path.sep).includes('cache')));
copyTree('tools/cards', 'kit/tools/cards', (rel, isDir) => isDir || rel.endsWith('.json'));

/* 一键入口 */
fs.writeFileSync(path.join(DIST, 'bootstrap.cmd'), [
  '@echo off',
  'setlocal',
  'set "TARGET=%~1"',
  'if "%TARGET%"=="" set "TARGET=%CD%\\DrWHO"',
  'echo [DrWHO] bootstrapping -> %TARGET%',
  'node "%~dp0kit\\scripts\\init-workspace.mjs" --target "%TARGET%" --with-core-tools',
  'if errorlevel 1 exit /b 1',
  'node "%TARGET%\\scripts\\judge.mjs"',
  'if errorlevel 1 exit /b 1',
  'echo [DrWHO] ready. Open %TARGET% as the DSH workspace.',
  'endlocal',
  '',
].join('\r\n'), 'utf8');

fs.writeFileSync(path.join(DIST, 'bootstrap.sh'), [
  '#!/usr/bin/env sh',
  'set -e',
  'TARGET="${1:-$PWD/DrWHO}"',
  'echo "[DrWHO] bootstrapping -> $TARGET"',
  'node "$(dirname "$0")/kit/scripts/init-workspace.mjs" --target "$TARGET" --with-core-tools',
  'node "$TARGET/scripts/judge.mjs"',
  'echo "[DrWHO] ready. Open $TARGET as the DSH workspace."',
  '',
].join('\n'), 'utf8');

/* README ≤ 30 行 */
const readme = [
  '# DrWHO 便携发行包',
  '',
  '跨机器开箱即用：一个 DSH agent preset + 一套干净工作区母版（含已校准的 TOOL-0001/0002）。',
  '',
  '## 先决条件',
  '',
  '- Node.js ≥ 18（只用到内置模块，无需 npm install）',
  '- DeepSeek Harness（支持 agent preset / plugin bundle）',
  '',
  '## 1. 自举一个干净工作区',
  '',
  '```powershell',
  '.\\bootstrap.cmd <新目录>          # Windows',
  'sh ./bootstrap.sh <新目录>         # macOS / Linux',
  '```',
  '',
  '脚本会铺设 AGENTS.md、schemas、scripts、目录树、idle 任务板、创世链头，并登记 TOOL-0001/0002，最后跑 judge 自检。',
  '',
  '## 2. 安装 Lead preset（可选，但推荐）',
  '',
  '```text',
  'plugin_manager  action: install_bundle  target: <本目录>/preset',
  '```',
  '',
  '安装后新建会话选择 DrWHO preset；若不安装，直接把工作区作为 DSH 工作目录打开也能跑。',
  '',
  '## 3. 在新工作区开工',
  '',
  '在 DSH 打开该目录 → `create_goal` → 写 `ledger/commitments/C-xxxx.json`（含 `domain_id`）→ `team_task_create` 派活。',
  '立项时先在 `team/board.json` 声明 `domain_id`（`domains/` 里四张内置透镜）与 `requires_scout`；',
  '实证 campaign 必须交 `sources/scout/<campaign>-scout.json` 覆盖账本（judge 强制，源列表按透镜）。',
  '',
  '## 自检',
  '',
  '`node scripts/judge.mjs`（应 PASS）、`node scripts/test-judge.mjs`（must-fail 全抓）、`node scripts/registry.mjs list`（两把尺子）、`node scripts/predictions.mjs verify`。',
].join('\n') + '\n';
fs.writeFileSync(path.join(DIST, 'README.md'), readme, 'utf8');
files++;

console.log(`portable dist -> ${DIST}`);
console.log(`  files: ${files}`);
console.log(`  README lines: ${readme.split('\n').length - 1}`);
