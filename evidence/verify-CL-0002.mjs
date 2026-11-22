#!/usr/bin/env node
/**
 * CL-0002 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM COUNTS: Nausea 33/58 (nicotine patch) vs 26/59 (placebo patch); both arms on open-label varenicline.
 * 2x2: a=33 (exposed events), b=25 (exposed non-events),
 *       c=26 (control events), d=33 (control non-events).
 * This script is deterministic and offline: it imports tools/sandbox/tool-0001.mjs,
 * writes evidence/CL-0002-result.json, and prints the same canonical JSON.
 * It performs NO network access and reads no file other than the tool module.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0002';

const STUDIES = [
  { study: 'PMC4231450 Hajek 2013: nicotine patch vs placebo patch, both on varenicline (nausea)', a: 33, b: 25, c: 26, d: 33 },
];

const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
