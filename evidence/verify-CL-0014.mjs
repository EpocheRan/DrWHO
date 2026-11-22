#!/usr/bin/env node
/**
 * CL-0014 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 无烟（非燃烧）口含烟草制品 PREP 组（EG000，atRisk=626） vs 继续吸卷烟组（Cigarette Group，EG001，atRisk=610）, 烧心（heartburn） 68/626 vs 51/610.
 * 2x2: a=68, b=558, c=51, d=559.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0014-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0014';
const STUDIES = [
  { study: 'NCT01509586 heartburn PREP vs cigarette', a: 68, b: 558, c: 51, d: 559 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
