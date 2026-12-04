#!/usr/bin/env node
/** Create immutable campaign governance from the current board/policy/lens/registry. */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib.mjs';
import { assertWritableWorkspace, hashArtifact, resolveCliWorkspace } from '../core/workspace.mjs';
import { loadDegradedAllowlist } from '../contracts/policy.mjs';

const args = process.argv.slice(2);
const rootAt = args.indexOf('--root');
let WS;
try {
  WS = resolveCliWorkspace({ rootArg: rootAt >= 0 ? args[rootAt + 1] : null, engineRoot: ROOT });
  assertWritableWorkspace(WS);
} catch (error) {
  console.error(`refused: ${error.code || 'workspace_write_denied'}: ${error.message}`);
  process.exit(2);
}
const board = JSON.parse(fs.readFileSync(path.join(WS, 'team/board.json'), 'utf8'));
if (!board.campaign_id || board.campaign_id === 'idle') {
  console.error('refused: board has no active campaign');
  process.exit(2);
}
if (typeof board.campaign_policy !== 'string') {
  console.error('refused: board.campaign_policy is required to create governance');
  process.exit(2);
}
const policyFile = path.join(ROOT, 'policies', `${board.campaign_policy}.json`);
const domainId = board.domain_id;
if (!domainId) { console.error('refused: board.domain_id is required'); process.exit(2); }
const policyDoc = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
if (policyDoc.enabled !== true) { console.error(`refused: policy ${board.campaign_policy} is disabled`); process.exit(2); }
// v8：能启用 philosopher-v8 的是 engine 侧 policy，但每个战役的正式使用需要真实 Sponsor 批准记录。
const isV8Policy = board.campaign_policy === 'philosopher-v8';
const registry = JSON.parse(fs.readFileSync(path.join(WS, 'tools', 'registry.json'), 'utf8'));
const independence = board.degraded_single_model === true
  ? {
    mode: 'degraded_single_model',
    degraded_debt_ref: board.degraded_single_model_ref || null,
    sponsor_approval_ref: board.degraded_single_model_sponsor_ref || null,
    critic_roles: isV8Policy ? ['Skeptic', 'Reader', 'Gadfly'] : ['Skeptic', 'Reader'],
  }
  : { mode: 'heterogeneous_required', critic_roles: isV8Policy ? ['Skeptic', 'Reader', 'Gadfly'] : ['Skeptic', 'Reader'] };
/* v8：policy 已 enabled，但正式使用必须有真实 Sponsor 批准记录（C-10 / §11 授权）。 */
if (isV8Policy) {
  if (typeof board.sponsor_approval_ref !== 'string' || board.sponsor_approval_ref.length < 4) {
    console.error('refused: philosopher-v8 requires board.sponsor_approval_ref pointing at a real Sponsor approval record');
    process.exit(2);
  }
  if (!fs.existsSync(path.join(WS, board.sponsor_approval_ref))) {
    console.error(`refused: board.sponsor_approval_ref ${board.sponsor_approval_ref} has no readable file`);
    process.exit(2);
  }
  if (!['exploratory_open', 'locked_decision'].includes(String(board.discovery_mode))) {
    console.error('refused: philosopher-v8 requires board.discovery_mode = exploratory_open | locked_decision');
    process.exit(2);
  }
}
if (independence.mode === 'degraded_single_model') {
  if (!independence.degraded_debt_ref) { console.error('refused: degraded mode requires board.degraded_single_model_ref'); process.exit(2); }
  const debtFile = path.join(WS, 'ledger/debts', `${independence.degraded_debt_ref}.json`);
  if (!fs.existsSync(debtFile)) { console.error(`refused: missing debt ${independence.degraded_debt_ref}`); process.exit(2); }
  const debt = JSON.parse(fs.readFileSync(debtFile, 'utf8'));
  if (debt.status !== 'open') { console.error(`refused: degraded debt ${independence.degraded_debt_ref} is ${debt.status}`); process.exit(2); }
  if (!independence.sponsor_approval_ref) { console.error('refused: degraded mode requires board.degraded_single_model_sponsor_ref'); process.exit(2); }
  const allowlist = loadDegradedAllowlist(ROOT);
  if (!allowlist.has(independence.degraded_debt_ref)) {
    console.error(`refused: degraded debt ${independence.degraded_debt_ref} is not in the engine degraded-models allowlist`);
    process.exit(2);
  }
}
const doc = {
  schema: 'drwho.campaign_governance.v1',
  campaign_id: board.campaign_id,
  goal_id: board.goal_id,
  policy: {
    id: board.campaign_policy,
    version: policyDoc.version,
    sha256: hashArtifact(ROOT, `policies/${board.campaign_policy}.json`, 'bytes-v1'),
  },
  domain: { id: domainId, lens_sha256: hashArtifact(ROOT, `domains/${domainId}.json`, 'bytes-v1') },
  ...(isV8Policy ? {
    discovery_mode: board.discovery_mode,
    sponsor_approval: {
      ref: board.sponsor_approval_ref,
      sha256: hashArtifact(WS, board.sponsor_approval_ref, 'utf8-text-v1'),
    },
  } : {}),
  independence,
  allowed_tools: (Array.isArray(registry.entries) ? registry.entries : []).map((e) => ({
    tool_id: e.tool_id, version: e.version, card_sha256: e.card_sha256, registry_epoch: e.registry_epoch,
  })),
  approved_at: new Date().toISOString(),
};
const out = path.join(WS, 'campaign', 'governance.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(`campaign governance written: ${out}`);
