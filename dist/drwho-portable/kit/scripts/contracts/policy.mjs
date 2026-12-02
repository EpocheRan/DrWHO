#!/usr/bin/env node
/** PR-03A campaign policy resolver. Workspaces cannot self-authorize legacy. */
import fs from 'node:fs';
import path from 'node:path';

export class PolicyResolutionError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'PolicyResolutionError';
    this.code = code;
    this.details = details;
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

export function loadPolicyCatalog(engineRoot) {
  const dir = path.join(engineRoot, 'policies');
  if (!fs.existsSync(dir)) throw new PolicyResolutionError('policy_catalog_missing', `missing policies directory: ${dir}`);
  const policies = new Map();
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    if (name.endsWith('.scope.json') || name === 'degraded-models.allowlist.json') continue;
    const doc = readJson(path.join(dir, name));
    if (doc && doc.schema === 'drwho.campaign_policy.v1' && typeof doc.policy_id === 'string') {
      policies.set(doc.policy_id, doc);
    }
  }
  return policies;
}

export function loadLegacyScopes(engineRoot) {
  const dir = path.join(engineRoot, 'policies');
  const scopes = [];
  if (!fs.existsSync(dir)) return scopes;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.scope.json')).sort()) {
    const doc = readJson(path.join(dir, name));
    if (doc && doc.schema === 'drwho.legacy_scope.v1' && doc.campaign_id) scopes.push({ ...doc, _file: name });
  }
  return scopes;
}

export function loadDegradedAllowlist(engineRoot) {
  const file = path.join(engineRoot, 'policies', 'degraded-models.allowlist.json');
  if (!fs.existsSync(file)) return new Map();
  const doc = readJson(file);
  return new Map((Array.isArray(doc.entries) ? doc.entries : []).map((e) => [e.debt_id, e]));
}

export function resolvePolicy({ engineRoot, board, historyEvents = [] }) {
  const policies = loadPolicyCatalog(engineRoot);
  const campaignId = board && board.campaign_id ? String(board.campaign_id) : null;
  if (!campaignId || campaignId === 'idle') {
    return {
      policy: policies.get('empty') || {
        policy_id: 'empty', legacy: false, enabled: true, independence_required: false,
        assurance_level: 'local_sequence_only', allow_settlement: false,
      },
      source: 'builtin-empty',
      legacy_scope: null,
    };
  }

  const requested = board && typeof board.campaign_policy === 'string' ? board.campaign_policy : null;
  if (requested && requested !== 'legacy-p1') {
    const policy = policies.get(requested);
    if (!policy) throw new PolicyResolutionError('unknown_policy', `campaign requests unknown policy ${requested}`);
    if (policy.enabled !== true) throw new PolicyResolutionError('policy_disabled', `campaign policy ${requested} is not activated`);
    return { policy, source: 'workspace-declared', legacy_scope: null };
  }

  const scopes = loadLegacyScopes(engineRoot).filter((s) => s.campaign_id === campaignId);
  if (scopes.length > 1) throw new PolicyResolutionError('ambiguous_legacy_scope', `multiple legacy scopes match ${campaignId}`);
  if (scopes.length === 1) {
    const maxSeq = historyEvents.reduce((m, ev) => (ev && Number.isInteger(ev.seq) ? Math.max(m, ev.seq) : m), 0);
    const eligibleThrough = Number(scopes[0].eligible_through_seq);
    const lateEvents = historyEvents.filter((ev) => ev && Number.isInteger(ev.seq) && ev.seq > eligibleThrough
      && (ev.type === 'campaign-freeze' || ev.type === 'recon-sealed' || ev.type === 'outcome-extracted'));
    if (!Number.isInteger(eligibleThrough) || maxSeq > eligibleThrough || lateEvents.length > 0) {
      throw new PolicyResolutionError('legacy_scope_expired', `legacy scope for ${campaignId} ends at seq ${eligibleThrough}, chain has seq ${maxSeq}`);
    }
    const policy = policies.get(scopes[0].policy_id || 'legacy-p1');
    if (!policy) throw new PolicyResolutionError('legacy_policy_missing', `legacy scope references missing policy ${scopes[0].policy_id}`);
    return {
      policy,
      source: 'engine-legacy-scope',
      legacy_scope: scopes[0],
      independence_status: policy.independence_required ? 'required' : 'degraded',
      degraded_finding: 'degraded_critic_unacknowledged',
    };
  }

  if (requested === 'legacy-p1') {
    throw new PolicyResolutionError('legacy_self_authorization_denied', 'a workspace may not declare legacy-p1 without an engine-side scope');
  }

  throw new PolicyResolutionError(
    'policy_resolution_required',
    `campaign ${campaignId} has no engine-side legacy scope and no explicit enabled campaign_policy`,
  );
}

export function assertPolicyAllowsSettlement(entry) {
  if (!entry || !entry.policy || entry.policy.allow_settlement !== true) {
    throw new PolicyResolutionError('settlement_not_allowed', 'selected policy does not allow settlement');
  }
  return entry;
}
