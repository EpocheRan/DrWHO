#!/usr/bin/env node
/** Build the v2 judge report without writing files (CLI owns persistence). */
import fs from 'node:fs';
import path from 'node:path';
import { findingsFromMessages, summarizeFindings } from './findings.mjs';

export function buildJudgeReport({ workspace, scope, status, counts, errors, warnings, policyEntry, independenceStatus, assuranceLevel }) {
  const policy = policyEntry && policyEntry.policy ? policyEntry.policy : {};
  const findings = findingsFromMessages(errors, 'error');
  const warningFindings = findingsFromMessages(warnings, 'warning');
  return {
    schema: 'drwho.judge_report.v2',
    at: new Date().toISOString(),
    workspace,
    scope,
    status,
    integrity_status: status,
    independence_status: independenceStatus,
    assurance_level: assuranceLevel || policy.assurance_level || 'unknown',
    settlement_eligibility: policy.allow_settlement === true && policyEntry?.source !== 'unresolved' && status === 'pass',
    policy: { id: policy.policy_id || 'unresolved', source: policyEntry?.source || 'unresolved', legacy: policy.legacy === true },
    counts,
    errors,
    warnings,
    findings,
    warning_findings: warningFindings,
    findings_summary: summarizeFindings([...findings, ...warningFindings]),
  };
}

export function writeReport(report, outputPath) {
  const abs = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return abs;
}
