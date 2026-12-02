#!/usr/bin/env node
/** Trusted clinical lens handlers. Workspaces select these by id; they cannot ship code. */
export const CLINICAL_HANDLERS = {
  'clinical.sparse_2x2': {
    version: 1,
    params: {
      min_arm_n: { type: 'integer', minimum: 1, maximum: 100000 },
      max_ci_ratio: { type: 'number', minimum: 1, maximum: 1e9 },
    },
    run({ result, passport, params }) {
      const inputStudy = result && result.input && Array.isArray(result.input.studies) ? result.input.studies[0] : null;
      const rrCi = result && result.results && Array.isArray(result.results.studies) && result.results.studies[0]
        ? result.results.studies[0].rr && result.results.studies[0].rr.ci95 : null;
      if (!inputStudy || !['a', 'b', 'c', 'd'].every((k) => Number.isInteger(inputStudy[k]))) return [];
      const n1 = inputStudy.a + inputStudy.b;
      const n2 = inputStudy.c + inputStudy.d;
      const ratio = Array.isArray(rrCi) && rrCi[0] > 0 ? rrCi[1] / rrCi[0] : null;
      const expectedSparse = Math.min(n1, n2) < params.min_arm_n || (ratio !== null && ratio > params.max_ci_ratio);
      const findings = [];
      findings.metadata = { expectedSparse, applicable: true };
      if (passport.sparse_underpowered !== expectedSparse) {
        findings.push({
          code: 'sparse_underpowered_flag_mismatch',
          message: `sparse_underpowered must be ${expectedSparse} (single arm n<${params.min_arm_n} or RR CI upper/lower >${params.max_ci_ratio}) — got ${passport.sparse_underpowered} (C-0006)`,
        });
      }
      return findings;
    },
  },
  'clinical.recon_full_modal': {
    version: 1,
    params: {},
    run({ recon }) {
      const findings = [];
      for (const rec of Array.isArray(recon.records) ? recon.records : []) {
        for (const field of ['adverse_event_terms_present', 'outcome_measures_headers', 'participant_flow_headers']) {
          if (rec && rec[field] === undefined) {
            findings.push({
              code: 'recon_full_modal_missing',
              message: `v6.4 recon record ${rec.dataset_id || '?'} is missing ${field} — full-modal headers must be recorded before the matrix is written (V64-08)`,
            });
          }
        }
      }
      return findings;
    },
  },
  'clinical.source_term_coverage': {
    version: 1,
    params: {
      organ_terms: { type: 'array', items: { type: 'string' } },
      max_terms_without_filter: { type: 'integer', minimum: 1 },
    },
    run({ reconRecord, bucket, params }) {
      const findings = [];
      const terms = Array.isArray(reconRecord.adverse_event_terms_present) ? reconRecord.adverse_event_terms_present : [];
      const accounted = new Set();
      for (const t of Array.isArray(bucket.term_assignments) ? bucket.term_assignments : []) accounted.add(String(t && t.term).toLowerCase());
      for (const t of Array.isArray(bucket.negative_control_terms) ? bucket.negative_control_terms : []) accounted.add(String(t).toLowerCase());
      for (const t of Array.isArray(bucket.excluded_with_reason) ? bucket.excluded_with_reason : []) accounted.add(String(t && t.term).toLowerCase());
      // Legacy semantics retained in the handler; changing the escape hatch is a separate behavior change.
      const targetOrgan = terms.length <= (params.max_terms_without_filter || 40)
        || terms.some((t) => (params.organ_terms || ['gastro', 'respir', 'oropharyn'])
          .some((word) => String(t && t.organ_system).toLowerCase().includes(String(word).toLowerCase())));
      if (!targetOrgan) return findings;
      for (const t of terms) {
        const name = String(t && t.term);
        if (!accounted.has(name.toLowerCase())) {
          findings.push({
            code: 'unaccounted_recon_endpoint_term',
            message: `unaccounted_recon_endpoint_term: ${bucket.dataset_id} recon lists "${name}" but datasets_grouping neither assigns, controls nor excludes it with a reason (V64-05)`,
          });
        }
      }
      return findings;
    },
  },
  'clinical.prefreeze_checks': {
    version: 1,
    params: {},
    run({ prefreeze }) {
      const required = [
        'prose_vs_matrix_direction_match',
        'exhaustive_recon_term_partition',
        'quantitative_decision_rules_bound',
        'intra_source_outcome_headers_accounted',
      ];
      return required
        .filter((name) => !prefreeze.checks || prefreeze.checks[name] === undefined)
        .map((name) => ({ code: 'prefreeze_checks_missing', message: `prefreeze review missing required clinical check ${name}` }));
    },
  },
  'clinical.intra_source_completeness': {
    version: 1,
    params: {},
    run({ kill }) {
      const findings = [];
      if (!kill.checks || !kill.checks.intra_source_completeness || typeof kill.checks.intra_source_completeness !== 'object') {
        findings.push({ code: 'intra_source_completeness_missing', message: 'intra_source_completeness missing — v6.4 red team must audit outcomeMeasuresModule/participantFlowModule inside already-fetched src-*.json (V64-09)' });
      } else if (!['pass', 'fail', 'blocked', 'weaken'].includes(String(kill.checks.intra_source_completeness.verdict))) {
        findings.push({ code: 'intra_source_completeness_invalid', message: 'checks.intra_source_completeness.verdict must be pass/fail/blocked/weaken (V64-09)' });
      }
      return findings;
    },
  },
};
