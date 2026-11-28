#!/usr/bin/env node
/**
 * Shared substantive verification for DrWHO calibrated tool cards (v6.4.1).
 *
 * Both scripts/registry.mjs (registration gate) and scripts/judge.mjs (evidence gate)
 * import this module so a card's artifact hash, exported source version, calibration
 * report bytes and declared tests are checked by one implementation.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readText, readJsonSafe, sha256, inside, isSha256 } from './lib.mjs';

export const RESULT_MODES = ['binary_2x2', 'continuous_or_curve', 'aggregate_scalar'];
export const TOOL_LEVELS = ['A_new_data', 'B_reencoding', 'C_inference', 'D_verification'];

const REQUIRED_FIELDS = [
  'tool_id', 'measures', 'level', 'inputs', 'outputs', 'validity_domain',
  'known_failure_modes', 'calibration', 'calibrated_at', 'version',
  'artifact', 'provenance', 'registration',
];

export function toolArtifactPath(card) {
  if (typeof card?.artifact === 'string') return card.artifact;
  if (card?.artifact && typeof card.artifact.path === 'string') return card.artifact.path;
  return null;
}

export function extractToolVersion(sourceText) {
  const patterns = [
    /\bexport\s+const\s+(?:TOOL_)?VERSION\s*=\s*['"]([^'"]+)['"]/,
    /\bDrWHO-TOOL-[0-9]{4}\/([0-9]+\.[0-9]+(?:\.[0-9]+)?)/,
  ];
  for (const pattern of patterns) {
    const hit = String(sourceText).match(pattern);
    if (hit) return hit[1];
  }
  return null;
}

function integerOrNull(value) {
  return Number.isInteger(value) ? value : null;
}

function parseKnownAnswerPass(report) {
  const candidates = [
    report?.gates?.known_answer?.pass,
    report?.known_answer?.pass,
    report?.summary?.known_answer_pass,
    report?.summary?.known_answer_passed,
  ];
  for (const value of candidates) {
    const n = integerOrNull(value);
    if (n !== null) return n;
  }
  const ratio = report?.summary?.known_answer_cases;
  if (typeof ratio === 'string') {
    const hit = ratio.match(/^(\d+)\s*\/\s*(\d+)$/);
    if (hit) return Number(hit[1]);
  }
  if (report?.summary?.all_pass === true && integerOrNull(report?.summary?.total) !== null) {
    return Number(report.summary.total);
  }
  return null;
}

function parseGateVerdict(report, gate) {
  const section = report?.gates?.[gate];
  if (section && typeof section === 'object') {
    if (integerOrNull(section.pass) !== null) return section.pass > 0;
    if (typeof section.pass === 'string') return section.pass === 'pass';
    if (typeof section.verdict === 'string') return section.verdict === 'pass';
  }
  const direct = report?.[gate];
  if (direct && typeof direct === 'object') {
    if (integerOrNull(direct.pass) !== null) return direct.pass > 0;
    if (typeof direct.pass === 'string') return direct.pass === 'pass';
    if (typeof direct.verdict === 'string') return direct.verdict === 'pass';
  }
  const fromSummary = report?.summary?.gates?.[gate] ?? report?.summary?.gate_verdicts?.[gate];
  if (typeof fromSummary === 'string') return fromSummary === 'pass';
  if (typeof fromSummary === 'boolean') return fromSummary;
  if (report?.verdict === 'pass' && report?.summary?.all_pass === true) return true;
  return null;
}

export function calibrationSummary(report) {
  const knownAnswerPass = parseKnownAnswerPass(report);
  const metamorphic = parseGateVerdict(report, 'metamorphic');
  const crossTool = parseGateVerdict(report, 'cross_tool');
  return { knownAnswerPass, metamorphic, crossTool };
}

function reportPathFor(card) {
  if (typeof card?.provenance?.calibration_report === 'string') return card.provenance.calibration_report;
  if (typeof card?.calibration?.calibration_report === 'string') return card.calibration.calibration_report;
  return null;
}

/**
 * Check a card against bytes and reports on disk.
 * @param {object} card Parsed tool card.
 * @param {string} wsRoot Workspace or fixture root.
 * @param {{requireRegistered?: boolean}} options Whether registration must already be terminal.
 * @returns {string[]} Human-readable substantive problems.
 */
export function verifyToolCardSubstantive(card, wsRoot, options = {}) {
  const requireRegistered = options.requireRegistered !== false;
  const problems = [];
  if (!card || typeof card !== 'object') return ['card is not an object'];

  for (const field of REQUIRED_FIELDS) {
    if (card[field] === undefined || card[field] === null) problems.push(`missing ${field}`);
  }
  if (card.level !== undefined && !TOOL_LEVELS.includes(card.level)) {
    problems.push(`level must be one of ${TOOL_LEVELS.join('/')}`);
  }
  const vd = card.validity_domain || {};
  if (typeof vd.description !== 'string' || vd.description.length < 4) {
    problems.push('validity_domain.description is required');
  }
  if (typeof vd.can_verify_passport !== 'boolean') {
    problems.push('validity_domain.can_verify_passport (boolean) is required');
  }
  if (vd.can_verify_passport === true) {
    if (!Array.isArray(vd.allowed_result_modes) || vd.allowed_result_modes.length === 0) {
      problems.push('validity_domain.allowed_result_modes is required when can_verify_passport=true');
    } else {
      for (const mode of vd.allowed_result_modes) {
        if (!RESULT_MODES.includes(mode)) problems.push(`unknown allowed result mode "${mode}"`);
      }
    }
  } else if (Array.isArray(vd.allowed_result_modes) && vd.allowed_result_modes.length > 0) {
    problems.push('validity_domain.allowed_result_modes must be empty when can_verify_passport=false');
  }

  const artifactPath = toolArtifactPath(card);
  let sourceText = null;
  if (typeof artifactPath !== 'string' || !artifactPath.startsWith('tools/sandbox/')) {
    problems.push('artifact.path must point inside tools/sandbox/');
  } else {
    const abs = path.join(wsRoot, artifactPath);
    if (!inside(path.join(wsRoot, 'tools', 'sandbox'), abs) || !fs.existsSync(abs)) {
      problems.push(`artifact.path missing on disk: ${artifactPath}`);
    } else {
      sourceText = readText(abs);
      const actual = sha256(sourceText);
      if (card.artifact && typeof card.artifact === 'object' && card.artifact.sha256 !== actual) {
        problems.push(`tool_artifact_hash_mismatch: card ${card.artifact.sha256} != actual ${actual}`);
      }
      const sourceVersion = extractToolVersion(sourceText);
      if (sourceVersion && String(card.version) !== String(sourceVersion)) {
        problems.push(`tool_version_drift: card.version "${card.version}" != script version "${sourceVersion}"`);
      }
    }
  }

  const reportRel = reportPathFor(card);
  if (typeof reportRel !== 'string' || !reportRel.startsWith('tools/calibration/')) {
    problems.push('provenance.calibration_report must point inside tools/calibration/');
  } else {
    const abs = path.join(wsRoot, reportRel);
    if (!inside(path.join(wsRoot, 'tools', 'calibration'), abs) || !fs.existsSync(abs)) {
      problems.push(`calibration_report missing on disk: ${reportRel}`);
    } else {
      const reportText = readText(abs);
      const actualHash = sha256(reportText);
      if (!isSha256(card.provenance?.calibration_report_sha256)) {
        problems.push('provenance.calibration_report_sha256 must be a sha256');
      } else if (card.provenance.calibration_report_sha256 !== actualHash) {
        problems.push(`calibration_report_hash_mismatch: card ${card.provenance.calibration_report_sha256} != actual ${actualHash}`);
      }
      const report = readJsonSafe(abs);
      if (!report) {
        problems.push('calibration_report is invalid JSON');
      } else {
        if (report.tool_id && report.tool_id !== card.tool_id) {
          problems.push(`report tool_id ${report.tool_id} != ${card.tool_id}`);
        }
        const summary = calibrationSummary(report);
        const declared = Number(card.calibration?.known_answer_tests);
        if (!Number.isInteger(declared) || declared < 1) {
          problems.push('calibration.known_answer_tests must be >= 1');
        } else if (summary.knownAnswerPass === null) {
          problems.push('calibration_report_gate_failed: could not parse a real known-answer pass count from report');
        } else if (summary.knownAnswerPass < declared) {
          problems.push(`calibration_report_gate_failed: report known_answer pass (${summary.knownAnswerPass}) < declared ${declared}`);
        }
        if (summary.metamorphic === false) problems.push('calibration_report_gate_failed: metamorphic gate not passed');
        if (summary.crossTool === false) problems.push('calibration_report_gate_failed: cross_tool gate not passed');
        if (card.calibration?.metamorphic !== 'pass' || card.calibration?.cross_tool !== 'pass') {
          problems.push('card calibration metamorphic/cross_tool must both be pass');
        }
      }
    }
  }

  if (requireRegistered && card.registration?.registry_status !== 'registered') {
    problems.push('registration.registry_status must be "registered"');
  }
  return problems;
}

/**
 * Fill byte-derived fields from disk without changing semantic declarations.
 * Intended for `registry.mjs register`; it refuses missing files or version drift.
 * @param {object} input Parsed draft card.
 * @param {string} wsRoot Workspace or fixture root.
 * @param {Date} now Registration timestamp.
 * @returns {object} Registered card copy.
 */
export function bindRegisteredCard(input, wsRoot, now = new Date()) {
  const card = JSON.parse(JSON.stringify(input));
  const artifactPath = toolArtifactPath(card);
  if (!artifactPath) throw new Error('missing artifact path');
  const absArtifact = path.join(wsRoot, artifactPath);
  if (!inside(path.join(wsRoot, 'tools', 'sandbox'), absArtifact) || !fs.existsSync(absArtifact)) {
    throw new Error(`artifact.path missing on disk: ${artifactPath}`);
  }
  const sourceText = readText(absArtifact);
  const actualHash = sha256(sourceText);
  const sourceVersion = extractToolVersion(sourceText);
  if (sourceVersion && String(card.version) !== String(sourceVersion)) {
    throw new Error(`tool_version_drift: card.version "${card.version}" != script version "${sourceVersion}"`);
  }
  if (card.artifact === null || typeof card.artifact !== 'object' || Array.isArray(card.artifact)) {
    card.artifact = { path: artifactPath };
  }
  card.artifact.path = artifactPath;
  card.artifact.sha256 = actualHash;
  card.artifact.file_bytes = Buffer.byteLength(sourceText, 'utf8');
  card.artifact.lines = sourceText.split(/\r?\n/).length;
  card.tool_artifact_sha256 = actualHash;

  const reportRel = reportPathFor(card);
  if (!reportRel) throw new Error('missing calibration report path');
  const absReport = path.join(wsRoot, reportRel);
  if (!inside(path.join(wsRoot, 'tools', 'calibration'), absReport) || !fs.existsSync(absReport)) {
    throw new Error(`calibration_report missing on disk: ${reportRel}`);
  }
  card.provenance = { ...(card.provenance || {}) };
  card.provenance.calibration_report = reportRel;
  card.provenance.calibration_report_sha256 = sha256(readText(absReport));
  if (card.provenance.tool_artifact_sha256 !== undefined) {
    card.provenance.tool_artifact_sha256 = actualHash;
  }
  refreshPathHashPairs(card, wsRoot, actualHash);
  card.registration = {
    ...(card.registration || {}),
    registry_status: 'registered',
    registered_at: card.registration?.registered_at || now.toISOString(),
  };
  return card;
}

/** Refresh every sibling pair `<field>` (path) + `<field>_sha256` under the workspace. */
function refreshPathHashPairs(value, wsRoot, artifactHash = null) {
  if (!value || typeof value !== 'object') return;
  for (const [key, candidate] of Object.entries(value)) {
    if (key === 'tool_artifact_sha256' && artifactHash) {
      value[key] = artifactHash;
    } else if (key.endsWith('_sha256') && typeof candidate === 'string') {
      const base = key.slice(0, -'_sha256'.length);
      const relPath = value[base];
      if (typeof relPath === 'string' && !relPath.includes('..')) {
        const abs = path.join(wsRoot, relPath);
        if (inside(wsRoot, abs) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          value[key] = sha256(readText(abs));
        }
      }
    } else if (candidate && typeof candidate === 'object') {
      refreshPathHashPairs(candidate, wsRoot, artifactHash);
    }
  }
  if (typeof value.artifact?.path === 'string' && typeof value.tool_artifact_sha256 === 'string' && artifactHash) {
    value.tool_artifact_sha256 = artifactHash;
  }
}

/** Resolve a result file's structural mode from its internal tool id/schema first, then shape. */
export function detectResultMode(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.tool_id === 'TOOL-0001') return 'binary_2x2';
  if (result.tool_id === 'TOOL-0003') return 'aggregate_scalar';
  if (result.tool_id === 'TOOL-0004') return 'continuous_or_curve';
  if (result.tool_id === 'TOOL-0002') return 'extraction_only';
  if (result.schema === 'drwho.tool0001.result.v1') return 'binary_2x2';
  if (result.schema === 'drwho.tool0003.result.v1') return 'aggregate_scalar';
  if (result.schema === 'drwho.tool0004.result.v1') return 'continuous_or_curve';
  if (result.results && Array.isArray(result.results.studies)) return 'binary_2x2';
  if ('auc_a' in result || 'auc_diff' in result || 'md' in result) return 'continuous_or_curve';
  if ('tauMean' in result || 'results' in result) return 'aggregate_scalar';
  return null;
}
