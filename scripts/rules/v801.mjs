#!/usr/bin/env node
/**
 * v8.0.1 deterministic audit helpers.
 *
 * These are deliberately small pure-ish functions shared by judge.mjs and the
 * test suite. They do not decide science; they only catch bookkeeping that
 * drifted away from the files on disk.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Engine-side grandfather allowlist for v8.0.0/early-8.0.1 campaigns anchored
 * before the role-task & intra-source settlement bolt. Workspaces may NOT
 * self-exempt by omitting or downgrading clerk_manifest.engine_version.
 */
export const V800_GRANDFATHERED_CAMPAIGNS = Object.freeze(new Set([
  'P8-sleep-cardiac-philosopher',
  'P9-sleep-dose-cardiac-philosopher',
  'P10-sleep-dose-objective',
  'P11-sleep-apnea-hypertension',
]));

const BUILDER_ROLES = new Set(['Philosopher', 'Explorer', 'Abducer', 'Experimenter']);
const CRITIC_ROLES = new Set(['Gadfly', 'Skeptic']);

/**
 * Anti-shortcut bolt: a campaign may not leave board.tasks=[] to bypass role
 * write-scopes and heterogeneous critic verification via a one-shot script.
 */
export function campaignRoleSeparationErrors({ mode, hasFreeze, hasSettlement, hasDiscovery, campaignTasks }) {
  if (!hasFreeze && !hasSettlement && !hasDiscovery) return [];
  const doneRoles = new Set(
    (Array.isArray(campaignTasks) ? campaignTasks : [])
      .filter((t) => t && t.doc && t.doc.state === 'done')
      .map((t) => String(t.doc.owner_role || '')),
  );
  const missing = [];
  if (![...BUILDER_ROLES].some((r) => doneRoles.has(r))) missing.push('Philosopher|Explorer');
  if (!doneRoles.has('Clerk')) missing.push('Clerk');
  if (mode === 'locked_decision' && hasFreeze && !doneRoles.has('PreFreezeAuditor')) missing.push('PreFreezeAuditor');
  if ((hasSettlement || (mode === 'exploratory_open' && hasDiscovery)) && ![...CRITIC_ROLES].some((r) => doneRoles.has(r))) {
    missing.push('Gadfly');
  }
  if (mode === 'locked_decision' && hasSettlement && !doneRoles.has('Reader')) missing.push('Reader');
  return missing.length
    ? [`team/board.json: campaign_tasks_shortcut — missing completed role task card(s): ${missing.join(', ')} (board.tasks may not be empty to bypass role/critic checks)`]
    : [];
}

export function normalizeNumericText(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/,/g, '');
}

export function numericStrings(text) {
  const out = new Set();
  for (const raw of normalizeNumericText(text).match(/-?\d+(?:\.\d+)?/g) || []) {
    out.add(raw);
    if (raw.includes('.')) out.add(raw.replace(/0+$/, '').replace(/\.$/, ''));
    if (raw.startsWith('0.')) out.add(raw.slice(1));
    if (raw.startsWith('-0.')) out.add(`-${raw.slice(2)}`);
  }
  return out;
}

/** Primary input values a probe used (arm means, not derived SE/CI). */
export function primaryInputMeans(input) {
  const values = [];
  const contrasts = Array.isArray(input && input.contrasts) ? input.contrasts : [];
  for (const c of contrasts) {
    if (!c || typeof c !== 'object') continue;
    if (c.kind === 'twogroup' || c.kind === 'two_group') {
      if (c.a && typeof c.a.mean === 'number') values.push(c.a.mean);
      if (c.b && typeof c.b.mean === 'number') values.push(c.b.mean);
    } else if (c.kind === 'lsmean' || c.kind === 'ls_mean') {
      if (c.a && typeof c.a.mean === 'number') values.push(c.a.mean);
      if (c.b && typeof c.b.mean === 'number' && c.b.mean !== 0) values.push(c.b.mean);
    } else {
      if (c.exposed && typeof c.exposed.mean === 'number') values.push(c.exposed.mean);
      if (c.comparator && typeof c.comparator.mean === 'number') values.push(c.comparator.mean);
      if (c.a && typeof c.a.mean === 'number') values.push(c.a.mean);
      if (c.b && typeof c.b.mean === 'number') values.push(c.b.mean);
    }
  }
  return [...new Set(values)];
}

export function probeInputPathFor(scriptPath, workspaceRoot) {
  const rel = String(scriptPath || '').replace(/\\/g, '/');
  const m = /^(probes\/.+)\.mjs$/.exec(rel);
  if (!m) return null;
  const stem = m[1].replace(/-recompute$/, '');
  const candidates = [`${stem}-input.json`, `${m[1]}-input.json`];
  for (const candidate of candidates) {
    const abs = path.join(workspaceRoot, candidate);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

/** @returns {string[]} errors for text_span not containing primary probe means. */
export function textSpanInputErrors({ textSpan, inputPath }) {
  const errors = [];
  if (!inputPath) return ['probe_input_missing — recompute has no readable *-input.json'];
  let input;
  try { input = JSON.parse(fs.readFileSync(inputPath, 'utf8')); } catch (error) {
    return [`probe_input_invalid — ${error.message}`];
  }
  const means = primaryInputMeans(input);
  if (means.length === 0) return ['probe_input_empty — no primary arm means found in *-input.json'];
  const tokens = numericStrings(textSpan);
  for (const value of means) {
    const variants = numericStrings(String(value));
    if (![...variants].some((v) => tokens.has(v))) {
      errors.push(`text_span_missing_input — primary input value ${value} is not present in the passport text_span`);
    }
  }
  return errors;
}

/** Source identity keys accepted by the v8 holdout contamination check. */
export function sourceIdentityKeys(source) {
  if (!source || typeof source !== 'object') return [];
  return [source.dataset_id, source.nct_id, source.pmcid, source.pmid]
    .filter((x) => typeof x === 'string' && x.length > 0)
    .map(String);
}

/**
 * Compare settlement.evidence_ladder against actual passports.
 * @param {Array<{doc:object,where:string}>} settlements
 * @param {Map<string,object>} evidenceIndex
 */
export function evidenceLadderErrors(settlements, evidenceIndex) {
  const errors = [];
  for (const { doc, where } of settlements) {
    const ladder = doc && doc.evidence_ladder;
    if (!ladder || typeof ladder !== 'object') {
      errors.push(`${where}: evidence_ladder_missing — a v8 settlement must reconcile L3/L2/L1 against evidence/*.json`);
      continue;
    }
    const settledAt = Date.parse(doc.settled_at);
    const listed = new Set();
    for (const tier of ['L3', 'L2', 'L1']) {
      const ids = Array.isArray(ladder[tier]) ? ladder[tier] : [];
      for (const id of ids) {
        listed.add(id);
        const ev = evidenceIndex.get(id);
        if (!ev) { errors.push(`${where}: evidence_ladder_unknown — ${tier} lists ${id} with no evidence passport`); continue; }
        if (ev.epistemic_tier !== tier) {
          errors.push(`${where}: evidence_ladder_mismatch — ${id} is listed ${tier} but its passport says ${ev.epistemic_tier}`);
        }
        if (tier === 'L3' && ev.status !== 'verified') {
          errors.push(`${where}: evidence_ladder_mismatch — L3 ${id} is not verified`);
        }
      }
    }
    for (const [id, ev] of evidenceIndex) {
      if (!ev || Number(ev.schema_version) < 4 || listed.has(id)) continue;
      // A post-settlement appendix (V8-29/V8-31) is intentionally not back-filled
      // into the already-settled ladder; only evidence existing at settlement time
      // must be accounted for.
      const generatedAt = Date.parse(ev.generated_at);
      if (Number.isFinite(settledAt) && Number.isFinite(generatedAt) && generatedAt > settledAt) continue;
      errors.push(`${where}: evidence_ladder_unaccounted — ${id} (${ev.epistemic_tier}/${ev.status}) is not listed in the settlement ladder`);
    }
  }
  return errors;
}

/**
 * A directional hypothesis may not send mu=0 into the residual tensor:
 * that erases its predicted_center and makes logBF blind to direction.
 * `indistinguishable` predictions keep mu=0 by definition.
 */
export function residualPriorErrors(inferenceDocs, hypothesisIndex) {
  const errors = [];
  for (const { doc: inf, where } of inferenceDocs) {
    if (!inf || Number(inf.schema_version) < 3) continue;
    const residuals = Array.isArray(inf.residuals) ? inf.residuals : [];
    const contrasts = new Map((Array.isArray(inf.contrasts) ? inf.contrasts : []).map((c) => [c.contrast_id, c]));
    for (const residual of residuals) {
      const hyp = hypothesisIndex.get(residual.hypothesis_id);
      if (!hyp || !hyp.doc) continue;
      const contrast = contrasts.get(residual.contrast_id);
      if (!contrast) continue;
      const prediction = (Array.isArray(hyp.doc.matrix_predictions) ? hyp.doc.matrix_predictions : [])
        .find((p) => String(p.regime_id) === String(contrast.regime_id));
      if (!prediction) continue;
      const order = String(prediction.expected_order || '');
      const directional = order === 'exposed_gt_comparator' || order === 'exposed_lt_comparator';
      if (!directional) {
        if (Math.abs(Number(residual.mu)) > 1e-12) {
          errors.push(`${where}: residual_prior_mismatch — ${residual.hypothesis_id}/${contrast.contrast_id} predicts ${order}, so mu must be 0`);
        }
        continue;
      }
      const center = typeof prediction.predicted_center === 'number' ? prediction.predicted_center : null;
      if (center === null) {
        errors.push(`${where}: residual_prior_missing — ${residual.hypothesis_id}/${contrast.contrast_id} is directional but has no predicted_center`);
      } else if (typeof residual.mu !== 'number' || Math.abs(residual.mu - center) > 1e-12) {
        errors.push(`${where}: residual_prior_mismatch — ${residual.hypothesis_id}/${contrast.contrast_id} mu=${residual.mu} but predicted_center=${center}`);
      }
    }
  }
  return errors;
}
