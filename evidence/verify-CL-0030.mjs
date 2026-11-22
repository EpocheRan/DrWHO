#!/usr/bin/env node
/**
 * CL-0030 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT01553084 hiccups, COMBINATION NRT (nicotine patch + nicotine
 * lozenge, EG001) vs NICOTINE PATCH ONLY (EG000), same trial.
 * 2x2 verbatim from sources/src-0041.json (TOOL-0002 `extract` of the
 * ClinicalTrials.gov API v2 resultsSection):
 *   EG001 26/421 vs EG000 0/241 -> a=26, b=395, c=0, d=241.
 * ZERO-CELL CASE: c=0. TOOL-0001 must report RR/OR status="infinite"
 * (estimate=null, estimate_label="Infinity", flags zero_cell_c/rr_infinite),
 * RD finite, and must NOT silently write 0 or apply a continuity correction.
 * The printed result is the raw tool output; no hand editing.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0030-result.json, prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0030';
const STUDIES = [
  { study: 'NCT01553084 Hiccups Combination NRT (patch+lozenge) vs Nicotine Patch only', a: 26, b: 395, c: 0, d: 241 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
