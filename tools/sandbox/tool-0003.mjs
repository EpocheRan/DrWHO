#!/usr/bin/env node
/**
 * TOOL-0003 · 聚合序列派生重算与稳健性工具
 * ------------------------------------------------
 * 用途：把 DrWHO P3 campaign 里的聚合标量派生（竞争比、增速、隐含缺口、
 * Little 存量、全付拍卖耗散、个体期望值、秩相关、编制化指数与权重扰动、
 * 阈值审计）做成零依赖、确定性、可复算的实现。
 *
 * 约束（工具卡 validity_domain 的前置条件）：
 *  - Node >= 18，ESM，零第三方依赖，无网络访问。
 *  - 同输入在同一 Node/V8 构建下逐字节确定；跨引擎不保证逐位一致
 *    （Math.log/exp/sqrt/cos 等超越函数由引擎实现）。
 *  - 只做“输入数字 → 输出数字”的纯计算；不读取任何研究数据、不做因果识别、
 *    不判断口径可比性。口径/单位/定义漂移必须由上游逐条核对。
 *
 * 编制化指数（A7 / C7 的 identity）：
 *   num = wB*B + wP*P + wK*K + wT*T
 *   den = wG*G + wV*V + wC*C + wOffset
 *   index = num / den        （den = 0 → null，绝不静默造出 Infinity）
 *   默认权重 = {B:3, P:2.5, K:2.5, T:2, V:1.5, C:2, G:3, offset:0.5}
 *   权重扰动 = Dirichlet(alphaScale * baseWeights)，键序固定为
 *   [B,P,K,T,G,V,C,offset]（键序决定 PRNG 消耗顺序，复算必须保持同一实现）。
 *
 * 已知失效域（known failure modes，Calibrator 可逐条校验）：
 *  - 单位不一致：所有输入必须同单位；本工具不做单位换算。
 *  - 定义漂移 / 分母切换：ratio/growth 只认调用者给的数；74→114 与 98→97
 *    的差别不在本工具，而在输入口径。
 *  - 小 n 秩相关：n<2 返回 null；n 很小时 τ 的分辨率与 CI 都不稳定。
 *  - 并列：Spearman 用平均秩；Kendall 用 τ-a（并列既不计同序也不计反序，
 *    但占分母 n(n-1)/2），与 τ-b 不可混用。
 *  - Dirichlet 先验选择：alphaScale 是建模选择，不是数据；扰动结果只描述
 *    “给定先验下排序的稳定性”，不能反过来当作权重的后验。
 *  - 期望值模型的外部选项未观测：expectedValue 只是 p*prize-cost 的算术，
 *    不含机会成本、风险偏好、非货币稳定性。
 *  - 权重公式不可识别：默认权重无出处；compileIndex 只复算给定公式。
 *  - 确定性 PRNG 的跨引擎差异：mulberry32 用 Math.imul（跨引擎确定），但
 *    Gamma 抽样依赖 Math.log/exp/cos，跨引擎可能末位不同；跨环境复算应比对
 *    数值而非字节哈希。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL_ID = 'TOOL-0003';
export const VERSION = '0.1.0';
export const SCHEMA_RESULT = 'drwho.tool0003.result.v1';

export const DEFAULT_WEIGHTS = Object.freeze({
  B: 3, P: 2.5, K: 2.5, T: 2, V: 1.5, C: 2, G: 3, offset: 0.5,
});

/** Dirichlet 向量与权重对象的固定键序（复算时必须一致）。 */
export const WEIGHT_ORDER = Object.freeze(['B', 'P', 'K', 'T', 'G', 'V', 'C', 'offset']);

/** A7 正文阈值：>1 升值，0.5~1 稳定，<0.5 压缩。 */
export const TEXT_THRESHOLDS = Object.freeze({ up: 1, down: 0.5 });
/** A7 代码阈值：1.5/0.9/0.45 的中间判据（>=1.5 升值，<=0.9 压缩）。 */
export const CODE_THRESHOLDS = Object.freeze({ up: 1.5, down: 0.9 });

export const DEFAULT_SEED = 20261122;

/* ============================================================
 * 校验与基础工具
 * ============================================================ */

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number (got ${describe(value)})`);
  }
  return value;
}

function describe(value) {
  if (typeof value === 'string') return `string ${JSON.stringify(value)}`;
  if (value === null) return 'null';
  if (Array.isArray(value)) return `array(length=${value.length})`;
  return `${typeof value} ${String(value)}`;
}

function assertNumericArray(value, name, minLength = 2) {
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array (got ${describe(value)})`);
  if (value.length < minLength) {
    throw new RangeError(`${name} must have at least ${minLength} elements (got ${value.length})`);
  }
  for (let i = 0; i < value.length; i++) assertFiniteNumber(value[i], `${name}[${i}]`);
  return value;
}

function normalizeSeed(seed) {
  assertFiniteNumber(seed, 'seed');
  if (!Number.isInteger(seed)) throw new TypeError('seed must be an integer');
  return seed >>> 0; // 负数按 32 位无符号回绕，文档化行为
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function rowId(row, i) {
  if (row.id !== undefined && row.id !== null) return String(row.id);
  if (row.name !== undefined && row.name !== null) return String(row.name);
  return `row-${i}`;
}

function mergeWeights(weights) {
  const merged = { ...DEFAULT_WEIGHTS };
  if (weights === undefined || weights === null) return merged;
  if (typeof weights !== 'object' || Array.isArray(weights)) {
    throw new TypeError('weights must be a plain object');
  }
  for (const key of Object.keys(weights)) {
    if (!WEIGHT_ORDER.includes(key)) throw new TypeError(`weights: unknown key "${key}"`);
    assertFiniteNumber(weights[key], `weights.${key}`);
    merged[key] = weights[key];
  }
  return merged;
}

/* ============================================================
 * 标量派生
 * ============================================================ */

/** ratio(a,b) = a/b；b=0 → null（不返回 Infinity）。 */
export function ratio(a, b) {
  assertFiniteNumber(a, 'ratio a');
  assertFiniteNumber(b, 'ratio b');
  return b === 0 ? null : a / b;
}

/** growth(prev,next) = next/prev - 1；prev=0 → null。 */
export function growth(prev, next) {
  assertFiniteNumber(prev, 'growth prev');
  assertFiniteNumber(next, 'growth next');
  return prev === 0 ? null : next / prev - 1;
}

/**
 * impliedGap(total, channels)：
 *   absorbed = Σ channels；gap = total − absorbed；gapShare = gap/total（total=0 → null）。
 * 用于 C9（FIG4 隐含未安置率）：输入必须同单位（如“万人”）。
 */
export function impliedGap(total, channels) {
  assertFiniteNumber(total, 'impliedGap total');
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new TypeError('impliedGap channels must be a non-empty array');
  }
  let absorbed = 0;
  for (let i = 0; i < channels.length; i++) {
    assertFiniteNumber(channels[i], `impliedGap channels[${i}]`);
    absorbed += channels[i];
  }
  const gap = total - absorbed;
  return { total, absorbed, gap, gapShare: total === 0 ? null : gap / total };
}

/** Little 定律存量：L = λ·W（arrivals × meanWait）。 */
export function littleQueueStock(arrivals, meanWait) {
  assertFiniteNumber(arrivals, 'littleQueueStock arrivals');
  assertFiniteNumber(meanWait, 'littleQueueStock meanWait');
  return arrivals * meanWait;
}

/** 全付拍卖耗散：D = N·e（人数 × 人均付出）。 */
export function allPayDissipation(n, perCapitaEffort) {
  assertFiniteNumber(n, 'allPayDissipation n');
  assertFiniteNumber(perCapitaEffort, 'allPayDissipation perCapitaEffort');
  return n * perCapitaEffort;
}

/** 个体期望值：EV = p·prize − cost。 */
export function expectedValue(p, prize, cost) {
  assertFiniteNumber(p, 'expectedValue p');
  assertFiniteNumber(prize, 'expectedValue prize');
  assertFiniteNumber(cost, 'expectedValue cost');
  return p * prize - cost;
}

/** EV=0 的临界成功率：p* = cost/prize；prize=0 → null。 */
export function breakevenProbability(cost, prize) {
  assertFiniteNumber(cost, 'breakevenProbability cost');
  assertFiniteNumber(prize, 'breakevenProbability prize');
  return prize === 0 ? null : cost / prize;
}

/* ============================================================
 * 秩相关
 * ============================================================ */

/** 平均秩（并列取平均），升序，1 基。 */
function averageRanks(values) {
  const n = values.length;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (i, j) => values[i] - values[j] || i - j,
  );
  const ranks = new Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && values[order[j + 1]] === values[order[i]]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k]] = rank;
    i = j + 1;
  }
  return ranks;
}

function pearson(xs, ys) {
  const n = xs.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null; // 常数序列的相关无定义
  const r = sxy / Math.sqrt(sxx * syy);
  return r > 1 ? 1 : r < -1 ? -1 : r;
}

/** Spearman 秩相关：平均秩处理并列；n<2 或常数序列 → null。 */
export function spearman(xs, ys) {
  assertNumericArray(xs, 'spearman xs');
  assertNumericArray(ys, 'spearman ys');
  if (xs.length !== ys.length) {
    throw new RangeError(`spearman needs equal-length arrays (got ${xs.length} vs ${ys.length})`);
  }
  return pearson(averageRanks(xs), averageRanks(ys));
}

/**
 * Kendall τ-a：τ = (C − D) / (n(n−1)/2)。
 * 并列（x 或 y 相等）的配对既不计同序也不计反序，但占分母——即 τ-a，不是 τ-b。
 */
export function kendallTau(xs, ys) {
  assertNumericArray(xs, 'kendallTau xs');
  assertNumericArray(ys, 'kendallTau ys');
  if (xs.length !== ys.length) {
    throw new RangeError(`kendallTau needs equal-length arrays (got ${xs.length} vs ${ys.length})`);
  }
  const n = xs.length;
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = xs[i] - xs[j];
      const dy = ys[i] - ys[j];
      if (dx === 0 || dy === 0) continue;
      if ((dx > 0) === (dy > 0)) concordant++;
      else discordant++;
    }
  }
  return (concordant - discordant) / (n * (n - 1) / 2);
}

/* ============================================================
 * 确定性 PRNG 与 Dirichlet
 * ============================================================ */

/**
 * mulberry32(seed)：32 位确定性 PRNG，返回 () => [0,1) 的函数。
 * 只用 Math.imul / 位运算，跨引擎可复现；seed 按 32 位无符号解释。
 */
export function mulberry32(seed) {
  let a = normalizeSeed(seed);
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box–Muller 标准正态（每次消耗 2 个 uniform，不缓存状态）。 */
function nextGaussian(rng) {
  const u1 = 1 - rng(); // 避免 log(0)
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Marsaglia–Tsang Gamma(shape=alpha, scale=1) 抽样。 */
function gammaSample(rng, alpha) {
  if (alpha < 1) {
    const u = 1 - rng(); // (0,1]
    return gammaSample(rng, alpha + 1) * Math.pow(u, 1 / alpha);
  }
  const d = alpha - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x;
    let v;
    do {
      x = nextGaussian(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u <= 0) continue;
    if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

function validateAlphas(alphas) {
  if (!Array.isArray(alphas) || alphas.length === 0) {
    throw new TypeError('dirichlet alphas must be a non-empty array');
  }
  for (let i = 0; i < alphas.length; i++) {
    assertFiniteNumber(alphas[i], `dirichlet alphas[${i}]`);
    if (!(alphas[i] > 0)) throw new RangeError(`dirichlet alphas[${i}] must be > 0`);
  }
  return alphas;
}

function dirichletFrom(rng, alphas) {
  const gammas = alphas.map((alpha) => gammaSample(rng, alpha));
  let total = 0;
  for (const g of gammas) total += g;
  return gammas.map((g) => g / total);
}

/**
 * dirichlet(seed, alphas)：确定性归一化 Gamma 抽样，返回和为 1 的正向量。
 * 同一 seed + alphas → 同一序列（同一引擎）。alphas 全 > 0。
 */
export function dirichlet(seed, alphas) {
  validateAlphas(alphas);
  return dirichletFrom(mulberry32(seed), alphas);
}

/* ============================================================
 * 编制化指数（A7）与权重扰动（C7）
 * ============================================================ */

function rowValue(row, key) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    throw new TypeError(`row must be an object (got ${describe(row)})`);
  }
  const raw = row[key];
  if (raw === undefined) return 0;
  return assertFiniteNumber(raw, `row.${key}`);
}

/** 假定权重已合并；热路径内部使用。 */
function compileIndexMerged(row, w) {
  const G = rowValue(row, 'G');
  const V = rowValue(row, 'V');
  const B = rowValue(row, 'B');
  const P = rowValue(row, 'P');
  const C = rowValue(row, 'C');
  const K = rowValue(row, 'K');
  const T = rowValue(row, 'T');
  const num = w.B * B + w.P * P + w.K * K + w.T * T;
  const den = w.G * G + w.V * V + w.C * C + w.offset;
  return { num, den, index: den === 0 ? null : num / den };
}

/**
 * compileIndex(row, weights)：
 *   num = wB*B + wP*P + wK*K + wT*T
 *   den = wG*G + wV*V + wC*C + wOffset
 *   → {num, den, index}；den=0 → index=null。
 * row 形如 {G,V,B,P,C,K,T}，缺省键按 0；weights 缺省键取 DEFAULT_WEIGHTS。
 */
export function compileIndex(row, weights) {
  return compileIndexMerged(row, mergeWeights(weights));
}

function normalizeThresholds(raw, fallback, name) {
  if (raw === undefined || raw === null) return { ...fallback };
  let up;
  let down;
  if (Array.isArray(raw)) {
    if (raw.length < 2) throw new RangeError(`${name} must provide [up, down]`);
    [up, down] = raw;
  } else if (typeof raw === 'object') {
    up = raw.up;
    down = raw.down;
  } else {
    throw new TypeError(`${name} must be {up, down} or [up, down]`);
  }
  assertFiniteNumber(up, `${name}.up`);
  assertFiniteNumber(down, `${name}.down`);
  if (!(up > down)) throw new RangeError(`${name}.up must be > ${name}.down`);
  return { up, down };
}

function classifyIndex(index, thresholds) {
  if (index === null || index === undefined) return 'undefined';
  if (index > thresholds.up) return 'up';
  if (index < thresholds.down) return 'down';
  return 'stable';
}

function emptyCategories() {
  return { up: 0, stable: 0, down: 0, undefined: 0 };
}

/**
 * thresholdAudit(rows, thresholdsA, thresholdsB)：
 *   对每行用默认权重算 index，再按两套阈值分类。
 *   A 默认 = 正文阈值 {up:1, down:0.5}；B 默认 = 代码阈值 {up:1.5, down:0.9}。
 *   countA / countB 分别 = 判为“升值”(index > up) 的行数；
 *   disagreementCount = 分类不一致的行数。
 *   额外返回逐行明细（按 id 排序，便于复算与置换不变）。
 */
export function thresholdAudit(rows, thresholdsA, thresholdsB) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new TypeError('thresholdAudit rows must be a non-empty array');
  }
  const A = normalizeThresholds(thresholdsA, TEXT_THRESHOLDS, 'thresholdsA');
  const B = normalizeThresholds(thresholdsB, CODE_THRESHOLDS, 'thresholdsB');
  const items = rows.map((row, i) => {
    const id = rowId(row, i);
    const { index } = compileIndex(row);
    return {
      id,
      index,
      categoryA: classifyIndex(index, A),
      categoryB: classifyIndex(index, B),
      disagree: classifyIndex(index, A) !== classifyIndex(index, B),
    };
  }).sort((a, b) => compareStrings(a.id, b.id));
  const categoriesA = emptyCategories();
  const categoriesB = emptyCategories();
  for (const item of items) {
    categoriesA[item.categoryA]++;
    categoriesB[item.categoryB]++;
  }
  return {
    countA: categoriesA.up,
    countB: categoriesB.up,
    disagreementCount: items.filter((item) => item.disagree).length,
    categoriesA,
    categoriesB,
    thresholdsA: A,
    thresholdsB: B,
    rows: items,
  };
}

function nearestRank(sortedAsc, q) {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.floor(q * (sortedAsc.length - 1))));
  return sortedAsc[idx];
}

function normalizeFocusPairs(focusPairs, positionById) {
  if (!Array.isArray(focusPairs)) throw new TypeError('weightPerturbation focusPairs must be an array');
  return focusPairs.map((pair, i) => {
    let a;
    let b;
    if (Array.isArray(pair)) {
      [a, b] = pair;
    } else if (pair && typeof pair === 'object') {
      a = pair.a;
      b = pair.b;
    } else {
      throw new TypeError(`weightPerturbation focusPairs[${i}] must be [a,b] or {a,b}`);
    }
    if (!positionById.has(String(a)) || !positionById.has(String(b))) {
      throw new RangeError(`weightPerturbation focusPairs[${i}] names an unknown row id`);
    }
    return { a: String(a), b: String(b), i: positionById.get(String(a)), j: positionById.get(String(b)) };
  });
}

/**
 * weightPerturbation({rows, baseWeights, draws, alphaScale, seed, topK, focusPairs})：
 *   对 wB..wOffset 做 Dirichlet(alphaScale * baseWeights)，重算 index 与排名。
 *   返回：
 *     tauMean/tauP05/tauP50/tauMin/tauMax —— 每次抽样排名 vs 基准排名的 Kendall τ-a 分布；
 *     topStability —— 基准 topK 集合在每次抽样中的平均留存率；
 *     pairFlipRate —— 平均“行对相对顺序翻转”比例；pairFlipDrawRate —— 至少一对翻转的抽样占比；
 *     perRow —— 每行基准 index/排名、进入 topK 的比例、平均绝对排名位移、排名 5%/95% 分位；
 *     focusPairs —— 指定行对的翻转率（C7 用：基层公务员 vs 临床医生）。
 *   并列打破：按 id 字典序（要求 id 唯一）；这样输出对 rows 的置换逐字节不变。
 */
export function weightPerturbation(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('weightPerturbation expects a single options object');
  }
  const {
    rows,
    baseWeights,
    draws = 10000,
    alphaScale = 1,
    seed = DEFAULT_SEED,
    topK = 10,
    focusPairs = [],
  } = options;

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new TypeError('weightPerturbation: rows must be a non-empty array');
  }
  const base = mergeWeights(baseWeights);
  for (const key of WEIGHT_ORDER) {
    if (!(base[key] > 0)) {
      throw new RangeError(`weightPerturbation: weight "${key}" must be > 0 for the Dirichlet prior`);
    }
  }
  if (!Number.isInteger(draws) || draws < 1 || draws > 1_000_000) {
    throw new RangeError('weightPerturbation: draws must be an integer in [1, 1000000]');
  }
  assertFiniteNumber(alphaScale, 'weightPerturbation alphaScale');
  if (!(alphaScale > 0)) throw new RangeError('weightPerturbation: alphaScale must be > 0');
  if (!Number.isInteger(topK) || topK < 1) {
    throw new RangeError('weightPerturbation: topK must be a positive integer');
  }

  const seen = new Set();
  const entries = rows.map((row, i) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new TypeError(`weightPerturbation: rows[${i}] must be an object`);
    }
    const id = rowId(row, i);
    if (seen.has(id)) {
      throw new TypeError(`weightPerturbation: duplicate row id "${id}" (ids must be unique)`);
    }
    seen.add(id);
    return { id, row, index: compileIndexMerged(row, base).index };
  });

  const active = entries.filter((e) => e.index !== null).sort((a, b) => compareStrings(a.id, b.id));
  const excluded = entries.filter((e) => e.index === null).map((e) => e.id).sort(compareStrings);
  if (active.length < 2) {
    throw new RangeError('weightPerturbation: at least 2 rows with a finite index are required');
  }

  const n = active.length;
  const k = Math.min(topK, n);
  const baseIndices = active.map((e) => e.index);
  const baseOrder = Array.from({ length: n }, (_, i) => i).sort(
    (i, j) => baseIndices[j] - baseIndices[i] || compareStrings(active[i].id, active[j].id),
  );
  const baseRank = new Array(n);
  for (let pos = 0; pos < n; pos++) baseRank[baseOrder[pos]] = pos + 1;
  const baseTopKSet = new Set(baseOrder.slice(0, k).map((i) => active[i].id));

  const pairI = [];
  const pairJ = [];
  const pairSign = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      pairI.push(i);
      pairJ.push(j);
      pairSign.push(Math.sign(baseIndices[j] - baseIndices[i]));
    }
  }
  const numPairs = n * (n - 1) / 2;

  const positionById = new Map(active.map((e, i) => [e.id, i]));
  const focusNorm = normalizeFocusPairs(focusPairs, positionById);
  const focusFlips = new Array(focusNorm.length).fill(0);

  const rng = mulberry32(seed);
  const alphas = WEIGHT_ORDER.map((key) => alphaScale * base[key]);
  const taus = new Array(draws);
  const ranksByDraw = new Array(draws);
  const rankSum = new Float64Array(n);
  const absShiftSum = new Float64Array(n);
  const topHits = new Float64Array(n);
  let totalFlips = 0;
  let drawWithFlip = 0;

  for (let d = 0; d < draws; d++) {
    const y = dirichletFrom(rng, alphas);
    const w = { B: y[0], P: y[1], K: y[2], T: y[3], G: y[4], V: y[5], C: y[6], offset: y[7] };
    const drawIndices = new Array(n);
    for (let i = 0; i < n; i++) drawIndices[i] = compileIndexMerged(active[i].row, w).index;
    taus[d] = kendallTau(baseIndices, drawIndices);

    const order = Array.from({ length: n }, (_, i) => i).sort(
      (i, j) => drawIndices[j] - drawIndices[i] || compareStrings(active[i].id, active[j].id),
    );
    const ranks = new Int32Array(n);
    for (let pos = 0; pos < n; pos++) ranks[order[pos]] = pos + 1;

    let flippedThisDraw = false;
    for (let p = 0; p < pairI.length; p++) {
      const signBase = pairSign[p];
      if (signBase === 0) continue;
      const signDraw = Math.sign(drawIndices[pairJ[p]] - drawIndices[pairI[p]]);
      if (signDraw !== 0 && signDraw !== signBase) {
        totalFlips++;
        flippedThisDraw = true;
      }
    }
    if (flippedThisDraw) drawWithFlip++;

    for (let pos = 0; pos < n; pos++) {
      const i = order[pos];
      topHits[i] += pos < k ? 1 : 0;
      rankSum[i] += ranks[i];
      absShiftSum[i] += Math.abs(ranks[i] - baseRank[i]);
    }
    ranksByDraw[d] = ranks;

    for (let f = 0; f < focusNorm.length; f++) {
      const { i, j } = focusNorm[f];
      const signBase = Math.sign(baseIndices[j] - baseIndices[i]);
      if (signBase === 0) continue;
      const signDraw = Math.sign(drawIndices[j] - drawIndices[i]);
      if (signDraw !== 0 && signDraw !== signBase) focusFlips[f]++;
    }
  }

  const tausSorted = [...taus].sort((a, b) => a - b);
  const tauMean = taus.reduce((s, v) => s + v, 0) / draws;
  let baseTopHitSum = 0;
  for (const pos of baseOrder.slice(0, k)) baseTopHitSum += topHits[pos];

  const perRow = active.map((entry, i) => {
    const ranks = new Array(draws);
    for (let d = 0; d < draws; d++) ranks[d] = ranksByDraw[d][i];
    ranks.sort((a, b) => a - b);
    return {
      id: entry.id,
      baseIndex: entry.index,
      baseRank: baseRank[i],
      topKRate: topHits[i] / draws,
      meanRank: rankSum[i] / draws,
      meanAbsRankShift: absShiftSum[i] / draws,
      rankP05: nearestRank(ranks, 0.05),
      rankP95: nearestRank(ranks, 0.95),
    };
  });

  return {
    rows: n,
    excluded,
    draws,
    seed: normalizeSeed(seed),
    alphaScale,
    topK: k,
    tauMean,
    tauP05: nearestRank(tausSorted, 0.05),
    tauP50: nearestRank(tausSorted, 0.5),
    tauMin: tausSorted[0],
    tauMax: tausSorted[draws - 1],
    topStability: baseTopHitSum / (draws * k),
    pairFlipRate: numPairs === 0 ? null : totalFlips / (draws * numPairs),
    pairFlipDrawRate: drawWithFlip / draws,
    baseTopK: baseOrder.slice(0, k).map((i) => active[i].id),
    baseTopKSet: [...baseTopKSet].sort(compareStrings),
    perRow,
    focusPairs: focusNorm.map((pair, idx) => ({ a: pair.a, b: pair.b, flipRate: focusFlips[idx] / draws })),
  };
}

/* ============================================================
 * 序列化
 * ============================================================ */

/** 规范化 JSON：键递归排序、非有限数 → null、−0 → 0；用于逐字节确定的输出。 */
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return JSON.stringify(value === 0 ? 0 : value);
  }
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return 'null';
}

/* ============================================================
 * CLI
 * ============================================================ */

const USAGE = `TOOL-0003 · 聚合序列派生重算与稳健性工具 (${VERSION})

用法:
  node tools/sandbox/tool-0003.mjs --selftest
  node tools/sandbox/tool-0003.mjs --in <input.json> [--out <result.json>]
  node tools/sandbox/tool-0003.mjs            # 打印本说明

输入 JSON: [{ "op": "<name>", "args": [...] }, ...]
  也接受单个 { "op", "args" } 或 { "items": [...] }。
args 传数组按位置调用；weightPerturbation / thresholdAudit / compileIndex /
dirichlet / mulberry32 也接受单个对象（如 {"rows":..., "draws":...}）。

可用 op:
  ratio(a,b)                      growth(prev,next)
  impliedGap(total, channels)     littleQueueStock(arrivals, meanWait)
  allPayDissipation(n, effort)    expectedValue(p, prize, cost)
  breakevenProbability(cost, prize)
  spearman(xs, ys)                kendallTau(xs, ys)
  mulberry32(seed, count)         dirichlet(seed, alphas)
  compileIndex(row, weights)      thresholdAudit(rows, thresholdsA?, thresholdsB?)
  weightPerturbation({rows, baseWeights?, draws?, alphaScale?, seed?, topK?, focusPairs?})

输出（--out）: schema=${SCHEMA_RESULT}，键递归排序、非有限数写 null；
stdout 与文件内容逐字节相同（--out 时 stdout 只打印一行摘要）。
退出码: 0 = 全部 op 成功；1 = 有 op 失败或自检失败；2 = 用法错误。`;

function opCall(op, args) {
  const a = Array.isArray(args) ? args : args === undefined ? [] : [args];
  switch (op) {
    case 'ratio':
      return ratio(a[0], a[1]);
    case 'growth':
      return growth(a[0], a[1]);
    case 'impliedGap':
      return impliedGap(a[0], a[1]);
    case 'littleQueueStock':
      return littleQueueStock(a[0], a[1]);
    case 'allPayDissipation':
      return allPayDissipation(a[0], a[1]);
    case 'expectedValue':
      return expectedValue(a[0], a[1], a[2]);
    case 'breakevenProbability':
      return breakevenProbability(a[0], a[1]);
    case 'spearman':
      return spearman(a[0], a[1]);
    case 'kendallTau':
      return kendallTau(a[0], a[1]);
    case 'mulberry32': {
      let seed;
      let count;
      if (a.length === 1 && a[0] && typeof a[0] === 'object' && !Array.isArray(a[0])) {
        seed = a[0].seed;
        count = a[0].count;
      } else {
        [seed, count] = a;
      }
      const n = count === undefined ? 5 : count;
      if (!Number.isInteger(n) || n < 1 || n > 100000) {
        throw new RangeError('mulberry32 op: count must be an integer in [1, 100000]');
      }
      const rng = mulberry32(seed);
      return Array.from({ length: n }, () => rng());
    }
    case 'dirichlet': {
      let seed;
      let alphas;
      if (a.length === 1 && a[0] && typeof a[0] === 'object' && !Array.isArray(a[0])) {
        seed = a[0].seed;
        alphas = a[0].alphas;
      } else {
        [seed, alphas] = a;
      }
      return dirichlet(seed, alphas);
    }
    case 'compileIndex': {
      if (a.length === 1 && a[0] && typeof a[0] === 'object' && !Array.isArray(a[0]) && 'row' in a[0]) {
        return compileIndex(a[0].row, a[0].weights);
      }
      return compileIndex(a[0], a[1]);
    }
    case 'thresholdAudit': {
      if (a.length === 1 && a[0] && typeof a[0] === 'object' && !Array.isArray(a[0]) && 'rows' in a[0]) {
        return thresholdAudit(a[0].rows, a[0].thresholdsA, a[0].thresholdsB);
      }
      return thresholdAudit(a[0], a[1], a[2]);
    }
    case 'weightPerturbation': {
      const options = a.length === 1 && a[0] && typeof a[0] === 'object' ? a[0] : undefined;
      if (!options) throw new TypeError('weightPerturbation op expects a single options object');
      return weightPerturbation(options);
    }
    default:
      throw new Error(`unknown op "${op}"`);
  }
}

function readJsonInput(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text);
}

function normalizeInputItems(doc) {
  if (Array.isArray(doc)) return doc;
  if (doc && typeof doc === 'object') {
    if (Array.isArray(doc.items)) return doc.items;
    if (Array.isArray(doc.ops)) return doc.ops;
    if (typeof doc.op === 'string') return [doc];
  }
  throw new TypeError('input JSON must be an array of {op,args}, a single {op,args}, or {items:[...]}');
}

/** 自检：已知答案 + 蜕变 + 确定性。返回退出码。 */
function runSelftest() {
  const groups = { known: { pass: 0, total: 0 }, metamorphic: { pass: 0, total: 0 }, determinism: { pass: 0, total: 0 } };
  const failures = [];

  function fmt(value) {
    if (value === null) return 'null';
    if (typeof value === 'number') return Number.isFinite(value) ? value.toPrecision(15) : String(value);
    if (typeof value === 'string') return JSON.stringify(value);
    return canonicalJson(value);
  }

  function record(group, id, label, pass, detail) {
    groups[group].total++;
    if (pass) groups[group].pass++;
    else failures.push(`${id} ${label}`);
    console.log(`${pass ? 'PASS' : 'FAIL'}  [${group}] ${id}  ${label}${detail ? `  ${detail}` : ''}`);
  }

  function near(group, id, label, actual, expected, tol = 1e-12) {
    const pass = typeof actual === 'number' && Number.isFinite(actual)
      && Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected));
    record(group, id, label, pass, `actual=${fmt(actual)} expected=${fmt(expected)}`);
  }

  function exact(group, id, label, actual, expected) {
    const pass = Object.is(actual, expected);
    record(group, id, label, pass, `actual=${fmt(actual)} expected=${fmt(expected)}`);
  }

  function equalJson(group, id, label, actual, expected) {
    const a = canonicalJson(actual);
    const b = canonicalJson(expected);
    record(group, id, label, a === b, a === b ? '' : `actual=${a} expected=${b}`);
  }

  function ok(group, id, label, condition, detail) {
    record(group, id, label, condition === true, detail);
  }

  console.log(`TOOL-0003 selftest · ${VERSION}`);
  console.log('known-answer：手算已知答案（含口径与单位标注）');
  console.log('------------------------------------------------------------');

  /* ---- 已知答案 ---- */
  // K01–K04：brief §4 C1/N1–N4 的官方序列派生（单位：万人；比值无量纲）
  near('known', 'K01', 'ratio(345, 3.57) = 2027 官方竞争比 96.638...', ratio(345, 3.57), 96.63865546218487);
  near('known', 'K02', 'ratio(3.57, 345) = 0.010347...', ratio(3.57, 345), 0.010347826086956521);
  near('known', 'K03', 'growth(87051, 41518) = 41518/87051−1 = −0.523061...（土地出让金 2021→2025）',
    growth(87051, 41518), -0.5230611940127052);
  near('known', 'K04', 'ratio(87051,41518)−1 = +1.096705...（字面表达式的真实值；−0.5227 是把顺序写反的近似，见 C-0008 备注）',
    ratio(87051, 41518) - 1, 1.096705043595549);
  near('known', 'K05', 'ratio(97,1)/ratio(98,1) = 97/98 = 0.989795...', ratio(97, 1) / ratio(98, 1), 0.9897959183673469);
  near('known', 'K06', 'ratio(371.8, 3.81) = 2026 官方竞争比 97.585...', ratio(371.8, 3.81), 97.58530183727034);
  near('known', 'K07', 'growth(371.8, 345) = 过审 −7.2%', growth(371.8, 345), -0.07208176438945668);
  near('known', 'K08', 'growth(3.81, 3.57) = 招录 −6.3%', growth(3.81, 3.57), -0.06299212598425208);

  // K09：C9 FIG4 隐含缺口（单位：万人）
  const gap = impliedGap(1276, [105, 80, 50, 30]);
  near('known', 'K09a', 'impliedGap(1276,[105,80,50,30]).absorbed = 265', gap.absorbed, 265);
  near('known', 'K09b', 'impliedGap(...).gap = 1011', gap.gap, 1011);
  near('known', 'K09c', 'impliedGap(...).gapShare = 1011/1276 = 0.792319...', gap.gapShare, 0.792319749216301);

  // K10–K15：C5/C6 的算术
  near('known', 'K10', 'littleQueueStock(345, 2) = 690（万人·年）', littleQueueStock(345, 2), 690);
  near('known', 'K11', 'allPayDissipation(3450000, 9000) = 3.105e10 元', allPayDissipation(3450000, 9000), 31050000000);
  near('known', 'K12', 'expectedValue(0.25, 1000, 100) = 150', expectedValue(0.25, 1000, 100), 150);
  near('known', 'K13', 'expectedValue(3.57/345, 900000, 18000) = −8686.956...',
    expectedValue(3.57 / 345, 900000, 18000), -8686.956521739132);
  near('known', 'K14', 'breakevenProbability(18000, 900000) = 0.02', breakevenProbability(18000, 900000), 0.02);
  near('known', 'K15', 'breakevenProbability(1000, 9000) = 1/9', breakevenProbability(1000, 9000), 0.1111111111111111);

  // K16–K17：Kendall τ-a 手算（5 元素、含并列）
  //   xs=[1,2,3,4,5], ys=[2,1,4,3,5]：10 对中 C=8、D=2 → τ=0.6
  near('known', 'K16', 'kendallTau([1..5],[2,1,4,3,5]) = (8−2)/10 = 0.6',
    kendallTau([1, 2, 3, 4, 5], [2, 1, 4, 3, 5]), 0.6);
  //   xs=[1,2,2,3,4], ys=[1,2,3,4,5]：C=9、D=0，1 对 x 并列 → τ-a=9/10=0.9
  near('known', 'K17', 'kendallTau([1,2,2,3,4],[1,2,3,4,5]) = 9/10 = 0.9（τ-a，并列占分母）',
    kendallTau([1, 2, 2, 3, 4], [1, 2, 3, 4, 5]), 0.9);

  // K18–K19：Spearman 手算
  //   同 K16 数据：Σdxdy=8、Σdx²=10、Σdy²=10 → r=0.8
  near('known', 'K18', 'spearman([1..5],[2,1,4,3,5]) = 8/10 = 0.8',
    spearman([1, 2, 3, 4, 5], [2, 1, 4, 3, 5]), 0.8);
  //   xs=[1,2,2,3], ys=[1,2,3,4]：rx=[1,2.5,2.5,4]，r=4.5/√22.5=0.948683...
  near('known', 'K19', 'spearman([1,2,2,3],[1,2,3,4]) = 4.5/√22.5 = 0.948683...（平均秩）',
    spearman([1, 2, 2, 3], [1, 2, 3, 4]), 0.9486832980505138);

  // K20–K22：compileIndex 与边界语义
  //   row{G:1,V:1,B:2,P:2,C:1,K:1,T:1}：num=6+5+2.5+2=15.5，den=3+1.5+2+0.5=7 → 2.214285...
  near('known', 'K20', 'compileIndex default = 15.5/7 = 2.214285...',
    compileIndex({ G: 1, V: 1, B: 2, P: 2, C: 1, K: 1, T: 1 }).index, 2.2142857142857144);
  //   G=V=C=0：num=3+2.5+2.5+2=10，den=0.5 → 20（消零常数不是模型项，A7 备注）
  near('known', 'K21', 'compileIndex(G=V=C=0) = 10/0.5 = 20（缺口由 offset 兜底）',
    compileIndex({ G: 0, V: 0, B: 1, P: 1, C: 0, K: 1, T: 1 }).index, 20);
  ok('known', 'K22', '边界语义：ratio(5,0)=null、ratio(0,5)=0、growth(0,5)=null、growth(5,0)=−1',
    ratio(5, 0) === null && ratio(0, 5) === 0 && growth(0, 5) === null && growth(5, 0) === -1);

  console.log('------------------------------------------------------------');
  console.log('metamorphic：蜕变关系（同比例缩放 / 行置换 / 严格单调变换）');

  /* ---- 蜕变测试 ---- */
  const rows = syntheticRows();
  const weightsOf = (scale) => Object.fromEntries(WEIGHT_ORDER.map((key) => [key, scale * DEFAULT_WEIGHTS[key]]));
  const rankIds = (items) => [...items].sort(
    (a, b) => b.index - a.index || compareStrings(a.id, b.id),
  ).map((item) => item.id);
  const idxOf = (table) => table.map((row) => compileIndex(row).index);

  // M1：整个权重向量同比例缩放 → index 不变、排名不变。
  const baseIdx = rows.map((row) => ({ id: row.id, index: compileIndex(row).index }));
  for (const scale of [1.7, 0.4]) {
    const scaledRows = rows.map((row) => compileIndex(row, weightsOf(scale)));
    const sameOrder = canonicalJson(rankIds(baseIdx)) === canonicalJson(
      rankIds(scaledRows.map((res, i) => ({ id: rows[i].id, index: res.index }))),
    );
    const sameIndex = scaledRows.every((res, i) => Math.abs(res.index - baseIdx[i].index) <= 1e-12);
    ok('metamorphic', `M1 scale=${scale}`,
      '同比例缩放整个权重向量：index 不变、排名不变（只缩放子集不保序，不作蜕变关系）',
      sameOrder && sameIndex);
  }

  // M2：行置换 → 逐行 index 不变、排名不变；weightPerturbation 输出逐字节不变。
  const permuted = permuteRows(rows);
  const permutedIdx = new Map(permuted.map((row) => [row.id, compileIndex(row).index]));
  const permuteSame = rows.every((row, i) => Object.is(permutedIdx.get(row.id), baseIdx[i].index));
  ok('metamorphic', 'M2a', '行置换：逐行 index 不变、排名不变', permuteSame
    && canonicalJson(rankIds(rows.map((r) => ({ id: r.id, index: compileIndex(r).index }))))
      === canonicalJson(rankIds(permuted.map((r) => ({ id: r.id, index: compileIndex(r).index })))));
  const wpArgs = { rows, baseWeights: DEFAULT_WEIGHTS, draws: 200, alphaScale: 5, seed: 424242, topK: 5 };
  const wpPermArgs = { ...wpArgs, rows: permuted };
  ok('metamorphic', 'M2b', '行置换：weightPerturbation 输出逐字节不变',
    canonicalJson(weightPerturbation(wpArgs)) === canonicalJson(weightPerturbation(wpPermArgs)));

  // M3：对 index 做严格单调变换 ln → 排名不变，Spearman/Kendall = 1；取负 → 完全反序。
  const positives = rows.map((row) => ({ id: row.id, index: compileIndex(row).index })).filter((x) => x.index > 0);
  const lnIdx = positives.map((x) => Math.log(x.index));
  const lnSameOrder = canonicalJson(rankIds(positives)) === canonicalJson(
    rankIds(positives.map((x, i) => ({ id: x.id, index: lnIdx[i] }))),
  );
  near('metamorphic', 'M3a', 'ln 严格单调变换：spearman(index, ln index) = 1',
    spearman(positives.map((x) => x.index), lnIdx), 1);
  near('metamorphic', 'M3b', 'ln 严格单调变换：kendallTau(index, ln index) = 1',
    kendallTau(positives.map((x) => x.index), lnIdx), 1);
  ok('metamorphic', 'M3c', 'ln 变换后排名不变', lnSameOrder);
  near('metamorphic', 'M3d', '取负（严格单调递减）：spearman = −1',
    spearman(positives.map((x) => x.index), positives.map((x) => -x.index)), -1);

  console.log('------------------------------------------------------------');
  console.log('determinism：同 seed 重复执行逐字节一致');

  /* ---- 确定性 ---- */
  const d1 = canonicalJson(dirichlet(20261122, [1, 2, 3, 4, 5]));
  const d2 = canonicalJson(dirichlet(20261122, [1, 2, 3, 4, 5]));
  ok('determinism', 'D1a', 'dirichlet 同 seed 两次逐字节一致', d1 === d2);
  const dv = JSON.parse(d1);
  ok('determinism', 'D1b', 'dirichlet 输出全为正且和为 1',
    dv.every((v) => v > 0) && Math.abs(dv.reduce((s, v) => s + v, 0) - 1) <= 1e-12);
  ok('determinism', 'D1c', '不同 seed 的 dirichlet 不同',
    d1 !== canonicalJson(dirichlet(20261123, [1, 2, 3, 4, 5])));

  const p1 = canonicalJson(weightPerturbation(wpArgs));
  const p2 = canonicalJson(weightPerturbation(wpArgs));
  ok('determinism', 'D2a', 'weightPerturbation 同 seed 两次逐字节一致', p1 === p2);
  const wp = JSON.parse(p1);
  ok('determinism', 'D2b', 'weightPerturbation 输出域检查（τ∈[−1,1]、稳定率/翻转率∈[0,1]）',
    wp.tauMean >= -1 && wp.tauMean <= 1 && wp.topStability >= 0 && wp.topStability <= 1
      && wp.pairFlipRate >= 0 && wp.pairFlipRate <= 1);

  const r1 = mulberry32(42);
  const r2 = mulberry32(42);
  const seq1 = Array.from({ length: 8 }, () => r1());
  const seq2 = Array.from({ length: 8 }, () => r2());
  ok('determinism', 'D3', 'mulberry32 同 seed 序列一致',
    seq1.every((v, i) => v === seq2[i]));

  /* ---- 汇总 ---- */
  console.log('------------------------------------------------------------');
  const total = Object.values(groups).reduce((s, g) => s + g.total, 0);
  const passed = Object.values(groups).reduce((s, g) => s + g.pass, 0);
  console.log(`summary: known-answer ${groups.known.pass}/${groups.known.total}`
    + ` | metamorphic ${groups.metamorphic.pass}/${groups.metamorphic.total}`
    + ` | determinism ${groups.determinism.pass}/${groups.determinism.total}`
    + ` | total ${passed}/${total} checks PASS`);
  if (failures.length) {
    console.log(`RESULT: FAIL (${failures.length} failures)`);
    return 1;
  }
  const enough = groups.known.total >= 20 && groups.metamorphic.pass >= groups.metamorphic.total
    && groups.determinism.pass === groups.determinism.total;
  console.log(enough ? 'RESULT: PASS' : 'RESULT: FAIL (insufficient coverage)');
  return enough ? 0 : 1;
}

function syntheticRows() {
  const rnd = mulberry32(20261122);
  const pick = (k) => Math.floor(rnd() * k);
  const rows = [];
  for (let i = 0; i < 24; i++) {
    rows.push({
      id: `occ-${String(i + 1).padStart(2, '0')}`,
      G: pick(4), V: pick(4), B: pick(5), P: pick(4), C: pick(4), K: pick(4), T: pick(4),
    });
  }
  rows.push({ id: 'occ-25-edge-zero-den', G: 0, V: 0, B: 1, P: 1, C: 0, K: 1, T: 1 });
  rows.push({ id: 'occ-26-edge-high-bv', G: 1, V: 1, B: 5, P: 3, C: 3, K: 2, T: 2 });
  return rows;
}

function permuteRows(rows) {
  const n = rows.length;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (i, j) => ((i * 7 + 3) % n) - ((j * 7 + 3) % n) || i - j,
  );
  return order.map((i) => rows[i]);
}

function main(argv) {
  const args = argv.slice();
  if (args.length === 0) {
    console.log(USAGE);
    return 0;
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  if (args.includes('--selftest')) {
    if (args.length !== 1) {
      console.log('usage error: --selftest takes no other arguments');
      return 2;
    }
    return runSelftest();
  }

  const inIdx = args.indexOf('--in');
  const outIdx = args.indexOf('--out');
  const known = new Set(['--in', '--out']);
  for (let i = 0; i < args.length; i++) {
    if (known.has(args[i])) continue;
    if (args[i - 1] === '--in' || args[i - 1] === '--out') continue;
    console.log(`usage error: unknown argument "${args[i]}"`);
    console.log(USAGE);
    return 2;
  }
  if (inIdx < 0) {
    console.log('usage error: missing --in <input.json> (or use --selftest)');
    console.log(USAGE);
    return 2;
  }
  const inFile = args[inIdx + 1];
  if (!inFile || inFile.startsWith('--')) {
    console.log('usage error: --in requires a file path');
    return 2;
  }
  let outFile = null;
  if (outIdx >= 0) {
    outFile = args[outIdx + 1];
    if (!outFile || outFile.startsWith('--')) {
      console.log('usage error: --out requires a file path');
      return 2;
    }
  }

  let items;
  try {
    items = normalizeInputItems(readJsonInput(inFile));
  } catch (err) {
    console.log(`error: cannot read input: ${err.message}`);
    return 1;
  }

  const results = [];
  let failed = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object' || typeof item.op !== 'string') {
      results.push({ op: null, ok: false, error: `items[${i}] is not {op,args}` });
      failed++;
      continue;
    }
    try {
      const value = opCall(item.op, item.args);
      results.push({ op: item.op, ok: true, value: value === undefined ? null : value });
    } catch (err) {
      results.push({ op: item.op, ok: false, error: err.message });
      failed++;
    }
  }

  const doc = { schema: SCHEMA_RESULT, tool_id: TOOL_ID, version: VERSION, results };
  const text = `${canonicalJson(doc)}\n`;
  if (outFile) {
    fs.writeFileSync(outFile, text, 'utf8');
    console.log(`TOOL-0003: ${items.length - failed}/${items.length} ops ok -> ${outFile}`);
  } else {
    process.stdout.write(text);
  }
  return failed === 0 ? 0 : 1;
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    const self = path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
    return path.resolve(process.argv[1]).toLowerCase() === self;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
