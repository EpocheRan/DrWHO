#!/usr/bin/env node
/**
 * CL-0015 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 尼古丁含片 2 mg（Nicotine，n=241） vs 匹配安慰剂含片 2 mg（2 mg Placebo，n=242）, 恶心（Nausea） 15/241 vs 10/242.
 * 2x2: a=15, b=226, c=10, d=232.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0015-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0015';
const STUDIES = [
  { study: 'PMC7012347 Nausea 2 mg lozenge vs placebo', a: 15, b: 226, c: 10, d: 232 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
