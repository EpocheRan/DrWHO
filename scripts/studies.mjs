#!/usr/bin/env node
/**
 * DrWHO research-library manager.
 *
 * Layout:
 *   ../DrWho-studies/
 *     campaigns/<study-id>/          self-contained DrWHO campaign workspaces
 *     explorations/<study-id>/       direct research, explicitly non-preregistered
 *     archives/<...>                 read-only historical workspaces
 *     shared-data/                   optional externally referenced data
 *
 * The command is intentionally small: it does not replace judge/historian and
 * never mutates an archived history chain.
 *
 * Usage:
 *   node scripts/studies.mjs init <id> --kind campaign|exploration [--from <id>] [--title <text>]
 *   node scripts/studies.mjs list
 *   node scripts/studies.mjs verify <id>
 *   node scripts/studies.mjs archive <id> [--reason <text>]
 *   node scripts/studies.mjs dashboard
 *   node scripts/studies.mjs catalog
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { sePrior, mde80, powerAtTarget, powerBinary } from './power/mde.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const valueOf = (flag, fallback = null) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
};
const positions = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const command = positions[0] || 'list';

function findDefaultLibrary(engineRoot) {
  let cursor = path.resolve(engineRoot);
  for (let i = 0; i < 5; i++) {
    const parent = path.dirname(cursor);
    const base = path.basename(parent);
    if (['campaigns', 'explorations', 'archives'].includes(base)) return path.resolve(parent, '..');
    if (['campaigns', 'explorations', 'archives'].every((d) => fs.existsSync(path.join(cursor, d)))) return cursor;
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(engineRoot, '..', 'DrWho-studies');
}

const LIB = path.resolve(valueOf('--library') || process.env.DRWHO_STUDIES_DIR || findDefaultLibrary(ROOT));
const KINDS = { campaign: 'campaigns', exploration: 'explorations' };
const ARCHIVE_DIR = 'archives';

function inside(root, child) {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel === '' || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..');
}
function relLib(p) { return path.relative(LIB, p).split(path.sep).join('/'); }
function ensureInsideLibrary(p) {
  if (!inside(LIB, p)) throw new Error(`refused: path escapes ${LIB}: ${p}`);
  return p;
}
function ensureLibrary() {
  for (const d of ['campaigns', 'explorations', 'archives', 'shared-data']) {
    fs.mkdirSync(path.join(LIB, d), { recursive: true });
  }
}
function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}
function sha256Bytes(bytes) { return 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'); }
function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}
function runNode(script, argv, cwd = ROOT) {
  const proc = spawnSync(process.execPath, [script, ...argv], { cwd, encoding: 'utf8', timeout: 180000 });
  return { status: proc.status, stdout: proc.stdout || '', stderr: proc.stderr || '' };
}
function safeId(value) {
  const id = String(value || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$/.test(id)) throw new Error(`invalid study id: ${id}`);
  return id;
}
function reportPathFor(dir, study) {
  const candidates = [];
  if (study && typeof study.report === 'string') candidates.push(study.report);
  for (const sub of ['writing', 'report']) {
    const d = path.join(dir, sub);
    if (!fs.existsSync(d)) continue;
    const names = fs.readdirSync(d).sort().reverse();
    for (const name of names) if (/-report\.html$/.test(name) || /^report\.html$/.test(name)) candidates.push(path.join(sub, name));
    for (const name of names) if (/-onepager\.md$/.test(name) || /^REPORT\.md$/.test(name)) candidates.push(path.join(sub, name));
  }
  for (const c of candidates) {
    const abs = path.join(dir, c);
    if (fs.existsSync(abs)) return relLib(abs);
  }
  return null;
}
function studyInfo(dir, kind) {
  const study = readJsonSafe(path.join(dir, 'study.json'));
  const board = readJsonSafe(path.join(dir, 'team', 'board.json'));
  const workspace = readJsonSafe(path.join(dir, 'history', 'WORKSPACE.json'));
  const identity = workspace || readJsonSafe(path.join(dir, 'history', 'HEAD.json'));
  const id = (study && study.study_id) || (board && board.campaign_id && board.campaign_id !== 'idle' ? board.campaign_id : path.basename(dir));
  const judge = readJsonSafe(path.join(dir, 'judge', 'report.json'));
  const settlement = readJsonSafe(path.join(dir, 'writing', `${id}-settlement.json`));
  const discoveryReport = readJsonSafe(path.join(dir, 'writing', `${id}-discovery.json`));
  const v8Mode = board && board.discovery_mode;
  let status = study && study.status;
  if (!status || status === 'initialized') {
    if (settlement && (settlement.status === 'settled' || settlement.settled_at)) status = 'settled';
    else if (v8Mode === 'exploratory_open' && discoveryReport) status = 'exploratory';
    else if (judge) status = judge.status === 'pass' ? 'judged_pass' : 'judged_fail';
    else status = 'initialized';
  }
  const debts = [];
  for (const file of walkFiles(path.join(dir, 'ledger', 'debts')).filter((p) => /D-[0-9]{4}\.json$/.test(path.basename(p)))) {
    const d = readJsonSafe(file);
    if (d && d.status === 'open') debts.push({ id: d.debt_id, title: d.title || '', owner: d.owner_role || '' });
  }
  const predictions = [];
  for (const file of walkFiles(path.join(dir, 'ledger', 'predictions')).filter((p) => /PR-[0-9]{4}\.json$/.test(path.basename(p)))) {
    const d = readJsonSafe(file);
    if (d && d.status === 'pending') predictions.push({ id: d.prediction_id, due: d.due_date || '', family: d.family_id || '' });
  }
  const contrasts = new Set();
  let anomalies = 0;
  for (const file of walkFiles(path.join(dir, 'evidence')).filter((p) => /^CL-[0-9]{4}\.json$/.test(path.basename(p)))) {
    const d = readJsonSafe(file);
    if (!d) continue;
    if (d.contrast_key) contrasts.add(JSON.stringify(d.contrast_key));
    if (Array.isArray(d.inherited_anomalies)) anomalies += d.inherited_anomalies.length;
  }
  return {
    id,
    display_id: id,
    kind: (study && study.kind) || (kind === 'archive' ? 'campaign' : kind),
    archived: kind === 'archive',
    path: dir,
    rel_path: relLib(dir),
    title: (study && study.title) || (board && board.campaign_id) || path.basename(dir),
    status,
    preregistered: study ? study.preregistered === true : Boolean(workspace),
    workspace_id: identity && identity.workspace_id ? identity.workspace_id : null,
    campaign_id: (board && board.campaign_id) || null,
    board_state: (board && board.state) || null,
    judge_status: judge ? judge.status : null,
    judge_errors: judge && Array.isArray(judge.errors) ? judge.errors.length : null,
    report: reportPathFor(dir, study),
    debts,
    predictions,
    contrast_keys: contrasts.size,
    contrast_key_values: [...contrasts],
    design_anomalies: anomalies,
  };
}
function isWorkspace(dir) {
  return fs.existsSync(path.join(dir, 'history', 'WORKSPACE.json'))
    || fs.existsSync(path.join(dir, 'study.json'))
    || (fs.existsSync(path.join(dir, 'history', 'HEAD.json')) && fs.existsSync(path.join(dir, 'team', 'board.json')));
}
function activeDirs(kind) {
  const base = path.join(LIB, KINDS[kind]);
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => path.join(base, e.name))
    .filter(isWorkspace);
}
function archiveDirs() {
  const base = path.join(LIB, ARCHIVE_DIR);
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 4 || !fs.existsSync(dir)) return;
    if (isWorkspace(dir)) { out.push(dir); return; }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  };
  walk(base, 0);
  return out;
}
function discover() {
  const rows = [
    ...activeDirs('campaign').map((d) => studyInfo(d, 'campaign')),
    ...activeDirs('exploration').map((d) => studyInfo(d, 'exploration')),
    ...archiveDirs().map((d) => studyInfo(d, 'archive')),
  ];
  const seen = new Map();
  for (const row of rows) {
    const key = row.id;
    const group = seen.get(key) || [];
    group.push(row);
    seen.set(key, group);
  }
  for (const group of seen.values()) {
    if (group.length < 2) continue;
    for (const row of group) row.display_id = `${row.id} [${path.basename(row.path)}]`;
  }
  return rows.sort((a, b) => a.rel_path.localeCompare(b.rel_path));
}
function findRow(rows, query) {
  const q = String(query || '').replace(/\\/g, '/');
  return rows.find((r) => r.id === q || r.display_id === q || r.rel_path === q || path.basename(r.path) === q);
}
function aggregate(rows) {
  const debtMap = new Map();
  const predictionMap = new Map();
  for (const r of rows) {
    for (const d of r.debts) {
      const cur = debtMap.get(d.id);
      if (cur) { if (!cur.studies.includes(r.id)) cur.studies.push(r.id); }
      else debtMap.set(d.id, { ...d, study_id: r.id, studies: [r.id], path: r.rel_path });
    }
    for (const p of r.predictions) {
      const cur = predictionMap.get(p.id);
      if (cur) { if (!cur.studies.includes(r.id)) cur.studies.push(r.id); }
      else predictionMap.set(p.id, { ...p, study_id: r.id, studies: [r.id], path: r.rel_path });
    }
  }
  return {
    open_debts: [...debtMap.values()],
    pending_predictions: [...predictionMap.values()],
    contrast_keys: new Set(rows.flatMap((r) => r.contrast_key_values || [])).size,
    design_anomalies: rows.reduce((n, r) => n + r.design_anomalies, 0),
  };
}
function buildCatalog(rows) {
  return {
    schema: 'drwho.study_catalog.v1',
    generated_at: new Date().toISOString(),
    library: LIB,
    counts: {
      campaigns: rows.filter((r) => r.kind === 'campaign' && !r.archived).length,
      explorations: rows.filter((r) => r.kind === 'exploration' && !r.archived).length,
      archives: rows.filter((r) => r.archived).length,
      open_debts: aggregate(rows).open_debts.length,
      pending_predictions: aggregate(rows).pending_predictions.length,
    },
    studies: rows.map(({ path: _path, ...rest }) => rest),
    ...aggregate(rows),
  };
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function renderDashboard(catalog) {
  const rows = (kind, archived) => catalog.studies.filter((r) => r.kind === kind && r.archived === archived);
  const statusPill = (r) => {
    const label = r.archived ? `archived${r.judge_status ? ` · ${r.judge_status}` : ''}` : (r.judge_status || r.status);
    const cls = r.judge_status === 'pass' ? 'ok' : r.judge_status === 'fail' ? 'bad' : 'muted';
    return `<span class="pill ${cls}">${esc(label)}</span>`;
  };
  const table = (items) => items.length ? `<table><thead><tr><th>研究</th><th>状态</th><th>报告</th><th>未结债</th><th>路径</th></tr></thead><tbody>${items.map((r) => `<tr>
    <td><b>${esc(r.display_id)}</b><div class="muted">${esc(r.title)}</div></td>
    <td>${statusPill(r)}${r.judge_errors ? `<div class="muted">${r.judge_errors} error</div>` : ''}</td>
    <td>${r.report ? `<a href="${esc(r.report)}">打开</a>` : '<span class="muted">—</span>'}</td>
    <td>${r.debts.length ? r.debts.map((d) => esc(d.id)).join(', ') : '<span class="muted">—</span>'}</td>
    <td class="mono">${esc(r.rel_path)}</td>
  </tr>`).join('')}</tbody></table>` : '<p class="muted">暂无。</p>';
  const debtRows = catalog.open_debts.length ? `<table><thead><tr><th>债务</th><th>所属研究</th><th>标题</th></tr></thead><tbody>${catalog.open_debts.map((d) => `<tr><td class="mono">${esc(d.id)}</td><td>${esc(d.study_id)}</td><td>${esc(d.title)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">无未结债务。</p>';
  const predRows = catalog.pending_predictions.length ? `<table><thead><tr><th>预言</th><th>研究</th><th>到期</th></tr></thead><tbody>${catalog.pending_predictions.map((p) => `<tr><td class="mono">${esc(p.id)}</td><td>${esc(p.study_id)}</td><td>${esc(p.due)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">无待收预言。</p>';
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>DrWHO 研究库总览</title>
<style>
:root{--ink:#1b1b1b;--muted:#6c6c6c;--line:#e4dfd4;--paper:#f7f5ef;--blue:#1f4e79;--red:#a13d2d;--green:#3f6b4f}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:1120px;margin:0 auto;padding:36px 24px 70px}h1{font:700 32px/1.2 Georgia,"Noto Serif SC",serif;margin:0 0 8px}
.sub{color:var(--muted);margin:0 0 24px}.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:20px 0 30px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:13px}.num{font-size:24px;font-weight:750;color:var(--blue)}.lbl{font-size:12px;color:var(--muted)}
section{margin:28px 0} h2{font:700 20px/1.3 Georgia,"Noto Serif SC",serif;border-bottom:1px solid var(--ink);padding-bottom:6px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);font-size:13px}th{background:#f0ede5;text-align:left;padding:8px}td{padding:8px;border-top:1px solid #eee9df;vertical-align:top}
.mono{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#555}.muted{color:var(--muted);font-size:11px}
.pill{display:inline-block;padding:1px 7px;border-radius:99px;font-size:11px;font-weight:650}.pill.ok{background:#e2efe5;color:#2f5a3d}.pill.bad{background:#f7e2dd;color:#8d3324}.pill.muted{background:#ececeb;color:#4b4b4b}
a{color:var(--blue);text-decoration:none}a:hover{text-decoration:underline}.footer{margin-top:44px;border-top:1px solid var(--line);padding-top:12px;font-size:12px;color:var(--muted)}
@media(max-width:800px){.cards{grid-template-columns:repeat(2,1fr)}main{padding:22px 14px}}
</style></head><body><main>
<div class="muted">DrWHO · research library</div><h1>研究库总览</h1>
<p class="sub">${esc(LIB)}<br>生成于 ${esc(catalog.generated_at)}。campaign 受 judge/historian 约束；exploration 明确非预注册；archive 只读，勿改链。</p>
<div class="cards">
<div class="card"><div class="num">${catalog.counts.campaigns}</div><div class="lbl">进行中 campaign</div></div>
<div class="card"><div class="num">${catalog.counts.explorations}</div><div class="lbl">exploration</div></div>
<div class="card"><div class="num">${catalog.counts.archives}</div><div class="lbl">archive</div></div>
<div class="card"><div class="num">${catalog.counts.open_debts}</div><div class="lbl">未结债务</div></div>
<div class="card"><div class="num">${catalog.counts.pending_predictions}</div><div class="lbl">待收预言</div></div>
</div>
<section><h2>进行中的 campaign</h2>${table(rows('campaign', false))}</section>
<section><h2>Explorations（非预注册）</h2>${table(rows('exploration', false))}</section>
<section><h2>Archives（只读）</h2>${table(rows('campaign', true).concat(rows('exploration', true)))}</section>
<section><h2>未结债务</h2>${debtRows}</section>
<section><h2>待收预言</h2>${predRows}</section>
<div class="footer">由 <code>scripts/studies.mjs</code> 生成；不要手改 catalog.json / dashboard.html。Contrast keys：${catalog.contrast_keys} · design anomalies：${catalog.design_anomalies}。</div>
</main></body></html>
`;
}
function writeCatalog(rows = discover()) {
  ensureLibrary();
  const catalog = buildCatalog(rows);
  writeJson(path.join(LIB, 'catalog.json'), catalog);
  fs.writeFileSync(path.join(LIB, 'dashboard.html'), renderDashboard(catalog), 'utf8');
  return catalog;
}
function printRows(rows) {
  if (!rows.length) { console.log('(no studies)'); return; }
  console.log('ID'.padEnd(34) + 'KIND'.padEnd(13) + 'STATUS'.padEnd(15) + 'JUDGE'.padEnd(9) + 'PATH');
  for (const r of rows) console.log(String(r.display_id).padEnd(34) + String(r.kind).padEnd(13) + String(r.status).padEnd(15) + String(r.judge_status || '-').padEnd(9) + r.rel_path);
}
function copyInherited(target, source, force) {
  const copied = [];
  for (const sub of ['map/spaces', 'map/cracks', 'map/boundaries', 'ledger/debts']) {
    const srcDir = path.join(source.path, sub);
    if (!fs.existsSync(srcDir)) continue;
    const names = fs.readdirSync(srcDir).filter((n) => n.endsWith('.json'));
    for (const name of names) {
      const src = path.join(srcDir, name);
      if (sub === 'ledger/debts') {
        const d = readJsonSafe(src);
        if (!d || d.status !== 'open') continue;
      }
      const dst = path.join(target, sub, name);
      if (fs.existsSync(dst) && !force) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      copied.push(`${sub}/${name}`);
    }
  }
  writeJson(path.join(target, 'inheritance.json'), {
    schema: 'drwho.inheritance.v1',
    from_study: source.id,
    from_path: source.rel_path,
    copied_at: new Date().toISOString(),
    copied,
  });
  if (copied.some((p) => p.startsWith('ledger/debts/'))) {
    runNode(path.join(ROOT, 'scripts', 'board.mjs'), ['reconcile', '--write', '--root', target], target);
  }
  return copied;
}
function designRecordFor(study, row) {
  if (study && study.design && typeof study.design === 'object' && study.design.sha256) {
    return { record: study.design, legacy: false };
  }
  const legacy = readJsonSafe(path.join(row.path, 'results', 'design-hash.json'));
  if (legacy && legacy.sha256) {
    return { record: { path: legacy.design || 'DESIGN.md', sha256: legacy.sha256, bytes: legacy.bytes }, legacy: true };
  }
  return { record: null, legacy: false };
}

function verifyExploration(row) {
  const errors = [];
  const warnings = [];
  const study = readJsonSafe(path.join(row.path, 'study.json'));
  if (!study) {
    return { ok: false, errors: ['study.json missing or invalid'], warnings };
  }
  const dr = designRecordFor(study, row);
  if (!dr.record) {
    errors.push('design_hash_missing — run `studies design lock <id>`');
  } else {
    const designRel = dr.record.path || 'DESIGN.md';
    const designFile = path.join(row.path, designRel);
    if (!fs.existsSync(designFile)) {
      errors.push(`DESIGN.md missing at ${designRel}`);
    } else {
      const bytes = fs.readFileSync(designFile);
      const sha = sha256Bytes(bytes);
      if (sha !== dr.record.sha256) errors.push(`design_byte_drift: sha256 ${sha} != recorded ${dr.record.sha256}`);
      if (typeof dr.record.bytes === 'number' && bytes.length !== dr.record.bytes) {
        errors.push(`design_byte_drift: bytes ${bytes.length} != recorded ${dr.record.bytes}`);
      }
      if (dr.legacy) warnings.push('legacy_design_hash — run `studies design lock <id>` to adopt study.json v2');
      if (Array.isArray(study.design_history) && study.design_history.some((h) => h && h.rebased_at)) {
        warnings.push('design_rebaselined — history contains an explicit rebaseline record');
      }
    }
  }
  for (const file of walkFiles(path.join(row.path, 'evidence')).filter((p) => /^CL-[0-9]{4}\.json$/.test(path.basename(p)))) {
    const doc = readJsonSafe(file);
    if (doc && doc.status === 'verified') errors.push(`exploration_claimed_verified: ${path.relative(row.path, file)}`);
  }
  if (fs.existsSync(path.join(row.path, 'judge', 'freeze-tickets'))) errors.push('exploration_must_not_freeze — promote to a campaign first');
  return { ok: errors.length === 0, errors, warnings };
}

function designLock() {
  const id = positions[2];
  if (!id) throw new Error('usage: node scripts/studies.mjs design lock <exp-id> [--force --reason <text>] [--library <dir>]');
  const rows = discover();
  const row = findRow(rows, id);
  if (!row) throw new Error(`study not found: ${id}`);
  if (row.kind !== 'exploration') throw new Error('design lock is only valid for explorations');
  const study = readJsonSafe(path.join(row.path, 'study.json')) || { schema: 'drwho.study.v2', study_id: id };
  const designFile = path.join(row.path, 'DESIGN.md');
  if (!fs.existsSync(designFile)) throw new Error(`DESIGN.md missing: ${path.relative(LIB, designFile)}`);
  const bytes = fs.readFileSync(designFile);
  const sha = sha256Bytes(bytes);
  const force = args.includes('--force');
  const reason = valueOf('--reason', 'explicit rebaseline');
  const existing = study.design;
  study.design_history = Array.isArray(study.design_history) ? study.design_history : [];
  if (existing && existing.sha256 && existing.sha256 !== sha) {
    if (!force) throw new Error(`design_hash_conflict: current ${sha} != recorded ${existing.sha256} (use --force --reason to rebaseline)`);
    study.design_history.push({ ...existing, detected_at: new Date().toISOString(), rebased_at: new Date().toISOString(), reason });
    console.log(`design rebaselined: ${existing.sha256} -> ${sha} (history kept)`);
  }
  study.schema = 'drwho.study.v2';
  study.design = { path: 'DESIGN.md', sha256: sha, bytes: bytes.length, recorded_at: new Date().toISOString(), recorded_before_outcomes: true };
  study.design_history = study.design_history;
  study.outcome_inspected = Array.isArray(study.outcome_inspected) ? study.outcome_inspected : [];
  study.exploratory_finding = true;
  writeJson(path.join(row.path, 'study.json'), study);
  console.log(`design locked: ${row.display_id} ${sha} (${bytes.length} bytes)`);
}

function regimePower(regime) {
  const p = regime.power_inputs || regime;
  const metric = regime.metric_kind || 'continuous_mean';
  const input = {
    metric_kind: metric,
    n1: p.n1,
    n2: p.n2,
    sigma_prior: p.sigma_prior,
    p0: p.p0,
  };
  const se = sePrior(input);
  const mde = mde80(input);
  const theta = Math.abs(regime.theta_target || p.theta_target || 0);
  if (!(theta > 0)) throw new Error(`promotion_power_inputs_missing: regime ${regime.regime_id} theta_target`);
  const power = metric === 'binary_event_rate'
    ? powerBinary({ p0: p.p0, theta_target: theta, n1: p.n1, n2: p.n2 })
    : powerAtTarget({ theta_target: theta, se });
  return { regime_id: regime.regime_id, se_prior: se, mde80: mde, theta_target: theta, power_at_target: power };
}

function promoteStudy() {
  const expId = positions[1];
  const targetId = valueOf('--to');
  const specPath = valueOf('--spec');
  if (!expId || !targetId || !specPath) {
    throw new Error('usage: node scripts/studies.mjs promote <exp-id> --to <camp-id> --spec <hypothesis_spec.json> [--title <text>]');
  }
  const rows = discover();
  const source = findRow(rows, expId);
  if (!source) throw new Error(`study not found: ${expId}`);
  if (source.kind !== 'exploration') throw new Error('promote source must be an exploration');
  const sourceStudy = readJsonSafe(path.join(source.path, 'study.json'));
  const sourceVerify = verifyExploration(source);
  if (!sourceVerify.ok) throw new Error(`source exploration is not promotion-eligible:\n  - ${sourceVerify.errors.join('\n  - ')}`);

  const spec = readJsonSafe(path.resolve(specPath));
  if (!spec || spec.schema !== 'drwho.hypothesis_spec.v1') throw new Error('spec must be drwho.hypothesis_spec.v1');
  if (spec.campaign_id !== targetId) throw new Error(`spec campaign_id ${spec.campaign_id} != --to ${targetId}`);
  const regimes = Array.isArray(spec.regimes) ? spec.regimes : [];
  const inspected = new Set((Array.isArray(sourceStudy?.outcome_inspected) ? sourceStudy.outcome_inspected : []).map((x) => x.dataset_id));
  const targetRegimes = regimes.filter((r) => r.reachability === 'exists_now' && r.prior_basis_only !== true);
  const exposed = targetRegimes.map((r) => r.dataset_id).filter((ds) => inspected.has(ds));
  if (exposed.length > 0) {
    throw new Error(`promotion_uses_exposed_outcome: ${exposed.join(', ')} was already inspected in ${source.display_id}; mark it prior_basis_only or choose a hold-out`);
  }
  if (regimes.length < 2) throw new Error('spec needs at least 2 regimes');
  const powers = targetRegimes.map((r) => {
    try {
      return regimePower(r);
    } catch (error) {
      throw new Error(`promotion_power_inputs_missing: ${r.regime_id} (${error.code || error.message})`);
    }
  });
  const underpowered = powers.filter((p) => p.power_at_target < 0.80);
  if (underpowered.length > 0) {
    throw new Error(`promotion_underpowered: ${underpowered.map((p) => `${p.regime_id}=${p.power_at_target.toFixed(3)}`).join(', ')} (< 0.80)`);
  }

  ensureLibrary();
  const target = ensureInsideLibrary(path.join(LIB, KINDS.campaign, targetId));
  if (fs.existsSync(target)) throw new Error(`refused: campaign workspace already exists: ${target}`);
  const init = runNode(path.join(ROOT, 'scripts', 'init-workspace.mjs'), ['--target', target, '--with-core-tools']);
  if (init.status !== 0) throw new Error(`init-workspace failed (exit ${init.status}): ${init.stderr || init.stdout}`);

  const boardPath = path.join(target, 'team', 'board.json');
  const board = readJsonSafe(boardPath);
  Object.assign(board, {
    campaign_id: targetId,
    goal_id: spec.goal_id || `goal-${targetId}`,
    campaign_policy: spec.campaign_policy || 'full-v641',
    domain_id: spec.domain_id || sourceStudy?.domain_id || null,
    requires_scout: false,
  });
  writeJson(boardPath, board);
  const gov = runNode(path.join(ROOT, 'scripts', 'campaign', 'create-governance.mjs'), ['--root', target]);
  if (gov.status !== 0) throw new Error(`create-governance failed: ${gov.stderr || gov.stdout}`);

  const design = designRecordFor(sourceStudy, source);
  const specAbs = path.resolve(specPath);
  const specRel = path.posix.join('hypotheses', 'spec', `${targetId}.json`);
  fs.mkdirSync(path.join(target, 'hypotheses', 'spec'), { recursive: true });
  fs.copyFileSync(specAbs, path.join(target, specRel));
  const study = {
    schema: 'drwho.study.v2',
    study_id: targetId,
    title: valueOf('--title', targetId),
    kind: 'campaign',
    preregistered: true,
    status: 'initialized',
    created_at: new Date().toISOString(),
    report: null,
    design: design.record,
    promoted_from: {
      study_id: source.id,
      rel_path: source.rel_path,
      design_sha256: design.record ? design.record.sha256 : null,
      promoted_at: new Date().toISOString(),
    },
    prior_basis: (Array.isArray(sourceStudy?.outcome_inspected) ? sourceStudy.outcome_inspected : []).map((x) => ({
      dataset_id: x.dataset_id, role: 'background_prior_only', inspected_at: x.inspected_at || null,
    })),
    outcome_inspected: [],
  };
  writeJson(path.join(target, 'study.json'), study);
  writeJson(path.join(target, 'campaign', 'promotion.json'), {
    schema: 'drwho.promotion.v1',
    campaign_id: targetId,
    source_study: source.id,
    source_design_sha256: design.record ? design.record.sha256 : null,
    spec_path: specRel,
    spec_sha256: sha256Bytes(fs.readFileSync(specAbs)),
    holdout_contrasts: targetRegimes.map((r) => ({ dataset_id: r.dataset_id, regime_id: r.regime_id })),
    outcome_exposed_datasets: [...inspected],
    prior_basis: study.prior_basis,
    power_report: powers,
    approved_at: new Date().toISOString(),
  });
  copyInherited(target, source, false);
  writeCatalog();
  console.log(`promoted ${source.display_id} -> ${targetId}`);
  console.log(`  holdout regimes: ${targetRegimes.map((r) => r.regime_id).join(', ')}`);
  console.log(`  min power: ${Math.min(...powers.map((p) => p.power_at_target)).toFixed(3)}`);
}


function initStudy() {
  const id = safeId(positions[1]);
  const kind = valueOf('--kind', 'campaign');
  if (!KINDS[kind]) throw new Error('--kind must be campaign or exploration');
  const title = valueOf('--title', id);
  ensureLibrary();
  const target = ensureInsideLibrary(path.join(LIB, KINDS[kind], id));
  if (fs.existsSync(target) && kind === 'campaign') throw new Error(`refused: campaign workspace already exists: ${target}`);
  if (fs.existsSync(target) && kind === 'exploration' && !args.includes('--force')) throw new Error(`refused: exploration exists (use --force): ${target}`);
  if (kind === 'campaign') {
    const proc = runNode(path.join(ROOT, 'scripts', 'init-workspace.mjs'), ['--target', target, '--with-core-tools']);
    if (proc.status !== 0) throw new Error(`init-workspace failed (exit ${proc.status}): ${proc.stderr || proc.stdout}`);
    writeJson(path.join(target, 'study.json'), {
      schema: 'drwho.study.v1', study_id: id, title, kind: 'campaign',
      preregistered: true, status: 'initialized', created_at: new Date().toISOString(),
      report: null,
    });
  } else {
    for (const d of ['data', 'scripts', 'results', 'report']) fs.mkdirSync(path.join(target, d), { recursive: true });
    writeJson(path.join(target, 'study.json'), {
      schema: 'drwho.study.v2', study_id: id, title, kind: 'exploration',
      preregistered: false, status: 'active', created_at: new Date().toISOString(),
      report: null, design: null, design_history: [], outcome_inspected: [], exploratory_finding: true,
      promoted_to: null,
    });
  }
  const fromId = valueOf('--from');
  if (fromId) {
    const rows = discover();
    const source = findRow(rows, fromId);
    if (!source) throw new Error(`--from study not found: ${fromId}`);
    const copied = copyInherited(target, source, args.includes('--force'));
    console.log(`inherited ${copied.length} artifact(s) from ${source.rel_path}`);
  }
  console.log(`initialized ${kind}: ${id}`);
  console.log(`  path: ${target}`);
  writeCatalog();
}
function verifyStudy(row) {
  if (row.kind === 'exploration') {
    const result = verifyExploration(row);
    console.log(`exploration ${row.display_id}: ${result.ok ? 'ok' : 'FAIL'}${result.errors.length ? ` (${result.errors.length} error(s))` : ''}`);
    for (const e of result.errors) console.log(`  - ${e}`);
    return { ok: result.ok, errors: result.errors, judge: null, historian: null };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-studies-verify-'));
  const reportPath = path.join(tmp, 'judge-report.json');
  const judge = runNode(path.join(ROOT, 'scripts', 'judge.mjs'), ['--root', row.path, '--report', reportPath]);
  const report = readJsonSafe(reportPath);
  const hist = runNode(path.join(ROOT, 'scripts', 'historian.mjs'), ['verify', '--root', row.path]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`campaign ${row.display_id}: judge=${judge.status}${report && report.status ? ` (${report.status})` : ''} historian=${hist.status}`);
  if (judge.status !== 0) {
    for (const err of (report && report.errors) || []) console.log(`  - ${String(err).slice(0, 240)}`);
  }
  return { ok: judge.status === 0 && hist.status === 0, judge, historian: hist, report };
}
function archiveStudy() {
  const rows = discover();
  const row = findRow(rows, positions[1]);
  if (!row) throw new Error(`study not found: ${positions[1]}`);
  if (row.archived) throw new Error(`already archived: ${row.rel_path}`);
  if (row.kind !== 'campaign' && row.kind !== 'exploration') throw new Error('only campaign/exploration can be archived');
  const target = ensureInsideLibrary(path.join(LIB, ARCHIVE_DIR, row.id));
  if (fs.existsSync(target)) throw new Error(`archive target exists: ${target}`);
  const verification = row.kind === 'campaign' ? verifyStudy(row) : { ok: true, judge: null, historian: null };
  const files = walkFiles(row.path);
  const inventory = files.map((f) => ({ path: path.relative(row.path, f).split(path.sep).join('/'), bytes: fs.statSync(f).size, sha256: sha256Bytes(fs.readFileSync(f)) }));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(row.path, target);
  const note = {
    schema: 'drwho.archive_note.v1',
    archive_id: row.id,
    kind: row.kind,
    archived_at: new Date().toISOString(),
    reason: valueOf('--reason', 'manual archive through scripts/studies.mjs'),
    source_rel_path: row.rel_path,
    archive_rel_path: relLib(target),
    judge_status: verification.judge ? verification.judge.status : null,
    historian_status: verification.historian ? verification.historian.status : null,
    judge_pass_required: false,
    inventory_count: inventory.length,
    inventory_sha256: sha256Bytes(Buffer.from(JSON.stringify(inventory))),
    inventory,
  };
  const notePath = path.join(LIB, ARCHIVE_DIR, `${row.id}.archive.json`);
  if (fs.existsSync(notePath)) throw new Error(`archive note exists: ${notePath}`);
  writeJson(notePath, note);
  console.log(`archived ${row.id} -> ${target}`);
  console.log(`  judge=${note.judge_status} historian=${note.historian_status} files=${inventory.length}`);
  writeCatalog();
}
function listStudies() {
  ensureLibrary();
  const rows = discover();
  printRows(rows);
  writeCatalog(rows);
}
function dashboard() {
  ensureLibrary();
  const catalog = writeCatalog();
  console.log(`catalog: ${path.join(LIB, 'catalog.json')}`);
  console.log(`dashboard: ${path.join(LIB, 'dashboard.html')}`);
  console.log(`campaigns=${catalog.counts.campaigns} explorations=${catalog.counts.explorations} archives=${catalog.counts.archives} open_debts=${catalog.counts.open_debts}`);
}
try {
  if (command === 'init') initStudy();
  else if (command === 'list') listStudies();
  else if (command === 'verify') {
    ensureLibrary();
    const row = findRow(discover(), positions[1]);
    if (!row) throw new Error(`study not found: ${positions[1]}`);
    const result = verifyStudy(row);
    process.exit(result.ok ? 0 : 1);
  } else if (command === 'archive') archiveStudy();
  else if (command === 'design') {
    if (positions[1] !== 'lock') throw new Error('usage: node scripts/studies.mjs design lock <exp-id> [--force --reason <text>]');
    designLock();
  } else if (command === 'promote') promoteStudy();
  else if (command === 'dashboard') dashboard();
  else if (command === 'catalog') {
    ensureLibrary();
    const catalog = writeCatalog();
    console.log(JSON.stringify(catalog.counts));
  } else {
    console.error('usage: node scripts/studies.mjs <init|list|verify|archive|design lock|promote|dashboard|catalog> ...');
    process.exit(2);
  }
} catch (error) {
  console.error(`studies: ${error.message}`);
  process.exit(1);
}
