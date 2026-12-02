#!/usr/bin/env node
/**
 * TOOL-0003 独立实现（Calibrator · 三关之「独立比对关」第二算法）
 * =====================================================================
 * 用途：在 **不 import tools/sandbox/tool-0003.mjs** 的前提下，按 brief §4 / 工具卡
 * 的方法学描述，从零重写 TOOL-0003 的全部导出语义，用于与主实现逐值比对。
 *
 * 独立性的边界（必须如实声明，否则「独立」是自我欺骗）：
 *  - 代码独立：本文件不 import 主实现，也不复制主实现源码；算法从下面的数学定义重写。
 *  - 数学独立：Spearman 用「小于计数 + (并列数+1)/2」直接构造平均秩（O(n²)），
 *    与主实现的「排序后扫描并列段」是不同算法；Pearson 用 2 倍秩的整数精确公式
 *    （n·A − ΣA），与主实现的「两遍中心化累加」是不同公式。
 *  - 不独立的部分：mulberry32 / Box–Muller / Marsaglia–Tsang Gamma 是**公开算法**，
 *    契约要求「同 seed 同序列」，因此本文件按公开定义重写同一算法；这一项检验的是
 *    「实现是否符合公开算法 + 是否可复算」，不是「换一个 PRNG 也会给同一答案」
 *    （换 PRNG 必然不同，那是设计而不是 bug；见 known_failure_modes）。
 *
 * 本文件只依赖 ECMAScript 内建能力：零 import、零第三方依赖、无网络、无 fs。
 *
 * 边界语义（与主实现一致，逐条比对见 TOOL-0003-calibrate.mjs）：
 *  - ratio(a,0)=null；growth(0,next)=null；growth(prev,0)=−1。
 *  - impliedGap(total,·).gapShare 在 total=0 时 = null。
 *  - breakevenProbability(cost,0)=null。
 *  - spearman：常数序列 → null；n<2 → RangeError；并列取平均秩。
 *  - kendallTau：τ-a，并列配对不计同序/反序但占分母 n(n−1)/2；常数序列给 0（不是 null）。
 *  - compileIndex：den=0 → index=null；缺省键按 0；小写/未知键被**静默当 0**（大小写敏感）。
 */

export const INDEPENDENT_VERSION = '0.1.0';

export const DEFAULT_WEIGHTS = Object.freeze({
  B: 3, P: 2.5, K: 2.5, T: 2, V: 1.5, C: 2, G: 3, offset: 0.5,
});

/** 键序与主实现一致：Dirichlet 的 alpha 顺序由此决定，复算必须同序。 */
export const WEIGHT_ORDER = Object.freeze(['B', 'P', 'K', 'T', 'G', 'V', 'C', 'offset']);

export const TEXT_THRESHOLDS = Object.freeze({ up: 1, down: 0.5 });
export const CODE_THRESHOLDS = Object.freeze({ up: 1.5, down: 0.9 });
export const DEFAULT_SEED = 20261122;

/* ------------------------------------------------------------------ *
 * 基础校验
 * ------------------------------------------------------------------ */

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function needNumber(value, name) {
  if (!isFiniteNumber(value)) throw new TypeError(`${name} must be a finite number`);
  return value;
}

function needArray(values, name, minLength = 2) {
  if (!Array.isArray(values)) throw new TypeError(`${name} must be an array`);
  if (values.length < minLength) {
    throw new RangeError(`${name} needs at least ${minLength} elements (got ${values.length})`);
  }
  for (let i = 0; i < values.length; i++) needNumber(values[i], `${name}[${i}]`);
  return values;
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ------------------------------------------------------------------ *
 * 标量派生
 * ------------------------------------------------------------------ */

/** ratio(a,b)=a/b；b=0 → null（绝不用 Infinity 冒充）。 */
export function ratio(a, b) {
  needNumber(a, 'ratio a');
  needNumber(b, 'ratio b');
  return b === 0 ? null : a / b;
}

/** growth(prev,next)=next/prev−1；prev=0 → null。注意参数顺序：prev 在前。 */
export function growth(prev, next) {
  needNumber(prev, 'growth prev');
  needNumber(next, 'growth next');
  return prev === 0 ? null : next / prev - 1;
}

/** impliedGap(total, channels)：absorbed=Σchannels；gap=total−absorbed。 */
export function impliedGap(total, channels) {
  needNumber(total, 'impliedGap total');
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new TypeError('impliedGap channels must be a non-empty array');
  }
  let absorbed = 0;
  for (let i = 0; i < channels.length; i++) {
    needNumber(channels[i], `impliedGap channels[${i}]`);
    absorbed += channels[i];
  }
  const gap = total - absorbed;
  return { total, absorbed, gap, gapShare: total === 0 ? null : gap / total };
}

/** Little 定律 L = λ·W。 */
export function littleQueueStock(arrivals, meanWait) {
  return needNumber(arrivals, 'littleQueueStock arrivals') * needNumber(meanWait, 'littleQueueStock meanWait');
}

/** 全付拍卖耗散 D = N·e。 */
export function allPayDissipation(n, perCapitaEffort) {
  return needNumber(n, 'allPayDissipation n') * needNumber(perCapitaEffort, 'allPayDissipation perCapitaEffort');
}

/** EV = p·prize − cost。 */
export function expectedValue(p, prize, cost) {
  return needNumber(p, 'expectedValue p') * needNumber(prize, 'expectedValue prize')
    - needNumber(cost, 'expectedValue cost');
}

/** EV=0 的临界成功率 p* = cost/prize；prize=0 → null。 */
export function breakevenProbability(cost, prize) {
  needNumber(cost, 'breakevenProbability cost');
  needNumber(prize, 'breakevenProbability prize');
  return prize === 0 ? null : cost / prize;
}

/* ------------------------------------------------------------------ *
 * 秩相关（独立算法）
 * ------------------------------------------------------------------ */

/**
 * 平均秩（1 基，并列取平均）。独立算法：对每个元素直接数「严格更小的个数」与
 * 「相等的个数（含自身）」，rank = less + (equal+1)/2。
 * 与主实现「排序后扫描并列段」是不同算法，但给出同一有理数（分母为 2）。
 */
export function averageRanks(values) {
  const n = values.length;
  const ranks = new Array(n);
  for (let i = 0; i < n; i++) {
    let less = 0;
    let equal = 0;
    for (let j = 0; j < n; j++) {
      if (values[j] < values[i]) less++;
      else if (values[j] === values[i]) equal++;
    }
    ranks[i] = less + (equal + 1) / 2;
  }
  return ranks;
}

/**
 * Pearson 相关（作用在平均秩上），独立公式：
 *   r = P / sqrt(Q·R)，其中 A=2·rank（整数），
 *   u_i = n·A_i − ΣA，v_i = n·B_i − ΣB，P=Σu v，Q=Σu²，R=Σv²。
 * 所有 u/v 都是小整数，P/Q/R 在 double 里精确（|P| ≤ n·(2n²)² 远小于 2^53），
 * 因此与主实现的两遍中心化累加只在「均值不可精确表示」时有 1 ulp 级差异（有并列时）。
 */
function pearsonFromRanks(ranksX, ranksY) {
  const n = ranksX.length;
  const ax = ranksX.map((v) => v * 2);
  const ay = ranksY.map((v) => v * 2);
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) { sx += ax[i]; sy += ay[i]; }
  let p = 0;
  let q = 0;
  let r = 0;
  for (let i = 0; i < n; i++) {
    const u = n * ax[i] - sx;
    const v = n * ay[i] - sy;
    p += u * v;
    q += u * u;
    r += v * v;
  }
  if (q === 0 || r === 0) return null;
  const value = p / Math.sqrt(q * r);
  return value > 1 ? 1 : value < -1 ? -1 : value;
}

/** Spearman 秩相关：平均秩 + Pearson；常数序列 → null。 */
export function spearman(xs, ys) {
  needArray(xs, 'spearman xs');
  needArray(ys, 'spearman ys');
  if (xs.length !== ys.length) throw new RangeError(`spearman needs equal-length arrays (${xs.length} vs ${ys.length})`);
  return pearsonFromRanks(averageRanks(xs), averageRanks(ys));
}

/**
 * Kendall τ-a：τ = (C − D) / (n(n−1)/2)。
 * 并列（x 或 y 相等）的配对既不计同序也不计反序，但占分母。
 */
export function kendallTau(xs, ys) {
  needArray(xs, 'kendallTau xs');
  needArray(ys, 'kendallTau ys');
  if (xs.length !== ys.length) throw new RangeError(`kendallTau needs equal-length arrays (${xs.length} vs ${ys.length})`);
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

/* ------------------------------------------------------------------ *
 * 确定性 PRNG 与 Dirichlet（公开算法，按契约重写）
 * ------------------------------------------------------------------ */

/** mulberry32：32 位确定性 PRNG（公开算法，只用位运算与 Math.imul）。 */
export function mulberry32(seed) {
  if (!isFiniteNumber(seed) || !Number.isInteger(seed)) throw new TypeError('seed must be an integer');
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box–Muller 标准正态（每次消耗 2 个 uniform，不缓存）。 */
function nextGaussian(rng) {
  const u1 = 1 - rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Marsaglia–Tsang Gamma(shape=alpha, scale=1)。 */
function gammaSample(rng, alpha) {
  if (alpha < 1) {
    const u = 1 - rng();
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

function dirichletFrom(rng, alphas) {
  const gammas = alphas.map((alpha) => gammaSample(rng, alpha));
  let total = 0;
  for (const g of gammas) total += g;
  return gammas.map((g) => g / total);
}

/** dirichlet(seed, alphas)：归一化 Gamma，和为 1、全为正。 */
export function dirichlet(seed, alphas) {
  if (!Array.isArray(alphas) || alphas.length === 0) throw new TypeError('dirichlet alphas must be a non-empty array');
  for (let i = 0; i < alphas.length; i++) {
    needNumber(alphas[i], `dirichlet alphas[${i}]`);
    if (!(alphas[i] > 0)) throw new RangeError(`dirichlet alphas[${i}] must be > 0`);
  }
  return dirichletFrom(mulberry32(seed), alphas);
}

/* ------------------------------------------------------------------ *
 * 编制化指数、阈值审计、权重扰动
 * ------------------------------------------------------------------ */

function mergeWeights(weights) {
  const merged = { ...DEFAULT_WEIGHTS };
  if (weights === undefined || weights === null) return merged;
  if (typeof weights !== 'object' || Array.isArray(weights)) throw new TypeError('weights must be a plain object');
  for (const key of Object.keys(weights)) {
    if (!WEIGHT_ORDER.includes(key)) throw new TypeError(`weights: unknown key "${key}"`);
    merged[key] = needNumber(weights[key], `weights.${key}`);
  }
  return merged;
}

function rowValue(row, key) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    throw new TypeError('row must be an object');
  }
  const raw = row[key];
  if (raw === undefined) return 0;
  return needNumber(raw, `row.${key}`);
}

/** 假定权重已合并。 */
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

/** compileIndex(row, weights)：num/den；den=0 → index=null；缺省键按 0。 */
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
  needNumber(up, `${name}.up`);
  needNumber(down, `${name}.down`);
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

function rowId(row, i) {
  if (row.id !== undefined && row.id !== null) return String(row.id);
  if (row.name !== undefined && row.name !== null) return String(row.name);
  return `row-${i}`;
}

/** thresholdAudit：默认权重算 index，再按两套阈值分类并统计不一致。 */
export function thresholdAudit(rows, thresholdsA, thresholdsB) {
  if (!Array.isArray(rows) || rows.length === 0) throw new TypeError('thresholdAudit rows must be a non-empty array');
  const A = normalizeThresholds(thresholdsA, TEXT_THRESHOLDS, 'thresholdsA');
  const B = normalizeThresholds(thresholdsB, CODE_THRESHOLDS, 'thresholdsB');
  const items = rows.map((row, i) => {
    const id = rowId(row, i);
    const { index } = compileIndex(row);
    const categoryA = classifyIndex(index, A);
    const categoryB = classifyIndex(index, B);
    return { id, index, categoryA, categoryB, disagree: categoryA !== categoryB };
  }).sort((a, b) => compareIds(a.id, b.id));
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
    if (Array.isArray(pair)) [a, b] = pair;
    else if (pair && typeof pair === 'object') { a = pair.a; b = pair.b; }
    else throw new TypeError(`weightPerturbation focusPairs[${i}] must be [a,b] or {a,b}`);
    if (!positionById.has(String(a)) || !positionById.has(String(b))) {
      throw new RangeError(`weightPerturbation focusPairs[${i}] names an unknown row id`);
    }
    return { a: String(a), b: String(b), i: positionById.get(String(a)), j: positionById.get(String(b)) };
  });
}

/**
 * weightPerturbation：对权重向量做 Dirichlet(alphaScale·base) 抽样并重算排名。
 * 独立重写：不调用主实现；Dirichlet/τ/百分位与主实现共用同一数学定义。
 * 并列打破按 id 字典序（要求 id 唯一）。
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

  if (!Array.isArray(rows) || rows.length === 0) throw new TypeError('weightPerturbation: rows must be a non-empty array');
  const base = mergeWeights(baseWeights);
  for (const key of WEIGHT_ORDER) {
    if (!(base[key] > 0)) throw new RangeError(`weightPerturbation: weight "${key}" must be > 0 for the Dirichlet prior`);
  }
  if (!Number.isInteger(draws) || draws < 1 || draws > 1_000_000) {
    throw new RangeError('weightPerturbation: draws must be an integer in [1, 1000000]');
  }
  needNumber(alphaScale, 'weightPerturbation alphaScale');
  if (!(alphaScale > 0)) throw new RangeError('weightPerturbation: alphaScale must be > 0');
  if (!Number.isInteger(topK) || topK < 1) throw new RangeError('weightPerturbation: topK must be a positive integer');

  const seen = new Set();
  const entries = rows.map((row, i) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new TypeError(`weightPerturbation: rows[${i}] must be an object`);
    }
    const id = rowId(row, i);
    if (seen.has(id)) throw new TypeError(`weightPerturbation: duplicate row id "${id}" (ids must be unique)`);
    seen.add(id);
    return { id, row, index: compileIndexMerged(row, base).index };
  });

  const active = entries.filter((e) => e.index !== null).sort((a, b) => compareIds(a.id, b.id));
  const excluded = entries.filter((e) => e.index === null).map((e) => e.id).sort(compareIds);
  if (active.length < 2) throw new RangeError('weightPerturbation: at least 2 rows with a finite index are required');

  const n = active.length;
  const k = Math.min(topK, n);
  const baseIndices = active.map((e) => e.index);
  const baseOrder = Array.from({ length: n }, (_, i) => i).sort(
    (i, j) => baseIndices[j] - baseIndices[i] || compareIds(active[i].id, active[j].id),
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
      (i, j) => drawIndices[j] - drawIndices[i] || compareIds(active[i].id, active[j].id),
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
    seed: seed >>> 0,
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
    baseTopKSet: [...baseTopKSet].sort(compareIds),
    perRow,
    focusPairs: focusNorm.map((pair, idx) => ({ a: pair.a, b: pair.b, flipRate: focusFlips[idx] / draws })),
  };
}

/* ------------------------------------------------------------------ *
 * 规范化 JSON（逐字节比对用）
 * ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ *
 * 校准用：独立 PRNG（与 mulberry32 不同族，用于生成随机比对输入）
 * ------------------------------------------------------------------ */

/** splitmix32 变体：仅用于校准脚本生成随机用例，不参与任何被比对的计算。 */
export function makeRng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return function next() {
    s = (s + 0x9e3779b9) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 16), 0x21f0aaad) >>> 0;
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97) >>> 0;
    t = (t ^ (t >>> 15)) >>> 0;
    return t / 4294967296;
  };
}
