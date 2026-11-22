#!/usr/bin/env node
/**
 * CL-0006 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM COUNTS: H. pylori recurrence 4/83 smokers (4.8%) vs 9/204 nonsmokers (4.4%).
 * 2x2: a=4 (exposed events), b=79 (exposed non-events),
 *       c=9 (control events), d=195 (control non-events).
 * This script is deterministic and offline: it imports tools/sandbox/tool-0001.mjs,
 * writes evidence/CL-0006-result.json, and prints the same canonical JSON.
 * It performs NO network access and reads no file other than the tool module.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0006';

const STUDIES = [
  { study: 'PMID 9068465 Chan 1997: smokers vs non/ex-smokers, H. pylori recurrence after eradication', a: 4, b: 79, c: 9, d: 195 },
];

const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
