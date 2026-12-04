#!/usr/bin/env node
/** Immutable campaign governance validation and board projection helpers. */
import fs from 'node:fs';
import path from 'node:path';
import { hashArtifact, readJsonArtifact } from '../core/workspace.mjs';
import { findEntry } from '../tools/registry-v2.mjs';

export function governancePath(workspaceRoot) {
  return path.join(workspaceRoot, 'campaign', 'governance.json');
}

export function loadGovernance(workspaceRoot) {
  const file = governancePath(workspaceRoot);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function validateGovernance(workspaceRoot, engineRoot, board, errors) {
  const governance = loadGovernance(workspaceRoot);
  if (!governance) {
    errors.push('campaign/governance.json: governance_missing — full campaigns require immutable campaign governance');
    return null;
  }
  if (governance.schema !== 'drwho.campaign_governance.v1') errors.push('campaign/governance.json: invalid schema');
  if (governance.campaign_id !== board.campaign_id) errors.push('campaign/governance.json: campaign_id does not match board');
  if (governance.goal_id !== board.goal_id) errors.push('campaign/governance.json: goal_id does not match board');
  try {
    const policyHash = hashArtifact(engineRoot, `policies/${governance.policy.id}.json`, 'bytes-v1');
    if (governance.policy.sha256 !== policyHash) errors.push('campaign/governance.json: policy hash does not match engine policy');
    const lensHash = hashArtifact(engineRoot, `domains/${governance.domain.id}.json`, 'bytes-v1');
    if (governance.domain.lens_sha256 !== lensHash) errors.push('campaign/governance.json: lens hash does not match engine domain');
  } catch (error) {
    errors.push(`campaign/governance.json: ${error.message}`);
  }
  if (governance.independence?.mode === 'degraded_single_model') {
    if (!governance.independence.degraded_debt_ref) errors.push('campaign/governance.json: degraded mode needs degraded_debt_ref');
    if (!governance.independence.sponsor_approval_ref) errors.push('campaign/governance.json: degraded mode needs sponsor_approval_ref');
  }
  // v8：governance 必须把 discovery_mode 与 Sponsor 批准记录一起钉死。
  if (governance.policy && governance.policy.id === 'philosopher-v8') {
    if (governance.discovery_mode !== board.discovery_mode) {
      errors.push('campaign/governance.json: discovery_mode does not match team/board.json');
    }
    if (!governance.sponsor_approval || typeof governance.sponsor_approval.ref !== 'string') {
      errors.push('campaign/governance.json: sponsor_approval.ref is required under philosopher-v8 — an enabled policy still needs a per-campaign Sponsor record');
    } else {
      const abs = path.join(workspaceRoot, governance.sponsor_approval.ref);
      if (!fs.existsSync(abs)) errors.push(`campaign/governance.json: sponsor approval ${governance.sponsor_approval.ref} is missing`);
      else {
        const actual = hashArtifact(workspaceRoot, governance.sponsor_approval.ref, 'utf8-text-v1');
        if (governance.sponsor_approval.sha256 !== actual) {
          errors.push('campaign/governance.json: sponsor approval bytes changed after governance was created');
        }
      }
    }
  }
  if (!Array.isArray(governance.independence?.critic_roles) || !governance.independence.critic_roles.includes('Skeptic')) {
    errors.push('campaign/governance.json: critic_roles must include Skeptic');
  }
  for (const allowed of Array.isArray(governance.allowed_tools) ? governance.allowed_tools : []) {
    const entry = findEntry(engineRoot, allowed.tool_id, allowed.version);
    if (!entry) errors.push(`campaign/governance.json: allowed tool ${allowed.tool_id}@${allowed.version} has no registry entry`);
    else if (entry.card_sha256 !== allowed.card_sha256 || String(entry.registry_epoch) !== String(allowed.registry_epoch)) {
      errors.push(`campaign/governance.json: allowed tool ${allowed.tool_id} does not match registry snapshot`);
    }
  }
  return governance;
}

export function projectBoard(workspaceRoot) {
  const debts = [];
  const debtDir = path.join(workspaceRoot, 'ledger', 'debts');
  if (fs.existsSync(debtDir)) {
    for (const name of fs.readdirSync(debtDir).filter((n) => /^D-[0-9]{4}\.json$/.test(n))) {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(debtDir, name), 'utf8'));
        debts.push({ debt_id: doc.debt_id, status: doc.status });
      } catch { /* judge reports elsewhere */ }
    }
  }
  const tasks = [];
  const taskDir = path.join(workspaceRoot, 'team', 'tasks');
  if (fs.existsSync(taskDir)) {
    for (const name of fs.readdirSync(taskDir).filter((n) => /^T-[0-9]{4}\.json$/.test(n))) tasks.push(name.replace(/\.json$/, ''));
  }
  const open = debts.filter((d) => d.status === 'open').map((d) => d.debt_id).sort();
  const closed = debts.filter((d) => d.status === 'closed').map((d) => d.debt_id).sort();
  return { open_debts: open, closed_debts: closed, tasks: tasks.sort(), task_count: tasks.length };
}

export function checkBoardProjection(workspaceRoot, board, errors) {
  if (!board || board.schema !== 'drwho.board.v2') return;
  const projected = projectBoard(workspaceRoot);
  if (JSON.stringify([...(board.open_debts || [])].sort()) !== JSON.stringify(projected.open_debts)) {
    errors.push('team/board.json: board_projection_stale — open_debts differs from ledger/debts projection');
  }
  if (JSON.stringify([...(board.tasks || [])].sort()) !== JSON.stringify(projected.tasks)) {
    errors.push('team/board.json: board_projection_stale — tasks differs from team/tasks projection');
  }
}
