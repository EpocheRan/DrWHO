#!/usr/bin/env node
/**
 * Independent oracle for two high-risk semantics. Deliberately does not import
 * the judge or the clinical handler implementations.
 */
export function directionConflict(hExpected, dmActual) {
  return String(hExpected) !== String(dmActual);
}

export function termCoverageFindings(terms, bucket, legacyOptions = {}) {
  const accounted = new Set();
  for (const x of bucket.term_assignments || []) accounted.add(String(x.term).toLowerCase());
  for (const x of bucket.negative_control_terms || []) accounted.add(String(x).toLowerCase());
  for (const x of bucket.excluded_with_reason || []) accounted.add(String(x.term).toLowerCase());
  const organWords = legacyOptions.organWords || ['gastro', 'respir', 'oropharyn'];
  const maxTerms = legacyOptions.maxTerms || 40;
  const relevant = terms.length <= maxTerms
    || terms.some((t) => organWords.some((w) => String(t.organ_system).toLowerCase().includes(w)));
  if (!relevant) return [];
  return terms.map((t) => String(t.term)).filter((t) => !accounted.has(t.toLowerCase()));
}

export const ORACLE_CASES = [
  { id: 'direction-same', h: 'exposed_gt_comparator', dm: 'exposed_gt_comparator', conflict: false },
  { id: 'direction-flip', h: 'exposed_gt_comparator', dm: 'exposed_lt_comparator', conflict: true },
  { id: 'direction-string', h: 'exposed_gt_comparator', dm: 'exposed_gt_comparator', conflict: false },
];
