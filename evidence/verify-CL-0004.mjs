#!/usr/bin/env node
/**
 * CL-0004 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM COUNTS: Ulcer recurrence 3/83 smokers (3.6%) vs 4/204 nonsmokers (2.0%).
 * 2x2: a=3 (exposed events), b=80 (exposed non-events),
 *       c=4 (control events), d=200 (control non-events).
 * This script is deterministic and offline: it imports tools/sandbox/tool-0001.mjs,
 * writes evidence/CL-0004-result.json, and prints the same canonical JSON.
 * It performs NO network access and reads no file other than the tool module.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0004';

const STUDIES = [
  { study: 'PMID 9068465 Chan 1997: smokers vs non/ex-smokers, ulcer recurrence after H. pylori eradication', a: 3, b: 80, c: 4, d: 200 },
];

const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
