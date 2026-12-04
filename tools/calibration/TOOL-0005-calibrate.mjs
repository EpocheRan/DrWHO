#!/usr/bin/env node
/**
 * TOOL-0005 三关校准（离线、100% 合成、确定性）。
 *
 *  - Gate 1 known_answer: 手算已知答案（线性 → 0、对称倒 U → 4、噪声用例 sigma2=1/12、
 *    顶点 t=3 的抛物线、分组 [10,4,10] → -6 等）。
 *  - Gate 2 metamorphic: 平移 / 缩放 / 换臂 / 时间原点平移 / 叠加公共线性趋势 /
 *    分组层序反转 / 输入乱序等不变性质。
 *  - Gate 3 cross_tool: **独立算术实现**——原始幂和闭式 OLS（与主实现的中心化离差路径不同）、
 *    Cramer 法则 3x3 二次拟合、分组几何公式；逐项与 TOOL-0005 的返回值比较。
 *    独立实现不调用被测函数的内部中间量，也不读取被测实现的斜率/SSE 结果。
 *
 * 只写 tools/calibration/TOOL-0005-report.json（2 空格缩进 + 末尾换行），不写研究数据。
 * 用法：node tools/calibration/TOOL-0005-calibrate.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../scripts/lib.mjs';
import { shapeContrast, groupedShape, TOOL_ID, VERSION } from '../sandbox/tool-0005.mjs';

const near = (a, b, tol = 1e-12) => typeof a === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol;
const relNear = (a, b, tol = 1e-9) => near(a, b, tol * Math.max(1, Math.abs(b)));
const throws = (fn, pattern) => {
  try { fn(); return false; } catch (err) { return pattern ? pattern.test(String(err && err.message)) : true; }
};

/* ------------------------------ 合成数据 ------------------------------ */

const TIMES = [0, 1, 2, 3, 4, 5, 6];
const WINDOWS = { early_window: [0, 2], late_window: [4, 6] };
const swapArms = (fixture) => ({ ...fixture, valuesA: fixture.valuesB, valuesB: fixture.valuesA });

const LINEAR = {
  op: 'shapeContrast',
  times: TIMES,
  valuesA: [10, 12, 14, 16, 18, 20, 22],
  valuesB: [0, 2, 4, 6, 8, 10, 12],
  early_window: [0, 3],
  late_window: [3, 6],
};
const INVERTED_U = {
  op: 'shapeContrast',
  times: TIMES,
  valuesA: [0, 2, 4, 4, 4, 2, 0],
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  ...WINDOWS,
};
/** 已知噪声用例：A=[0,2,3,4,3,2,0]、B 恒为 3。
 *  早窗 (0,0),(1,2),(2,3) 残差 [-1/6, 1/3, -1/6] → SSE = 1/6；
 *  晚窗 (4,3),(5,2),(6,0) 残差 [-1/6, 1/3, -1/6] → SSE = 1/6；
 *  total df = 4 → sigma2 = 1/12；四个 Sxx 均为 2 → se = sqrt((1/12)*2) = sqrt(1/6)；
 *  metric = (1.5-0) - (-1.5-0) = 3 → z = 3*sqrt(6)。 */
const NOISY = {
  op: 'shapeContrast',
  times: TIMES,
  valuesA: [0, 2, 3, 4, 3, 2, 0],
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  ...WINDOWS,
};
const VERTEX3 = {
  op: 'shapeContrast',
  times: TIMES,
  valuesA: [9, 4, 1, 0, 1, 4, 9], // (t-3)^2
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  ...WINDOWS,
};
const VERTEX9 = {
  op: 'shapeContrast',
  times: TIMES,
  valuesA: [81, 64, 49, 36, 25, 16, 9], // (t-9)^2
  valuesB: [3, 3, 3, 3, 3, 3, 3],
  ...WINDOWS,
};

const G3 = {
  label: 'short/normal/long · means 10,4,10',
  strata: [
    { label: 'short', order: 1, mean: 10, se: 1, n: 50 },
    { label: 'normal', order: 2, mean: 4, se: 1, n: 50 },
    { label: 'long', order: 3, mean: 10, se: 1, n: 50 },
  ],
};
const G4 = {
  strata: [
    { label: 'short', order: 1, mean: 10, se: 1, n: 40 },
    { label: 'lower', order: 2, mean: 4, se: 1, n: 40 },
    { label: 'upper', order: 3, mean: 6, se: 1, n: 40 },
    { label: 'long', order: 4, mean: 10, se: 1, n: 40 },
  ],
};
const G5 = {
  strata: [
    { label: 's1', order: 1, mean: 10, se: 1, n: 40 },
    { label: 's2', order: 2, mean: 4, se: 1, n: 40 },
    { label: 's3', order: 3, mean: 2, se: 1, n: 40 },
    { label: 's4', order: 4, mean: 5, se: 1, n: 40 },
    { label: 's5', order: 5, mean: 10, se: 1, n: 40 },
  ],
};

/* ============================ Gate 1 · known answer ============================ */
const knownAnswer = [];
function ka(id, desc, fn) {
  let pass = false;
  let error = null;
  try { pass = fn() === true; } catch (err) { error = String(err && err.message ? err.message : err); }
  knownAnswer.push({ id, gate: 'known_answer', desc, pass, ...(error ? { error } : {}) });
}

ka('KA-01', '线性两臂（斜率均 2）→ shape_metric = 0', () => near(shapeContrast(LINEAR).shape_metric, 0));
ka('KA-02', '线性两臂 → early_slope_diff = 0 且 late_slope_diff = 0', () => {
  const r = shapeContrast(LINEAR);
  return near(r.early_slope_diff, 0) && near(r.late_slope_diff, 0);
});
ka('KA-03', '线性两臂 → early_slope_a = late_slope_a = 2', () => {
  const r = shapeContrast(LINEAR);
  return near(r.early_slope_a, 2) && near(r.late_slope_a, 2);
});
ka('KA-04', '对称倒 U 形 → shape_metric = 4（early_diff=+2、late_diff=-2）', () => {
  const r = shapeContrast(INVERTED_U);
  return near(r.shape_metric, 4) && near(r.early_slope_diff, 2) && near(r.late_slope_diff, -2);
});
ka('KA-05', '对称倒 U 形 → early_slope_a = +2、late_slope_a = -2', () => {
  const r = shapeContrast(INVERTED_U);
  return near(r.early_slope_a, 2) && near(r.late_slope_a, -2);
});
ka('KA-06', '无噪声曲线 → sigma2 = 0、shape_se = 0、z = null', () => {
  const r = shapeContrast(INVERTED_U);
  return r.sigma2 === 0 && r.shape_se === 0 && r.z === null;
});
ka('KA-07', '噪声用例 → shape_metric = 3', () => near(shapeContrast(NOISY).shape_metric, 3));
ka('KA-08', '噪声用例 → sigma2 = 1/12（total SSE = 1/3、df = 4）', () => near(shapeContrast(NOISY).sigma2, 1 / 12));
ka('KA-09', '噪声用例 → shape_se = sqrt(1/6)', () => near(shapeContrast(NOISY).shape_se, Math.sqrt(1 / 6)));
ka('KA-10', '噪声用例 → z = 3*sqrt(6) ≈ 7.3484692283', () => near(shapeContrast(NOISY).z, 3 * Math.sqrt(6), 1e-9));
ka('KA-11', '交换两臂 → shape_metric = -4（符号翻转、量级不变）', () => {
  return near(shapeContrast(swapArms(INVERTED_U)).shape_metric, -4);
});
ka('KA-12', '顶点 t=3 的抛物线 → turning_point_a = 3 且 turning_point_in_range = true', () => {
  const r = shapeContrast(VERTEX3);
  return near(r.turning_point_a, 3, 1e-9) && r.turning_point_in_range === true;
});
ka('KA-13', '顶点 t=9 的抛物线 → turning_point_a = 9 但不在 0..6 内（false）', () => {
  const r = shapeContrast(VERTEX9);
  return near(r.turning_point_a, 9, 1e-6) && r.turning_point_in_range === false;
});
ka('KA-14', '(t-3)^2 的二次系数 → b0 = 9、b1 = -6、b2 = 1', () => {
  const r = shapeContrast(VERTEX3);
  return near(r.turn_a.b0, 9, 1e-9) && near(r.turn_a.b1, -6, 1e-9) && near(r.turn_a.b2, 1, 1e-9);
});
ka('KA-15', '时间不严格递增 → 抛错', () => throws(
  () => shapeContrast({ times: [0, 1, 1, 2], valuesA: [1, 2, 3, 4], valuesB: [0, 0, 0, 0], ...WINDOWS }),
  /strictly increasing/,
));
ka('KA-16', '点数 < 4 → 抛错', () => throws(
  () => shapeContrast({ times: [0, 1, 2], valuesA: [1, 2, 3], valuesB: [0, 0, 0], ...WINDOWS }),
  /at least 4/,
));
ka('KA-17', '窗口内不足 2 点 → 抛错', () => throws(
  () => shapeContrast({ ...INVERTED_U, early_window: [0, 0.5] }),
  /at least 2 time points/,
));
ka('KA-18', 'n_points = 7 且 curve_family = quadratic', () => {
  const r = shapeContrast(INVERTED_U);
  return r.n_points === 7 && r.curve_family === 'quadratic';
});
ka('KA-19', 'groupedShape means[10,4,10]/se[1,1,1] → metric = -6、se = sqrt(1.5)、z = -6/sqrt(1.5)', () => {
  const r = groupedShape(G3);
  return near(r.shape_metric, -6) && near(r.shape_se, Math.sqrt(1.5)) && near(r.z, -6 / Math.sqrt(1.5));
});
ka('KA-20', 'groupedShape 3 层 → turning_stratum = 中间层 normal', () => groupedShape(G3).turning_stratum === 'normal');
ka('KA-21', 'groupedShape 4 层内部均值 → mid = 5、se_mid = 0.5、metric = -5、se = sqrt(0.75)', () => {
  const r = groupedShape(G4);
  return near(r.shape_metric, -5) && near(r.shape_se, Math.sqrt(0.75)) && r.turning_stratum === 'lower';
});
ka('KA-22', 'groupedShape 5 层内部均值 → mid = 11/3、metric = -19/3、se = sqrt(1/9 + 1/2)', () => {
  const r = groupedShape(G5);
  return near(r.shape_metric, 11 / 3 - 10) && near(r.shape_se, Math.sqrt(1 / 9 + 0.5));
});
ka('KA-23', 'groupedShape 单调递增 means[10,15,16] → shape_metric = +2 > 0', () => {
  const r = groupedShape({
    strata: [
      { label: 'short', order: 1, mean: 10, se: 1, n: 30 },
      { label: 'normal', order: 2, mean: 15, se: 1, n: 30 },
      { label: 'long', order: 3, mean: 16, se: 1, n: 30 },
    ],
  });
  return near(r.shape_metric, 2) && r.shape_metric > 0;
});
ka('KA-24', 'groupedShape 层数 < 3 → 抛错', () => throws(
  () => groupedShape({ strata: [{ label: 'a', order: 1, mean: 1, se: 1 }, { label: 'b', order: 2, mean: 2, se: 1 }] }),
  /at least 3 strata/,
));
ka('KA-25', 'groupedShape order 重复 → 抛错', () => throws(
  () => groupedShape({ strata: [{ label: 'a', order: 1, mean: 1, se: 1 }, { label: 'b', order: 1, mean: 2, se: 1 }, { label: 'c', order: 2, mean: 3, se: 1 }] }),
  /unique/,
));

/* ============================ Gate 2 · metamorphic ============================ */
const metamorphic = [];
function mg(id, desc, fn) {
  let pass = false;
  let error = null;
  try { pass = fn() === true; } catch (err) { error = String(err && err.message ? err.message : err); }
  metamorphic.push({ id, gate: 'metamorphic', desc, pass, ...(error ? { error } : {}) });
}

mg('MG-01', '平移不变：两臂所有值同加 100，shape_metric / shape_se 不变', () => {
  const base = shapeContrast(NOISY);
  const shifted = shapeContrast({ ...NOISY, valuesA: NOISY.valuesA.map((v) => v + 100), valuesB: NOISY.valuesB.map((v) => v + 100) });
  return near(shifted.shape_metric, base.shape_metric, 1e-9) && relNear(shifted.shape_se, base.shape_se, 1e-9);
});
mg('MG-02', '缩放等变：两臂所有值 ×3 → metric ×3、se ×3、z 不变', () => {
  const base = shapeContrast(NOISY);
  const scaled = shapeContrast({ ...NOISY, valuesA: NOISY.valuesA.map((v) => v * 3), valuesB: NOISY.valuesB.map((v) => v * 3) });
  return relNear(scaled.shape_metric, 3 * base.shape_metric, 1e-12)
    && relNear(scaled.shape_se, 3 * base.shape_se, 1e-9)
    && relNear(scaled.z, base.z, 1e-9);
});
mg('MG-03', '换臂反号：shape_metric 与 z 反号、shape_se 不变', () => {
  const base = shapeContrast(NOISY);
  const swapped = shapeContrast(swapArms(NOISY));
  return near(swapped.shape_metric, -base.shape_metric, 1e-9)
    && relNear(swapped.shape_se, base.shape_se, 1e-9)
    && near(swapped.z, -base.z, 1e-6);
});
mg('MG-04', '时间原点平移 +10（窗口同步 +10）→ metric / se 不变、顶点同步 +10', () => {
  const shifted = shapeContrast({
    ...VERTEX3,
    times: TIMES.map((t) => t + 10),
    early_window: [10, 12],
    late_window: [14, 16],
  });
  const base = shapeContrast(VERTEX3);
  return near(shifted.shape_metric, base.shape_metric, 1e-9)
    && relNear(shifted.shape_se, base.shape_se, 1e-12)
    && near(shifted.turning_point_a, base.turning_point_a + 10, 1e-5);
});
mg('MG-05', '叠加公共线性趋势 5t → metric / se / z 完全不变（残差空间不变）', () => {
  const base = shapeContrast(NOISY);
  const trend = (values, sign) => values.map((v, i) => v + sign * 5 * TIMES[i]);
  const residualSame = shapeContrast({ ...NOISY, valuesA: trend(NOISY.valuesA, 1), valuesB: trend(NOISY.valuesB, 1) });
  return near(residualSame.shape_metric, base.shape_metric, 1e-9)
    && relNear(residualSame.sigma2, base.sigma2, 1e-9)
    && relNear(residualSame.shape_se, base.shape_se, 1e-9)
    && relNear(residualSame.z, base.z, 1e-9);
});
mg('MG-06', 'groupedShape 平移不变：所有层均值 +100 → metric / se 不变', () => {
  const base = groupedShape(G3);
  const shifted = groupedShape({ strata: G3.strata.map((s) => ({ ...s, mean: s.mean + 100 })) });
  return near(shifted.shape_metric, base.shape_metric) && near(shifted.shape_se, base.shape_se);
});
mg('MG-07', 'groupedShape 缩放等变：均值与 SE 同 ×3 → metric ×3、se ×3、z 不变', () => {
  const base = groupedShape(G3);
  const scaled = groupedShape({ strata: G3.strata.map((s) => ({ ...s, mean: s.mean * 3, se: s.se * 3 })) });
  return near(scaled.shape_metric, 3 * base.shape_metric) && near(scaled.shape_se, 3 * base.shape_se) && relNear(scaled.z, base.z);
});
mg('MG-08', 'groupedShape 层序反转（order 取负 + 数组倒序）→ metric / se / turning_stratum 不变', () => {
  const base = groupedShape(G3);
  const reversed = groupedShape({ strata: [...G3.strata].reverse().map((s) => ({ ...s, order: -s.order })) });
  return near(reversed.shape_metric, base.shape_metric)
    && near(reversed.shape_se, base.shape_se)
    && reversed.turning_stratum === base.turning_stratum;
});
mg('MG-09', 'groupedShape 输入乱序 → 与升序输入结果一致（内部按 order 排序）', () => {
  const sorted = groupedShape(G5);
  const shuffled = groupedShape({ strata: [G5.strata[3], G5.strata[0], G5.strata[4], G5.strata[2], G5.strata[1]] });
  return near(shuffled.shape_metric, sorted.shape_metric)
    && near(shuffled.shape_se, sorted.shape_se)
    && shuffled.turning_stratum === sorted.turning_stratum;
});
mg('MG-10', 'curve_family 非 quadratic → 抛错', () => throws(
  () => shapeContrast({ ...INVERTED_U, curve_family: 'cubic' }),
  /curve_family/,
));
mg('MG-11', '非有限数值 → 抛错', () => throws(
  () => shapeContrast({ ...INVERTED_U, valuesA: [0, 2, 4, 4, 4, 2, Number.NaN] }),
  /finite/,
));

/* ============================ Gate 3 · cross tool（独立算术） ============================ */
/*
 * 独立实现刻意换一条代数路径：
 *   - 斜率/SSE 用**原始幂和**（nΣt²-(Σt)²、nΣty-ΣtΣy、Syy - Sxy²/Sxx），
 *     主实现用的是中心化离差 (t-t̄)(y-ȳ) 的累加；
 *   - 二次拟合用 **Cramer 法则** 解 3x3 正规方程，主实现用的是列主元高斯消元；
 *   - 分组对照用最朴素的定义式重写。
 * 独立实现只接收原始输入，不读取 TOOL-0005 的任何中间量。
 */
function powerSums(ts, ys) {
  const n = ts.length;
  let st = 0; let sy = 0; let stt = 0; let sty = 0; let syy = 0;
  for (let i = 0; i < n; i++) {
    st += ts[i];
    sy += ys[i];
    stt += ts[i] * ts[i];
    sty += ts[i] * ys[i];
    syy += ys[i] * ys[i];
  }
  return { n, st, sy, stt, sty, syy };
}

/** 原始幂和闭式 OLS：slope = (nΣty-ΣtΣy)/(nΣt²-(Σt)²)，SSE = Syy - Sxy²/Sxx。 */
function indepOls(ts, ys) {
  const { n, st, sy, stt, sty, syy } = powerSums(ts, ys);
  const sxx = stt - (st * st) / n;
  const sxy = sty - (st * sy) / n;
  const syyCentered = syy - (sy * sy) / n;
  const slope = sxy / sxx;
  let sse = n === 2 ? 0 : syyCentered - (sxy * sxy) / sxx;
  if (sse < 0 && sse > -1e-12) sse = 0;
  return { slope, sxx, sse, df: n - 2 };
}

function det3(m) {
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

/** Cramer 法则解正规方程，返回 y = b0 + b1 t + b2 t²。 */
function indepQuadratic(ts, ys) {
  let m1 = 0; let m2 = 0; let m3 = 0; let m4 = 0; let r0 = 0; let r1 = 0; let r2 = 0;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const t2 = t * t;
    m1 += t; m2 += t2; m3 += t2 * t; m4 += t2 * t2;
    r0 += ys[i]; r1 += t * ys[i]; r2 += t2 * ys[i];
  }
  const n = ts.length;
  const a = [[n, m1, m2], [m1, m2, m3], [m2, m3, m4]];
  const rhs = [r0, r1, r2];
  const d = det3(a);
  const replaced = (col) => a.map((row, i) => row.map((value, j) => (j === col ? rhs[i] : value)));
  return { b0: det3(replaced(0)) / d, b1: det3(replaced(1)) / d, b2: det3(replaced(2)) / d };
}

function windowValues(times, values, window) {
  const ts = [];
  const ys = [];
  for (let i = 0; i < times.length; i++) {
    if (times[i] >= window[0] && times[i] <= window[1]) { ts.push(times[i]); ys.push(values[i]); }
  }
  return { ts, ys };
}

/** 独立版 shapeContrast：完全重写，返回同口径的量。 */
function indepShape({ times, valuesA, valuesB, early_window, late_window }) {
  const eA = windowValues(times, valuesA, early_window);
  const eB = windowValues(times, valuesB, early_window);
  const lA = windowValues(times, valuesA, late_window);
  const lB = windowValues(times, valuesB, late_window);
  const fits = [eA, eB, lA, lB].map(({ ts, ys }) => indepOls(ts, ys));
  const [feA, feB, flA, flB] = fits;
  const earlyDiff = feA.slope - feB.slope;
  const lateDiff = flA.slope - flB.slope;
  const totalDf = fits.reduce((sum, f) => sum + f.df, 0);
  const totalSse = fits.reduce((sum, f) => sum + f.sse, 0);
  const sigma2 = totalDf > 0 ? totalSse / totalDf : 0;
  const variance = sigma2 * (1 / feA.sxx + 1 / feB.sxx + 1 / flA.sxx + 1 / flB.sxx);
  const se = variance > 0 ? Math.sqrt(variance) : 0;
  const qA = indepQuadratic(times, valuesA);
  const qB = indepQuadratic(times, valuesB);
  const vertex = (b1, b2) => (Math.abs(b2) < 1e-12 ? null : -b1 / (2 * b2));
  return {
    earlyDiff,
    lateDiff,
    metric: earlyDiff - lateDiff,
    sigma2,
    se,
    z: se > 0 ? (earlyDiff - lateDiff) / se : null,
    turnA: qA,
    turnB: qB,
    turnPointA: vertex(qA.b1, qA.b2),
    turnPointB: vertex(qB.b1, qB.b2),
  };
}

/** 独立版 groupedShape：按定义式重写。 */
function indepGrouped(strata) {
  const rows = [...strata].sort((a, b) => a.order - b.order);
  const first = rows[0];
  const last = rows[rows.length - 1];
  const interior = rows.slice(1, -1);
  const m = interior.length;
  const mid = interior.reduce((sum, row) => sum + row.mean, 0) / m;
  const midSe = Math.sqrt(interior.reduce((sum, row) => sum + row.se * row.se, 0) / m) / m;
  const metric = mid - (first.mean + last.mean) / 2;
  const se = Math.sqrt(midSe * midSe + (first.se * first.se + last.se * last.se) / 4);
  return { metric, se, z: se > 0 ? metric / se : null };
}

const D1 = {
  times: [0, 1, 2, 3, 4, 5, 6],
  valuesA: [12, 14, 15.5, 16, 15, 13, 10],
  valuesB: [11, 12, 12.5, 12, 11, 9.5, 8],
  early_window: [0, 2],
  late_window: [4, 6],
};
const D2 = {
  times: [0, 1, 3, 4, 6, 7, 9],
  valuesA: [5, 6.5, 7, 9, 8, 6, 4.5],
  valuesB: [4, 4.5, 5, 5, 4.5, 3.5, 2.5],
  early_window: [0, 3],
  late_window: [6, 9],
};

const crossTool = [];
function xt(id, desc, fn) {
  let pass = false;
  let error = null;
  try { pass = fn() === true; } catch (err) { error = String(err && err.message ? err.message : err); }
  crossTool.push({ id, gate: 'cross_tool', desc, pass, ...(error ? { error } : {}) });
}

xt('XT-01', 'D1 四个 OLS 斜率与原始幂和闭式一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indepSlope = (values, window) => {
    const w = windowValues(D1.times, values, window);
    return indepOls(w.ts, w.ys).slope;
  };
  return near(tool.early_slope_a, indepSlope(D1.valuesA, D1.early_window), 1e-9)
    && near(tool.early_slope_b, indepSlope(D1.valuesB, D1.early_window), 1e-9)
    && near(tool.late_slope_a, indepSlope(D1.valuesA, D1.late_window), 1e-9)
    && near(tool.late_slope_b, indepSlope(D1.valuesB, D1.late_window), 1e-9);
});
xt('XT-02', 'D1 early/late 斜率差与 shape_metric 与独立重算一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indep = indepShape(D1);
  return near(tool.early_slope_diff, indep.earlyDiff, 1e-9)
    && near(tool.late_slope_diff, indep.lateDiff, 1e-9)
    && near(tool.shape_metric, indep.metric, 1e-9);
});
xt('XT-03', 'D1 sigma2 与独立 pooled SSE/df 一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indep = indepShape(D1);
  return near(tool.sigma2, indep.sigma2, 1e-9) && tool.sigma2 > 0;
});
xt('XT-04', 'D1 shape_se 与独立解析式一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indep = indepShape(D1);
  return near(tool.shape_se, indep.se, 1e-9) && tool.shape_se > 0;
});
xt('XT-05', 'D1 z 与独立 z 一致且有限', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indep = indepShape(D1);
  return near(tool.z, indep.z, 1e-9) && Number.isFinite(tool.z);
});
xt('XT-06', 'D1 两臂二次系数（b0/b1/b2）与 Cramer 法则一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indep = indepShape(D1);
  for (const [arm, q] of [[tool.turn_a, indep.turnA], [tool.turn_b, indep.turnB]]) {
    if (!near(arm.b0, q.b0, 1e-6) || !near(arm.b1, q.b1, 1e-6) || !near(arm.b2, q.b2, 1e-6)) return false;
  }
  return true;
});
xt('XT-07', 'D1 顶点与 turning_point_in_range 与独立顶点逻辑一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D1 });
  const indep = indepShape(D1);
  const t0 = D1.times[0];
  const tk = D1.times[D1.times.length - 1];
  const inside = (tp) => typeof tp === 'number' && Number.isFinite(tp) && tp > t0 && tp < tk;
  if (indep.turnPointA !== null && !near(tool.turning_point_a, indep.turnPointA, 1e-6)) return false;
  if (indep.turnPointB !== null && !near(tool.turning_point_b, indep.turnPointB, 1e-6)) return false;
  return tool.turning_point_in_range === (inside(indep.turnPointA) || inside(indep.turnPointB));
});
xt('XT-08', 'D2（非等距时间点）metric / sigma2 / se / z 与独立重算一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D2 });
  const indep = indepShape(D2);
  return near(tool.shape_metric, indep.metric, 1e-9)
    && near(tool.sigma2, indep.sigma2, 1e-9)
    && near(tool.shape_se, indep.se, 1e-9)
    && near(tool.z, indep.z, 1e-9);
});
xt('XT-09', 'D2 二次拟合与 Cramer 法则一致', () => {
  const tool = shapeContrast({ op: 'shapeContrast', ...D2 });
  const indep = indepShape(D2);
  return near(tool.turn_a.b2, indep.turnA.b2, 1e-8)
    && near(tool.turn_b.b2, indep.turnB.b2, 1e-8)
    && near(tool.turn_a.b1, indep.turnA.b1, 1e-8);
});
xt('XT-10', 'groupedShape G3 metric 与定义式重写一致', () => {
  return near(groupedShape(G3).shape_metric, indepGrouped(G3.strata).metric, 1e-12);
});
xt('XT-11', 'groupedShape G4 shape_se 与独立合成式一致', () => {
  return near(groupedShape(G4).shape_se, indepGrouped(G4.strata).se, 1e-12);
});
xt('XT-12', 'groupedShape G5 z 与独立 z 一致', () => {
  const tool = groupedShape(G5);
  const indep = indepGrouped(G5.strata);
  return near(tool.z, indep.z, 1e-12) && Number.isFinite(tool.z);
});
xt('XT-13', 'groupedShape 内部层 se 合成式：4 层时独立 sqrt(mean var)/2 = 0.5', () => {
  const tool = groupedShape(G4);
  const independentMidSe = Math.sqrt((1 ** 2 + 1 ** 2) / 2) / 2;
  const expectedSe = Math.sqrt(independentMidSe ** 2 + (1 ** 2 + 1 ** 2) / 4);
  return near(tool.shape_se, expectedSe, 1e-12) && near(expectedSe, Math.sqrt(0.75));
});
xt('XT-14', '无噪声线性数据：独立 sigma2 = 0、工具 se = 0、z = null', () => {
  const tool = shapeContrast(LINEAR);
  const indep = indepShape(LINEAR);
  return indep.sigma2 === 0 && tool.sigma2 === 0 && tool.shape_se === 0 && tool.z === null;
});
xt('XT-15', '换臂后独立 metric = -原始 metric（与工具一致）', () => {
  const tool = shapeContrast(swapArms(NOISY));
  const indep = indepShape(swapArms(NOISY));
  return near(tool.shape_metric, indep.metric, 1e-9)
    && near(indep.metric, -indepShape(NOISY).metric, 1e-9);
});

/* ============================ 报告 ============================ */
const gates = {
  known_answer: {
    total: knownAnswer.length,
    pass: knownAnswer.filter((c) => c.pass).length,
    cases: knownAnswer.map(({ id, desc, pass, error }) => ({ id, desc, pass, ...(error ? { error } : {}) })),
  },
  metamorphic: {
    total: metamorphic.length,
    pass: metamorphic.filter((c) => c.pass).length,
    cases: metamorphic.map(({ id, desc, pass, error }) => ({ id, desc, pass, ...(error ? { error } : {}) })),
  },
  cross_tool: {
    total: crossTool.length,
    pass: crossTool.filter((c) => c.pass).length,
    cases: crossTool.map(({ id, desc, pass, error }) => ({ id, desc, pass, ...(error ? { error } : {}) })),
  },
};
const total = gates.known_answer.total + gates.metamorphic.total + gates.cross_tool.total;
const passed = gates.known_answer.pass + gates.metamorphic.pass + gates.cross_tool.pass;
const allPass = passed === total;

const report = {
  schema: 'drwho.tool_calibration.v1',
  tool_id: TOOL_ID,
  version: VERSION,
  synthetic_only: true,
  gates,
  summary: { total, pass: passed, all_pass: allPass },
  verdict: allPass ? 'pass' : 'fail',
  known_answer_cases: knownAnswer.map((c) => `${c.id}: ${c.desc}`),
  metamorphic_cases: metamorphic.map((c) => `${c.id}: ${c.desc}`),
  cross_tool_summary: `独立算术实现（原始幂和闭式 OLS、Cramer 法则二次拟合、分组定义式重写）在 2 组合成分段曲线 + 3 组分层的 ${gates.cross_tool.total} 项上逐项比对 TOOL-0005 返回值 ${gates.cross_tool.pass}/${gates.cross_tool.total} PASS；独立实现不调用被测函数内部、不读取其斜率/SSE/顶点中间量。`,
};

const out = path.join(ROOT, 'tools', 'calibration', 'TOOL-0005-report.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8');

for (const c of [...knownAnswer, ...metamorphic, ...crossTool]) {
  console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.gate} ${c.id} ${c.desc}${c.error ? ` [${c.error}]` : ''}`);
}
console.log('');
console.log(`known_answer ${gates.known_answer.pass}/${gates.known_answer.total} · metamorphic ${gates.metamorphic.pass}/${gates.metamorphic.total} · cross_tool ${gates.cross_tool.pass}/${gates.cross_tool.total}`);
console.log(`TOOL-0005 calibration: ${passed}/${total} PASS -> ${path.relative(ROOT, out)}`);
process.exit(allPass ? 0 : 1);
