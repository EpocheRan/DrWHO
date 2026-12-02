#!/usr/bin/env node
/**
 * v7 七态判定机（PR-07B）。
 *
 * 纯函数，无文件/网络访问。语义唯一权威：plans/v7-epistemic-convergence-implementation.md §3.2。
 * - classifyContrast：单条预注册证伪规则的对比级状态（7 态，ROPE 优先）。
 * - aggregateHypothesis：假设级聚合（primary 规则 refuted 才能降级；全部严格 corroborated 才算支持）。
 * - computeRateSnapshot：对比级/假设级分存的判别率，带 not_estimable 与 Clopper-Pearson 95% 区间。
 */

export const CONTRAST_STATES = Object.freeze([
  'corroborated',
  'corroborated_subthreshold',
  'refuted_null_equivalent',
  'refuted_directional',
  'refuted_insufficient_benefit',
  'inconclusive_underpowered',
  'untested_parked',
]);

export class DecisionError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'DecisionError';
    this.code = code;
  }
}

const PREDICTED = new Set(['benefit', 'harm', 'null']);

function assertFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DecisionError('non_finite_input', `${name} must be a finite number`);
  }
}

function normalizeBenefit(theta, ciLow, ciHigh, polarity) {
  if (polarity !== 'lower_is_better' && polarity !== 'higher_is_better') {
    throw new DecisionError('invalid_polarity');
  }
  assertFinite(theta, 'theta_hat');
  assertFinite(ciLow, 'ci_low');
  assertFinite(ciHigh, 'ci_high');
  if (!(ciLow <= theta && theta <= ciHigh)) throw new DecisionError('ci_inconsistent');
  const sign = polarity === 'lower_is_better' ? -1 : 1;
  const [l, u] = sign === -1 ? [-ciHigh, -ciLow] : [ciLow, ciHigh];
  return { l, u, p: sign * theta };
}

export function classifyContrast(input) {
  if (!input || typeof input !== 'object') throw new DecisionError('invalid_input');
  if (input.predicted === 'non_monotone') throw new DecisionError('non_monotone_not_supported_v7');
  if (!PREDICTED.has(input.predicted)) throw new DecisionError('invalid_predicted');
  if (input.reachability !== 'exists_now') {
    return { state: 'untested_parked', reachability: input.reachability || 'unknown' };
  }
  const nb = input.null_band;
  if (!nb || typeof nb !== 'object') throw new DecisionError('null_band_missing');
  const { delta0, delta1 } = nb;
  if (!(Number.isFinite(delta0) && Number.isFinite(delta1) && delta1 > delta0 && delta0 > 0)) {
    throw new DecisionError('invalid_null_band');
  }
  const { l, u, p } = normalizeBenefit(input.theta_hat, input.ci_low, input.ci_high, input.polarity);

  if (input.predicted === 'null') {
    if (l > -delta0 && u < delta0) return { state: 'corroborated', kind: 'null_equivalent', benefit_ci: [l, u], point: p };
    if (u < -delta0 || l > delta0) return { state: 'refuted_directional', kind: 'null_refuted', benefit_ci: [l, u], point: p };
    return { state: 'inconclusive_underpowered', reason: 'ci_straddles_rope', benefit_ci: [l, u], point: p };
  }

  const s = input.predicted === 'benefit' ? 1 : -1; // harm 镜像
  const bl = s === 1 ? l : -u;
  const bu = s === 1 ? u : -l;
  const bp = s * p;
  const out = { benefit_ci: [bl, bu], point: bp };

  if (bl > delta0 && bp >= delta1) return { state: 'corroborated', ...out };
  if (bl > delta0) return { state: 'corroborated_subthreshold', ...out };
  // ROPE containment 必须先于方向判定：CI ∈ [-δ0, δ0] 是“等效零”，不是“方向反证”。
  if (bl > -delta0 && bu < delta0) return { state: 'refuted_null_equivalent', ...out };
  if (bu < -delta0) return { state: 'refuted_directional', ...out };
  if (bu < delta1) return { state: 'refuted_insufficient_benefit', ...out };
  return { state: 'inconclusive_underpowered', reason: 'ci_reaches_mcid', ...out };
}

const REFUTED = new Set(['refuted_null_equivalent', 'refuted_directional', 'refuted_insufficient_benefit']);
const CORROBORATED = new Set(['corroborated', 'corroborated_subthreshold']);

export function aggregateHypothesis({ rules }) {
  const list = Array.isArray(rules) ? rules : [];
  const refuted = list.filter((r) => REFUTED.has(r.state));
  const primaryRefuted = refuted.filter((r) => r.primary === true);
  if (primaryRefuted.length > 0) {
    return { state: 'refuted', refuted_by: primaryRefuted.map((r) => r.spec_id) };
  }
  if (refuted.length > 0) return { state: 'partial_support', refuted_by: refuted.map((r) => r.spec_id) };
  const corroborated = list.filter((r) => r.state === 'corroborated');
  const subthreshold = list.filter((r) => r.state === 'corroborated_subthreshold');
  if (list.length > 0 && corroborated.length === list.length) return { state: 'corroborated' };
  if (corroborated.length > 0 || subthreshold.length > 0) {
    return { state: 'partial_support', supported_by: [...corroborated, ...subthreshold].map((r) => r.spec_id) };
  }
  if (list.length > 0 && list.every((r) => r.state === 'untested_parked')) return { state: 'untested_parked' };
  return { state: 'inconclusive_underpowered' };
}

/* ---------------- 区间估计（Clopper-Pearson，精确二项） ---------------- */

function logGamma(z) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betaContinuedFraction(a, b, x) {
  const MAXIT = 300;
  const EPS = 3e-12;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

export function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betaContinuedFraction(a, b, x)) / a;
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

function betaQuantile(p, a, b) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2;
    if (incompleteBeta(a, b, mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Clopper-Pearson 95% 区间（精确二项）。x=0/ n 时用 0/1 端点。 */
export function clopperPearson(x, n, alpha = 0.05) {
  if (!Number.isInteger(x) || !Number.isInteger(n) || n <= 0 || x < 0 || x > n) {
    throw new DecisionError('invalid_rate_input');
  }
  const low = x === 0 ? 0 : betaQuantile(alpha / 2, x, n - x + 1);
  const high = x === n ? 1 : betaQuantile(1 - alpha / 2, x + 1, n - x);
  return [low, high];
}

/* ---------------- 比率快照 ---------------- */

function snapshotFor(decided, refuted, tested) {
  if (tested === 0 || decided === 0) {
    return {
      point: null, ci95_low: null, ci95_high: null,
      decided_count: decided, tested_count: tested, not_estimable: true,
      ci_method: 'clopper-pearson',
    };
  }
  const [lo, hi] = clopperPearson(refuted, decided);
  return {
    point: refuted / decided,
    ci95_low: lo,
    ci95_high: hi,
    decided_count: decided,
    tested_count: tested,
    not_estimable: false,
    ci_method: 'clopper-pearson',
  };
}

/**
 * decision_inputs（每条 = 一条预注册规则）→
 * { contrast: {counts, ...rate}, hypothesis: {counts, ...rate}, states: {...} }
 */
export function computeRateSnapshot(inputs) {
  const list = Array.isArray(inputs) ? inputs : [];
  const contrastCounts = {
    corroborated: 0, corroborated_subthreshold: 0, refuted_null_equivalent: 0,
    refuted_directional: 0, refuted_insufficient_benefit: 0, inconclusive_underpowered: 0, untested_parked: 0,
  };
  const byHypothesis = new Map();
  for (const inp of list) {
    const res = classifyContrast(inp);
    contrastCounts[res.state] = (contrastCounts[res.state] || 0) + 1;
    const hid = inp.hypothesis_id || '(missing)';
    if (!byHypothesis.has(hid)) byHypothesis.set(hid, []);
    byHypothesis.get(hid).push({ spec_id: inp.spec_id, primary: inp.primary === true, state: res.state });
  }
  const contrastRefuted = contrastCounts.refuted_null_equivalent + contrastCounts.refuted_directional + contrastCounts.refuted_insufficient_benefit;
  const contrastDecided = contrastRefuted + contrastCounts.corroborated + contrastCounts.corroborated_subthreshold;
  const contrastTested = contrastDecided + contrastCounts.inconclusive_underpowered;

  const hypothesisCounts = { refuted: 0, corroborated: 0, partial_support: 0, inconclusive_underpowered: 0, untested_parked: 0 };
  const hypothesisStates = {};
  for (const [hid, rules] of byHypothesis.entries()) {
    const agg = aggregateHypothesis({ rules });
    hypothesisStates[hid] = agg;
    hypothesisCounts[agg.state] = (hypothesisCounts[agg.state] || 0) + 1;
  }
  const hypDecided = hypothesisCounts.refuted + hypothesisCounts.corroborated + hypothesisCounts.partial_support;
  const hypTested = hypDecided + hypothesisCounts.inconclusive_underpowered;

  return {
    states: hypothesisStates,
    contrast: { counts: contrastCounts, ...snapshotFor(contrastDecided, contrastRefuted, contrastTested) },
    hypothesis: { counts: hypothesisCounts, ...snapshotFor(hypDecided, hypothesisCounts.refuted, hypTested) },
  };
}

/** 便捷：从 decision_inputs 直接拿假设级状态映射。 */
export function hypothesisStatesFromInputs(inputs) {
  return computeRateSnapshot(inputs).states;
}
