// Helper (Experimenter, T-0034): summarise the seven recomputed result files and
// compute exactly the sparse_underpowered rule the judge applies (judge.mjs:183-211).
import fs from 'node:fs';
const claims = ['CL-0019', 'CL-0020', 'CL-0021', 'CL-0022', 'CL-0023', 'CL-0024', 'CL-0025'];
const rows = [];
for (const c of claims) {
  const res = JSON.parse(fs.readFileSync(`evidence/${c}-result.json`, 'utf8'));
  const s = res.results.studies[0];
  const inp = res.input.studies[0];
  const n1 = inp.a + inp.b;
  const n2 = inp.c + inp.d;
  const rr = s.rr, or = s.or, rd = s.rd, f = s.fisher;
  const rrCi = Array.isArray(rr.ci95) ? rr.ci95 : null;
  const ratio = rrCi && rrCi[0] > 0 ? rrCi[1] / rrCi[0] : null;
  const sparse = Math.min(n1, n2) < 20 || (ratio !== null && ratio > 10);
  const fmt = (v) => (typeof v === 'number' ? Number(v.toPrecision(8)) : v);
  rows.push({ c, study: inp.study, a: inp.a, b: inp.b, c2: inp.c, d: inp.d, n1, n2, rr: fmt(rr.estimate), rr_ci: rrCi ? rrCi.map(fmt) : null, rr_status: rr.status, rr_label: rr.estimate_label ?? null, or: fmt(or.estimate), or_ci: or.ci95 ? or.ci95.map(fmt) : null, rd: fmt(rd.estimate), rd_ci: rd.ci95.map(fmt), fisher_p_two: f.p_two_sided, fisher_p_greater: f.p_greater, rr_ci_ratio: ratio === null ? null : fmt(ratio), sparse_expected: sparse });
}
console.log(JSON.stringify({ judge_sparse_rule: 'min(n1,n2)<20 || (rr.ci95[0]>0 && rr.ci95[1]/rr.ci95[0] > 10)', rows }, null, 2));
