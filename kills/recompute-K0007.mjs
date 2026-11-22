#!/usr/bin/env node
/**
 * recompute-K0007.mjs — 二期复审（Skeptic, K-0007）的完全独立 2x2 重算实现。
 *
 * 独立性声明：
 *  - 不 import TOOL-0001（tools/sandbox/tool-0001.mjs），不 import evidence/verify-*.mjs。
 *  - 计数来源：evidence/CL-00xx.json 的 text_span；先验证 text_span 是 sources/<source_id>.json
 *    的逐字子串，再从 span 解析 a/b/c/d（不读取 result 文件的 input 作为计数来源）。
 *  - 统计量：从 a/b/c/d 用本文件自带的公式重算 RR / OR / RD / Wald CI / Fisher 精确双侧 p。
 *  - result 文件只在“比对目标”角色被读取；同时校验护照声明的 script_hash / result_hash
 *    是否等于实际文件字节的 sha256。
 *
 * 输出：kills/recompute-K0007.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const Z = 1.959963984540054;
const REL_TOL = 1e-9;
const P_ABS_TOL = 1e-12;

const CLAIMS = ['CL-0019', 'CL-0020', 'CL-0021', 'CL-0022', 'CL-0023', 'CL-0024', 'CL-0025'];

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const sha256File = (rel) => {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  return 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
};

/* ---------- exact combinatorics (BigInt) ---------- */
const combCache = new Map();
function comb(n, k) {
  if (k < 0 || k > n) return 0n;
  const key = n + ':' + k;
  if (combCache.has(key)) return combCache.get(key);
  const kk = Math.min(k, n - k);
  let num = 1n;
  let den = 1n;
  for (let i = 1; i <= kk; i++) {
    num *= BigInt(n - kk + i);
    den *= BigInt(i);
  }
  const v = num / den;
  combCache.set(key, v);
  return v;
}

/* Fisher exact: X = affected in exposed arm under the null, hypergeometric(N, m, n1). */
function fisherExact(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const N = n1 + n2;
  const m = a + c; // total events
  const denom = comb(N, n1);
  const xmin = Math.max(0, n1 - (N - m));
  const xmax = Math.min(n1, m);
  const pmf = new Map();
  for (let x = xmin; x <= xmax; x++) {
    pmf.set(x, comb(m, x) * comb(N - m, n1 - x));
  }
  const pObs = pmf.get(a);
  let numGreater = 0n;
  let numLess = 0n;
  let numTwo = 0n;
  // two-sided = sum of tables whose probability <= p(observed) (Cochran/Rosner style)
  const twoThreshold = pObs; // exact BigInt comparison
  for (const [x, num] of pmf) {
    if (x >= a) numGreater += num;
    if (x <= a) numLess += num;
    if (num <= twoThreshold) numTwo += num;
  }
  const ratio = (num) => Number(num) / Number(denom);
  return {
    p_greater: ratio(numGreater),
    p_less: ratio(numLess),
    p_two_sided: ratio(numTwo),
    support: { x_min: xmin, x_max: xmax, n_total: N },
    denominator: denom.toString(),
    numerator: pObs.toString(),
  };
}

/* ---------- effect measures from a 2x2 ---------- */
function effects(a, b, c, d) {
  const n1 = a + b;
  const n2 = c + d;
  const p1 = a / n1;
  const p2 = c / n2;
  const out = { counts: { a, b, c, d, n_exposed: n1, n_control: n2, n_total: n1 + n2 }, risks: { exposed: p1, control: p2 } };

  // RR
  if (c === 0) {
    out.rr = { status: 'infinite', estimate: null, log_estimate: null, log_se: null, ci95: null };
  } else if (a === 0) {
    out.rr = { status: 'zero', estimate: 0, log_estimate: null, log_se: null, ci95: null };
  } else {
    const est = p1 / p2;
    const logEst = Math.log(est);
    const logSe = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n2);
    out.rr = {
      status: 'ok',
      estimate: est,
      log_estimate: logEst,
      log_se: logSe,
      ci95: [Math.exp(logEst - Z * logSe), Math.exp(logEst + Z * logSe)],
    };
  }

  // OR
  if (b === 0 || c === 0) {
    out.or = { status: 'infinite', estimate: null, log_estimate: null, log_se: null, ci95: null };
  } else if (a === 0 || d === 0) {
    out.or = { status: 'zero', estimate: 0, log_estimate: null, log_se: null, ci95: null };
  } else {
    const est = (a * d) / (b * c);
    const logEst = Math.log(est);
    const logSe = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    out.or = {
      status: 'ok',
      estimate: est,
      log_estimate: logEst,
      log_se: logSe,
      ci95: [Math.exp(logEst - Z * logSe), Math.exp(logEst + Z * logSe)],
    };
  }

  // RD (Wald)
  const rd = p1 - p2;
  const seRd = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  out.rd = { status: 'ok', estimate: rd, se: seRd, ci95: [rd - Z * seRd, rd + Z * seRd] };

  out.fisher = fisherExact(a, b, c, d);
  return out;
}

/* ---------- comparison helpers ---------- */
function cmpNumber(mine, ref, label, acc) {
  if (typeof ref !== 'number' || !Number.isFinite(ref)) {
    if (typeof mine !== 'number' || !Number.isFinite(mine)) return;
    acc.failures.push(`${label}: reference not finite but recompute is (mine=${mine})`);
    return;
  }
  if (typeof mine !== 'number' || !Number.isFinite(mine)) {
    acc.failures.push(`${label}: recompute not finite but reference is (ref=${ref})`);
    return;
  }
  const abs = Math.abs(mine - ref);
  const rel = Math.abs(ref) > 0 ? abs / Math.abs(ref) : abs;
  acc.max_abs = Math.max(acc.max_abs, abs);
  acc.max_rel = Math.max(acc.max_rel, rel);
  if (rel > REL_TOL) {
    acc.failures.push(`${label}: rel err ${rel} > ${REL_TOL} (mine=${mine}, ref=${ref})`);
  }
}

function cmpP(mine, ref, label, acc) {
  if (typeof ref !== 'number') return;
  const abs = Math.abs(mine - ref);
  acc.max_p_abs = Math.max(acc.max_p_abs, abs);
  if (abs > P_ABS_TOL) acc.failures.push(`${label}: |Δp| ${abs} > ${P_ABS_TOL} (mine=${mine}, ref=${ref})`);
}

function compareToResult(claim, mine, ref) {
  const acc = { claim, failures: [], max_abs: 0, max_rel: 0, max_p_abs: 0 };
  const rs = ref.results.studies[0];
  const countKeys = ['a', 'b', 'c', 'd', 'n_exposed', 'n_control', 'n_total'];
  for (const k of countKeys) cmpNumber(mine.counts[k], rs.counts[k], `${claim}.counts.${k}`, acc);
  cmpNumber(mine.risks.exposed, rs.risks.exposed, `${claim}.risks.exposed`, acc);
  cmpNumber(mine.risks.control, rs.risks.control, `${claim}.risks.control`, acc);

  const block = (name, mineB, refB) => {
    if (!refB) return;
    if (refB.status && refB.status !== 'ok') {
      if (mineB.status !== refB.status) acc.failures.push(`${claim}.${name}.status: ${mineB.status} != ${refB.status}`);
      return;
    }
    cmpNumber(mineB.estimate, refB.estimate, `${claim}.${name}.estimate`, acc);
    if (refB.log_estimate != null) cmpNumber(mineB.log_estimate, refB.log_estimate, `${claim}.${name}.log_estimate`, acc);
    if (refB.log_se != null) cmpNumber(mineB.log_se, refB.log_se, `${claim}.${name}.log_se`, acc);
    if (Array.isArray(refB.ci95)) {
      cmpNumber(mineB.ci95[0], refB.ci95[0], `${claim}.${name}.ci95[0]`, acc);
      cmpNumber(mineB.ci95[1], refB.ci95[1], `${claim}.${name}.ci95[1]`, acc);
    }
  };
  block('rr', mine.rr, rs.rr);
  block('or', mine.or, rs.or);
  block('rd', mine.rd, rs.rd);
  if (rs.rd && rs.rd.se != null) cmpNumber(mine.rd.se, rs.rd.se, `${claim}.rd.se`, acc);
  cmpP(mine.fisher.p_greater, rs.fisher.p_greater, `${claim}.fisher.p_greater`, acc);
  cmpP(mine.fisher.p_less, rs.fisher.p_less, `${claim}.fisher.p_less`, acc);
  cmpP(mine.fisher.p_two_sided, rs.fisher.p_two_sided, `${claim}.fisher.p_two_sided`, acc);
  if (rs.fisher.support) {
    for (const k of ['x_min', 'x_max', 'n_total']) {
      if (mine.fisher.support[k] !== rs.fisher.support[k]) {
        acc.failures.push(`${claim}.fisher.support.${k}: ${mine.fisher.support[k]} != ${rs.fisher.support[k]}`);
      }
    }
  }
  acc.pass = acc.failures.length === 0;
  return acc;
}

/* ---------- main ---------- */
const perClaim = {};
const all = { max_rel: 0, max_abs: 0, max_p_abs: 0, failures: [] };
let textOk = 0;
let hashOk = 0;

for (const claim of CLAIMS) {
  const passport = readJson(`evidence/${claim}.json`);
  const source = readJson(`sources/${passport.source_id}.json`);
  const resultRel = `evidence/${claim}-result.json`;
  const ref = readJson(resultRel);

  // 1) text_span verbatim substring of the stored source text
  //    The span is a verbatim *excerpt* of the CT.gov extract JSON and may end a brace short of a
  //    complete object, so the four counts are read by anchored regex, not by JSON.parse.
  const span = passport.text_span;
  const spanInSource = typeof source.text === 'string' && source.text.includes(span);
  const grab = (re, what) => {
    const m = span.match(re);
    if (!m) throw new Error(`${claim}: text_span has no parseable ${what}`);
    return m;
  };
  const a = Number(grab(/"a":(\d+)/, 'a')[1]);
  const b = Number(grab(/"b":(\d+)/, 'b')[1]);
  const c = Number(grab(/"c":(\d+)/, 'c')[1]);
  const d = Number(grab(/"d":(\d+)/, 'd')[1]);
  const atRisk = { exposed: Number(grab(/"atRisk":\{"control":\d+,"exposed":(\d+)\}/, 'atRisk.exposed')[1]) };
  atRisk.control = Number(grab(/"atRisk":\{"control":(\d+),"exposed":\d+\}/, 'atRisk.control')[1]);
  const armOk = atRisk.exposed === a + b && atRisk.control === c + d;
  // 2) span counts must equal the result file's input (independent cross-check)
  const inp = ref.input.studies[0];
  const inputMatch = inp.a === a && inp.b === b && inp.c === c && inp.d === d;
  if (spanInSource && armOk && inputMatch) textOk++;

  // 3) recompute
  const mine = effects(a, b, c, d);
  const acc = compareToResult(claim, mine, ref);
  // 4) declared hashes vs actual bytes
  const declaredScript = passport.recompute.script_hash;
  const declaredResult = passport.recompute.result_hash;
  const actualScript = sha256File(passport.recompute.script_path);
  const actualResult = sha256File(passport.recompute.result_path);
  const scriptHashMatch = declaredScript === actualScript;
  const resultHashMatch = declaredResult === actualResult;
  if (scriptHashMatch && resultHashMatch) hashOk++;

  all.max_rel = Math.max(all.max_rel, acc.max_rel);
  all.max_abs = Math.max(all.max_abs, acc.max_abs);
  all.max_p_abs = Math.max(all.max_p_abs, acc.max_p_abs);
  all.failures.push(...acc.failures);

  perClaim[claim] = {
    source_id: passport.source_id,
    source_status: source.source_status,
    text_span_verbatim: spanInSource,
    span_arm_sum_consistent: armOk,
    span_counts_equal_result_input: inputMatch,
    counts: mine.counts,
    recomputed: {
      rr: mine.rr,
      or: mine.or,
      rd: mine.rd,
      fisher: {
        p_greater: mine.fisher.p_greater,
        p_less: mine.fisher.p_less,
        p_two_sided: mine.fisher.p_two_sided,
        support: mine.fisher.support,
      },
      risks: mine.risks,
    },
    reference: {
      rr: ref.results.studies[0].rr.estimate,
      rr_ci95: ref.results.studies[0].rr.ci95,
      rr_status: ref.results.studies[0].rr.status,
      or: ref.results.studies[0].or.estimate,
      rd: ref.results.studies[0].rd.estimate,
      fisher_p_two_sided: ref.results.studies[0].fisher.p_two_sided,
    },
    comparison: {
      pass: acc.pass,
      max_relative_error: acc.max_rel,
      max_absolute_error: acc.max_abs,
      max_fisher_p_absolute_difference: acc.max_p_abs,
      failures: acc.failures,
    },
    declared_script_hash: declaredScript,
    actual_script_hash: actualScript,
    declared_result_hash: declaredResult,
    actual_result_hash: actualResult,
    declared_script_hash_match: scriptHashMatch,
    declared_result_hash_match: resultHashMatch,
  };
}

const summary = {
  claims_checked: CLAIMS.length,
  all_field_checks_pass: all.failures.length === 0,
  max_relative_error: all.max_rel,
  max_absolute_error: all.max_abs,
  max_fisher_p_absolute_difference: all.max_p_abs,
  text_spans_verbatim_and_consistent: textOk,
  text_spans_total: CLAIMS.length,
  declared_hash_pairs_pass: hashOk,
  declared_hash_pairs_total: CLAIMS.length,
  tolerances: { relative: REL_TOL, fisher_p_absolute: P_ABS_TOL },
  z_975: Z,
};

const out = {
  schema: 'drwho.recompute.v1',
  artifact: 'kills/recompute-K0007.json',
  produced_by: 'kills/recompute-K0007.mjs',
  at: new Date().toISOString(),
  independence: {
    imports: ['node:fs', 'node:path', 'node:crypto'],
    imports_tool_0001: false,
    imports_evidence_verify_scripts: false,
    counts_source: 'evidence/<claim>.json text_span, verified verbatim against sources/<source_id>.json; result files used only as comparison targets',
    formulas: {
      rr: 'p1/p2, log SE = sqrt(1/a - 1/n1 + 1/c - 1/n2)',
      or: '(a*d)/(b*c), log SE = sqrt(1/a + 1/b + 1/c + 1/d)',
      rd: 'p1 - p2, Wald SE = sqrt(p1(1-p1)/n1 + p2(1-p2)/n2)',
      fisher: 'exact hypergeometric over BigInt combinations; two-sided = sum of tables with P <= P(observed)',
    },
  },
  summary,
  per_claim: perClaim,
};

fs.writeFileSync(path.join(ROOT, 'kills', 'recompute-K0007.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');

console.log(JSON.stringify({ summary, failures: all.failures }, null, 2));
process.exit(all.failures.length === 0 && textOk === CLAIMS.length && hashOk === CLAIMS.length ? 0 : 1);
