#!/usr/bin/env node
/** v8 合成证据（三角互证）单元测试（5 项）。 */
import {
  deriveLineages, compositeEvidence, assertPriorCap,
} from '../../scripts/rules/confidence-spectrum.mjs';

let failures = 0;
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok ${name}`); }
  catch (error) { failures++; console.error(`@@ ${name} — ${error && error.message ? error.message : error}`); }
}
function assert(condition, message) { if (!condition) throw new Error(message || 'assertion failed'); }
function throwsWith(fn, code) {
  try { fn(); } catch (error) {
    assert(error.code === code, `expected ${code}, got ${error.code}`);
    return;
  }
  throw new Error(`expected ${code} to throw`);
}

check('1 lineage derivation groups dataset_id and keeps source slices', () => {
  const lineages = deriveLineages([
    { dataset_id: 'NCT-A', source_id: 'src-1' },
    { dataset_id: 'NCT-A', source_id: 'src-2' },
    { dataset_id: 'NCT-B', source_id: 'src-3' },
  ]);
  assert(lineages.length === 2, `expected 2 lineages, got ${lineages.length}`);
  assert(lineages[0].dataset_ids[0] === 'NCT-A', 'lineage order must be deterministic');
  assert(lineages[0].source_ids.length === 2, 'all slices of one dataset stay in one lineage');
});

check('2 one lineage takes max(logBF), never the sum', () => {
  const results = compositeEvidence([
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-A', logBF: 2.0 },
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-A', logBF: 1.0 },
  ], { confidence: { same_lineage_discount: 0.25 } });
  assert(results.length === 1, 'expected one hypothesis');
  assert(Math.abs(results[0].score - 0.5) < 1e-12, `expected 0.25*2=0.5, got ${results[0].score}`);
});

check('3 a single lineage may never be triangulated', () => {
  const results = compositeEvidence([{ hypothesis_id: 'H-0001', dataset_id: 'NCT-A', logBF: 2.0 }]);
  assert(results[0].triangulated === false, 'one lineage must not claim triangulation');
  assert(results[0].max_tier === 'L1', `single-lineage composite is L1, got ${results[0].max_tier}`);
});

check('4 composite max tier is capped at L2', () => {
  const results = compositeEvidence([
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-A', logBF: 1.0 },
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-B', logBF: 1.0 },
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-C', logBF: 1.0 },
  ]);
  assert(results[0].independent_lineages === 3, 'three independent lineages');
  assert(results[0].max_tier === 'L2', `composite max tier must be L2, got ${results[0].max_tier}`);
});

check('5 composite prior cap is 0.50', () => {
  assertPriorCap('L2', 0.5);
  throwsWith(() => assertPriorCap('L2', 0.6), 'prior_cap_exceeded');
});

console.log(`\ncomposite-evidence: ${passed}/${passed + failures} passed`);
process.exit(failures === 0 ? 0 : 1);
