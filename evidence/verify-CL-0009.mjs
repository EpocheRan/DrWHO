#!/usr/bin/env node
/**
 * CL-0009 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: 纯经皮尼古丁贴片臂（NRT Patch，EG002，事件分析集 atRisk=2022） vs 安慰剂臂（Placebo，EG003，事件分析集 atRisk=2014）, 恶心（Nausea） 199/2022 vs 137/2014.
 * 2x2: a=199, b=1823, c=137, d=1877.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0009-result.json, and prints the same canonical JSON. It reads no other file
 * and performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0009';
const STUDIES = [
  { study: 'NCT01456936 Nausea NRT patch vs placebo', a: 199, b: 1823, c: 137, d: 1877 },
];
const result = computeResult(STUDIES);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
