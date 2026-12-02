#!/usr/bin/env node
/**
 * DrWHO TOOL-0004 · 连续型结局与纵向时间曲线确定性重算器（零依赖）
 *
 * 支持：
 *  1) twoGroupMean: 两独立组 { meanA, sdA, nA, meanB, sdB, nB } -> MD, Hedges' g, Welch t, Satterthwaite df, 95% CI
 *  2) lsMeanContrast: 最小二乘均值 { lsMeanA, lsMeanB, seDiff? | (seA,nA,seB,nB) } -> diff, ratio, 95% CI
 *  3) timeCurveAUC: 多时间点曲线 { times, valuesA, valuesB } -> 复合梯形 AUC、AUC 比、早期斜率差、峰值
 *
 * 不读研究数据以外路径，不联网。CLI：--selftest / --in <json> / --out <json>。
 */
import fs from 'node:fs';
import path from 'node:path';
import { canonical } from '../../scripts/lib.mjs';

export const TOOL_ID = 'TOOL-0004';
export const VERSION = '1.0.0';

const Z95 = 1.959963984540054;
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

function requireFinite(name, x) {
  if (!finite(x)) throw new RangeError(`${name} must be a finite number`);
}

export function twoGroupMean({ meanA, sdA, nA, meanB, sdB, nB }) {
  requireFinite('meanA', meanA); requireFinite('meanB', meanB);
  requireFinite('sdA', sdA); requireFinite('sdB', sdB);
  if (!(Number.isInteger(nA) && nA >= 2 && Number.isInteger(nB) && nB >= 2)) {
    throw new RangeError('nA and nB must be integers >= 2');
  }
  if (sdA < 0 || sdB < 0) throw new RangeError('negative SD');
  const md = meanA - meanB;
  const vA = (sdA * sdA) / nA;
  const vB = (sdB * sdB) / nB;
  const se = Math.sqrt(vA + vB);
  const df = se > 0 ? ((vA + vB) ** 2) / ((vA ** 2) / (nA - 1) + (vB ** 2) / (nB - 1)) : null;
  const tStat = se > 0 ? md / se : null;
  const crit = df ? Z95 + (Z95 ** 3 + Z95) / (4 * df) + (5 * Z95 ** 5 + 16 * Z95 ** 3 + 3 * Z95) / (96 * df * df) : Z95;
  const pooledSd = Math.sqrt((((nA - 1) * sdA * sdA) + ((nB - 1) * sdB * sdB)) / (nA + nB - 2));
  const jCorr = 1 - (3 / (4 * (nA + nB - 2) - 1));
  const hedgesG = pooledSd > 0 ? (md / pooledSd) * jCorr : null;
  return {
    md, se, df, t_stat: tStat,
    ci95: [md - crit * se, md + crit * se],
    hedges_g: hedgesG,
  };
}

export function lsMeanContrast({ lsMeanA, lsMeanB, seDiff, seA, seB }) {
  requireFinite('lsMeanA', lsMeanA); requireFinite('lsMeanB', lsMeanB);
  let se = seDiff;
  if (!finite(se)) {
    requireFinite('seA', seA); requireFinite('seB', seB);
    se = Math.sqrt(seA * seA + seB * seB);
  }
  if (se < 0) throw new RangeError('negative SE');
  const diff = lsMeanA - lsMeanB;
  return {
    diff,
    se,
    ratio: lsMeanB !== 0 ? lsMeanA / lsMeanB : null,
    ci95: [diff - Z95 * se, diff + Z95 * se],
  };
}

export function timeCurveAUC({ times, valuesA, valuesB }) {
  if (!Array.isArray(times) || times.length < 2) throw new RangeError('times must have length >= 2');
  if (!Array.isArray(valuesA) || !Array.isArray(valuesB)) throw new RangeError('valuesA/valuesB must be arrays');
  if (times.length !== valuesA.length || times.length !== valuesB.length) throw new RangeError('times, valuesA, valuesB must have equal length');
  for (let i = 0; i < times.length; i++) {
    requireFinite(`times[${i}]`, times[i]); requireFinite(`valuesA[${i}]`, valuesA[i]); requireFinite(`valuesB[${i}]`, valuesB[i]);
    if (i > 0 && !(times[i] > times[i - 1])) throw new RangeError('times must be strictly increasing');
  }
  const trapz = (ys) => {
    let area = 0;
    for (let i = 1; i < times.length; i++) area += 0.5 * (ys[i - 1] + ys[i]) * (times[i] - times[i - 1]);
    return area;
  };
  const aucA = trapz(valuesA);
  const aucB = trapz(valuesB);
  const dt0 = times[1] - times[0];
  const earlySlopeA = (valuesA[1] - valuesA[0]) / dt0;
  const earlySlopeB = (valuesB[1] - valuesB[0]) / dt0;
  const peakIndex = (ys) => ys.reduce((best, v, i) => (v > ys[best] ? i : best), 0);
  return {
    auc_a: aucA,
    auc_b: aucB,
    auc_diff: aucA - aucB,
    auc_ratio: aucB !== 0 ? aucA / aucB : null,
    early_slope_a: earlySlopeA,
    early_slope_b: earlySlopeB,
    early_slope_diff: earlySlopeA - earlySlopeB,
    peak_a: valuesA[peakIndex(valuesA)],
    peak_b: valuesB[peakIndex(valuesB)],
    peak_time_a: times[peakIndex(valuesA)],
    peak_time_b: times[peakIndex(valuesB)],
  };
}

export function computeOne(input) {
  if (!input || typeof input !== 'object') throw new TypeError('input must be an object');
  if (input.op === 'twoGroupMean') return twoGroupMean(input);
  if (input.op === 'lsMeanContrast') return lsMeanContrast(input);
  if (input.op === 'timeCurveAUC') return timeCurveAUC(input);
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
  return { schema: 'drwho.tool0004.result.v1', tool_id: TOOL_ID, version: VERSION, results };
}

/* ------------------------------ selftest ------------------------------ */
function selftest() {
  const checks = [];
  const check = (label, fn, expected) => {
    try {
      const got = fn();
      const ok = typeof expected === 'function' ? expected(got) : canonical(got) === canonical(expected);
      checks.push({ label, pass: ok, got });
    } catch (err) {
      checks.push({ label, pass: false, got: `THREW: ${err.message}` });
    }
  };
  check('MD simple 10 vs 7 = 3', () => twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 }).md, (v) => v === 3);
  check('Welch df for equal SD/n equals 38', () => twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 }).df, (v) => Math.abs(v - 38) < 1e-9);
  check('CI symmetric around MD', () => { const r = twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 }); return Math.abs((r.ci95[0] + r.ci95[1]) / 2 - r.md) < 1e-12; }, (v) => v === true);
  check('Hedges g sign matches MD', () => { const r = twoGroupMean({ meanA: 10, sdA: 2, nA: 20, meanB: 7, sdB: 2, nB: 20 }); return Math.sign(r.hedges_g) === Math.sign(r.md); }, (v) => v === true);
  check('LS diff = 2.5', () => lsMeanContrast({ lsMeanA: 8.5, lsMeanB: 6, seDiff: 0.5 }).diff, (v) => v === 2.5);
  check('LS ratio = 2', () => lsMeanContrast({ lsMeanA: 8, lsMeanB: 4, seDiff: 0.5 }).ratio, (v) => v === 2);
  check('AUC constant 5 over 0..10 = 50', () => timeCurveAUC({ times: [0, 10], valuesA: [5, 5], valuesB: [5, 5] }).auc_a, (v) => v === 50);
  check('AUC ratio 2 for double curve', () => timeCurveAUC({ times: [0, 10], valuesA: [10, 10], valuesB: [5, 5] }).auc_ratio, (v) => v === 2);
  check('early slope = 1', () => timeCurveAUC({ times: [0, 2, 4], valuesA: [0, 2, 2], valuesB: [0, 0, 0] }).early_slope_a, (v) => v === 1);
  check('peak time = 2', () => timeCurveAUC({ times: [0, 2, 4], valuesA: [0, 2, 2], valuesB: [0, 0, 0] }).peak_time_a, (v) => v === 2);
  check('non-increasing times throws', () => { try { timeCurveAUC({ times: [0, 0], valuesA: [1, 2], valuesB: [1, 2] }); return false; } catch { return true; } }, (v) => v === true);
  check('nA < 2 throws', () => { try { twoGroupMean({ meanA: 1, sdA: 1, nA: 1, meanB: 0, sdB: 1, nB: 2 }); return false; } catch { return true; } }, (v) => v === true);
  const pass = checks.filter((c) => c.pass).length;
  console.log(`${TOOL_ID} selftest v${VERSION}`);
  for (const c of checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.label}`);
  console.log(`\n${pass}/${checks.length} checks passed`);
  return pass === checks.length;
}

/* -------------------------------- CLI -------------------------------- */
function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('TOOL-0004 · continuous outcome and time-curve recompute\n  node tools/sandbox/tool-0004.mjs --selftest\n  node tools/sandbox/tool-0004.mjs --in <input.json> [--out <result.json>]');
    return 0;
  }
  if (argv.includes('--selftest')) return selftest() ? 0 : 1;
  const inAt = argv.indexOf('--in');
  if (inAt < 0 || !argv[inAt + 1]) { console.error('usage: tool-0004 --in <input.json> [--out <result.json>]'); return 2; }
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
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result.results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && /tool-0004\.mjs$/.test(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
