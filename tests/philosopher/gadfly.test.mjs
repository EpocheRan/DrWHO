#!/usr/bin/env node
/**
 * v8.0.1 Gadfly ↔ kill-card fidelity tests.
 *
 * The Gadfly writes prose; the Clerk writes JSON. This test fixes the contract:
 * a `fail`/`weaken` row may never be silently transcribed as `pass`, and an
 * artifact/omission `fail` blocks a locked-decision settlement.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkGadflyFidelity, parseGadflyChecks, normalizeVerdict } from '../../scripts/clerk/gadfly.mjs';
import { sourceIdentityKeys, campaignRoleSeparationErrors, V800_GRANDFATHERED_CAMPAIGNS } from '../../scripts/rules/v801.mjs';

let failures = 0;
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok ${name}`); }
  catch (error) { failures++; console.error(`@@ ${name} — ${error && error.stack ? error.stack : error}`); }
}
function assert(condition, message) { if (!condition) throw new Error(message || 'assertion failed'); }

const REVIEW = `# GADFLY REVIEW 001

## CHECKS

| check | verdict(pass/fail/blocked/weaken) | finding |
|---|---|---|
| artifact | **fail** | a unit/SE extraction error |
| omission | **fail** | a direct study was missed |
| exposure_matching | **weaken** | cohorts are not comparable |
| intra_source_completeness | **fail** | flow/adverse modules unmined |
`;

check('parse verdicts strips markdown and parenthetical caveats', () => {
  assert(normalizeVerdict('**fail**') === 'fail');
  assert(normalizeVerdict('**pass (with timestamp caveat)**') === 'pass');
  assert(normalizeVerdict('weaken') === 'weaken');
  const rows = parseGadflyChecks(REVIEW);
  assert(rows.length === 4, `expected 4 rows, got ${rows.length}`);
  assert(rows.find((r) => r.check === 'artifact').verdict === 'fail');
  assert(rows.find((r) => r.check === 'intra_source_completeness').verdict === 'fail');
});

check('Clerk may not turn Gadfly fail into pass', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-gadfly-'));
  fs.mkdirSync(path.join(ws, 'notebook', 'review'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'notebook', 'review', 'GADFLY-001.md'), REVIEW, 'utf8');
  const killDocs = [{
    where: 'kills/K-0001.json',
    doc: { checks: {
      artifact: { verdict: 'pass' },
      omission: { verdict: 'pass' },
      exposure_matching: { verdict: 'pass' },
      intra_source_completeness: { verdict: 'pass' },
    } },
  }];
  const result = checkGadflyFidelity(ws, killDocs, { strict: false });
  assert(result.errors.some((e) => e.includes('gadfly_transcription_mismatch')), 'expected a transcription mismatch');
  assert(result.errors.filter((e) => e.includes('gadfly_transcription_mismatch')).length >= 2, 'expected multiple mismatches');
});

check('strict mode blocks artifact/omission fail before settlement', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-gadfly-'));
  fs.mkdirSync(path.join(ws, 'notebook', 'review'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'notebook', 'review', 'GADFLY-001.md'), REVIEW, 'utf8');
  const killDocs = [{
    where: 'kills/K-0001.json',
    doc: { checks: {
      artifact: { verdict: 'fail' },
      omission: { verdict: 'fail' },
      exposure_matching: { verdict: 'weaken' },
      intra_source_completeness: { verdict: 'fail' },
    } },
  }];
  const result = checkGadflyFidelity(ws, killDocs, { strict: true });
  assert(result.errors.some((e) => e.includes('gadfly_fail_blocks_settlement')), 'expected settlement blocker');
  assert(result.errors.filter((e) => e.includes('gadfly_fail_blocks_settlement')).length === 3, 'expected artifact+omission+intra_source_completeness blockers');
});

check('anti-shortcut bolt rejects empty board.tasks and accepts full role set', () => {
  const emptyErrs = campaignRoleSeparationErrors({
    mode: 'locked_decision', hasFreeze: true, hasSettlement: true, hasDiscovery: true, campaignTasks: [],
  });
  assert(emptyErrs.length === 1 && emptyErrs[0].includes('campaign_tasks_shortcut'), 'empty tasks must be caught');
  const fullTasks = ['Explorer', 'Clerk', 'PreFreezeAuditor', 'Gadfly', 'Reader'].map((r) => ({ doc: { state: 'done', owner_role: r } }));
  const okErrs = campaignRoleSeparationErrors({
    mode: 'locked_decision', hasFreeze: true, hasSettlement: true, hasDiscovery: true, campaignTasks: fullTasks,
  });
  assert(okErrs.length === 0, `expected 0 errors, got ${okErrs.join('; ')}`);
  assert(!V800_GRANDFATHERED_CAMPAIGNS.has('P12-new-campaign'), 'new campaigns may not be grandfathered');
});

check('source identity matches PMC and NCT without nct_id', () => {
  assert(sourceIdentityKeys({ pmcid: 'PMC5604350' }).includes('PMC5604350'));
  assert(sourceIdentityKeys({ nct_id: 'NCT01807897' }).includes('NCT01807897'));
  assert(sourceIdentityKeys({ pmid: '28923022' }).includes('28923022'));
});

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
