#!/usr/bin/env node
/**
 * PR-10C / Sponsor 指令（2026-12-03）：release approval 必须先有“完整实验”。
 * 测试 approve.mjs：无战役 / 未过判卷 / 未结算 → 拒绝；已结算 → 生成 approval 并绑定 experiment_basis。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release', 'approve.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-approve-test-'));
let failures = 0;
function check(ok, name, detail = '') {
  if (ok) console.log(`ok ${name}`);
  else { failures++; console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`); }
}
function writeJson(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
}
function runApprove(args) {
  const proc = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 60000 });
  return { status: proc.status, out: `${proc.stdout || ''}${proc.stderr || ''}` };
}

try {
  const lib = path.join(tmp, 'studies');
  const outDir = path.join(tmp, 'approvals');
  const campaignDir = path.join(lib, 'campaigns', 'pilot-camp');
  writeJson(path.join(campaignDir, 'study.json'), {
    schema: 'drwho.study.v2', study_id: 'pilot-camp', kind: 'campaign', preregistered: true, status: 'settled',
  });
  writeJson(path.join(campaignDir, 'judge', 'report.json'), { schema: 'drwho.judge_report.v2', status: 'pass', errors: [] });
  writeJson(path.join(campaignDir, 'writing', 'pilot-camp-settlement.json'), { schema: 'drwho.settlement.v1', status: 'settled' });
  const archive = path.join(tmp, 'pilot.zip');
  fs.writeFileSync(archive, 'zip-fixture');
  writeJson(`${archive}.manifest.json`, {
    schema: 'drwho.archive_manifest.v1', archive_kind: 'public', workspace_id: 'ws-pilot-fixture', files: [],
  });

  const baseArgs = ['--archive', archive, '--sponsor', 'Human Sponsor', '--scope', 'public', '--library', lib, '--out-dir', outDir];

  const usage = runApprove(['--archive', archive, '--sponsor', 'x', '--scope', 'public']);
  check(usage.status === 2, 'missing --campaign is a usage error', usage.out);

  const missing = runApprove([...baseArgs, '--campaign', 'no-such-campaign']);
  check(missing.status === 1 && /campaign_not_found/.test(missing.out), 'unknown campaign is refused', missing.out);

  writeJson(path.join(campaignDir, 'judge', 'report.json'), { schema: 'drwho.judge_report.v2', status: 'fail', errors: ['fixture'] });
  const red = runApprove([...baseArgs, '--campaign', 'pilot-camp']);
  check(red.status === 1 && /campaign_not_judged_pass/.test(red.out), 'campaign not judged pass is refused', red.out);

  writeJson(path.join(campaignDir, 'judge', 'report.json'), { schema: 'drwho.judge_report.v2', status: 'pass', errors: [] });
  fs.rmSync(path.join(campaignDir, 'writing', 'pilot-camp-settlement.json'));
  const unsettled = runApprove([...baseArgs, '--campaign', 'pilot-camp']);
  check(unsettled.status === 1 && /campaign_not_settled/.test(unsettled.out), 'unsettled campaign is refused', unsettled.out);

  writeJson(path.join(campaignDir, 'writing', 'pilot-camp-settlement.json'), { schema: 'drwho.settlement.v1', status: 'settled' });
  const ok = runApprove([...baseArgs, '--campaign', 'pilot-camp']);
  const files = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((n) => /^APPR-.*\.json$/.test(n)) : [];
  let doc = null;
  if (files.length === 1) doc = JSON.parse(fs.readFileSync(path.join(outDir, files[0]), 'utf8'));
  check(ok.status === 0 && files.length === 1, 'settled campaign writes exactly one approval', ok.out);
  check(doc && doc.basis === 'completed_campaign' && doc.experiment_basis && doc.experiment_basis.study_id === 'pilot-camp',
    'approval binds experiment_basis', JSON.stringify(doc && doc.experiment_basis));
  check(doc && /^sha256:[0-9a-f]{64}$/.test(doc.archive_manifest_sha256), 'approval binds archive manifest hash', '');
  check(doc && doc.experiment_basis.judge_status === 'pass' && doc.experiment_basis.settlement_ref, 'approval records judge + settlement refs', JSON.stringify(doc && doc.experiment_basis));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nrelease approval tests: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failure(s))`);
process.exit(failures === 0 ? 0 : 1);
