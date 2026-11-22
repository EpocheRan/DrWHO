// Scout helper (write scope: sources/scout/). Runs the exact EPMC queries through
// TOOL-0002 with literal quotes preserved, and prints a reproducible hit summary.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WS = path.resolve(process.cwd());
const TOOL = path.join(WS, 'tools', 'sandbox', 'tool-0002.mjs');
const OUTDIR = path.join(WS, 'sources', 'scout');

const exposures = [
  'nicotine patch',
  'nicotine gum',
  'nicotine lozenge',
  'nicotine pouch',
  'snus',
  'nicotine sublingual',
  'oral nicotine',
];
const outcomes = ['nausea', 'dyspepsia', 'abdominal pain', 'vomiting', 'reflux', 'heartburn'];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const jobs = [];
for (const e of exposures) {
  for (const o of outcomes) {
    jobs.push({
      label: `${e} x ${o}`,
      query: `"${e}" AND "${o}"`,
      out: `sources/scout/epmc-${slug(e)}-${slug(o)}.json`,
    });
  }
}
jobs.push(
  { label: 'snus peptic ulcer', query: '"snus" AND "peptic ulcer"', out: 'sources/scout/epmc-snus-peptic-ulcer.json' },
  { label: 'nicotine ulcer healing', query: '"nicotine" AND "ulcer" AND "healing"', out: 'sources/scout/epmc-nicotine-ulcer-healing.json' },
  { label: 'nicotine gum versus patch adverse events', query: '"nicotine gum" AND "nicotine patch" AND "adverse events"', out: 'sources/scout/epmc-nicotine-gum-versus-patch-adverse-events.json' },
  { label: 'snus gastric cancer', query: '"snus" AND "gastric cancer"', out: 'sources/scout/epmc-snus-gastric-cancer.json' },
  { label: 'snus gastric ulcer cohort', query: '"snus" AND "gastric ulcer"', out: 'sources/scout/epmc-snus-gastric-ulcer.json' },
  { label: 'nicotine sublingual nausea', query: '"nicotine sublingual" AND "nausea"', out: 'sources/scout/epmc-nicotine-sublingual-nausea.json' },
  { label: 'nicotine patch dyspepsia', query: '"nicotine patch" AND "dyspepsia"', out: 'sources/scout/epmc-nicotine-patch-dyspepsia.json' },
  { label: 'gum vs patch randomised', query: '"nicotine gum" AND "nicotine patch" AND "randomised"', out: 'sources/scout/epmc-gum-vs-patch-randomised.json' },
);

const results = [];
for (const j of jobs) {
  let hits = null;
  let err = null;
  try {
    execFileSync(process.execPath, [TOOL, 'search', '--db', 'epmc', '--query', j.query, '--max', '30', '--out', path.join(WS, j.out)], {
      cwd: WS,
      stdio: ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
    });
    const raw = fs.readFileSync(path.join(WS, j.out), 'utf8');
    const arr = JSON.parse(raw);
    hits = Array.isArray(arr) ? arr.length : null;
  } catch (e) {
    err = String(e && e.message || e).slice(0, 300);
  }
  results.push({ label: j.label, query: j.query, out: j.out, hits, error: err });
  process.stderr.write(`${j.label} :: hits=${hits}${err ? ' ERR=' + err : ''}\n`);
}
fs.writeFileSync(path.join(OUTDIR, '_epmc-matrix-summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
