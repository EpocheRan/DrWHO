#!/usr/bin/env node
/** Architecture acceptance tests for PR-00A through PR-06C invariants. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, sha256 } from '../../scripts/lib.mjs';
import { createFixtureBase, copyFixture } from '../../scripts/testing/fixture-builder.mjs';
import { hashArtifact, readWorkspaceIdentity, isWorkspaceRoot } from '../../scripts/core/workspace.mjs';
import { detectResultProtocol, validateV2Envelope } from '../../scripts/tools/protocol.mjs';
import { normalizeGates } from '../../scripts/tools/calibration.mjs';
import { ORACLE_CASES, directionConflict, termCoverageFindings } from '../oracle/direction-and-coverage.mjs';
import { validateGovernance } from '../../scripts/campaign/governance.mjs';

const checks = [];
function check(id, fn) {
  try {
    const detail = fn();
    checks.push({ id, ok: true, detail: detail || '' });
    console.log(`ok ${id}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    checks.push({ id, ok: false, detail: error.message });
    console.log(`@@ ${id} — ${error.message}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, doc) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8'); }
function run(script, args, cwd) {
  return spawnSync(process.execPath, [path.join(cwd, script), ...args], { cwd, encoding: 'utf8', timeout: 180000 });
}
function judge(ws) {
  const proc = run('scripts/judge.mjs', [], ws);
  const reportPath = path.join(ws, 'judge', 'report.json');
  const report = fs.existsSync(reportPath) ? readJson(reportPath) : null;
  return { proc, report, all: report ? [...report.errors, ...report.warnings].join('\n') : `${proc.stdout}${proc.stderr}` };
}

function hashTree(dir) {
  const files = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  walk(dir);
  files.sort();
  return crypto.createHash('sha256').update(files.map((f) => {
    const rel = path.relative(dir, f).split(path.sep).join('/');
    return `${rel}\0${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`;
  }).join('\n')).digest('hex');
}
function judgeExternal(dir) {
  const tmpReport = path.join(tmp, `archive-report-${crypto.createHash('sha256').update(dir).digest('hex').slice(0, 8)}.json`);
  const proc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'judge.mjs'), '--root', dir, '--report', tmpReport], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000,
  });
  let report = null;
  try { report = readJson(tmpReport); } catch { /* keep null */ }
  return { proc, report };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-arch-'));
try {
  const base = createFixtureBase(ROOT, path.join(tmp, 'base'));
  let n = 0;
  const fresh = () => {
    const dir = path.join(tmp, `ws-${++n}`);
    return copyFixture(base, dir);
  };

  check('ARCH-T01 fixture identity', () => {
    const id = readWorkspaceIdentity(base);
    assert(id.workspace_id && !id.legacy, 'fixture has no workspace_id');
    return id.source;
  });

  check('ARCH-IMPORT release manifest covers imports', () => {
    const manifest = readJson(path.join(ROOT, 'release/manifest.json'));
    const listed = new Set(manifest.files.map((f) => f.path));
    const scripts = fs.readdirSync(path.join(ROOT, 'scripts'));
    const missing = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.mjs')) {
          const text = fs.readFileSync(full, 'utf8');
          for (const m of text.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
            const target = path.resolve(path.dirname(full), m[1]);
            const rel = path.relative(ROOT, target).replace(/\\/g, '/');
            if (!listed.has(rel)) missing.push(`${path.relative(ROOT, full)} -> ${rel}`);
          }
        }
      }
    };
    for (const dir of ['scripts']) walk(path.join(ROOT, dir));
    assert(missing.length === 0, `imports absent from release manifest:\n${missing.slice(0, 10).join('\n')}`);
    return `${manifest.files.length} files`;
  });

  check('ARCH-T03 protected inventory from baseline', () => {
    const inv = readJson(path.join(ROOT, 'audit', 'protected-files.v1.json'));
    assert(inv.baseline_ref === 'main@c79acc5', `unexpected baseline ${inv.baseline_ref}`);
    assert(inv.entries.length > 1000, `too few protected entries: ${inv.entries.length}`);
    assert(inv.entries.some((e) => e.path === 'history/events.jsonl'), 'history chain not protected');
    assert(inv.entries.some((e) => e.path === 'tools/cards/TOOL-0001.json'), 'tool baseline not protected');
    return `${inv.entries.length} files`;
  });

  check('ARCH-T07 workspace cannot self-authorize legacy', () => {
    const ws = fresh();
    const bp = path.join(ws, 'team/board.json');
    const board = readJson(bp);
    board.campaign_id = 'EVIL-legacy';
    board.campaign_policy = 'legacy-p1';
    writeJson(bp, board);
    const r = judge(ws);
    assert(/legacy_self_authorization_denied|legacy_scope/.test(r.all), 'self-declared legacy was not denied');
    return 'denied';
  });

  check('ARCH-T08 unknown artifact version fails closed', () => {
    const ws = fresh();
    const bp = path.join(ws, 'team/board.json');
    const board = readJson(bp);
    board.campaign_id = 'FULL-TEST';
    board.campaign_policy = 'full-v641';
    board.domain_id = 'clinical_rct';
    writeJson(bp, board);
    const pp = path.join(ws, 'policies/full-v641.json');
    const policy = readJson(pp);
    policy.enabled = true;
    writeJson(pp, policy);
    writeJson(path.join(ws, 'hypotheses/H-9999.json'), {
      schema: 'drwho.hypothesis.v99', schema_version: 99, hypothesis_id: 'H-9999',
      campaign_id: 'FULL-TEST', statement: 'unknown version must be rejected',
      falsifiers: ['x'], falsifier_hash: sha256('x'),
    });
    const r = judge(ws);
    assert(/unsupported_artifact_version/.test(r.all), 'unknown hypothesis version was accepted');
    return 'rejected';
  });

  check('ARCH-T14 non-clinical recon does not need clinical headers', () => {
    const ws = fresh();
    const bp = path.join(ws, 'team/board.json');
    const board = readJson(bp);
    board.campaign_id = 'MACRO-TEST';
    board.domain_id = 'macro_accounting';
    writeJson(bp, board);
    writeJson(path.join(ws, 'sources/recon/macro-recon.json'), {
      schema: 'drwho.recon_snapshot.v2', schema_version: 2, recon_id: 'macro-recon',
      campaign_id: 'MACRO-TEST', inspected_at: '2026-12-02T00:00:00Z', outcome_counts_inspected: false,
      records: [{
        dataset_id: 'NBS-2026', total_enrollment_or_rows: 1200,
        arm_or_series_labels: ['series_a', 'series_b'], available_covariate_headers: ['year'],
      }],
    });
    const r = judge(ws);
    for (const forbidden of ['adverse_event_terms_present', 'outcome_measures_headers', 'participant_flow_headers']) {
      assert(!r.all.includes(forbidden), `clinical recon requirement leaked to macro domain: ${forbidden}`);
    }
    return 'lens-neutral recon accepted';
  });

  check('ARCH-T15 unknown lens handler is rejected', () => {
    const ws = fresh();
    const lp = path.join(ws, 'domains/clinical_rct.json');
    const lens = readJson(lp);
    lens.rule_pack = [{ id: 'evil.import_shell', version: 1, params: {} }];
    writeJson(lp, lens);
    const r = judge(ws);
    assert(/unknown lens handler/.test(r.all), 'unknown lens handler was not rejected');
    return 'rejected';
  });

  check('ARCH-T10 independent oracle covers direction and coverage', () => {
    for (const c of ORACLE_CASES) assert(directionConflict(c.h, c.dm) === c.conflict, `direction oracle disagrees on ${c.id}`);
    const terms = [{ term: 'Nausea', organ_system: 'Gastrointestinal disorders' }, { term: 'Hiccups', organ_system: 'Respiratory disorders' }];
    const bucket = { term_assignments: [{ term: 'Nausea' }], negative_control_terms: [], excluded_with_reason: [] };
    const missing = termCoverageFindings(terms, bucket, {});
    assert(missing.length === 1 && missing[0] === 'Hiccups', `coverage oracle failed: ${missing}`);
    const skipped = termCoverageFindings(Array.from({ length: 50 }, (_, i) => ({ term: `T${i}`, organ_system: 'Other' })), bucket, { maxTerms: 40 });
    assert(skipped.length === 0, 'legacy high-term escape hatch was not reproduced by oracle');
    return 'direction + coverage oracle passed';
  });

  check('ARCH-T17 epoch 0 is explicitly retroactive', () => {
    const reg = readJson(path.join(ROOT, 'tools/registry.json'));
    assert(reg.schema === 'drwho.tool_registry.v2', 'registry is not v2');
    assert(reg.entries.every((e) => e.registry_epoch === 'EPOCH-0' && e.assurance === 'retroactive_snapshot'), 'epoch 0 assurance is overstated');
    return `${reg.entries.length} entries`;
  });

  check('ARCH-T18 protocol is explicit and fail-closed', () => {
    const v2 = detectResultProtocol({ protocol_version: 2, tool_id: 'TOOL-9999', result_mode: 'custom_mode', result_schema: 'x' });
    assert(v2.mode === 'custom_mode' && !v2.legacy, 'v2 mode not detected');
    const bad = detectResultProtocol({ protocol_version: 9, tool_id: 'TOOL-9999' });
    assert(bad.error === 'unsupported_result_protocol', 'unknown protocol not rejected');
    const mismatch = validateV2Envelope({ protocol_version: 2, tool_id: 'A', tool_version: '1', result_schema: 'x', result_mode: 'm' }, { tool_id: 'B' });
    assert(mismatch.length > 0, 'tool id mismatch not detected');
    return 'v2 + legacy separation';
  });

  check('ARCH-T24 bytes-v1 and utf8-text-v1 are distinct', () => {
    const file = path.join(tmp, 'hash-fixture.txt');
    fs.writeFileSync(file, '\uFEFFhello\n', 'utf8');
    const bytes = hashArtifact(tmp, 'hash-fixture.txt', 'bytes-v1');
    const text = hashArtifact(tmp, 'hash-fixture.txt', 'utf8-text-v1');
    assert(bytes !== text, 'bytes and text hash policies are indistinguishable');
    assert(text === sha256('hello\n'), 'utf8-text-v1 did not strip BOM');
    return 'different hashes';
  });

  check('ARCH-T05 archive manifest mismatch is rejected', () => {
    const ws = fresh();
    const zip = path.join(tmp, 'archive.zip');
    const pack = run('scripts/archive.mjs', ['pack', ws, '--out', zip, '--kind', 'public'], ROOT);
    assert(pack.status === 0, `pack failed: ${pack.stderr}`);
    const manifestPath = `${zip}.manifest.json`;
    const manifest = readJson(manifestPath);
    const expected = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex');
    const ok = run('scripts/archive.mjs', ['verify', ws, '--out', zip, '--expect-manifest-hash', expected, '--kind', 'public'], ROOT);
    assert(ok.status === 0, `valid archive rejected: ${ok.stderr}`);
    manifest.inventory = manifest.inventory.slice(0, -1);
    writeJson(manifestPath, manifest);
    const bad = run('scripts/archive.mjs', ['verify', ws, '--out', zip, '--kind', 'public'], ROOT);
    assert(bad.status !== 0, 'manifest inventory mismatch was accepted');
    return 'tamper rejected';
  });

  check('ARCH-T12 event types are allowlisted and outcomes are explicit', () => {
    const ws = fresh();
    writeJson(path.join(ws, 'writing/event-probe.json'), { fixture: true });
    const bad = run('scripts/historian.mjs', ['append', 'made-up-event', 'writing/event-probe.json'], ws);
    assert(bad.status !== 0 && /unknown history event type/.test(`${bad.stdout}${bad.stderr}`), 'unknown event type was accepted');
    const outcome = run('scripts/historian.mjs', ['outcome', 'writing/event-probe.json'], ws);
    assert(outcome.status === 0, `outcome event failed: ${outcome.stderr}`);
    const events = fs.readFileSync(path.join(ws, 'history/events.jsonl'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert(events.some((ev) => ev.type === 'outcome-extracted'), 'outcome event was not appended');
    return 'allowlist + outcome-extracted';
  });

  check('ARCH-T13 fixture write commands require identity', () => {
    const ws = fresh();
    const id = readWorkspaceIdentity(ws);
    assert(id.workspace_id, 'fresh workspace identity missing');
    fs.rmSync(path.join(ws, 'history/WORKSPACE.json'));
    const headPath = path.join(ws, 'history/HEAD.json');
    const head = readJson(headPath);
    delete head.workspace_id;
    writeJson(headPath, head);
    const appendPayload = path.join(ws, 'writing/identity-probe.json');
    writeJson(appendPayload, { probe: true });
    const proc = run('scripts/historian.mjs', ['append', 'identity-probe', 'writing/identity-probe.json'], ws);
    assert(proc.status !== 0 && /workspace_identity_missing/.test(`${proc.stdout}${proc.stderr}`), 'write without identity was not refused');
    return 'refused';
  });

  check('ARCH-T16 board projection catches stale debt lists', () => {
    const ws = fresh();
    writeJson(path.join(ws, 'ledger/debts/D-9999.json'), {
      schema: 'drwho.debt.v1', debt_id: 'D-9999', type: 'identity_debt', title: 'projection test',
      opened_at: '2026-12-02', statement: 'open debt', status: 'open',
    });
    const proc = run('scripts/board.mjs', ['reconcile'], ws);
    assert(proc.status !== 0, 'stale board projection was accepted');
    const write = run('scripts/board.mjs', ['reconcile', '--write'], ws);
    assert(write.status === 0, `board reconcile --write failed: ${write.stderr}`);
    const check = run('scripts/board.mjs', ['reconcile'], ws);
    assert(check.status === 0, 'reconciled board still stale');
    return 'detected and repaired by projection';
  });

  check('ARCH-T16B governance binds policy and lens hashes', () => {
    const ws = fresh();
    const board = readJson(path.join(ws, 'team/board.json'));
    board.campaign_id = 'GOV-TEST';
    board.goal_id = 'goal-gov';
    board.domain_id = 'clinical_rct';
    writeJson(path.join(ws, 'team/board.json'), board);
    const policyHash = hashArtifact(ROOT, 'policies/full-v641.json', 'bytes-v1');
    const lensHash = hashArtifact(ROOT, 'domains/clinical_rct.json', 'bytes-v1');
    writeJson(path.join(ws, 'campaign/governance.json'), {
      schema: 'drwho.campaign_governance.v1', campaign_id: 'GOV-TEST', goal_id: 'goal-gov',
      policy: { id: 'full-v641', version: '1.0.0', sha256: policyHash },
      domain: { id: 'clinical_rct', lens_sha256: lensHash },
      independence: { mode: 'heterogeneous_required', critic_roles: ['Skeptic', 'Reader'] },
      allowed_tools: [], approved_at: '2026-12-02T00:00:00Z',
    });
    const errors = [];
    const gov = validateGovernance(ws, ROOT, board, errors);
    assert(gov && errors.length === 0, `valid governance rejected: ${errors.join('; ')}`);
    gov.domain.lens_sha256 = 'sha256:' + '0'.repeat(64);
    writeJson(path.join(ws, 'campaign/governance.json'), gov);
    const bad = [];
    validateGovernance(ws, ROOT, board, bad);
    assert(bad.some((e) => /lens hash/.test(e)), 'tampered governance lens hash was not detected');
    return 'policy/lens hashes enforced';
  });

  check('ARCH-T19 full policy requires passport_protocol and bindings', () => {
    const ws = fresh();
    const board = readJson(path.join(ws, 'team/board.json'));
    board.campaign_id = 'FULL-EVIDENCE';
    board.goal_id = 'goal-full-evidence';
    board.campaign_policy = 'full-v641';
    board.domain_id = 'clinical_rct';
    writeJson(path.join(ws, 'team/board.json'), board);
    const policyHash = hashArtifact(ROOT, 'policies/full-v641.json', 'bytes-v1');
    const lensHash = hashArtifact(ROOT, 'domains/clinical_rct.json', 'bytes-v1');
    writeJson(path.join(ws, 'campaign/governance.json'), {
      schema: 'drwho.campaign_governance.v1', campaign_id: 'FULL-EVIDENCE', goal_id: 'goal-full-evidence',
      policy: { id: 'full-v641', version: '1.0.0', sha256: policyHash },
      domain: { id: 'clinical_rct', lens_sha256: lensHash },
      independence: { mode: 'heterogeneous_required', critic_roles: ['Skeptic', 'Reader'] },
      allowed_tools: [], approved_at: '2026-12-02T00:00:00Z',
    });
    fs.writeFileSync(path.join(ws, 'sources/src-9901.json'), JSON.stringify({
      url: 'https://example.org/paper', pmid: '99999901', fetched_at: '2026-12-02T00:00:00Z',
      source_status: 'fetched', text: 'verbatim fixture span',
    }, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'evidence/verify-CL-9901.mjs'), '// fixture\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'evidence/CL-9901-result.json'), '{"tool_id":"TOOL-0001","input":{"studies":[]},"results":{"studies":[]}}\n', 'utf8');
    const scriptHash = sha256(fs.readFileSync(path.join(ws, 'evidence/verify-CL-9901.mjs'), 'utf8'));
    const resultHash = sha256(fs.readFileSync(path.join(ws, 'evidence/CL-9901-result.json'), 'utf8'));
    writeJson(path.join(ws, 'evidence/CL-9901.json'), {
      claim_id: 'CL-9901', source_id: 'src-9901', text_span: 'verbatim fixture span',
      locator: { url: 'https://example.org/paper', fetched_at: '2026-12-02T00:00:00Z' },
      source_type: 'primary_text', reliability: 'B', credibility: 2,
      recomputed_locally: true,
      recompute: {
        script_path: 'evidence/verify-CL-9901.mjs', script_hash: scriptHash,
        result_path: 'evidence/CL-9901-result.json', result_hash: resultHash,
      },
      status: 'verified', tool_id: 'TOOL-0001',
    });
    const r = judge(ws);
    assert(/passport_protocol_missing/.test(r.all), 'full policy accepted evidence without passport protocol');
    assert(/tool_bindings_missing/.test(r.all), 'full policy accepted evidence without tool bindings');
    return 'legacy evidence escape rejected';
  });

  check('ARCH-T20 new tool registers without core edits', () => {
    const ws = fresh();
    const artifact = "export const TOOL_ID = 'TOOL-0005';\nexport const VERSION = '1.0.0';\n";
    fs.mkdirSync(path.join(ws, 'tools/sandbox'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'tools/sandbox/tool-0005.mjs'), artifact, 'utf8');
    const report = {
      schema: 'drwho.tool_calibration.v1', tool_id: 'TOOL-0005', version: '1.0.0',
      gates: { known_answer: { total: 1, pass: 1 }, metamorphic: { total: 1, pass: 1 }, cross_tool: { total: 1, pass: 1 } },
      summary: { total: 3, pass: 3, all_pass: true }, verdict: 'pass',
    };
    writeJson(path.join(ws, 'tools/calibration/TOOL-0005-report.json'), report);
    const reportHash = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(path.join(ws, 'tools/calibration/TOOL-0005-report.json'))).digest('hex');
    const card = {
      schema: 'drwho.tool_card.v1', tool_id: 'TOOL-0005', measures: 'fixture aggregate metric', level: 'C_inference',
      inputs: ['aggregate_number'], outputs: ['aggregate_scalar'], validity_domain: {
        description: 'synthetic fixture only', can_verify_passport: true, allowed_result_modes: ['aggregate_scalar'],
      },
      known_failure_modes: ['synthetic fixture'], calibration: { known_answer_tests: 1, metamorphic: 'pass', cross_tool: 'pass' },
      calibrated_at: '2026-12-02', version: '1.0.0',
      artifact: { path: 'tools/sandbox/tool-0005.mjs', sha256: 'sha256:' + crypto.createHash('sha256').update(artifact).digest('hex') },
      provenance: { builder: 'test', verifier: 'test', calibration_report: 'tools/calibration/TOOL-0005-report.json', calibration_report_sha256: reportHash },
      registration: { registry_status: 'pending_registration_by_lead' },
    };
    writeJson(path.join(ws, 'tmp-card5.json'), card);
    const reg = run('scripts/registry.mjs', ['register', 'tmp-card5.json'], ws);
    assert(reg.status === 0, `new tool registration failed: ${reg.stdout}${reg.stderr}`);
    const registry = readJson(path.join(ws, 'tools/registry.json'));
    const entry = registry.entries.find((e) => e.tool_id === 'TOOL-0005');
    assert(entry && entry.card_sha256, 'new tool missing registry entry hash');
    const checked = run('scripts/registry.mjs', ['check', 'TOOL-0005'], ws);
    assert(checked.status === 0, `new tool check failed: ${checked.stdout}${checked.stderr}`);
    return 'TOOL-0005 registered from registry-driven protocol';
  });

  check('ARCH-T20B legacy-result-adapter wraps without changing source', () => {
    const src = path.join(tmp, 'legacy-v1-result.json');
    writeJson(src, {
      schema: 'drwho.tool0001.result.v1',
      tool_id: 'TOOL-0001',
      results: { studies: [{ a: 12, b: 88, c: 4, d: 96, rr: 3.0 }] },
    });
    const out = path.join(tmp, 'adapter-result.json');
    const proc = spawnSync(process.execPath, [path.join(ROOT, 'scripts/tools/legacy-result-adapter.mjs'),
      '--tool', 'TOOL-0001', '--input', src, '--out', out], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000,
    });
    assert(proc.status === 0, `adapter failed: ${proc.stdout}${proc.stderr}`);
    const doc = readJson(out);
    assert(doc.protocol_version === 2 && doc.emitted_by === 'legacy-result-adapter', 'adapter envelope is not explicit');
    assert(doc.source_result_sha256 === sha256(fs.readFileSync(src, 'utf8')), 'adapter did not bind source bytes');
    return 'explicit legacy adapter';
  });

  check('ARCH-T21 calibration gates require pass===total', () => {
    const gates = normalizeGates({ gates: { known_answer: { total: 3, pass: 2 } } });
    assert(gates.length === 1 && gates[0].pass === false, 'partial calibration gate was accepted as pass');
    const contracts = readJson(path.join(ROOT, 'tools/calibration/contracts.json'));
    assert(contracts.contracts.every((c) => Array.isArray(c.gates) && c.gates.length > 0), 'calibration contracts missing gates');
    return 'partial gate rejected';
  });

  check('ARCH-T22 calibration replay is semantic and non-destructive', () => {
    const replay = spawnSync(process.execPath, [path.join(ROOT, 'scripts/tools/replay-calibration.mjs'), 'TOOL-0001'], {
      cwd: ROOT, encoding: 'utf8', timeout: 600000,
    });
    assert(replay.status === 0, `calibration replay failed: ${replay.stdout}${replay.stderr}`);
    const contract = readJson(path.join(ROOT, 'tools/calibration/contracts.json')).contracts.find((c) => c.tool_id === 'TOOL-0001');
    const currentReport = readJson(path.join(ROOT, contract.report));
    assert(currentReport, 'original report disappeared');
    return 'semantic replay matched';
  });

  if (process.env.ARCH_ARCHIVES === '1') {
    check('V7A-10 archive warnings parity and read-only bytes', () => {
      const lib = process.env.DRWHO_STUDIES_DIR || path.resolve(ROOT, '..', 'DrWho-studies');
      const baselinePath = path.join(ROOT, 'tests', 'architecture', 'archives-baseline.json');
      const baseline = fs.existsSync(baselinePath) ? readJson(baselinePath) : null;
      const out = {};
      for (const rel of ['archives/P0-P1-legacy', 'archives/P2-sleep-cardiac-1/final']) {
        const dir = path.join(lib, rel);
        if (!fs.existsSync(dir)) return 'skipped (library absent)';
        const before = hashTree(dir);
        const { proc, report } = judgeExternal(dir);
        const after = hashTree(dir);
        assert(proc.status === 0 && report && report.status === 'pass', `${rel} is no longer PASS: ${(report?.errors || []).slice(0, 3).join(' | ')}`);
        assert(before === after, `${rel} bytes changed during audit`);
        out[rel] = { status: report.status, errors: (report.errors || []).length, warnings: (report.warnings || []).length };
      }
      if (baseline) {
        for (const [rel, want] of Object.entries(baseline.archives || {})) {
          assert(JSON.stringify(out[rel]) === JSON.stringify(want), `${rel} baseline drift: got ${JSON.stringify(out[rel])} want ${JSON.stringify(want)}`);
        }
      }
      return Object.keys(out).length + ' archive(s) unchanged';
    });
  }

  if (process.env.ARCH_DIST === '1') {
    check('ARCH-T23 actual portable dist is current', () => {
      const proc = spawnSync(process.execPath, [path.join(ROOT, 'scripts/build-portable.mjs'), '--check'], {
        cwd: ROOT, encoding: 'utf8', timeout: 600000,
      });
      assert(proc.status === 0, `dist --check failed: ${proc.stdout}${proc.stderr}`);
      return 'dist manifest matches source';
    });
  }

  check('ARCH-T04/T05 schema tests are registered in the negative suite', () => {
    const source = fs.readFileSync(path.join(ROOT, 'scripts/test-judge.mjs'), 'utf8');
    for (const id of ['schema-required-missing', 'schema-hash-tampered', 'schema-unknown-keyword']) {
      assert(source.includes(id), `${id} is not registered in test-judge.mjs`);
    }
    const localNeg = path.join(ROOT, 'judge', 'negative-tests.json');
    const tmpNeg = path.join(os.tmpdir(), 'drwho-negative-tests.json');
    const negative = fs.existsSync(localNeg)
      ? readJson(localNeg)
      : (fs.existsSync(tmpNeg) ? readJson(tmpNeg) : null);
    return negative && negative.scope === 'all' ? 'full negative evidence present' : 'cases registered; run full suite for evidence';
  });

  if (!isWorkspaceRoot(ROOT)) {
    check('ARCH-PURE-ENGINE root refuses bare workspace commands without side effects', () => {
      const judgeProc = spawnSync(process.execPath, [path.join(ROOT, 'scripts/judge.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
      assert(judgeProc.status === 2 && /pure_engine_root/.test(`${judgeProc.stdout}${judgeProc.stderr}`), 'bare judge.mjs did not refuse pure engine root');
      const histProc = spawnSync(process.execPath, [path.join(ROOT, 'scripts/historian.mjs'), 'verify'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
      assert(histProc.status === 2 && /pure_engine_root/.test(`${histProc.stdout}${histProc.stderr}`), 'bare historian.mjs did not refuse pure engine root');
      assert(!fs.existsSync(path.join(ROOT, 'history')), 'pure engine root leaked history/ directory');
      assert(!fs.existsSync(path.join(ROOT, 'judge')), 'pure engine root leaked judge/ directory');
      return 'pure engine boundary intact';
    });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const failed = checks.filter((c) => !c.ok);
console.log(`\narchitecture: ${checks.length - failed.length}/${checks.length} passed`);
if (failed.length) {
  for (const f of failed) console.error(`  FAIL ${f.id}: ${f.detail}`);
  process.exit(1);
}
