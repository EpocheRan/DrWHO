#!/usr/bin/env node
/**
 * CL-0012 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 无烟（非燃烧）口含烟草制品 PREP 组（EG000，atRisk=626） vs 继续吸卷烟组（Cigarette Group，EG001，atRisk=610）, 恶心（nausea） 93/626 vs 82/610.
 * 2x2: a=93, b=533, c=82, d=528.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0012-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0012';
const STUDIES = [
  { study: 'NCT01509586 nausea PREP vs cigarette', a: 93, b: 533, c: 82, d: 528 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
