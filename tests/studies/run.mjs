#!/usr/bin/env node
/**
 * Research-library integration test.
 *
 * Proves:
 *  - studies init/list/dashboard create a self-contained campaign and an exploration;
 *  - an external --root workspace can append history with workspace-relative payload paths;
 *  - studies verify uses the engine-side judge/historian without copying the engine;
 *  - studies archive keeps a hash inventory and moves a red-or-green workspace.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyFixture } from '../../scripts/testing/fixture-builder.mjs';
import {
  E2E_CAMPAIGN, seedV641Campaign, addV3Passport, applyV3Tamper, runJudgeOn,
  V8_CAMPAIGN, seedV8Campaign,
} from '../../scripts/testing/campaign-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-studies-test-'));
let failures = 0;
function run(script, argv, cwd = ROOT) {
  const proc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...argv], { cwd, encoding: 'utf8', timeout: 180000 });
  return { status: proc.status, out: `${proc.stdout || ''}${proc.stderr || ''}` };
}
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function studies(argv) { return run('studies.mjs', argv); }
function check(condition, message, detail) {
  if (condition) console.log(`ok ${message}`);
  else { failures++; console.error(`FAIL ${message}${detail ? `\n  ${String(detail).slice(0, 1200)}` : ''}`); }
}

try {
  const exp = studies(['init', 'exp-test', '--kind', 'exploration', '--title', 'Exploration test', '--library', lib]);
  check(exp.status === 0, 'init exploration', exp.out);
  check(fs.existsSync(path.join(lib, 'explorations', 'exp-test', 'study.json')), 'exploration study.json exists');

  const camp = studies(['init', 'camp-test', '--kind', 'campaign', '--title', 'Campaign test', '--library', lib]);
  check(camp.status === 0, 'init campaign (self-contained)', camp.out);
  const campDir = path.join(lib, 'campaigns', 'camp-test');
  check(fs.existsSync(path.join(campDir, 'history', 'WORKSPACE.json')), 'campaign workspace identity exists');
  check(fs.existsSync(path.join(campDir, 'scripts', 'judge.mjs')), 'campaign keeps a local engine snapshot');

  const externalAppend = (() => {
    const payload = path.join(campDir, 'writing', 'cross-root-probe.json');
    fs.mkdirSync(path.dirname(payload), { recursive: true });
    fs.writeFileSync(payload, JSON.stringify({ probe: 'cross-root' }) + '\n', 'utf8');
    return run('historian.mjs', ['append', 'seed-payload', payload, '--root', campDir], ROOT);
  })();
  check(externalAppend.status === 0, 'historian append works across --root', externalAppend.out);
  const events = fs.readFileSync(path.join(campDir, 'history', 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  check(events.length === 1 && events[0].payload_path === 'writing/cross-root-probe.json', 'history payload_path is workspace-relative', JSON.stringify(events[0]));

  const histVerify = run('historian.mjs', ['verify', '--root', campDir], ROOT);
  check(histVerify.status === 0, 'historian verify across --root', histVerify.out);

  const verify = studies(['verify', 'camp-test', '--library', lib]);
  check(verify.status === 0, 'studies verify passes cross-root campaign', verify.out);

  const inherited = studies(['init', 'camp-inherit', '--kind', 'campaign', '--from', 'camp-test', '--library', lib]);
  check(inherited.status === 0 && fs.existsSync(path.join(lib, 'campaigns', 'camp-inherit', 'inheritance.json')), 'init --from writes inheritance record', inherited.out);

  /* ---------- PR-07A E2E-FULL-V641：真实签票 + v3 护照闸门 + 伪造冻结 ---------- */
  const e2eLib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-e2e-lib-'));
  const e2eTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-e2e-tamper-'));
  try {
    const e2eInit = studies(['init', E2E_CAMPAIGN, '--kind', 'campaign', '--library', e2eLib]);
    check(e2eInit.status === 0, 'E2E init campaign', e2eInit.out);
    const e2eDir = path.join(e2eLib, 'campaigns', E2E_CAMPAIGN);
    const freeze = seedV641Campaign(e2eDir);
    const engineToolCount = json(path.join(ROOT, 'tools', 'registry.json')).entries.length;
    check(freeze.status === 0 && freeze.ticketExists && freeze.allowedToolsCount === engineToolCount,
      `E2E freeze signs with allowed_tools=${engineToolCount}`, freeze.output);
    addV3Passport(e2eDir, { claimId: 'CL-9901' });
    const verified = studies(['verify', E2E_CAMPAIGN, '--library', e2eLib]);
    check(verified.status === 0, 'E2E full-v641 campaign verifies (judge + historian)', verified.out);

    for (const tamper of ['duplicate_contrast', 'dropped_anomaly', 'prospective_before_freeze']) {
      const copy = path.join(e2eTmp, tamper);
      copyFixture(e2eDir, copy);
      applyV3Tamper(copy, tamper);
      const r = runJudgeOn(copy, path.join(e2eTmp, `${tamper}-report.json`));
      check(r.status !== 0, `E2E v3 tamper ${tamper} is caught`, r.stdout + r.stderr);
    }

    const forged = run('historian.mjs', ['append', 'campaign-freeze', 'writing/forged.json', '--root', e2eDir]);
    check(forged.status === 2 && /internal-only/.test(forged.out), 'E2E forged campaign-freeze append denied', forged.out);
  } finally {
    fs.rmSync(e2eLib, { recursive: true, force: true });
    fs.rmSync(e2eTmp, { recursive: true, force: true });
  }

  /* ---------- PR-13C：E2E-PHILOSOPHER-V8（exploratory_open）与 E2E-LOCKED-V8 ---------- */
  const v8OpenLib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-v8-open-'));
  const v8LockedLib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-v8-locked-'));
  try {
    const openInit = studies(['init', V8_CAMPAIGN, '--kind', 'campaign', '--library', v8OpenLib]);
    check(openInit.status === 0, 'E2E-PHILOSOPHER-V8 init campaign', openInit.out);
    const openDir = path.join(v8OpenLib, 'campaigns', V8_CAMPAIGN);
    const openSummary = seedV8Campaign(openDir, { mode: 'exploratory_open' });
    check(openSummary.ticketExists === false, 'E2E-PHILOSOPHER-V8 has no freeze ticket', JSON.stringify(openSummary));
    const openVerify = studies(['verify', V8_CAMPAIGN, '--library', v8OpenLib]);
    check(openVerify.status === 0, 'E2E-PHILOSOPHER-V8 verifies (judge + historian)', openVerify.out);

    const lockedInit = studies(['init', V8_CAMPAIGN, '--kind', 'campaign', '--library', v8LockedLib]);
    check(lockedInit.status === 0, 'E2E-LOCKED-V8 init campaign', lockedInit.out);
    const lockedDir = path.join(v8LockedLib, 'campaigns', V8_CAMPAIGN);
    const lockedSummary = seedV8Campaign(lockedDir, { mode: 'locked_decision' });
    check(lockedSummary.ticketExists === true && lockedSummary.againstSeq > 0, 'E2E-LOCKED-V8 freezes with a real ticket', JSON.stringify(lockedSummary));
    const lockedVerify = studies(['verify', V8_CAMPAIGN, '--library', v8LockedLib]);
    check(lockedVerify.status === 0, 'E2E-LOCKED-V8 verifies (judge + historian)', lockedVerify.out);

    // Clerk 篡改阈值：必须落 NEEDS_PHILOSOPHER_DECISION 语义（此处以 artifact drift 形式被抓）。
    const tamperDir = path.join(v8LockedLib, 'campaigns', 'E2E-V8-tamper');
    copyFixture(lockedDir, tamperDir);
    const hypPath = path.join(tamperDir, 'hypotheses/H-0092.json');
    const hyp = JSON.parse(fs.readFileSync(hypPath, 'utf8'));
    hyp.falsifier_specs[0].decision_rule.threshold = 1;
    fs.writeFileSync(hypPath, JSON.stringify(hyp, null, 2) + '\n', 'utf8');
    const tampered = runJudgeOn(tamperDir, path.join(v8LockedLib, 'tamper-report.json'));
    check(tampered.status !== 0, 'E2E-LOCKED-V8 catches a Clerk threshold edit', tampered.stdout + tampered.stderr);
  } finally {
    fs.rmSync(v8OpenLib, { recursive: true, force: true });
    fs.rmSync(v8LockedLib, { recursive: true, force: true });
  }

  /* ---------- PR-07B：探索层设计哈希 + promote 二级火箭 ---------- */
  const rocketLib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-rocket-lib-'));
  try {
    const expInit = studies(['init', 'exp-rocket', '--kind', 'exploration', '--library', rocketLib]);
    check(expInit.status === 0, 'rocket: init exploration', expInit.out);
    const expDir = path.join(rocketLib, 'explorations', 'exp-rocket');
    const designText = '# Exploration design\n\n- primary contrast: pre-registered before any outcome inspection\n';
    fs.writeFileSync(path.join(expDir, 'DESIGN.md'), designText, 'utf8');
    const lock = studies(['design', 'lock', 'exp-rocket', '--library', rocketLib]);
    check(lock.status === 0, 'rocket: design lock records sha256', lock.out);
    const vOk = studies(['verify', 'exp-rocket', '--library', rocketLib]);
    check(vOk.status === 0, 'rocket: exploration verifies with locked design', vOk.out);
    fs.appendFileSync(path.join(expDir, 'DESIGN.md'), 'x');
    const vDrift = studies(['verify', 'exp-rocket', '--library', rocketLib]);
    check(vDrift.status !== 0 && /design_byte_drift/.test(vDrift.out), 'rocket: 1-byte design drift is caught', vDrift.out);
    const lockConflict = studies(['design', 'lock', 'exp-rocket', '--library', rocketLib]);
    check(lockConflict.status !== 0 && /design_hash_conflict/.test(lockConflict.out), 'rocket: design lock refuses silent rebaseline', lockConflict.out);
    fs.writeFileSync(path.join(expDir, 'DESIGN.md'), designText, 'utf8');
    const vRestored = studies(['verify', 'exp-rocket', '--library', rocketLib]);
    check(vRestored.status === 0, 'rocket: restored design verifies', vRestored.out);
    fs.mkdirSync(path.join(expDir, 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(expDir, 'evidence', 'CL-0001.json'), JSON.stringify({ claim_id: 'CL-0001', status: 'verified' }, null, 2) + '\n', 'utf8');
    const vVerified = studies(['verify', 'exp-rocket', '--library', rocketLib]);
    check(vVerified.status !== 0 && /exploration_claimed_verified/.test(vVerified.out), 'rocket: exploration cannot claim verified evidence', vVerified.out);
    fs.rmSync(path.join(expDir, 'evidence', 'CL-0001.json'), { force: true });

    const expStudy = JSON.parse(fs.readFileSync(path.join(expDir, 'study.json'), 'utf8'));
    expStudy.outcome_inspected = [{ dataset_id: 'NCT-EXPOSED', endpoint: 'any', inspected_at: '2026-12-02T00:00:00Z' }];
    fs.writeFileSync(path.join(expDir, 'study.json'), JSON.stringify(expStudy, null, 2) + '\n', 'utf8');
    const specPath = path.join(rocketLib, 'spec.json');
    const writeSpec = (over = {}) => {
      const spec = {
        schema: 'drwho.hypothesis_spec.v1', spec_id: 'SPEC-ROCKET', campaign_id: 'camp-rocket',
        domain_id: 'clinical_rct', campaign_policy: 'full-v641', space_ref: 'SP-0001', jump_ref: 'JP-0001', recon_ref: 'recon-rocket',
        regimes: [
          { regime_id: 'R1', dataset_id: 'NCT-HOLDOUT', exposed_arm: 'A', comparator_arm: 'B', reachability: 'exists_now', metric_kind: 'continuous_mean', theta_target: 2, power_inputs: { n1: 100, n2: 100, sigma_prior: 1 } },
          { regime_id: 'R2', dataset_id: 'NCT-HOLDOUT', exposed_arm: 'A', comparator_arm: 'B', reachability: 'exists_now', metric_kind: 'continuous_mean', theta_target: 2, power_inputs: { n1: 100, n2: 100, sigma_prior: 1 } },
        ],
        hypotheses: [{ hypothesis_id: 'H-0001', role_in_set: 'contender', statement: 'fixture', predicted: {}, falsifiers: [] }],
        ...over,
      };
      fs.writeFileSync(specPath, JSON.stringify(spec, null, 2) + '\n', 'utf8');
      return spec;
    };
    writeSpec({ regimes: [{ regime_id: 'R1', dataset_id: 'NCT-EXPOSED', exposed_arm: 'A', comparator_arm: 'B', reachability: 'exists_now', metric_kind: 'continuous_mean', theta_target: 2, power_inputs: { n1: 100, n2: 100, sigma_prior: 1 } }] });
    const exposed = studies(['promote', 'exp-rocket', '--to', 'camp-rocket', '--spec', specPath, '--library', rocketLib]);
    check(exposed.status !== 0 && /promotion_uses_exposed_outcome/.test(exposed.out), 'rocket: promote refuses already-exposed dataset', exposed.out);

    writeSpec({ regimes: [
      { regime_id: 'R1', dataset_id: 'NCT-HOLDOUT', exposed_arm: 'A', comparator_arm: 'B', reachability: 'exists_now', metric_kind: 'continuous_mean', theta_target: 1, power_inputs: { n1: 5, n2: 5, sigma_prior: 10 } },
      { regime_id: 'R2', dataset_id: 'NCT-HOLDOUT', exposed_arm: 'A', comparator_arm: 'B', reachability: 'exists_now', metric_kind: 'continuous_mean', theta_target: 1, power_inputs: { n1: 5, n2: 5, sigma_prior: 10 } },
    ] });
    const under = studies(['promote', 'exp-rocket', '--to', 'camp-rocket', '--spec', specPath, '--library', rocketLib]);
    check(under.status !== 0 && /promotion_underpowered/.test(under.out), 'rocket: promote refuses underpowered design', under.out);

    writeSpec();
    const promoted = studies(['promote', 'exp-rocket', '--to', 'camp-rocket', '--spec', specPath, '--library', rocketLib]);
    check(promoted.status === 0, 'rocket: promote creates campaign skeleton', promoted.out);
    const promotedDir = path.join(rocketLib, 'campaigns', 'camp-rocket');
    check(fs.existsSync(path.join(promotedDir, 'campaign', 'promotion.json')), 'rocket: promotion.json exists', '');
    const promotedStudy = JSON.parse(fs.readFileSync(path.join(promotedDir, 'study.json'), 'utf8'));
    check(promotedStudy.kind === 'campaign' && promotedStudy.promoted_from && promotedStudy.promoted_from.study_id === 'exp-rocket', 'rocket: study.json records promoted_from', JSON.stringify(promotedStudy));
    const promotedBoard = JSON.parse(fs.readFileSync(path.join(promotedDir, 'team', 'board.json'), 'utf8'));
    check(promotedBoard.campaign_id === 'camp-rocket' && promotedBoard.campaign_policy, 'rocket: board rewritten for promoted campaign', JSON.stringify({ campaign_id: promotedBoard.campaign_id, policy: promotedBoard.campaign_policy }));
    const promoPath = path.join(promotedDir, 'campaign', 'promotion.json');
    const promoDoc = JSON.parse(fs.readFileSync(promoPath, 'utf8'));
    promoDoc.spec_sha256 = 'sha256:' + '0'.repeat(64);
    fs.writeFileSync(promoPath, JSON.stringify(promoDoc, null, 2) + '\n', 'utf8');
    const tmpReport = path.join(rocketLib, 'promo-judge.json');
    const driftJudge = run('judge.mjs', ['--root', promotedDir, '--report', tmpReport]);
    let driftErrors = '';
    try { driftErrors = (JSON.parse(fs.readFileSync(tmpReport, 'utf8')).errors || []).join('\n'); } catch { /* ignore */ }
    check(driftJudge.status !== 0 && /promotion_artifact_drift/.test(driftErrors), 'rocket: tampered promotion spec hash is caught', driftErrors);
  } finally {
    fs.rmSync(rocketLib, { recursive: true, force: true });
  }

  const archive = studies(['archive', 'camp-test', '--library', lib, '--reason', 'integration test']);
  check(archive.status === 0, 'studies archive moves campaign', archive.out);
  const archivedDir = path.join(lib, 'archives', 'camp-test');
  check(fs.existsSync(path.join(archivedDir, 'history', 'WORKSPACE.json')), 'archived workspace preserves identity');
  const notePath = path.join(lib, 'archives', 'camp-test.archive.json');
  check(fs.existsSync(notePath), 'archive note exists');
  const note = fs.existsSync(notePath) ? json(notePath) : null;
  check(note && note.inventory_count > 0 && /^sha256:[0-9a-f]{64}$/.test(note.inventory_sha256 || ''), 'archive note has inventory hash');

  const listed = studies(['list', '--library', lib]);
  check(listed.status === 0, 'studies list succeeds', listed.out);
  const catalog = json(path.join(lib, 'catalog.json'));
  check(catalog.counts.campaigns === 1, 'catalog counts active campaign', JSON.stringify(catalog.counts));
  check(catalog.counts.explorations === 1, 'catalog counts exploration', JSON.stringify(catalog.counts));
  check(catalog.counts.archives === 1, 'catalog counts archive', JSON.stringify(catalog.counts));
  check(fs.existsSync(path.join(lib, 'dashboard.html')), 'dashboard exists');

  const dash = studies(['dashboard', '--library', lib]);
  check(dash.status === 0 && /catalog:/.test(dash.out), 'dashboard command succeeds', dash.out);
} finally {
  fs.rmSync(lib, { recursive: true, force: true });
}

console.log(`\nstudies integration: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failure(s))`);
process.exit(failures === 0 ? 0 : 1);
