#!/usr/bin/env node
/**
 * CL-0020 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT02351167 Indigestion Combination NRT and Counseling vs Placebo Medicine and Counseling, Indigestion 计数 a=41/275 vs c=36/273.
 * 2x2: a=41, b=234, c=36, d=237. a+b=275, c+d=273.
 * Counts originate from src-0022 (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT NCT02351167); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0020-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0020';
const STUDIES = [
  { study: 'NCT02351167 Indigestion Combination NRT and Counseling vs Placebo Medicine and Counseling', a: 41, b: 234, c: 36, d: 237 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
