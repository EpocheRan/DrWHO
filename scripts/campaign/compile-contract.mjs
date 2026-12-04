#!/usr/bin/env node
/**
 * v7 单源契约编译器（PR-08A）。
 * 人只写一份 `hypotheses/spec/*.spec.json`；本模块确定性地生成 H 卡、DM 与 power-mask，
 * 把「方向/单位/估计量/臂名/符号」从手写双份镜像里拿走。
 *
 * 用法：
 *   node scripts/campaign/compile-contract.mjs --root <ws> --spec hypotheses/spec/SPEC-X.json [--write] [--check]
 * 退出码：0 ok / 1 编译或漂移错误 / 2 用法/工作区错误
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, sha256, canonical, readJsonSafe } from '../lib.mjs';
import { resolveCliWorkspace } from '../core/workspace.mjs';
import { parseUnit, convert, classifyEstimandKind } from '../contracts/units.mjs';
import { sePrior, mde80, powerAtTarget, powerBinary } from '../power/mde.mjs';
import { computeMaximin } from '../rules/maximin.mjs';
import { validateTargetEffectBasis } from '../rules/target-effect.mjs';

export const COMPILER_VERSION = 1;

export class CompileError extends Error {
  constructor(code, message, jsonPath = '$') {
    super(message || code);
    this.name = 'CompileError';
    this.code = code;
    this.jsonPath = jsonPath;
  }
}

function fail(code, message, jsonPath) {
  throw new CompileError(code, message, jsonPath);
}

function policyParamsFor(workspaceRoot, policyId) {
  if (!policyId) return {};
  return readJsonSafe(path.join(ROOT, 'policies', `${policyId}.json`))?.params || {};
}

/** v8：power/maximin 只作 advisory 秤，不再作准入保安。 */
function isAdvisoryPolicy(policyParams) {
  return !!(policyParams && policyParams.power && policyParams.power.advisory === true);
}

function findRecon(recon, datasetId) {
  const record = (Array.isArray(recon?.records) ? recon.records : []).find((r) => r && r.dataset_id === datasetId);
  if (!record) fail('recon_dataset_missing', `recon has no record for ${datasetId}`);
  return record;
}

function findHeader(record, endpointHeader) {
  const headers = Array.isArray(record.outcome_measures_headers) ? record.outcome_measures_headers : [];
  const header = headers.find((h) => h && h.title === endpointHeader);
  if (!header) fail('endpoint_header_not_in_recon', `${record.dataset_id} has no outcome header "${endpointHeader}"`);
  return header;
}

function deriveOrder(predicted, polarity, advisory = false) {
  if (predicted === 'null') return 'indistinguishable';
  if (predicted === 'non_monotone') {
    if (!advisory) fail('non_monotone_not_supported_v7', 'v7.0 does not support non_monotone predictions');
    return 'non_monotone';
  }
  if (predicted === 'benefit') return polarity === 'lower_is_better' ? 'exposed_lt_comparator' : 'exposed_gt_comparator';
  if (predicted === 'harm') return polarity === 'lower_is_better' ? 'exposed_gt_comparator' : 'exposed_lt_comparator';
  fail('invalid_predicted', `unknown predicted "${predicted}"`);
}

function orderSymbol(order) {
  if (order === 'exposed_gt_comparator') return '+';
  if (order === 'exposed_lt_comparator') return '-';
  if (order === 'non_monotone') return '~';
  return '0';
}

/** v8：由 advisory power 推导 regime 的 tier（只作挂牌，不作准入）。 */
function tierForPower(power) {
  if (typeof power !== 'number' || !Number.isFinite(power)) return 'L1';
  if (power >= 0.80) return 'L3';
  if (power >= 0.10) return 'L2';
  return 'L1';
}

function normalizePowerInputs(regime) {
  const p = regime.power_inputs || regime;
  return {
    metric_kind: regime.metric_kind || 'continuous_mean',
    n1: p.n1,
    n2: p.n2,
    sigma_prior: p.sigma_prior,
    p0: p.p0,
  };
}

/**
 * 纯函数：spec + recon + commitment + drafts（+ policy params） → 编译产物对象。
 * 不写文件；judge 用它做 drift 比较，CLI 用它写文件。
 */
export function compileContract({ spec, recon, commitment, drafts = [], policyParams = {} }) {
  if (!spec || spec.schema !== 'drwho.hypothesis_spec.v1') fail('spec_schema_invalid', 'spec must be drwho.hypothesis_spec.v1');
  const advisory = isAdvisoryPolicy(policyParams);
  const matrixMode = (commitment && commitment.discovery_mode)
    || (advisory ? ((policyParams.discovery && Array.isArray(policyParams.discovery.modes)) ? policyParams.discovery.modes[0] : 'locked_decision') : null);
  const regimes = Array.isArray(spec.regimes) ? spec.regimes : [];
  if (regimes.length < 2) fail('spec_regimes_too_few', 'spec needs >= 2 regimes');
  const targeted = new Set(Array.isArray(commitment?.targeted_datasets) ? commitment.targeted_datasets : []);
  const compiledRegimes = regimes.map((regime, index) => {
    const at = `$.regimes[${index}]`;
    if (!regime || typeof regime.regime_id !== 'string') fail('regime_invalid', 'regime_id required', at);
    const record = findRecon(recon, regime.dataset_id);
    if (targeted.size > 0 && regime.reachability === 'exists_now' && !targeted.has(regime.dataset_id)) {
      fail('untargeted_dataset_in_matrix', `${regime.dataset_id} is not in commitment.targeted_datasets`, at);
    }
    const labels = Array.isArray(record.arm_or_series_labels) ? record.arm_or_series_labels : [];
    for (const field of ['exposed_arm', 'comparator_arm']) {
      if (!labels.includes(regime[field])) fail('arm_label_not_in_recon', `${field} "${regime[field]}" not in ${regime.dataset_id} labels`, at);
    }
    const header = findHeader(record, regime.endpoint_header);
    const reconUnit = header.unit;
    if (typeof reconUnit !== 'string' || !reconUnit) fail('recon_unit_missing', `header "${regime.endpoint_header}" has no unit`, at);
    const declaredUnit = regime.unit;
    let factor = 1;
    try {
      const pu = parseUnit(reconUnit);
      if (pu.anomaly && !regime.unit_anomaly_override) {
        fail('unrecognized_recon_unit', `unit "${reconUnit}" is malformed; sign a unit_anomaly_override`, at);
      }
      if (regime.unit_anomaly_override) {
        const ov = regime.unit_anomaly_override;
        if (!(Number.isFinite(ov.factor) && ov.factor > 0)) fail('invalid_unit_override', 'unit_anomaly_override.factor must be > 0', at);
        factor = ov.factor;
        if (!['string'].includes(typeof ov.rationale) || ov.rationale.length < 10) fail('invalid_unit_override', 'override needs a rationale of length >= 10', at);
      } else {
        const c = convert(1, reconUnit, declaredUnit);
        factor = c.factor;
      }
    } catch (error) {
      if (error instanceof CompileError) throw error;
      fail(error.code || 'unit_dimension_mismatch', error.message, at);
    }
    const estimandDerived = classifyEstimandKind(header);
    if (regime.estimand_kind !== estimandDerived) {
      fail('estimand_kind_mismatch', `declares ${regime.estimand_kind} but header derives ${estimandDerived}`, at);
    }
    const nb = regime.null_band || {};
    if (!(nb.delta1 > nb.delta0 && nb.delta0 > 0)) fail('invalid_null_band', 'null_band needs delta1 > delta0 > 0', at);
    if (!regime.benefit_polarity) fail('benefit_polarity_missing', 'benefit_polarity is required', at);
    if (!regime.target_effect || !(Math.abs(regime.target_effect.value) > 0)) fail('target_effect_missing', 'target_effect.value required', at);
    try {
      convert(1, regime.target_effect.unit, declaredUnit);
    } catch (error) {
      fail(error.code || 'unit_dimension_mismatch', `target_effect unit: ${error.message}`, at);
    }
    const requireTargetBasis = policyParams?.mde
      ? policyParams.mde.require_target_effect_basis !== false : false;
    for (const issue of validateTargetEffectBasis({
      regime,
      requireBasis: requireTargetBasis,
      maxSdMultiple: policyParams?.mde?.max_target_sd_multiple ?? 2.0,
    })) {
      fail(issue.code, issue.message, at);
    }
    let power = null;
    try {
      const input = normalizePowerInputs(regime);
      const se = sePrior(input);
      const theta = Math.abs(regime.target_effect.value);
      const p = regime.metric_kind === 'binary_event_rate'
        ? powerBinary({ p0: input.p0, theta_target: theta, n1: input.n1, n2: input.n2 })
        : powerAtTarget({ theta_target: theta, se });
      const mde = mde80(input);
      const pruneBelow = policyParams?.mde?.prune_below_power ?? 0.10;
      power = {
        regime_id: regime.regime_id,
        unit: declaredUnit,
        n1: input.n1,
        n2: input.n2,
        se_prior: se,
        mde80: mde,
        theta_target: theta,
        power_at_target: p,
        w_r: p,
        disposition: p < pruneBelow
          ? (advisory ? 'parked_weak_signal' : 'pruned_underpowered_wall')
          : p < 0.80 ? 'power_marginal' : 'power_ok',
        mde_method: 'z_approx',
        ...(advisory ? { advisory: true, tier: tierForPower(p) } : {}),
      };
    } catch (error) {
      power = { regime_id: regime.regime_id, mde_pending: true, reason: error.code || error.message };
    }
    return {
      regime_id: regime.regime_id,
      dataset_id: regime.dataset_id,
      exposed_arm: regime.exposed_arm,
      comparator_arm: regime.comparator_arm,
      metric_kind: regime.metric_kind,
      estimand_kind: regime.estimand_kind,
      endpoint_header: regime.endpoint_header,
      unit: declaredUnit,
      unit_factor: factor,
      benefit_polarity: regime.benefit_polarity,
      reachability: regime.reachability || 'exists_now',
      power,
    };
  });

  const regimeById = new Map(compiledRegimes.map((r) => [r.regime_id, r]));
  const hyps = Array.isArray(spec.hypotheses) ? spec.hypotheses : [];
  if (hyps.length < 2) fail('spec_hypotheses_too_few', 'spec needs >= 2 hypotheses');
  const compiledHypotheses = hyps.map((h, index) => {
    const at = `$.hypotheses[${index}]`;
    if (!/^H-[0-9]{4}$/.test(String(h.hypothesis_id || ''))) fail('hypothesis_id_invalid', 'hypothesis_id must be H-XXXX', at);
    const predictedMap = new Map((Array.isArray(h.predicted) ? h.predicted : []).map((p) => [p.regime_id, p.value]));
    const predictions = compiledRegimes.map((r) => {
      const predicted = predictedMap.get(r.regime_id);
      if (!predicted) fail('prediction_missing', `${h.hypothesis_id} has no prediction for ${r.regime_id}`, at);
      const order = deriveOrder(predicted, r.benefit_polarity, advisory);
      return { regime_id: r.regime_id, expected_order: order, symbol: orderSymbol(order), plain_direction_sentence: plainSentence(h.hypothesis_id, r, order) };
    });
    const centers = new Map((Array.isArray(h.predicted_center) ? h.predicted_center : []).map((c) => [c.regime_id, c]));
    const scales = new Map((Array.isArray(h.prior_scale) ? h.prior_scale : []).map((c) => [c.regime_id, c]));
    const matrixPredictions = predictions.map((p) => ({
      regime_id: p.regime_id,
      expected_order: p.expected_order,
      plain_direction_sentence: p.plain_direction_sentence,
      ...(centers.has(p.regime_id) ? { predicted_center: Number(centers.get(p.regime_id).value) } : {}),
      ...(scales.has(p.regime_id) ? { prior_scale: Number(scales.get(p.regime_id).value) } : {}),
    }));
    const falsifierSpecs = (Array.isArray(h.falsifiers) ? h.falsifiers : []).map((f, fi) => {
      const fat = `${at}.falsifiers[${fi}]`;
      const regime = regimeById.get(f.regime_id);
      if (!regime) fail('falsifier_regime_missing', `falsifier regime ${f.regime_id} not declared`, fat);
      const rule = f.decision_rule;
      if (!rule || typeof rule !== 'object') fail('decision_rule_missing', 'decision_rule required', fat);
      for (const key of ['metric', 'operator', 'threshold', 'uncertainty_gate']) {
        if (rule[key] === undefined || rule[key] === null) fail('decision_rule_missing', `decision_rule.${key} required`, fat);
      }
      if (!rule.unit) fail('decision_rule_unit_missing', 'decision_rule.unit required (unit-aware thresholds)', fat);
      try {
        convert(1, rule.unit, regime.unit);
      } catch (error) {
        fail(error.code || 'unit_dimension_mismatch', `decision_rule unit: ${error.message}`, fat);
      }
      return {
        id: f.id, predicate: f.predicate, reachability: f.reachability, evidence_mode: f.evidence_mode,
        regime_id: f.regime_id,
        decision_rule: { ...rule, unit: rule.unit },
        ...(f.predicted ? { predicted: f.predicted } : {}),
        ...(f.shape_rule ? { shape_rule: f.shape_rule } : {}),
      };
    });
    const doc = {
      schema: 'drwho.hypothesis.v4',
      schema_version: 4,
      hypothesis_id: h.hypothesis_id,
      campaign_id: spec.campaign_id,
      domain_id: spec.domain_id,
      role_in_set: h.role_in_set,
      testability: h.testability || 'testable',
      statement: h.statement,
      system_and_unit: h.system_and_unit,
      generative_mechanism: h.generative_mechanism,
      boundary_and_modulator: h.boundary_and_modulator,
      observable_signature: h.observable_signature,
      domain_slots: h.domain_slots,
      ...(Array.isArray(h.latent_modulators) ? { latent_modulators: h.latent_modulators } : {}),
      matrix_predictions: matrixPredictions,
      falsifiers: falsifierSpecs.map((f) => f.predicate),
      falsifier_specs: falsifierSpecs,
      falsifier_hash: sha256(canonical(falsifierSpecs)),
      ...(Array.isArray(h.novel_predictions) ? { novel_predictions: h.novel_predictions } : {}),
      ...(h.supersedes ? { supersedes: h.supersedes } : {}),
      ...(h.mutation_type ? { mutation_type: h.mutation_type } : {}),
      ...(Array.isArray(h.retained_evidence_refs) ? { retained_evidence_refs: h.retained_evidence_refs } : {}),
      ...(Array.isArray(h.resolved_anomaly_refs) ? { resolved_anomaly_refs: h.resolved_anomaly_refs } : {}),
      ...(Array.isArray(h.crack_refs) ? { crack_refs: h.crack_refs } : {}),
      // v8 可选字段（R3：必须由 compileContract 统一确定性生成，Clerk 不得在编译后手塞）
      ...(h.prediction_shape ? { prediction_shape: h.prediction_shape } : {}),
      ...(h.tier_floor ? { tier_floor: h.tier_floor } : {}),
      ...(Array.isArray(h.bridge_refs) ? { bridge_refs: h.bridge_refs } : {}),
      ...(Array.isArray(h.open_tension_refs) ? { open_tension_refs: h.open_tension_refs } : {}),
      ...(Array.isArray(h.l2_support_refs) ? { l2_support_refs: h.l2_support_refs } : {}),
      ...(h.generated_at ? { generated_at: h.generated_at } : {}),
      compiled_from: { spec_path: spec.compiled_from_path || null, spec_sha256: null, compiler_version: COMPILER_VERSION },
    };
    return { hypothesis_id: h.hypothesis_id, doc };
  });

  const matrixBody = {
    schema: 'drwho.discrimination_matrix.v4',
    schema_version: 4,
    matrix_id: `DM-${spec.campaign_id}`,
    campaign_id: spec.campaign_id,
    domain_id: spec.domain_id,
    draft_count: drafts.length,
    draft_refs: drafts.map((d) => d.draft_id),
    covered_draft_slots: [...new Set(drafts.map((d) => d.draft_slot))],
    datasets_grouping: Array.isArray(spec.datasets_grouping) ? spec.datasets_grouping : [],
    regimes: compiledRegimes.map((r) => ({
      regime_id: r.regime_id,
      dataset_id: r.dataset_id,
      exposed_arm: r.exposed_arm,
      comparator_arm: r.comparator_arm,
      metric_kind: r.metric_kind,
      estimand_kind: r.estimand_kind,
      endpoint_header: r.endpoint_header,
      unit: r.unit,
      description: r.endpoint_header,
      reachability: r.reachability,
      ...(advisory ? {
        advisory_power: r.power && !r.power.mde_pending ? r.power.power_at_target : null,
        tier: tierForPower(r.power && !r.power.mde_pending ? r.power.power_at_target : NaN),
      } : {}),
    })),
    rows: compiledHypotheses.map((h) => ({
      hypothesis_id: h.hypothesis_id,
      predictions: h.doc.matrix_predictions.map((p) => orderSymbol(p.expected_order)),
      cell_orders: h.doc.matrix_predictions.map((p) => p.expected_order),
      ...(h.doc.prediction_shape ? { prediction_shape: h.doc.prediction_shape } : {}),
    })),
    ...(advisory ? { matrix_mode: matrixMode } : {}),
    compiler_version: COMPILER_VERSION,
    compiled_from: { spec_path: spec.compiled_from_path || null, spec_sha256: null, compiler_version: COMPILER_VERSION },
  };
  matrixBody.matrix_hash = sha256(canonical(matrixBody));

  const weights = compiledRegimes.map((r) => ({
    regime_id: r.regime_id,
    w_r: r.power?.w_r ?? 0,
    se_prior: r.power?.se_prior,
  }));
  const maximin = computeMaximin({
    matrix: matrixBody,
    hypotheses: compiledHypotheses.map((h) => h.doc),
    powerWeights: weights,
    policyParams: { ...(policyParams.maximin || {}) },
  });
  if (advisory) {
    // v8：Maximin 只是台账，不是门。advisory_maximin 必须由编译器生成（judge 做整张 DM 字节比对）。
    matrixBody.advisory_maximin = {
      advisory: true,
      min_pair_distance: maximin.min_pair_distance,
      conjunctive_ok: maximin.conjunctive_ok,
      no_powered_cell: maximin.no_powered_cell,
      strawman: maximin.strawman,
      missing_se_cells: maximin.missing_se_cells,
      thresholds: maximin.thresholds,
    };
    const { matrix_hash: _staleHash, ...bodyForHash } = matrixBody;
    matrixBody.matrix_hash = sha256(canonical(bodyForHash));
  }
  const powerMask = {
    schema: 'drwho.power_mask.v1',
    campaign_id: spec.campaign_id,
    compiler_version: COMPILER_VERSION,
    ...(advisory ? { advisory: true, matrix_mode: matrixMode } : {}),
    mde_pending: compiledRegimes.some((r) => !r.power || r.power.mde_pending),
    regimes: compiledRegimes.map((r) => r.power || { regime_id: r.regime_id, mde_pending: true }),
    maximin,
  };

  return { spec, hypotheses: compiledHypotheses, matrix: matrixBody, regimes: compiledRegimes, powerMask, compilerVersion: COMPILER_VERSION };
}

function plainSentence(hypothesisId, regime, order) {
  const direction = order === 'exposed_lt_comparator' ? 'lower'
    : order === 'exposed_gt_comparator' ? 'higher'
      : order === 'non_monotone' ? 'non-monotone (turning point pre-registered)' : 'indistinguishable';
  return `${hypothesisId}: ${regime.exposed_arm} is ${direction} than ${regime.comparator_arm} on ${regime.endpoint_header}.`;
}

/** Judge 比较的“编译器拥有字段”，忽略作者可自由填写的 rationale/notes。 */
export function compileProjection(doc) {
  return {
    matrix_predictions: (doc.matrix_predictions || []).map((p) => ({ regime_id: p.regime_id, expected_order: p.expected_order })),
    falsifier_specs: doc.falsifier_specs || [],
    falsifier_hash: doc.falsifier_hash,
    // v8 可选字段也由编译器拥有；缺省归一化为 null/[] 以保持 v7 存档字节等价。
    prediction_shape: doc.prediction_shape === undefined ? null : doc.prediction_shape,
    tier_floor: doc.tier_floor === undefined ? null : doc.tier_floor,
    bridge_refs: Array.isArray(doc.bridge_refs) ? doc.bridge_refs : [],
    open_tension_refs: Array.isArray(doc.open_tension_refs) ? doc.open_tension_refs : [],
    l2_support_refs: Array.isArray(doc.l2_support_refs) ? doc.l2_support_refs : [],
  };
}

/* ---------------- CLI ---------------- */

function main() {
  const args = process.argv.slice(2);
  const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  let WS;
  try { WS = resolveCliWorkspace({ rootArg: valueOf('--root'), engineRoot: ROOT }); }
  catch (error) { console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`); process.exit(2); }
  const specRel = valueOf('--spec');
  if (!specRel) { console.error('usage: node scripts/campaign/compile-contract.mjs --root <ws> --spec <spec.json> [--write|--check]'); process.exit(2); }
  const specAbs = path.resolve(WS, specRel);
  if (!fs.existsSync(specAbs)) { console.error(`refused: spec not found: ${specRel}`); process.exit(2); }
  const specText = fs.readFileSync(specAbs, 'utf8');
  const spec = JSON.parse(specText);
  spec.compiled_from_path = specRel.replace(/\\/g, '/');
  const board = readJsonSafe(path.join(WS, 'team', 'board.json')) || {};
  if (board.campaign_id && board.campaign_id !== 'idle' && board.campaign_id !== spec.campaign_id) {
    console.error(`refused: spec campaign_id ${spec.campaign_id} != board ${board.campaign_id}`);
    process.exit(2);
  }
  const campaign = spec.campaign_id;
  const recon = readJsonSafe(path.join(WS, 'sources', 'recon', `${spec.recon_ref}-recon.json`))
    || readJsonSafe(path.join(WS, 'sources', 'recon', `${spec.recon_ref}.json`));
  if (!recon) { console.error(`refused: recon ${spec.recon_ref} not found`); process.exit(2); }
  const commitment = (() => {
    const dir = path.join(WS, 'ledger', 'commitments');
    if (!fs.existsSync(dir)) return null;
    for (const name of fs.readdirSync(dir)) {
      const doc = readJsonSafe(path.join(dir, name));
      if (doc && doc.campaign_id === campaign) return doc;
    }
    return null;
  })();
  const draftsDir = path.join(WS, 'hypotheses', 'drafts', campaign);
  const drafts = fs.existsSync(draftsDir)
    ? fs.readdirSync(draftsDir).filter((n) => /^HD-[0-9]{4}\.json$/.test(n)).sort()
      .map((n) => readJsonSafe(path.join(draftsDir, n))).filter(Boolean)
    : [];
  const policyId = board.campaign_policy || spec.campaign_policy || null;
  const policyParams = policyParamsFor(WS, policyId);
  let compiled;
  try {
    compiled = compileContract({ spec, recon, commitment, drafts, policyParams });
  } catch (error) {
    console.error(`compile: FAIL ${error.code || ''} at ${error.jsonPath || '$'}: ${error.message}`);
    process.exit(1);
  }
  const specHash = sha256(specText);
  for (const h of compiled.hypotheses) h.doc.compiled_from.spec_sha256 = specHash;
  compiled.matrix.compiled_from.spec_sha256 = specHash;
  const { matrix_hash: _ignoredHash, ...matrixBodyForHash } = compiled.matrix;
  compiled.matrix.matrix_hash = sha256(canonical(matrixBodyForHash));

  const matrixPath = path.join(WS, 'hypotheses', 'matrices', `DM-${campaign}.json`);
  const maskPath = path.join(WS, 'judge', `power-mask-${campaign}.json`);
  const ticketPath = path.join(WS, 'judge', 'freeze-tickets', `${campaign}.json`);
  const writes = [
    ...compiled.hypotheses.map((h) => ({ path: path.join(WS, 'hypotheses', `${h.hypothesis_id}.json`), doc: h.doc })),
    { path: matrixPath, doc: compiled.matrix },
    { path: maskPath, doc: compiled.powerMask },
  ];
  const frozen = fs.existsSync(ticketPath);
  let drift = false;
  for (const w of writes) {
    const next = JSON.stringify(w.doc, null, 2) + '\n';
    if (fs.existsSync(w.path) && fs.readFileSync(w.path, 'utf8') !== next) drift = true;
    if (frozen && drift) { console.error(`refused: freeze_then_compile_refused — ${path.relative(WS, w.path)} differs after freeze`); process.exit(2); }
  }
  if (!args.includes('--write')) {
    console.log(`compile: OK (check) campaign=${campaign} hypotheses=${compiled.hypotheses.length} regimes=${compiled.regimes.length} drift=${drift}`);
    process.exit(drift && args.includes('--check') ? 1 : 0);
  }
  for (const w of writes) {
    fs.mkdirSync(path.dirname(w.path), { recursive: true });
    fs.writeFileSync(w.path, JSON.stringify(w.doc, null, 2) + '\n', 'utf8');
  }
  console.log(`compile: wrote ${compiled.hypotheses.length} hypothesis card(s), 1 matrix, 1 power mask for ${campaign}`);
  process.exit(0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main();
