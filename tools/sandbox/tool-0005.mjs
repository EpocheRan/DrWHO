#!/usr/bin/env node
/**
 * DrWHO TOOL-0005 · 形态/非单调曲线对比确定性重算器（零依赖）
 *
 * 两个 op（只做算术，不识别因果；不联网、不读研究数据）：
 *
 *  1) shapeContrast —— 两臂多时间点曲线的「对比曲率」
 *     early_slope_a/b  = valuesA/valuesB 在 early_window=[a,b] 内对 times 的 OLS 斜率
 *     late_slope_a/b   = 同上，在 late_window=[c,d] 内
 *     early_slope_diff = early_slope_a - early_slope_b
 *     late_slope_diff  = late_slope_a  - late_slope_b
 *     shape_metric     = early_slope_diff - late_slope_diff   （对比本身的弯曲程度）
 *     shape_se         = 解析式。四个窗口回归各自 OLS 斜率方差 = sigma2 / Sxx，
 *                        sigma2 = 四个回归的 total SSE / total (n-2)（合并残差方差，df 加权），
 *                        se(slope_diff) = sqrt(sigma2 * (1/Sxx_eA + 1/Sxx_eB + 1/Sxx_lA + 1/Sxx_lB))。
 *                        四个窗口都恰好 2 点时没有任何残差自由度，退化约定 sigma2 = 0 → se = 0 → z = null。
 *     z                = shape_metric / shape_se（se <= 0 时为 null）
 *     turn_a/turn_b    = 该臂**全窗口**二次拟合 y = b0 + b1*t + b2*t^2 的系数
 *     turning_point    = -b1/(2*b2)，|b2| < 1e-12 时为 null（无拐点/不可判）
 *     turning_point_in_range = 至少一臂顶点有限且严格落在 [t0, tk] 内部
 *
 *  2) groupedShape —— 有序分层的 U 形 / 倒 U 形对比（如 short / normal / long 病程）
 *     按 order 升序排序后取 first / mid / last。
 *     >= 4 层时内部层集合 = 除首尾外的所有层（interiorCount = k - 2）：
 *       mid    = 内部层均值的算术平均
 *       se_mid = sqrt(mean(内部层 se^2)) / interiorCount
 *                （先算内部层方差均值再开方，最后除以层数——把「均值的不确定度」按 1/m 收缩）。
 *     3 层时 mid 就是中间那一层，se_mid 就是它的 se。
 *     shape_metric = mid - (first + last)/2   （负 = U 形/中段更低；正 = 倒 U 形/中段更高）
 *     shape_se     = sqrt(se_mid^2 + (se_first^2 + se_last^2)/4)
 *     z            = shape_metric / shape_se（se <= 0 时为 null）
 *     turning_stratum = 中间层的 label；>= 4 层时取内部层中均值最接近 mid 的那一层（并列取 order 较小者）。
 *
 * CLI：
 *   node tools/sandbox/tool-0005.mjs --selftest
 *   node tools/sandbox/tool-0005.mjs --in <input.json> [--out <result.json>]
 * 输入可为单对象、数组或 {items:[]}；输出 schema = drwho.tool0005.result.v1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { canonical } from '../../scripts/lib.mjs';

export const TOOL_ID = 'TOOL-0005';
export const VERSION = '1.0.0';

const finite = (x) => typeof x === 'number' && Number.isFinite(x);

function requireFinite(name, x) {
  if (!finite(x)) throw new RangeError(`${name} must be a finite number`);
}

/* ------------------------------ OLS / 二次拟合 ------------------------------ */

/**
 * 单窗口 OLS：slope、intercept、Sxx（时间离差平方和）、SSE、残差自由度 n-2。
 * n = 2 时直线过两点、残差恒为 0，显式令 SSE = 0（避免浮点 ~1e-33 的残渣污染合并方差）。
 */
function olsSlope(ts, ys) {
  const n = ts.length;
  if (n < 2) throw new RangeError('window must contain at least 2 time points');
  let sumT = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) { sumT += ts[i]; sumY += ys[i]; }
  const meanT = sumT / n;
  const meanY = sumY / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dt = ts[i] - meanT;
    sxx += dt * dt;
    sxy += dt * (ys[i] - meanY);
  }
  if (!(sxx > 0)) throw new RangeError('window must contain at least two distinct time points');
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanT;
  let sse = 0;
  if (n > 2) {
    for (let i = 0; i < n; i++) {
      const residual = ys[i] - (intercept + slope * ts[i]);
      sse += residual * residual;
    }
  }
  return { n, sxx, slope, intercept, sse, df: n - 2 };
}

/** 3x3 线性方程组，列主元高斯消元；奇异（时间点不足 3 个不同值）时抛错。 */
function solve3x3(rows, rhs) {
  const m = rows.map((row, i) => [row[0], row[1], row[2], rhs[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    if (Math.abs(m[pivot][col]) < 1e-12) throw new RangeError('quadratic fit needs at least 3 distinct time points');
    if (pivot !== col) { const tmp = m[col]; m[col] = m[pivot]; m[pivot] = tmp; }
    for (let r = col + 1; r < 3; r++) {
      const factor = m[r][col] / m[col][col];
      for (let c = col; c < 4; c++) m[r][c] -= factor * m[col][c];
    }
  }
  const x = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let acc = m[r][3];
    for (let c = r + 1; c < 3; c++) acc -= m[r][c] * x[c];
    x[r] = acc / m[r][r];
  }
  return x;
}

/** 全窗口二次 OLS：正规方程 [m0..m4] 解 y = b0 + b1 t + b2 t^2。 */
function quadraticFit(ts, ys) {
  let m0 = 0; let m1 = 0; let m2 = 0; let m3 = 0; let m4 = 0;
  let r0 = 0; let r1 = 0; let r2 = 0;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const t2 = t * t;
    const y = ys[i];
    m0 += 1; m1 += t; m2 += t2; m3 += t2 * t; m4 += t2 * t2;
    r0 += y; r1 += t * y; r2 += t2 * y;
  }
  const [b0, b1, b2] = solve3x3([[m0, m1, m2], [m1, m2, m3], [m2, m3, m4]], [r0, r1, r2]);
  return { b0, b1, b2 };
}

function turningPoint(turn) {
  if (!finite(turn.b2) || Math.abs(turn.b2) < 1e-12) return null;
  const tp = -turn.b1 / (2 * turn.b2);
  return finite(tp) ? tp : null;
}

/* -------------------------------- shapeContrast -------------------------------- */

function windowPairs(times, values, window, name) {
  if (!Array.isArray(window) || window.length !== 2) throw new RangeError(`${name} must be [a, b]`);
  requireFinite(`${name}[0]`, window[0]);
  requireFinite(`${name}[1]`, window[1]);
  if (!(window[0] <= window[1])) throw new RangeError(`${name} must satisfy a <= b`);
  const ts = [];
  const ys = [];
  for (let i = 0; i < times.length; i++) {
    if (times[i] >= window[0] && times[i] <= window[1]) { ts.push(times[i]); ys.push(values[i]); }
  }
  if (ts.length < 2) {
    throw new RangeError(`${name} [${window[0]}, ${window[1]}] must contain at least 2 time points (found ${ts.length})`);
  }
  return { ts, ys };
}

export function shapeContrast(input) {
  const { times, valuesA, valuesB } = input;
  if (!Array.isArray(times)) throw new RangeError('times must be an array');
  if (times.length < 4) throw new RangeError('times must contain at least 4 points');
  if (!Array.isArray(valuesA) || !Array.isArray(valuesB)) throw new RangeError('valuesA and valuesB must be arrays');
  if (times.length !== valuesA.length || times.length !== valuesB.length) {
    throw new RangeError('times, valuesA and valuesB must have equal length');
  }
  for (let i = 0; i < times.length; i++) {
    requireFinite(`times[${i}]`, times[i]);
    requireFinite(`valuesA[${i}]`, valuesA[i]);
    requireFinite(`valuesB[${i}]`, valuesB[i]);
    if (i > 0 && !(times[i] > times[i - 1])) throw new RangeError('times must be strictly increasing');
  }
  const family = input.curve_family === undefined ? 'quadratic' : input.curve_family;
  if (family !== 'quadratic') throw new RangeError('curve_family must be "quadratic"');

  const earlyA = olsSlope(...(() => { const w = windowPairs(times, valuesA, input.early_window, 'early_window'); return [w.ts, w.ys]; })());
  const earlyB = olsSlope(...(() => { const w = windowPairs(times, valuesB, input.early_window, 'early_window'); return [w.ts, w.ys]; })());
  const lateA = olsSlope(...(() => { const w = windowPairs(times, valuesA, input.late_window, 'late_window'); return [w.ts, w.ys]; })());
  const lateB = olsSlope(...(() => { const w = windowPairs(times, valuesB, input.late_window, 'late_window'); return [w.ts, w.ys]; })());

  const earlySlopeDiff = earlyA.slope - earlyB.slope;
  const lateSlopeDiff = lateA.slope - lateB.slope;
  const shapeMetric = earlySlopeDiff - lateSlopeDiff;

  const totalDf = earlyA.df + earlyB.df + lateA.df + lateB.df;
  const totalSse = earlyA.sse + earlyB.sse + lateA.sse + lateB.sse;
  // 合并残差方差：没有任何残差自由度时（每个窗口都恰好 2 点）约定为 0。
  const sigma2 = totalDf > 0 ? totalSse / totalDf : 0;
  const seSquared = sigma2 > 0
    ? sigma2 * ((1 / earlyA.sxx) + (1 / earlyB.sxx) + (1 / lateA.sxx) + (1 / lateB.sxx))
    : 0;
  const shapeSe = seSquared > 0 ? Math.sqrt(seSquared) : 0;
  const z = shapeSe > 0 ? shapeMetric / shapeSe : null;

  const turnA = quadraticFit(times, valuesA);
  const turnB = quadraticFit(times, valuesB);
  const turningPointA = turningPoint(turnA);
  const turningPointB = turningPoint(turnB);
  const tFirst = times[0];
  const tLast = times[times.length - 1];
  const strictlyInside = (tp) => finite(tp) && tp > tFirst && tp < tLast;

  return {
    op: 'shapeContrast',
    shape_metric: shapeMetric,
    shape_se: shapeSe,
    z,
    early_slope_diff: earlySlopeDiff,
    late_slope_diff: lateSlopeDiff,
    early_slope_a: earlyA.slope,
    early_slope_b: earlyB.slope,
    late_slope_a: lateA.slope,
    late_slope_b: lateB.slope,
    turning_point_a: turningPointA,
    turning_point_b: turningPointB,
    turning_point_in_range: strictlyInside(turningPointA) || strictlyInside(turningPointB),
    curve_family: 'quadratic',
    n_points: times.length,
    sigma2,
    turn_a: { b0: turnA.b0, b1: turnA.b1, b2: turnA.b2 },
    turn_b: { b0: turnB.b0, b1: turnB.b1, b2: turnB.b2 },
  };
}

/* -------------------------------- groupedShape -------------------------------- */

export function groupedShape(input) {
  const strata = input.strata;
  if (!Array.isArray(strata)) throw new RangeError('strata must be an array');
  if (strata.length < 3) throw new RangeError('strata must contain at least 3 strata');
  const rows = strata.map((stratum, i) => {
    if (!stratum || typeof stratum !== 'object') throw new TypeError(`strata[${i}] must be an object`);
    if (typeof stratum.label !== 'string' || stratum.label.length === 0) {
      throw new TypeError(`strata[${i}].label must be a non-empty string`);
    }
    requireFinite(`strata[${i}].order`, stratum.order);
    requireFinite(`strata[${i}].mean`, stratum.mean);
    requireFinite(`strata[${i}].se`, stratum.se);
    if (stratum.se < 0) throw new RangeError(`strata[${i}].se must be >= 0`);
    if (stratum.n !== undefined && stratum.n !== null) {
      if (!Number.isInteger(stratum.n) || stratum.n < 1) throw new RangeError(`strata[${i}].n must be an integer >= 1`);
    }
    return { label: stratum.label, order: stratum.order, mean: stratum.mean, se: stratum.se, n: stratum.n };
  });
  rows.sort((a, b) => a.order - b.order);
  for (let i = 1; i < rows.length; i++) {
    if (!(rows[i].order > rows[i - 1].order)) throw new RangeError('strata[].order must be unique after sorting');
  }

  const first = rows[0];
  const last = rows[rows.length - 1];
  const interior = rows.slice(1, -1);
  const interiorCount = interior.length;
  let meanSum = 0;
  let varianceSum = 0;
  for (const row of interior) { meanSum += row.mean; varianceSum += row.se * row.se; }
  const midMean = meanSum / interiorCount;
  const midVariance = varianceSum / interiorCount;
  const midSe = Math.sqrt(midVariance) / interiorCount;

  const shapeMetric = midMean - (first.mean + last.mean) / 2;
  const shapeSe = Math.sqrt(midSe * midSe + (first.se * first.se + last.se * last.se) / 4);
  const z = shapeSe > 0 ? shapeMetric / shapeSe : null;

  // 中段标签：3 层时就是中间层；>= 4 层时 mid 是内部层均值，取均值最接近 mid 的内部层（并列取 order 较小者）。
  let turning = interior[0];
  let best = Math.abs(interior[0].mean - midMean);
  for (let i = 1; i < interior.length; i++) {
    const distance = Math.abs(interior[i].mean - midMean);
    if (distance < best) { best = distance; turning = interior[i]; }
  }

  return {
    op: 'groupedShape',
    shape_metric: shapeMetric,
    shape_se: shapeSe,
    z,
    turning_stratum: turning.label,
  };
}

/* -------------------------------- dispatch -------------------------------- */

export function computeOne(input) {
  if (!input || typeof input !== 'object') throw new TypeError('input must be an object');
  if (input.op === 'shapeContrast') return shapeContrast(input);
  if (input.op === 'groupedShape') return groupedShape(input);
  throw new TypeError(`unknown op ${JSON.stringify(input.op)}`);
}

export function computeAll(items) {
  const results = [];
  for (const item of Array.isArray(items) ? items : []) {
    try {
      results.push({ op: item && item.op ? item.op : null, ok: true, value: computeOne(item) });
    } catch (err) {
      results.push({ op: item && item.op ? item.op : null, ok: false, error: String(err && err.message ? err.message : err) });
    }
  }
  return { schema: 'drwho.tool0005.result.v1', tool_id: TOOL_ID, version: VERSION, results };
}

/* ------------------------------ selftest ------------------------------ */

const TIMES = [0, 1, 2, 3, 4, 5, 6];
const CROSS = {
  op: 'shapeContrast',
  times: TIMES,
  valuesA: [0, 2, 4, 4, 4, 2, 0],
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  early_window: [0, 2],
  late_window: [4, 6],
  curve_family: 'quadratic',
};
const NOISY = {
  times: TIMES,
  valuesA: [0, 2, 3, 4, 3, 2, 0],
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  early_window: [0, 2],
  late_window: [4, 6],
};
const VERTEX3 = {
  times: TIMES,
  valuesA: [9, 4, 1, 0, 1, 4, 9],
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  early_window: [0, 2],
  late_window: [4, 6],
};
const VERTEX9 = {
  times: TIMES,
  valuesA: [81, 64, 49, 36, 25, 16, 9],
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  early_window: [0, 2],
  late_window: [4, 6],
};
const LINEAR_A = [10, 12, 14, 16, 18, 20, 22];
const LINEAR_B = [0, 2, 4, 6, 8, 10, 12];

function selftest() {
  const checks = [];
  const near = (a, b, tol = 1e-12) => finite(a) && Math.abs(a - b) <= tol;
  const check = (label, fn) => {
    try {
      const verdict = fn();
      checks.push({ label, pass: verdict === true });
    } catch (err) {
      checks.push({ label, pass: false, error: String(err && err.message ? err.message : err) });
    }
  };
  const throws = (fn, pattern) => {
    try { fn(); return false; } catch (err) { return pattern ? pattern.test(String(err.message)) : true; }
  };

  check('线性两臂（斜率均为 2）→ shape_metric = 0 且 early_slope_a = 2', () => {
    const r = shapeContrast({ times: TIMES, valuesA: LINEAR_A, valuesB: LINEAR_B, early_window: [0, 3], late_window: [3, 6] });
    return r.shape_metric === 0 && near(r.early_slope_a, 2) && near(r.late_slope_a, 2);
  });
  check('对称倒 U 形（A: 0,2,4,4,4,2,0；B 常数 3）→ shape_metric = 4', () => {
    const r = shapeContrast(CROSS);
    return near(r.shape_metric, 4) && near(r.early_slope_diff, 2) && near(r.late_slope_diff, -2);
  });
  check('对称倒 U 形 → early_slope_a = +2、late_slope_a = -2', () => {
    const r = shapeContrast(CROSS);
    return near(r.early_slope_a, 2) && near(r.late_slope_a, -2);
  });
  check('交换两臂 → shape_metric 反号（-4）', () => {
    const swapped = shapeContrast({ ...CROSS, valuesA: CROSS.valuesB, valuesB: CROSS.valuesA });
    return near(swapped.shape_metric, -4);
  });
  check('无噪声用例 → sigma2 = 0、shape_se = 0、z = null', () => {
    const r = shapeContrast(CROSS);
    return r.sigma2 === 0 && r.shape_se === 0 && r.z === null;
  });
  check('已知噪声用例 → shape_metric = 3', () => near(shapeContrast(NOISY).shape_metric, 3));
  check('已知噪声用例 → sigma2 = 1/12（total SSE = 1/3，df = 4）', () => near(shapeContrast(NOISY).sigma2, 1 / 12));
  check('已知噪声用例 → shape_se = sqrt(1/6)', () => near(shapeContrast(NOISY).shape_se, Math.sqrt(1 / 6)));
  check('已知噪声用例 → z = 3/sqrt(1/6) 且有限', () => {
    const r = shapeContrast(NOISY);
    return near(r.z, 3 / Math.sqrt(1 / 6), 1e-9) && finite(r.z) && near(r.z, r.shape_metric / r.shape_se, 1e-9);
  });
  check('时间不严格递增 → 抛错', () => throws(
    () => shapeContrast({ times: [0, 1, 1, 2], valuesA: [1, 2, 3, 4], valuesB: [0, 0, 0, 0], early_window: [0, 1], late_window: [1, 2] }),
    /strictly increasing/,
  ));
  check('点数 < 4 → 抛错', () => throws(
    () => shapeContrast({ times: [0, 1, 2], valuesA: [1, 2, 3], valuesB: [0, 0, 0], early_window: [0, 1], late_window: [1, 2] }),
    /at least 4/,
  ));
  check('values 长度不等 → 抛错', () => throws(
    () => shapeContrast({ times: TIMES, valuesA: [1, 2, 3, 4, 5, 6], valuesB: CROSS.valuesB, early_window: [0, 2], late_window: [4, 6] }),
    /equal length/,
  ));
  check('窗口内不足 2 点 → 抛错', () => throws(
    () => shapeContrast({ ...CROSS, early_window: [0, 0.5] }),
    /at least 2 time points/,
  ));
  check('顶点 t=3 的抛物线在 0..6 内 → turning_point_a ≈ 3 且 turning_point_in_range = true', () => {
    const r = shapeContrast(VERTEX3);
    return near(r.turning_point_a, 3, 1e-9) && r.turning_point_in_range === true;
  });
  check('顶点 t=9 的抛物线 → turning_point_a ≈ 9 但不在窗口内（false）', () => {
    const r = shapeContrast(VERTEX9);
    return near(r.turning_point_a, 9, 1e-6) && r.turning_point_in_range === false;
  });
  check('二次拟合系数 (t-3)^2 → b0 = 9、b1 = -6、b2 = 1', () => {
    const r = shapeContrast(VERTEX3);
    return near(r.turn_a.b0, 9, 1e-9) && near(r.turn_a.b1, -6, 1e-9) && near(r.turn_a.b2, 1, 1e-9);
  });
  check('n_points = 7 且 curve_family = quadratic', () => {
    const r = shapeContrast(CROSS);
    return r.n_points === 7 && r.curve_family === 'quadratic';
  });
  check('groupedShape means[10,4,10]/se[1,1,1] → metric = -6、se = sqrt(1.5)、z = -6/sqrt(1.5)、turning_stratum = normal', () => {
    const r = groupedShape({
      strata: [
        { label: 'short', order: 1, mean: 10, se: 1, n: 50 },
        { label: 'normal', order: 2, mean: 4, se: 1, n: 50 },
        { label: 'long', order: 3, mean: 10, se: 1, n: 50 },
      ],
    });
    return near(r.shape_metric, -6) && near(r.shape_se, Math.sqrt(1.5)) && near(r.z, -6 / Math.sqrt(1.5)) && r.turning_stratum === 'normal';
  });
  check('groupedShape 4 层内部均值 → mid = 5、se_mid = 0.5、metric = -5、se = sqrt(0.75)', () => {
    const r = groupedShape({
      strata: [
        { label: 'short', order: 1, mean: 10, se: 1, n: 40 },
        { label: 'lower', order: 2, mean: 4, se: 1, n: 40 },
        { label: 'upper', order: 3, mean: 6, se: 1, n: 40 },
        { label: 'long', order: 4, mean: 10, se: 1, n: 40 },
      ],
    });
    return near(r.shape_metric, -5) && near(r.shape_se, Math.sqrt(0.75)) && r.turning_stratum === 'lower';
  });
  check('groupedShape 单调递增 means[10,15,16] → shape_metric = +2 > 0', () => {
    const r = groupedShape({
      strata: [
        { label: 'short', order: 1, mean: 10, se: 1, n: 30 },
        { label: 'normal', order: 2, mean: 15, se: 1, n: 30 },
        { label: 'long', order: 3, mean: 16, se: 1, n: 30 },
      ],
    });
    return near(r.shape_metric, 2) && r.shape_metric > 0;
  });
  check('groupedShape 层数 < 3 → 抛错', () => throws(
    () => groupedShape({ strata: [{ label: 'a', order: 1, mean: 1, se: 1 }, { label: 'b', order: 2, mean: 2, se: 1 }] }),
    /at least 3 strata/,
  ));
  check('groupedShape order 重复 → 抛错', () => throws(
    () => groupedShape({ strata: [{ label: 'a', order: 1, mean: 1, se: 1 }, { label: 'b', order: 1, mean: 2, se: 1 }, { label: 'c', order: 2, mean: 3, se: 1 }] }),
    /unique/,
  ));
  check('computeAll 把失败包装成 ok:false，成功项 ok:true，schema 正确', () => {
    const out = computeAll([CROSS, { op: 'groupedShape', strata: [] }]);
    return out.schema === 'drwho.tool0005.result.v1'
      && out.tool_id === 'TOOL-0005'
      && out.results.length === 2
      && out.results[0].ok === true
      && out.results[1].ok === false
      && canonical(out.results[0].value).length > 0;
  });
  check('未知 op → computeOne 抛错', () => throws(() => computeOne({ op: 'nope' }), /unknown op/));

  const pass = checks.filter((c) => c.pass).length;
  console.log(`${TOOL_ID} selftest v${VERSION}`);
  for (const c of checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.label}`);
  console.log(`\n${pass}/${checks.length} checks passed`);
  return pass === checks.length;
}

/* -------------------------------- CLI -------------------------------- */

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('TOOL-0005 · shape / non-monotone curve contrast recompute\n  node tools/sandbox/tool-0005.mjs --selftest\n  node tools/sandbox/tool-0005.mjs --in <input.json> [--out <result.json>]');
    return 0;
  }
  if (argv.includes('--selftest')) return selftest() ? 0 : 1;
  const inAt = argv.indexOf('--in');
  if (inAt < 0 || !argv[inAt + 1]) { console.error('usage: tool-0005 --in <input.json> [--out <result.json>]'); return 2; }
  const outAt = argv.indexOf('--out');
  const input = JSON.parse(fs.readFileSync(path.resolve(argv[inAt + 1]), 'utf8'));
  const items = Array.isArray(input) ? input : (input.items || [input]);
  const result = computeAll(items);
  const text = JSON.stringify(result, null, 2) + '\n';
  if (outAt >= 0) {
    if (!argv[outAt + 1]) { console.error('--out requires a value'); return 2; }
    const out = path.resolve(argv[outAt + 1]);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, text, 'utf8');
  }
  process.stdout.write(text);
  return result.results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && /tool-0005\.mjs$/.test(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
