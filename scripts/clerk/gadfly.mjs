#!/usr/bin/env node
/**
 * v8.0.1 Gadfly ↔ kill-card fidelity checks.
 *
 * The Gadfly is the only reviewer allowed to write the prose review. The Clerk
 * must not silently turn a `fail`/`weaken` row into `pass` when it builds
 * kills/K-*.json. This module is the single deterministic implementation used
 * by both pack-workspace.mjs and judge.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeText } from './manuscript.mjs';

export const GADFLY_VERDICTS = Object.freeze(['pass', 'fail', 'blocked', 'weaken']);
export const GADFLY_SETTLEMENT_BLOCKING_CHECKS = Object.freeze(['artifact', 'omission', 'intra_source_completeness']);

export function normalizeVerdict(value) {
  const cleaned = String(value === undefined || value === null ? '' : value)
    .replace(/[*_`]/g, '')
    .toLowerCase();
  const hit = /\b(pass|fail|blocked|weaken)\b/.exec(cleaned);
  return hit ? hit[1] : null;
}

function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim().replace(/\\\|/g, '|'));
}

/**
 * Parse the `## CHECKS` table in notebook/review/GADFLY-*.md.
 * The verdict cell may be `**fail**`, `pass (with timestamp caveat)`, etc.
 * Returns [{check, verdict}] and ignores separator/header rows.
 */
export function parseGadflyChecks(text) {
  const lines = normalizeText(text).split('\n');
  let inChecks = false;
  const rows = [];
  for (const line of lines) {
    if (/^##\s+CHECKS\b/i.test(line)) { inChecks = true; continue; }
    if (inChecks && /^##\s+/.test(line)) break;
    if (!inChecks) continue;
    if (!line.trim().startsWith('|')) continue;
    const cells = splitRow(line);
    if (cells.length < 2) continue;
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
    if (/^check$/i.test(cells[0])) continue;
    const verdict = normalizeVerdict(cells[1]);
    if (!verdict) continue;
    rows.push({ check: cells[0].trim(), verdict });
  }
  return rows;
}

export function findGadflyReviews(ws) {
  const dir = path.join(ws, 'notebook', 'review');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => /^GADFLY-.*\.md$/i.test(name))
    .sort()
    .map((name) => ({ name, path: path.join(dir, name) }));
}

/**
 * Compare every GADFLY CHECKS row against kills/K-*.json checks.
 * Strict mode also requires that artifact/omission fail blocks settlement.
 */
export function checkGadflyFidelity(ws, killDocs, { strict = false } = {}) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(killDocs) || killDocs.length === 0) return { errors, warnings, checks: new Map() };
  const reviews = findGadflyReviews(ws);
  if (reviews.length === 0) {
    errors.push(`notebook/review: gadfly_review_missing — a v8 kill card needs its GADFLY-*.md source review`);
    return { errors, warnings, checks: new Map() };
  }
  const merged = new Map();
  for (const review of reviews) {
    const rows = parseGadflyChecks(fs.readFileSync(review.path, 'utf8'));
    if (rows.length === 0) {
      errors.push(`${path.relative(ws, review.path).split(path.sep).join('/')}: gadfly_checks_missing — no ## CHECKS table rows could be parsed`);
      continue;
    }
    for (const row of rows) {
      const prior = merged.get(row.check);
      if (prior && prior.verdict !== row.verdict) {
        errors.push(`${path.relative(ws, review.path).split(path.sep).join('/')}: gadfly_check_conflict — ${row.check} is both ${prior.verdict} and ${row.verdict}`);
      }
      merged.set(row.check, { ...row, review: review.name });
    }
  }
  for (const { doc, where } of killDocs) {
    const checks = doc && doc.checks && typeof doc.checks === 'object' ? doc.checks : {};
    for (const [name, expected] of merged) {
      const actual = checks[name];
      if (!actual || typeof actual !== 'object') {
        errors.push(`${where}: gadfly_transcription_missing — checks.${name} is absent (Gadfly wrote ${expected.verdict} in ${expected.review})`);
        continue;
      }
      const actualVerdict = normalizeVerdict(actual.verdict);
      if (!actualVerdict) {
        errors.push(`${where}: gadfly_transcription_invalid — checks.${name}.verdict is not pass/fail/blocked/weaken`);
      } else if (actualVerdict !== expected.verdict) {
        errors.push(`${where}: gadfly_transcription_mismatch — checks.${name} is ${actualVerdict}, but ${expected.review} says ${expected.verdict}`);
      }
    }
  }
  if (strict) {
    for (const [name, row] of merged) {
      if (GADFLY_SETTLEMENT_BLOCKING_CHECKS.includes(name) && row.verdict === 'fail') {
        errors.push(`notebook/review/${row.review}: gadfly_fail_blocks_settlement — ${name}=fail must be repaired before locked_decision may settle`);
      }
    }
  } else if ([...merged.values()].some((r) => GADFLY_SETTLEMENT_BLOCKING_CHECKS.includes(r.check) && r.verdict === 'fail')) {
    warnings.push('notebook/review: legacy campaign has a Gadfly artifact/omission fail; run the v8.0.1 repair before re-settling');
  }
  return { errors, warnings, checks: merged };
}
