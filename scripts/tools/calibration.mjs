#!/usr/bin/env node
/** Calibration report semantics: bytes hash for provenance, semantic digest for replay. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { canonical, sha256 } from '../lib.mjs';

const VOLATILE_KEYS = new Set([
  'generated_at', 'calibrated_at', 'at', 'environment', 'started_at', 'finished_at',
  'timestamp', 'duration_ms', 'elapsed_ms', 'wall_clock_ms', 'node', 'platform',
]);

export function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (VOLATILE_KEYS.has(key)) continue;
    out[key] = stripVolatile(child);
  }
  return out;
}

export function semanticDigest(report) {
  return sha256(canonical(stripVolatile(report)));
}

export function normalizeGates(report) {
  let gates = report && report.gates;
  if (!gates) {
    const direct = {};
    for (const name of ['known_answer', 'metamorphic', 'cross_tool']) {
      if (report && report[name] && typeof report[name] === 'object') direct[name] = report[name];
    }
    if (Object.keys(direct).length > 0) gates = direct;
  }
  const entries = [];
  if (Array.isArray(gates)) {
    for (const gate of gates) {
      entries.push({
        name: String(gate.name || gate.gate || 'unknown'),
        pass: gate.pass === true,
        total: Number.isInteger(gate.total) ? gate.total : (Array.isArray(gate.cases) ? gate.cases.length : null),
        passed: Number.isInteger(gate.pass_count) ? gate.pass_count
          : (Number.isInteger(gate.pass) ? gate.pass : (Array.isArray(gate.cases) ? gate.cases.filter((c) => c && c.pass === true).length : null)),
      });
    }
  } else if (gates && typeof gates === 'object') {
    for (const [name, gate] of Object.entries(gates)) {
      let total = gate && Number.isInteger(gate.total) ? gate.total : null;
      let passed = gate && Number.isInteger(gate.pass) ? gate.pass : null;
      const summary = gate && typeof gate.summary === 'string' ? gate.summary.match(/^(\d+)\s*\/\s*(\d+)\s+PASS/i) : null;
      if (summary) { passed = Number(summary[1]); total = Number(summary[2]); }
      const cases = gate && Array.isArray(gate.cases) ? gate.cases : null;
      if (cases) {
        total = cases.length;
        passed = cases.filter((c) => c && c.pass === true).length;
      }
      const summaryVerdict = report?.summary?.gates?.[name];
      const passBool = gate && (gate.pass === true || gate.verdict === 'pass'
        || summaryVerdict === 'pass'
        || (passed !== null && total !== null && passed === total));
      entries.push({ name, pass: passBool === true, total, passed });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function verifyCalibrationReport(engineRoot, card) {
  const problems = [];
  const reportRel = card?.provenance?.calibration_report;
  if (!reportRel) return ['missing calibration report path'];
  const abs = path.join(engineRoot, reportRel);
  if (!fs.existsSync(abs)) return [`missing calibration report ${reportRel}`];
  const bytes = fs.readFileSync(abs);
  const report = JSON.parse(bytes.toString('utf8'));
  if (sha256(bytes.toString('utf8')) !== card.provenance.calibration_report_sha256) problems.push('report bytes hash does not match card');
  if (report.tool_id && report.tool_id !== card.tool_id) problems.push('report tool_id does not match card');
  const gates = normalizeGates(report);
  if (!gates.length) problems.push('calibration report has no readable gates');
  for (const gate of gates) {
    if (!gate.pass) problems.push(`gate ${gate.name} is not pass`);
    if (gate.total !== null && gate.passed !== null && gate.passed !== gate.total) problems.push(`gate ${gate.name} passed ${gate.passed}/${gate.total}`);
  }
  if (Array.isArray(report.sources)) {
    for (const src of report.sources) {
      if (!src || typeof src.path !== 'string' || typeof src.sha256 !== 'string') continue;
      const p = path.join(engineRoot, src.path);
      if (!fs.existsSync(p)) problems.push(`combined calibration source missing: ${src.path}`);
      else if (sha256(fs.readFileSync(p, 'utf8')) !== src.sha256) problems.push(`combined calibration source changed: ${src.path}`);
    }
  }
  return problems;
}

export function calibrationContract(engineRoot, card) {
  const reportRel = card?.provenance?.calibration_report;
  if (!reportRel || !fs.existsSync(path.join(engineRoot, reportRel))) return null;
  const bytes = fs.readFileSync(path.join(engineRoot, reportRel));
  const report = JSON.parse(bytes.toString('utf8'));
  return {
    tool_id: card.tool_id,
    version: card.version,
    report: reportRel,
    report_bytes_sha256: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'),
    report_semantic_digest: semanticDigest(report),
    gates: normalizeGates(report),
  };
}
