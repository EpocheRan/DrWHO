#!/usr/bin/env node
/**
 * DrWHO workspace bootstrapper.
 *
 * 在任意全新空目录铺设干净的「处境底座」：规则、契约、脚本、目录树、idle 任务板、
 * 创世链头。默认不携带任何 Phase 0/1 历史业务工件；--with-core-tools 才会把
 * 已过三关校准的通用工具（TOOL-0001/TOOL-0002）连同校准报告一起装进新工作区。
 *
 * 用法：
 *   node scripts/init-workspace.mjs --target <dir> [--with-core-tools] [--force]
 *
 * 说明：SOURCE 固定为本脚本所在仓库/母版的根目录（scripts/..），因此把
 * dist 里的 kit/ 拷到新机器后，直接 `node kit/scripts/init-workspace.mjs --target <新目录>`
 * 即可在离线下完成自举。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.resolve(HERE, '..');

const args = process.argv.slice(2);
const getFlag = (name) => args.includes(name);
const getValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const targetArg = getValue('--target');
const withCoreTools = getFlag('--with-core-tools');
const force = getFlag('--force');

if (!targetArg) {
  console.error('usage: node scripts/init-workspace.mjs --target <dir> [--with-core-tools] [--force]');
  process.exit(2);
}

const TARGET = path.resolve(targetArg);
const inside = (root, child) => {
  const r = path.resolve(root) + path.sep;
  return path.resolve(child).startsWith(r);
};
if (inside(SOURCE, TARGET) || SOURCE === TARGET) {
  console.error(`refused: target ${TARGET} is inside the source tree ${SOURCE}`);
  process.exit(2);
}

fs.mkdirSync(TARGET, { recursive: true });
const existing = fs.readdirSync(TARGET).filter((n) => !['.gitkeep', '.DS_Store', 'Thumbs.db'].includes(n));
if (existing.length > 0 && !force) {
  console.error(`refused: target ${TARGET} is not empty (found ${existing.slice(0, 5).join(', ')}). Use --force to write into it.`);
  process.exit(2);
}

let written = 0;
const ensureDir = (rel) => { fs.mkdirSync(path.join(TARGET, rel), { recursive: true }); };
const writeText = (rel, text) => {
  const p = path.join(TARGET, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
  written++;
};
const writeJson = (rel, obj) => writeText(rel, JSON.stringify(obj, null, 2) + '\n');
const copyFile = (rel) => {
  const src = path.join(SOURCE, rel);
  if (!fs.existsSync(src)) return false;
  const dst = path.join(TARGET, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  written++;
  return true;
};
const copyTree = (rel, filter = () => true) => {
  const src = path.join(SOURCE, rel);
  if (!fs.existsSync(src)) return 0;
  let count = 0;
  const walk = (from, to) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const s = path.join(from, entry.name);
      const t = path.join(to, entry.name);
      if (entry.isDirectory()) {
        if (filter(path.relative(SOURCE, s), true)) { fs.mkdirSync(t, { recursive: true }); walk(s, t); }
      } else if (filter(path.relative(SOURCE, s), false)) {
        fs.mkdirSync(path.dirname(t), { recursive: true });
        fs.copyFileSync(s, t);
        count++;
      }
    }
  };
  walk(src, path.join(TARGET, rel));
  written += count;
  return count;
};

/* ---------- 1. 规则与契约 ---------- */
if (!copyFile('AGENTS.md')) {
  console.error('refused: source AGENTS.md not found; run this script from a complete DrWHO kit');
  process.exit(1);
}
const schemaCount = copyTree('schemas', (rel, isDir) => isDir || rel.endsWith('.json'));
if (schemaCount === 0) {
  console.error('refused: no schemas/*.json found in source');
  process.exit(1);
}

/* ---------- 2. 核心脚本 ---------- */
const SCRIPT_FILES = ['lib.mjs', 'judge.mjs', 'historian.mjs', 'registry.mjs', 'test-judge.mjs', 'init-workspace.mjs'];
for (const f of SCRIPT_FILES) {
  if (!copyFile(path.join('scripts', f))) {
    console.error(`refused: missing scripts/${f} in source`);
    process.exit(1);
  }
}

/* ---------- 3. 目录树（空目录用 .gitkeep 保形） ---------- */
const DIRS = [
  'audit', 'docs', 'evidence', 'failures', 'history', 'hypotheses', 'judge', 'kills',
  'ledger/commitments', 'ledger/debts',
  'map/boundaries', 'map/bridges', 'map/cracks', 'map/external',
  'probes', 'probes/phase0', 'sources', 'sources/raw', 'sources/scout',
  'team/tasks', 'tools/calibration', 'tools/cards', 'tools/sandbox',
  'writing', 'writing/review',
];
for (const d of DIRS) {
  ensureDir(d);
  const p = path.join(TARGET, d);
  if (fs.readdirSync(p).length === 0) writeText(path.join(d, '.gitkeep'), '');
}

/* ---------- 4. 仓库卫生文件 ---------- */
if (!copyFile('.gitignore')) {
  writeText('.gitignore', 'node_modules/\njudge/report.json\njudge/report.*.json\njudge/negative-tests.json\n*.log\n!kills/**/*.log\n*.tmp\n*.bak\nThumbs.db\n.DS_Store\n');
}
if (!copyFile('.gitattributes')) {
  writeText('.gitattributes', '# 历史链按文件字节哈希，禁止换行归一化\n* -text\n');
}
if (!copyTree('docs', (rel, isDir) => isDir || rel.endsWith('.html'))) {
  ensureDir('docs');
}

/* ---------- 5. 团队与账本初始态 ---------- */
writeJson('team/manifest.json', {
  schema: 'drwho.team_manifest.v1',
  project: 'DrWHO',
  runtime: 'DeepSeek Harness',
  roles: {
    Lead: ['ledger/', 'team/', 'writing/'],
    Builder: ['scripts/', 'schemas/', 'presets/'],
    MapKeeper: ['map/cracks/', 'map/bridges/', 'map/boundaries/'],
    Abducer: ['hypotheses/'],
    Experimenter: ['probes/', 'sources/raw/', 'sources/scout/', 'sources/', 'evidence/'],
    Skeptic: ['kills/'],
    Reader: ['writing/review/'],
    Toolsmith: ['tools/sandbox/'],
    Calibrator: ['tools/calibration/'],
    Scout: ['sources/scout/'],
    Auditor: ['audit/'],
  },
  scripts: ['Judge', 'Historian', 'Registry'],
  independence: { skeptic_model: 'different-from-experimenter', skeptic_context: 'fresh-subagent', reader_not_author: true },
});

writeJson('team/board.json', {
  schema: 'drwho.board.v1',
  campaign_id: 'idle',
  goal_id: 'goal-idle',
  tasks: [],
  state: 'idle',
  settlements: [],
  phase1_gate: 'idle',
  open_debts: [],
  closed_debts: [],
  next_task: null,
  requires_scout: false,
});
copyFile(path.join('team', 'conventions.md'));

writeJson('tools/registry.json', { schema: 'drwho.tool_registry.v1', tools: [] });

/* ---------- 6. 创世历史链 ---------- */
writeText('history/events.jsonl', '');
writeJson('history/HEAD.json', {
  schema: 'drwho_history_head.v1',
  count: 0,
  head_hash: 'GENESIS',
  at: new Date().toISOString(),
});

/* ---------- 7. 可选：核心工具（已过三关） ---------- */
let coreTools = [];
if (withCoreTools) {
  copyTree('tools/sandbox', (rel) => {
    if (rel.split(path.sep).includes('cache')) return false;
    return /(^tools[\\/]sandbox[\\/](tool-000[12]\.mjs|TOOL-000[12]-card-draft\.json|fixtures[\\/].*))$/.test(rel) ||
      rel === path.join('tools', 'sandbox', 'tool-0001.mjs') ||
      rel === path.join('tools', 'sandbox', 'tool-0002.mjs');
  });
  copyTree('tools/calibration', (rel) => !rel.split(path.sep).includes('cache'));
  const cards = [];
  for (const id of ['TOOL-0001', 'TOOL-0002']) {
    const cardPath = path.join(SOURCE, 'tools', 'calibration', `${id}-card.json`);
    if (!fs.existsSync(cardPath)) {
      console.error(`refused: --with-core-tools needs tools/calibration/${id}-card.json`);
      process.exit(1);
    }
    const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
    writeJson(path.join('tools', 'cards', `${id}.json`), card);
    cards.push(id);
  }
  writeJson('tools/registry.json', { schema: 'drwho.tool_registry.v1', tools: cards });
  coreTools = cards;
}

/* ---------- 8. 使用说明 ---------- */
writeText('README.md', `# DrWHO workspace（自举生成）

本目录由 \`scripts/init-workspace.mjs\` 生成：干净的处境底座，不含任何历史 campaign 工件。
能力由 \`${withCoreTools ? '核心工具（TOOL-0001/0002）' : '空工具库（可后续登记）'}\` 起步。

## 验证

\`\`\`powershell
node scripts/judge.mjs          # 期望 PASS
node scripts/test-judge.mjs     # 期望 must-fail 全抓、基线零误报
node scripts/registry.mjs list  # 期望 ${coreTools.length ? coreTools.join(', ') : '(空)'}
\`\`\`

## 开始

1. 在 DSH 中把本目录作为工作目录打开，规则见 \`AGENTS.md\`。
2. \`create_goal\` 立目标 → 写 \`ledger/commitments/C-xxxx.json\` → \`team_task_create\` 建任务。
3. 任何实证 campaign 必须先交 \`sources/scout/<campaign>-scout.json\` 覆盖账本。
`);

console.log(`DrWHO workspace initialized -> ${TARGET}`);
console.log(`  source: ${SOURCE}`);
console.log(`  files written: ${written}`);
console.log(`  core tools: ${withCoreTools ? coreTools.join(', ') : '(none; use --with-core-tools)'}`);
console.log('  next: node scripts/judge.mjs');
