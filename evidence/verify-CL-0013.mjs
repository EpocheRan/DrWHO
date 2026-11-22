#!/usr/bin/env node
/**
 * CL-0013 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 尼古丁口腔薄膜 2.5 mg（Nicotine Mouth Strip，EG000，atRisk=100） vs 尼古丁含片 2.0 mg（Nicotine Lozenge，EG001，atRisk=100）, 消化不良（Dyspepsia） 6/100 vs 8/100.
 * 2x2: a=6, b=94, c=8, d=92.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0013-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0013';
const STUDIES = [
  { study: 'NCT00682461 Dyspepsia mouth strip vs lozenge', a: 6, b: 94, c: 8, d: 92 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
