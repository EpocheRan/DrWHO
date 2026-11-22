#!/usr/bin/env node
/**
 * CL-0029 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT01553084 indigestion, COMBINATION NRT (nicotine patch + nicotine
 * lozenge, EG001) vs NICOTINE PATCH ONLY (EG000), same trial.
 * 2x2 verbatim from sources/src-0040.json (TOOL-0002 `extract` of the
 * ClinicalTrials.gov API v2 resultsSection):
 *   EG001 42/421 vs EG000 4/241 -> a=42, b=379, c=4, d=237.
 * This script only re-derives RR/OR/RD/CI/Fisher p.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0029-result.json, prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0029';
const STUDIES = [
  { study: 'NCT01553084 Indigestion Combination NRT (patch+lozenge) vs Nicotine Patch only', a: 42, b: 379, c: 4, d: 237 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
