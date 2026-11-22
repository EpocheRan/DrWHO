// Scout helper (write scope: sources/scout/). Targeted snowballing searches: trace the
// src-0008 HTA route-comparison claims to primary RCTs and find snus/ulcer cohorts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WS = path.resolve(process.cwd());
const TOOL = path.join(WS, 'tools', 'sandbox', 'tool-0002.mjs');

const jobs = [
  { name: 'snow-gum-vs-patch-ae', query: '"nicotine gum" AND "nicotine patch" AND "adverse"', max: 100 },
  { name: 'snow-gum-vs-patch-rct', query: '"nicotine gum" AND "nicotine patch" AND "randomized"', max: 100 },
  { name: 'snow-sublingual-vs-patch', query: '"sublingual" AND "nicotine" AND "patch" AND "nausea"', max: 100 },
  { name: 'snow-nrt-gi-adverse', query: '"nicotine replacement" AND "gastrointestinal" AND "adverse"', max: 100 },
  { name: 'snow-nrt-network-meta', query: '"nicotine replacement" AND "network meta-analysis" AND "adverse"', max: 60 },
  { name: 'snow-snus-peptic-ulcer', query: '"snus" AND "peptic ulcer"', max: 100 },
  { name: 'snow-snus-gastric-cancer', query: '"snus" AND "gastric cancer"', max: 100 },
  { name: 'snow-snus-ulcer-healing', query: '"nicotine" AND "ulcer healing"', max: 60 },
  { name: 'snow-smokeless-ulcer-cohort', query: '"smokeless tobacco" AND "peptic ulcer"', max: 60 },
  { name: 'snow-oral-nicotine-upper-gi', query: '"oral nicotine" AND "gastrointestinal"', max: 60 },
];

const results = [];
for (const j of jobs) {
  const out = `sources/scout/epmc-${j.name}.json`;
  let hits = null;
  let err = null;
  try {
    execFileSync(process.execPath, [TOOL, 'search', '--db', 'epmc', '--query', j.query, '--max', String(j.max), '--out', path.join(WS, out)], {
      cwd: WS, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8',
    });
    const arr = JSON.parse(fs.readFileSync(path.join(WS, out), 'utf8'));
    hits = Array.isArray(arr) ? arr.length : null;
  } catch (e) { err = String(e && e.message || e).slice(0, 300); }
  results.push({ name: j.name, query: j.query, max: j.max, out, hits, error: err });
  process.stderr.write(`${j.name} :: hits=${hits}${err ? ' ERR=' + err : ''}\n`);
}
fs.writeFileSync(path.join(WS, 'sources', 'scout', '_epmc-snowball-summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
