#!/usr/bin/env node
/**
 * CL-0010 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 经口尼古丁口腔喷雾（Nicotine mouth spray，EG001，事件分析集 atRisk=597） vs 匹配安慰剂喷雾（Placebo，EG000，事件分析集 atRisk=601）, 恶心（Nausea） 59/597 vs 26/601.
 * 2x2: a=59, b=538, c=26, d=575.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0010-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0010';
const STUDIES = [
  { study: 'NCT02355665 Nausea mouth spray vs placebo', a: 59, b: 538, c: 26, d: 575 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
