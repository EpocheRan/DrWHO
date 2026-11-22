#!/usr/bin/env node
/**
 * TOOL-0001 — 独立校准实现（Calibrator 自写，第三关用）
 * ======================================================
 *
 * 约束：**不得 import 主实现 `tools/sandbox/tool-0001.mjs`**。本文件从零写起，
 * 只依赖 node 内置能力（无第三方依赖、无网络），用于与主实现逐表比对。
 *
 * 独立路线（刻意与主实现不同）：
 *  1. Fisher 精确检验：不做 Pascal 递推行，而是用**阶乘/乘法递推的 BigInt 组合数**
 *     直接枚举超几何分布；概率用 BigInt 精确分数求和，最后用**位长自适应缩放**
 *     （(num << s) / den）一次性转成 double，不做逐项浮点累加。
 *  2. MH OR / RR 与 RBG / Greenland–Robins 方差：用 **BigInt 精确有理数（Frac）**
 *     做全部加乘除，最后一步才转 double；主实现则是逐项浮点求和。
 *     因此两者在浮点求和顺序与舍入路径上完全独立。
 *  3. Cochran Q / I²：权重与 ln OR 用精确有理数算出后再取对数，Q 的定义按
 *     campaign 约定（以 ln OR_MH 为中心、逆方差权重 1/(1/a+1/b+1/c+1/d)），
 *     但数值路径不同（主实现直接浮点累加）。
 *  4. Wilson 95% CI：用**得分区间二次方程求根**推导，而不是抄主实现的闭式表达式：
 *         (p0 − p̂)² = z²·p0(1−p0)/n
 *     ⇒ A p0² + B p0 + C = 0, A = 1+z²/n, B = −2p̂−z²/n, C = p̂²。
 *
 * 零单元格语义与主实现一致（Infinity / 0 / undefined + 显式 label），但代码独立。
 */

export const INDEPENDENT_VERSION = '1.0.0';

/* ====================================================================== *
 * 1. BigInt 有理数与数值转换
 * ====================================================================== */

function gcdBig(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function bitLength(x) {
  if (x === 0n) return 0;
  return (x < 0n ? -x : x).toString(2).length;
}

/**
 * 正有理数 num/den → double。
 *  - 若分母可安全转成有限 double（bitLength ≤ 1020），直接 Number(num)/Number(den)，
 *    相对误差 ≤ 2^-52，且能保留 1e-300 量级的下溢前真值。
 *  - 否则（分母超出 double 范围）用 2^1023 定标：把 num/den 表示成 fp·2^-1023。
 *    真值 < 2^-1074 时按 IEEE-754 下溢为 0（这是 double 的物理边界，不是静默清零）。
 */
function ratioToNumber(num, den) {
  if (num === 0n) return 0;
  if (den === 0n) throw new Error('ratioToNumber(): zero denominator');
  const sign = num < 0n ? -1 : 1;
  const n = num < 0n ? -num : num;
  const d = den < 0n ? -den : den;
  if (bitLength(d) <= 1020) return sign * (Number(n) / Number(d));
  const shift = 1023;
  const fp = (n << BigInt(shift)) / d;
  return sign * (Number(fp) / Math.pow(2, shift));
}

/** 精确有理数（BigInt 分子/分母），全运算精确，只在 toNumber() 处转 double。 */
export class Frac {
  constructor(num, den = 1n) {
    if (den === 0n) throw new Error('Frac(): zero denominator');
    let n = num;
    let d = den;
    if (d < 0n) { n = -n; d = -d; }
    const g = gcdBig(n, d);
    this.n = n / g;
    this.d = d / g;
  }
  static of(num, den) { return new Frac(num, den); }
  add(o) { return new Frac(this.n * o.d + o.n * this.d, this.d * o.d); }
  sub(o) { return new Frac(this.n * o.d - o.n * this.d, this.d * o.d); }
  mul(o) { return new Frac(this.n * o.n, this.d * o.d); }
  div(o) { return new Frac(this.n * o.d, this.d * o.n); }
  scale(k) { return new Frac(this.n * BigInt(k), this.d); }
  isZero() { return this.n === 0n; }
  isPositive() { return this.n > 0n; }
  toNumber() { return ratioToNumber(this.n, this.d); }
}

/* ====================================================================== *
 * 2. Fisher 精确检验（BigInt 组合数 + 精确分数求和）
 * ====================================================================== */

function binomialRowBig(m) {
  const row = new Array(m + 1);
  row[0] = 1n;
  for (let x = 1; x <= m; x++) row[x] = (row[x - 1] * BigInt(m - x + 1)) / BigInt(x);
  return row;
}

/** 二项系数 C(n,k)，乘法递推（每步整除，绝不产生浮点）。 */
function chooseBig(n, k) {
  if (!Number.isInteger(n) || !Number.isInteger(k)) throw new Error('chooseBig(): integer arguments required');
  if (k < 0 || k > n) return 0n;
  const kk = Math.min(k, n - k);
  let r = 1n;
  for (let i = 1; i <= kk; i++) {
    r = (r * BigInt(n - kk + i)) / BigInt(i);
  }
  return r;
}

/**
 * Fisher 双侧精确 p（超几何，固定边际）：
 *   X ~ Hypergeom(N, m1, n1)，P(X=x) = C(m1,x)·C(m2,n1−x)/C(N,n1)
 *   双侧 = Σ_{x: term_x ≤ term_obs} term_x / C(N,n1)（与 R fisher.test 口径一致）。
 * 这里全程 BigInt 精确整数比较与求和，最后才做一次分数→double 转换。
 */
export function fisherExact(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const m1 = a + c;
  const m2 = b + d;
  const N = n1 + n2;
  const xMin = Math.max(0, n1 - m2);
  const xMax = Math.min(n1, m1);

  // 二项系数行用乘法递推一次建好：C(m,x) = C(m,x−1)·(m−x+1)/x（每步整除）。
  // 与主实现的加法 Pascal 行不同，且复杂度 O(m)，不是对每个 x 重算 C(m,x)。
  const row1 = binomialRowBig(m1);
  const row2 = binomialRowBig(m2);

  const den = chooseBig(N, n1);
  const obsNum = row1[a] * row2[n1 - a];
  let sumTwo = 0n;
  let sumLess = 0n;
  let sumGreater = 0n;
  for (let x = xMin; x <= xMax; x++) {
    const num = row1[x] * row2[n1 - x];
    if (num <= obsNum) sumTwo += num;
    if (x <= a) sumLess += num;
    if (x >= a) sumGreater += num;
  }
  return {
    method: 'independent-factorial-bigint-hypergeometric',
    p_two_sided: ratioToNumber(sumTwo, den),
    p_less: ratioToNumber(sumLess, den),
    p_greater: ratioToNumber(sumGreater, den),
    exact: { numerator: sumTwo.toString(), denominator: den.toString() },
    support: { x_min: xMin, x_max: xMax, n_total: N },
  };
}

/* ====================================================================== *
 * 3. 单研究效应量
 * ====================================================================== */

export const Z_975 = 1.959963984540054;

/** Wilson 95% CI：得分区间二次方程求根。 */
export function wilson(n, k) {
  if (!(Number.isInteger(n) && n > 0)) throw new Error('wilson(): n must be a positive integer');
  if (!(Number.isInteger(k) && k >= 0 && k <= n)) throw new Error('wilson(): k must be integer in [0,n]');
  const p = k / n;
  const z2 = Z_975 * Z_975;
  const A = 1 + z2 / n;
  const B = -2 * p - z2 / n;
  const C = p * p;
  const disc = B * B - 4 * A * C;
  const sq = Math.sqrt(disc > 0 ? disc : 0);
  let lo = (-B - sq) / (2 * A);
  let hi = (-B + sq) / (2 * A);
  if (lo < 0) lo = 0;
  if (hi > 1) hi = 1;
  return [lo, hi];
}

function riskRatioEffect(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const p1 = a / n1;
  const p2 = c / n2;
  if (a > 0 && c > 0) {
    // 与主实现不同的浮点路径：直接用计数乘比例，而不是先除后除。
    const estimate = (a * n2) / (c * n1);
    const logSe = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n2);
    const logEstimate = Math.log(estimate);
    return {
      status: 'ok',
      estimate,
      estimate_label: null,
      log_estimate: logEstimate,
      log_se: logSe,
      ci95: [Math.exp(logEstimate - Z_975 * logSe), Math.exp(logEstimate + Z_975 * logSe)],
    };
  }
  if (a === 0 && c === 0) {
    return { status: 'undefined', estimate: null, estimate_label: 'undefined', log_estimate: null, log_se: null, ci95: null };
  }
  if (c === 0) {
    return { status: 'infinite', estimate: null, estimate_label: 'Infinity', log_estimate: null, log_se: null, ci95: null };
  }
  return { status: 'zero', estimate: 0, estimate_label: null, log_estimate: null, log_se: null, ci95: null };
}

function oddsRatioEffect(a, b, c, d) {
  const num = a * d;
  const den = b * c;
  if (num > 0 && den > 0) {
    const estimate = num / den;
    const logSe = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    const logEstimate = Math.log(estimate);
    return {
      status: 'ok',
      estimate,
      estimate_label: null,
      log_estimate: logEstimate,
      log_se: logSe,
      ci95: [Math.exp(logEstimate - Z_975 * logSe), Math.exp(logEstimate + Z_975 * logSe)],
    };
  }
  if (num > 0 && den === 0) {
    return { status: 'infinite', estimate: null, estimate_label: 'Infinity', log_estimate: null, log_se: null, ci95: null };
  }
  if (num === 0 && den > 0) {
    return { status: 'zero', estimate: 0, estimate_label: null, log_estimate: null, log_se: null, ci95: null };
  }
  return { status: 'undefined', estimate: null, estimate_label: 'undefined', log_estimate: null, log_se: null, ci95: null };
}

function riskDifferenceEffect(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const p1 = a / n1;
  const p2 = c / n2;
  const estimate = p1 - p2;
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return { status: 'ok', estimate, se, ci95: [estimate - Z_975 * se, estimate + Z_975 * se] };
}

export function analyzeTable(a, b, c, d) {
  return {
    wilson_ci95: {
      control: wilson(c + d, c),
      exposed: wilson(a + b, a),
    },
    rr: riskRatioEffect(a, b, c, d),
    or: oddsRatioEffect(a, b, c, d),
    rd: riskDifferenceEffect(a, b, c, d),
    fisher: fisherExact(a, b, c, d),
  };
}

/* ====================================================================== *
 * 4. 多研究合并（精确有理数）与异质性
 * ====================================================================== */

/** MH OR（精确有理数），返回 Frac 与各项，供数值比较。 */
export function mhOddsRatioExact(studies) {
  let sumR = new Frac(0n);
  let sumS = new Frac(0n);
  let sumPR = new Frac(0n);
  let sumPSQR = new Frac(0n);
  let sumQS = new Frac(0n);
  for (const s of studies) {
    const N = BigInt(s.a + s.b + s.c + s.d);
    const A = BigInt(s.a);
    const B = BigInt(s.b);
    const C = BigInt(s.c);
    const D = BigInt(s.d);
    const P = new Frac(A + D, N);
    const Q = new Frac(B + C, N);
    const R = new Frac(A * D, N);
    const S = new Frac(B * C, N);
    sumR = sumR.add(R);
    sumS = sumS.add(S);
    sumPR = sumPR.add(P.mul(R));
    sumPSQR = sumPSQR.add(P.mul(S).add(Q.mul(R)));
    sumQS = sumQS.add(Q.mul(S));
  }
  if (sumR.isPositive() && sumS.isPositive()) {
    const estimateFrac = sumR.div(sumS);
    const var1 = sumPR.div(sumR.mul(sumR).scale(2));
    const var2 = sumPSQR.div(sumR.mul(sumS).scale(2));
    const var3 = sumQS.div(sumS.mul(sumS).scale(2));
    const variance = var1.add(var2).add(var3);
    return {
      status: 'ok',
      estimateFrac,
      log_variance: variance.toNumber(),
      estimate: estimateFrac.toNumber(),
      log_estimate: Math.log(estimateFrac.toNumber()),
    };
  }
  if (sumR.isPositive() && sumS.isZero()) {
    return { status: 'infinite', estimate: null, estimate_label: 'Infinity' };
  }
  if (sumR.isZero() && sumS.isPositive()) {
    return { status: 'zero', estimate: 0, estimate_label: null };
  }
  return { status: 'undefined', estimate: null, estimate_label: 'undefined' };
}

/** MH RR（精确有理数）。 */
export function mhRiskRatioExact(studies) {
  let sumR = new Frac(0n);
  let sumS = new Frac(0n);
  let termSum = new Frac(0n);
  for (const s of studies) {
    const n1 = BigInt(s.a + s.b);
    const n2 = BigInt(s.c + s.d);
    const N = n1 + n2;
    const A = BigInt(s.a);
    const C = BigInt(s.c);
    const R = new Frac(A * n2, N);
    const S = new Frac(C * n1, N);
    sumR = sumR.add(R);
    sumS = sumS.add(S);
    termSum = termSum.add(new Frac(n1 * n2 * (A + C) - A * C * N, N * N));
  }
  if (sumR.isPositive() && sumS.isPositive()) {
    const estimateFrac = sumR.div(sumS);
    const variance = termSum.div(sumR.mul(sumS));
    return {
      status: 'ok',
      estimateFrac,
      estimate: estimateFrac.toNumber(),
      log_variance: variance.toNumber(),
      log_estimate: Math.log(estimateFrac.toNumber()),
    };
  }
  if (sumR.isPositive() && sumS.isZero()) return { status: 'infinite', estimate: null, estimate_label: 'Infinity' };
  if (sumR.isZero() && sumS.isPositive()) return { status: 'zero', estimate: 0, estimate_label: null };
  return { status: 'undefined', estimate: null, estimate_label: 'undefined' };
}

/**
 * Cochran Q / I²（以 ln OR_MH 为中心）。
 * w_i = 1/(1/a+1/b+1/c+1/d) = abcd/(bcd+acd+abd+abc)，用精确有理数算完再取对数。
 */
export function heterogeneityExact(studies, mh) {
  const excluded = [];
  const usable = [];
  for (const s of studies) {
    if (s.a === 0 || s.b === 0 || s.c === 0 || s.d === 0) excluded.push({ study: s.study, reason: 'zero_cell_log_or_undefined' });
    else usable.push(s);
  }
  const estimates = usable.map((s) => {
    const A = BigInt(s.a);
    const B = BigInt(s.b);
    const C = BigInt(s.c);
    const D = BigInt(s.d);
    const orFrac = new Frac(A * D, B * C);
    const wFrac = new Frac(A * B * C * D, B * C * D + A * C * D + A * B * D + A * B * C);
    return {
      study: s.study,
      log_or: Math.log(orFrac.toNumber()),
      weight: wFrac.toNumber(),
    };
  });
  if (!mh || mh.status !== 'ok') {
    return { status: 'undefined', q: null, df: null, i_squared: null, excluded, estimates };
  }
  if (usable.length === 0) {
    return { status: 'undefined', q: null, df: null, i_squared: null, excluded, estimates };
  }
  const logMh = Math.log(mh.estimate);
  let q = 0;
  for (const e of estimates) q += e.weight * (e.log_or - logMh) ** 2;
  const df = usable.length - 1;
  if (df === 0) {
    return { status: 'undefined', q, df: 0, i_squared: null, excluded, estimates };
  }
  const iSquared = q === 0 ? 0 : Math.max(0, (q - df) / q);
  return { status: 'ok', q, df, i_squared: iSquared, excluded, estimates };
}

export function poolExact(studies) {
  const mhOr = mhOddsRatioExact(studies);
  const mhRr = mhRiskRatioExact(studies);
  return { mh_or: mhOr, mh_rr: mhRr, heterogeneity_or: heterogeneityExact(studies, mhOr) };
}
