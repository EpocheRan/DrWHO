// Scout helper (write scope: sources/scout/). Retry the EPMC queries that failed under
// concurrent load (429/5xx/timeout). Sequential + backoff, no fabricated counts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WS = path.resolve(process.cwd());
const TOOL = path.join(WS, 'tools', 'sandbox', 'tool-0002.mjs');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const jobs = [
  { name: 'epmc-snus-dyspepsia', query: '"snus" AND "dyspepsia"', max: 30 },
  { name: 'epmc-snus-abdominal-pain', query: '"snus" AND "abdominal pain"', max: 30 },
  { name: 'epmc-snus-vomiting', query: '"snus" AND "vomiting"', max: 30 },
  { name: 'epmc-snus-reflux', query: '"snus" AND "reflux"', max: 30 },
  { name: 'epmc-snus-heartburn', query: '"snus" AND "heartburn"', max: 30 },
  { name: 'epmc-snow-nrt-gi-adverse', query: '"nicotine replacement" AND "gastrointestinal" AND "adverse"', max: 100 },
  { name: 'epmc-snow-smokeless-ulcer-cohort', query: '"smokeless tobacco" AND "peptic ulcer"', max: 60 },
  { name: 'epmc-snow-oral-nicotine-upper-gi', query: '"oral nicotine" AND "gastrointestinal"', max: 60 },
];

const results = [];
for (const j of jobs) {
  const out = `sources/scout/${j.name}.json`;
  let hits = null;
  let err = null;
  for (let attempt = 1; attempt <= 3 && hits === null; attempt += 1) {
    try {
      execFileSync(process.execPath, [TOOL, 'search', '--db', 'epmc', '--query', j.query, '--max', String(j.max), '--out', path.join(WS, out)], {
        cwd: WS, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8',
      });
      const arr = JSON.parse(fs.readFileSync(path.join(WS, out), 'utf8'));
      hits = Array.isArray(arr) ? arr.length : null;
    } catch (e) {
      err = String(e && e.message || e).slice(0, 200);
      sleep(4000 * attempt);
    }
    if (hits !== null) break;
    sleep(2000);
  }
  results.push({ name: j.name, query: j.query, max: j.max, out, hits, error: err });
  process.stderr.write(`${j.name} :: hits=${hits}${err && hits === null ? ' ERR=' + err : ''}\n`);
}
fs.writeFileSync(path.join(WS, 'sources', 'scout', '_epmc-retry-summary.jsonl'), JSON.stringify(results, null, 2), 'utf8');
console.log(JSON.stringify(results, null, 2));
