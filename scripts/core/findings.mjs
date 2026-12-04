#!/usr/bin/env node
/** Stable structured findings over the legacy error/warning strings. */
const RULES = [
  [/^schemas\/manifest\.json:|^schemas\/.*schema_missing_or_tampered|unsupported schema keyword/, 'schema_contract'],
  [/^(history\/events\.jsonl|history\/HEAD\.json)/, 'history_chain'],
  [/^team\/tasks\//, 'task_contract'],
  [/^team\/board\.json/, 'board_contract'],
  [/^evidence\/|^sources\//, 'evidence_contract'],
  [/^hypotheses\//, 'hypothesis_contract'],
  [/^kills\//, 'redteam_contract'],
  [/^probes\//, 'probe_contract'],
  [/^ledger\//, 'ledger_contract'],
  [/^map\//, 'map_contract'],
  [/^tools\//, 'tool_contract'],
  [/^judge\/prefreeze-reviews\//, 'prefreeze_contract'],
  [/^judge\/freeze-tickets\//, 'freeze_contract'],
  [/^sources\/recon\//, 'recon_contract'],
  [/^sources\/scout\//, 'scout_contract'],
  [/^team\/manifest\.json/, 'team_contract'],
  [/^clerk_manifest\.json|^notebook\//, 'clerk_contract'],
  [/^writing\/.+discovery\.json/, 'discovery_contract'],
];
function codeFor(message) {
  const msg = String(message);
  const schema = /schema_missing_or_tampered/.exec(msg);
  if (schema) return 'schema_missing_or_tampered';
  if (/unsupported schema keyword/.test(msg)) return 'unsupported_schema_keyword';
  if (/anchored payload is missing/.test(msg)) return 'history_payload_missing';
  if (/payload_hash does not match/.test(msg)) return 'history_payload_tampered';
  if (/HEAD/.test(msg) && /truncated|count|head_hash/.test(msg)) return 'history_head_mismatch';
  if (/heterogeneous critic/.test(msg)) return 'heterogeneous_critic_violation';
  if (/policy_resolution_required|policy_disabled|legacy_self_authorization_denied|legacy_scope_expired/.test(msg)) return 'policy_resolution_failed';
  if (/contract_direction_conflict/.test(msg)) return 'contract_direction_conflict';
  if (/unaccounted_recon_endpoint_term/.test(msg)) return 'unaccounted_recon_endpoint_term';
  if (/mutated_after_campaign_freeze/.test(msg)) return 'mutated_after_campaign_freeze';
  if (/freeze ticket.*different bytes|already exists with different bytes/.test(msg)) return 'freeze_ticket_conflict';
  if (/workspace identity|write refused/.test(msg)) return 'workspace_write_denied';
  if (/hand_authored_recompute_mismatch/.test(msg)) return 'hand_authored_recompute_mismatch';
  if (/degenerating_ad_hoc_patch/.test(msg)) return 'degenerating_ad_hoc_patch';
  if (/unsupported_artifact_version/.test(msg)) return 'unsupported_artifact_version';
  if (/not a verbatim substring/.test(msg)) return 'evidence_span_not_verbatim';
  if (/tool_validity_domain_mismatch/.test(msg)) return 'tool_validity_domain_mismatch';
  // v7
  if (/temporal_honesty_violation/.test(msg)) return 'temporal_honesty_violation';
  if (/duplicate_contrast_passport/.test(msg)) return 'duplicate_contrast_passport';
  if (/dropped_source_anomaly_warning/.test(msg)) return 'dropped_source_anomaly_warning';
  if (/forged .*append|internal-only/.test(msg)) return 'forged_freeze_append_denied';
  if (/compiled_artifact_drift|compiled_spec_drift/.test(msg)) return 'compiled_artifact_drift';
  if (/unit_dimension_mismatch|unrecognized_recon_unit/.test(msg)) return 'unit_dimension_mismatch';
  if (/estimand_kind_mismatch/.test(msg)) return 'estimand_kind_mismatch';
  if (/residual_tensor_mismatch|hypothesis_evidence_mismatch|z_residual_mismatch|log_bf_mismatch|info_weight_mismatch/.test(msg)) return 'residual_tensor_mismatch';
  if (/supersedes_on_underpowered_noise|supersedes_on_inconclusive_kill|supersedes_on_low_snr_noise/.test(msg)) return 'supersedes_on_underpowered_noise';
  if (/degenerating_fragmentation|false_progressive_claim/.test(msg)) return 'degenerating_fragmentation';
  if (/maximin_orthogonality_violated|maximin_separator_missing|maximin_no_powered_cell|matrix_strawman_hypothesis/.test(msg)) return 'maximin_violation';
  if (/no_informative_question|pruned_underpowered_wall|consensus_question/.test(msg)) return 'jump_pruned';
  if (/promotion_underpowered|promotion_uses_exposed_outcome|promotion_artifact_drift/.test(msg)) return 'promotion_contract';
  if (/design_byte_drift|design_hash_conflict/.test(msg)) return 'design_hash';
  if (/exploration_claimed_verified|exploration_must_not_freeze/.test(msg)) return 'exploration_ceiling';
  if (/hypothesis_state_mismatch|contrast_state mismatch/.test(msg)) return 'decision_state_mismatch';
  if (/schema is missing|falling back to field checks/.test(msg)) return 'schema_missing';
  // v8 机器哲人：置信度光谱 / Clerk 分权 / 三层发现 / 惊奇回旋
  if (/clerk_manifest_missing|clerk_manuscript_missing|clerk_manuscript_section_missing|clerk_receipt_missing|clerk_final_receipt_missing/.test(msg)) return 'clerk_manuscript_missing';
  if (/receipt_ack_missing|receipt_ack_mismatch|final_receipt_ack_missing|final_receipt_ack_mismatch/.test(msg)) return 'receipt_ack_mismatch';
  if (/clerk_artifact_drift|clerk_semantic_drift|clerk_numeric_fabrication/.test(msg)) return 'clerk_semantic_drift';
  if (/clerk_unresolved_decision/.test(msg)) return 'clerk_unresolved_decision';
  if (/source_note_anchor_missing|source_note_anchor_mismatch/.test(msg)) return 'source_note_anchor_missing';
  if (/l3_requires_verified|only_l3_may_be_verified/.test(msg)) return 'only_l3_may_be_verified';
  if (/l2_claim_in_confirmed_section/.test(msg)) return 'l2_claim_in_confirmed_section';
  if (/composite_requires_two_lineages|same_lineage_inflation/.test(msg)) return 'composite_requires_two_lineages';
  if (/non_monotone_shape_missing/.test(msg)) return 'non_monotone_shape_missing';
  if (/surprise_round_without_new_evidence/.test(msg)) return 'surprise_round_without_new_evidence';
  if (/surprise_round_exceeded/.test(msg)) return 'surprise_round_exceeded';
  if (/discovery_report_missing/.test(msg)) return 'discovery_report_missing';
  if (/exploratory_mode_cannot_settle/.test(msg)) return 'exploratory_mode_cannot_settle';
  if (/locked_mode_requires_freeze/.test(msg)) return 'locked_mode_requires_freeze';
  if (/tier_mismatch|holdout_mismatch|holdout_contaminated/.test(msg)) return 'tier_mismatch';
  if (/new_json_expansion_forbidden/.test(msg)) return 'new_json_expansion_forbidden';
  if (/campaign_tasks_shortcut/.test(msg)) return 'campaign_tasks_shortcut';
  if (/gadfly_transcription_|gadfly_review_missing|gadfly_checks_missing|gadfly_check_conflict/.test(msg)) return 'gadfly_transcription_mismatch';
  if (/gadfly_fail_blocks_settlement/.test(msg)) return 'gadfly_fail_blocks_settlement';
  if (/text_span_missing_input|probe_input_/.test(msg)) return 'text_span_missing_input';
  if (/evidence_ladder_/.test(msg)) return 'evidence_ladder_mismatch';
  if (/residual_prior_/.test(msg)) return 'residual_prior_mismatch';
  return 'legacy_rule_violation';
}
function ruleFor(message) {
  const msg = String(message);
  for (const [re, rule] of RULES) if (re.test(msg)) return rule;
  return 'legacy.compat';
}
function artifactFor(message) {
  const m = /^([A-Za-z0-9_.\-/]+(?:\.json|\.mjs|\.md))(?::)/.exec(String(message));
  return m ? m[1] : null;
}
export function findingsFromMessages(messages, severity = 'error') {
  return (Array.isArray(messages) ? messages : []).map((message, index) => ({
    code: codeFor(message),
    rule_id: ruleFor(message),
    severity,
    artifact: artifactFor(message),
    json_path: null,
    message: String(message),
    index,
  }));
}
export function summarizeFindings(findings) {
  const byCode = {};
  for (const f of findings) byCode[f.code] = (byCode[f.code] || 0) + 1;
  return { total: findings.length, errors: findings.filter((f) => f.severity === 'error').length, by_code: byCode };
}
