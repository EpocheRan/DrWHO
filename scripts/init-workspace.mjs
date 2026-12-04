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
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadReleaseManifest, verifyReleaseManifest } from './core/workspace.mjs';
import { readJsonSafe } from './lib.mjs';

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

/* ---------- 1. 单一 release manifest：规则、契约、引擎与工具 ---------- */
let releaseManifest;
try {
  releaseManifest = loadReleaseManifest(SOURCE);
  const problems = verifyReleaseManifest(SOURCE, releaseManifest);
  if (problems.length > 0) throw new Error(problems.join('\n  - '));
} catch (error) {
  console.error(`refused: source release manifest is not usable:\n  - ${error.message}`);
  process.exit(1);
}
for (const entry of releaseManifest.files) {
  if (!copyFile(entry.path)) {
    console.error(`refused: release manifest lists missing source file ${entry.path}`);
    process.exit(1);
  }
}
if (!copyFile('release/manifest.json')) {
  console.error('refused: source release/manifest.json missing');
  process.exit(1);
}

/* ---------- 3. 目录树（空目录用 .gitkeep 保形） ---------- */
const DIRS = [
  'audit', 'campaign', 'docs', 'domains', 'evidence', 'failures', 'history', 'hypotheses', 'inferences', 'judge', 'judge/freeze-tickets', 'judge/prefreeze-reviews', 'kills',
  'hypotheses/drafts', 'hypotheses/matrices', 'hypotheses/spec',
  'ledger/commitments', 'ledger/debts', 'ledger/jumps', 'ledger/predictions',
  'map/boundaries', 'map/bridges', 'map/cracks', 'map/external', 'map/fingerprints', 'map/spaces',
  'probes', 'probes/phase0', 'sources', 'sources/raw', 'sources/recon', 'sources/scout',
  'team/tasks', 'tools/calibration', 'tools/cards', 'tools/sandbox',
  'writing', 'writing/review',
  // v8：哲人院科学私域（Markdown/探针）+ 书记处回执目录。
  'notebook', 'notebook/figures', 'notebook/observations', 'notebook/clerk', 'notebook/review',
];
for (const d of DIRS) {
  ensureDir(d);
  const p = path.join(TARGET, d);
  if (fs.readdirSync(p).length === 0) writeText(path.join(d, '.gitkeep'), '');
}

/* ---------- 4. 仓库卫生文件由 release manifest 复制；此处只兜底检查 ---------- */
for (const rel of ['.gitignore', '.gitattributes']) {
  if (!fs.existsSync(path.join(TARGET, rel))) {
    console.error(`refused: release manifest did not install ${rel}`);
    process.exit(1);
  }
}

/* ---------- 5. 团队与账本初始态 ---------- */
writeJson('team/manifest.json', {
  schema: 'drwho.team_manifest.v1',
  project: 'DrWHO',
  runtime: 'DeepSeek Harness',
  version: '8.0.1',
  spec: 'EpistemeLab v8.0.1',
  roles: {
    Lead: ['ledger/', 'team/', 'writing/'],
    Builder: ['scripts/', 'schemas/', 'domains/'],
    MapKeeper: ['map/', 'notebook/'],
    Abducer: ['hypotheses/'],
    Experimenter: ['probes/', 'sources/raw/', 'sources/scout/', 'sources/', 'evidence/', 'inferences/'],
    Skeptic: ['kills/'],
    Reader: ['writing/review/'],
    Toolsmith: ['tools/sandbox/'],
    Calibrator: ['tools/calibration/'],
    Scout: ['sources/scout/', 'sources/recon/'],
    PreFreezeAuditor: ['judge/prefreeze-reviews/'],
    Auditor: ['audit/'],
    // v8 哲人院（只写 Markdown/探针，不写 JSON 契约）
    Philosopher: ['notebook/', 'writing/'],
    Explorer: ['notebook/observations/', 'probes/', 'sources/'],
    BridgeWeaver: ['notebook/', 'map/fingerprints/', 'map/bridges/'],
    Gadfly: ['notebook/review/'],
    Clerk: ['hypotheses/', 'ledger/', 'map/', 'sources/', 'evidence/', 'inferences/', 'kills/', 'writing/', 'notebook/clerk/'],
  },
  scripts: ['Judge', 'Historian', 'Registry', 'Predictions', 'ClerkPack'],
  independence: {
    skeptic_model: 'different-from-experimenter',
    skeptic_context: 'fresh-subagent',
    reader_not_author: true,
    enforce_heterogeneous_critic: true,
  },
  model_routing: {
    rule: '同一战役内 Skeptic / Reader / Gadfly 的 model_route 不得等于 Abducer / Experimenter / Philosopher / Explorer / BridgeWeaver；单路由环境必须在 board 上声明 degraded_single_model。',
    v8_roles: {
      builders: ['Philosopher', 'Explorer', 'BridgeWeaver'],
      critics: ['Gadfly', 'Reader'],
      clerk: 'low-cost model, never a builder or a critic',
    },
  },
});

writeJson('team/board.json', {
  schema: 'drwho.board.v2',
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
  declared: {
    campaign_id: 'idle',
    goal_id: 'goal-idle',
    policy: null,
    domain_id: null,
    sponsor_approvals: [],
  },
  derived: {
    source: 'ledger/debts + team/tasks + history settlements',
    generated_by: 'scripts/board.mjs reconcile',
  },
});
/* ---------- 6. 创世历史链与工作区身份 ---------- */
const workspaceId = 'ws-' + crypto.randomUUID();
writeText('history/events.jsonl', '');
writeJson('history/WORKSPACE.json', {
  schema: 'drwho.workspace_identity.v1',
  workspace_id: workspaceId,
  engine_commit: releaseManifest.engine_commit,
  engine_version: releaseManifest.engine_version,
  created_at: new Date().toISOString(),
});
writeJson('history/HEAD.json', {
  schema: 'drwho.history_head.v1',
  workspace_id: workspaceId,
  count: 0,
  head_hash: 'GENESIS',
  at: new Date().toISOString(),
});

/* ---------- 7. 核心工具注册由 manifest 中已复制的 registry 决定 ---------- */
const sourceRegistry = readJsonSafe(path.join(SOURCE, 'tools', 'registry.json')) || {};
const coreTools = Array.isArray(sourceRegistry.tools) ? sourceRegistry.tools : [];
if (withCoreTools) {
  // v7：保留 v2 快照的 entries/epoch —— 冻结票据的 allowed_tools 从这里取，
  // 丢 entries 会让 full-v641 的 freeze-campaign 签出无 allowed_tools 的票据（V7A-A）。
  writeJson('tools/registry.json', {
    schema: 'drwho.tool_registry.v2',
    epoch: sourceRegistry.epoch || sourceRegistry.registry_epoch || 'EPOCH-0',
    tools: coreTools,
    entries: Array.isArray(sourceRegistry.entries) ? sourceRegistry.entries : [],
    epoch_note: sourceRegistry.epoch_note || 'Registry entries pin immutable card/artifact/report bytes by epoch.',
  });
} else {
  // 无核心工具时也必须是合法的 v2 空册（historian/judge 都按 entries 读）。
  writeJson('tools/registry.json', {
    schema: 'drwho.tool_registry.v2',
    epoch: 'EPOCH-0',
    tools: [],
    entries: [],
  });
}

/* ---------- 8. 使用说明 ---------- */
writeText('README.md', `# DrWHO workspace（自举生成）

本目录由 \`scripts/init-workspace.mjs\` 生成：干净的处境底座，不含任何历史 campaign 工件。
能力由 \`${withCoreTools ? '核心工具（TOOL-0001..0004）' : '空工具库（可后续登记）'}\` 起步。

## 验证

\`\`\`powershell
node scripts/judge.mjs          # 期望 PASS
node scripts/test-judge.mjs     # 期望 must-fail 全抓、must-pass 零误报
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
