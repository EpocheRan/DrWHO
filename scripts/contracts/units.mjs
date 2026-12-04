#!/usr/bin/env node
/**
 * v7 静态量纲与估计量类型系统（PR-08A）。
 * 唯一权威：plans/v7-epistemic-convergence-implementation.md §6.1。
 * 纯函数，无文件/网络访问。
 */

export class UnitError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'UnitError';
    this.code = code;
  }
}

/**
 * 每个 family 选一个 base unit；factor 表示“1 个该单位 = factor 个 base 单位”。
 * 质量浓度 base = mg/L：
 *   1 mg/dL = 10 mg/L；1 ng/mL = 1e-3 mg/L；1 ug/mL = 1 mg/L；1 pg/mL = 1e-6 mg/L；1 pg/dL = 1e-8 mg/L。
 */
export const UNIT_TABLE = Object.freeze({
  mass_concentration: {
    base: 'mg/L',
    units: {
      'mg/l': { factor: 1 },
      'mg/dl': { factor: 10, aliases: ['mg%'] },
      'ug/ml': { factor: 1 },
      'ng/ml': { factor: 0.001 },
      'pg/ml': { factor: 0.000001 },
      'pg/dl': { factor: 0.00000001, suspectFor: ['IL-6', 'CRP'] },
    },
  },
  volume_index: {
    base: 'mL/m2',
    units: {
      'ml/m2': { factor: 1 },
      'm/m2': { factor: null, anomaly: 'unit_typo_m2' },
    },
  },
  pressure: { base: 'mmHg', units: { mmhg: { factor: 1 } } },
  ratio: { base: 'ratio', units: { ratio: { factor: 1 }, '%': { factor: 0.01 }, percent: { factor: 0.01 } } },
  velocity: { base: 'cm/sec', units: { 'cm/sec': { factor: 1 }, 'm/s': { factor: 100 } } },
  time: { base: 'ms', units: { ms: { factor: 1 }, milliseconds: { factor: 1 }, s: { factor: 1000 } } },
  score: { base: 'score', units: { 'units on a scale': { factor: 1 }, points: { factor: 1 } } },
  rate: { base: 'per_unit', units: { 'hours/night': { factor: 1 }, 'ml/min/1.73m2': { factor: 1 } } },
  // v8.1 additive (P10 sleep→cardiac structure): plain mass/length and mass indexed to body surface area.
  // Purely additive families; no existing unit changes meaning.
  mass: { base: 'g', units: { g: { factor: 1 }, mg: { factor: 0.001 }, kg: { factor: 1000 } } },
  length: { base: 'mm', units: { mm: { factor: 1 }, cm: { factor: 10 }, m: { factor: 1000 } } },
  mass_index: { base: 'g/m2', units: { 'g/m2': { factor: 1 }, 'kg/m2': { factor: 1000 } } },
});

function normalizeUnit(raw) {
  let s = String(raw || '').trim().toLowerCase();
  s = s.replace(/²/g, '2').replace(/\^2/g, '2').replace(/\s+/g, ' ');
  s = s.replace(/\s*\/\s*/g, '/');
  s = s.replace(/\bpercent\b/g, '%');
  return s;
}

/** → { family, canonical, factor, anomaly? }；无法解析 → UnitError('unrecognized_recon_unit')。 */
export function parseUnit(raw) {
  const s = normalizeUnit(raw);
  if (!s) throw new UnitError('unrecognized_recon_unit', 'empty unit');
  for (const [family, def] of Object.entries(UNIT_TABLE)) {
    const direct = def.units[s];
    if (direct) return { family, canonical: s, factor: direct.factor, anomaly: direct.anomaly || null };
    for (const [unit, spec] of Object.entries(def.units)) {
      if (Array.isArray(spec.aliases) && spec.aliases.map(normalizeUnit).includes(s)) {
        return { family, canonical: unit, factor: spec.factor, anomaly: spec.anomaly || null };
      }
    }
  }
  throw new UnitError('unrecognized_recon_unit', `unrecognized unit "${raw}"`);
}

/** 同 family 换算；返回 { value, factor, base_value }。跨 family / 畸形单位 → UnitError。 */
export function convert(value, fromRaw, toRaw) {
  const from = parseUnit(fromRaw);
  const to = parseUnit(toRaw);
  if (from.family !== to.family) {
    throw new UnitError('unit_dimension_mismatch', `${fromRaw} (${from.family}) vs ${toRaw} (${to.family})`);
  }
  if (from.factor === null || to.factor === null) {
    throw new UnitError('unrecognized_recon_unit', `unit ${from.factor === null ? fromRaw : toRaw} requires an explicit unit_anomaly_override`);
  }
  const base = value * from.factor;
  return { value: base / to.factor, factor: from.factor / to.factor, base_value: base };
}

export function isSameDimension(a, b) {
  try {
    return parseUnit(a).family === parseUnit(b).family;
  } catch {
    return false;
  }
}

/**
 * 估计量类型自动标注（确定性字符串规则；PR-08A V7C-05 的判据）。
 * 顺序即优先级；无法判定返回 'post_level' 并附 ambiguous 标记由调用方决定是否报错。
 */
export function classifyEstimandKind(headerLike = {}) {
  const title = String(headerLike.title || headerLike.endpoint_header || '').toLowerCase();
  const paramType = String(headerLike.param_type || headerLike.measure_type || '').toLowerCase();
  const timeFrame = String(headerLike.time_frame || '').toLowerCase();
  if (/area under|\bauc\b|curve/.test(title)) return 'auc';
  if (/change from baseline|mean change|change in .* from baseline|percent change|delta from baseline/.test(title)) {
    return 'change_from_baseline';
  }
  if (/^change (in|from) |\bchange (in|from) /.test(title) || /mean of .*months?/.test(timeFrame)) {
    return 'change_from_baseline';
  }
  if (/proportion|incidence|rate of|event rate/.test(title) || /proportion|rate/.test(paramType)) return 'event_proportion';
  // 成对的 “- baseline” / “- 12 month” 行，或 time_frame 明确是时点：视为 level
  if (/- baseline\s*$/.test(title) || /-\s*\d+\s*month\s*$/.test(title)) return 'post_level';
  if (/baseline and up to|from baseline/.test(timeFrame) && !/change/.test(title)) return 'change_from_baseline';
  return 'post_level';
}

/** 估算量锁：spec 声明 vs recon 表头推导。 */
export function assertEstimandMatch({ declared, reconHeader }) {
  const derived = classifyEstimandKind(reconHeader);
  if (declared !== derived) {
    throw new UnitError('estimand_kind_mismatch', `spec declares ${declared} but header "${reconHeader.title}" derives ${derived}`);
  }
  return derived;
}
