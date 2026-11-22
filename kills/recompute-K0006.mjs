#!/usr/bin/env node
/*
 * Skeptic K-0006 independent recomputation for campaign P1-nicotine-gastric-2.
 *
 * Independence contract:
 *  - imports only node:fs / node:path / node:crypto (no TOOL-0001 module, no evidence/*verify*.mjs)
 *  - RR / OR / RD / CIs are re-derived from the 2x2 counts with textbook formulas
 *  - Fisher exact two-sided p is recomputed with exact BigInt hypergeometric arithmetic
 *    (own comb(), own support enumeration, exact rational ordering of table probabilities)
 *  - compares against evidence/CL-0009..CL-0016-result.json at rel<1e-9 and p abs<1e-12
 *  - checks every text_span is a verbatim substring of its declared sources/src-*.json .text
 *  - checks each passport's declared recompute.script_hash / result_hash against sha256(file bytes)
 *
 * Output: kills/recompute-K0006.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLAIMS = ['CL-0009', 'CL-0010', 'CL-0011', 'CL-0012', 'CL-0013', 'CL-0014', 'CL-0015', 'CL-0016'];
const Z975 = 1.959963984540054;

const sha256 = (buf) => 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
const relDiff = (a, b) => {
  if (a === b) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  const denom = Math.max(Math.abs(a), Math.abs(b), Number.MIN_VALUE);
  return Math.abs(a - b) / denom;
};

/* ---------- exact BigInt combinatorial ---------- */
function comb(n, k) {
  n = BigInt(n); k = BigInt(k);
  if (k < 0n || k > n) return 0n;
  if (k > n - k) k = n - k;
  let num = 1n, den = 1n;
  for (let i = 1n; i <= k; i++) { num *= (n - k + i); den *= i; }
  return num / den;
}
// exact ratio num/den -> double via 40-digit scaled BigInt division
function ratioToNumber(num, den) {
  if (num === 0n) return 0;
  const SCALE = 10n ** 40n;
  const scaled = (num * SCALE) / den; // truncation, abs error < 1e-40
  return Number(scaled) / 1e40;
}

/* ---------- hypergeometric exact two-sided Fisher ---------- */
function fisherExact2x2(a, b, c, d) {
  const n1 = a + b, n0 = c + d, N = n1 + n0, K = a + c;
  const lo = Math.max(0, n1 - (N - K));
  const hi = Math.min(n1, K);
  const denom = comb(N, n1);
  const probs = new Map(); // x -> { num, den } with common denom
  for (let x = lo; x <= hi; x++) {
    probs.set(x, comb(K, x) * comb(N - K, n1 - x));
  }
  const numObs = probs.get(a);
  let numGreater = 0n, numLess = 0n, numTwo = 0n;
  for (let x = lo; x <= hi; x++) {
    const num = probs.get(x);
    if (x >= a) numGreater += num;
    if (x <= a) numLess += num;
    if (num <= numObs) numTwo += num; // exact rational ordering; common denominator
  }
  return {
    support: { x_min: lo, x_max: hi, n_total: N },
    p_greater: ratioToNumber(numGreater, denom),
    p_less: ratioToNumber(numLess, denom),
    p_two_sided: ratioToNumber(numTwo, denom),
    exact_two_sided_fraction: {
      numerator: numTwo.toString(),
      denominator: denom.toString()
    }
  };
}

/* ---------- effect sizes ---------- */
function effects(a, b, c, d) {
  const n1 = a + b, n0 = c + d;
  const p1 = a / n1, p0 = c / n0;
  // RR (Mantel-Haenszel / Greenland-Robins point estimate + delta log CI)
  const rr = p1 / p0;
  const logRR = Math.log(rr);
  const seLogRR = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n0);
  const rrCI = [Math.exp(logRR - Z975 * seLogRR), Math.exp(logRR + Z975 * seLogRR)];
  // OR (Woolf / Robins-Breslow-Greenland delta log CI)
  const or = (a * d) / (b * c);
  const logOR = Math.log(or);
  const seLogOR = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
  const orCI = [Math.exp(logOR - Z975 * seLogOR), Math.exp(logOR + Z975 * seLogOR)];
  // RD (Wald)
  const rd = p1 - p0;
  const seRD = Math.sqrt((p1 * (1 - p1)) / n1 + (p0 * (1 - p0)) / n0);
  const rdCI = [rd - Z975 * seRD, rd + Z975 * seRD];
  const fisher = fisherExact2x2(a, b, c, d);
  return {
    counts: { a, b, c, d, n_exposed: n1, n_control: n0, n_total: n1 + n0 },
    risks: { exposed: p1, control: p0 },
    rr: { estimate: rr, log_estimate: logRR, log_se: seLogRR, ci95: rrCI },
    or: { estimate: or, log_estimate: logOR, log_se: seLogOR, ci95: orCI },
    rd: { estimate: rd, se: seRD, ci95: rdCI },
    fisher
  };
}

/* ---------- main ---------- */
const report = {
  schema: 'drwho.skeptic.recompute.v1',
  kill_id: 'K-0006',
  generated_at: new Date().toISOString(),
  independence: {
    imports: ['node:fs', 'node:path', 'node:crypto'],
    imports_tool_0001: false,
    imports_evidence_verify_scripts: false,
    method: 'own textbook RR/OR/RD with z=1.959963984540054; exact BigInt hypergeometric Fisher two-sided'
  },
  tolerance: { relative: 1e-9, fisher_p_absolute: 1e-12 },
  claims: {}
};

let maxRel = 0, maxPAbs = 0, allPass = true, spansPass = 0, hashPass = 0;

for (const id of CLAIMS) {
  const passportPath = path.join(ROOT, 'evidence', `${id}.json`);
  const resultPath = path.join(ROOT, 'evidence', `${id}-result.json`);
  const passport = JSON.parse(fs.readFileSync(passportPath, 'utf8'));
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  const srcPath = path.join(ROOT, 'sources', `${passport.source_id}.json`);
  const src = JSON.parse(fs.readFileSync(srcPath, 'utf8'));

  const input = result.input.studies[0];
  const { a, b, c, d } = input;
  const mine = effects(a, b, c, d);
  const ref = result.results.studies[0];

  const fieldChecks = [];
  const push = (label, mineV, refV, kind) => {
    const rd_ = kind === 'p' ? Math.abs(mineV - refV) : relDiff(mineV, refV);
    const limit = kind === 'p' ? 1e-12 : 1e-9;
    if (kind === 'p') maxPAbs = Math.max(maxPAbs, rd_);
    else maxRel = Math.max(maxRel, rd_);
    const ok = rd_ <= limit;
    if (!ok) allPass = false;
    fieldChecks.push({ field: label, mine: mineV, ref: refV, diff: rd_, limit, pass: ok });
  };
  push('rr.estimate', mine.rr.estimate, ref.rr.estimate);
  push('rr.ci95[0]', mine.rr.ci95[0], ref.rr.ci95[0]);
  push('rr.ci95[1]', mine.rr.ci95[1], ref.rr.ci95[1]);
  push('rr.log_estimate', mine.rr.log_estimate, ref.rr.log_estimate);
  push('rr.log_se', mine.rr.log_se, ref.rr.log_se);
  push('or.estimate', mine.or.estimate, ref.or.estimate);
  push('or.ci95[0]', mine.or.ci95[0], ref.or.ci95[0]);
  push('or.ci95[1]', mine.or.ci95[1], ref.or.ci95[1]);
  push('or.log_estimate', mine.or.log_estimate, ref.or.log_estimate);
  push('or.log_se', mine.or.log_se, ref.or.log_se);
  push('rd.estimate', mine.rd.estimate, ref.rd.estimate);
  push('rd.se', mine.rd.se, ref.rd.se);
  push('rd.ci95[0]', mine.rd.ci95[0], ref.rd.ci95[0]);
  push('rd.ci95[1]', mine.rd.ci95[1], ref.rd.ci95[1]);
  push('fisher.p_greater', mine.fisher.p_greater, ref.fisher.p_greater, 'p');
  push('fisher.p_less', mine.fisher.p_less, ref.fisher.p_less, 'p');
  push('fisher.p_two_sided', mine.fisher.p_two_sided, ref.fisher.p_two_sided, 'p');

  // counts consistency (a+b=n_exposed etc. as declared by the result)
  const countsOk =
    ref.counts.n_exposed === a + b && ref.counts.n_control === c + d &&
    ref.counts.n_total === a + b + c + d;

  // text_span verbatim in sources
  const span = passport.text_span;
  const spanOk = typeof span === 'string' && typeof src.text === 'string' && src.text.includes(span);

  // declared hashes vs actual bytes (independent integrity check)
  const scriptActual = sha256(fs.readFileSync(path.join(ROOT, passport.recompute.script_path.replaceAll('/', path.sep))));
  const resultActual = sha256(fs.readFileSync(resultPath));
  const scriptHashOk = scriptActual === passport.recompute.script_hash;
  const resultHashOk = resultActual === passport.recompute.result_hash;

  if (spanOk) spansPass++;
  if (scriptHashOk && resultHashOk) hashPass++;

  report.claims[id] = {
    study: input.study,
    source_id: passport.source_id,
    source_text_sha256: sha256(fs.readFileSync(srcPath)),
    counts: { a, b, c, d },
    counts_consistent: countsOk,
    mine: {
      rr: mine.rr, or: mine.or, rd: mine.rd, risks: mine.risks, fisher: mine.fisher
    },
    reference: {
      rr: ref.rr, or: ref.or, rd: ref.rd, risks: ref.risks, fisher: ref.fisher
    },
    field_checks: fieldChecks,
    field_pass: fieldChecks.every((x) => x.pass),
    text_span_check: {
      pass: spanOk,
      span_length: typeof span === 'string' ? span.length : null,
      source_path: `sources/${passport.source_id}.json`
    },
    declared_hash_check: {
      script_declared: passport.recompute.script_hash,
      script_actual: scriptActual,
      script_pass: scriptHashOk,
      result_declared: passport.recompute.result_hash,
      result_actual: resultActual,
      result_pass: resultHashOk
    }
  };
}

report.summary = {
  claims_checked: CLAIMS.length,
  all_field_checks_pass: allPass,
  max_relative_error: maxRel,
  max_fisher_p_absolute_difference: maxPAbs,
  text_spans_verbatim: spansPass,
  text_spans_total: CLAIMS.length,
  declared_hash_pairs_pass: hashPass,
  declared_hash_pairs_total: CLAIMS.length
};

const outPath = path.join(ROOT, 'kills', 'recompute-K0006.json');
const out = JSON.stringify(report, null, 2) + '\n';
fs.writeFileSync(outPath, out, 'utf8');
report.artifact = { path: 'kills/recompute-K0006.json', sha256: sha256(Buffer.from(out)) };
console.log(JSON.stringify({
  summary: report.summary,
  artifact: report.artifact,
  script_sha256: sha256(fs.readFileSync(process.argv[1] || path.join(ROOT, 'kills', 'recompute-K0006.mjs')))
}, null, 2));
if (!allPass || spansPass !== CLAIMS.length) process.exit(1);
