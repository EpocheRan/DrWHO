#!/usr/bin/env node
/**
 * v8 张力池（tension.mjs）。
 *
 * 四本债/裂缝/边界/到期预言 → notebook/TENSIONS.md（**Markdown，不是 JSON**）。
 * 这里的扫描是确定性的只读投影：只列出「未竟之问的引力」摘要，
 * judge 不校验该文件的正确性（避免再长出一道死门）。
 *
 * 用法：node scripts/discovery/tension.mjs --root <ws> [--out <path>] [--print]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, readJsonSafe, readText } from '../lib.mjs';
import { resolveCliWorkspace } from '../core/workspace.mjs';

const KIND_DIRS = [
  ['debt', 'ledger/debts', /^D-[0-9]{4}\.json$/],
  ['crack', 'map/cracks', /^CR-[0-9]{4}\.json$/],
  ['boundary', 'map/boundaries', /^B-[0-9]{4}\.json$/],
  ['prediction', 'ledger/predictions', /^PR-[0-9]{4}\.json$/],
];

function listDocs(ws, relDir, pattern) {
  const dir = path.join(ws, relDir);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!pattern.test(name)) continue;
    const doc = readJsonSafe(path.join(dir, name));
    if (doc) out.push({ file: `${relDir}/${name}`, doc });
  }
  return out;
}

function weightOf(kind, doc, now) {
  if (kind === 'debt') return doc.status === 'open' ? 3 : 0;
  if (kind === 'crack') return doc.status === 'open' ? 3 : doc.status === 'bridged' ? 1 : 0;
  if (kind === 'boundary') return doc.status === 'open' ? 2 : 0;
  if (kind === 'prediction') {
    const due = doc.due_date ? Date.parse(doc.due_date) : null;
    return due !== null && due <= now ? 3 : 1;
  }
  return 0;
}

/**
 * 扫描工作区，生成张力池行（确定性排序：weight 降序 → id）。
 * @returns {Array<{id:string, kind:string, ref:string, study:string, weight:number}>}
 */
export function scanTensionPool(ws, now = Date.now()) {
  const rows = [];
  for (const [kind, relDir, pattern] of KIND_DIRS) {
    for (const { file, doc } of listDocs(ws, relDir, pattern)) {
      const weight = weightOf(kind, doc, now);
      if (weight <= 0) continue;
      const id = doc.debt_id || doc.crack_id || doc.boundary_id || doc.prediction_id
        || path.basename(file, '.json');
      const study = doc.campaign_id || doc.study_id || doc.family_id || (Array.isArray(doc.refs) ? doc.refs[0] : '') || '';
      rows.push({ id, kind, ref: file, study: String(study), weight });
    }
  }
  return rows.sort((a, b) => (b.weight - a.weight) || a.id.localeCompare(b.id));
}

export function renderTensionPool(rows) {
  const lines = [
    '# TENSIONS',
    '',
    '> 由 `scripts/discovery/tension.mjs` 从四本债（debts / cracks / boundaries / predictions）只读投影生成。',
    '> 这里只列「未竟之问的引力」，不是结案障碍，也不是证据。',
    '',
    '| id | kind | ref | study | weight |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) lines.push(`| ${row.id} | ${row.kind} | ${row.ref} | ${row.study} | ${row.weight} |`);
  lines.push('');
  return lines.join('\n');
}

export function writeTensionPool(ws, { outRel = 'notebook/TENSIONS.md', now = Date.now() } = {}) {
  const rows = scanTensionPool(ws, now);
  const text = renderTensionPool(rows);
  const out = path.join(ws, outRel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text, 'utf8');
  return { rows, out, text };
}

function main() {
  const args = process.argv.slice(2);
  const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  let WS;
  try { WS = resolveCliWorkspace({ rootArg: valueOf('--root'), engineRoot: ROOT }); }
  catch (error) { console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`); process.exit(2); }
  if (args.includes('--print')) {
    process.stdout.write(renderTensionPool(scanTensionPool(WS)));
    process.exit(0);
  }
  const result = writeTensionPool(WS, { outRel: valueOf('--out') || 'notebook/TENSIONS.md' });
  console.log(`tension pool: ${result.rows.length} open tensions -> ${result.out}`);
  process.exit(0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main();
