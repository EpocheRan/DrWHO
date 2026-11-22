#!/usr/bin/env node
/**
 * CL-0003 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM COUNTS: Any side effect 7/274 (2.6%) with patch+gum vs 12/286 (4.2%) with patch alone.
 * 2x2: a=7 (exposed events), b=267 (exposed non-events),
 *       c=12 (control events), d=274 (control non-events).
 * This script is deterministic and offline: it imports tools/sandbox/tool-0001.mjs,
 * writes evidence/CL-0003-result.json, and prints the same canonical JSON.
 * It performs NO network access and reads no file other than the tool module.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0003';

const STUDIES = [
  { study: 'PMC6796337 Leung 2019: combined NRT (patch+gum) vs single NRT (patch), any reported side effect', a: 7, b: 267, c: 12, d: 274 },
];

const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
