#!/usr/bin/env node
/**
 * 预言账本巡检器（v6.2 改造五）。
 *
 * 用法：
 *   node scripts/predictions.mjs list                 # 列出全部预言卡
 *   node scripts/predictions.mjs due [--date 2028-12-01] [--root <ws>]
 *                                                    # 列出待收账（due_date <= 今天，status=pending）
 *   node scripts/predictions.mjs verify               # 结构自检（judge 之外的第二道）
 *
 * due 会写 judge/predictions-due.json，供 DSH schedule_create 月度巡检直接消费：
 *   每月 1 日执行 `node scripts/predictions.mjs due`，把结果派给 Experimenter 收账。
 *
 * 退出码：0 = 正常（due 允许为空）；1 = 账本结构损坏。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, readJsonSafe, walk, rel, sha256, isSha256,
} from './lib.mjs';
import { resolveCliWorkspace } from './core/workspace.mjs';

const args = process.argv.slice(2);
const command = args[0] || 'list';
const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};
let WS;
try {
  WS = resolveCliWorkspace({ rootArg: valueOf('--root'), engineRoot: ROOT });
} catch (error) {
  console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`);
  process.exit(2);
}
const PRED_DIR = path.join(WS, 'ledger', 'predictions');

function loadAll() {
  const out = [];
  for (const file of walk(PRED_DIR, (p) => /^PR-[0-9]{4}\.json$/.test(path.basename(p)))) {
    const doc = readJsonSafe(file);
    if (!doc) { out.push({ file, doc: null }); continue; }
    out.push({ file, doc });
  }
  return out.sort((a, b) => String(a.doc?.due_date || '').localeCompare(String(b.doc?.due_date || '')));
}

const REQUIRED = ['schema', 'prediction_id', 'family_id', 'campaign_id', 'hypothesis_id', 'due_date',
  'metric_definition', 'authoritative_source', 'refute_condition', 'status'];

function verify(entries) {
  const errors = [];
  const ids = new Set();
  for (const { file, doc } of entries) {
    const where = rel(file, WS);
    if (!doc) { errors.push(`${where}: invalid JSON`); continue; }
    for (const key of REQUIRED) if (doc[key] === undefined || doc[key] === null) errors.push(`${where}: missing ${key}`);
    if (doc.prediction_id) {
      if (path.basename(file, '.json') !== doc.prediction_id) errors.push(`${where}: file name must be ${doc.prediction_id}.json`);
      if (ids.has(doc.prediction_id)) errors.push(`${where}: duplicate prediction_id`);
      ids.add(doc.prediction_id);
    }
    if (doc.due_date && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(doc.due_date)) errors.push(`${where}: due_date must be YYYY-MM-DD`);
    if (!['pending', 'hit', 'miss_falsified', 'void_source_changed'].includes(String(doc.status))) {
      errors.push(`${where}: status must be pending/hit/miss_falsified/void_source_changed`);
    }
    const hypothesis = path.join(WS, 'hypotheses', `${doc.hypothesis_id}.json`);
    if (!fs.existsSync(hypothesis)) errors.push(`${where}: hypothesis ${doc.hypothesis_id} does not exist`);
    if (typeof doc.metric_definition === 'string' && /[÷\/]/.test(doc.metric_definition) === false &&
        !/分子|分母|人数|比例|rate|ratio/i.test(doc.metric_definition)) {
      errors.push(`${where}: metric_definition must pin numerator/denominator (a prose prediction cannot be scored)`);
    }
  }
  return { errors, count: entries.length, ids };
}

function due(entries) {
  const today = valueOf('--date') || new Date().toISOString().slice(0, 10);
  const pending = entries.filter(({ doc }) => doc && doc.status === 'pending');
  const overdue = pending.filter(({ doc }) => String(doc.due_date) <= today);
  const upcoming = pending.filter(({ doc }) => String(doc.due_date) > today).sort((a, b) => String(a.doc.due_date).localeCompare(String(b.doc.due_date)));
  const families = new Map();
  for (const { doc } of entries) {
    if (!doc) continue;
    const fam = families.get(doc.family_id) || { total: 0, pending: 0, settled: 0, hit: 0, miss: 0 };
    fam.total++;
    if (doc.status === 'pending') fam.pending++;
    else fam.settled++;
    if (doc.status === 'hit') fam.hit++;
    if (doc.status === 'miss_falsified') fam.miss++;
    families.set(doc.family_id, fam);
  }
  const report = {
    schema: 'drwho.prediction_due.v1',
    at: new Date().toISOString(),
    as_of: today,
    total: entries.length,
    pending: pending.length,
    due: overdue.map(({ doc }) => ({ prediction_id: doc.prediction_id, family_id: doc.family_id, due_date: doc.due_date, hypothesis_id: doc.hypothesis_id, authoritative_source: doc.authoritative_source })),
    upcoming: upcoming.slice(0, 20).map(({ doc }) => ({ prediction_id: doc.prediction_id, due_date: doc.due_date })),
    families: [...families.entries()].map(([id, v]) => ({ family_id: id, ...v })).sort((a, b) => a.family_id.localeCompare(b.family_id)),
    note: 'DSH 月度巡检：把 due 列表派给 Experimenter 收账；命中/证伪必须回填 settlement_evidence_ref 为 verified 护照。',
  };
  fs.mkdirSync(path.join(WS, 'judge'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'judge', 'predictions-due.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`predictions: ${report.total} total, ${report.pending} pending, ${overdue.length} due as of ${today}`);
  for (const d of report.due) console.log(`  due   ${d.prediction_id}  ${d.due_date}  family=${d.family_id}  source=${d.authoritative_source}`);
  for (const u of report.upcoming.slice(0, 5)) console.log(`  next  ${u.prediction_id}  ${u.due_date}`);
  for (const f of report.families) console.log(`  family ${f.family_id}: total=${f.total} pending=${f.pending} hit=${f.hit} miss=${f.miss}`);
  console.log('report: judge/predictions-due.json');
  return 0;
}

const entries = loadAll();
if (command === 'list') {
  console.log(`predictions: ${entries.length} card(s)`);
  for (const { doc } of entries) {
    if (!doc) continue;
    console.log(`  ${doc.prediction_id}  ${doc.status.padEnd(16)} ${doc.due_date}  ${doc.family_id}`);
  }
  process.exit(0);
} else if (command === 'due') {
  const check = verify(entries);
  if (check.errors.length) {
    for (const e of check.errors) console.error('  error ' + e);
    process.exit(1);
  }
  process.exit(due(entries));
} else if (command === 'verify') {
  const check = verify(entries);
  for (const e of check.errors) console.error('  error ' + e);
  console.log(`predictions: ${check.count} card(s), ${check.errors.length} error(s)`);
  process.exit(check.errors.length === 0 ? 0 : 1);
} else {
  console.error('usage: node scripts/predictions.mjs list|due|verify [--date YYYY-MM-DD] [--root <ws>]');
  process.exit(2);
}
