#!/usr/bin/env node
/**
 * TOOL-0001 — 2×2 计数的效应量与异质性本地重算器（DrWHO / P1）
 * ============================================================
 *
 * 目的：给定单研究或多研究的 2×2 计数，在本地、零依赖、无网络地重算
 * 临床效应量与合并统计量，供 evidence/ 护照的 recompute 字段使用。
 *
 * 约定（a,b,c,d 的语义）：
 *   a = 暴露组（或干预组）事件数      b = 暴露组非事件数
 *   c = 对照组事件数                  d = 对照组非事件数
 *   n1 = a+b（暴露组样本量）          n2 = c+d（对照组样本量）   N = n1+n2
 *   p1 = a/n1（暴露组风险）           p2 = c/n2（对照组风险）
 *
 * 单研究：
 *   RR = p1 / p2
 *   OR = (a*d) / (b*c)
 *   RD = p1 − p2
 *   两个比例的 Wilson 95% CI（z = 1.959963984540054）
 *   RR 对数 CI：se = sqrt(1/a − 1/n1 + 1/c − 1/n2)，exp(ln RR ± z·se)
 *   OR 对数 CI：se = sqrt(1/a + 1/b + 1/c + 1/d)，exp(ln OR ± z·se)
 *   RD Wald CI：se = sqrt(p1(1−p1)/n1 + p2(1−p2)/n2)，RD ± z·se（不裁剪到 [−1,1]）
 *   Fisher 精确检验双侧 p：超几何分布，逐点枚举 + 对数阶乘（log-gamma），
 *     N ≤ 4000 时走 BigInt 精确分数路径（不引入任何浮点比较误差），
 *     否则走 log-gamma 递推枚举。**不做正态/卡方近似。**
 *     双侧定义：所有概率 ≤ 观测表概率的表格概率之和（R fisher.test 默认口径）。
 *
 * 多研究（固定效应）：
 *   MH 合并 OR = Σ(a_i d_i / N_i) / Σ(b_i c_i / N_i)
 *     Robins–Breslow–Greenland 对数方差：
 *     P_i=(a_i+d_i)/N_i, Q_i=(b_i+c_i)/N_i, R_i=a_i d_i/N_i, S_i=b_i c_i/N_i
 *     Var(ln OR_MH) = ΣP_i R_i /(2(ΣR)²)
 *                   + Σ(P_i S_i + Q_i R_i)/(2(ΣR)(ΣS))
 *                   + ΣQ_i S_i /(2(ΣS)²)
 *   MH 合并 RR = Σ(a_i n2_i / N_i) / Σ(c_i n1_i / N_i)
 *     Var(ln RR_MH) = [Σ((n1_i n2_i (a_i+c_i) − a_i c_i N_i)/N_i²)] / ((Σ a_i n2_i/N_i)(Σ c_i n1_i/N_i))
 *   Cochran Q = Σ w_i (ln OR_i − ln OR_MH)²，w_i = 1/(1/a_i+1/b_i+1/c_i+1/d_i)，
 *     df = k−1，I² = max(0, (Q−df)/Q)。
 *     注意：按本 campaign 的规定，Q 以 **MH 合并值** 为中心（不是常见逆方差中心），
 *     与逆方差口径的 Q 略有差异；跨工具比对时必须核对口径。
 *     任一单元格为 0 的研究 ln OR 未定义，被排除出 Q/I² 并在结果中列出。
 *
 * 零单元格（硬规则）：
 *   b=0 或 c=0 时 OR 的分母为 0：OR 记为 Infinity（estimate=null，label="Infinity"），
 *   c=0 时 RR 亦为 Infinity；a=0 且 c=0 时是 0/0，记为 undefined；
 *   a=0 或 d=0 时 OR 合法地等于 0，但会显式打 flag 并说明对数 CI 未定义。
 *   **绝不静默写 0，也绝不偷偷做连续性校正**（0.5 校正不在本工具内）。
 *
 * 确定性：
 *   输出 JSON 递归按键排序；数字使用 ECMA-262 Number::toString（IEEE-754 最短往返
 *   表示，不做四舍五入截断，双精度有效数字可达 17 位）；特殊值一律用
 *   null + estimate_label + flags 表示，不输出 NaN/Infinity 字面量。
 *   同一 Node/V8 构建下，同一输入的输出逐字节相同。
 *   （Math.log/exp/sqrt 是引擎实现的超越函数，跨引擎不保证逐位相同；本工具
 *   不承诺跨引擎位级一致，只承诺同一环境内确定性。）
 *
 * CLI：
 *   node tools/sandbox/tool-0001.mjs --selftest
 *   node tools/sandbox/tool-0001.mjs --studies <studies.json> [--out <result.json>]
 *   输入 studies.json = [{ "study": "...", "a": .., "b": .., "c": .., "d": .. }]
 *
 * 退出码：0 = 成功/自检全过；1 = 自检有 FAIL；2 = 用法/输入校验错误。
 *
 * 本文件只依赖 node 内置模块（fs / path / url），零第三方依赖、无网络。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL_ID = 'TOOL-0001';
export const TOOL_VERSION = '0.1.0';
export const RESULT_SCHEMA = 'drwho.tool0001.result.v1';

/** 双侧 95% 正态分位点（qnorm(0.975)）。 */
const Z_975 = 1.959963984540054;
/** N ≤ 该阈值时 Fisher 走 BigInt 精确分数路径。 */
const EXACT_BIGINT_MAX_N = 4000;
/** log-gamma 路径中「与观测表概率相等」的绝对容差（仅用于比较 log 概率）。 */
const FISHER_LOG_TOL = 1e-10;

/* ====================================================================== *
 * 0. 确定性序列化
 * ====================================================================== */

/**
 * 递归按键排序的确定性 JSON 序列化。
 * 拒绝 undefined / 非有限数：宁可抛错，也不让特殊值静默变成 null 或 0。
 */
export function canonicalJson(value) {
  const t = typeof value;
  if (value === null) return 'null';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonicalJson(): non-finite number in output');
    return JSON.stringify(value);
  }
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalJson(v)).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  throw new Error(`canonicalJson(): unsupported ${t}`);
}

/* ====================================================================== *
 * 1. 统计原语
 * ====================================================================== */

/**
 * Lanczos 近似 log-gamma（Numerical Recipes gammln 系数），x > 0 时相对误差 ~1e-15。
 * 仅用于 Fisher 精确检验的 log-gamma 路径（N > EXACT_BIGINT_MAX_N）。
 */
export function lgamma(xx) {
  if (!(xx > 0)) throw new Error('lgamma(): argument must be > 0');
  const cof = [
    76.18009172947146,
    -86.50532032941677,
    24.01409824083091,
    -1.231739572450155,
    0.1208650973866179e-2,
    -0.5395239384953e-5,
  ];
  let x = xx;
  let y = xx;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) {
    y += 1;
    ser += cof[j] / y;
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function logFactorial(n) {
  if (n === 0 || n === 1) return 0;
  return lgamma(n + 1);
}

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/** 第 n 行二项系数 C(n,0..n)，BigInt 精确值（递推 C(n,k)=C(n,k−1)(n−k+1)/k，整数除法）。 */
function binomialRowBig(n) {
  const row = new Array(n + 1);
  row[0] = 1n;
  for (let k = 1; k <= n; k++) row[k] = (row[k - 1] * BigInt(n - k + 1)) / BigInt(k);
  return row;
}

/**
 * BigInt 精确分数 → 双精度。先把商放大到约 10^20 再取 Number，保证约 16 位有效数字；
 * 放大指数过大会在极其微小的概率上返回 0（调用方用 p_underflow 标记）。
 */
function bigRatioToNumber(num, den) {
  if (num === 0n) return 0;
  const numDigits = num.toString().length;
  const denDigits = den.toString().length;
  const shift = Math.max(20, 20 + denDigits - numDigits);
  if (shift > 300) return 0; // 真值 < 1e-300，双精度无法表示；调用方打 underflow flag
  const scaled = Number((num * 10n ** BigInt(shift)) / den);
  if (!Number.isFinite(scaled)) return 0;
  return scaled / Math.pow(10, shift);
}

/**
 * 两个比例 Wilson 95% CI。
 *   center = (p + z²/(2n)) / (1 + z²/n)
 *   half   = z·sqrt(p(1−p)/n + z²/(4n²)) / (1 + z²/n)
 */
export function wilsonInterval(n, k) {
  if (!(Number.isInteger(n) && n > 0)) throw new Error('wilsonInterval(): n must be a positive integer');
  if (!(Number.isInteger(k) && k >= 0 && k <= n)) throw new Error('wilsonInterval(): k must be an integer in [0,n]');
  const p = k / n;
  const z2 = Z_975 * Z_975;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (Z_975 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  // k=0 / k=n 时 Wilson 区间在边界上是精确闭端点（代数上 center=half），
  // 这里显式取 0 / 1，避免 center−half 的浮点残差（如 3.5e-18）冒充端点。
  const lower = center - half;
  const upper = center + half;
  return [
    k === 0 ? 0 : Math.max(0, lower),
    k === n ? 1 : Math.min(1, upper),
  ];
}

/**
 * Fisher 精确检验（2×2）双侧 p 及两个单侧 p。
 *
 * 超几何分布（行/列边际固定）：
 *   X = 暴露组事件数,  X ~ Hypergeom(N, m1, n1)
 *   P(X=x) = C(m1,x)·C(m2,n1−x) / C(N,n1)
 *
 * 双侧「小概率之和」：p_two = Σ_{x: P(x) ≤ P(a_obs)} P(x)。
 * N ≤ 4000 时用 BigInt 组合数做**精确整数比较**（无浮点容差）；
 * 否则用 log-gamma 递推枚举（浮点，绝对 log 容差 FISHER_LOG_TOL）。
 */
export function fisherExact2x2(a, b, c, d, options) {
  const forceLogPath = !!(options && options.forceLogPath === true);
  const n1 = a + b;
  const n2 = c + d;
  const m1 = a + c;
  const m2 = b + d;
  const N = n1 + n2;
  const xMin = Math.max(0, n1 - m2);
  const xMax = Math.min(n1, m1);
  const support = { x_min: xMin, x_max: xMax, n_total: N };
  const flags = [];

  if (N <= EXACT_BIGINT_MAX_N && !forceLogPath) {
    const row1 = binomialRowBig(m1);
    const row2 = binomialRowBig(m2);
    const rowN = binomialRowBig(N);
    const den = rowN[n1];
    const obsNum = row1[a] * row2[b]; // n1−a = b
    let sumTwo = 0n;
    let sumLess = 0n;
    let sumGreater = 0n;
    for (let x = xMin; x <= xMax; x++) {
      const num = row1[x] * row2[n1 - x];
      if (num <= obsNum) sumTwo += num;
      if (x <= a) sumLess += num;
      if (x >= a) sumGreater += num;
    }
    const pTwo = bigRatioToNumber(sumTwo, den);
    if (pTwo === 0 && sumTwo > 0n) flags.push('p_two_sided_underflow_below_double');
    return {
      method: 'hypergeometric-exact-bigint',
      p_two_sided: pTwo,
      p_less: bigRatioToNumber(sumLess, den),
      p_greater: bigRatioToNumber(sumGreater, den),
      exact: { numerator: sumTwo.toString(), denominator: den.toString() },
      support,
      flags,
    };
  }

  // log-gamma 递推枚举（O(1) 额外内存）：
  //   P(x+1)/P(x) = (m1−x)(n1−x) / ((x+1)(m2−n1+x+1))
  // 关键：log P(x) 全部由同一个 log-gamma 起点经对数比值累加得到，因此起点误差是
  // 一个**公共常数平移**；最后用整个支撑集上的权重和归一化（Σw = 1）即可消去它，
  // 得到与 BigInt 精确路径一致的相对精度（~1e-13），而不是 log-gamma 的绝对误差。
  const startLog = logChoose(m1, xMin) + logChoose(m2, n1 - xMin) - logChoose(N, n1);
  let cur = startLog;
  let obsLog = null;
  let maxLog = -Infinity;
  for (let x = xMin; x <= xMax; x++) {
    if (x === a) obsLog = cur;
    if (cur > maxLog) maxLog = cur;
    if (x < xMax) cur = cur + Math.log((m1 - x) * (n1 - x)) - Math.log((x + 1) * (m2 - n1 + x + 1));
  }
  if (obsLog === null) throw new Error('fisherExact2x2(): observed cell a is outside the support');

  let total = 0;
  let sumTwo = 0;
  let sumLess = 0;
  let sumGreater = 0;
  cur = startLog;
  for (let x = xMin; x <= xMax; x++) {
    const w = Math.exp(cur - maxLog);
    total += w;
    if (cur <= obsLog + FISHER_LOG_TOL) sumTwo += w;
    if (x <= a) sumLess += w;
    if (x >= a) sumGreater += w;
    if (x < xMax) cur = cur + Math.log((m1 - x) * (n1 - x)) - Math.log((x + 1) * (m2 - n1 + x + 1));
  }
  if (!(total > 0) || !Number.isFinite(total)) throw new Error('fisherExact2x2(): failed to normalize the hypergeometric law');
  const clip01 = (v) => Math.min(1, Math.max(0, v));
  const pTwo = clip01(sumTwo / total);
  if (pTwo === 0 && sumTwo > 0) flags.push('p_two_sided_underflow_below_double');
  return {
    method: 'hypergeometric-exact-loggammaln',
    p_two_sided: pTwo,
    p_less: clip01(sumLess / total),
    p_greater: clip01(sumGreater / total),
    exact: null,
    support,
    flags,
  };
}

/* ====================================================================== *
 * 2. 单研究效应量
 * ====================================================================== */

/** RR = p1/p2，带对数 CI；零单元格显式标 Infinity/undefined/zero。 */
function riskRatioEffect(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const p1 = a / n1;
  const p2 = c / n2;
  if (a > 0 && c > 0) {
    const estimate = p1 / p2;
    const logEstimate = Math.log(estimate);
    const logSe = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n2);
    const flags = [];
    if (logSe === 0) flags.push('zero_log_se');
    return {
      estimate,
      estimate_label: null,
      status: 'ok',
      ci95: [Math.exp(logEstimate - Z_975 * logSe), Math.exp(logEstimate + Z_975 * logSe)],
      log_estimate: logEstimate,
      log_se: logSe,
      flags,
    };
  }
  if (a === 0 && c === 0) {
    return {
      estimate: null,
      estimate_label: 'undefined',
      status: 'undefined',
      ci95: null,
      log_estimate: null,
      log_se: null,
      flags: ['zero_cell_a', 'zero_cell_c', 'ratio_0_over_0'],
    };
  }
  if (c === 0) {
    // p2 = 0 且 p1 > 0：RR 无上界
    return {
      estimate: null,
      estimate_label: 'Infinity',
      status: 'infinite',
      ci95: null,
      log_estimate: null,
      log_se: null,
      flags: ['zero_cell_c', 'rr_infinite'],
    };
  }
  // a === 0 且 c > 0：RR 合法地等于 0，但对数 CI 未定义
  return {
    estimate: 0,
    estimate_label: null,
    status: 'zero',
    ci95: null,
    log_estimate: null,
    log_se: null,
    flags: ['zero_cell_a', 'log_ci_undefined'],
  };
}

/** OR = (a·d)/(b·c)，带对数 CI；分母为 0 时显式 Infinity/undefined。 */
function oddsRatioEffect(a, b, c, d) {
  const num = a * d;
  const den = b * c;
  const zeroFlags = [];
  if (a === 0) zeroFlags.push('zero_cell_a');
  if (b === 0) zeroFlags.push('zero_cell_b');
  if (c === 0) zeroFlags.push('zero_cell_c');
  if (d === 0) zeroFlags.push('zero_cell_d');

  if (num > 0 && den > 0) {
    const estimate = num / den;
    const logEstimate = Math.log(estimate);
    const logSe = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    const flags = [];
    if (logSe === 0) flags.push('zero_log_se');
    return {
      estimate,
      estimate_label: null,
      status: 'ok',
      ci95: [Math.exp(logEstimate - Z_975 * logSe), Math.exp(logEstimate + Z_975 * logSe)],
      log_estimate: logEstimate,
      log_se: logSe,
      flags,
    };
  }
  if (den === 0 && num > 0) {
    return {
      estimate: null,
      estimate_label: 'Infinity',
      status: 'infinite',
      ci95: null,
      log_estimate: null,
      log_se: null,
      flags: [...zeroFlags, 'or_infinite'],
    };
  }
  if (den > 0 && num === 0) {
    return {
      estimate: 0,
      estimate_label: null,
      status: 'zero',
      ci95: null,
      log_estimate: null,
      log_se: null,
      flags: [...zeroFlags, 'or_zero', 'log_ci_undefined'],
    };
  }
  return {
    estimate: null,
    estimate_label: 'undefined',
    status: 'undefined',
    ci95: null,
    log_estimate: null,
    log_se: null,
    flags: [...zeroFlags, 'ratio_0_over_0'],
  };
}

/** RD = p1−p2，Wald CI（不裁剪；越界时打 flag）。 */
function riskDifferenceEffect(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const p1 = a / n1;
  const p2 = c / n2;
  const estimate = p1 - p2;
  const variance = (p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2;
  const se = Math.sqrt(variance);
  const ci95 = [estimate - Z_975 * se, estimate + Z_975 * se];
  const flags = [];
  if (se === 0) flags.push('zero_variance');
  if (ci95[0] < -1 || ci95[1] > 1) flags.push('wald_ci_outside_bounds');
  return { estimate, status: 'ok', se, ci95, flags };
}

/** 单研究完整结果。 */
export function analyzeStudy(input) {
  const a = input.a;
  const b = input.b;
  const c = input.c;
  const d = input.d;
  const n1 = a + b;
  const n2 = c + d;
  const N = n1 + n2;
  const p1 = a / n1;
  const p2 = c / n2;

  const flags = [];
  if (a === 0) flags.push('zero_cell_a');
  if (b === 0) flags.push('zero_cell_b');
  if (c === 0) flags.push('zero_cell_c');
  if (d === 0) flags.push('zero_cell_d');
  if (Math.min(a, b, c, d) < 5) flags.push('sparse_cells_lt5');
  if (N < 20) flags.push('small_total_n_lt20');

  return {
    study: input.study,
    counts: { a, b, c, d, n_control: n2, n_exposed: n1, n_total: N },
    risks: {
      control: p2,
      exposed: p1,
      wilson_ci95: {
        control: wilsonInterval(n2, c),
        exposed: wilsonInterval(n1, a),
      },
    },
    rr: riskRatioEffect(a, b, c, d),
    or: oddsRatioEffect(a, b, c, d),
    rd: riskDifferenceEffect(a, b, c, d),
    fisher: fisherExact2x2(a, b, c, d),
    flags,
  };
}

/* ====================================================================== *
 * 3. 多研究合并（固定效应 MH + Cochran Q / I²）
 * ====================================================================== */

/** MH 合并 OR 与 RBG 对数方差。 */
export function mhOddsRatio(studies) {
  const flags = [];
  let sumR = 0;
  let sumS = 0;
  let sumPR = 0;
  let sumPSQR = 0;
  let sumQS = 0;
  for (const s of studies) {
    const N = s.a + s.b + s.c + s.d;
    const P = (s.a + s.d) / N;
    const Q = (s.b + s.c) / N;
    const R = (s.a * s.d) / N;
    const S = (s.b * s.c) / N;
    sumR += R;
    sumS += S;
    sumPR += P * R;
    sumPSQR += P * S + Q * R;
    sumQS += Q * S;
    if (s.b === 0 || s.c === 0) flags.push(`zero_cell_study:${s.study}`);
  }
  const base = { method: 'mantel_haenszel_robins_breslow_greenland' };
  if (sumR > 0 && sumS > 0) {
    const estimate = sumR / sumS;
    const logEstimate = Math.log(estimate);
    let variance = 0;
    variance += sumPR / (2 * sumR * sumR);
    variance += sumPSQR / (2 * sumR * sumS);
    variance += sumQS / (2 * sumS * sumS);
    if (!(variance > 0)) flags.push('non_positive_log_variance');
    const logSe = variance > 0 ? Math.sqrt(variance) : null;
    const ci95 = logSe === null ? null
      : [Math.exp(logEstimate - Z_975 * logSe), Math.exp(logEstimate + Z_975 * logSe)];
    return {
      ...base,
      estimate,
      estimate_label: null,
      status: 'ok',
      ci95,
      log_estimate: logEstimate,
      log_se: logSe,
      log_variance: variance,
      flags,
    };
  }
  if (sumR > 0 && sumS === 0) {
    return {
      ...base,
      estimate: null,
      estimate_label: 'Infinity',
      status: 'infinite',
      ci95: null,
      log_estimate: null,
      log_se: null,
      log_variance: null,
      flags: [...flags, 'mh_or_denominator_zero'],
    };
  }
  if (sumR === 0 && sumS > 0) {
    return {
      ...base,
      estimate: 0,
      estimate_label: null,
      status: 'zero',
      ci95: null,
      log_estimate: null,
      log_se: null,
      log_variance: null,
      flags: [...flags, 'mh_or_numerator_zero', 'log_ci_undefined'],
    };
  }
  return {
    ...base,
    estimate: null,
    estimate_label: 'undefined',
    status: 'undefined',
    ci95: null,
    log_estimate: null,
    log_se: null,
    log_variance: null,
    flags: [...flags, 'mh_or_undefined_0_over_0'],
  };
}

/** MH 合并 RR 与 Greenland–Robins 对数方差。 */
export function mhRiskRatio(studies) {
  const flags = [];
  let sumR = 0;
  let sumS = 0;
  let sumTerm = 0;
  for (const s of studies) {
    const n1 = s.a + s.b;
    const n2 = s.c + s.d;
    const N = n1 + n2;
    const R = (s.a * n2) / N;
    const S = (s.c * n1) / N;
    sumR += R;
    sumS += S;
    sumTerm += (n1 * n2 * (s.a + s.c) - s.a * s.c * N) / (N * N);
    if (s.c === 0) flags.push(`zero_control_events_study:${s.study}`);
  }
  const base = { method: 'mantel_haenszel_greenland_robins' };
  if (sumR > 0 && sumS > 0) {
    const estimate = sumR / sumS;
    const logEstimate = Math.log(estimate);
    const variance = sumTerm / (sumR * sumS);
    if (!(variance > 0)) flags.push('non_positive_log_variance');
    const logSe = variance > 0 ? Math.sqrt(variance) : null;
    const ci95 = logSe === null ? null
      : [Math.exp(logEstimate - Z_975 * logSe), Math.exp(logEstimate + Z_975 * logSe)];
    return {
      ...base,
      estimate,
      estimate_label: null,
      status: 'ok',
      ci95,
      log_estimate: logEstimate,
      log_se: logSe,
      log_variance: variance,
      flags,
    };
  }
  if (sumR > 0 && sumS === 0) {
    return {
      ...base,
      estimate: null,
      estimate_label: 'Infinity',
      status: 'infinite',
      ci95: null,
      log_estimate: null,
      log_se: null,
      log_variance: null,
      flags: [...flags, 'mh_rr_denominator_zero'],
    };
  }
  if (sumR === 0 && sumS > 0) {
    return {
      ...base,
      estimate: 0,
      estimate_label: null,
      status: 'zero',
      ci95: null,
      log_estimate: null,
      log_se: null,
      log_variance: null,
      flags: [...flags, 'mh_rr_numerator_zero', 'log_ci_undefined'],
    };
  }
  return {
    ...base,
    estimate: null,
    estimate_label: 'undefined',
    status: 'undefined',
    ci95: null,
    log_estimate: null,
    log_se: null,
    log_variance: null,
    flags: [...flags, 'mh_rr_undefined_0_over_0'],
  };
}

/**
 * Cochran Q 与 I²（按 campaign 规定：以 ln OR_MH 为中心）。
 * 零单元格研究的 ln OR 未定义 → 排除，并在 excluded 中记录原因。
 */
export function heterogeneity(studies, mhOr) {
  const method = 'cochran_q_centered_on_mh_log_or';
  const excluded = [];
  const usable = [];
  for (const s of studies) {
    if (s.a === 0 || s.b === 0 || s.c === 0 || s.d === 0) {
      excluded.push({ study: s.study, reason: 'zero_cell_log_or_undefined' });
    } else {
      usable.push(s);
    }
  }
  const estimates = usable.map((s) => {
    const logOr = Math.log((s.a * s.d) / (s.b * s.c));
    const weight = 1 / (1 / s.a + 1 / s.b + 1 / s.c + 1 / s.d);
    return { study: s.study, log_or: logOr, weight_inverse_variance: weight };
  });

  if (!mhOr || mhOr.status !== 'ok' || typeof mhOr.estimate !== 'number') {
    return {
      method,
      status: 'undefined',
      q: null,
      df: null,
      i_squared: null,
      i_squared_definition: 'max(0,(Q-df)/Q)',
      estimates,
      excluded,
      flags: ['mh_or_not_finite'],
    };
  }
  if (usable.length === 0) {
    return {
      method,
      status: 'undefined',
      q: null,
      df: null,
      i_squared: null,
      i_squared_definition: 'max(0,(Q-df)/Q)',
      estimates,
      excluded,
      flags: ['no_estimable_study'],
    };
  }
  const logMh = Math.log(mhOr.estimate);
  let q = 0;
  for (const e of estimates) q += e.weight_inverse_variance * (e.log_or - logMh) ** 2;
  const df = usable.length - 1;
  if (df === 0) {
    return {
      method,
      status: 'undefined',
      q,
      df,
      i_squared: null,
      i_squared_definition: 'max(0,(Q-df)/Q)',
      estimates,
      excluded,
      flags: ['insufficient_studies_for_i_squared'],
    };
  }
  const iSquared = q === 0 ? 0 : Math.max(0, (q - df) / q);
  return {
    method,
    status: 'ok',
    q,
    df,
    i_squared: iSquared,
    i_squared_definition: 'max(0,(Q-df)/Q)',
    estimates,
    excluded,
    flags: [],
  };
}

function poolStudies(studies) {
  const mhOr = mhOddsRatio(studies);
  const mhRr = mhRiskRatio(studies);
  return {
    k: studies.length,
    mh_or: mhOr,
    mh_rr: mhRr,
    heterogeneity_or: heterogeneity(studies, mhOr),
  };
}

/* ====================================================================== *
 * 4. 输入校验与总入口
 * ====================================================================== */

const CELL_KEYS = ['a', 'b', 'c', 'd'];

/** 校验单条研究记录，返回规范化的 {study,a,b,c,d}；违规抛错（CLI 会转成退出码 2）。 */
export function validateStudyRecord(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`studies[${index}] must be an object`);
  }
  if (typeof raw.study !== 'string' || raw.study.trim().length === 0) {
    throw new Error(`studies[${index}].study must be a non-empty string`);
  }
  const cells = {};
  for (const key of CELL_KEYS) {
    const value = raw[key];
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`studies[${index}].${key} must be a non-negative integer (got ${JSON.stringify(value)})`);
    }
    cells[key] = value;
  }
  if (cells.a + cells.b <= 0) throw new Error(`studies[${index}]: a+b must be > 0 (exposed group is empty)`);
  if (cells.c + cells.d <= 0) throw new Error(`studies[${index}]: c+d must be > 0 (control group is empty)`);
  return { study: raw.study, a: cells.a, b: cells.b, c: cells.c, d: cells.d };
}

/** 多研究总入口：输入原始记录数组，返回确定性结果对象。 */
export function computeResult(rawStudies) {
  if (!Array.isArray(rawStudies)) throw new Error('input must be a JSON array of study records');
  if (rawStudies.length === 0) throw new Error('input must contain at least one study');
  const studies = rawStudies.map((raw, i) => validateStudyRecord(raw, i));

  const globalFlags = [];
  const seen = new Set();
  for (const s of studies) {
    if (seen.has(s.study)) globalFlags.push(`duplicate_study_name:${s.study}`);
    seen.add(s.study);
  }

  const studyResults = studies.map((s) => analyzeStudy(s));
  const pooled = poolStudies(studies);

  return {
    schema: RESULT_SCHEMA,
    tool_id: TOOL_ID,
    tool_version: TOOL_VERSION,
    numeric_format: 'ieee754-shortest-round-trip (ECMA-262 Number::toString; no rounding truncation)',
    z_975: Z_975,
    input: { studies },
    results: { studies: studyResults, pooled },
    flags: globalFlags,
  };
}

/* ====================================================================== *
 * 5. 自检（已知答案 + 不变量）
 * ====================================================================== */

function approx(actual, expected, tolerance) {
  return typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function fmt(x) {
  return typeof x === 'number' ? String(x) : JSON.stringify(x);
}

function check(checks, label, pass, detail) {
  checks.push({ label, pass: !!pass, detail });
}

/** 自检用例定义。每个用例返回 checks[]，全部 pass 才算该用例 PASS。 */
function selftestCases() {
  const cases = [];

  /* ------------------------------------------------------------------ *
   * Case 1 — Fisher 精确检验双侧 p 的已知答案
   * ----------------------------------------------------------------
   * 表 [3,1;1,3]：n1=4, n2=4, m1=4(事件列), m2=4, N=8。
   * 固定边际下 X（暴露组事件数）取值范围 0..4，
   *   P(X=x) = C(4,x)·C(4,4−x)/C(8,4) = C(4,x)²/70
   *   x : 0    1    2    3    4
   *   P : 1/70 16/70 36/70 16/70 1/70
   * 观测 x=3，P=16/70。双侧「小概率之和」= P(0)+P(1)+P(3)+P(4)
   *   = 1+16+16+1 = 34 → p_two = 34/70 = 0.4857142857142857…
   * 单侧：p_less = P(X≤3) = (1+16+36+16)/70 = 69/70；
   *       p_greater = P(X≥3) = (16+1)/70 = 17/70。
   * ------------------------------------------------------------------ */
  cases.push({
    known_answer: true,
    name: 'Fisher exact two-sided p for [3,1;1,3] equals 34/70',
    derivation:
      'P(x)=C(4,x)^2/C(8,4)=C(4,x)^2/70; observed x=3 -> 16/70; ' +
      'two-sided = sum of terms <= 16/70 = (1+16+16+1)/70 = 34/70; ' +
      'p_less = 69/70; p_greater = 17/70.',
    run() {
      const checks = [];
      const t = fisherExact2x2(3, 1, 1, 3);
      check(checks, 'p_two_sided = 34/70', approx(t.p_two_sided, 34 / 70, 1e-12), `actual ${fmt(t.p_two_sided)}`);
      check(checks, 'exact path uses BigInt fractions', t.method === 'hypergeometric-exact-bigint', `method ${t.method}`);
      check(checks, 'exact numerator/denominator = 34/70',
        !!t.exact && t.exact.numerator === '34' && t.exact.denominator === '70',
        `actual ${t.exact ? t.exact.numerator + '/' + t.exact.denominator : 'null'}`);
      check(checks, 'p_less = 69/70', approx(t.p_less, 69 / 70, 1e-12), `actual ${fmt(t.p_less)}`);
      check(checks, 'p_greater = 17/70', approx(t.p_greater, 17 / 70, 1e-12), `actual ${fmt(t.p_greater)}`);
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 2 — Wilson 95% CI，n=100，k=50
   * ----------------------------------------------------------------
   * z = 1.959963984540054，z² = 3.841458820694124
   * center = (0.5 + z²/(2·100)) / (1 + z²/100) = 0.5（对称性）
   * half   = z·sqrt(0.5·0.5/100 + z²/(4·100²)) / (1 + z²/100)
   *        = 1.95996398454·sqrt(0.0025 + 0.00009603647)/1.03841458821
   *        = 0.0961684694…
   * CI = [0.4038315306, 0.5961684694]，即教科书常写的 (0.4038, 0.5962)。
   * ------------------------------------------------------------------ */
  cases.push({
    known_answer: true,
    name: 'Wilson 95% CI for 50/100 = [0.40383, 0.59617]',
    derivation:
      'z^2=3.84145882069; center=(0.5+z^2/200)/(1+z^2/100)=0.5; ' +
      'half=z*sqrt(0.0025+z^2/40000)/(1+z^2/100)=0.0961684694; ' +
      'CI=[0.4038315306,0.5961684694].',
    run() {
      const checks = [];
      const ci = wilsonInterval(100, 50);
      check(checks, 'lower = 0.4038315306', Math.abs(ci[0] - 0.4038315306) <= 1e-8, `actual ${fmt(ci[0])}`);
      check(checks, 'upper = 0.5961684694', Math.abs(ci[1] - 0.5961684694) <= 1e-8, `actual ${fmt(ci[1])}`);
      check(checks, 'interval is symmetric about 0.5', Math.abs(ci[0] + ci[1] - 1) <= 1e-15, `sum ${fmt(ci[0] + ci[1])}`);
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 3 — a=10,b=90,c=5,d=95 的 RR / OR / RD 已知答案
   * ----------------------------------------------------------------
   * p1=10/100=0.1, p2=5/100=0.05
   *   RR = 0.1/0.05 = 2
   *   OR = (10·95)/(90·5) = 950/450 = 19/9 = 2.111111111111111…
   *   RD = 0.1 − 0.05 = 0.05
   *   RD Wald se = sqrt(0.1·0.9/100 + 0.05·0.95/100)
   *               = sqrt(0.0009 + 0.000475) = sqrt(0.001375) = 0.0370809924…
   *   RD CI = 0.05 ± 1.95996398454·0.0370809924
   *         = [−0.0226774097, 0.1226774097]
   * ------------------------------------------------------------------ */
  cases.push({
    known_answer: true,
    name: 'a=10,b=90,c=5,d=95 -> RR=2, OR=19/9, RD=0.05',
    derivation:
      'p1=0.1,p2=0.05; RR=2; OR=950/450=19/9; RD=0.05; ' +
      'RD se=sqrt(0.001375)=0.0370809924; CI=[-0.0226774097,0.1226774097].',
    run() {
      const checks = [];
      const s = analyzeStudy({ study: 'known-3', a: 10, b: 90, c: 5, d: 95 });
      check(checks, 'RR = 2', approx(s.rr.estimate, 2, 1e-12), `actual ${fmt(s.rr.estimate)}`);
      check(checks, 'OR = 19/9 = 2.111111111111111', approx(s.or.estimate, 19 / 9, 1e-12), `actual ${fmt(s.or.estimate)}`);
      check(checks, 'RD = 0.05', approx(s.rd.estimate, 0.05, 1e-15), `actual ${fmt(s.rd.estimate)}`);
      check(checks, 'RD se = 0.0370809924', approx(s.rd.se, 0.0370809924, 1e-9), `actual ${fmt(s.rd.se)}`);
      check(checks, 'RD Wald CI lower = -0.0226774097', approx(s.rd.ci95[0], -0.0226774097, 1e-9), `actual ${fmt(s.rd.ci95[0])}`);
      check(checks, 'RD Wald CI upper = 0.1226774097', approx(s.rd.ci95[1], 0.1226774097, 1e-9), `actual ${fmt(s.rd.ci95[1])}`);
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 4 — 零单元格的已知行为（b=0 / c=0 / a=0）
   * ----------------------------------------------------------------
   * (4a) a=10,b=0,c=5,d=95：n1=10,p1=1；n2=100,p2=0.05
   *      OR 分母 b·c=0，分子 a·d=950>0 → OR = Infinity（estimate=null,label="Infinity"）
   *      RR = 1/0.05 = 20（b=0 不影响 RR 的分母 c·n2，请勿把它也写成 Infinity）
   *      绝不允许把 OR 静默写成 0。
   * (4b) a=10,b=90,c=0,d=95：p2=0 → RR = Infinity；OR 分母 b·c=0 → Infinity；
   *      RD = 0.1 仍有限。
   * (4c) a=0,b=10,c=1,d=9：RR 分子 p1=0 → RR = 0（status="zero"，flag zero_cell_a；
   *      对数 CI 未定义），这是合法零而不是无穷。
   * (4d) [5,0;0,5] 的 Fisher 精确双侧 p：n1=n2=5，m1=5，N=10，
   *      P(x)=C(5,x)·C(5,5−x)/C(10,5)=C(5,x)²/252，观测 x=5 → 1/252；
   *      双侧 = (1+1)/252 = 2/252 = 1/126 = 0.007936507936…；
   *      同时 b=c=0 → OR 为 Infinity。
   * ------------------------------------------------------------------ */
  cases.push({
    known_answer: true,
    name: 'zero-cell flags: b=0 / c=0 / a=0 never silently become 0',
    derivation:
      'b=0 -> OR denominator b*c=0 while a*d>0 -> Infinity; RR stays finite (p2>0). ' +
      'c=0 -> RR and OR Infinity. a=0 -> RR=0/OR=0 legitimately (flag zero_cell_a). ' +
      'Fisher [5,0;0,5]: two-sided = (1+1)/252 = 1/126.',
    run() {
      const checks = [];
      const sb = analyzeStudy({ study: 'zero-b', a: 10, b: 0, c: 5, d: 95 });
      check(checks, 'b=0: OR status=infinite', sb.or.status === 'infinite', `status ${sb.or.status}`);
      check(checks, 'b=0: OR estimate=null (not 0)', sb.or.estimate === null, `estimate ${fmt(sb.or.estimate)}`);
      check(checks, 'b=0: OR label=Infinity', sb.or.estimate_label === 'Infinity', `label ${fmt(sb.or.estimate_label)}`);
      check(checks, 'b=0: OR flags contain zero_cell_b', sb.or.flags.includes('zero_cell_b'), `flags ${JSON.stringify(sb.or.flags)}`);
      check(checks, 'b=0: RR stays finite = 20', sb.rr.status === 'ok' && approx(sb.rr.estimate, 20, 1e-9), `status ${sb.rr.status} estimate ${fmt(sb.rr.estimate)}`);
      check(checks, 'b=0: study flags contain zero_cell_b', sb.flags.includes('zero_cell_b'), `flags ${JSON.stringify(sb.flags)}`);

      const sc = analyzeStudy({ study: 'zero-c', a: 10, b: 90, c: 0, d: 95 });
      check(checks, 'c=0: RR status=infinite', sc.rr.status === 'infinite', `status ${sc.rr.status}`);
      check(checks, 'c=0: RR label=Infinity and estimate=null', sc.rr.estimate_label === 'Infinity' && sc.rr.estimate === null, `estimate ${fmt(sc.rr.estimate)}`);
      check(checks, 'c=0: OR status=infinite', sc.or.status === 'infinite', `status ${sc.or.status}`);
      check(checks, 'c=0: RD still finite = 0.1', approx(sc.rd.estimate, 0.1, 1e-15), `actual ${fmt(sc.rd.estimate)}`);

      const sa = analyzeStudy({ study: 'zero-a', a: 0, b: 10, c: 1, d: 9 });
      check(checks, 'a=0: RR status=zero with estimate 0', sa.rr.status === 'zero' && sa.rr.estimate === 0, `status ${sa.rr.status} estimate ${fmt(sa.rr.estimate)}`);
      check(checks, 'a=0: RR flags contain zero_cell_a and log_ci_undefined',
        sa.rr.flags.includes('zero_cell_a') && sa.rr.flags.includes('log_ci_undefined'), `flags ${JSON.stringify(sa.rr.flags)}`);
      check(checks, 'a=0: OR status=zero with estimate 0', sa.or.status === 'zero' && sa.or.estimate === 0, `status ${sa.or.status}`);

      const sbc = analyzeStudy({ study: 'zero-bc', a: 5, b: 0, c: 0, d: 5 });
      check(checks, 'b=c=0: Fisher p = 1/126', approx(sbc.fisher.p_two_sided, 1 / 126, 1e-12), `actual ${fmt(sbc.fisher.p_two_sided)}`);
      check(checks, 'b=c=0: Fisher exact fraction = 2/252',
        !!sbc.fisher.exact && sbc.fisher.exact.numerator === '2' && sbc.fisher.exact.denominator === '252',
        `actual ${sbc.fisher.exact ? sbc.fisher.exact.numerator + '/' + sbc.fisher.exact.denominator : 'null'}`);
      check(checks, 'b=c=0: OR is Infinity (not 0)', sbc.or.status === 'infinite' && sbc.or.estimate === null, `status ${sbc.or.status}`);
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 5 — 两研究 MH OR + Cochran Q / I² 的手算对照
   * ----------------------------------------------------------------
   * 构造（两研究都是 n1=n2=100，N=200）：
   *   A: a=10,b=90,c=20,d=80  (OR=800/1800=4/9,  lnOR=−0.8109302162)
   *   B: a=80,b=20,c=50,d=50  (OR=4000/1000=4,   lnOR= 1.3862943611)
   *
   * MH OR：R_i=a_i d_i/N_i，S_i=b_i c_i/N_i
   *   R_A=800/200=4,   R_B=4000/200=20  → ΣR=24
   *   S_A=1800/200=9,  S_B=1000/200=5   → ΣS=14
   *   OR_MH = 24/14 = 12/7 = 1.714285714285714…（= Σad/Σbc = 4800/2800）
   *   权重 w_i = 1/(1/a+1/b+1/c+1/d)：
   *     w_A = 1/(1/10+1/90+1/20+1/80) = 1/(1/9+1/16) = 144/25 = 5.76
   *     w_B = 1/(1/80+1/20+1/50+1/50) = 1/(0.1025) = 400/41 = 9.7560975610
   *   ln OR_MH = ln(12/7) = 0.5389965007
   *   d_A = lnOR_A − lnORMH = −1.3499267169 → w_A·d_A² = 10.4964603329
   *   d_B = lnOR_B − lnORMH =  0.8472978604 → w_B·d_B² =  7.0040357485
   *   Q = 17.5004960814，df = k−1 = 1
   *   I² = max(0,(Q−df)/Q) = 16.5004960814/17.5004960814 = 0.9428587627
   *
   * MH RR 同一构造：R_i=a_i n2_i/N_i，S_i=c_i n1_i/N_i
   *   ΣR = 10·100/200 + 80·100/200 = 5 + 40 = 45
   *   ΣS = 20·100/200 + 50·100/200 = 10 + 25 = 35
   *   RR_MH = 45/35 = 9/7 = 1.2857142857142858
   *   方差项 Σ(n1 n2 (a+c) − a c N)/N²：
   *     A: (100·100·30 − 10·20·200)/200² = 260000/40000 = 6.5
   *     B: (100·100·130 − 80·50·200)/40000 = 500000/40000 = 12.5
   *   Var(ln RR_MH) = 19/(45·35) = 19/1575 = 0.012063492063…
   *
   * RBG 方差（OR）手算：P=(a+d)/N，Q=(b+c)/N
   *   ΣP·R = 0.45·4 + 0.65·20 = 14.8
   *   Σ(P·S+Q·R) = (0.45·9+0.55·4)+(0.65·5+0.35·20) = 4.05+2.2+3.25+7 = 16.5
   *   ΣQ·S = 0.55·9 + 0.35·5 = 4.95+1.75 = 6.7
   *   Var = 14.8/(2·24²) + 16.5/(2·24·14) + 6.7/(2·14²)
   *       = 14.8/1152 + 16.5/672 + 6.7/392 = 0.0544926304
   *
   * 不变量：单研究（k=1）时 MH OR 应等于该研究的 OR，其 RBG 对数方差应等于
   *   1/a+1/b+1/c+1/d（k=1 时公式代数退化）。
   * ------------------------------------------------------------------ */
  cases.push({
    known_answer: true,
    name: 'two-study MH OR=12/7, MH RR=9/7, Q=17.500496, I²=0.9428588 (hand derivation)',
    derivation:
      'A: 10/90/20/80, B: 80/20/50/50, both N=200; sumR=24, sumS=14 -> OR_MH=12/7; ' +
      'sumR_rr=45, sumS_rr=35 -> RR_MH=9/7; wA=144/25, wB=400/41; ' +
      'lnORMH=ln(12/7); Q=wA*dA^2+wB*dB^2=17.5004960814; I2=(Q-1)/Q=0.9428587627.',
    run() {
      const checks = [];
      const studies = [
        { study: 'A', a: 10, b: 90, c: 20, d: 80 },
        { study: 'B', a: 80, b: 20, c: 50, d: 50 },
      ];
      const res = computeResult(studies);
      const or = res.results.pooled.mh_or;
      const rr = res.results.pooled.mh_rr;
      const het = res.results.pooled.heterogeneity_or;

      check(checks, 'MH OR = 12/7', or.status === 'ok' && approx(or.estimate, 12 / 7, 1e-15), `actual ${fmt(or.estimate)}`);
      check(checks, 'MH OR log variance = 0.0544926304', approx(or.log_variance, 0.0544926304, 1e-9), `actual ${fmt(or.log_variance)}`);
      check(checks, 'MH RR = 9/7', rr.status === 'ok' && approx(rr.estimate, 9 / 7, 1e-15), `actual ${fmt(rr.estimate)}`);
      check(checks, 'MH RR log variance = 19/1575', approx(rr.log_variance, 19 / 1575, 1e-12), `actual ${fmt(rr.log_variance)}`);
      check(checks, 'Cochran Q = 17.5004960814', approx(het.q, 17.5004960814, 1e-6), `actual ${fmt(het.q)}`);
      check(checks, 'df = k-1 = 1', het.df === 1, `actual ${fmt(het.df)}`);
      check(checks, 'I² = 0.9428587627', approx(het.i_squared, 0.9428587627, 1e-6), `actual ${fmt(het.i_squared)}`);
      check(checks, 'I² identity (Q-1)/Q holds', Math.abs(het.i_squared - (het.q - 1) / het.q) <= 1e-15, `actual ${fmt(het.i_squared)}`);
      check(checks, 'Q weights wA=144/25, wB=400/41',
        het.estimates.length === 2 &&
        approx(het.estimates[0].weight_inverse_variance, 144 / 25, 1e-15) &&
        approx(het.estimates[1].weight_inverse_variance, 400 / 41, 1e-15),
        `actual ${JSON.stringify(het.estimates.map((e) => e.weight_inverse_variance))}`);

      // 不变量：k=1 时 MH OR 退化为单研究 OR，RBG 方差退化为 1/a+1/b+1/c+1/d
      const one = computeResult([{ study: 'single', a: 10, b: 90, c: 5, d: 95 }]);
      const mh1 = one.results.pooled.mh_or;
      check(checks, 'k=1: MH OR equals single-study OR (19/9)', approx(mh1.estimate, 19 / 9, 1e-12), `actual ${fmt(mh1.estimate)}`);
      check(checks, 'k=1: RBG variance equals sum of reciprocal cells',
        approx(mh1.log_variance, 1 / 10 + 1 / 90 + 1 / 5 + 1 / 95, 1e-12), `actual ${fmt(mh1.log_variance)}`);
      check(checks, 'k=1: I² undefined with insufficient-studies flag',
        one.results.pooled.heterogeneity_or.i_squared === null &&
        one.results.pooled.heterogeneity_or.flags.includes('insufficient_studies_for_i_squared'),
        `status ${one.results.pooled.heterogeneity_or.status}`);
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 6 — 零事件 Wilson CI 的代数已知答案（k=0, n=100）
   * ----------------------------------------------------------------
   * p=0 时 center = half = (z²/(2n))/(1+z²/n) = z²/(2n+z²)
   *   → CI = [0, 2·center] = [0, z²/(n+z²)]
   *   z² = 3.841458820694124
   *   upper = 3.841458820694124/(100+3.841458820694124) = 0.0369934982…
   * ------------------------------------------------------------------ */
  cases.push({
    known_answer: true,
    name: 'Wilson CI for 0/100 = [0, z²/(n+z²)] = [0, 0.0369934982]',
    derivation:
      'p=0 -> center=half=z^2/(2n+z^2) -> CI=[0, z^2/(n+z^2)]; ' +
      'z^2=3.841458820694124 -> upper=3.841458820694124/103.841458820694124=0.0369934982.',
    run() {
      const checks = [];
      const ci = wilsonInterval(100, 0);
      check(checks, 'lower bound equals 0', ci[0] === 0, `actual ${fmt(ci[0])}`);
      check(checks, 'upper = 0.0369934982', approx(ci[1], 0.0369934982, 1e-9), `actual ${fmt(ci[1])}`);
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 7 — 输入校验（结构性不变量）
   * 非负整数、a+b>0、c+d>0、必须是对象数组。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'input validation rejects malformed counts',
    derivation:
      'validateStudyRecord: cells must be non-negative integers; a+b>0; c+d>0; ' +
      'computeResult: input must be a non-empty array.',
    run() {
      const checks = [];
      const rejects = (label, fn) => {
        let threw = false;
        try { fn(); } catch { threw = true; }
        check(checks, label, threw, threw ? 'threw as expected' : 'did NOT throw');
      };
      rejects('negative cell rejected', () => validateStudyRecord({ study: 'x', a: -1, b: 2, c: 1, d: 2 }, 0));
      rejects('non-integer cell rejected', () => validateStudyRecord({ study: 'x', a: 1.5, b: 2, c: 1, d: 2 }, 0));
      rejects('empty exposed group (a+b=0) rejected', () => validateStudyRecord({ study: 'x', a: 0, b: 0, c: 1, d: 2 }, 0));
      rejects('empty control group (c+d=0) rejected', () => validateStudyRecord({ study: 'x', a: 1, b: 2, c: 0, d: 0 }, 0));
      rejects('missing study name rejected', () => validateStudyRecord({ a: 1, b: 2, c: 1, d: 2 }, 0));
      rejects('non-array input rejected', () => computeResult({ studies: [] }));
      rejects('empty array rejected', () => computeResult([]));
      return checks;
    },
  });

  /* ------------------------------------------------------------------ *
   * Case 8 — 两条 Fisher 路径（BigInt 精确分式 vs log-factorial 归一化）一致性
   * 不变量：同一张表，两条实现必须给出相同的 p（相对差 ~1e-15）。
   * 这条用例用来证明 N > 4000 时启用的归一化递推路径没有引入偏差。
   * ------------------------------------------------------------------ */
  cases.push({
    name: 'exact BigInt and log-factorial Fisher paths agree on the same tables',
    derivation:
      'For the same 2x2 table, exact BigInt fractional enumeration and normalized ' +
      'log-factorial recurrence must return identical p_two/p_less/p_greater.',
    run() {
      const checks = [];
      const tables = [
        [3, 1, 1, 3],
        [10, 90, 5, 95],
        [5, 0, 0, 5],
        [1, 1, 1, 1],
        [20, 80, 10, 90],
      ];
      for (const [a, b, c, d] of tables) {
        const exact = fisherExact2x2(a, b, c, d);
        const logPath = fisherExact2x2(a, b, c, d, { forceLogPath: true });
        const same = exact.method === 'hypergeometric-exact-bigint' &&
          logPath.method === 'hypergeometric-exact-loggammaln' &&
          approx(exact.p_two_sided, logPath.p_two_sided, 1e-12) &&
          approx(exact.p_less, logPath.p_less, 1e-12) &&
          approx(exact.p_greater, logPath.p_greater, 1e-12);
        check(checks, `paths agree for [${a},${b};${c},${d}]`, same,
          `exact=${fmt(exact.p_two_sided)} log=${fmt(logPath.p_two_sided)}`);
      }
      return checks;
    },
  });

  return cases;
}

/** 运行自检；返回 { ok, lines }，不直接退出（CLI 负责退出码）。 */
export function runSelftest() {
  const cases = selftestCases();
  const lines = [`${TOOL_ID} selftest v${TOOL_VERSION}`, ''];
  let totalChecks = 0;
  let passedChecks = 0;
  let failedCases = 0;
  let anyCrash = false;
  let knownAnswerCases = 0;
  let knownAnswerPassed = 0;
  cases.forEach((c, index) => {
    let checks = [];
    let crashed = null;
    try {
      checks = c.run();
    } catch (err) {
      crashed = err;
      anyCrash = true;
    }
    const casePass = !crashed && checks.every((x) => x.pass);
    if (!casePass) failedCases++;
    if (c.known_answer === true) {
      knownAnswerCases++;
      if (casePass) knownAnswerPassed++;
    }
    lines.push(`[Case ${index + 1}] ${c.name}`);
    lines.push(`  derivation: ${c.derivation}`);
    if (crashed) {
      lines.push(`  FAIL  case crashed: ${crashed && crashed.message}`);
    } else {
      for (const x of checks) {
        totalChecks++;
        if (x.pass) passedChecks++;
        lines.push(`  ${x.pass ? 'PASS' : 'FAIL'}  ${x.label}${x.detail ? ' — ' + x.detail : ''}`);
      }
    }
    lines.push(`  => case ${casePass ? 'PASS' : 'FAIL'}`);
    lines.push('');
  });
  lines.push(`Summary: cases ${cases.length - failedCases}/${cases.length} PASS; ` +
    `checks ${passedChecks}/${totalChecks} PASS; known-answer cases ${knownAnswerPassed}/${knownAnswerCases} PASS.`);
  if (failedCases > 0) lines.push('RESULT: FAIL');
  else lines.push('RESULT: PASS');
  return { ok: failedCases === 0 && !anyCrash, lines };
}

// 说明：runSelftest 的 anyCrash 覆盖用例抛错的情况；用例内的断言失败只影响 failedCases。

/* ====================================================================== *
 * 6. CLI
 * ====================================================================== */

const USAGE = [
  'TOOL-0001 — 2x2 effect sizes + heterogeneity local recomputation (zero dependency)',
  '',
  'Usage:',
  '  node tools/sandbox/tool-0001.mjs --selftest',
  '  node tools/sandbox/tool-0001.mjs --studies <studies.json> [--out <result.json>]',
  '',
  'studies.json: [{"study":"...","a":10,"b":90,"c":5,"d":95}, ...]',
  '  a=exposed events, b=exposed non-events, c=control events, d=control non-events',
  '  all cells must be non-negative integers; a+b>0; c+d>0.',
  '',
  'Exit codes: 0 ok / self-test pass; 1 self-test fail; 2 usage or validation error.',
].join('\n');

function parseArgs(argv) {
  const out = { mode: null, studiesPath: null, outPath: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--selftest') out.mode = 'selftest';
    else if (arg === '--studies') {
      if (i + 1 >= argv.length) throw new Error('--studies requires a file path');
      out.mode = 'studies';
      out.studiesPath = argv[++i];
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('--out requires a file path');
      out.outPath = argv[++i];
    } else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`TOOL-0001 error: ${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(USAGE + '\n');
    return 0;
  }
  if (args.mode === 'selftest') {
    const { ok, lines } = runSelftest();
    process.stdout.write(lines.join('\n') + '\n');
    return ok ? 0 : 1;
  }
  if (args.mode === 'studies') {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(args.studiesPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      process.stderr.write(`TOOL-0001 error: cannot read/parse studies file: ${err.message}\n`);
      return 2;
    }
    let result;
    try {
      result = computeResult(raw);
    } catch (err) {
      process.stderr.write(`TOOL-0001 validation error: ${err.message}\n`);
      return 2;
    }
    const text = canonicalJson(result) + '\n';
    if (args.outPath) {
      try {
        fs.writeFileSync(args.outPath, text, 'utf8');
      } catch (err) {
        process.stderr.write(`TOOL-0001 error: cannot write output file: ${err.message}\n`);
        return 2;
      }
    }
    process.stdout.write(text);
    return 0;
  }
  process.stderr.write(`TOOL-0001 error: no mode given (use --selftest or --studies)\n\n${USAGE}\n`);
  return 2;
}

const modulePath = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isMain = invokedPath.length > 0 &&
  (process.platform === 'win32'
    ? invokedPath.toLowerCase() === modulePath.toLowerCase()
    : invokedPath === modulePath);

if (isMain) {
  process.exitCode = main(process.argv.slice(2));
}
