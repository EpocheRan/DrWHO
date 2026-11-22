#!/usr/bin/env node
/**
 * CL-0016 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 尼古丁含片 4 mg（Nicotine，n=119） vs 匹配安慰剂含片 4 mg（4 mg Placebo，n=118）, 恶心（Nausea） 7/119 vs 8/118.
 * 2x2: a=7, b=112, c=8, d=110.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0016-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0016';
const STUDIES = [
  { study: 'PMC7012347 Nausea 4 mg lozenge vs placebo', a: 7, b: 112, c: 8, d: 110 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
