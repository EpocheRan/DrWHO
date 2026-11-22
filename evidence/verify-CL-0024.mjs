#!/usr/bin/env node
/**
 * CL-0024 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT00332644 nausea Nicotine Lozenge vs Nicotine Patch, nausea 计数 a=44/260 vs c=25/262.
 * 2x2: a=44, b=216, c=25, d=237. a+b=260, c+d=262.
 * Counts originate from src-0029 (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT NCT00332644); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0024-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0024';
const STUDIES = [
  { study: 'NCT00332644 nausea Nicotine Lozenge vs Nicotine Patch', a: 44, b: 216, c: 25, d: 237 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
