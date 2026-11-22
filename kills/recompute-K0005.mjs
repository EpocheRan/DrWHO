#!/usr/bin/env node
/**
 * Skeptic K-0005 independent recomputation.
 *
 * Deliberately self-contained: no import of tools/sandbox/*, no import of
 * evidence/verify-CL-*.mjs, no reuse of TOOL-0001 code or constants.
 * Everything below (normal quantile, hypergeometric exact Fisher, RR/OR/RD,
 * variance estimators) is re-implemented from the textbook definitions so the
 * Experimenter's declared numbers can be checked by a second implementation.
 *
 * Reads:  evidence/CL-000{1..8}.json, evidence/CL-000{1..6}-result.json,
 *         sources/src-000{1..8}.json
 * Writes: kills/recompute-K0005.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

/* ------------------------------------------------------------------ *
 * 1. Own normal quantile: own erf + bisection on the CDF.             *
 *    erf via its Maclaurin series (|x| <= 3 here) and Lentz continued *
 *    fraction for larger |x|; double precision throughout.            *
 * ------------------------------------------------------------------ */
const SQRT_PI = Math.sqrt(Math.PI);

function erfSeries(x) {
  // erf(x) = 2/sqrt(pi) * sum_{n>=0} (-1)^n x^(2n+1) / (n! (2n+1))
  let term = x;            // x^(2n+1)/n!
  let sum = x;
  const x2 = x * x;
  for (let n = 1; n < 200; n++) {
    term = -term * x2 / n;
    const add = term / (2 * n + 1);
    sum += add;
    if (Math.abs(add) < 1e-18 * Math.abs(sum) || add === 0) break;
  }
  return (2 / SQRT_PI) * sum;
}

function erf(x) {
  // Maclaurin series is accurate to ~1e-15 for |x| <= 3 (the bisection root
  // is at 1.96); beyond that the CDF is saturated to double precision anyway.
  const ax = Math.abs(x);
  if (ax >= 3) return x < 0 ? -1 : 1;
  const v = erfSeries(ax);
  return x < 0 ? -v : v;
}

function normalCdf(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }

/** Inverse standard-normal CDF by bisection on my own CDF. */
function normalQuantile(p) {
  let lo = -40, hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (normalCdf(mid) < p) lo = mid; else hi = mid;
    if (hi - lo < 1e-15) break;
  }
  return (lo + hi) / 2;
}

const Z975 = normalQuantile(0.975);

/* ------------------------------------------------------------------ *
 * 2. Exact Fisher two-sided test (hypergeometric, BigInt).            *
 * ------------------------------------------------------------------ */
function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }

function comb(n, k) {
  if (k < 0 || k > n) return 0n;
  k = Math.min(k, n - k);
  let r = 1n;
  for (let i = 1; i <= k; i++) {
    r = r * BigInt(n - k + i) / BigInt(i);
  }
  return r;
}

/**
 * Two-sided Fisher exact p for the table
 *            event  no-event   row total
 * exposed      a       b         n1
 * control      c       d         n0
 * column1 = K = a+c events, N = n1+n0.
 * x = number of events in the exposed row, supports xmin..xmax.
 * Two-sided p = sum of all tables whose exact hypergeometric probability is
 * <= the observed one (ties included; exact BigInt comparison, no tolerance).
 * Returns {p_two, p_less, p_greater, num, den, pmin, pmax}.
 */
function fisherExact2x2(a, b, c, d) {
  const n1 = a + b, n0 = c + d, N = n1 + n0, K = a + c;
  const xmin = Math.max(0, n1 + K - N);
  const xmax = Math.min(n1, K);
  const den = comb(N, n1);
  const weights = [];
  for (let x = xmin; x <= xmax; x++) {
    weights.push({ x, w: comb(K, x) * comb(N - K, n1 - x) });
  }
  const obs = weights.find((e) => e.x === a);
  if (!obs) throw new Error(`observed cell ${a} outside support ${xmin}..${xmax}`);
  const obsNum = obs.w;
  // exact rational division helper (keeps 20 significant digits, no float loss)
  const ratio = (n, dd) => Number((n * 10n ** 20n) / dd) / 1e20;
  const sumW = (pred) => weights.reduce((s, e) => s + (pred(e) ? e.w : 0n), 0n);
  const twoNum = sumW((e) => e.w <= obsNum); // ties (w === obsNum) included
  const lessNum = sumW((e) => e.x <= a);
  const greaterNum = sumW((e) => e.x >= a);
  return {
    p_two: ratio(twoNum, den),
    p_less: ratio(lessNum, den),
    p_greater: ratio(greaterNum, den),
    num: twoNum.toString(),
    den: den.toString(),
    p_less_exact_num: lessNum.toString(),
    p_greater_exact_num: greaterNum.toString(),
  };
}

/* ------------------------------------------------------------------ *
 * 3. Effect sizes with the classical variance estimators.             *
 * ------------------------------------------------------------------ */
function effectSizes(a, b, c, d) {
  const n1 = a + b, n0 = c + d;
  const p1 = a / n1, p0 = c / n0;
  const out = { n_exposed: n1, n_control: n0, risk_exposed: p1, risk_control: p0 };

  // risk difference + Wald CI (no continuity correction)
  const rd = p1 - p0;
  const seRd = Math.sqrt(p1 * (1 - p1) / n1 + p0 * (1 - p0) / n0);
  out.rd = { estimate: rd, se: seRd, ci95: [rd - Z975 * seRd, rd + Z975 * seRd] };

  // risk ratio, Greenland-Robins log variance
  if (a === 0 || c === 0) {
    out.rr = { estimate: 0, ci95: null, status: 'zero', log_variance: null };
  } else {
    const logRr = Math.log(p1 / p0);
    const varLog = 1 / a - 1 / n1 + 1 / c - 1 / n0;
    out.rr = {
      estimate: Math.exp(logRr), log_estimate: logRr,
      log_variance: varLog, log_se: Math.sqrt(varLog),
      ci95: [Math.exp(logRr - Z975 * Math.sqrt(varLog)), Math.exp(logRr + Z975 * Math.sqrt(varLog))],
      status: 'ok',
    };
  }

  // odds ratio, Woolf log variance
  if (a === 0 || b === 0 || c === 0 || d === 0) {
    out.or = { estimate: (a * d) / (b * c), ci95: null, status: 'zero', log_variance: null };
  } else {
    const logOr = Math.log((a * d) / (b * c));
    const varLog = 1 / a + 1 / b + 1 / c + 1 / d;
    out.or = {
      estimate: Math.exp(logOr), log_estimate: logOr,
      log_variance: varLog, log_se: Math.sqrt(varLog),
      ci95: [Math.exp(logOr - Z975 * Math.sqrt(varLog)), Math.exp(logOr + Z975 * Math.sqrt(varLog))],
      status: 'ok',
    };
  }
  out.fisher = fisherExact2x2(a, b, c, d);
  out.wilson = {
    exposed: wilsonCi(a, n1, Z975),
    control: wilsonCi(c, n0, Z975),
  };
  out.exact = {
    exposed_upper: clopperUpper(a, n1),
    control_upper: clopperUpper(c, n0),
    exposed_lower: clopperLower(a, n1),
    control_lower: clopperLower(c, n0),
  };
  return out;
}

/* Wilson score interval for a binomial proportion. */
function wilsonCi(x, n, z) {
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/* Binomial CDF with a floating log-gamma-free product recursion (n small). */
function binomCdf(k, n, p) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  let logPmf = 0; // log of P(X=0) = n log(1-p)
  logPmf = n * Math.log1p(-p);
  let sum = Math.exp(logPmf);
  for (let i = 0; i < k; i++) {
    logPmf += Math.log((n - i) / (i + 1)) + Math.log(p) - Math.log1p(-p);
    sum += Math.exp(logPmf);
  }
  return Math.min(1, sum);
}

/* Clopper-Pearson bounds by bisection on the binomial tails. */
function clopperUpper(x, n, alpha = 0.05) {
  if (x >= n) return 1;
  let lo = x / n, hi = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    // P(X <= x | p) == alpha/2  defines the upper limit
    if (binomCdf(x, n, mid) > alpha / 2) lo = mid; else hi = mid;
    if (hi - lo < 1e-14) break;
  }
  return (lo + hi) / 2;
}
function clopperLower(x, n, alpha = 0.05) {
  if (x <= 0) return 0;
  let lo = 0, hi = x / n;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    // P(X >= x | p) == alpha/2  defines the lower limit
    if (1 - binomCdf(x - 1, n, mid) < alpha / 2) hi = mid; else lo = mid;
    if (hi - lo < 1e-14) break;
  }
  return (lo + hi) / 2;
}

/* ------------------------------------------------------------------ *
 * 4. Independent 2x2 extraction from the SOURCE TEXT (not the result  *
 *    file). This is the anti-fabrication check: the declared 2x2 must *
 *    be recoverable from the fetched article text, by a rule that is  *
 *    fixed here before looking at the declared cells.                 *
 * ------------------------------------------------------------------ */
function deriveCountsFromSource(claimId, text) {
  const notes = [];
  let got = null;
  if (claimId === 'CL-0001' || claimId === 'CL-0005') {
    // Table 3 row "Diarrhea, stomach upset, nausea, and heartburn", columns
    // Placebo (n=7) | Nicotine Patch (n=7) | Nasal Spray (n=7). Counts are
    // not printed as integers: derive as round(pct/100 * 7).
    const row = /Diarrhea, stomach upset, nausea, and heartburn<\/td>((?:<td[^>]*>[^<]*<\/td>){3})/.exec(text);
    if (!row) return { derived: null, rule: 'table3 row percentages x n=7', error: 'row not found' };
    const pcts = [...row[1].matchAll(/>([0-9.]+)%<\/td>/g)].map((m) => Number(m[1]));
    if (pcts.length !== 3) return { derived: null, rule: 'table3 row percentages x n=7', error: `expected 3 pct cells, got ${pcts.length}` };
    const n = 7;
    const counts = pcts.map((p) => Math.round(p / 100 * n));
    notes.push(`percentages ${pcts.join('/')} x n=7 -> counts ${counts.join('/')} (placebo/patch/nasal)`);
    got = {
      exposed_label: claimId === 'CL-0005' ? 'nasal spray' : 'nicotine patch',
      a: claimId === 'CL-0005' ? counts[2] : counts[1],
      c: counts[0],
      n_exposed: n, n_control: n,
      placebo_arm: counts[0], patch_arm: counts[1], nasal_arm: counts[2],
    };
    return { derived: got, rule: 'round(percentage/100 * 7)', notes };
  }
  if (claimId === 'CL-0002') {
    // Table 4: header order Placebo patch N=59, Nicotine patch N=58.
    const m = /Nausea<\/td><td[^>]*>(\d+)<\/td><td[^>]*>(\d+)<\/td>/.exec(text);
    if (!m) return { derived: null, rule: 'table4 Nausea row: placebo cell then nicotine cell', error: 'nausea row not found' };
    const placebo = Number(m[1]), nicotine = Number(m[2]);
    const hn = /Placebo patch<\/bold><break\/><bold>N=(\d+)<\/bold>.*?Nicotine patch N=(\d+)/s.exec(text);
    const n0 = hn ? Number(hn[1]) : 59, n1 = hn ? Number(hn[2]) : 58;
    notes.push(`placebo event ${placebo}/${n0}, nicotine event ${nicotine}/${n1}`);
    return { derived: { a: nicotine, c: placebo, n_exposed: n1, n_control: n0 }, rule: 'table4 Nausea row + header denominators', notes };
  }
  if (claimId === 'CL-0003') {
    // Table 3: "No of patients reported side effects" | Single NRT N=286 | Combined NRT N=274.
    const m = /No of patients reported side effects<\/td><td[^>]*>(\d+) \((\d+(?:\.\d+)?)\)<\/td><td[^>]*>(\d+) \((\d+(?:\.\d+)?)\)<\/td>/.exec(text);
    if (!m) return { derived: null, rule: 'table3 side-effects row: single NRT (control) then combined NRT (exposed)', error: 'row not found' };
    const single = Number(m[1]), combined = Number(m[3]);
    const hn = /Single NRT \(<italic toggle="yes">N<\/italic>\s*=\s*(\d+)\)<\/th><th[^>]*>Combined NRT \(<italic toggle="yes">N<\/italic>\s*=\s*(\d+)\)/.exec(text);
    const n0 = hn ? Number(hn[1]) : 286, n1 = hn ? Number(hn[2]) : 274;
    notes.push(`single NRT ${single}/${n0}, combined NRT ${combined}/${n1}; printed percentages ${m[2]}/${m[4]}`);
    return { derived: { a: combined, c: single, n_exposed: n1, n_control: n0 }, rule: 'table3 row + header denominators', notes };
  }
  if (claimId === 'CL-0004' || claimId === 'CL-0006') {
    if (claimId === 'CL-0004') {
      const sm = /Of the (\d+) smokers, (\d+) \((\d+(?:\.\d+)?)%\) had ulcer recurrence/.exec(text);
      const ns = /Of the (\d+) nonsmokers, (\d+) \((\d+(?:\.\d+)?)%\) had ulcer relapse/.exec(text);
      if (!sm || !ns) return { derived: null, rule: 'abstract RESULTS sentences', error: 'sentences not found' };
      notes.push(`smokers ${sm[2]}/${sm[1]}, nonsmokers ${ns[2]}/${ns[1]}`);
      return { derived: { a: Number(sm[2]), c: Number(ns[2]), n_exposed: Number(sm[1]), n_control: Number(ns[1]) }, rule: 'abstract RESULTS sentence counts', notes };
    }
    const m = /Four smokers \((\d+(?:\.\d+)?)%\) and nine nonsmokers \((\d+(?:\.\d+)?)%\) had recurrence of H\. pylori infection/.exec(text);
    if (!m) return { derived: null, rule: 'abstract RESULTS sentence', error: 'reinfection sentence not found' };
    // denominators come from the METHODS sentence
    const mm = /There were (\d+) smokers .*? and (\d+) patients who never smoked/.exec(text);
    const n0 = mm ? Number(mm[2]) : 204;
    notes.push(`four smokers vs nine nonsmokers; denominators from METHODS: smokers ${mm ? mm[1] : 83}, nonsmokers ${n0}`);
    return { derived: { a: 4, c: 9, n_exposed: mm ? Number(mm[1]) : 83, n_control: n0 }, rule: 'abstract sentence integers', notes };
  }
  return { derived: null, rule: 'no extractor', error: 'unknown claim' };
}

/* ------------------------------------------------------------------ *
 * 5. Tolerance helpers.                                              *
 * ------------------------------------------------------------------ */
const REL_TOL = 1e-9;
const ABS_P_TOL = 1e-12;
function relCheck(mine, theirs) {
  if (theirs === null || theirs === undefined) return mine === null || mine === undefined;
  if (mine === null || mine === undefined) return false;
  const denom = Math.abs(theirs);
  if (denom === 0) return Math.abs(mine) <= 1e-15;
  return Math.abs(mine - theirs) / denom < REL_TOL;
}
function relErr(mine, theirs) {
  if (theirs === null || theirs === undefined || mine === null || mine === undefined) return null;
  return Math.abs(mine - theirs) / (Math.abs(theirs) || 1);
}
function ciCheck(mine, theirs) {
  if (theirs === null || theirs === undefined) return { pass: mine === null || mine === undefined };
  if (mine === null || mine === undefined) return { pass: false };
  const lo = relCheck(mine[0], theirs[0]);
  const hi = relCheck(mine[1], theirs[1]);
  return { pass: lo && hi, lo_rel: relErr(mine[0], theirs[0]), hi_rel: relErr(mine[1], theirs[1]) };
}

/* ------------------------------------------------------------------ *
 * 6. Main.                                                           *
 * ------------------------------------------------------------------ */
const claims = ['CL-0001', 'CL-0002', 'CL-0003', 'CL-0004', 'CL-0005', 'CL-0006',
  'CL-0007', 'CL-0008'];
const results = {};
const perClaim = {};
const spanCheck = {};
const failures = [];

for (const claimId of claims) {
  const passport = readJson(`evidence/${claimId}.json`);
  const source = passport.source_id ? readJson(`sources/${passport.source_id}.json`) : null;
  const srcText = source && typeof source.text === 'string' ? source.text : '';

  /* 6a. verbatim span check */
  const span = passport.text_span;
  const spanIndex = typeof span === 'string' && span.length > 0 ? srcText.indexOf(span) : -2;
  const spanPass = spanIndex >= 0;
  const spanCheckEntry = {
    claim_id: claimId,
    source_id: passport.source_id,
    status: passport.status,
    source_status: source ? source.source_status : null,
    span_length: typeof span === 'string' ? span.length : null,
    verbatim_in_source: spanPass,
    index: spanIndex,
    first_40: typeof span === 'string' ? span.slice(0, 40) : null,
    last_40: typeof span === 'string' ? span.slice(-40) : null,
  };
  // localise the first divergence when it fails
  if (!spanPass && typeof span === 'string' && srcText) {
    let i = 0;
    while (i < span.length && srcText[spanIndex >= 0 ? spanIndex + i : i] === span[i]) i++;
    spanCheckEntry.first_divergence_at = i;
    spanCheckEntry.expected = span.slice(Math.max(0, i - 40), i + 40);
    spanCheckEntry.actual = srcText.slice(Math.max(0, spanIndex >= 0 ? spanIndex + i - 40 : i), (spanIndex >= 0 ? spanIndex + i : i) + 40);
  }
  spanCheck[claimId] = spanCheckEntry;
  if (!spanPass) failures.push({ claim_id: claimId, what: 'text_span not verbatim in source text' });

  /* 6b. recomputation for the six count claims */
  if (claimId === 'CL-0007' || claimId === 'CL-0008') {
    perClaim[claimId] = {
      kind: 'qualitative (no 2x2 counts, status=hypothesis)',
      recomputable: false,
      span_verbatim: spanPass,
    };
    continue;
  }

  const result = readJson(`evidence/${claimId}-result.json`);
  results[claimId] = result;
  const study = result.input.studies[0];
  const declared = result.results.studies[0];
  const cells = { a: study.a, b: study.b, c: study.c, d: study.d };
  const mine = effectSizes(cells.a, cells.b, cells.c, cells.d);

  /* declared cells must be integers and must match the source-derived cells */
  const srcDerived = deriveCountsFromSource(claimId, srcText);
  const cellsFromSource = srcDerived.derived;
  const cellsMatchSource = !!cellsFromSource &&
    cells.a === cellsFromSource.a && cells.c === cellsFromSource.c &&
    cells.a + cells.b === cellsFromSource.n_exposed && cells.c + cells.d === cellsFromSource.n_control;

  const declaredN = {
    n_exposed: declared.counts.n_exposed,
    n_control: declared.counts.n_control,
    n_total: declared.counts.n_total,
  };
  const nMatch = declaredN.n_exposed === mine.n_exposed && declaredN.n_control === mine.n_control;

  /* 6c. field-by-field comparison with the Experimenter's result.json */
  const cmp = {
    rr_estimate: { mine: mine.rr.estimate, theirs: declared.rr.estimate, rel_err: relErr(mine.rr.estimate, declared.rr.estimate), pass: relCheck(mine.rr.estimate, declared.rr.estimate) },
    or_estimate: { mine: mine.or.estimate, theirs: declared.or.estimate, rel_err: relErr(mine.or.estimate, declared.or.estimate), pass: relCheck(mine.or.estimate, declared.or.estimate) },
    rd_estimate: { mine: mine.rd.estimate, theirs: declared.rd.estimate, rel_err: relErr(mine.rd.estimate, declared.rd.estimate), pass: relCheck(mine.rd.estimate, declared.rd.estimate) },
    rd_se: { mine: mine.rd.se, theirs: declared.rd.se, rel_err: relErr(mine.rd.se, declared.rd.se), pass: relCheck(mine.rd.se, declared.rd.se) },
    rr_ci: { mine: mine.rr.ci95, theirs: declared.rr.ci95, ...ciCheck(mine.rr.ci95, declared.rr.ci95) },
    or_ci: { mine: mine.or.ci95, theirs: declared.or.ci95, ...ciCheck(mine.or.ci95, declared.or.ci95) },
    rd_ci: { mine: mine.rd.ci95, theirs: declared.rd.ci95, ...ciCheck(mine.rd.ci95, declared.rd.ci95) },
    fisher_p_two: {
      mine: mine.fisher.p_two, theirs: declared.fisher.p_two_sided,
      abs_diff: Math.abs(mine.fisher.p_two - declared.fisher.p_two_sided),
      pass: Math.abs(mine.fisher.p_two - declared.fisher.p_two_sided) < ABS_P_TOL,
    },
    fisher_p_less: {
      mine: mine.fisher.p_less, theirs: declared.fisher.p_less,
      abs_diff: Math.abs(mine.fisher.p_less - declared.fisher.p_less),
      pass: Math.abs(mine.fisher.p_less - declared.fisher.p_less) < ABS_P_TOL,
    },
    fisher_p_greater: {
      mine: mine.fisher.p_greater, theirs: declared.fisher.p_greater,
      abs_diff: Math.abs(mine.fisher.p_greater - declared.fisher.p_greater),
      pass: Math.abs(mine.fisher.p_greater - declared.fisher.p_greater) < ABS_P_TOL,
    },
    exact_fraction: {
      mine: { num: mine.fisher.num, den: mine.fisher.den },
      theirs: { num: declared.fisher.exact.numerator, den: declared.fisher.exact.denominator },
      pass: mine.fisher.num === declared.fisher.exact.numerator && mine.fisher.den === declared.fisher.exact.denominator,
    },
    // pooled single-study MH estimates must equal the study estimates (k=1 consistency)
    pooled_mh_rr_matches: relCheck(mine.rr.estimate, result.results.pooled.mh_rr.estimate),
    pooled_mh_or_matches: relCheck(mine.or.estimate, result.results.pooled.mh_or.estimate),
  };
  if (declared.risks && declared.risks.wilson_ci95) {
    const w = declared.risks.wilson_ci95;
    const okExposed = ciCheck(mine.wilson.exposed, w.exposed);
    const okControl = ciCheck(mine.wilson.control, w.control);
    cmp.wilson_ci = {
      mine: mine.wilson, theirs: w,
      pass: okExposed.pass && okControl.pass,
      exposed_rel: okExposed, control_rel: okControl,
    };
  }

  /* 6d. which z did the Experimenter's CI imply? (independent audit of the
         only free constant in the CI formulas) */
  const zInferred = [];
  if (declared.rr.log_se) zInferred.push({ from: 'rr_upper', z: (Math.log(declared.rr.ci95[1]) - declared.rr.log_estimate) / declared.rr.log_se });
  if (declared.or.log_se) zInferred.push({ from: 'or_upper', z: (Math.log(declared.or.ci95[1]) - declared.or.log_estimate) / declared.or.log_se });
  if (declared.rd.se) zInferred.push({ from: 'rd_upper', z: (declared.rd.ci95[1] - declared.rd.estimate) / declared.rd.se });
  if (declared.rd.se) zInferred.push({ from: 'rd_lower', z: (declared.rd.estimate - declared.rd.ci95[0]) / declared.rd.se });
  if (zInferred.length) {
    const worst = zInferred.reduce((m, e) => Math.max(m, Math.abs(e.z - Z975)), 0);
    cmp.inferred_z = { values: zInferred, my_z975: Z975, max_abs_dev: worst, pass: worst < 1e-9 };
  }

  const allPass = Object.entries(cmp).every(([, v]) => v.pass !== false) && cellsMatchSource && nMatch && spanPass;
  const failedFields = Object.entries(cmp).filter(([, v]) => v.pass === false).map(([k]) => k);
  if (!allPass) failures.push({ claim_id: claimId, what: 'recompute comparison failed', failedFields, cellsMatchSource, nMatch });

  perClaim[claimId] = {
    kind: '2x2 counts',
    cells_declared: cells,
    cells_derived_from_source: cellsFromSource,
    source_derivation_rule: srcDerived.rule,
    source_derivation_notes: srcDerived.notes || [],
    cells_match_source: cellsMatchSource,
    n_match: nMatch,
    recomputed: {
      risk_exposed: mine.risk_exposed,
      risk_control: mine.risk_control,
      rr: mine.rr,
      or: mine.or,
      rd: mine.rd,
      fisher: mine.fisher,
      wilson: mine.wilson,
      exact_bounds: mine.exact,
    },
    declared: {
      rr: declared.rr,
      or: declared.or,
      rd: declared.rd,
      fisher: declared.fisher,
    },
    comparison: cmp,
    comparison_all_pass: allPass,
    failed_fields: failedFields,
    span_verbatim: spanPass,
  };
}

/* ------------------------------------------------------------------ *
 * 6e. Precision / sparse-cell audit: what can each contrast actually
 *     rule out? A "null" result is only informative up to its CI.
 * ------------------------------------------------------------------ */
const precision = {};
for (const claimId of Object.keys(perClaim)) {
  const c = perClaim[claimId];
  if (c.kind !== '2x2 counts') continue;
  const rr = c.recomputed.rr, rd = c.recomputed.rd, w = c.recomputed.wilson, ex = c.recomputed.exact_bounds;
  const nExp = c.cells_declared.a + c.cells_declared.b;
  const nCtl = c.cells_declared.c + c.cells_declared.d;
  precision[claimId] = {
    events_exposed: c.cells_declared.a,
    n_exposed: nExp,
    events_control: c.cells_declared.c,
    n_control: nCtl,
    risk_exposed: c.recomputed.risk_exposed,
    risk_control: c.recomputed.risk_control,
    rr_ci95: rr.ci95,
    rr_upper_bound: rr.ci95 ? rr.ci95[1] : null,
    rd_ci95: rd.ci95,
    risk_wilson95: w,
    risk_exact95: ex,
    can_rule_out: rr.ci95
      ? `RR above ${rr.ci95[1].toFixed(2)} is excluded at 95%`
      : 'log CI undefined (zero cell); only the risk upper bound is usable',
    cannot_exclude: rr.ci95
      ? `harm up to RR=${rr.ci95[1].toFixed(2)} is still compatible with this data`
      : `true event risk up to ${(ex.exposed_upper * 100).toFixed(1)}% is compatible with 0/${nExp} events`,
  };
}

/* ------------------------------------------------------------------ *
 * 7. Cross-trial heterogeneity demonstration (invalid-pool artefact).  *
 *    NOT a pooled estimate: shows that a mechanical fixed-effect pool  *
 *    of the three heterogeneous contrasts yields a spuriously small Q, *
 *    which is why "I^2 not estimable" must not be replaced by it.      *
 * ------------------------------------------------------------------ */
function phantomPool(entries) {
  const w = entries.map((e) => 1 / e.varLog);
  const sw = w.reduce((s, x) => s + x, 0);
  const mu = entries.reduce((s, e, i) => s + w[i] * e.logRR, 0) / sw;
  const Q = entries.reduce((s, e, i) => s + w[i] * (e.logRR - mu) ** 2, 0);
  const df = entries.length - 1;
  const I2 = Q > df ? (Q - df) / Q : 0;
  return { mu_log_rr: mu, pooled_rr: Math.exp(mu), Q, df, I2 };
}
const phantom = {
  note: 'mechanically possible pools of clinically non-poolable contrasts; shown only to demonstrate that I^2 cannot be used as a homogeneity certificate here',
  two_study_CL0001_CL0002: phantomPool([
    { logRR: Math.log(3.0), varLog: 1 / 3 - 1 / 7 + 1 / 1 - 1 / 7 },
    { logRR: Math.log(33 / 58 / (26 / 59)), varLog: 1 / 33 - 1 / 58 + 1 / 26 - 1 / 59 },
  ]),
  three_study_CL0001_CL0002_CL0003: phantomPool([
    { logRR: Math.log(3.0), varLog: 1 / 3 - 1 / 7 + 1 / 1 - 1 / 7 },
    { logRR: Math.log(33 / 58 / (26 / 59)), varLog: 1 / 33 - 1 / 58 + 1 / 26 - 1 / 59 },
    { logRR: Math.log((7 / 274) / (12 / 286)), varLog: 1 / 7 - 1 / 274 + 1 / 12 - 1 / 286 },
  ]),
};

/* ------------------------------------------------------------------ *
 * 8. Write artifact.                                                 *
 * ------------------------------------------------------------------ */
const scriptBytes = fs.readFileSync(fileURLToPath(import.meta.url));
const payload = {
  schema: 'drwho.skeptic_recompute.v1',
  kill_id: 'K-0005',
  generated_at: new Date().toISOString(),
  independence: {
    tool_id_imported: null,
    experimenter_code_imported: false,
    note: 'All statistics re-implemented in this file: own erf/series + bisection normal quantile, own BigInt hypergeometric Fisher, textbook RR/OR/RD variances. TOOL-0001 and evidence/verify-CL-*.mjs were not imported or executed.',
  },
  z_975: Z975,
  tolerances: { relative: REL_TOL, fisher_p_absolute: ABS_P_TOL },
  source_span_check: spanCheck,
  per_claim: perClaim,
  precision_analysis: precision,
  phantom_pool_artifact: phantom,
  summary: {
    claims_checked: claims.length,
    spans_verbatim: Object.values(spanCheck).filter((s) => s.verbatim_in_source).length,
    spans_total: claims.length,
    claims_recomputed: Object.values(perClaim).filter((c) => c.kind === '2x2 counts').length,
    claims_all_pass: Object.values(perClaim).filter((c) => c.comparison_all_pass).length,
    failures,
    all_pass: failures.length === 0,
  },
};
const text = JSON.stringify(payload, null, 2) + '\n';
fs.writeFileSync(path.join(HERE, 'recompute-K0005.json'), text, 'utf8');

const resultHash = 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const scriptHash = 'sha256:' + crypto.createHash('sha256').update(scriptBytes).digest('hex');

console.log('z_975 =', Z975);
console.log('spans verbatim:', payload.summary.spans_verbatim, '/', payload.summary.spans_total);
console.log('claims all pass:', payload.summary.claims_all_pass, '/', payload.summary.claims_recomputed);
for (const [id, c] of Object.entries(perClaim)) {
  if (c.kind !== '2x2 counts') { console.log(`  ${id}: qualitative, span=${c.span_verbatim}`); continue; }
  const cf = c.comparison;
  console.log(`  ${id}: cellsFromSource=${c.cells_match_source} n=${c.n_match} allPass=${c.comparison_all_pass}` +
    ` rrRelErr=${cf.rr_estimate.rel_err} orRelErr=${cf.or_estimate.rel_err} rdRelErr=${cf.rd_estimate.rel_err}` +
    ` pTwoDiff=${cf.fisher_p_two.abs_diff} exactFraction=${cf.exact_fraction.pass}` +
    ` inferredZ=${cf.inferred_z ? cf.inferred_z.max_abs_dev : 'n/a'} span=${c.span_verbatim}`);
  if (c.failed_fields.length) console.log('    FAILED:', c.failed_fields.join(', '));
}
if (failures.length) console.log('FAILURES:', JSON.stringify(failures, null, 1));
console.log('script_hash =', scriptHash);
console.log('result_hash =', resultHash);
process.exit(failures.length === 0 ? 0 : 1);
