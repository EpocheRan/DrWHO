#!/usr/bin/env node
/**
 * CL-0021 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT00392379 Reflux Nicotine Lozenge vs Placebo Nicotine Lozenge, Reflux 计数 a=15/136 vs c=1/134.
 * 2x2: a=15, b=121, c=1, d=133. a+b=136, c+d=134.
 * Counts originate from src-0024 (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT NCT00392379); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0021-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0021';
const STUDIES = [
  { study: 'NCT00392379 Reflux Nicotine Lozenge vs Placebo Nicotine Lozenge', a: 15, b: 121, c: 1, d: 133 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
