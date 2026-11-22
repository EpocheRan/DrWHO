#!/usr/bin/env node
/**
 * CL-0025 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT00332644 heartburn Nicotine Lozenge vs Nicotine Patch, heartburn 计数 a=31/260 vs c=2/262.
 * 2x2: a=31, b=229, c=2, d=260. a+b=260, c+d=262.
 * Counts originate from src-0030 (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT NCT00332644); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0025-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0025';
const STUDIES = [
  { study: 'NCT00332644 heartburn Nicotine Lozenge vs Nicotine Patch', a: 31, b: 229, c: 2, d: 260 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
