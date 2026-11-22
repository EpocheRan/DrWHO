#!/usr/bin/env node
/**
 * TOOL-0001 三关校准器（Calibrator）
 * =================================
 *
 * 对 `tools/sandbox/tool-0001.mjs` 执行：
 *   第一关 已知答案（闭式/教科书推导，全部实际调用主实现重算）
 *   第二关 蜕变（行标签互换、四格同乘常数、k=1 退化、I² 边界、研究顺序置换）
 *   第三关 独立双算法交叉比对（TOOL-0001-independent.mjs，不 import 主实现）
 *
 * 产出（只写 tools/calibration/）：
 *   TOOL-0001-report.json   三关逐项报告
 *   TOOL-0001-card.json     可用于 scripts/registry.mjs register 的最终工具卡
 *
 * 本脚本不修改 tools/sandbox/ 下任何字节；工具工件哈希在运行开始与结束各算一次，
 * 若中途被改动则拒绝出报告（防止校准对象漂移）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as main from '../sandbox/tool-0001.mjs';
import * as ind from './TOOL-0001-independent.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const TOOL_REL = 'tools/sandbox/tool-0001.mjs';
const TOOL_ABS = path.join(ROOT, TOOL_REL);
const REPORT_REL = 'tools/calibration/TOOL-0001-report.json';
const CARD_REL = 'tools/calibration/TOOL-0001-card.json';

const sha256Bytes = (buf) => 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
const TOOL_SHA256_BEFORE = sha256Bytes(fs.readFileSync(TOOL_ABS));
const TOOL_BYTES = fs.statSync(TOOL_ABS).size;

/** 本地 +08:00 时间戳（本 campaign 的记账时区）。 */
function nowIsoShanghai() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().replace(/\.\d{3}Z$/, '+08:00');
}
const CALIBRATED_AT = nowIsoShanghai();
const CALIBRATION_PERIOD = 'synthetic-only (no research data overlap)';
const REL_TOL = 1e-9;
const FISHER_ABS_TOL = 1e-12;
const Z = 1.959963984540054;

const relDiff = (a, b) => {
  if (typeof a !== 'number' || !Number.isFinite(a) || typeof b !== 'number' || !Number.isFinite(b)) return Infinity;
  const d = Math.abs(a - b);
  if (d === 0) return 0;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return scale === 0 ? 0 : d / scale;
};

function caseBuilder(id, name, input, derivation) {
  const checks = [];
  const c = {
    id,
    name,
    input,
    derivation,
    checks,
    pass: true,
    conclusion: 'pass',
    num(label, actual, reference, tolerance = REL_TOL) {
      const rd = relDiff(actual, reference);
      const ok = Number.isFinite(actual) && Number.isFinite(reference) &&
        (rd <= tolerance || Math.abs(actual - reference) <= 1e-12);
      checks.push({ label, actual, reference, rel_diff: rd, tolerance: { rel: tolerance }, pass: ok });
      return ok;
    },
    absd(label, actual, reference, tolerance) {
      const ad = Math.abs(actual - reference);
      const ok = Number.isFinite(actual) && Number.isFinite(reference) && ad <= tolerance;
      checks.push({ label, actual, reference, abs_diff: ad, tolerance: { abs: tolerance }, pass: ok });
      return ok;
    },
    eq(label, actual, reference) {
      const ok = JSON.stringify(actual) === JSON.stringify(reference);
      checks.push({ label, actual, reference, pass: ok });
      return ok;
    },
    truth(label, actual) {
      const ok = actual === true;
      checks.push({ label, actual, reference: true, pass: ok });
      return ok;
    },
    finish() {
      c.pass = checks.length > 0 && checks.every((x) => x.pass);
      c.conclusion = c.pass ? 'pass' : 'fail';
      return c;
    },
  };
  return c;
}

/* ====================================================================== *
 * 第一关：已知答案
 * ====================================================================== */

function wilsonClosedForm(n, k) {
  const z2 = Z * Z;
  const p = k / n;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return [center - half, center + half];
}

function buildKnownAnswerGate() {
  const cases = [];

  /* K01 — Fisher [3,1;1,3] = 34/70（R fisher.test 口径） */
  {
    const c = caseBuilder('K01', 'Fisher exact two-sided p for [3,1;1,3] = 34/70',
      { a: 3, b: 1, c: 1, d: 3 },
      'C(8,4)=70; P(X=x)=C(4,x)^2/70 = [1,16,36,16,1]/70; observed x=3 -> 16/70; ' +
      'two-sided = (1+16+16+1)/70 = 34/70 = 0.4857142857142857; p_less=69/70; p_greater=17/70.');
    const t = main.fisherExact2x2(3, 1, 1, 3);
    c.absd('p_two_sided = 34/70', t.p_two_sided, 34 / 70, FISHER_ABS_TOL);
    c.absd('p_less = 69/70', t.p_less, 69 / 70, FISHER_ABS_TOL);
    c.absd('p_greater = 17/70', t.p_greater, 17 / 70, FISHER_ABS_TOL);
    c.eq('exact path metadata', t.method, 'hypergeometric-exact-bigint');
    c.eq('exact fraction numerator', t.exact && t.exact.numerator, '34');
    c.eq('exact fraction denominator', t.exact && t.exact.denominator, '70');
    c.truth('p_two_sided is finite', Number.isFinite(t.p_two_sided));
    cases.push(c.finish());
  }

  /* K02 — Fisher [5,0;0,5] = (1+1)/252 = 1/126 */
  {
    const c = caseBuilder('K02', 'Fisher exact two-sided p for [5,0;0,5] = 1/126',
      { a: 5, b: 0, c: 0, d: 5 },
      'C(10,5)=252; P(X=x)=C(5,x)^2/252; observed x=5 -> 1/252; two-sided=(1+1)/252=2/252=1/126; ' +
      'p_less=1; p_greater=1/252.');
    const t = main.fisherExact2x2(5, 0, 0, 5);
    c.absd('p_two_sided = 1/126', t.p_two_sided, 1 / 126, FISHER_ABS_TOL);
    c.absd('p_less = 1', t.p_less, 1, FISHER_ABS_TOL);
    c.absd('p_greater = 1/252', t.p_greater, 1 / 252, FISHER_ABS_TOL);
    c.eq('exact fraction numerator', t.exact && t.exact.numerator, '2');
    c.eq('exact fraction denominator', t.exact && t.exact.denominator, '252');
    cases.push(c.finish());
  }

  /* K03 — Fisher [1,1;1,1] = 1（四张表等概率 1/4，全部 ≤ 观测概率） */
  {
    const c = caseBuilder('K03', 'Fisher exact two-sided p for [1,1;1,1] = 1',
      { a: 1, b: 1, c: 1, d: 1 },
      'C(4,2)=6; P(X=x)=C(2,x)^2/6=[1,4,1]/6; observed x=1 -> 4/6; every term <= 4/6 -> p_two=1; ' +
      'p_less=p_greater=5/6.');
    const t = main.fisherExact2x2(1, 1, 1, 1);
    c.absd('p_two_sided = 1', t.p_two_sided, 1, FISHER_ABS_TOL);
    c.absd('p_less = 5/6', t.p_less, 5 / 6, FISHER_ABS_TOL);
    c.absd('p_greater = 5/6', t.p_greater, 5 / 6, FISHER_ABS_TOL);
    cases.push(c.finish());
  }

  /* K04 — Wilson n=100,k=50（教科书 0.4038–0.5962，闭式交叉推导） */
  {
    const c = caseBuilder('K04', 'Wilson 95% CI for n=100,k=50 = [0.4038315304, 0.5961684696]',
      { n: 100, k: 50 },
      'Wilson score interval, z=qnorm(0.975)=1.959963984540054; center=(p+z^2/2n)/(1+z^2/n)=0.5; ' +
      'half=z*sqrt(p(1-p)/n+z^2/4n^2)/(1+z^2/n)=0.0961684696; CI=[0.4038315304,0.5961684696].');
    const ci = main.wilsonInterval(100, 50);
    const closed = wilsonClosedForm(100, 50);
    c.absd('lower = 0.4038315304 (textbook)', ci[0], 0.4038315304, 1e-9);
    c.absd('upper = 0.5961684696 (textbook)', ci[1], 0.5961684696, 1e-9);
    c.num('lower matches closed-form Wilson', ci[0], closed[0], 1e-12);
    c.num('upper matches closed-form Wilson', ci[1], closed[1], 1e-12);
    c.absd('interval symmetric about 0.5', ci[0] + ci[1], 1, 1e-15);
    cases.push(c.finish());
  }

  /* K05 — 零事件 Wilson n=100,k=0 = [0, z^2/(n+z^2)] */
  {
    const z2 = Z * Z;
    const expectedUpper = z2 / (100 + z2);
    const c = caseBuilder('K05', 'Wilson 95% CI for n=100,k=0 = [0, 0.0369934982]',
      { n: 100, k: 0 },
      'p=0 -> center=half=z^2/(2n+z^2); CI=[0, z^2/(n+z^2)]; z^2=3.841458820694124; ' +
      'upper=3.841458820694124/103.841458820694124=0.0369934982.');
    const ci = main.wilsonInterval(100, 0);
    c.absd('lower bound = 0 exactly', ci[0], 0, 0);
    c.absd('upper = z^2/(n+z^2)', ci[1], expectedUpper, 1e-15);
    c.absd('upper = 0.0369934982 (textbook)', ci[1], 0.0369934982, 1e-9);
    cases.push(c.finish());
  }

  /* K06 — k=n 的对称边界 Wilson n=100,k=100 */
  {
    const z2 = Z * Z;
    const expectedLower = 1 - z2 / (100 + z2);
    const c = caseBuilder('K06', 'Wilson 95% CI for n=100,k=100 = [0.9630065018, 1]',
      { n: 100, k: 100 },
      'k=n 是 k=0 的镜像：upper 精确为 1，lower=1−z^2/(n+z^2)=0.9630065018。');
    const ci = main.wilsonInterval(100, 100);
    c.absd('lower = 1 - z^2/(n+z^2)', ci[0], expectedLower, 1e-15);
    c.absd('lower = 0.9630065018 (textbook mirror)', ci[0], 0.9630065018, 1e-9);
    c.absd('upper bound = 1 exactly', ci[1], 1, 0);
    cases.push(c.finish());
  }

  /* K07 — RR / OR / RD 已知答案 */
  {
    const c = caseBuilder('K07', 'RR/OR/RD for a=10,b=90,c=5,d=95 = 2 / 19/9 / 0.05',
      { a: 10, b: 90, c: 5, d: 95 },
      'p1=10/100=0.1, p2=5/100=0.05; RR=0.1/0.05=2; OR=(10*95)/(90*5)=950/450=19/9; RD=0.1-0.05=0.05.');
    const s = main.analyzeStudy({ study: 'K07', a: 10, b: 90, c: 5, d: 95 });
    c.num('RR = 2', s.rr.estimate, 2, 1e-12);
    c.num('OR = 19/9', s.or.estimate, 19 / 9, 1e-12);
    c.num('RD = 0.05', s.rd.estimate, 0.05, 1e-15);
    c.eq('RR status ok', s.rr.status, 'ok');
    c.eq('OR status ok', s.or.status, 'ok');
    c.truth('no zero-cell flag', !s.flags.some((f) => f.startsWith('zero_cell_')));
    cases.push(c.finish());
  }

  /* K08 — RD Wald CI */
  {
    const c = caseBuilder('K08', 'RD Wald 95% CI for a=10,b=90,c=5,d=95',
      { a: 10, b: 90, c: 5, d: 95 },
      'se=sqrt(0.1*0.9/100 + 0.05*0.95/100)=sqrt(0.001375)=0.0370809924; ' +
      'CI=0.05 ± 1.95996398454*0.0370809924 = [-0.0226774097, 0.1226774097].');
    const s = main.analyzeStudy({ study: 'K08', a: 10, b: 90, c: 5, d: 95 });
    const se = Math.sqrt(0.1 * 0.9 / 100 + 0.05 * 0.95 / 100);
    c.num('RD se = sqrt(0.001375)', s.rd.se, se, 1e-12);
    c.absd('RD se = 0.0370809924', s.rd.se, 0.0370809924, 1e-9);
    c.num('RD CI lower', s.rd.ci95[0], 0.05 - Z * se, 1e-12);
    c.num('RD CI upper', s.rd.ci95[1], 0.05 + Z * se, 1e-12);
    c.absd('RD CI lower = -0.0226774097', s.rd.ci95[0], -0.0226774097, 1e-9);
    c.absd('RD CI upper = 0.1226774097', s.rd.ci95[1], 0.1226774097, 1e-9);
    cases.push(c.finish());
  }

  /* K09 — RR 对数 CI */
  {
    const c = caseBuilder('K09', 'RR log 95% CI for a=10,b=90,c=5,d=95',
      { a: 10, b: 90, c: 5, d: 95 },
      'se=sqrt(1/10-1/100+1/5-1/100)=sqrt(0.28)=0.5291502622; ' +
      'CI=exp(ln 2 ± z*se)=[0.708344, 5.647...]（由闭式算出）。');
    const s = main.analyzeStudy({ study: 'K09', a: 10, b: 90, c: 5, d: 95 });
    const se = Math.sqrt(1 / 10 - 1 / 100 + 1 / 5 - 1 / 100);
    c.num('RR log se = sqrt(0.28)', s.rr.log_se, se, 1e-12);
    c.num('RR CI lower', s.rr.ci95[0], Math.exp(Math.log(2) - Z * se), 1e-12);
    c.num('RR CI upper', s.rr.ci95[1], Math.exp(Math.log(2) + Z * se), 1e-12);
    cases.push(c.finish());
  }

  /* K10 — OR 对数 CI */
  {
    const c = caseBuilder('K10', 'OR log 95% CI for a=10,b=90,c=5,d=95',
      { a: 10, b: 90, c: 5, d: 95 },
      'se=sqrt(1/10+1/90+1/5+1/95)=sqrt(55/171)=0.567130...; CI=exp(ln(19/9) ± z*se)。');
    const s = main.analyzeStudy({ study: 'K10', a: 10, b: 90, c: 5, d: 95 });
    const se = Math.sqrt(1 / 10 + 1 / 90 + 1 / 5 + 1 / 95);
    c.num('OR log se = sqrt(55/171)', s.or.log_se, se, 1e-12);
    c.num('OR CI lower', s.or.ci95[0], Math.exp(Math.log(19 / 9) - Z * se), 1e-12);
    c.num('OR CI upper', s.or.ci95[1], Math.exp(Math.log(19 / 9) + Z * se), 1e-12);
    cases.push(c.finish());
  }

  /* K11 — 零单元格 b=0：OR=Infinity，但 RR 仍有限 */
  {
    const c = caseBuilder('K11', 'zero cell b=0: OR=Infinity (never silent 0), RR stays finite = 20',
      { a: 10, b: 0, c: 5, d: 95 },
      'n1=10,p1=1;n2=100,p2=0.05; OR 分母 b*c=0 且分子 950>0 -> Infinity（estimate=null,label=Infinity）; ' +
      'RR=1/0.05=20 仍然有限；RD=0.95 有限。flags 必须含 zero_cell_b。');
    const s = main.analyzeStudy({ study: 'K11', a: 10, b: 0, c: 5, d: 95 });
    c.eq('OR status = infinite', s.or.status, 'infinite');
    c.eq('OR estimate = null (not 0)', s.or.estimate, null);
    c.eq('OR label = Infinity', s.or.estimate_label, 'Infinity');
    c.truth('OR flags contain zero_cell_b', s.or.flags.includes('zero_cell_b'));
    c.num('RR stays finite = 20', s.rr.estimate, 20, 1e-12);
    c.eq('RR status ok', s.rr.status, 'ok');
    c.num('RD = 0.95', s.rd.estimate, 0.95, 1e-15);
    c.truth('study flags contain zero_cell_b', s.flags.includes('zero_cell_b'));
    cases.push(c.finish());
  }

  /* K12 — 零单元格 c=0：RR 与 OR 均为 Infinity，RD 仍有限 */
  {
    const c = caseBuilder('K12', 'zero cell c=0: RR=Infinity and OR=Infinity, RD = 0.1 finite',
      { a: 10, b: 90, c: 0, d: 95 },
      'p2=0, p1=0.1 -> RR 无上界 -> Infinity；OR 分母 b*c=0 -> Infinity；RD=0.1 仍有限且有限 se。');
    const s = main.analyzeStudy({ study: 'K12', a: 10, b: 90, c: 0, d: 95 });
    c.eq('RR status = infinite', s.rr.status, 'infinite');
    c.eq('RR estimate = null', s.rr.estimate, null);
    c.eq('RR label = Infinity', s.rr.estimate_label, 'Infinity');
    c.eq('OR status = infinite', s.or.status, 'infinite');
    c.eq('OR label = Infinity', s.or.estimate_label, 'Infinity');
    c.num('RD = 0.1', s.rd.estimate, 0.1, 1e-15);
    c.truth('RR flags contain zero_cell_c', s.rr.flags.includes('zero_cell_c'));
    cases.push(c.finish());
  }

  /* K13 — 零单元格 a=0：合法的 0，不是无穷，且对数 CI 未定义 */
  {
    const c = caseBuilder('K13', 'zero cell a=0: RR=0 and OR=0 legitimately (status=zero), not Infinity',
      { a: 0, b: 10, c: 1, d: 9 },
      'p1=0 -> RR=0 合法（status="zero"，estimate=0，flag zero_cell_a，log_ci_undefined）；' +
      'OR 分子 a*d=0 且分母 b*c=10>0 -> OR=0；RD=-0.1。');
    const s = main.analyzeStudy({ study: 'K13', a: 0, b: 10, c: 1, d: 9 });
    c.eq('RR status = zero', s.rr.status, 'zero');
    c.eq('RR estimate = 0', s.rr.estimate, 0);
    c.truth('RR flags contain zero_cell_a', s.rr.flags.includes('zero_cell_a'));
    c.truth('RR flags contain log_ci_undefined', s.rr.flags.includes('log_ci_undefined'));
    c.eq('OR status = zero', s.or.status, 'zero');
    c.eq('OR estimate = 0', s.or.estimate, 0);
    c.num('RD = -0.1', s.rd.estimate, -0.1, 1e-15);
    cases.push(c.finish());
  }

  /* K14 — 两研究 MH 合并手算对照 */
  {
    const studies = [
      { study: 'A', a: 10, b: 90, c: 20, d: 80 },
      { study: 'B', a: 80, b: 20, c: 50, d: 50 },
    ];
    const c = caseBuilder('K14', 'two-study MH OR=12/7, RBG variance, MH RR=9/7 (hand derivation)',
      { studies },
      'both N=200; sumR=4+20=24, sumS=9+5=14 -> OR_MH=12/7; ' +
      'RBG var=14.8/1152+16.5/672+6.7/392=0.0544926304; ' +
      'sumR_rr=45, sumS_rr=35 -> RR_MH=9/7; Var(ln RR)=19/1575.');
    const p = main.computeResult(studies).results.pooled;
    const expectedOrVar = 14.8 / 1152 + 16.5 / 672 + 6.7 / 392;
    c.eq('mh_or.status ok', p.mh_or.status, 'ok');
    c.num('MH OR = 12/7', p.mh_or.estimate, 12 / 7, 1e-12);
    c.num('MH OR RBG log variance', p.mh_or.log_variance, expectedOrVar, 1e-9);
    c.eq('mh_rr.status ok', p.mh_rr.status, 'ok');
    c.num('MH RR = 9/7', p.mh_rr.estimate, 9 / 7, 1e-12);
    c.num('MH RR log variance = 19/1575', p.mh_rr.log_variance, 19 / 1575, 1e-12);
    cases.push(c.finish());
  }

  /* K15 — Cochran Q / I² 手算对照 */
  {
    const studies = [
      { study: 'A', a: 10, b: 90, c: 20, d: 80 },
      { study: 'B', a: 80, b: 20, c: 50, d: 50 },
    ];
    const c = caseBuilder('K15', 'two-study Cochran Q=17.5004960814 and I²=0.9428587627 (hand derivation)',
      { studies },
      'w_A=144/25, w_B=400/41, lnORMH=ln(12/7); dA=ln(4/9)-ln(12/7), dB=ln4-ln(12/7); ' +
      'Q=wA*dA^2+wB*dB^2=17.5004960814; df=1; I²=(Q-1)/Q=0.9428587627.');
    const p = main.computeResult(studies).results.pooled;
    const qExpected = (144 / 25) * (Math.log(4 / 9) - Math.log(12 / 7)) ** 2 +
      (400 / 41) * (Math.log(4) - Math.log(12 / 7)) ** 2;
    c.eq('heterogeneity status ok', p.heterogeneity_or.status, 'ok');
    c.num('Cochran Q = 17.5004960814', p.heterogeneity_or.q, qExpected, 1e-9);
    c.num('Q = 17.5004960814 (rounded hand value)', p.heterogeneity_or.q, 17.5004960814, 1e-6);
    c.eq('df = k-1 = 1', p.heterogeneity_or.df, 1);
    c.num('I² = 0.9428587627', p.heterogeneity_or.i_squared, (qExpected - 1) / qExpected, 1e-9);
    c.num('I² identity (Q-df)/Q holds', p.heterogeneity_or.i_squared, (p.heterogeneity_or.q - 1) / p.heterogeneity_or.q, 1e-15);
    cases.push(c.finish());
  }

  /* K16 — k=1 退化为单研究（已知代数恒等） */
  {
    const single = { study: 'single', a: 10, b: 90, c: 5, d: 95 };
    const c = caseBuilder('K16', 'k=1: MH OR equals single-study OR=19/9, RBG variance=sum of reciprocal cells, I² undefined',
      { studies: [single] },
      'k=1 时 MH OR = 单研究 OR = 19/9；RBG 方差代数退化为 1/a+1/b+1/c+1/d；' +
      'df=0 -> I² 未定义（null + insufficient_studies_for_i_squared）。');
    const res = main.computeResult([single]).results.pooled;
    const s = main.analyzeStudy(single);
    const cellSum = 1 / 10 + 1 / 90 + 1 / 5 + 1 / 95;
    c.num('MH OR = single OR (19/9)', res.mh_or.estimate, s.or.estimate, 1e-12);
    c.num('MH OR RBG variance = sum of reciprocal cells', res.mh_or.log_variance, cellSum, 1e-12);
    c.num('MH RR = single RR = 2', res.mh_rr.estimate, s.rr.estimate, 1e-12);
    c.num('MH RR variance = 1/a-1/n1+1/c-1/n2', res.mh_rr.log_variance, 0.28, 1e-12);
    c.eq('I² is null at df=0', res.heterogeneity_or.i_squared, null);
    c.truth('flag insufficient_studies_for_i_squared', res.heterogeneity_or.flags.includes('insufficient_studies_for_i_squared'));
    cases.push(c.finish());
  }

  /* K17 — 输入校验（结构性已知行为） */
  {
    const c = caseBuilder('K17', 'input validation rejects malformed counts (non-negative integers, a+b>0, c+d>0)',
      { probes: ['a=-1', 'a=1.5', 'missing study', 'a+b=0', 'c+d=0', 'non-array', 'empty array'] },
      'validateStudyRecord 要求非负整数、study 非空字符串、a+b>0、c+d>0；computeResult 要求非空数组。');
    const rejects = (label, fn) => {
      let threw = false;
      try { fn(); } catch { threw = true; }
      c.truth(label, threw);
    };
    rejects('reject negative cell', () => main.validateStudyRecord({ study: 'x', a: -1, b: 2, c: 1, d: 2 }, 0));
    rejects('reject non-integer cell', () => main.validateStudyRecord({ study: 'x', a: 1.5, b: 2, c: 1, d: 2 }, 0));
    rejects('reject empty study name', () => main.validateStudyRecord({ a: 1, b: 2, c: 1, d: 2 }, 0));
    rejects('reject a+b=0', () => main.validateStudyRecord({ study: 'x', a: 0, b: 0, c: 1, d: 2 }, 0));
    rejects('reject c+d=0', () => main.validateStudyRecord({ study: 'x', a: 1, b: 2, c: 0, d: 0 }, 0));
    rejects('reject non-array input', () => main.computeResult({ studies: [] }));
    rejects('reject empty array', () => main.computeResult([]));
    cases.push(c.finish());
  }

  const maxRel = (() => {
    let m = 0;
    for (const c of cases) for (const x of c.checks) if (typeof x.rel_diff === 'number' && Number.isFinite(x.rel_diff)) m = Math.max(m, x.rel_diff);
    return m;
  })();
  const pass = cases.every((c) => c.pass);
  return {
    gate: 1,
    name: 'known_answer',
    description: '闭式/教科书已知答案 + 零单元格语义 + MH/Q/I² 手算对照（全部实际调用主实现重算）',
    pass,
    cases,
    max_rel_error: maxRel,
    notes: pass
      ? `已知答案 ${cases.length}/${cases.length} 通过（要求 ≥10）。全部期望值来自可查的闭式推导或手算，` +
        '不是从主实现输出反向抄写；零单元格用 status/estimate_label/flags 三个维度检查，确保没有静默写 0。'
      : '存在未通过的已知答案用例，判 fail。',
  };
}

/* ====================================================================== *
 * 第二关：蜕变
 * ====================================================================== */

const swapped = ({ a, b, c, d }) => ({ a: c, b: d, c: a, d: b });
const logWidth = (ci) => Math.log(ci[1] / ci[0]);
const rdWidth = (rd) => rd.ci95[1] - rd.ci95[0];
const wilsonWidth = (ci) => ci[1] - ci[0];
const analyze = (row) => main.analyzeStudy({ study: 'cal', ...row });

function buildMetamorphicGate() {
  const cases = [];

  /* M1 — 行标签互换：RR、OR 互为倒数，RD 变号，Fisher p 不变 */
  {
    const rows = [
      { id: 'M1a', row: { a: 10, b: 90, c: 5, d: 95 }, note: 'usual finite table' },
      { id: 'M1b', row: { a: 3, b: 1, c: 1, d: 3 }, note: 'symmetric table' },
    ];
    for (const { id, row, note } of rows) {
      const c = caseBuilder(id, `row swap (exposed<->control): RR and OR reciprocals, RD sign flips (${note})`,
        { original: row, swapped: swapped(row) },
        '交换暴露/对照两行 (a,b)<->(c,d)：RR\'=1/RR、OR\'=1/OR、RD\'=-RD、Fisher 双侧 p 不变、两个 Wilson CI 互换。');
      const s0 = analyze(row);
      const s1 = analyze(swapped(row));
      c.num('RR * RR\' = 1', s1.rr.estimate * s0.rr.estimate, 1, 1e-12);
      c.num('OR * OR\' = 1', s1.or.estimate * s0.or.estimate, 1, 1e-12);
      c.num('RD\' = -RD', s1.rd.estimate, -s0.rd.estimate, 1e-12);
      c.absd('Fisher p_two unchanged', s1.fisher.p_two_sided, s0.fisher.p_two_sided, FISHER_ABS_TOL);
      c.num('Wilson exposed\' = original control', s1.risks.wilson_ci95.exposed[0], s0.risks.wilson_ci95.control[0], 1e-12);
      c.num('Wilson control\' = original exposed', s1.risks.wilson_ci95.control[1], s0.risks.wilson_ci95.exposed[1], 1e-12);
      cases.push(c.finish());
    }
  }

  /* M1c — 行互换穿越无穷：Infinity <-> 0 */
  {
    const row = { a: 10, b: 0, c: 5, d: 95 };
    const c = caseBuilder('M1c', 'row swap across a zero cell: OR Infinity <-> 0 and RR Infinity-free reciprocal',
      { original: row, swapped: swapped(row) },
      '原表 b=0 -> OR=Infinity；交换后 d=0 -> OR=0。RR: 20 -> 0.05；RD: 0.95 -> -0.95。' +
      '无穷/零的互逆关系必须由 status/estimate 体现，不能被吞成缺失。');
    const s0 = analyze(row);
    const s1 = analyze(swapped(row));
    c.eq('original OR status infinite', s0.or.status, 'infinite');
    c.eq('swapped OR status zero', s1.or.status, 'zero');
    c.eq('swapped OR estimate = 0', s1.or.estimate, 0);
    c.num('RR * RR\' = 1 (20 * 0.05)', s1.rr.estimate * s0.rr.estimate, 1, 1e-12);
    c.num('RD\' = -RD', s1.rd.estimate, -s0.rd.estimate, 1e-12);
    c.absd('Fisher p_two unchanged', s1.fisher.p_two_sided, s0.fisher.p_two_sided, FISHER_ABS_TOL);
    cases.push(c.finish());
  }

  /* M1d — 行互换穿越零：0 <-> Infinity */
  {
    const row = { a: 0, b: 10, c: 1, d: 9 };
    const c = caseBuilder('M1d', 'row swap across a zero cell: RR/OR 0 <-> Infinity',
      { original: row, swapped: swapped(row) },
      '原表 a=0 -> RR=0、OR=0；交换后 c=0 -> RR=Infinity、OR=Infinity；RD -0.1 -> 0.1。');
    const s0 = analyze(row);
    const s1 = analyze(swapped(row));
    c.eq('original RR status zero', s0.rr.status, 'zero');
    c.eq('swapped RR status infinite', s1.rr.status, 'infinite');
    c.eq('original OR status zero', s0.or.status, 'zero');
    c.eq('swapped OR status infinite', s1.or.status, 'infinite');
    c.num('RD\' = -RD', s1.rd.estimate, -s0.rd.estimate, 1e-12);
    cases.push(c.finish());
  }

  /* M1e — 合并层面行互换：MH OR / RR 取倒数，Q 不变 */
  {
    const studies = [
      { study: 'A', a: 10, b: 90, c: 20, d: 80 },
      { study: 'B', a: 80, b: 20, c: 50, d: 50 },
    ];
    const studiesSwapped = studies.map((s) => ({ study: s.study, ...swapped(s) }));
    const c = caseBuilder('M1e', 'pooled row swap: MH OR and MH RR invert, Cochran Q unchanged',
      { studies, studies_swapped: studiesSwapped },
      '每项研究行互换 -> ΣR 与 ΣS 互换 -> MH 估计取倒数；ln OR_i 全部变号、ln OR_MH 变号 -> Q 不变。');
    const p0 = main.computeResult(studies).results.pooled;
    const p1 = main.computeResult(studiesSwapped).results.pooled;
    c.num('MH OR * MH OR\' = 1', p1.mh_or.estimate * p0.mh_or.estimate, 1, 1e-12);
    c.num('MH RR * MH RR\' = 1', p1.mh_rr.estimate * p0.mh_rr.estimate, 1, 1e-12);
    c.num('Cochran Q unchanged', p1.heterogeneity_or.q, p0.heterogeneity_or.q, 1e-9);
    cases.push(c.finish());
  }

  /* M2 — 四格同乘常数 k：RR/OR 不变；Wilson/Wald 宽度按 1/sqrt(k) 收缩 */
  {
    const row = { a: 10, b: 90, c: 5, d: 95 };
    const k = 3;
    const scaledRow = { a: row.a * k, b: row.b * k, c: row.c * k, d: row.d * k };
    const c = caseBuilder('M2a', 'cell scaling x3: RR/OR/RD invariant, RR/OR/RD CI width shrinks by 1/sqrt(3)',
      { original: row, scaled: scaledRow, k, fisher_p_observed: { original: null, scaled: null } },
      '四格同乘 k：比例不变 -> RR、OR、RD 不变；RR/OR 对数 CI 的 se 按 1/sqrt(k) 收缩（log 宽度比 = 1/sqrt(k)）；' +
      'RD Wald CI 宽度比 = 1/sqrt(k)。注意：Fisher 精确 p **不属于**该不变群——把四格同乘 k 不是复制个体，' +
      '边际与超几何支撑的粒度同时改变（本用例实测 p 由 0.28276 变 0.02903），故不作蜕变判据，只观测记录。');
    const s0 = analyze(row);
    const s1 = analyze(scaledRow);
    c.num('RR invariant', s1.rr.estimate, s0.rr.estimate, 1e-12);
    c.num('OR invariant', s1.or.estimate, s0.or.estimate, 1e-12);
    c.num('RD invariant', s1.rd.estimate, s0.rd.estimate, 1e-12);
    c.num('RR log-CI width ratio = 1/sqrt(3)', (logWidth(s1.rr.ci95) / logWidth(s0.rr.ci95)) * Math.sqrt(k), 1, 1e-12);
    c.num('OR log-CI width ratio = 1/sqrt(3)', (logWidth(s1.or.ci95) / logWidth(s0.or.ci95)) * Math.sqrt(k), 1, 1e-12);
    c.num('RD Wald-CI width ratio = 1/sqrt(3)', (rdWidth(s1.rd) / rdWidth(s0.rd)) * Math.sqrt(k), 1, 1e-12);
    c.truth('Fisher p is not silently reused as invariant (observed and documented)',
      s0.fisher.p_two_sided !== s1.fisher.p_two_sided);
    c.input.fisher_p_observed = { original: s0.fisher.p_two_sided, scaled: s1.fisher.p_two_sided };
    cases.push(c.finish());
  }

  /* M2b/M2c — Wilson 宽度按 1/sqrt(k)（渐近；n=1000 时容差 1%） */
  {
    const specs = [
      { id: 'M2b', k: 3, row: { a: 100, b: 900, c: 50, d: 950 } },
      { id: 'M2c', k: 4, row: { a: 200, b: 800, c: 100, d: 900 } },
    ];
    for (const { id, k, row } of specs) {
      const scaledRow = { a: row.a * k, b: row.b * k, c: row.c * k, d: row.d * k };
      const c = caseBuilder(id, `cell scaling x${k}: Wilson CI width shrinks by 1/sqrt(${k}) (n=1000, asymptotic)`,
        { original: row, scaled: scaledRow, k },
        `Wilson 宽度收缩严格成立只在渐近意义下（中心项 z^2/(kn) 使精确比略偏 1/sqrt(k)）；` +
        `取 n=1000，要求 |width_ratio*sqrt(${k}) - 1| <= 1e-2；同时 RR/OR 必须严格不变。`);
      const s0 = analyze(row);
      const s1 = analyze(scaledRow);
      c.num('RR invariant', s1.rr.estimate, s0.rr.estimate, 1e-12);
      c.num('OR invariant', s1.or.estimate, s0.or.estimate, 1e-12);
      c.num('Wilson exposed width ratio ~ 1/sqrt(k)',
        (wilsonWidth(s1.risks.wilson_ci95.exposed) / wilsonWidth(s0.risks.wilson_ci95.exposed)) * Math.sqrt(k), 1, 1e-2);
      c.num('Wilson control width ratio ~ 1/sqrt(k)',
        (wilsonWidth(s1.risks.wilson_ci95.control) / wilsonWidth(s0.risks.wilson_ci95.control)) * Math.sqrt(k), 1, 1e-2);
      cases.push(c.finish());
    }
  }

  /* M3 — 单研究合并退化为单研究 */
  {
    const single = { study: 'single', a: 10, b: 90, c: 5, d: 95 };
    const c = caseBuilder('M3', 'k=1 pooling degenerates to the single study (MH OR = study OR, I² null boundary)',
      { studies: [single] },
      'k=1：MH OR = 单研究 OR，MH RR = 单研究 RR，RBG 方差 = 1/a+1/b+1/c+1/d；df=0 -> I² 为 null/0 边界。');
    const pooled = main.computeResult([single]).results.pooled;
    const study = main.analyzeStudy(single);
    c.num('MH OR = study OR', pooled.mh_or.estimate, study.or.estimate, 1e-12);
    c.num('MH OR log variance = sum reciprocal cells', pooled.mh_or.log_variance,
      1 / 10 + 1 / 90 + 1 / 5 + 1 / 95, 1e-12);
    c.num('MH RR = study RR', pooled.mh_rr.estimate, study.rr.estimate, 1e-12);
    c.eq('I² null at k=1 (null boundary, not fabricated 0)', pooled.heterogeneity_or.i_squared, null);
    c.eq('heterogeneity status undefined at k=1', pooled.heterogeneity_or.status, 'undefined');
    c.truth('insufficient_studies_for_i_squared flag', pooled.heterogeneity_or.flags.includes('insufficient_studies_for_i_squared'));
    cases.push(c.finish());
  }

  /* M4 — I² 边界：Q ≤ df 时 I² = 0；Q > df 时 I² > 0 */
  {
    const sameOr = [
      { study: 'S1', a: 10, b: 10, c: 5, d: 10 },
      { study: 'S2', a: 20, b: 20, c: 10, d: 20 },
      { study: 'S3', a: 30, b: 30, c: 15, d: 30 },
    ];
    const c = caseBuilder('M4', 'I² boundary: Q <= df => I² = 0; Q > df => I² > 0',
      { same_or_studies: sameOr, contrast_studies: [{ study: 'A', a: 10, b: 90, c: 20, d: 80 }, { study: 'B', a: 80, b: 20, c: 50, d: 50 }] },
      '三个 OR 完全相同（=2）的研究：MH OR=2，Q≈0 <= df=2 -> I²=max(0,(Q-df)/Q)=0。' +
      '对照两研究 Q=17.5005>df=1 -> I²>0，证明 0 不是常量输出。');
    const p = main.computeResult(sameOr).results.pooled;
    c.num('same-OR pooled OR = 2', p.mh_or.estimate, 2, 1e-12);
    c.truth('Q <= df', p.heterogeneity_or.q <= p.heterogeneity_or.df);
    c.eq('I² = 0 when Q <= df', p.heterogeneity_or.i_squared, 0);
    const p2 = main.computeResult([
      { study: 'A', a: 10, b: 90, c: 20, d: 80 },
      { study: 'B', a: 80, b: 20, c: 50, d: 50 },
    ]).results.pooled;
    c.truth('contrast Q > df', p2.heterogeneity_or.q > p2.heterogeneity_or.df);
    c.truth('contrast I² > 0', p2.heterogeneity_or.i_squared > 0);
    c.num('I² identity max(0,(Q-df)/Q) on contrast', p2.heterogeneity_or.i_squared,
      Math.max(0, (p2.heterogeneity_or.q - p2.heterogeneity_or.df) / p2.heterogeneity_or.q), 1e-15);
    cases.push(c.finish());
  }

  /* M5 — 研究顺序置换：MH 估计、Q、I² 不变 */
  {
    const studies = [
      { study: 'A', a: 12, b: 34, c: 56, d: 78 },
      { study: 'B', a: 20, b: 80, c: 10, d: 90 },
      { study: 'C', a: 30, b: 10, c: 20, d: 40 },
    ];
    const reversed = [...studies].reverse();
    const c = caseBuilder('M5', 'study order permutation: MH OR/RR, Q and I² unchanged',
      { studies, reversed },
      'MH 与 Q 都是对研究的对称求和；置换顺序只允许浮点求和顺序带来的 ~1e-16 差异。');
    const p0 = main.computeResult(studies).results.pooled;
    const p1 = main.computeResult(reversed).results.pooled;
    c.num('MH OR unchanged under permutation', p1.mh_or.estimate, p0.mh_or.estimate, 1e-12);
    c.num('MH RR unchanged under permutation', p1.mh_rr.estimate, p0.mh_rr.estimate, 1e-12);
    c.num('Q unchanged under permutation', p1.heterogeneity_or.q, p0.heterogeneity_or.q, 1e-9);
    c.num('I² unchanged under permutation', p1.heterogeneity_or.i_squared, p0.heterogeneity_or.i_squared, 1e-9);
    c.num('MH OR variance unchanged', p1.mh_or.log_variance, p0.mh_or.log_variance, 1e-9);
    cases.push(c.finish());
  }

  const maxRel = (() => {
    let m = 0;
    for (const c of cases) for (const x of c.checks) if (typeof x.rel_diff === 'number' && Number.isFinite(x.rel_diff)) m = Math.max(m, x.rel_diff);
    return m;
  })();
  const pass = cases.every((c) => c.pass);
  return {
    gate: 2,
    name: 'metamorphic',
    description: '行标签互换 / 四格同乘常数 / k=1 退化 / I² 边界 / 研究顺序置换',
    pass,
    cases,
    max_rel_error: maxRel,
    max_rel_error_note: 'gate2 的 max_rel_error 是「Wilson 宽度 × 1/√k 的比值与 1 的偏差」这类渐变式不变量在 n=1000 下的渐近残差' +
      '（约 4.1e-3，容差 1e-2），不是实现数值误差；实现精度见第三关独立比对。',
    notes: pass
      ? `蜕变 ${cases.length} 组全部通过（要求 ≥3）。RR/OR/RD/Fisher 的严格变换用 1e-12 相对容差；` +
        'Wilson 宽度按 1/√k 收缩是渐近性质，用 n=1000 且容差 1%，已在用例 derivation 中写明。' +
        '四格同乘常数只检验 RR/OR/RD 与 CI 宽度：Fisher 精确 p 在该变换下本就改变（乘常数不是复制个体），' +
        '不作为不变性判据，已在 M2a 中记录观测值并说明理由。'
      : '存在未通过的蜕变用例，判 fail。',
  };
}

/* ====================================================================== *
 * 第三关：独立双算法交叉比对
 * ====================================================================== */

function compareSingleTable(id, aa, bb, cc, dd) {
  const input = { a: aa, b: bb, c: cc, d: dd };
  const c = caseBuilder(id, `cross-check 2x2 [${aa},${bb};${cc},${dd}] (main vs independent)`, input,
    '主实现 vs 独立实现（见 TOOL-0001-independent.mjs）：Fisher 用 BigInt 精确组合数枚举；' +
    'MH/Q 用精确有理数；Wilson 用得分区间二次方程求根。比较 RR/OR/RD/Wilson/Fisher。');
  const m = main.analyzeStudy({ study: id, ...input });
  const x = ind.analyzeTable(aa, bb, cc, dd);

  c.absd('fisher.p_two_sided', m.fisher.p_two_sided, x.fisher.p_two_sided, FISHER_ABS_TOL);
  c.absd('fisher.p_less', m.fisher.p_less, x.fisher.p_less, FISHER_ABS_TOL);
  c.absd('fisher.p_greater', m.fisher.p_greater, x.fisher.p_greater, FISHER_ABS_TOL);

  for (const key of ['rr', 'or', 'rd']) {
    const em = m[key];
    const ex = x[key];
    c.eq(`${key}.status`, em.status, ex.status);
    if (em.status === 'ok' && ex.status === 'ok') {
      c.num(`${key}.estimate`, em.estimate, ex.estimate, REL_TOL);
      if (key === 'rd') {
        c.num(`${key}.se`, em.se, ex.se, REL_TOL);
        c.num(`${key}.ci95[0]`, em.ci95[0], ex.ci95[0], REL_TOL);
        c.num(`${key}.ci95[1]`, em.ci95[1], ex.ci95[1], REL_TOL);
      } else {
        c.num(`${key}.log_se`, em.log_se, ex.log_se, REL_TOL);
        c.num(`${key}.ci95[0]`, em.ci95[0], ex.ci95[0], REL_TOL);
        c.num(`${key}.ci95[1]`, em.ci95[1], ex.ci95[1], REL_TOL);
      }
    } else {
      c.eq(`${key}.estimate_label`, em.estimate_label, ex.estimate_label);
      c.eq(`${key}.estimate`, em.estimate, ex.estimate);
    }
  }
  for (const side of ['exposed', 'control']) {
    c.num(`wilson.${side}[0]`, m.risks.wilson_ci95[side][0], x.wilson_ci95[side][0], REL_TOL);
    c.num(`wilson.${side}[1]`, m.risks.wilson_ci95[side][1], x.wilson_ci95[side][1], REL_TOL);
  }
  c.eq('fisher BigInt path flag (documented underflow behavior)', Array.isArray(m.fisher.flags), true);
  return c.finish();
}

function comparePooledSet(id, studies) {
  const c = caseBuilder(id, `cross-check pooled k=${studies.length} (${studies.map((s) => s.study).join(',')})`,
    { studies },
    'MH OR / MH RR / RBG / Greenland–Robins 方差 / Cochran Q / I² 全部与独立精确有理数实现比对。');
  const m = main.computeResult(studies).results.pooled;
  const x = ind.poolExact(studies);

  c.eq('mh_or.status', m.mh_or.status, x.mh_or.status);
  if (m.mh_or.status === 'ok' && x.mh_or.status === 'ok') {
    c.num('mh_or.estimate', m.mh_or.estimate, x.mh_or.estimate, REL_TOL);
    c.num('mh_or.log_variance', m.mh_or.log_variance, x.mh_or.log_variance, REL_TOL);
    const se = Math.sqrt(x.mh_or.log_variance);
    c.num('mh_or.ci95[0]', m.mh_or.ci95[0], Math.exp(x.mh_or.log_estimate - Z * se), REL_TOL);
    c.num('mh_or.ci95[1]', m.mh_or.ci95[1], Math.exp(x.mh_or.log_estimate + Z * se), REL_TOL);
  } else {
    c.eq('mh_or.label', m.mh_or.estimate_label, x.mh_or.estimate_label);
  }

  c.eq('mh_rr.status', m.mh_rr.status, x.mh_rr.status);
  if (m.mh_rr.status === 'ok' && x.mh_rr.status === 'ok') {
    c.num('mh_rr.estimate', m.mh_rr.estimate, x.mh_rr.estimate, REL_TOL);
    c.num('mh_rr.log_variance', m.mh_rr.log_variance, x.mh_rr.log_variance, REL_TOL);
  } else {
    c.eq('mh_rr.label', m.mh_rr.estimate_label, x.mh_rr.estimate_label);
  }

  c.eq('heterogeneity.status', m.heterogeneity_or.status, x.heterogeneity_or.status);
  c.eq('heterogeneity.df', m.heterogeneity_or.df, x.heterogeneity_or.df);
  if (m.heterogeneity_or.q !== null && x.heterogeneity_or.q !== null) {
    c.num('heterogeneity.q', m.heterogeneity_or.q, x.heterogeneity_or.q, REL_TOL);
  }
  if (m.heterogeneity_or.i_squared !== null && x.heterogeneity_or.i_squared !== null) {
    c.num('heterogeneity.i_squared', m.heterogeneity_or.i_squared, x.heterogeneity_or.i_squared, REL_TOL);
  } else {
    c.eq('heterogeneity.i_squared (null boundary)', m.heterogeneity_or.i_squared, x.heterogeneity_or.i_squared);
  }
  c.eq('heterogeneity.excluded studies', m.heterogeneity_or.excluded, x.heterogeneity_or.excluded);
  return c.finish();
}

function buildCrossToolGate() {
  const cases = [];
  const tables = [
    ['X01', 3, 1, 1, 3],
    ['X02', 5, 0, 0, 5],
    ['X03', 10, 0, 5, 95],
    ['X04', 10, 90, 0, 95],
    ['X05', 0, 10, 1, 9],
    ['X06', 1, 1, 1, 1],
    ['X07', 1, 2, 3, 4],
    ['X08', 0, 5, 5, 0],
    ['X09', 12, 34, 56, 78],
    ['X10', 20, 80, 10, 90],
    ['X11', 100, 100, 100, 100],
    ['X12', 7, 13, 11, 9],
    ['X13', 30, 10, 20, 40],
    ['X14', 2, 3, 5, 7],
    ['X15', 1000, 9000, 500, 9500],
    ['X16', 60, 2940, 40, 2960],
    ['X17', 5000, 5000, 4000, 6000],
    ['X18', 1, 999, 2, 998],
    ['X19', 0, 500, 500, 0],
    ['X20', 500, 0, 0, 500],
    ['X21', 999, 1, 1, 999],
    ['X22', 100, 200, 300, 400],
    ['X23', 50, 50, 50, 50],
    ['X24', 3, 7, 11, 13],
  ];
  for (const [id, a, b, c, d] of tables) cases.push(compareSingleTable(id, a, b, c, d));

  const sets = [
    ['P01', [
      { study: 'A', a: 10, b: 90, c: 20, d: 80 },
      { study: 'B', a: 80, b: 20, c: 50, d: 50 },
    ]],
    ['P02', [
      { study: 'A', a: 12, b: 34, c: 56, d: 78 },
      { study: 'B', a: 20, b: 80, c: 10, d: 90 },
      { study: 'C', a: 30, b: 10, c: 20, d: 40 },
    ]],
    ['P03', [
      { study: 'A', a: 100, b: 900, c: 50, d: 950 },
      { study: 'B', a: 200, b: 800, c: 100, d: 900 },
    ]],
    ['P04', [
      { study: 'A', a: 12, b: 34, c: 56, d: 78 },
      { study: 'B', a: 20, b: 80, c: 10, d: 90 },
    ]],
    ['P05', [{ study: 'only', a: 10, b: 90, c: 5, d: 95 }]],
    ['P06', [
      { study: 'A', a: 10, b: 0, c: 5, d: 95 },
      { study: 'B', a: 20, b: 80, c: 10, d: 90 },
      { study: 'C', a: 30, b: 10, c: 20, d: 40 },
    ]],
    ['P07', [
      { study: 'S1', a: 10, b: 10, c: 5, d: 10 },
      { study: 'S2', a: 20, b: 20, c: 10, d: 20 },
      { study: 'S3', a: 30, b: 30, c: 15, d: 30 },
    ]],
    ['P08', [
      { study: 'A', a: 1000, b: 9000, c: 500, d: 9500 },
      { study: 'B', a: 800, b: 9200, c: 600, d: 9400 },
      { study: 'C', a: 120, b: 880, c: 60, d: 940 },
    ]],
  ];
  for (const [id, studies] of sets) cases.push(comparePooledSet(id, studies));

  let maxRel = 0;
  let maxFisherAbs = 0;
  for (const c of cases) {
    for (const chk of c.checks) {
      if (typeof chk.rel_diff === 'number' && Number.isFinite(chk.rel_diff)) maxRel = Math.max(maxRel, chk.rel_diff);
      if (typeof chk.abs_diff === 'number' && chk.label.startsWith('fisher.')) maxFisherAbs = Math.max(maxFisherAbs, chk.abs_diff);
    }
  }
  const pass = cases.every((c) => c.pass);
  return {
    gate: 3,
    name: 'cross_tool',
    description: '独立双算法比对：Fisher 精确 BigInt 枚举 / MH+Q 精确有理数 / Wilson 二次方程求根',
    pass,
    cases,
    max_rel_error: maxRel,
    max_fisher_abs_error: maxFisherAbs,
    n_single_tables: tables.length,
    n_pooled_sets: sets.length,
    notes: pass
      ? `主实现与独立实现比对：${tables.length} 组 2×2（含零单元格/极小/大样本，其中 N>4000 走主实现 log-gamma 路径）` +
        ` + ${sets.length} 组多研究合并，全部通过。最大相对误差 ${maxRel}，Fisher p 最大绝对误差 ${maxFisherAbs} ` +
        `（阈值：相对 < ${REL_TOL}，Fisher p 绝对 < ${FISHER_ABS_TOL}）。独立实现未 import 主实现。`
      : '交叉比对存在超差项（可能命中主实现 bug），判 fail 并上报 Lead。',
  };
}

/* ====================================================================== *
 * 主流程
 * ====================================================================== */

const gate1 = buildKnownAnswerGate();
const gate2 = buildMetamorphicGate();
const gate3 = buildCrossToolGate();
const gates = [gate1, gate2, gate3];
const verdict = gates.every((g) => g.pass) ? 'pass' : 'fail';

const TOOL_SHA256_AFTER = sha256Bytes(fs.readFileSync(TOOL_ABS));
if (TOOL_SHA256_AFTER !== TOOL_SHA256_BEFORE) {
  console.error(`tool artifact changed during calibration: ${TOOL_SHA256_BEFORE} -> ${TOOL_SHA256_AFTER}`);
  process.exit(2);
}

const environment = {
  node: process.version,
  platform: process.platform,
  math_libs_note: 'Math.log/exp/sqrt 为引擎自实现；同一 Node/V8 内确定性，跨引擎不保证逐位一致。',
};

const report = {
  schema: 'drwho.tool_calibration_report.v1',
  tool_id: 'TOOL-0001',
  tool_version: main.TOOL_VERSION,
  report_version: '1.0.0',
  calibrated_at: CALIBRATED_AT,
  calibration_period: CALIBRATION_PERIOD,
  calibration_data_note: '校准数据全部为合成/教科书数据，不来自本 campaign 的任何研究数据（当前亦无研究数据），故与 validity_domain.period 不重叠。',
  tool_artifact: {
    path: TOOL_REL,
    sha256: TOOL_SHA256_BEFORE,
    file_bytes: TOOL_BYTES,
  },
  tool_artifact_sha256: TOOL_SHA256_BEFORE,
  independent_implementation: {
    path: 'tools/calibration/TOOL-0001-independent.mjs',
    version: ind.INDEPENDENT_VERSION,
    imports_main_implementation: false,
  },
  environment,
  gates,
  verdict,
  summary: {
    known_answer_cases: gate1.cases.length,
    known_answer_pass: gate1.cases.filter((c) => c.pass).length,
    metamorphic_cases: gate2.cases.length,
    metamorphic_pass: gate2.cases.filter((c) => c.pass).length,
    cross_tool_single_tables: gate3.n_single_tables,
    cross_tool_pooled_sets: gate3.n_pooled_sets,
    cross_tool_cases_pass: gate3.cases.filter((c) => c.pass).length,
    max_rel_error: Math.max(gate1.max_rel_error, gate2.max_rel_error, gate3.max_rel_error),
    max_rel_error_all_gates: Math.max(gate1.max_rel_error, gate2.max_rel_error, gate3.max_rel_error),
    max_rel_error_note: '注意区分：gate2 的 4.09e-3 是 Wilson 宽度按 1/√k 收缩的渐近偏差（变换自身性质，容差 1e-2），' +
      '不是实现误差；主实现 vs 独立实现的数值精度见 max_rel_error_vs_independent。',
    max_rel_error_vs_independent: gate3.max_rel_error,
    max_fisher_abs_error: gate3.max_fisher_abs_error,
  },
  observed_failure_modes: [
    '主实现在 N>4000 时走 log-gamma 归一化路径：与独立 BigInt 精确枚举相比，本次大样本表相对误差最大约 1e-13（远小于 1e-9 阈值），未发现系统偏差。',
    '极小 p 的截断边界：主实现 bigRatioToNumber 在放大指数 >300 时返回 0（约当精确概率 < 1e-300）。例如 [500,0;0,500] 的双侧 p 真值为 2/C(1000,500)=7.3995e-300（double 完全可表示），主实现返回 0 并打 p_two_sided_underflow_below_double flag；独立精确实现给出 7.4e-300。' +
      '绝对误差 7.4e-300 远小于第三关 1e-12 阈值，故按既定判据不判 fail；但该 flag 的 "below_double" 措辞不准确（真值并未低于 double 下限）。下游必须把「0 + 该 flag」读作「p 已小于实现阈值、精确值丢失」，不得当精确 0。',
    '零单元格下 OR/RR 的 Infinity/0/undefined 三态由 status+estimate_label+flags 表达，交叉比对中三态完全一致，未发现静默为 0 的路径。',
  ],
  discrepancies_reported_to_lead: [
    {
      id: 'N1',
      severity: 'minor',
      class: 'documented numerical-boundary wording, not a wrong statistical result',
      case: 'Fisher exact p for [500,0;0,500] (N=1000)',
      main_actual: 0,
      independent_exact: 7.399507995628055e-300,
      absolute_error: 7.399507995628055e-300,
      impact: '第三关阈值（Fisher p 绝对误差 < 1e-12）满足，统计判定不受影响；但 flag 名 p_two_sided_underflow_below_double 与事实不符（7.4e-300 可被 double 表示），若下游把 0 当精确 p 或把 flag 当「确实低于 double 下限」会误读。',
      action_taken: '按边界规则未修改 tools/sandbox/ 主实现；仅在校准报告中记录并回报 Lead。建议 Toolsmith 后续（非本任务）把 shift>300 的保护阈值放宽到按 double 真实下溢边界判断，或把 flag 改名为 p_two_sided_below_shift_guard。',
    },
    {
      id: 'N2',
      severity: 'info',
      class: 'calibration-design correction (not a tool bug)',
      case: 'cell-scaling metamorphic (x3)',
      detail: '最初的蜕变设计错误地要求 Fisher 精确 p 在四格同乘常数下不变；实际 [10,90;5,95] 的 p 从 0.28276 变 0.02903。乘常数不是复制个体，边际与超几何支撑粒度同时变化，Fisher p 本就不属于该不变群。已改为只检验 RR/OR/RD 与 CI 宽度，并把观测值写进 M2a 的 input。',
      action_taken: '修正校准器（本目录），未改主实现。',
    },
  ],
};

const reportText = JSON.stringify(report, null, 2) + '\n';
fs.writeFileSync(path.join(ROOT, REPORT_REL), reportText, 'utf8');
const REPORT_SHA256 = sha256Bytes(Buffer.from(reportText, 'utf8'));

const knownFailureModes = [
  '零单元格：b=0 或 c=0 时 OR 的分母 b·c=0 → OR 记为 Infinity（estimate=null，estimate_label="Infinity"，flags 含 zero_cell_b/zero_cell_c）；c=0 时 RR 亦为 Infinity；a=0 且 c=0 时 0/0 → undefined。本工具不做 0.5 连续性校正，也绝不用 0 冒充无穷/未定义；下游不得把 null 当 0 或当“无效应”。',
  '稀疏数据 / 稀有事件：任一单元格 <5 时打 sparse_cells_lt5 flag。此时对数 CI 与 Wald CI 覆盖误差大、不稳定；Fisher 精确检验仍有效但功效低；Wald RD CI 甚至可能越出 [−1,1]（打 wald_ci_outside_bounds flag，未裁剪）。',
  '多研究不可比：MH 假设每个研究估计同一个共同效应。暴露定义、结局定义、人群、剂量/时长不同时，合并数不可解释为单一效应；本工具仍会“成功”输出合并值——这是本工具最危险的失效模式，必须由上游判定可比性，不得用合并结果的精确性掩盖口径不一致。',
  'I² / Q 研究数过少：k=1 时 df=0，I² 未定义（i_squared=null，status=undefined，flag insufficient_studies_for_i_squared）；k=2 时 df=1，I² 极不稳定且 Q 检验力极低。不得据小 k 的 I²=0 断言“不存在异质性”。',
  '非随机暴露的混杂：本工具只做计数重编码与固定效应合并，不调整年龄、吸烟、剂量、黏膜状态等任何混杂；RR/OR 不是因果效应，RD 也不是可干预风险差。',
  '缺失单元格被当作 0：原文“报告为 0”与“未报告/缺失”在输入 JSON 里不可区分。把缺失当 0 会伪造无穷 OR 或虚假零事件研究；本工具无法检测，必须由上游逐字核对原文。',
  '病例对照研究误用 RR/RD：病例对照抽样下 OR 可直接估计，但分母不是风险人群，RR 与 RD 不可识别；误用会产出伪风险与伪风险差，本工具不做研究设计识别。',
  '重复研究 / 重复队列：同一队列拆成多篇、同一数据多次入组会被重复加权；本工具只在 study 名称完全重复时报 duplicate_study_name flag，不做真实查重。',
  'Q 的口径差异：按 C-0005/campaign 规定，Q 以 ln OR_MH（MH 固定效应）为中心，与常见“逆方差合并值”为中心的 Q 略有差异；跨工具比对时必须先核对口径，否则 I² 会对不上。',
  '固定效应假设：MH 与 Q/I² 都默认固定效应；研究间真实异质性大时合并值只描述“平均”而非任一研究的效应，本工具不提供随机效应（DerSimonian–Laird 等）估计。',
  '大样本 Fisher 数值路径：N ≤ 4000 走 BigInt 精确分数路径（无浮点比较误差）；N > 4000 走 log-factorial 递推 + 全支撑归一化路径（本次校准实测与独立 BigInt 路径相对差 ~1e-13）。N 极大时支撑集枚举为 O(N)，计数超过 ~10^7 时性能不可接受。极小 p（实现放大保护阈值约 1e-300；例如 [500,0;0,500] 真值 2/C(1000,500)=7.4e-300）会被截断为 0 并打 p_two_sided_underflow_below_double flag——校准实测发现该 flag 名 "below_double" 措辞不准确（7.4e-300 仍可被 double 表示），但值确实丢失；下游必须读取 flag，并把「0 + flag」理解为「p 小于实现阈值、精确值丢失」，不得当作精确 0。',
  '决定性范围：同一 Node/V8 构建下同输入逐字节确定；Math.log/exp/sqrt 是引擎实现的超越函数，跨引擎不保证逐位相同，因此跨环境复算需比对 JSON 值而非字节哈希。',
];

const card = {
  schema: 'drwho.tool_card.v1',
  card_status: 'calibrated',
  tool_id: 'TOOL-0001',
  measures: '2×2 计数的效应量与异质性本地重算：风险比 RR、比值比 OR、风险差 RD、两个比例的 Wilson 95% CI、RR/OR 对数 CI、RD Wald CI、Fisher 精确检验双侧/单侧 p（超几何精确枚举，非正态近似）、Mantel–Haenszel 合并 OR / RR（Robins–Breslow–Greenland 对数方差）、Cochran Q（以 ln OR_MH 为中心）、df=k−1、I²=max(0,(Q−df)/Q)。',
  level: 'C_inference',
  level_rationale: '点估计（RR/OR/RD）本身只是计数重编码，属 B_reencoding；但同一文件同时输出 Wilson CI、RR/OR 对数 CI、RD Wald CI、Fisher 精确 p、MH 合并与 Q/I²——区间估计、假设检验与固定效应合并都依赖统计模型假设并在做推断（p 值、CI 是否跨 1、合并方向），因此按最高档位记 C_inference。下游不得把 C_inference 输出当作 B 级纯重编码；把 p<0.05 或 I²<50% 写成事实陈述属跨级误用。',
  inputs: [
    'JSON 研究数组：[{"study": "<非空字符串>", "a": <非负整数>, "b": <非负整数>, "c": <非负整数>, "d": <非负整数>}]，其中 a=暴露组事件，b=暴露组非事件，c=对照组事件，d=对照组非事件；要求 a+b>0 且 c+d>0，至少 1 条研究。',
    'CLI：node tools/sandbox/tool-0001.mjs --studies <studies.json> [--out <result.json>]；自检：--selftest。零第三方依赖，仅 node 内置模块。',
  ],
  outputs: [
    '确定性 JSON（schema=drwho.tool0001.result.v1）：input.studies 回显、results.studies[]（每条含 counts / risks / rr / or / rd / fisher / flags）、results.pooled（k / mh_or / mh_rr / heterogeneity_or）、顶层 flags。键递归排序，数字用 IEEE-754 最短往返表示，特殊值以 null + estimate_label + flags 表达。',
    '单研究：RR/OR/RD 估计与 CI；两个 Wilson CI；Fisher 精确 p_two_sided / p_less / p_greater（N≤4000 时附 BigInt 精确分数 exact.numerator/denominator）。',
    '多研究：MH OR（含 RBG 对数方差与 CI）、MH RR（含 Greenland–Robins 对数方差与 CI）、Cochran Q、df、I²，以及被排除出 Q 的研究清单（零单元格导致 ln OR 未定义）与逐研究逆方差权重。',
    '自检文本报告（--selftest）：逐用例推导 + PASS/FAIL + 汇总；全过时 exit 0。',
    '（--out）落盘同一份确定性 JSON；stdout 与文件内容逐字节相同。',
  ],
  validity_domain: {
    description: '完整的 2×2 二分类计数（暴露/对照 × 事件/非事件）：四个单元格都是已知的非负整数，两行样本量 > 0。适用于单研究效应量重算与固定效应（共同效应）MH 合并 + Cochran Q/I² 的重算；不适用于需要调整混杂、需要随机效应模型、或计数不完整/被截断的数据。校准覆盖 0~5000 计数量级、含零单元格与 N>4000 的大样本表（合成数据）。',
    universe: '观察性队列、RCT 或病例对照中可加总的 2×2 计数。研究间暴露定义、结局定义、人群、剂量/时长必须可比——可比性由上游（MapKeeper/Abducer/Experimenter）判断，本工具只做数值重算，不读取任何研究元数据，也不判断可比性。',
    period: '无时间窗限制（纯数值重算，不依赖研究年份）。但所重算研究的招募期与暴露定义必须由上游逐篇核对：本工具无法发现跨年代暴露定义漂移。',
    min_coverage: 1,
  },
  known_failure_modes: knownFailureModes,
  calibration: {
    known_answer_tests: gate1.cases.length,
    metamorphic: gate2.pass ? 'pass' : 'fail',
    cross_tool: gate3.pass ? 'pass' : 'fail',
    known_answer_command: 'node tools/sandbox/tool-0001.mjs --selftest',
    known_answer_summary: '工具自带 selftest: cases 8/8 PASS; checks 56/56 PASS; known-answer cases 6/6 PASS; exit 0（构建期）。' +
      ` Calibrator 独立重跑已知答案关 ${gate1.cases.filter((c) => c.pass).length}/${gate1.cases.length} PASS。`,
    known_answer_cases: gate1.cases.map((c) => `${c.id}: ${c.name}`),
    metamorphic_cases: gate2.cases.map((c) => `${c.id}: ${c.name}`),
    cross_tool_summary: `${gate3.n_single_tables} 组 2×2 + ${gate3.n_pooled_sets} 组多研究合并与独立实现比对；` +
      `max_rel_error=${gate3.max_rel_error}，max_fisher_abs_error=${gate3.max_fisher_abs_error}。`,
    calibration_report: REPORT_REL,
    calibration_report_sha256: REPORT_SHA256,
    independent_implementation: 'tools/calibration/TOOL-0001-independent.mjs',
    tool_artifact_sha256: TOOL_SHA256_BEFORE,
  },
  calibrated_at: CALIBRATED_AT,
  calibration_period: CALIBRATION_PERIOD,
  version: '0.1.0',
  artifact: {
    path: TOOL_REL,
    sha256: TOOL_SHA256_BEFORE,
    language: 'node ESM (>=18), zero third-party dependency, no network',
    selftest_exit_code: 0,
    file_bytes: TOOL_BYTES,
    determinism_check: '同一 studies.json 连续两次 --out 落盘 + cmd 重定向 stdout，三份文件 SHA-256 相同（构建期夹具，已删除）；校准期由三关独立重算。',
  },
  provenance: {
    builder: 'Toolsmith',
    builder_detail: 'DSH subagent (deepseek-flash; write scope tools/sandbox/ only; session of 2026-11-22)',
    verifier: 'Calibrator',
    verifier_detail: 'DSH subagent Calibrator（write scope tools/calibration/ only）；三关：已知答案/蜕变/独立双算法；独立实现不 import 主实现。模型同质化降级 D-0002 依然成立，本验证的独立性来自全新上下文 + 独立代码，不来自不同模型。',
    calibration_report: REPORT_REL,
    calibration_report_sha256: REPORT_SHA256,
    rule: '本卡不改建造者代码；若发现主实现 bug，只写报告并回报 Lead。',
  },
  registration: {
    registry_status: 'pending_registration_by_lead',
    note: '本卡由 Calibrator 出具，Lead 用 node scripts/registry.mjs register tools/calibration/TOOL-0001-card.json 登记；登记后回绑 tool_artifact_sha256。',
  },
};

const cardText = JSON.stringify(card, null, 2) + '\n';
fs.writeFileSync(path.join(ROOT, CARD_REL), cardText, 'utf8');

const out = {
  verdict,
  gates: gates.map((g) => ({ gate: g.gate, name: g.name, pass: g.pass, cases: g.cases.length, max_rel_error: g.max_rel_error, max_fisher_abs_error: g.max_fisher_abs_error ?? null })),
  max_rel_error: report.summary.max_rel_error,
  max_fisher_abs_error: report.summary.max_fisher_abs_error,
  tool_artifact_sha256: TOOL_SHA256_BEFORE,
  report: REPORT_REL,
  report_sha256: REPORT_SHA256,
  card: CARD_REL,
};
console.log(JSON.stringify(out, null, 2));
process.exit(verdict === 'pass' ? 0 : 1);
