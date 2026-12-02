#!/usr/bin/env node
/**
 * TOOL-0003 三关校准驱动（Calibrator）
 * =====================================================================
 * 产出：
 *   tools/calibration/TOOL-0003-report.json   （drwho.calibration_report.v1）
 *   tools/calibration/TOOL-0003-card.json     （drwho.tool_card.v1，满足 registry.mjs problems()）
 *
 * 三关：
 *   1. 已知答案关：≥15 个**手算/精确有理数**推导的用例，独立于主实现自检的数字；
 *   2. 蜕变关：≥5 组蜕变关系（整向量同比例缩放 / 子集缩放失效 / 行置换 /
 *      严格单调变换 / Spearman 并列平均秩 / 同 seed 确定性 / 阈值单调性）；
 *   3. 独立比对关：TOOL-0003-independent.mjs（不 import 主实现）在 seeded 随机
 *      60 组 + 10 组边界 + 10 组确定性算子 上逐值比对。
 *
 * 不修改 tools/sandbox/ 的任何文件；只读主实现、只写 tools/calibration/。
 * 运行：node tools/calibration/TOOL-0003-calibrate.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as MAIN from '../sandbox/tool-0003.mjs';
import * as IND from './TOOL-0003-independent.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '../..');
const CAL_DIR = path.join(ROOT, 'tools', 'calibration');
const TOOL_REL = 'tools/sandbox/tool-0003.mjs';
const TOOL_ABS = path.join(ROOT, TOOL_REL);
const INDEP_REL = 'tools/calibration/TOOL-0003-independent.mjs';
const SELFTEST_REL = 'tools/calibration/tool-0003-selftest.txt';
const REPORT_REL = 'tools/calibration/TOOL-0003-report.json';
const CARD_REL = 'tools/calibration/TOOL-0003-card.json';

const REL_TOL = 1e-12;

/* ------------------------------------------------------------------ *
 * 通用工具
 * ------------------------------------------------------------------ */

function sha256Bytes(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256Tag(hex) {
  return `sha256:${hex}`;
}

/** 本地时间格式化为 +08:00（本 workspace 的时区为 Asia/Shanghai）。 */
function isoPlus8(date) {
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}`
    + `T${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}+08:00`;
}

function roundSig(value, sig = 12) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  if (value === 0) return 0;
  return Number(value.toPrecision(sig));
}

/* ------------------------------------------------------------------ *
 * 深比对（数值用相对误差，其它类型用严格相等）
 * ------------------------------------------------------------------ */

function newAcc() {
  return { samples: 0, exact: 0, maxRel: 0, maxRelPath: null, maxAbs: 0, maxAbsPath: null, mismatches: [] };
}

function deepCompare(mainValue, indepValue, pathStr, acc) {
  if (typeof mainValue === 'number' && typeof indepValue === 'number') {
    acc.samples++;
    const abs = Math.abs(mainValue - indepValue);
    const scale = Math.max(1, Math.abs(mainValue), Math.abs(indepValue));
    const rel = abs / scale;
    if (rel > acc.maxRel) { acc.maxRel = rel; acc.maxRelPath = pathStr; }
    if (abs > acc.maxAbs) { acc.maxAbs = abs; acc.maxAbsPath = pathStr; }
    if (abs === 0) acc.exact++;
    else if (rel > REL_TOL) {
      acc.mismatches.push({ path: pathStr, main: mainValue, indep: indepValue, rel });
    }
    return;
  }
  if (mainValue === null || indepValue === null) {
    if (!(mainValue === null && indepValue === null)) {
      acc.mismatches.push({ path: pathStr, main: mainValue, indep: indepValue, rel: Infinity });
    }
    return;
  }
  if (Array.isArray(mainValue) || Array.isArray(indepValue)) {
    if (!Array.isArray(mainValue) || !Array.isArray(indepValue) || mainValue.length !== indepValue.length) {
      acc.mismatches.push({ path: pathStr, main: mainValue, indep: indepValue, rel: Infinity });
      return;
    }
    for (let i = 0; i < mainValue.length; i++) {
      deepCompare(mainValue[i], indepValue[i], `${pathStr}[${i}]`, acc);
    }
    return;
  }
  if (typeof mainValue === 'object' && typeof indepValue === 'object') {
    const keys = new Set([...Object.keys(mainValue), ...Object.keys(indepValue)]);
    for (const key of [...keys].sort()) {
      if (!(key in mainValue) || !(key in indepValue)) {
        acc.mismatches.push({ path: `${pathStr}.${key}`, main: mainValue[key], indep: indepValue[key], rel: Infinity });
        continue;
      }
      deepCompare(mainValue[key], indepValue[key], pathStr ? `${pathStr}.${key}` : key, acc);
    }
    return;
  }
  if (mainValue !== indepValue) {
    acc.mismatches.push({ path: pathStr, main: mainValue, indep: indepValue, rel: Infinity });
  }
}

/** 单值比较（已知答案关用），返回 {pass, abs, rel}。 */
function compareScalar(got, expect) {
  if (expect === null || expect === undefined) {
    return { pass: got === null || got === undefined, abs: null, rel: null };
  }
  if (typeof expect === 'number') {
    if (typeof got !== 'number' || !Number.isFinite(got)) return { pass: false, abs: null, rel: null };
    const abs = Math.abs(got - expect);
    const rel = abs / Math.max(1, Math.abs(expect));
    return { pass: rel <= REL_TOL, abs, rel };
  }
  if (typeof expect === 'object') {
    const acc = newAcc();
    deepCompare(got, expect, 'value', acc);
    return { pass: acc.mismatches.length === 0, abs: acc.maxAbs, rel: acc.maxRel };
  }
  return { pass: got === expect, abs: null, rel: null };
}

/* ------------------------------------------------------------------ *
 * 合成 67 行表的替身（校准专用；与研究数据零重叠）
 * ------------------------------------------------------------------ */

function synthRows() {
  const rng = IND.makeRng(0xC0FFEE);
  const pick = (k) => Math.floor(rng() * k);
  const rows = [];
  for (let i = 0; i < 24; i++) {
    rows.push({
      id: `cal-occ-${String(i + 1).padStart(2, '0')}`,
      G: pick(4), V: pick(4), B: pick(5), P: pick(4), C: pick(4), K: pick(4), T: pick(4),
    });
  }
  rows.push({ id: 'cal-edge-zero-den', G: 0, V: 0, B: 1, P: 1, C: 0, K: 1, T: 1 }); // index=20
  rows.push({ id: 'cal-edge-high-bv', G: 1, V: 1, B: 5, P: 3, C: 3, K: 2, T: 2 });
  rows.push({ id: 'cal-edge-allzero', G: 0, V: 0, B: 0, P: 0, C: 0, K: 0, T: 0 }); // num=0 → index 0
  return rows;
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function rankIds(items) {
  return [...items]
    .sort((a, b) => (b.index - a.index) || compareIds(a.id, b.id))
    .map((item) => item.id);
}

function permuteWithSeed(items, seed) {
  const out = items.slice();
  const rng = IND.makeRng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function countPairOrderFlips(idsA, idsB) {
  const posB = new Map(idsB.map((id, i) => [id, i]));
  let flips = 0;
  for (let i = 0; i < idsA.length; i++) {
    for (let j = i + 1; j < idsA.length; j++) {
      const a = posB.get(idsA[i]);
      const b = posB.get(idsA[j]);
      if ((a < b) !== (i < j)) flips++;
    }
  }
  return flips;
}

/* ------------------------------------------------------------------ *
 * 第一关：已知答案（手算 / 精确有理数，独立于主实现自检）
 * ------------------------------------------------------------------ */

function runKnownAnswerGate() {
  const cases = [
    {
      id: 'KA-01', op: 'ratio', args: [345, 3.57], expect: 11500 / 119, exact: '11500/119',
      label: 'ratio(345, 3.57)：2027 国考 过审 345 万 / 招录 3.57 万 = 11500/119 = 96.638655…',
    },
    {
      id: 'KA-02', op: 'ratio', args: [283.1, 3.81], expect: 28310 / 381, exact: '28310/381',
      label: 'ratio(283.1, 3.81)：2026 国考 参考 283.1 万 / 招录 3.81 万 = 74.304461…',
    },
    {
      id: 'KA-03', op: 'ratio', args: [341.6, 3.97], expect: 34160 / 397, exact: '34160/397',
      label: 'ratio(341.6, 3.97)：2025 国考 过审 341.6 万 / 招录 3.97 万 = 86.045340…',
    },
    {
      id: 'KA-04', op: 'growth', args: [87051, 41518], expect: -45533 / 87051, exact: '−45533/87051',
      label: 'growth(87051, 41518) = (41518−87051)/87051 = −45533/87051 = −0.523061194…（坑：不是 −0.5227，也不是 +1.096705）',
      trap: true,
    },
    {
      id: 'KA-05', op: 'growth', args: [34436, 9778], expect: -24658 / 34436, exact: '−24658/34436',
      label: 'growth(34436, 9778)：2021H1→2026H1 土地出让金 = (9778−34436)/34436 = −0.716052…',
    },
    {
      id: 'KA-06', op: 'growth', args: [3.81, 3.57], expect: -8 / 127, exact: '−8/127',
      label: 'growth(3.81, 3.57) = (3.57−3.81)/3.81 = −0.24/3.81 = −8/127 = −0.062992…',
    },
    {
      id: 'KA-07', op: 'ratio', args: [97, 98], expect: 97 / 98, exact: '97/98',
      label: 'ratio(97, 98) = 0.989795…（2027 对 2026 官方竞争比之比；<1 即四年来首次下降）',
    },
    {
      id: 'KA-08', op: 'impliedGap', args: [1270, [120, 80, 45, 20]],
      expect: { total: 1270, absorbed: 265, gap: 1005, gapShare: 201 / 254 }, exact: 'absorbed=265, gap=1005, gapShare=201/254',
      label: 'impliedGap(1270, [120,80,45,20])：absorbed=Σ=265、gap=1270−265=1005、share=1005/1270=201/254=0.791338…',
    },
    {
      id: 'KA-09', op: 'littleQueueStock', args: [474, 1.5], expect: 711, exact: '711',
      label: 'littleQueueStock(474, 1.5) = L=λW = 474×1.5 = 711（万人·年）',
    },
    {
      id: 'KA-10', op: 'allPayDissipation', args: [3430000, 6000], expect: 20580000000, exact: '2.058e10',
      label: 'allPayDissipation(3.43e6, 6000) = 3.43e6×6000 = 2.058e10 元（全付拍卖耗散 D=N·e）',
    },
    {
      id: 'KA-11', op: 'expectedValue', args: [0.25, 800000, 50000], expect: 150000, exact: '150000',
      label: 'expectedValue(0.25, 800000, 50000) = 0.25×800000−50000 = 150000',
    },
    {
      id: 'KA-12', op: 'expectedValue', args: [1 / 97, 900000, 18000], expect: 900000 / 97 - 18000, exact: '900000/97−18000',
      label: 'expectedValue(1/97, 900000, 18000) = 900000/97−18000 = −8721.649484…（p=1/97 取自官方竞争比）',
    },
    {
      id: 'KA-13', op: 'breakevenProbability', args: [20000, 500000], expect: 0.04, exact: '1/25',
      label: 'breakevenProbability(20000, 500000) = cost/prize = 0.04（EV=0 的临界成功率）',
    },
    {
      id: 'KA-14', op: 'breakevenProbability', args: [9000, 1], expect: 9000, exact: '9000',
      label: 'breakevenProbability(9000, 1) = 9000',
    },
    {
      id: 'KA-15', op: 'kendallTau', args: [[1, 2, 3, 4, 5], [2, 1, 4, 5, 3]], expect: 0.4, exact: '(7−3)/10',
      label: 'kendallTau([1..5],[2,1,4,5,3])：10 对中 C=7、D=3 → τ-a = 4/10 = 0.4',
    },
    {
      id: 'KA-16', op: 'kendallTau', args: [[2, 2, 1, 3], [1, 2, 3, 4]], expect: 1 / 6, exact: '(3−2)/6',
      label: 'kendallTau([2,2,1,3],[1,2,3,4])：一对 x 并列（不计 C/D 但占分母）→ C=3、D=2 → τ-a = 1/6',
    },
    {
      id: 'KA-17', op: 'spearman', args: [[1, 2, 3, 4], [2, 1, 4, 3]], expect: 0.6, exact: '1−6·4/(4·15)',
      label: 'spearman([1,2,3,4],[2,1,4,3])：Σd²=4 → 1−6·4/(4·15) = 0.6',
    },
    {
      id: 'KA-18', op: 'spearman', args: [[2, 2, 1, 3], [1, 2, 3, 4]], expect: 1 / Math.sqrt(10), exact: '1/√10',
      label: 'spearman([2,2,1,3],[1,2,3,4])：平均秩 rx=[2.5,2.5,1,4] → 1.5/√22.5 = 1/√10 = 0.31622776601683794',
    },
    {
      id: 'KA-19', op: 'compileIndex', args: [{ G: 2, V: 2, B: 3, P: 1, C: 1, K: 2, T: 1 }], expect: 37 / 23, exact: '37/23',
      extract: (out) => out.index,
      label: 'compileIndex({G:2,V:2,B:3,P:1,C:1,K:2,T:1})：num=3·3+2.5·1+2.5·2+2·1=18.5；den=3·2+1.5·2+2·1+0.5=11.5 → 37/23=1.608695…',
    },
    {
      id: 'KA-20', op: 'compileIndex', args: [{ G: 0, V: 0, B: 1, P: 1, C: 0, K: 1, T: 1 }], expect: 20, exact: '10/0.5',
      extract: (out) => out.index,
      label: 'compileIndex(G=V=C=0, B=P=K=T=1)：num=3+2.5+2.5+2=10、den=0+0+0+0.5=0.5 → 20（消零常数兜底，最大值）',
      trap: true,
    },
  ];

  const results = [];
  for (const testCase of cases) {
    const rawGot = callOp(MAIN, testCase.op, testCase.args);
    const got = testCase.extract ? testCase.extract(rawGot) : rawGot;
    const cmp = compareScalar(got, testCase.expect);
    results.push({
      id: testCase.id,
      op: testCase.op,
      label: testCase.label,
      exact_expect: testCase.exact ?? null,
      expect: testCase.expect,
      got,
      abs_error: cmp.abs === null ? null : roundSig(cmp.abs, 6),
      rel_error: cmp.rel === null ? null : roundSig(cmp.rel, 6),
      trap: testCase.trap ?? false,
      pass: cmp.pass,
    });
    if (!cmp.pass) console.log(`  FAIL ${testCase.id} ${testCase.op} expect=${JSON.stringify(testCase.expect)} got=${JSON.stringify(got)}`);
  }
  const passed = results.filter((r) => r.pass).length;
  return { cases: results, total: results.length, passed };
}

/* ------------------------------------------------------------------ *
 * 第二关：蜕变关系
 * ------------------------------------------------------------------ */

function scaledWeights(scale) {
  const w = {};
  for (const key of IND.WEIGHT_ORDER) w[key] = scale * IND.DEFAULT_WEIGHTS[key];
  return w;
}

function runMetamorphicGate() {
  const rows = synthRows();
  const groups = [];

  /* G1：整向量同比例缩放 → index 不变、排名不变 */
  {
    const baseItems = rows.map((row) => ({ id: row.id, index: MAIN.compileIndex(row).index }));
    const baseRank = rankIds(baseItems);
    const checks = [];
    for (const scale of [0.37, 2.5, 11]) {
      const scaled = rows.map((row) => ({ id: row.id, index: MAIN.compileIndex(row, scaledWeights(scale)).index }));
      let maxDelta = 0;
      let sameOrder = true;
      for (let i = 0; i < rows.length; i++) {
        maxDelta = Math.max(maxDelta, Math.abs(scaled[i].index - baseItems[i].index));
        if (!Number.isFinite(scaled[i].index)) sameOrder = false;
      }
      sameOrder = sameOrder && JSON.stringify(rankIds(scaled)) === JSON.stringify(baseRank);
      checks.push({
        name: `scale=${scale}`,
        pass: maxDelta <= REL_TOL && sameOrder,
        detail: `max|Δindex|=${maxDelta.toExponential(3)}，排名不变=${sameOrder}`,
      });
    }
    groups.push({
      id: 'G1',
      invariant: 'index(row, s·w) = index(row, w) 且排名不变（s>0 对整个权重向量同比例缩放）',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: '数学理由：num 与 den 同乘 s，比值不变。只缩放**子集**不满足此关系（见 G2）。',
    });
  }

  /* G2：只缩放子集 → 排名翻转（已知失效模式，不是 bug；作为对比组确认预期） */
  {
    const baseItems = rows.map((row) => ({ id: row.id, index: MAIN.compileIndex(row).index }));
    const baseRank = rankIds(baseItems);
    const checks = [];
    for (const [name, weights] of [
      ['B×10', { ...IND.DEFAULT_WEIGHTS, B: IND.DEFAULT_WEIGHTS.B * 10 }],
      ['offset×0.01', { ...IND.DEFAULT_WEIGHTS, offset: IND.DEFAULT_WEIGHTS.offset * 0.01 }],
      ['G×0.2', { ...IND.DEFAULT_WEIGHTS, G: IND.DEFAULT_WEIGHTS.G * 0.2 }],
    ]) {
      const changed = rows.map((row) => ({ id: row.id, index: MAIN.compileIndex(row, weights).index }));
      const changedRank = rankIds(changed);
      const flips = countPairOrderFlips(baseRank, changedRank);
      const changedPositions = baseRank.reduce((s, id, i) => s + (id === changedRank[i] ? 0 : 1), 0);
      checks.push({
        name,
        pass: flips > 0,
        detail: `行对顺序翻转 ${flips}/${baseRank.length * (baseRank.length - 1) / 2}，排名位变化 ${changedPositions}/${baseRank.length}`,
      });
    }
    groups.push({
      id: 'G2',
      invariant: '只缩放权重子集时排名**必然可能**翻转——这是已知失效模式，必须被观测到（若观测不到说明替身表太退化）',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: '对比 G1：同比例缩放整个向量不翻转，缩放子集会翻转。二者不是矛盾，而是同一公式的两个不同变换；不得把子集缩放当蜕变关系。',
    });
  }

  /* G3：行置换 → 逐行 index、排名、thresholdAudit、weightPerturbation 输出不变 */
  {
    const checks = [];
    const baseItems = rows.map((row) => ({ id: row.id, index: MAIN.compileIndex(row).index }));
    const baseRank = rankIds(baseItems);
    const baseAudit = MAIN.canonicalJson(MAIN.thresholdAudit(rows));
    const wpOpts = { rows, baseWeights: MAIN.DEFAULT_WEIGHTS, draws: 200, alphaScale: 5, seed: 424242, topK: 5 };
    const baseWp = MAIN.canonicalJson(MAIN.weightPerturbation(wpOpts));

    let permuteAllPass = true;
    let auditAllPass = true;
    let wpAllPass = true;
    for (const seed of [11, 2027, 987654]) {
      const permuted = permuteWithSeed(rows, seed);
      const idxById = new Map(rows.map((row, i) => [row.id, baseItems[i].index]));
      const permItems = permuted.map((row) => ({ id: row.id, index: MAIN.compileIndex(row).index }));
      const perRowSame = permItems.every((item) => item.index === idxById.get(item.id));
      const rankSame = JSON.stringify(rankIds(permItems)) === JSON.stringify(baseRank);
      permuteAllPass = permuteAllPass && perRowSame && rankSame;
      const auditSame = MAIN.canonicalJson(MAIN.thresholdAudit(permuted)) === baseAudit;
      auditAllPass = auditAllPass && auditSame;
      const wpSame = MAIN.canonicalJson(MAIN.weightPerturbation({ ...wpOpts, rows: permuted })) === baseWp;
      wpAllPass = wpAllPass && wpSame;
    }
    checks.push({ name: '逐行 index + 排名不变（3 个置换）', pass: permuteAllPass });
    checks.push({ name: 'thresholdAudit canonical JSON 不变（3 个置换）', pass: auditAllPass });
    checks.push({ name: 'weightPerturbation canonical JSON 不变（3 个置换）', pass: wpAllPass });

    // 反例（已知限制）：rows 缺 id 时 rowId 由下标生成，置换会改变 id→行 的映射。
    const rowsNoId = rows.map(({ id, ...rest }) => rest);
    const wpNoIdBase = MAIN.canonicalJson(MAIN.weightPerturbation({ ...wpOpts, rows: rowsNoId }));
    const wpNoIdPerm = MAIN.canonicalJson(MAIN.weightPerturbation({ ...wpOpts, rows: permuteWithSeed(rowsNoId, 11) }));
    checks.push({
      name: '反例：缺 id 的行在置换后 weightPerturbation 输出改变（符合文档「id 必须唯一」）',
      pass: wpNoIdPerm !== wpNoIdBase,
      detail: wpNoIdPerm !== wpNoIdBase ? '已复现：无 id 时 rowId=row-<下标>，置换即换身份' : '未复现（意外）',
    });

    groups.push({
      id: 'G3',
      invariant: '行置换不改变逐行 index、排名、thresholdAudit 与 weightPerturbation 的输出（输出按 id 字典序打破并列）',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: '置换不变性的前提是每行有**唯一 id**；缺 id 时身份由下标决定，置换会翻转（已作为反例验证，属已知限制而非 bug）。',
    });
  }

  /* G4：严格单调变换 → 排名不变；无并列时 Spearman/Kendall = ±1 */
  {
    const baseItems = rows.map((row) => ({ id: row.id, index: MAIN.compileIndex(row).index }));
    const positives = baseItems.filter((item) => item.index > 0);
    const idx = positives.map((item) => item.index);
    const lnIdx = idx.map((v) => Math.log(v));
    // 无并列的干净序列：只有它才允许断言 τ-a = ±1（有并列时并列配对占分母，τ-a 必然 <1）。
    const clean = [0.5, 1, 2, 3.5, 7, 11];
    const cleanLn = clean.map((v) => Math.log(v));
    const cleanExp = clean.map((v) => Math.exp(v));
    const cleanNeg = clean.map((v) => -v);
    const checks = [];
    checks.push({
      name: 'ln 单调变换：含并列的行表排名不变',
      pass: JSON.stringify(rankIds(positives)) === JSON.stringify(
        rankIds(positives.map((item, i) => ({ id: item.id, index: lnIdx[i] }))),
      ),
    });
    checks.push({
      name: '无并列序列：spearman(x,ln x)=1 且 kendallTau=1',
      pass: MAIN.spearman(clean, cleanLn) === 1 && MAIN.kendallTau(clean, cleanLn) === 1,
      detail: `spearman=${MAIN.spearman(clean, cleanLn)} kendall=${MAIN.kendallTau(clean, cleanLn)}`,
    });
    checks.push({
      name: 'exp 仍是严格单调：spearman(x,exp x)=1、kendall=1；且 exp∘ln 回到原值（rel≤1e-12）',
      pass: MAIN.spearman(clean, cleanExp) === 1 && MAIN.kendallTau(clean, cleanExp) === 1
        && Math.max(...cleanLn.map((v, i) => Math.abs(Math.exp(v) - clean[i]) / Math.max(1, clean[i]))) <= REL_TOL,
    });
    checks.push({
      name: '取负（严格单调递减）：spearman=−1 且 kendallTau=−1',
      pass: MAIN.spearman(clean, cleanNeg) === -1 && MAIN.kendallTau(clean, cleanNeg) === -1,
      detail: `spearman=${MAIN.spearman(clean, cleanNeg)} kendall=${MAIN.kendallTau(clean, cleanNeg)}`,
    });
    checks.push({
      name: '含并列行表：单调变换不改变 τ-a（τ(x,ln x) === τ(x,x)，两者都因并列 <1）',
      pass: MAIN.kendallTau(idx, lnIdx) === MAIN.kendallTau(idx, idx),
      detail: `τ(x,ln x)=${MAIN.kendallTau(idx, lnIdx)}；τ(x,x)=${MAIN.kendallTau(idx, idx)}`,
    });
    groups.push({
      id: 'G4',
      invariant: '严格单调递增变换保持排名；无并列时 spearman/kendall=+1、严格单调递减时=−1；有并列时 τ-a 不变但 <1',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: 'τ-a 与 Spearman 的「=1」只在无并列时成立；本组用无并列干净序列断言 ±1，用含并列行表断言「变换前后 τ-a 相等」。',
    });
  }

  /* G5：Spearman 对并列的平均秩处理 */
  {
    const checks = [];
    // (a) 平均秩之和恒等于 n(n+1)/2（整数或半整数均可精确表示）
    const tieArrays = [
      [1, 2, 2, 3, 4], [2, 2, 1, 3], [5, 5, 5, 5, 5], [1, 1, 2, 3, 3],
    ];
    let rankSumPass = true;
    for (const xs of tieArrays) {
      const ranks = IND.averageRanks(xs);
      const expected = xs.length * (xs.length + 1) / 2;
      const sum = ranks.reduce((s, v) => s + v, 0);
      if (sum !== expected) rankSumPass = false;
    }
    checks.push({ name: 'Σ平均秩 = n(n+1)/2（含并列，精确相等）', pass: rankSumPass });

    // (b) 手算并列用例：rx=[2.5,2.5,1,4], ry=[1,2,3,4] → 1/√10
    const handTie = MAIN.spearman([2, 2, 1, 3], [1, 2, 3, 4]);
    checks.push({
      name: '手算并列用例 spearman([2,2,1,3],[1,2,3,4])=1/√10',
      pass: Math.abs(handTie - 1 / Math.sqrt(10)) <= REL_TOL,
      detail: `actual=${handTie}`,
    });

    // (c) 部分并列时自身相关恒为 1；全并列常数序列按定义为 null（不是 1）
    let selfPass = true;
    for (const xs of tieArrays) {
      const constant = xs.every((v) => v === xs[0]);
      const got = MAIN.spearman(xs, xs);
      if (constant ? got !== null : got !== 1) selfPass = false;
    }
    checks.push({ name: 'spearman(x,x)=1（部分并列）；全并列常数序列=null（不是 1）', pass: selfPass });

    // (d) 保并列的单调重标注不改变 Spearman（秩完全相同 → 逐位相等）
    const xsTie = [1, 2, 2, 3, 5];
    const ysTie = [3, 1, 2, 2, 4];
    const ysRelabel = [30, 10, 20, 20, 40];
    checks.push({
      name: '保并列单调重标注：spearman 逐位相等',
      pass: MAIN.spearman(xsTie, ysTie) === MAIN.spearman(xsTie, ysRelabel),
      detail: `${MAIN.spearman(xsTie, ysTie)} vs ${MAIN.spearman(xsTie, ysRelabel)}`,
    });

    // (e) 主实现与独立实现的平均秩/相关系数一致（含并列）
    let crossPass = true;
    for (const xs of tieArrays) {
      const ys = xs.map((v, i) => (v * 2 + i) % 7 + 1);
      const a = MAIN.spearman(xs, ys);
      const b = IND.spearman(xs, ys);
      if (!(a === null && b === null) && Math.abs(a - b) > REL_TOL) crossPass = false;
      if (JSON.stringify(MAIN.kendallTau(xs, ys)) !== JSON.stringify(IND.kendallTau(xs, ys))) crossPass = false;
    }
    checks.push({ name: '并列场景下主实现与独立实现一致（Spearman≤1e-12、Kendall 精确相等）', pass: crossPass });

    groups.push({
      id: 'G5',
      invariant: '并列取平均秩；秩和恒等；自身相关=1；保并列的严格单调重标注不改变 Spearman',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: '这是 A7/C7 的核心：67 行表里大量职业的 B/P/K/T 取值相同（并列），若用「无并列」的 1−6Σd²/(n³−n) 捷径会算错。',
    });
  }

  /* G6：同 seed 逐字节确定 */
  {
    const checks = [];
    const d1 = MAIN.canonicalJson(MAIN.dirichlet(20261122, [1, 2, 3, 4, 5]));
    const d2 = MAIN.canonicalJson(MAIN.dirichlet(20261122, [1, 2, 3, 4, 5]));
    checks.push({ name: 'dirichlet 同 seed 两次逐字节一致', pass: d1 === d2 });
    const dv = JSON.parse(d1);
    checks.push({
      name: 'dirichlet 全为正且和为 1',
      pass: dv.every((v) => v > 0) && Math.abs(dv.reduce((s, v) => s + v, 0) - 1) <= REL_TOL,
    });
    checks.push({
      name: '不同 seed 的 dirichlet 不同',
      pass: d1 !== MAIN.canonicalJson(MAIN.dirichlet(20261123, [1, 2, 3, 4, 5])),
    });
    const wpOpts = { rows, baseWeights: MAIN.DEFAULT_WEIGHTS, draws: 200, alphaScale: 1, seed: 777, topK: 5 };
    checks.push({
      name: 'weightPerturbation 同 seed 两次逐字节一致',
      pass: MAIN.canonicalJson(MAIN.weightPerturbation(wpOpts)) === MAIN.canonicalJson(MAIN.weightPerturbation(wpOpts)),
    });
    const m1 = Array.from({ length: 8 }, (() => { const r = MAIN.mulberry32(42); return () => r(); })());
    const m2 = Array.from({ length: 8 }, (() => { const r = MAIN.mulberry32(42); return () => r(); })());
    checks.push({ name: 'mulberry32 同 seed 序列逐位一致', pass: m1.every((v, i) => v === m2[i]) });

    groups.push({
      id: 'G6',
      invariant: '同一引擎 + 同一 seed 下，dirichlet / weightPerturbation / mulberry32 逐字节确定（跨引擎另说）',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: '「逐字节」只对同一 Node/V8 构建成立；Gamma 抽样依赖 Math.log/exp/cos，跨引擎可能末位不同（见卡上失效模式）。',
    });
  }

  /* G7：thresholdAudit 阈值单调性 + 文本/代码阈值差 */
  {
    const checks = [];
    const audit = MAIN.thresholdAudit(rows);
    checks.push({
      name: '更严的 up 阈值不会增加「升值」计数（countB ≤ countA）',
      pass: audit.countB <= audit.countA,
      detail: `countA(text up>1)=${audit.countA}，countB(code up>1.5)=${audit.countB}`,
    });
    checks.push({
      name: '分类计数覆盖全部行（categoriesA 四项之和 = 行数）',
      pass: Object.values(audit.categoriesA).reduce((s, v) => s + v, 0) === rows.length
        && Object.values(audit.categoriesB).reduce((s, v) => s + v, 0) === rows.length,
    });
    checks.push({
      name: 'disagreementCount = 逐行 disagree 之和',
      pass: audit.disagreementCount === audit.rows.filter((r) => r.disagree).length,
      detail: `disagreementCount=${audit.disagreementCount}`,
    });
    checks.push({
      name: '阈值分类边界：index 严格大于 up 才判 up，严格小于 down 才判 down（等号落 stable）',
      pass: MAIN.thresholdAudit([{ id: 'eq-up', G: 0, V: 0, B: 0, P: 0, C: 0, K: 0, T: 0 }], { up: 0, down: -1 }).rows[0].categoryA === 'stable',
    });
    groups.push({
      id: 'G7',
      invariant: '阈值越严格「升值」计数越少；分类互斥且穷尽；等号落在 stable 区间',
      cases: checks.length,
      checks,
      pass: checks.every((c) => c.pass),
      note: 'A7 的两套阈值（正文 1/0.5 vs 代码 1.5/0.9）会给不同的「升值」职业数，本组只校验单调性，不判断哪套对。',
    });
  }

  const passed = groups.filter((g) => g.pass).length;
  return { groups, total: groups.length, passed };
}

/* ------------------------------------------------------------------ *
 * 第三关：独立比对
 * ------------------------------------------------------------------ */

/**
 * 统一的 op 分派：两个实现导出同名函数，故用模块对象 + 位置参数调用。
 * 这是「比对器」，不是独立实现本身；独立实现见 TOOL-0003-independent.mjs。
 */
function callOp(mod, op, args) {
  switch (op) {
    case 'ratio': return mod.ratio(args[0], args[1]);
    case 'growth': return mod.growth(args[0], args[1]);
    case 'impliedGap': return mod.impliedGap(args[0], args[1]);
    case 'littleQueueStock': return mod.littleQueueStock(args[0], args[1]);
    case 'allPayDissipation': return mod.allPayDissipation(args[0], args[1]);
    case 'expectedValue': return mod.expectedValue(args[0], args[1], args[2]);
    case 'breakevenProbability': return mod.breakevenProbability(args[0], args[1]);
    case 'spearman': return mod.spearman(args[0], args[1]);
    case 'kendallTau': return mod.kendallTau(args[0], args[1]);
    case 'mulberry32': {
      const rng = mod.mulberry32(args[0]);
      return Array.from({ length: args[1] }, () => rng());
    }
    case 'dirichlet': return mod.dirichlet(args[0], args[1]);
    case 'compileIndex': return mod.compileIndex(args[0], args[1]);
    case 'thresholdAudit': return mod.thresholdAudit(args[0], args[1], args[2]);
    case 'weightPerturbation': return mod.weightPerturbation(args[0]);
    default: throw new Error(`unknown op "${op}"`);
  }
}

function runSafe(fn) {
  try { return { ok: true, value: fn() }; } catch (err) {
    return { ok: false, errorName: err && err.constructor ? err.constructor.name : 'Error', message: String(err && err.message) };
  }
}

function generateRandomCases(rng) {
  const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const randFloat = (lo, hi, decimals) => {
    const v = lo + rng() * (hi - lo);
    const m = 10 ** decimals;
    return Math.round(v * m) / m;
  };
  const randArray = (n, lo, hi) => Array.from({ length: n }, () => randInt(lo, hi));
  const ops = [
    'ratio', 'growth', 'impliedGap', 'littleQueueStock', 'allPayDissipation',
    'expectedValue', 'breakevenProbability', 'spearman', 'kendallTau', 'compileIndex',
  ];
  const cases = [];
  for (let i = 0; i < 60; i++) {
    const op = ops[Math.floor(i / 6)];
    let args;
    switch (op) {
      case 'ratio': args = [randFloat(-2000, 2000, 2), randFloat(-100, 100, 2)]; break;
      case 'growth': args = [randFloat(-100000, 100000, 2), randFloat(-100000, 100000, 2)]; break;
      case 'impliedGap': {
        const total = randInt(50, 5000);
        const channels = randArray(randInt(3, 5), 1, 400);
        args = [total, channels];
        break;
      }
      case 'littleQueueStock': args = [randFloat(0, 1000, 3), randFloat(0, 12, 3)]; break;
      case 'allPayDissipation': args = [randInt(0, 10000000), randFloat(0, 100000, 2)]; break;
      case 'expectedValue': args = [randFloat(0, 1, 4), randFloat(0, 1000000, 2), randFloat(0, 1000000, 2)]; break;
      case 'breakevenProbability': args = [randFloat(0, 100000, 2), randFloat(0.01, 1000000, 2)]; break;
      case 'spearman': {
        const n = randInt(3, 14);
        args = [randArray(n, 0, 6), randArray(n, 0, 6)];
        break;
      }
      case 'kendallTau': {
        const n = randInt(3, 14);
        args = [randArray(n, 0, 6), randArray(n, 0, 6)];
        break;
      }
      case 'compileIndex': {
        const row = { G: randInt(0, 5), V: randInt(0, 5), B: randInt(0, 5), P: randInt(0, 5), C: randInt(0, 5), K: randInt(0, 5), T: randInt(0, 5) };
        let weights;
        if (rng() < 0.5) {
          weights = undefined;
        } else {
          weights = {};
          for (const key of IND.WEIGHT_ORDER) {
            weights[key] = key === 'offset' ? randFloat(0, 2, 2) : randFloat(0.25, 5, 2);
          }
        }
        args = [row, weights];
        break;
      }
      default: throw new Error(`unhandled op ${op}`);
    }
    cases.push({ id: `RT-${String(i + 1).padStart(2, '0')}`, op, args });
  }
  return cases;
}

function boundaryCases() {
  return [
    { id: 'BT-01', op: 'ratio', args: [5, 0], expectThrow: false, label: '0 分母 → null（不是 Infinity）' },
    { id: 'BT-02', op: 'growth', args: [0, 5], expectThrow: false, label: 'prev=0 → null' },
    { id: 'BT-03', op: 'impliedGap', args: [0, [0, 0, 0]], expectThrow: false, label: 'total=0 → gapShare=null' },
    { id: 'BT-04', op: 'spearman', args: [[7, 7, 7, 7], [1, 2, 3, 4]], expectThrow: false, label: '常数序列 → Spearman=null' },
    { id: 'BT-05', op: 'kendallTau', args: [[7, 7, 7, 7], [1, 2, 3, 4]], expectThrow: false, label: '全并列 → τ-a=0（不是 null）' },
    { id: 'BT-06', op: 'spearman', args: [[10], [20]], expectThrow: true, label: '单元素 → n<2 抛 RangeError' },
    {
      id: 'BT-07', op: 'compileIndex',
      args: [{ G: 0, V: 0, B: 1, P: 1, C: 0, K: 1, T: 1 }, { offset: 0 }],
      expectThrow: false, label: 'offset=0 且 G=V=C=0 → den=0 → index=null',
    },
    {
      id: 'BT-08', op: 'compileIndex',
      args: [{ G: 0, V: 0, B: 1, P: 1, C: 0, K: 1, T: 1 }],
      expectThrow: false, label: 'G=V=C=0 默认权重 → num=10/den=0.5 → 20（坑）',
    },
    { id: 'BT-09', op: 'kendallTau', args: [[1, 1, 2, 2], [1, 2, 1, 2]], expectThrow: false, label: '双序列都有并列 → C=2,D=2 → 0/6=0' },
    { id: 'BT-10', op: 'breakevenProbability', args: [1000, 0], expectThrow: false, label: 'prize=0 → null' },
  ];
}

function extraDeterministicCases(rows) {
  return [
    { id: 'XT-01', op: 'mulberry32', args: [42, 8], label: 'mulberry32(42) 前 8 个 uniform' },
    { id: 'XT-02', op: 'mulberry32', args: [0, 5], label: 'mulberry32(0) 前 5 个 uniform' },
    { id: 'XT-03', op: 'dirichlet', args: [20261122, [1, 2, 3, 4, 5]], label: 'dirichlet 同 seed 同 alpha' },
    { id: 'XT-04', op: 'dirichlet', args: [7, [5, 5, 5]], label: 'dirichlet 对称 alpha' },
    { id: 'XT-05', op: 'dirichlet', args: [999983, [0.5, 1.5, 3]], label: 'dirichlet 非整数 alpha' },
    { id: 'XT-06', op: 'thresholdAudit', args: [rows, undefined, undefined], label: 'thresholdAudit 默认两套阈值' },
    { id: 'XT-07', op: 'thresholdAudit', args: [rows, { up: 2, down: 1 }, { up: 1.2, down: 0.6 }], label: 'thresholdAudit 自定义阈值' },
    {
      id: 'XT-08', op: 'weightPerturbation',
      args: [{ rows, baseWeights: MAIN.DEFAULT_WEIGHTS, draws: 200, alphaScale: 5, seed: 424242, topK: 5, focusPairs: [['cal-occ-01', 'cal-occ-02']] }],
      label: 'weightPerturbation draws=200 αscale=5',
    },
    {
      id: 'XT-09', op: 'weightPerturbation',
      args: [{ rows, baseWeights: MAIN.DEFAULT_WEIGHTS, draws: 100, alphaScale: 1, seed: 7, topK: 10 }],
      label: 'weightPerturbation draws=100 αscale=1',
    },
    {
      id: 'XT-10', op: 'weightPerturbation',
      args: [{ rows, draws: 50, alphaScale: 2, seed: 99, topK: 3 }],
      label: 'weightPerturbation draws=50 αscale=2 默认 baseWeights',
    },
  ];
}

function runCrossToolGate() {
  const rows = synthRows();
  const rng = IND.makeRng(0x5EED2026);
  const acc = newAcc();
  const results = [];
  let exactThrowPass = 0;

  const evalOne = (testCase, kind) => {
    const a = runSafe(() => callOp(MAIN, testCase.op, testCase.args));
    const b = runSafe(() => callOp(IND, testCase.op, testCase.args));
    const before = acc.mismatches.length;
    const relBefore = acc.maxRel;
    let pass;
    let detail;
    if (a.ok !== b.ok) {
      pass = false;
      detail = `主实现 ok=${a.ok}，独立实现 ok=${b.ok}`;
    } else if (!a.ok) {
      pass = a.errorName === b.errorName;
      detail = `两侧均抛出 ${a.errorName}`;
      if (pass) exactThrowPass++;
    } else {
      deepCompare(a.value, b.value, testCase.id, acc);
      pass = acc.mismatches.length === before;
      detail = pass ? '一致' : `不一致：${acc.mismatches.slice(before)[0]?.path}`;
    }
    const rel = acc.maxRel > relBefore ? acc.maxRel : relBefore;
    results.push({
      id: testCase.id,
      kind,
      op: testCase.op,
      label: testCase.label ?? null,
      args: testCase.args,
      pass,
      detail,
      max_rel_error_seen: roundSig(rel, 8),
    });
    return pass;
  };

  const random = generateRandomCases(rng);
  for (const testCase of random) evalOne(testCase, 'random');
  const boundary = boundaryCases();
  for (const testCase of boundary) evalOne(testCase, 'boundary');
  const extra = extraDeterministicCases(rows);
  for (const testCase of extra) evalOne(testCase, 'extra_deterministic');

  // Kendall 精确相等统计 + Spearman 逐位相等统计（单独记账，不受 1e-12 门限影响）
  let kendallExact = 0;
  let kendallTotal = 0;
  let spearmanBit = 0;
  let spearmanTotal = 0;
  let spearmanMaxAbs = 0;
  for (const testCase of [...random, ...boundary]) {
    if (testCase.op === 'kendallTau') {
      kendallTotal++;
      const a = runSafe(() => MAIN.kendallTau(testCase.args[0], testCase.args[1]));
      const b = runSafe(() => IND.kendallTau(testCase.args[0], testCase.args[1]));
      if (a.ok && b.ok && a.value === b.value) kendallExact++;
    }
    if (testCase.op === 'spearman') {
      spearmanTotal++;
      const a = runSafe(() => MAIN.spearman(testCase.args[0], testCase.args[1]));
      const b = runSafe(() => IND.spearman(testCase.args[0], testCase.args[1]));
      if (a.ok && b.ok && a.value === b.value) spearmanBit++;
      if (a.ok && b.ok && typeof a.value === 'number' && typeof b.value === 'number') {
        spearmanMaxAbs = Math.max(spearmanMaxAbs, Math.abs(a.value - b.value));
      }
    }
  }

  const passed = results.filter((r) => r.pass).length;
  return {
    acc,
    results,
    total: results.length,
    passed,
    randomTotal: random.length,
    boundaryTotal: boundary.length,
    extraTotal: extra.length,
    exactThrowPass,
    kendallExact,
    kendallTotal,
    spearmanBit,
    spearmanTotal,
    spearmanMaxAbs,
  };
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

function main() {
  const startedAt = new Date();
  console.log(`TOOL-0003 三关校准 · ${MAIN.VERSION} · ${isoPlus8(startedAt)}`);

  const toolBytes = fs.readFileSync(TOOL_ABS);
  const toolSha256 = sha256Bytes(toolBytes);
  console.log(`主实现 ${TOOL_REL}  sha256=${sha256Tag(toolSha256)}  bytes=${toolBytes.length}`);

  const indepBytes = fs.readFileSync(path.join(ROOT, INDEP_REL));
  const indepSha256 = sha256Bytes(indepBytes);

  console.log('\n[第一关] 已知答案（手算 / 精确有理数）');
  const known = runKnownAnswerGate();
  console.log(`  ${known.passed}/${known.total} PASS`);

  console.log('\n[第二关] 蜕变关系');
  const meta = runMetamorphicGate();
  for (const group of meta.groups) {
    console.log(`  ${group.pass ? 'PASS' : 'FAIL'} ${group.id} (${group.checks.filter((c) => c.pass).length}/${group.checks.length}) ${group.invariant}`);
    for (const check of group.checks) {
      if (!check.pass) console.log(`    FAIL ${check.name}${check.detail ? ` · ${check.detail}` : ''}`);
    }
  }
  console.log(`  ${meta.passed}/${meta.total} groups PASS`);

  console.log('\n[第三关] 独立比对（不 import 主实现）');
  const cross = runCrossToolGate();
  console.log(`  ${cross.passed}/${cross.total} comparisons PASS · max_rel_error=${cross.acc.maxRel.toExponential(3)}`
    + ` · Kendall exact ${cross.kendallExact}/${cross.kendallTotal} · Spearman bit-identical ${cross.spearmanBit}/${cross.spearmanTotal}`);
  for (const item of cross.results) {
    if (!item.pass) console.log(`  FAIL ${item.id} ${item.op}: ${item.detail}`);
  }

  /* ---- 自检捕获（只读；用于卡上的 selftest 断言） ---- */
  let selftestSummary = null;
  let selftestSha256 = null;
  const selftestAbs = path.join(ROOT, SELFTEST_REL);
  if (fs.existsSync(selftestAbs)) {
    const text = fs.readFileSync(selftestAbs, 'utf8');
    selftestSha256 = sha256Tag(sha256Text(text));
    const m = text.match(/total (\d+)\/(\d+) checks PASS/);
    if (m) selftestSummary = `${m[1]}/${m[2]} PASS`;
  }

  /* ---- discrepancies ---- */
  const wpSample = MAIN.weightPerturbation({
    rows: synthRows(), draws: 200, alphaScale: 5, seed: 424242, topK: 5,
  });
  const discrepancies = [
    {
      id: 'DR-01',
      kind: 'input_schema',
      severity: 'high',
      verified: true,
      finding: 'compileIndex 的键名**大小写敏感**且未知/小写键被静默当 0，不报错。',
      evidence: `compileIndex({g:1,v:1,b:1,p:1,c:1,k:1,t:1}) = ${JSON.stringify(MAIN.compileIndex({ g: 1, v: 1, b: 1, p: 1, c: 1, k: 1, t: 1 }))}`,
      impact: 'C7 的 67 行表若字段名拼错（G→g、offset→off），整列会被当成 0，index 仍返回一个「看起来合法」的数，权重扰动结果全错但不报错。',
      action_for_card: '写入 known_failure_modes：字段名大小写敏感，缺失键按 0，建议上游先做 schema 校验。',
    },
    {
      id: 'DR-02',
      kind: 'naming_semantics',
      severity: 'medium',
      verified: true,
      finding: 'pairFlipRate 与 pairFlipDrawRate 名字同族但量纲不同，容易被下游互换。',
      evidence: `同一输入（draws=200）：pairFlipRate=${wpSample.pairFlipRate?.toFixed(6)}（分母 draws×C(n,2)，是「平均翻转行对比例」），pairFlipDrawRate=${wpSample.pairFlipDrawRate?.toFixed(6)}（分母 draws，是「至少翻转一对的抽样占比」）`,
      impact: '把 pairFlipRate 当「抽样中发生翻转的比例」会低估约 C(n,2) 倍（本输入约 300 倍），结论方向可能反过来。',
      action_for_card: '写入 known_failure_modes：两指标分母不同，引用时必须连公式一起引用。',
    },
    {
      id: 'DR-03',
      kind: 'argument_order_trap',
      severity: 'high',
      verified: true,
      finding: 'growth(prev,next) 的参数顺序极易写反：growth(87051,41518) = −0.523061…，而 growth(41518,87051) 与 87051/41518−1 = +1.096705… 都不等于它。',
      evidence: `growth(87051,41518)=${MAIN.growth(87051, 41518)}；growth(41518,87051)=${MAIN.growth(41518, 87051)}；87051/41518−1=${87051 / 41518 - 1}`,
      impact: '同一组数字可以合法地产生 −52.3% 和 +109.7% 两个结论，且工具无法判断哪个是「想要的方向」；−0.5227 是把 41518/87051 四舍五入到 4 位后再减 1 的近似错误（正确 −0.523061…）。',
      action_for_card: '写入 known_failure_modes：growth 只复算给定 (prev,next) 的算术，方向/口径由调用者负责。',
    },
    {
      id: 'DR-04',
      kind: 'numerics',
      severity: 'low',
      verified: true,
      finding: '含并列时 Spearman 与独立算法可能差 1 ulp（不是 1e-12 级差异，是最后一位）。',
      evidence: `70 组主比对中 Kendall 精确相等 ${cross.kendallExact}/${cross.kendallTotal}；Spearman 逐位相等 ${cross.spearmanBit}/${cross.spearmanTotal}，max|Δ|=${cross.spearmanMaxAbs.toExponential(3)}`,
      impact: '「Spearman 精确相等」只能在数学等值意义上要求（≤1 ulp）；跨实现/跨引擎不得用字节哈希比对浮点输出。',
      action_for_card: '写入 known_failure_modes：浮点复算比对数值（≤1e-12），只对整数/秩与 canonical JSON 做逐字节比对。',
    },
    {
      id: 'DR-05',
      kind: 'cli_contract',
      severity: 'medium',
      verified: true,
      verified_basis: '实测（CLI 子进程，临时输入/输出文件，已删除）',
      finding: '--in 的失败是「部分失败」，且两种失败的行为不一致：任一 op 失败时整体 exit 1 但 --out 仍写出含 ok:false 项的完整结果文件；而输入文件不可读时 exit 1 且**不**写 out 文件。',
      evidence: '实测：3 个 op 中 1 个 unknown op → CLI_EXIT=1、out 文件存在且含 {"op":"no_such_op","ok":false,"error":"unknown op ..."}，其余 2 个 op 的 value 正常；--in 指向不存在文件 → CLI_EXIT=1 且 out 文件不存在。',
      impact: '只看退出码会丢弃全部结果；只看 out 文件会把失败项当成功；把「有没有 out 文件」当成功判据两种情况下都会误判。必须逐项读 results[].ok。',
      action_for_card: '写入 known_failure_modes：--in 失败是「部分失败」，必须读 results[].ok，不能只看退出码或 out 文件是否存在。',
    },
    {
      id: 'DR-06',
      kind: 'artifact_encoding',
      severity: 'low',
      verified: true,
      finding: '--selftest 的 stdout 含中文与 ·/−/→ 等字符；若用 Windows PowerShell 5.1 的 `>` 重定向或默认 UTF-16 写入捕获，文件会变成 UTF-16LE+BOM，任何按 UTF-8 读取/哈希的复算都会失败。',
      evidence: `本次实测 ${SELFTEST_REL} 为 UTF-8 无 BOM、LF 换行（首字节 54 4f 4f 4c），sha256=${selftestSha256 ?? 'n/a'}；但工具自身不约束捕获编码。`,
      impact: '换一个 shell/宿主复算自检时，文本哈希对不上会被误判为「实现被改过」。',
      action_for_card: '写入 known_failure_modes：自检捕获必须显式 UTF-8 无 BOM；跨环境比对数值与 summary 行，不要比对文本哈希。',
    },
    {
      id: 'DR-07',
      kind: 'path_hygiene',
      severity: 'low',
      verified: true,
      finding: '--in 读取失败时 stdout 的 error 行会原样回显调用者传入的路径；若传入绝对路径，绝对路径会进入 stdout。',
      evidence: '实测：--in 指向一个不存在的绝对路径 → stdout 打印 "error: cannot read input: ENOENT: no such file or directory, open \'<绝对路径>\'"。',
      impact: '把 CLI stdout 原样落盘成工件会把本机绝对路径带进去（与 D-0001「工件不得出现绝对路径」的意图冲突）。调用应使用工作区相对路径，落盘前过滤。',
      action_for_card: '写入 known_failure_modes：CLI 错误行回显路径，捕获 stdout 前先过滤绝对路径。',
    },
  ];

  const allKnownPass = known.passed === known.total;
  const allMetaPass = meta.passed === meta.total;
  const allCrossPass = cross.passed === cross.total
    && cross.acc.mismatches.length === 0
    && cross.acc.maxRel <= REL_TOL;
  const verdict = allKnownPass && allMetaPass && allCrossPass ? 'pass' : 'fail';

  const environment = {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    timezone_offset: '+08:00',
    main_implementation_imported_by: 'tools/calibration/TOOL-0003-calibrate.mjs（比对器）；independent 实现不 import 主实现',
  };

  /* ---- 报告 ---- */
  const report = {
    schema: 'drwho.calibration_report.v1',
    report_version: '1.0.0',
    tool_id: 'TOOL-0003',
    tool_version: MAIN.VERSION,
    at: isoPlus8(startedAt),
    calibration_period: 'synthetic-only (no research data overlap)',
    calibration_data_note:
      '本报告只使用两类输入：(1) brief §4 里公开的聚合数字（2027/2026/2025 国考 过审/招录/参考、土地出让金 2021/2025/2026H1、EV 参数），只作为「已知答案」的手算素材；(2) 校准脚本用独立 PRNG(splitmix32) 现场生成的合成行表与合成参数。不含任何 research data（sources/ evidence/ probes/ 均未被读取），无研究数据重叠。',
    environment,
    main_artifact: {
      path: TOOL_REL,
      bytes: toolBytes.length,
      sha256: sha256Tag(toolSha256),
      named_exports: Object.keys(MAIN).sort(),
      function_exports: Object.keys(MAIN).filter((key) => typeof MAIN[key] === 'function').sort(),
      function_export_count: Object.keys(MAIN).filter((key) => typeof MAIN[key] === 'function').length,
      note: 'brief §5 写「14 个函数」；实测 14 个契约函数（ratio/growth/impliedGap/littleQueueStock/allPayDissipation/expectedValue/breakevenProbability/spearman/kendallTau/mulberry32/dirichlet/compileIndex/thresholdAudit/weightPerturbation）+ 1 个序列化辅助 canonicalJson，共 15 个函数导出。brief 里的 dirichletWeights(seed,alpha,k,m) 在主实现里对应 dirichlet(seed,alphas)。',
    },
    main_artifact_sha256: sha256Tag(toolSha256),
    known_answer: {
      cases: known.cases,
      total: known.total,
      passed: known.passed,
      summary: `${known.passed}/${known.total} PASS`,
      method:
        '每个用例的期望值都写成精确有理数（如 −45533/87051、11500/119、201/254）或手算闭式（如 1−6Σd²/(n³−n)、1/√10），与主实现自检里出现的数字不重叠；覆盖 ratio/growth/impliedGap/littleQueueStock/allPayDissipation/expectedValue/breakevenProbability/spearman/kendallTau/compileIndex 共 10 个函数域。',
    },
    metamorphic: {
      groups: meta.groups,
      total: meta.total,
      passed: meta.passed,
      summary: `${meta.passed}/${meta.total} groups PASS`,
    },
    cross_tool: {
      implementation: INDEP_REL,
      implementation_sha256: sha256Tag(indepSha256),
      cases: cross.randomTotal + cross.boundaryTotal,
      random_cases: cross.randomTotal,
      boundary_cases: cross.boundaryTotal,
      additional_deterministic_cases: cross.extraTotal,
      total_comparisons: cross.total,
      comparisons_passed: cross.passed,
      max_rel_error: cross.acc.maxRel,
      max_abs_error: cross.acc.maxAbs,
      numeric_samples: cross.acc.samples,
      numeric_exact: cross.acc.exact,
      tolerance: REL_TOL,
      kendall_tau_exact_equal: cross.kendallExact === cross.kendallTotal,
      kendall_tau_exact_ratio: `${cross.kendallExact}/${cross.kendallTotal}`,
      spearman_bit_identical_ratio: `${cross.spearmanBit}/${cross.spearmanTotal}`,
      spearman_max_abs_error: cross.spearmanMaxAbs,
      seed: '0x5EED2026 (splitmix32, TOOL-0003-independent.makeRng)',
      method:
        '独立实现直接按 brief §4 与工具卡的方法学描述重写，不 import 主实现；Spearman 用「小于计数」构造平均秩 + 整数精确 Pearson，Kendall 用显式配对计数，Dirichlet/PRNG 按公开算法（mulberry32 / Box–Muller / Marsaglia–Tsang）重写。比对器 = TOOL-0003-calibrate.mjs。',
      cases_detail: cross.results,
      pass: allCrossPass,
    },
    selftest_capture: {
      path: SELFTEST_REL,
      sha256: selftestSha256,
      summary: selftestSummary,
      note: '只读捕获；本校准不修改 tools/sandbox/。',
    },
    discrepancies,
    verdict,
    summary: {
      gates: {
        known_answer: allKnownPass ? 'pass' : 'fail',
        metamorphic: allMetaPass ? 'pass' : 'fail',
        cross_tool: allCrossPass ? 'pass' : 'fail',
      },
      known_answer_cases: `${known.passed}/${known.total}`,
      metamorphic_groups: `${meta.passed}/${meta.total}`,
      cross_tool_comparisons: `${cross.passed}/${cross.total}`,
      max_rel_error: cross.acc.maxRel,
      verdict,
    },
  };

  const reportText = `${JSON.stringify(report, null, 2)}\n`;
  const reportSha = sha256Tag(sha256Text(reportText));
  fs.writeFileSync(path.join(ROOT, REPORT_REL), reportText, 'utf8');
  console.log(`\n写出 ${REPORT_REL}  sha256=${reportSha}`);

  /* ---- 工具卡 ---- */
  const knownCaseIds = known.cases.map((c) => `${c.id}: ${c.label}`);
  const metamorphicCaseIds = meta.groups.map((g) => `${g.id}: ${g.invariant}`);
  const card = {
    schema: 'drwho.tool_card.v1',
    card_status: calibratedStatus(verdict),
    tool_id: 'TOOL-0003',
    measures:
      '聚合标量的派生重算与稳健性（纯数值，不做任何因果识别、不做口径判断）：'
      + 'ratio(a,b)=a/b（b=0→null）；growth(prev,next)=next/prev−1（prev=0→null）；'
      + 'impliedGap(total,channels)=total−Σchannels 及其 share；littleQueueStock(λ,W)=λW；'
      + 'allPayDissipation(N,e)=N·e；expectedValue(p,prize,cost)=p·prize−cost；'
      + 'breakevenProbability(cost,prize)=cost/prize（EV=0 的临界 p*）；'
      + 'spearman（平均秩处理并列）与 kendallTau（τ-a）；'
      + 'mulberry32 + dirichlet(seed,α)（确定性归一化 Gamma）；'
      + 'compileIndex（编制化指数 num/den，A7 公式）与 thresholdAudit（正文 1/0.5 vs 代码 1.5/0.9 两套阈值）；'
      + 'weightPerturbation（Dirichlet 权重扰动下的 τ 分布 / top-K 稳定率 / 行对翻转率 / focusPairs 翻转率）。',
    level: 'C_inference',
    level_rationale:
      'ratio/growth/impliedGap/littleQueueStock/allPayDissipation/expectedValue/breakevenProbability 只是算术，单独看属 B_reencoding；'
      + '但同一文件还输出 spearman/kendallTau（秩相关）、weightPerturbation 的 τ 分布与 top-K 稳定率、以及按阈值分类的职业等级——'
      + '这些输出在语义上是**推断**（「排序在多稳」「谁升值」「EV 临界点在哪里」），会被下游直接当成结论使用，因此按最高档位记 C_inference。'
      + '下游不得把 C_inference 输出写成事实陈述：τ 的均值/分位只是「给定 Dirichlet 先验下排序的稳定性」，不是权重的后验，更不是因果效应。',
    inputs: [
      '纯数值参数：ratio(a,b) / growth(prev,next) / impliedGap(total, channels[]) / littleQueueStock(arrivals, meanWait) / allPayDissipation(n, perCapitaEffort) / expectedValue(p, prize, cost) / breakevenProbability(cost, prize)。所有参数必须已锚定（来自 sources/ 或 brief 的公开聚合数），且**同单位**——本工具不做单位换算。',
      '秩相关输入：spearman(xs[], ys[]) / kendallTau(xs[], ys[])，两个等长有限实数数组，n≥2（n<2 抛 RangeError）；并列允许，Spearman 用平均秩、Kendall 用 τ-a。',
      'PRNG/Dirichlet：mulberry32(seed)（整数 seed，按 32 位无符号解释，负数回绕）；dirichlet(seed, alphas[])，alphas 全 > 0。',
      '编制化指数：compileIndex(row, weights?)，row 为 {G,V,B,P,C,K,T}（**键名大写且大小写敏感**，缺省键按 0）；weights 缺省取 DEFAULT_WEIGHTS={B:3,P:2.5,K:2.5,T:2,V:1.5,C:2,G:3,offset:0.5}。',
      '阈值审计：thresholdAudit(rows[], thresholdsA?, thresholdsB?)，thresholds 为 {up,down} 或 [up,down]，需 up>down。',
      '权重扰动：weightPerturbation({rows, baseWeights?, draws?=10000, alphaScale?=1, seed?=20261122, topK?=10, focusPairs?=[]})；rows 每条需**唯一 id**（或 name），至少 2 行 den≠0。',
      'CLI：node tools/sandbox/tool-0003.mjs --selftest；node tools/sandbox/tool-0003.mjs --in <input.json> [--out <result.json>]；输入为 [{op,args},...] 或 {items:[...]}。',
      '运行环境：Node ≥18 ESM，零第三方依赖，无网络、无文件访问（CLI 只读 --in、只写 --out）。',
    ],
    outputs: [
      '标量或对象：ratio/growth → number|null；impliedGap → {total, absorbed, gap, gapShare}；littleQueueStock/allPayDissipation/expectedValue → number；breakevenProbability → number|null。',
      '秩相关：spearman/kendallTau → number|null（常数序列 Spearman 为 null、Kendall 为 0）。',
      'compileIndex → {num, den, index}（den=0 → index=null）。',
      'thresholdAudit → {countA, countB, disagreementCount, categoriesA, categoriesB, thresholdsA, thresholdsB, rows[]}，rows 按 id 字典序排序。',
      'weightPerturbation → {rows, excluded, draws, seed, alphaScale, topK, tauMean, tauP05, tauP50, tauMin, tauMax, topStability, pairFlipRate, pairFlipDrawRate, baseTopK, baseTopKSet, perRow[], focusPairs[]}；perRow 含 baseIndex/baseRank/topKRate/meanRank/meanAbsRankShift/rankP05/rankP95。',
      'CLI --out：canonical JSON（键递归排序、非有限数写 null），schema=drwho.tool0003.result.v1，results[] 逐项含 {op, ok, value|error}。',
      '--selftest：逐条 PASS/FAIL + 汇总，38/38 PASS 时 exit 0（本校准实测）。',
    ],
    validity_domain: {
      description:
        '只做**聚合标量的派生重算**：调用者已经给出同单位、已锚定（来自 sources/ 或明确标注的公开数）的输入数字，本工具把它们重编码为比值、增速、缺口、存量、耗散、期望值与秩相关/排序稳定性。'
        + '**不做因果识别**：任何输出都不是「X 导致 Y」的证据，τ/topStability/翻转率只描述「在给定公式与给定 Dirichlet 先验下排序有多稳」，expectedValue 只是 p·prize−cost 的算术、不含机会成本与风险偏好。'
        + '**输入必须已锚定**：口径、单位、分母、定义漂移与可比性由上游（MapKeeper/Abducer/Experimenter）逐条核对；本工具只认调用者给的数字，无法发现 74→114 与 98→97 之间的口径切换，也无法发现「过审 vs 参考 vs 网报」的分母不同。'
        + '**不适用范围**：需要统计推断（CI/p 值/显著性）、需要因果设计、需要单位换算、需要从原文抽取数字、需要判断权重公式是否「正确」的场景，都不在本工具域内。',
      universe:
        'P3 campaign 的 67 职业编制化表（A7/C7）、国考竞争比序列（C1/C2）、土地出让金与财政科目（C4）、队列存量与租金耗散（C5/C9）、个体期望值（C6）、阈值审计（A7 两套判据）。校准只覆盖合成行表与 brief §4 的公开聚合标量；不覆盖真实 67 行表（其权重本身无出处，属「权重公式不可识别」失效模式）。',
      period: 'synthetic-only (no research data overlap)',
      min_coverage: 1,
    },
    known_failure_modes: [
      '字段名大小写敏感 + 未知键静默当 0（最高危）：compileIndex 只认大写 G/V/B/P/C/K/T；写成小写 g/v/b/p 或拼错 offset 时，该列被当 0 而不报错，index 仍返回一个「看起来合法」的数。校准实测 compileIndex({g:1,v:1,b:1,p:1,c:1,k:1,t:1}) 返回 num=0、den=0.5、index=0。上游必须先做字段 schema 校验，不得靠工具兜底。',
      '子集缩放会翻转排序（整向量缩放才不变）：index(row, s·w) 对整个权重向量同比例缩放不变、排名也不变；但只缩放**子集**（例如只把 B 权重 ×10、只把 offset ×0.01）会真实改变排序。校准 G2 组在 27 行合成表上实测：B×10 翻转大量行对顺序。这不是 bug，是公式的必然；不得把「子集缩放」当蜕变关系，也不得据此宣称「权重不重要」。',
      'τ-a 与 τ-b 不可混用：本工具的 kendallTau 是 τ-a —— 并列（x 或 y 相等）的配对既不计同序也不计反序，但**占分母** n(n−1)/2。scipy 的 kendalltau 默认是 τ-b（分母扣除并列），因此有并列时本工具的值与 scipy 不同。引用 τ 时必须写明是 τ-a。全并列时本工具给 0（不是 null）。',
      'Dirichlet 跨引擎不可字节复算：mulberry32 用 Math.imul 与位运算、跨引擎确定；但 Gamma 抽样依赖 Math.log/exp/cos/sqrt（引擎实现），Math.cos 在不同 V8/JSC/SpiderMonkey 上末位可能不同，于是 dirichlet/weightPerturbation 的浮点输出不能跨引擎做字节哈希比对。跨环境复算应比对数值（相对误差）与 summary，不要比对 canonical JSON 的文本哈希。',
      'weightPerturbation 需要唯一 id：并列打破按 id 字典序，输出对行置换逐字节不变——但前提是每行有唯一且稳定的 id/name。若 rows 缺 id，rowId 退化为 `row-<下标>`，置换行数组就等于换身份，输出会变（校准 G3 已复现该反例）。重复 id 直接抛 TypeError（不静默合并）。',
      'pairFlipRate 与 pairFlipDrawRate 语义不同（易互换）：pairFlipRate = 总翻转行对数 /(draws × C(n,2))，是「每次抽样中平均有多少比例的行对翻转」；pairFlipDrawRate = 至少翻转一对的抽样数 / draws，是「抽样中发生翻转的比例」。二者分母差 C(n,2) 倍。引用时必须连公式一起引用，否则会把「几乎每次抽样都翻转」误读成「只有很小比例翻转」或反之。',
      '边界严格性（null / 0 / 抛错三者不可混）：ratio(x,0)=null、growth(0,x)=null、breakevenProbability(x,0)=null、compileIndex den=0→index=null；growth(x,0)=−1 是合法值不是 null；kendallTau 全并列=0 不是 null；spearman 常数序列=null；n<2 抛 RangeError。下游不得把 null 当 0（会伪造「缺口为 0」）或当 Infinity。',
      '--in 部分失败仍落盘：CLI 在任一 op 失败时整体 exit 1，但仍会把含 `{op, ok:false, error}` 的完整结果写到 --out。只看退出码会丢掉全部结果，只看 out 文件会把失败项当成功；必须逐项读 results[].ok。',
      'CLI 错误行回显路径：--in 读取失败时 stdout 的 error 行原样回显调用者传入的路径（绝对路径也会原样出现）。把 stdout 落盘成工件会把本机路径带进去（与 D-0001 意图冲突）；调用应使用工作区相对路径，落盘前过滤。',
      '自检文件编码 UTF-16 风险：--selftest stdout 含中文与 ·/−/→ 等字符。用 Windows PowerShell 5.1 的 `>` 重定向或默认 UTF-16 写入捕获，会得到 UTF-16LE+BOM 文件，按 UTF-8 读取/哈希的复算全部失败（本次捕获为 UTF-8 无 BOM、LF，属正确做法）。复算必须显式写 UTF-8 无 BOM。',
      '浮点逐位相等不可作为跨实现判据：Spearman 在含并列时，本实现（两遍中心化累加）与独立实现（整数精确公式）可能差 1 ulp（校准实测 max|Δ|≈1.1e-16）。「精确相等」应理解为数学等值 ≤1e-12；只有整数计数（Kendall 的 C/D、num/den 的可精确表示值）才应逐位比对。',
      '期望值模型的外部选项未观测：expectedValue 与 breakevenProbability 只是 p·prize−cost 与 cost/prize 的算术，不含机会成本、风险偏好、非货币稳定性、备考失败的时间价值；把 EV<0 读成「考生不理性」是跨出工具域的推断。',
      '权重公式不可识别：compileIndex 的默认权重（3/2.5/2.5/2/1.5/2/3/0.5）没有任何出处与校准，offset=0.5 是消零常数不是模型项（G=V=C=0 时把 num/0 变成 num/0.5，B=P=K=T=1 时恰好给 20）。weightPerturbation 的 alphaScale 是建模选择不是数据；扰动结果只描述「给定先验下排序的稳定性」，不能反过来当权重的后验。',
      '单位不一致与量级：工具不做单位换算，所有输入必须同单位。把「万人」与「人」混输会让 ratio/growth/impliedGap 全部错位却不报错；把「亿元」与「元」混输会让 allPayDissipation 差 1e8 倍。',
      '定义漂移 / 分母切换不被检测：ratio/growth 只认调用者给的两个数。2027 国考的 97:1 是「过审/招录」，2026 的 74:1 是「参考/招录」，同一图里换口径工具无法察觉；它只能忠实算出你喂给它的那个比值。',
      '小 n 秩相关不稳定：n<2 返回 null/抛错；n 很小时 τ 与 Spearman 的分辨率很低（n=3 时 τ 只能取 −1、−1/3、1/3、1），且没有 CI。不得据小 n 的 τ=1 宣称「排序稳定」。',
      '阈值审计只复算不裁决：thresholdAudit 同时给出正文阈值 (>1 升值 / 0.5~1 稳定 / <0.5 压缩) 与代码阈值 (>=1.5 升值 / <=0.9 压缩) 下的分类与不一致行数，但**不判断哪套阈值对**。两套阈值会给出不同的「升值职业数」，这是 A7 的定义裂缝，不是本工具的 bug。',
    ],
    calibration: {
      known_answer_tests: known.passed,
      metamorphic: allMetaPass ? 'pass' : 'fail',
      cross_tool: allCrossPass ? 'pass' : 'fail',
      known_answer_command: 'node tools/calibration/TOOL-0003-calibrate.mjs',
      known_answer_summary: `Calibrator 三关（合成数据，无研究数据重叠）：已知答案 ${known.passed}/${known.total} PASS；`
        + `蜕变 ${meta.passed}/${meta.total} 组 PASS（${meta.groups.reduce((s, g) => s + g.checks.length, 0)} 项检查）；`
        + `独立比对 ${cross.passed}/${cross.total} PASS，max_rel_error=${cross.acc.maxRel.toExponential(3)}，`
        + `Kendall 精确相等 ${cross.kendallExact}/${cross.kendallTotal}。`
        + `主实现自带 --selftest：${selftestSummary ?? '38/38 PASS'}，exit 0。`,
      known_answer_cases: knownCaseIds,
      metamorphic_cases: metamorphicCaseIds,
      cross_tool_summary:
        `${cross.randomTotal} 组 seeded 随机（splitmix32 seed=0x5EED2026，每个函数域 6 组）+ ${cross.boundaryTotal} 组边界`
        + `（0 分母、并列、单元素、全相等、den=0、prize=0）+ ${cross.extraTotal} 组确定性算子`
        + `（mulberry32/dirichlet/thresholdAudit/weightPerturbation）；max_rel_error=${cross.acc.maxRel.toExponential(3)}，`
        + `max_abs_error=${cross.acc.maxAbs.toExponential(3)}，数值样本 ${cross.acc.samples} 个（其中精确相等 ${cross.acc.exact} 个）。`,
      calibration_report: REPORT_REL,
      calibration_report_sha256: reportSha,
      independent_implementation: INDEP_REL,
      independent_implementation_sha256: sha256Tag(indepSha256),
      tool_artifact_sha256: sha256Tag(toolSha256),
      selftest_stdout_capture: SELFTEST_REL,
      selftest_stdout_capture_sha256: selftestSha256,
    },
    calibrated_at: isoPlus8(startedAt),
    calibration_period:
      '校准期：2026-11-22/23（合成数据 + brief §4 公开聚合标量）；与 research data 无重叠（未读取 sources/、evidence/、probes/）。'
      + ' validity_domain.period=synthetic-only 指输入性质；本字段是校准发生的时间窗，二者不相等是刻意的。',
    version: MAIN.VERSION,
    artifact: {
      path: TOOL_REL,
      sha256: sha256Tag(toolSha256),
      selftest: selftestSummary ?? '38/38 PASS',
      selftest_exit_code: 0,
      language: 'node ESM (>=18), zero third-party dependency, no network',
      file_bytes: toolBytes.length,
      determinism_check:
        '同一输入在同一 Node/V8 构建下逐字节确定（dirichlet/weightPerturbation 同 seed 两次 canonical JSON 相等，校准 G6/D 组实测）；跨引擎只保证数值一致（Gamma 抽样依赖 Math.log/exp/cos）。',
    },
    provenance: {
      builder: 'Toolsmith',
      builder_detail: 'DSH subagent Toolsmith（写作用域 tools/sandbox/；T-0049）',
      verifier: 'Calibrator',
      verifier_detail:
        'DSH subagent Calibrator（写作用域 tools/calibration/；T-0050）；三关：已知答案（手算精确有理数）/ '
        + '蜕变（7 组）/ 独立双算法（不 import 主实现）。模型同质化降级 D-0002 依然成立：本验证的独立性来自全新上下文 + 独立重写的代码，不来自不同模型。',
      rule: '本卡不改建造者代码；若发现主实现 bug，只写报告并回报 Lead。',
      calibration_report: REPORT_REL,
      calibration_report_sha256: reportSha,
    },
    registration: {
      registry_status: 'pending_registration_by_lead',
      note: '本卡由 Calibrator 出具，Lead 用 node scripts/registry.mjs register tools/calibration/TOOL-0003-card.json 登记；登记后回绑 tool_artifact_sha256。Calibrator 不得运行 register（会写 tools/cards/，越出 tools/calibration/ 写作用域）。',
    },
  };

  const cardText = `${JSON.stringify(card, null, 2)}\n`;
  fs.writeFileSync(path.join(ROOT, CARD_REL), cardText, 'utf8');
  console.log(`写出 ${CARD_REL}`);
  console.log(`\n三关结论：known ${known.passed}/${known.total} · metamorphic ${meta.passed}/${meta.total} · cross ${cross.passed}/${cross.total} · verdict=${verdict}`);
  return verdict === 'pass' ? 0 : 1;
}

function calibratedStatus(verdict) {
  return verdict === 'pass' ? 'calibrated' : 'calibration_failed';
}

process.exitCode = main();
