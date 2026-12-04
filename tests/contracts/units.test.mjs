#!/usr/bin/env node
/**
 * PR-08A 纯函数契约测试：量纲/估计量/编译投影/编译器拒绝码。
 * 不依赖研究库，不写仓库文件（临时目录由调用方清理）。
 */
import assert from 'node:assert/strict';
import { parseUnit, convert, classifyEstimandKind, UnitError } from '../../scripts/contracts/units.mjs';
import { compileContract, CompileError } from '../../scripts/campaign/compile-contract.mjs';

let checks = 0;
function ok(name, fn) {
  fn();
  checks++;
  console.log(`ok ${name}`);
}

// 1) 单位换算黄金用例（v1.0 的 1000x 错误锁死）
ok('units: mg/dL = 10 mg/L', () => assert.equal(convert(1, 'mg/dL', 'mg/L').value, 10));
ok('units: ng/mL = 1e-3 mg/L', () => assert.equal(convert(1, 'ng/mL', 'mg/L').value, 0.001));
ok('units: pg/mL = 1e-6 mg/L', () => assert.equal(convert(1, 'pg/mL', 'mg/L').value, 1e-6));
ok('units: pg/dL = 1e-8 mg/L', () => assert.equal(convert(1, 'pg/dL', 'mg/L').value, 1e-8));
ok('units: 3.9 mg/dL = 39 mg/L', () => assert.equal(convert(3.9, 'mg/dL', 'mg/L').value, 39));
ok('units: -0.5 mg/L = -0.05 mg/dL', () => assert.equal(convert(-0.5, 'mg/L', 'mg/dL').value, -0.05));
ok('units: cross-family rejected', () => {
  assert.throws(() => convert(1, 'mg/L', 'mmHg'), (e) => e instanceof UnitError && e.code === 'unit_dimension_mismatch');
});
ok('units: malformed m/m2 requires override', () => {
  assert.throws(() => convert(1, 'm/m2', 'mL/m2'), (e) => e instanceof UnitError && e.code === 'unrecognized_recon_unit');
});
ok('estimand: change from baseline', () => assert.equal(classifyEstimandKind({ title: 'Change in C-Reactive Protein at Months 6 and 12' }), 'change_from_baseline'));
ok('estimand: post level', () => assert.equal(classifyEstimandKind({ title: 'Left Ventricular Mass Index (4 Arm) - 12 Month' }), 'post_level'));
ok('estimand: auc', () => assert.equal(classifyEstimandKind({ title: 'AUC of craving curve' }), 'auc'));

// 1b) v8.1 additive units: structural cardiac endpoints (mass / length / mass index)
ok('units: 1 cm = 10 mm', () => assert.equal(convert(1, 'cm', 'mm').value, 10));
ok('units: 1 kg = 1000 g', () => assert.equal(convert(1, 'kg', 'g').value, 1000));
ok('units: g/m2 parses as mass_index', () => assert.equal(parseUnit('g/m²').family, 'mass_index'));
ok('units: 110 g/m2 = 0.11 kg/m2', () => assert.equal(convert(110, 'g/m2', 'kg/m2').value, 0.11));
ok('units: mass vs mass_concentration rejected', () => {
  assert.throws(() => convert(1, 'g', 'mg/L'), (e) => e instanceof UnitError && e.code === 'unit_dimension_mismatch');
});

// 2) 编译器投影：单一 spec 生成 100% 镜像
const recon = {
  records: [{
    dataset_id: 'NCT-UNIT-1',
    arm_or_series_labels: ['Film', 'Lozenge'],
    outcome_measures_headers: [{ title: 'Craving relief', unit: 'mmHg', measure_type: 'MEAN', param_type: 'MEAN', time_frame: '0-30 min' }],
  }],
};
const commitment = { targeted_datasets: ['NCT-UNIT-1'] };
const drafts = Array.from({ length: 8 }, (_, i) => ({ draft_id: `HD-000${i + 1}`, draft_slot: ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'][i % 4] }));
const baseRegime = {
  regime_id: 'R1', dataset_id: 'NCT-UNIT-1', exposed_arm: 'Film', comparator_arm: 'Lozenge',
  reachability: 'exists_now', metric_kind: 'continuous_mean', estimand_kind: 'post_level',
  endpoint_header: 'Craving relief', unit: 'mmHg', benefit_polarity: 'lower_is_better',
  null_band: { delta0: 0.5, delta1: 2 }, target_effect: { value: 2, unit: 'mmHg' },
  power_inputs: { n1: 100, n2: 100, sigma_prior: 1 },
};
const regime2 = { ...baseRegime, regime_id: 'R2' };
const spec = {
  schema: 'drwho.hypothesis_spec.v1', spec_id: 'SPEC-UNIT', campaign_id: 'C-UNIT', domain_id: 'clinical_rct',
  space_ref: 'SP-0001', jump_ref: 'JP-0001', recon_ref: 'unit-recon',
  regimes: [baseRegime, regime2],
  hypotheses: [
    {
      hypothesis_id: 'H-0001', role_in_set: 'contender', statement: 'Film lowers craving versus lozenge.',
      predicted: [{ regime_id: 'R1', value: 'benefit' }, { regime_id: 'R2', value: 'benefit' }],
      falsifiers: [{ id: 'F1', predicate: 'film does not lower craving', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast', regime_id: 'R1', decision_rule: { metric: 'md', operator: '<', threshold: -2, uncertainty_gate: 'ci95_excludes_threshold', unit: 'mmHg' } }],
    },
    {
      hypothesis_id: 'H-0002', role_in_set: 'null_or_artifact', statement: 'The film-lozenge difference is an artifact.',
      predicted: [{ regime_id: 'R1', value: 'null' }, { regime_id: 'R2', value: 'null' }],
      falsifiers: [{ id: 'F2', predicate: '|md| is larger than the rope', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast', regime_id: 'R1', decision_rule: { metric: 'md', operator: '<', threshold: 0.5, uncertainty_gate: 'ci95_excludes_threshold', unit: 'mmHg' } }],
    },
  ],
};
const compiled = compileContract({ spec, recon, commitment, drafts, policyParams: {} });
ok('compile: mirror orders between H and matrix', () => {
  for (const row of compiled.matrix.rows) {
    const h = compiled.hypotheses.find((x) => x.hypothesis_id === row.hypothesis_id).doc;
    assert.deepEqual(h.matrix_predictions.map((p) => p.expected_order), row.cell_orders);
  }
});
ok('compile: falsifier hash recomputes', () => assert.match(compiled.hypotheses[0].doc.falsifier_hash, /^sha256:[0-9a-f]{64}$/));
ok('compile: power mask has power_ok at n=100/sigma=1/theta=2', () => {
  assert.equal(compiled.powerMask.regimes[0].disposition, 'power_ok');
});
ok('compile: unit mismatch rejected', () => {
  const bad = { ...spec, regimes: [{ ...baseRegime, unit: 'mg/L' }, regime2] };
  assert.throws(() => compileContract({ spec: bad, recon, commitment, drafts }), (e) => e instanceof CompileError && e.code === 'unit_dimension_mismatch');
});
ok('compile: estimand mismatch rejected', () => {
  const bad = { ...spec, regimes: [{ ...baseRegime, estimand_kind: 'change_from_baseline' }, regime2] };
  assert.throws(() => compileContract({ spec: bad, recon, commitment, drafts }), (e) => e instanceof CompileError && e.code === 'estimand_kind_mismatch');
});
ok('compile: benefit_polarity required', () => {
  const bad = { ...spec, regimes: [{ ...baseRegime, benefit_polarity: undefined }, regime2] };
  assert.throws(() => compileContract({ spec: bad, recon, commitment, drafts }), (e) => e instanceof CompileError && e.code === 'benefit_polarity_missing');
});
ok('compile: non_monotone rejected', () => {
  const bad = { ...spec, hypotheses: [{ ...spec.hypotheses[0], predicted: [{ regime_id: 'R1', value: 'non_monotone' }, { regime_id: 'R2', value: 'benefit' }] }, spec.hypotheses[1]] };
  assert.throws(() => compileContract({ spec: bad, recon, commitment, drafts }), (e) => e instanceof CompileError && e.code === 'non_monotone_not_supported_v7');
});
ok('compile: unit_anomaly_override applied', () => {
  const recon2 = { records: [{ ...recon.records[0], outcome_measures_headers: [{ title: 'Craving relief', unit: 'm/m2', measure_type: 'MEAN', param_type: 'MEAN', time_frame: '0-30 min' }] }] };
  const override = { declared_input_unit: 'm/m2', canonical_unit: 'mL/m2', factor: 1, rationale: 'registry typo: m/m2 means mL/m2', source_ref: 'recon note' };
  const withOverride = { ...spec, regimes: [{ ...baseRegime, unit_anomaly_override: override }, { ...regime2, unit_anomaly_override: override }] };
  assert.throws(() => compileContract({ spec, recon: recon2, commitment, drafts }), (e) => e.code === 'unrecognized_recon_unit');
  const good = compileContract({ spec: withOverride, recon: recon2, commitment, drafts });
  assert.equal(good.regimes[0].unit_factor, 1);
});
ok('compile: full-v70 rejects unanchored MCID target', () => {
  const policyParams = { mde: { require_target_effect_basis: true } };
  assert.throws(
    () => compileContract({ spec, recon, commitment, drafts, policyParams }),
    (e) => e instanceof CompileError && e.code === 'target_effect_basis_missing',
  );
});
ok('compile: full-v70 accepts anchored MCID target', () => {
  const anchored = {
    ...spec,
    regimes: spec.regimes.map((r) => ({
      ...r,
      target_effect: {
        ...r.target_effect,
        basis: {
          kind: 'protocol_margin', source_ref: 'NCT-UNIT protocol',
          value: r.target_effect.value, unit: r.target_effect.unit,
          rationale: 'protocol prespecified non-inferiority margin for the primary endpoint',
        },
      },
    })),
  };
  const policyParams = { mde: { require_target_effect_basis: true } };
  const good = compileContract({ spec: anchored, recon, commitment, drafts, policyParams });
  assert.equal(good.regimes.length, 2);
});

console.log(`contract tests: ${checks}/${checks} PASS`);
