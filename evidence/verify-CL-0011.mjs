#!/usr/bin/env node
/**
 * CL-0011 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 尼古丁口腔薄膜 2.5 mg（Nicotine Mouth Strip，EG000，atRisk=100） vs 尼古丁含片 2.0 mg（Nicotine Lozenge，EG001，atRisk=100）, 恶心（Nausea） 11/100 vs 14/100.
 * 2x2: a=11, b=89, c=14, d=86.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0011-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0011';
const STUDIES = [
  { study: 'NCT00682461 Nausea mouth strip vs lozenge', a: 11, b: 89, c: 14, d: 86 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
