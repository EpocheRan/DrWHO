#!/usr/bin/env node
/**
 * CL-0005 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM COUNTS: 0/7 (0%) on nasal spray vs 1/7 (14.3%) on placebo; zero cell -> TOOL-0001 must emit RR=0 / OR=0, not Infinity.
 * 2x2: a=0 (exposed events), b=7 (exposed non-events),
 *       c=1 (control events), d=6 (control non-events).
 * This script is deterministic and offline: it imports tools/sandbox/tool-0001.mjs,
 * writes evidence/CL-0005-result.json, and prints the same canonical JSON.
 * It performs NO network access and reads no file other than the tool module.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0005';

const STUDIES = [
  { study: 'PMC3169999 Oncken 2009: nicotine nasal spray vs placebo (diarrhea/stomach upset/nausea/heartburn)', a: 0, b: 7, c: 1, d: 6 },
];

const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
