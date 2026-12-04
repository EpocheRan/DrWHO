#!/usr/bin/env node
/**
 * v8 四阶置信度光谱单元测试（10 项）。
 * 只测纯函数；不读研究数据、不依赖工作区。
 */
import {
  EPISTEMIC_TIERS, classifyEvidenceTier, assertTierStatus, assertPriorCap,
  deriveLineages, compositeEvidence, detectSameLineageInflation,
} from '../../scripts/rules/confidence-spectrum.mjs';

let failures = 0;
let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok ${name}`);
  } catch (error) {
    failures++;
    console.error(`@@ ${name} — ${error && error.message ? error.message : error}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message || 'assertion failed');
}
function throwsWith(fn, code) {
  try { fn(); } catch (error) {
    assert(error.code === code, `expected code ${code}, got ${error.code}: ${error.message}`);
    return;
  }
  throw new Error(`expected ${code} to throw`);
}

check('1 L3: primary A/B + high power + local recompute', () => {
  const { tier } = classifyEvidenceTier({
    source_type: 'primary_text', reliability: 'B', power_at_target: 0.92, recomputed_locally: true, pre_registered: true,
  });
  assert(tier === 'L3', `expected L3, got ${tier}`);
  assertTierStatus(tier, 'verified');
});

check('2 L2: underpowered primary evidence becomes directional_signal', () => {
  const { tier } = classifyEvidenceTier({
    source_type: 'primary_text', reliability: 'A', power_at_target: 0.31, recomputed_locally: true,
  });
  assert(tier === 'L2', `expected L2, got ${tier}`);
  assertTierStatus(tier, 'directional_signal');
  assertTierStatus(tier, 'post_freeze_exploratory');
});

check('3 L2 may never be filed as verified', () => {
  throwsWith(() => assertTierStatus('L2', 'verified'), 'only_l3_may_be_verified');
});

check('4 L3 without a local recompute is impossible', () => {
  const { tier } = classifyEvidenceTier({
    source_type: 'primary_text', reliability: 'A', power_at_target: 0.95, recomputed_locally: false,
  });
  assert(tier !== 'L3', 'a passport without recompute may not claim L3');
  assert(tier === 'L2', `expected L2, got ${tier}`);
});

check('5 same dataset counts as one lineage regardless of source slices', () => {
  const lineages = deriveLineages([
    { dataset_id: 'NCT00000088', source_id: 'src-0001' },
    { dataset_id: 'NCT00000088', source_id: 'src-0002' },
    { dataset_id: 'NCT00000088', source_id: 'src-0003' },
  ]);
  assert(lineages.length === 1, `expected 1 lineage, got ${lineages.length}`);
  assert(lineages[0].source_ids.length === 3, 'all three slices must stay inside the single lineage');
});

check('6 two independent L2 lineages may triangulate but stay L2', () => {
  const results = compositeEvidence([
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-A', logBF: 1.2 },
    { hypothesis_id: 'H-0001', dataset_id: 'NCT-B', logBF: 0.9 },
  ]);
  assert(results.length === 1, 'expected one hypothesis');
  assert(results[0].triangulated === true, 'two independent lineages must be triangulable');
  assert(results[0].max_tier === 'L2', `max tier must be L2, got ${results[0].max_tier}`);
});

check('7 one hundred L2 signals still never compose into L3', () => {
  const items = [];
  for (let i = 0; i < 100; i++) items.push({ hypothesis_id: 'H-0001', dataset_id: `NCT-${i % 2}`, logBF: 0.5 });
  const results = compositeEvidence(items);
  assert(results[0].max_tier === 'L2', `max tier must stay L2, got ${results[0].max_tier}`);
  assert(results[0].independent_lineages === 2, `expected 2 lineages, got ${results[0].independent_lineages}`);
});

check('8 L1 prior above 0.25 is rejected', () => {
  assertPriorCap('L1', 0.20);
  throwsWith(() => assertPriorCap('L1', 0.30), 'prior_cap_exceeded');
});

check('9 L0 that cites sources still stays hypothesis', () => {
  const { tier } = classifyEvidenceTier({ source_type: 'llm_generated', reliability: 'D', prior: 0.05 });
  assert(tier === 'L0', `expected L0, got ${tier}`);
  assertTierStatus(tier, 'hypothesis');
  throwsWith(() => assertTierStatus(tier, 'verified'), 'only_l3_may_be_verified');
});

check('10 LLM-generated material can only ever be L0', () => {
  const { tier } = classifyEvidenceTier({
    source_type: 'llm_generated', reliability: 'A', power_at_target: 0.99, recomputed_locally: true,
  });
  assert(tier === 'L0', `expected L0, got ${tier}`);
});

check('11 same-lineage inflation is detected', () => {
  const problems = detectSameLineageInflation([
    { lineage_id: 'LIN-0001', dataset_ids: ['NCT-A'], source_ids: ['src-1'] },
    { lineage_id: 'LIN-0002', dataset_ids: ['NCT-A'], source_ids: ['src-1'] },
  ]);
  assert(problems.length > 0 && /same_lineage_inflation/.test(problems[0]), 'duplicate lineage was not detected');
});

check('12 tier order is fixed L3>L2>L1>L0', () => {
  assert(JSON.stringify(EPISTEMIC_TIERS) === JSON.stringify(['L3', 'L2', 'L1', 'L0']), 'tier order changed');
});

console.log(`\nconfidence-spectrum: ${passed}/${passed + failures} passed`);
process.exit(failures === 0 ? 0 : 1);
