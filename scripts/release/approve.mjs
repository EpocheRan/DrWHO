#!/usr/bin/env node
/**
 * Record a human Sponsor approval for an archive manifest hash.
 *
 * v7.1（2026-12-03 Sponsor 指令）：release approval 必须建立在**一次完整实验**之上。
 * 因此本脚本现在要求 `--campaign <study-id>`，并在写批准件前核验：
 *   - 该战役在工作区/研究库中存在（campaigns 或 archives）；
 *   - 其 `judge/report.json` 为 pass（确定性裁判已过）；
 *   - 已有 settlement（`writing/*-settlement.json`，或 study.status === 'settled'）。
 * 批准件额外记录 experiment_basis，绑定被核验的战役与 settlement 哈希。
 *
 * This is an engine-side release record; it does not append to the research chain.
 *
 * usage:
 *   node scripts/release/approve.mjs --archive <zip> --sponsor <name> --scope <public|private-full> \
 *     --campaign <study-id> [--library <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib.mjs';

const args = process.argv.slice(2);
const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const archive = valueOf('--archive');
const sponsor = valueOf('--sponsor');
const scope = valueOf('--scope');
const campaign = valueOf('--campaign');
const libraryArg = valueOf('--library');
const outDirArg = valueOf('--out-dir');

function fail(message, code = 1) {
  console.error(`refused: ${message}`);
  process.exit(code);
}

if (!archive || !sponsor || !scope || !campaign) {
  console.error('usage: node scripts/release/approve.mjs --archive <zip> --sponsor <name> --scope <public|private-full> --campaign <study-id> [--library <dir>]');
  process.exit(2);
}
if (!['public', 'private-full'].includes(scope)) fail(`--scope must be public or private-full`, 2);

const manifestPath = path.resolve(archive) + '.manifest.json';
if (!fs.existsSync(manifestPath)) fail(`missing archive manifest ${manifestPath}`);
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

/* ---------- 1. 找到并被验证的“完整实验” ---------- */
const LIB = path.resolve(libraryArg || process.env.DRWHO_STUDIES_DIR || path.resolve(ROOT, '..', 'DrWho-studies'));
if (!fs.existsSync(LIB)) fail(`studies library missing: ${LIB}（release approval 需要一次已结算的完整战役）`);

function collectStudyDirs(root, depth = 0, out = []) {
  if (depth > 4 || !fs.existsSync(root)) return out;
  const studyFile = path.join(root, 'study.json');
  if (fs.existsSync(studyFile)) out.push(root);
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (['.git', 'node_modules', 'shared-data'].includes(entry.name)) continue;
    collectStudyDirs(path.join(root, entry.name), depth + 1, out);
  }
  return out;
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function findFinishedCampaign(studyId) {
  const dirs = collectStudyDirs(path.join(LIB, 'campaigns')).concat(collectStudyDirs(path.join(LIB, 'archives')));
  for (const dir of dirs) {
    const study = readJsonSafe(path.join(dir, 'study.json'));
    if (!study || study.study_id !== studyId || study.kind !== 'campaign') continue;
    const reportPath = path.join(dir, 'judge', 'report.json');
    const report = readJsonSafe(reportPath);
    if (!report || report.status !== 'pass') {
      return { error: `campaign_not_judged_pass: ${studyId} judge/report.json status=${report ? report.status : 'missing'}` };
    }
    const settlements = [];
    const walk = (d) => {
      if (!fs.existsSync(d)) return;
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/settlement.*\.json$/i.test(entry.name)) settlements.push(full);
      }
    };
    walk(path.join(dir, 'writing'));
    if (settlements.length === 0) {
      return { error: `campaign_not_settled: ${studyId} has no writing/*-settlement.json (status=${study.status || 'unknown'}); a release approval requires a completed experiment` };
    }
    const settlement = settlements[0] || null;
    return {
      dir,
      rel_path: path.relative(LIB, dir).split(path.sep).join('/'),
      study,
      report,
      settlement,
    };
  }
  return { error: `campaign_not_found: ${studyId} under ${LIB}` };
}

const found = findFinishedCampaign(campaign);
if (found.error) fail(`${found.error}（先跑完一次完整实验并结算，再签 release approval）`);

/* ---------- 2. 写批准件 ---------- */
const manifestHash = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex');
const id = `APPR-${new Date().toISOString().slice(0, 10)}-${manifestHash.slice(7, 15)}`;
const outDir = path.resolve(outDirArg || path.join(ROOT, 'release', 'approvals'));
fs.mkdirSync(outDir, { recursive: true });
const settlementText = found.settlement ? fs.readFileSync(found.settlement) : null;
const doc = {
  schema: 'drwho.release_approval.v1',
  id,
  archive_manifest_sha256: manifestHash,
  archive_kind: manifest.archive_kind,
  workspace_id: manifest.workspace_id,
  scope,
  sponsor,
  approved_at: new Date().toISOString(),
  basis: 'completed_campaign',
  experiment_basis: {
    study_id: campaign,
    rel_path: found.rel_path,
    judge_status: found.report.status,
    judge_report_sha256: 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(path.join(found.dir, 'judge', 'report.json'))).digest('hex'),
    settlement_ref: found.settlement ? path.relative(LIB, found.settlement).split(path.sep).join('/') : null,
    settlement_sha256: settlementText ? 'sha256:' + crypto.createHash('sha256').update(settlementText).digest('hex') : null,
    study_status: found.study.status || null,
  },
  note: 'Approval records the exact manifest hash and the completed-campaign basis; archive verify must be called with --expect-manifest-hash.',
};
fs.writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(`approval written: release/approvals/${id}.json`);
console.log(`  manifest ${manifestHash}`);
console.log(`  experiment basis ${found.rel_path} (judge=${found.report.status}, settlement=${doc.experiment_basis.settlement_ref || 'study.status=settled'})`);
