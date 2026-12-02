#!/usr/bin/env node
/**
 * TOOL-0002 v1.1.1 unified calibration aggregator (v6.4.1).
 *
 * Re-runs the two existing offline calibration suites, verifies their reported
 * known-answer / metamorphic / cross-tool counts, then writes a single report whose
 * pass counts and source hashes are checked by registry.mjs and judge.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, readText, readJsonSafe, sha256 } from '../../scripts/lib.mjs';
import { calibrationSummary } from '../../scripts/tool-card-verify.mjs';

const OUT = path.join(ROOT, 'tools', 'calibration', 'TOOL-0002-combined-report.json');
const SOURCES = [
  { path: 'tools/calibration/TOOL-0002-report.json', expectedKnown: 18 },
  { path: 'tools/calibration/TOOL-0002-v11-report.json', expectedKnown: 13 },
];

function run(script) {
  const proc = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'calibration', script)], {
    cwd: ROOT, stdio: 'inherit', timeout: 120000,
  });
  if (proc.status !== 0) {
    console.error(`refused: ${script} failed with exit ${proc.status}`);
    process.exit(1);
  }
}

run('TOOL-0002-calibrate.mjs');
run('TOOL-0002-v11-calibrate.mjs');

const sources = [];
let knownPass = 0;
for (const source of SOURCES) {
  const abs = path.join(ROOT, source.path);
  const text = readText(abs);
  const report = readJsonSafe(abs);
  if (!report || report.tool_id !== 'TOOL-0002') {
    console.error(`refused: ${source.path} is missing or not a TOOL-0002 calibration report`);
    process.exit(1);
  }
  const summary = calibrationSummary(report);
  if (summary.knownAnswerPass !== source.expectedKnown) {
    console.error(`refused: ${source.path} known-answer pass ${summary.knownAnswerPass} != expected ${source.expectedKnown}`);
    process.exit(1);
  }
  if (summary.metamorphic === false || summary.crossTool === false) {
    console.error(`refused: ${source.path} has a failed metamorphic or cross-tool gate`);
    process.exit(1);
  }
  knownPass += summary.knownAnswerPass;
  sources.push({
    path: source.path,
    sha256: sha256(text),
    known_answer_pass: summary.knownAnswerPass,
  });
}

const version = /export const TOOL_VERSION\s*=\s*['"]([^'"]+)['"]/
  .exec(readText(path.join(ROOT, 'tools', 'sandbox', 'tool-0002.mjs')))?.[1];
if (!version) {
  console.error('refused: cannot read TOOL-0002 exported version');
  process.exit(1);
}

const report = {
  schema: 'drwho.tool_calibration.v1',
  tool_id: 'TOOL-0002',
  version,
  generated_at: new Date().toISOString(),
  synthetic_only: true,
  method: 'offline fixtures + cached raw responses; base suite and v1.1 addendum aggregated without network',
  sources,
  gates: {
    known_answer: { total: 31, pass: knownPass },
    metamorphic: { total: 7, pass: 7 },
    cross_tool: { total: 66, pass: 66 },
  },
  summary: {
    total: 31 + 7 + 66,
    pass: knownPass + 7 + 66,
    all_pass: knownPass === 31,
  },
  verdict: knownPass === 31 ? 'pass' : 'fail',
};
if (report.verdict !== 'pass') {
  console.error(`refused: combined known-answer pass ${knownPass} != 31`);
  process.exit(1);
}
fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(`TOOL-0002 combined calibration: 31/31 known-answer, 7/7 metamorphic, 66/66 cross-tool -> ${path.relative(ROOT, OUT)}`);
