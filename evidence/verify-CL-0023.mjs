#!/usr/bin/env node
/**
 * CL-0023 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT01506908 Dyspepsia Nicotine Lozenge 4 mg vs Placebo Lozenge, Dyspepsia 计数 a=7/162 vs c=0/161.
 * 2x2: a=7, b=155, c=0, d=161. a+b=162, c+d=161.
 * Counts originate from src-0027 (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT NCT01506908); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0023-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0023';
const STUDIES = [
  { study: 'NCT01506908 Dyspepsia Nicotine Lozenge 4 mg vs Placebo Lozenge', a: 7, b: 155, c: 0, d: 161 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
