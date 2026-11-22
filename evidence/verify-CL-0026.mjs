#!/usr/bin/env node
/**
 * CL-0026 — local recomputation with TOOL-0001 (registered; level C_inference).
 * CLAIM: NCT01314001 nausea, TRANSDERMAL NICOTINE vs MATCHED PLACEBO, metabolizer
 * strata combined (EG002+EG003 vs EG000+EG001).
 * Strata are read verbatim from sources/src-0035.json (TOOL-0002 `study` output,
 * eventGroup title -> affected/atRisk). TOOL-0002 `extract` cannot be used for the
 * "Nausea" term here because the serious-event term "Severe nausea/vomiting/
 * abdominal pain" also contains the substring "nausea" (event_ambiguity); the
 * normalized `study` record is the canonical registered-tool output used instead.
 *
 *   patch slow   EG002: 48 affected / 227 at risk
 *   patch normal EG003: 40 affected / 191 at risk   -> exposed a = 88, n1 = 418
 *   placebo slow   EG000: 61 affected / 215 at risk
 *   placebo normal EG001: 50 affected / 193 at risk -> control c = 111, n2 = 408
 *
 * This script only re-derives RR/OR/RD/CI/Fisher p from the combined 2x2.
 * Deterministic and offline: imports ../tools/sandbox/tool-0001.mjs, writes
 * CL-0026-result.json, prints the same canonical JSON. Reads no other file,
 * performs no network access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResult, canonicalJson } from '../tools/sandbox/tool-0001.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAIM_ID = 'CL-0026';

// Verbatim affected/atRisk from sources/src-0035.json Nausea stats array.
const STRATA = [
  { stratum: 'EG002 Nicotine Patch (Slow Metabolizers) vs EG000 Placebo (Slow Metabolizers)', a: 48, n1: 227, c: 61, n2: 215 },
  { stratum: 'EG003 Nicotine Patch (Normal Metabolizers) vs EG001 Placebo (Normal Metabolizers)', a: 40, n1: 191, c: 50, n2: 193 },
];

const a = STRATA.reduce((s, x) => s + x.a, 0);
const n1 = STRATA.reduce((s, x) => s + x.n1, 0);
const c = STRATA.reduce((s, x) => s + x.c, 0);
const n2 = STRATA.reduce((s, x) => s + x.n2, 0);
if (a !== 88 || n1 !== 418 || c !== 111 || n2 !== 408) {
  throw new Error(`stratum sum mismatch: got ${a}/${n1} vs ${c}/${n2}`);
}

const STUDY = [{
  study: 'NCT01314001 Nausea Transdermal Nicotine vs matched Placebo (metabolizer strata combined)',
  a,
  b: n1 - a,
  c,
  d: n2 - c,
}];

const result = computeResult(STUDY);
const text = canonicalJson(result) + '\n';
fs.writeFileSync(path.join(HERE, CLAIM_ID + '-result.json'), text, 'utf8');
process.stdout.write(text);
