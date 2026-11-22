#!/usr/bin/env node
/**
 * CL-0022 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT01506908 Nausea Nicotine Lozenge 4 mg vs Placebo Lozenge, Nausea 计数 a=24/162 vs c=1/161.
 * 2x2: a=24, b=138, c=1, d=160. a+b=162, c+d=161.
 * Counts originate from src-0026 (TOOL-0002 extract of the ClinicalTrials.gov API v2
 * resultsSection, NCT NCT01506908); this script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0022-result.json, and prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0022';
const STUDIES = [
  { study: 'NCT01506908 Nausea Nicotine Lozenge 4 mg vs Placebo Lozenge', a: 24, b: 138, c: 1, d: 160 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
