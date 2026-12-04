#!/usr/bin/env node
/**
 * v7.0.1 冻结前 DIGR 闸门（compiler/historian 共用）。
 *
 * 关键约束：DIGR 的 leverage 取决于 SP 中「未 verified 的高价值格」。
 * 这个状态在结算后会被 MapKeeper 回写，因此**只能在 freeze-campaign 签票前**
 * 用当时的 SP 快照做一次权威复算；票据绑定 JP 字节后，judge 不再用事后 SP
 * 反推冻结工件。本模块把复算逻辑从 judge 抽出来，避免签票器漏检。
 */
import { normalizedEntropy, powerForCandidate, isOpenCrack, countUnattackedHighValue } from '../power/metrics.mjs';

export class DigrError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'DigrError';
    this.code = code;
  }
}

function candidateField(candidate, primary, legacy) {
  return candidate[primary] !== undefined ? candidate[primary] : candidate[legacy];
}

/**
 * @param {object} args
 * @param {object} args.candidate JP v2 candidate
 * @param {object} args.reconRecord recon record for candidate.power_inputs.dataset_id
 * @param {object} args.spaceDoc SP v2 document (current pre-freeze state)
 * @param {Array<{doc:object}>} args.crackDocs crack docs
 * @returns {{eigr:number,hSplit:number,power:number,leverage:number,fRecon:number,cCompute:number,pruned:string|null}}
 */
/** v8：低功效候选不再被剪枝消失，而是挂成 parked_weak_signal（弱信号不拒收）。 */
export const WEAK_SIGNAL_DISPOSITION = 'parked_weak_signal';

export function computeCandidateDigr({ candidate, reconRecord, spaceDoc, crackDocs, allowParkedWeakSignal = false }) {
  const q = candidate && candidate.question_id;
  const signs = candidate && candidate._signs;
  if (!Array.isArray(signs)) throw new DigrError('digr_signs_missing', `${q || '?'}: divergence sign table missing`);
  const hSplit = normalizedEntropy(signs.map((s) => s.sign));
  const power = powerForCandidate(candidate, reconRecord);
  const leverage = 1
    + 0.5 * (Array.isArray(candidate.linked_crack_refs)
      ? candidate.linked_crack_refs.filter((ref) => isOpenCrack(crackDocs, ref)).length : 0)
    + 0.3 * countUnattackedHighValue({ doc: spaceDoc }, candidate.target_cells);
  const fRecon = candidateField(candidate, 'f_recon', 'F_recon');
  const cCompute = candidateField(candidate, 'c_compute', 'C_compute');
  if (fRecon !== 0 && fRecon !== 1) throw new DigrError('digr_f_recon_invalid', `${q}: f_recon must be 0/1`);
  if (!(cCompute > 0)) throw new DigrError('digr_c_compute_invalid', `${q}: c_compute must be > 0`);
  const underpowered = power.power < 0.10;
  const pruned = fRecon !== 1 ? 'pruned_zero_recon'
    : underpowered ? (allowParkedWeakSignal ? WEAK_SIGNAL_DISPOSITION : 'pruned_underpowered_wall')
      : hSplit === 0 ? 'pruned_consensus_no_information' : null;
  const eigr = hSplit * power.power * leverage * (fRecon === 1 ? 1 : 0) / cCompute;
  return { eigr, hSplit, power: power.power, leverage, fRecon, cCompute, pruned, underpowered };
}

/**
 * 冻结前的完整 JP v2 审计。返回 `{ errors, selected, computed }`，不抛异常；
 * `divergenceText` 是 divergence 文件的原始字节（用于 sha256 绑定）。
 */
export function validateJumpPortfolioForFreeze({
  jump, recon, spaceDoc, crackDocs = [], divergence, divergenceText, poolIds = [], allowParkedWeakSignal = false,
}) {
  const errors = [];
  const computed = [];
  const jpWhere = 'ledger/jumps';
  if (!jump || Number(jump.schema_version) < 2) return { errors: [`${jpWhere}: JP v2 required for v7 freeze`], computed };
  if (!divergence || !divergenceText) {
    errors.push(`${jpWhere}: divergence document/text missing`);
    return { errors, computed };
  }
  if (typeof jump.divergence_sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(jump.divergence_sha256)) {
    errors.push(`${jpWhere}: divergence_sha256 missing/invalid`);
  }
  // 这里的 sha256 由调用方注入，避免本规则模块反向依赖文件系统。
  if (typeof jump._computedDivergenceSha256 === 'string' && jump._computedDivergenceSha256 !== jump.divergence_sha256) {
    errors.push(`${jpWhere}: divergence_sha256_mismatch`);
  }
  const divIds = Array.isArray(divergence.draft_ids) ? divergence.draft_ids : [];
  if (divIds.length < 6) errors.push(`${jpWhere}: divergence needs >=6 draft ids`);
  for (const id of poolIds) if (!divIds.includes(id)) errors.push(`${jpWhere}: divergence not covering ${id}`);

  const candidates = Array.isArray(jump.candidates) ? jump.candidates : [];
  if (candidates.length < 6) errors.push(`${jpWhere}: jump portfolio needs >=6 candidates`);
  const rec = recon && Array.isArray(recon.records)
    ? recon.records.find((r) => r && r.dataset_id === (candidates[0] && candidates[0].power_inputs && candidates[0].power_inputs.dataset_id))
    : null;
  for (const cand of candidates) {
    const q = cand && cand.question_id;
    const question = Array.isArray(divergence.questions)
      ? divergence.questions.find((x) => x && x.question_id === q) : null;
    if (!question || !Array.isArray(question.signs)) {
      errors.push(`${jpWhere}: divergence question ${q || '?'} missing sign table`);
      continue;
    }
    for (const id of poolIds) {
      if (!question.signs.some((s) => s && s.draft_id === id)) errors.push(`${jpWhere}: divergence question ${q} missing sign for ${id}`);
    }
    const dsId = cand.power_inputs && cand.power_inputs.dataset_id;
    const recFor = recon && Array.isArray(recon.records) ? recon.records.find((r) => r && r.dataset_id === dsId) : rec;
    if (!recFor) { errors.push(`${jpWhere}: candidate ${q} power_inputs dataset not in recon`); continue; }
    let row;
    try {
      row = computeCandidateDigr({
        candidate: { ...cand, _signs: question.signs },
        reconRecord: recFor, spaceDoc, crackDocs, allowParkedWeakSignal,
      });
    } catch (error) {
      errors.push(`${jpWhere}: ${error.code || 'digr_error'} for ${q || '?'}: ${error.message}`);
      continue;
    }
    computed.push({ question_id: q, ...row, disposition: cand.disposition });
    if (Math.abs(Number(cand.eigr) - row.eigr) > 1e-9) {
      errors.push(`${jpWhere}: eigr_mismatch for ${q} declared ${cand.eigr}, recomputed ${row.eigr}`);
    }
    if (row.pruned && String(cand.disposition) !== row.pruned) {
      errors.push(`${jpWhere}: candidate ${q} should be ${row.pruned}, declared ${cand.disposition}`);
    }
    if (!row.pruned && q === jump.selected_question_id && cand.disposition !== 'selected_primary') {
      errors.push(`${jpWhere}: selected candidate ${q} disposition must be selected_primary`);
    }
    if (!row.pruned && q !== jump.selected_question_id && cand.disposition === 'selected_primary') {
      errors.push(`${jpWhere}: non-selected candidate ${q} may not claim selected_primary`);
    }
  }
  const selected = candidates.find((c) => c && c.question_id === jump.selected_question_id);
  const scored = computed.filter((x) => !x.pruned);
  if (!selected) errors.push(`${jpWhere}: selected_question_id not among candidates`);
  else if (!scored.some((x) => x.question_id === selected.question_id)) {
    errors.push(`${jpWhere}: selected_question_id is pruned — no informative question selected`);
  } else {
    const best = scored.reduce((m, x) => (x.eigr > m.eigr ? x : m), scored[0]);
    const selectedRow = scored.find((x) => x.question_id === selected.question_id);
    if (Math.abs(best.eigr - selectedRow.eigr) > 1e-9) {
      errors.push(`${jpWhere}: selected_question_id is not the highest non-pruned DIGR (${best.question_id} ${best.eigr} > ${selected.question_id} ${selectedRow.eigr})`);
    }
  }
  return { errors, selected, computed };
}
