#!/usr/bin/env node
/**
 * TOOL-0004 three-gate calibration (offline, synthetic only).
 * Writes tools/calibration/TOOL-0004-report.json and a card draft.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sha256, canonical } from '../../scripts/lib.mjs';
import { twoGroupMean, lsMeanContrast, timeCurveAUC, TOOL_ID, VERSION } from '../sandbox/tool-0004.mjs';

const close = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol;
const cases = [];
function ka(id, desc, fn, pred) {
  let got; let pass = false;
  try { got = fn(); pass = pred(got); } catch (e) { got = `THREW ${e.message}`; }
  cases.push({ id, gate: 'known_answer', desc, pass, got: typeof got === 'object' ? got : got });
}

const m1 = twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 });
ka('KA-01', 'MD = 3', () => m1.md, (v) => close(v, 3));
ka('KA-02', 'SE = sqrt(4/20+4/20) = 0.6324555320336759', () => m1.se, (v) => close(v, Math.sqrt(0.4)));
ka('KA-03', 'Welch df = 38 for equal variance/size', () => m1.df, (v) => close(v, 38, 1e-9));
ka('KA-04', 't = 3/SE = 4.743416490252569', () => m1.t_stat, (v) => close(v, 3 / Math.sqrt(0.4)));
ka('KA-05', '95% CI midpoint = MD', () => (m1.ci95[0] + m1.ci95[1]) / 2, (v) => close(v, 3, 1e-10));
ka('KA-06', 'Hedges g = 1.4793… for d=1.5, n=20/20', () => m1.hedges_g, (v) => close(v, 1.5 * (1 - 3 / (4 * 38 - 1)), 1e-12));
ka('KA-07', 'LS diff = 2.5', () => lsMeanContrast({ lsMeanA: 8.5, lsMeanB: 6, seDiff: 0.5 }).diff, (v) => close(v, 2.5));
ka('KA-08', 'LS CI half-width = 1.959963984540054*0.5', () => (lsMeanContrast({ lsMeanA: 8.5, lsMeanB: 6, seDiff: 0.5 }).ci95[1] - 2.5), (v) => close(v, 1.959963984540054 * 0.5));
ka('KA-09', 'LS ratio 8/4 = 2', () => lsMeanContrast({ lsMeanA: 8, lsMeanB: 4, seDiff: 0.5 }).ratio, (v) => close(v, 2));
ka('KA-10', 'constant curve AUC 5×10 = 50', () => timeCurveAUC({ times: [0, 10], valuesA: [5, 5], valuesB: [5, 5] }).auc_a, (v) => close(v, 50));
ka('KA-11', 'linear curve 0→10 AUC = 50', () => timeCurveAUC({ times: [0, 10], valuesA: [0, 10], valuesB: [0, 0] }).auc_a, (v) => close(v, 50));
ka('KA-12', 'AUC ratio 2 (10 vs 5 constant)', () => timeCurveAUC({ times: [0, 10], valuesA: [10, 10], valuesB: [5, 5] }).auc_ratio, (v) => close(v, 2));

const mg = [];
function meta(id, desc, fn) {
  let got; let pass = false;
  try { got = fn(); pass = got === true; } catch (e) { got = `THREW ${e.message}`; }
  mg.push({ id, gate: 'metamorphic', desc, pass, got });
}
meta('MG-01', 'translation invariance of MD: add 100 to both means leaves MD', () => {
  const a = twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 });
  const b = twoGroupMean({ meanA: 110, sdA: 2, nA: 20, meanB: 107, sdB: 2, nB: 20 });
  return close(a.md, b.md) && close(a.ci95[0], b.ci95[0]);
});
meta('MG-02', 'scale invariance of Hedges g: ×3 both means and SDs', () => {
  const a = twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 });
  const b = twoGroupMean({ meanA: 30, sdA: 6, nA: 20, meanB: 21, sdB: 6, nB: 20 });
  return close(a.hedges_g, b.hedges_g);
});
meta('MG-03', 'swap groups flips MD and CI, keeps |MD|', () => {
  const a = twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 });
  const b = twoGroupMean({ meanA: 7, sdA: 2, nA: 20, meanB: 10, sdB: 2, nB: 20 });
  return close(a.md, -b.md) && close(a.ci95[0], -b.ci95[1]);
});
meta('MG-04', 'AUC doubles if all values double', () => {
  const a = timeCurveAUC({ times: [0, 2, 4], valuesA: [0, 2, 2], valuesB: [0, 1, 1] });
  const b = timeCurveAUC({ times: [0, 2, 4], valuesA: [0, 4, 4], valuesB: [0, 2, 2] });
  return close(b.auc_a, 2 * a.auc_a) && close(b.auc_ratio, a.auc_ratio);
});
meta('MG-05', 'AUC invariant under uniform time unit scaling when values fixed', () => {
  const a = timeCurveAUC({ times: [0, 1, 2], valuesA: [1, 2, 3], valuesB: [1, 1, 1] });
  const b = timeCurveAUC({ times: [0, 2, 4], valuesA: [1, 2, 3], valuesB: [1, 1, 1] });
  return close(b.auc_a, 2 * a.auc_a);
});
meta('MG-06', 'non-monotone times rejected', () => {
  try { timeCurveAUC({ times: [0, 2, 2], valuesA: [1, 2, 3], valuesB: [1, 1, 1] }); return false; } catch (e) { return /strictly increasing/.test(e.message); }
});

const cross = [];
function xt(id, desc, fn) {
  let got; let pass = false;
  try { got = fn(); pass = got === true; } catch (e) { got = `THREW ${e.message}`; }
  cross.push({ id, gate: 'cross_tool', desc, pass, got });
}
xt('XT-01', 'independent variance formula matches SE', () => {
  const r = twoGroupMean({ meanA: 12, sdA: 3, nA: 31, meanB: 9, sdB: 4, nB: 27 });
  const se = Math.sqrt(9 / 31 + 16 / 27);
  return close(r.se, se);
});
xt('XT-02', 'independent Welch df matches', () => {
  const r = twoGroupMean({ meanA: 12, sdA: 3, nA: 31, meanB: 9, sdB: 4, nB: 27 });
  const vA = 9 / 31; const vB = 16 / 27;
  const df = (vA + vB) ** 2 / ((vA ** 2 / 30) + (vB ** 2 / 26));
  return close(r.df, df);
});
xt('XT-03', 'independent CI matches Cornish-Fisher t critical × SE', () => {
  const r = twoGroupMean({ meanA: 12, sdA: 3, nA: 31, meanB: 9, sdB: 4, nB: 27 });
  const vA = 9 / 31; const vB = 16 / 27;
  const df = (vA + vB) ** 2 / ((vA ** 2 / 30) + (vB ** 2 / 26));
  const z = 1.959963984540054;
  const crit = z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df * df);
  return close(r.ci95[1] - r.md, crit * Math.sqrt(vA + vB), 1e-12);
});
xt('XT-04', 'independent pooled SD / g matches', () => {
  const r = twoGroupMean({ meanA: 12, sdA: 3, nA: 31, meanB: 9, sdB: 4, nB: 27 });
  const psd = Math.sqrt((30 * 9 + 26 * 16) / 56);
  return close(r.hedges_g, 3 / psd * (1 - 3 / (4 * 56 - 1)));
});
xt('XT-05', 'independent LS CI matches', () => {
  const r = lsMeanContrast({ lsMeanA: 12, lsMeanB: 7, seA: 1.2, seB: 1.7 });
  return close(r.se, Math.sqrt(1.2 ** 2 + 1.7 ** 2)) && close(r.diff, 5);
});
xt('XT-06', 'independent trapezoid AUC matches (3 points)', () => {
  const r = timeCurveAUC({ times: [0, 3, 7], valuesA: [1, 4, 2], valuesB: [0, 0, 0] });
  const auc = 0.5 * (1 + 4) * 3 + 0.5 * (4 + 2) * 4;
  return close(r.auc_a, auc);
});
xt('XT-07', 'independent ratio matches', () => {
  const r = timeCurveAUC({ times: [0, 3, 7], valuesA: [1, 4, 2], valuesB: [1, 2, 1] });
  const aucA = 0.5 * (1 + 4) * 3 + 0.5 * (4 + 2) * 4;
  const aucB = 0.5 * (1 + 2) * 3 + 0.5 * (2 + 1) * 4;
  return close(r.auc_ratio, aucA / aucB);
});
xt('XT-08', 'independent early slope matches', () => {
  const r = timeCurveAUC({ times: [0, 2, 5], valuesA: [2, 6, 6], valuesB: [1, 1, 1] });
  return close(r.early_slope_a, (6 - 2) / 2);
});
xt('XT-09', 'independent peak equals max', () => {
  const r = timeCurveAUC({ times: [0, 1, 2], valuesA: [1, 9, 2], valuesB: [1, 1, 1] });
  return close(r.peak_a, 9);
});
xt('XT-10', 'all methods accept object inputs only', () => {
  let bad = 0;
  for (const fn of [() => twoGroupMean(null), () => lsMeanContrast(null), () => timeCurveAUC(null)]) {
    try { fn(); } catch { bad++; }
  }
  return bad === 3;
});
xt('XT-11', 'zero SE yields CI collapse on diff', () => {
  const r = lsMeanContrast({ lsMeanA: 5, lsMeanB: 3, seDiff: 0 });
  return r.ci95[0] === 2 && r.ci95[1] === 2;
});
xt('XT-12', 'AUC with zero comparator returns null ratio', () => {
  const r = timeCurveAUC({ times: [0, 1], valuesA: [2, 2], valuesB: [0, 0] });
  return r.auc_ratio === null;
});

const all = [...cases, ...mg, ...cross];
const passCount = all.filter((c) => c.pass).length;
const report = {
  schema: 'drwho.tool_calibration.v1',
  tool_id: TOOL_ID,
  version: VERSION,
  generated_at: '2026-11-28T00:00:00Z',
  synthetic_only: true,
  gates: {
    known_answer: { total: cases.length, pass: cases.filter((c) => c.pass).length, cases },
    metamorphic: { total: mg.length, pass: mg.filter((c) => c.pass).length, cases: mg },
    cross_tool: { total: cross.length, pass: cross.filter((c) => c.pass).length, cases: cross },
  },
  summary: { total: all.length, pass: passCount, all_pass: passCount === all.length },
};
const out = path.join(ROOT, 'tools', 'calibration', 'TOOL-0004-report.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8');
for (const c of all) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.gate} ${c.id} ${c.desc}`);
console.log(`\nTOOL-0004 calibration: ${passCount}/${all.length} PASS -> ${path.relative(ROOT, out)}`);
process.exit(passCount === all.length ? 0 : 1);
