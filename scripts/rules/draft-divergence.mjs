#!/usr/bin/env node
/**
 * v7.0.1 草稿 → 分歧表方向校验。
 *
 * 旧漏洞：divergence 的 signs 由 Lead 手填，可以一边说“草稿支持等效”，
 * 一边在表里填相反符号来凑 DIGR。现在要求每份 HD 草稿显式声明
 * draft_predictions（question_id 或 endpoint_header + sign），冻结前
 * 由脚本逐格对账；未声明即拒签。
 */

const SIGNS = new Set(['+', '-', '0']);

function normalizePredictions(draft) {
  const list = Array.isArray(draft && draft.draft_predictions) ? draft.draft_predictions : [];
  return list.filter((p) => p && SIGNS.has(String(p.sign)));
}

function expectedSign(draft, candidate) {
  const preds = normalizePredictions(draft);
  const byQ = preds.find((p) => p.question_id && p.question_id === candidate.question_id);
  if (byQ) return { found: true, sign: String(byQ.sign), key: `question:${candidate.question_id}` };
  const endpoint = candidate.power_inputs && candidate.power_inputs.endpoint_header;
  const byEndpoint = preds.find((p) => p.endpoint_header && p.endpoint_header === endpoint);
  if (byEndpoint) return { found: true, sign: String(byEndpoint.sign), key: `endpoint:${endpoint}` };
  return { found: false };
}

export function validateDivergenceAgainstDrafts({ jump, divergence, drafts = [] }) {
  const errors = [];
  const draftById = new Map((Array.isArray(drafts) ? drafts : []).map((d) => [d && d.draft_id, d]));
  const poolIds = [...draftById.keys()].filter(Boolean);
  if (poolIds.length === 0) errors.push('divergence: no HD drafts available for sign audit');
  const candidates = Array.isArray(jump && jump.candidates) ? jump.candidates : [];
  const questions = Array.isArray(divergence && divergence.questions) ? divergence.questions : [];
  for (const cand of candidates) {
    const q = questions.find((x) => x && x.question_id === cand.question_id);
    if (!q || !Array.isArray(q.signs)) continue;
    if (!cand.power_inputs || typeof cand.power_inputs.endpoint_header !== 'string') {
      errors.push(`divergence: candidate ${cand.question_id} has no power_inputs.endpoint_header`);
      continue;
    }
    for (const draftId of poolIds) {
      const draft = draftById.get(draftId);
      const expected = expectedSign(draft, cand);
      if (!expected.found) {
        errors.push(`draft_direction_missing: ${draftId} must declare draft_predictions for ${cand.question_id} or endpoint "${cand.power_inputs.endpoint_header}"`);
        continue;
      }
      const actual = q.signs.find((s) => s && s.draft_id === draftId);
      if (!actual) {
        errors.push(`divergence_missing_sign: ${cand.question_id}/${draftId}`);
      } else if (String(actual.sign) !== expected.sign) {
        errors.push(`draft_direction_mismatch: ${cand.question_id}/${draftId} divergence=${actual.sign} draft=${expected.sign} (${expected.key})`);
      }
    }
  }
  return errors;
}
