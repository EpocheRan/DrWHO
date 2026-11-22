#!/usr/bin/env node
/**
 * CL-0001 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM COUNTS: 3/7 (42.9%) on nicotine patch vs 1/7 (14.3%) on placebo reported the composite GI adverse effect (n=7 per arm).
 * 2x2: a=3 (exposed events), b=4 (exposed non-events),
 *       c=1 (control events), d=6 (control non-events).
 * This script is deterministic and offline: it imports tools/sandbox/tool-0001.mjs,
 * writes evidence/CL-0001-result.json, and prints the same canonical JSON.
 * It performs NO network access and reads no file other than the tool module.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0001';

const STUDIES = [
  { study: 'PMC3169999 Oncken 2009: nicotine patch vs placebo patch (diarrhea/stomach upset/nausea/heartburn)', a: 3, b: 4, c: 1, d: 6 },
];

const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
