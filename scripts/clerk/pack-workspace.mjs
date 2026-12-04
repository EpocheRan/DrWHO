#!/usr/bin/env node
/**
 * v8 书记处打包器（pack-workspace.mjs）。
 *
 * 确定性职责（INV-V8-04：Clerk 零语义裁量）：
 *   1. 校验 notebook/NOTES.md、clerk_manifest.json、PREFREEZE-RECEIPT.{md,ack}、
 *      FINAL-RECEIPT.{md,ack}；
 *   2. --finalize-pre 计算锁前 ack hash 与 pre artifact map；
 *      --finalize-final 计算结案前 ack hash 与 post artifact map；
 *   3. --check 不写文件，只报错；
 *   4. artifact_sha256_map 与当前文件字节不一致 → clerk_artifact_drift，exit 2。
 *
 * 回执中 ARTIFACTS 表的哈希是防篡改锚：锁前签名后若有人改 H/DM/spec 的科学字段
 * （阈值、方向、层级），即使重算 manifest 也会与已签回执的表格不一致。
 *
 * 用法：
 *   node scripts/clerk/pack-workspace.mjs --root <ws> [--check]
 *   node scripts/clerk/pack-workspace.mjs --root <ws> --emit-pre-receipt
 *   node scripts/clerk/pack-workspace.mjs --root <ws> --finalize-pre
 *   node scripts/clerk/pack-workspace.mjs --root <ws> --emit-final-receipt
 *   node scripts/clerk/pack-workspace.mjs --root <ws> --finalize-final
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, sha256, readJsonSafe, readText, isSha256 } from '../lib.mjs';
import { assertWritableWorkspace, resolveCliWorkspace } from '../core/workspace.mjs';
import {
  anchorHash, formatEditTouchesScience, isFormatEditKind, manuscriptHash,
  missingNotebookSections, normalizeText, parseAnchor, resolveAnchor, splitLines,
} from './manuscript.mjs';
import { checkGadflyFidelity } from './gadfly.mjs';
import { V800_GRANDFATHERED_CAMPAIGNS } from '../rules/v801.mjs';

export const MANIFEST_FILE = 'clerk_manifest.json';
export const PRE_RECEIPT_FILE = 'notebook/clerk/PREFREEZE-RECEIPT.md';
export const PRE_ACK_FILE = 'notebook/clerk/PREFREEZE-RECEIPT.ack';
export const FINAL_RECEIPT_FILE = 'notebook/clerk/FINAL-RECEIPT.md';
export const FINAL_ACK_FILE = 'notebook/clerk/FINAL-RECEIPT.ack';
export const MANUSCRIPT_FILE = 'notebook/NOTES.md';

const REQUIRED_MANIFEST_FIELDS = [
  'schema', 'campaign_id', 'manuscript_path', 'manuscript_sha256',
  'pre_freeze_receipt_path', 'pre_freeze_receipt_sha256', 'pre_freeze_ack_path', 'pre_freeze_ack_sha256',
  'final_receipt_path', 'final_receipt_sha256', 'final_ack_path', 'final_ack_sha256',
  'artifacts', 'artifact_sha256_map', 'pre_freeze_artifacts', 'post_freeze_artifacts',
  'post_freeze_notes_path', 'format_edits', 'semantic_decisions', 'numeric_anchors',
];

const KIND_BY_PREFIX = [
  ['map/spaces/', 'space'],
  ['ledger/jumps/', 'jump_portfolio'],
  ['ledger/commitments/', 'commitment'],
  ['hypotheses/spec/', 'hypothesis_spec'],
  ['hypotheses/matrices/', 'discrimination_matrix'],
  ['hypotheses/', 'hypothesis'],
  ['evidence/', 'evidence'],
  ['inferences/', 'inference'],
  ['kills/', 'kill'],
  ['writing/review/', 'reader_review'],
  ['writing/', 'discovery_report'],
];

export function inferArtifactKind(relPath) {
  const norm = String(relPath).replace(/\\/g, '/');
  for (const [prefix, kind] of KIND_BY_PREFIX) if (norm.startsWith(prefix)) return kind;
  return 'artifact';
}

/* ---------------- Markdown 回执表 ---------------- */

function cell(value) {
  return String(value === undefined || value === null ? '' : value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function table(headers, rows) {
  const out = [`| ${headers.map(cell).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) out.push(`| ${row.map(cell).join(' | ')} |`);
  return out;
}

/** 从 Markdown 回执里解析某个二级标题下的表格数据行（跳过表头/分隔行/空行）。 */
export function parseReceiptTable(text, heading) {
  const lines = normalizeText(text).split('\n');
  const start = lines.findIndex((l) => l.trim() === heading.trim());
  if (start < 0) return [];
  const rows = [];
  let inTable = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^#\s+/.test(line)) break;
    if (!line.trim().startsWith('|')) {
      if (inTable && rows.length > 0) break;
      continue;
    }
    inTable = true;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim().replace(/\\\|/g, '|'));
    if (cells.every((c) => /^-{3,}$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.length > 0 ? rows.slice(1) : [];
}

function parseReceiptMeta(text) {
  const out = {};
  for (const line of normalizeText(text).split('\n')) {
    const m = /^-\s*([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

/* ---------------- 读取工作区事实 ---------------- */

function readJsonIf(ws, relPath) {
  const abs = path.join(ws, relPath);
  if (!fs.existsSync(abs)) return null;
  return readJsonSafe(abs);
}

function fileHash(ws, relPath) {
  const abs = path.join(ws, relPath);
  if (!fs.existsSync(abs)) return null;
  return sha256(readText(abs));
}

function hashesByPath(ws, list) {
  const out = {};
  for (const relPath of Array.isArray(list) ? list : []) {
    const h = fileHash(ws, relPath);
    if (h) out[relPath] = h;
  }
  return out;
}

/**
 * 校验整个 Clerk 工作区。
 * @returns {{errors:string[], warnings:string[], manifest:object|null}}
 */
export function checkClerkWorkspace(ws, options = {}) {
  const errors = [];
  const warnings = [];
  const requireFinal = options.requireFinal === true;
  const board = readJsonSafe(path.join(ws, 'team', 'board.json')) || {};
  const manifest = readJsonSafe(path.join(ws, MANIFEST_FILE));
  if (!manifest) {
    errors.push(`${MANIFEST_FILE}: clerk_manifest_missing — v8 campaigns must ship a Clerk manifest (run pack-workspace)`);
    return { errors, warnings, manifest: null };
  }
  for (const field of REQUIRED_MANIFEST_FIELDS) {
    if (manifest[field] === undefined) errors.push(`${MANIFEST_FILE}: missing field "${field}"`);
  }
  if (manifest.schema !== 'drwho.clerk_manifest.v1') errors.push(`${MANIFEST_FILE}: schema must be drwho.clerk_manifest.v1`);
  if (manifest.campaign_id && board.campaign_id && manifest.campaign_id !== board.campaign_id) {
    errors.push(`${MANIFEST_FILE}: campaign_id ${manifest.campaign_id} != board campaign ${board.campaign_id}`);
  }
  if (manifest.manuscript_path !== MANUSCRIPT_FILE) {
    errors.push(`${MANIFEST_FILE}: manuscript_path must be ${MANUSCRIPT_FILE}`);
  }
  const manuscriptAbs = path.join(ws, MANUSCRIPT_FILE);
  if (!fs.existsSync(manuscriptAbs)) {
    errors.push(`${MANUSCRIPT_FILE}: clerk_manuscript_missing — the Philosopher manuscript is required for a v8 campaign`);
  } else {
    const manuscriptText = readText(manuscriptAbs);
    const actual = manuscriptHash(manuscriptText);
    if (!isSha256(manifest.manuscript_sha256) || manifest.manuscript_sha256 !== actual) {
      errors.push(`${MANIFEST_FILE}: manuscript_sha256_mismatch — declared ${manifest.manuscript_sha256 || 'null'}, actual ${actual}`);
    }
    for (const section of missingNotebookSections(manuscriptText)) {
      errors.push(`${MANUSCRIPT_FILE}: clerk_manuscript_section_missing — required heading "${section}" is absent`);
    }
  }

  // 锁前回执 + ack：锁前必须先经 pack-workspace --finalize-pre。
  const receiptRel = manifest.pre_freeze_receipt_path || PRE_RECEIPT_FILE;
  const ackRel = manifest.pre_freeze_ack_path || PRE_ACK_FILE;
  const receiptAbs = path.join(ws, receiptRel);
  const ackAbs = path.join(ws, ackRel);
  if (!fs.existsSync(receiptAbs)) {
    errors.push(`${receiptRel}: clerk_receipt_missing — pre-freeze receipt is required before freeze/settlement`);
  } else {
    const receiptText = readText(receiptAbs);
    const receiptHash = sha256(receiptText);
    if (manifest.pre_freeze_receipt_sha256 !== receiptHash) {
      errors.push(`${receiptRel}: clerk_receipt_drift — manifest pre_freeze_receipt_sha256 does not match current receipt bytes`);
    }
    if (!fs.existsSync(ackAbs)) {
      errors.push(`${ackRel}: receipt_ack_missing — the Philosopher must sign PREFREEZE-RECEIPT.ack before freeze (run pack-workspace --finalize-pre)`);
    } else {
      const ackText = readText(ackAbs);
      if (!ackText.includes(`approved_receipt_sha256: ${receiptHash}`)) {
        errors.push(`${ackRel}: receipt_ack_mismatch — approved_receipt_sha256 does not equal sha256(${receiptRel})`);
      }
      if (!/approved_by:\s*\S+/.test(ackText)) errors.push(`${ackRel}: receipt_ack_mismatch — approved_by is required`);
      if (!/approved_at:\s*\d{4}-\d{2}-\d{2}/.test(ackText)) errors.push(`${ackRel}: receipt_ack_mismatch — approved_at is required`);
      if (manifest.pre_freeze_ack_sha256 !== sha256(ackText)) {
        errors.push(`${ackRel}: receipt_ack_mismatch — manifest pre_freeze_ack_sha256 does not match current ack bytes (run --finalize-pre)`);
      }
    }
    // 回执 ARTIFACTS 表是锁前防篡改锚。
    const tableRows = parseReceiptTable(receiptText, '# ARTIFACTS');
    if (tableRows.length === 0) {
      errors.push(`${receiptRel}: clerk_projection_missing — the receipt has no # ARTIFACTS table`);
    } else {
      const receiptHashes = new Map(tableRows.map((r) => [r[0], r[1]]));
      for (const relPath of Array.isArray(manifest.pre_freeze_artifacts) ? manifest.pre_freeze_artifacts : []) {
        const actual = fileHash(ws, relPath);
        if (!actual) { errors.push(`${relPath}: clerk_artifact_drift — pre-freeze artifact is missing`); continue; }
        if (receiptHashes.get(relPath) !== actual) {
          errors.push(`${relPath}: clerk_semantic_drift — bytes changed after the pre-freeze receipt was signed (receipt ${receiptHashes.get(relPath) || 'absent'}, actual ${actual})`);
        }
      }
      for (const [relPath, hash] of receiptHashes) {
        if (fileHash(ws, relPath) !== hash) errors.push(`${relPath}: clerk_semantic_drift — receipt hash does not match current bytes`);
      }
    }
  }

  // 结案回执：只在结案前/已声明 final 时强制（避免盘中 --check 误判）。
  const hasFinal = manifest.final_receipt_sha256 !== null && manifest.final_receipt_sha256 !== undefined;
  if (requireFinal || hasFinal) {
    const finalRel = manifest.final_receipt_path || FINAL_RECEIPT_FILE;
    const finalAckRel = manifest.final_ack_path || FINAL_ACK_FILE;
    const finalAbs = path.join(ws, finalRel);
    const finalAckAbs = path.join(ws, finalAckRel);
    if (!fs.existsSync(finalAbs)) {
      errors.push(`${finalRel}: clerk_final_receipt_missing — locked_decision settlement needs FINAL-RECEIPT.md`);
    } else {
      const finalText = readText(finalAbs);
      if (manifest.final_receipt_sha256 !== sha256(finalText)) {
        errors.push(`${finalRel}: clerk_final_receipt_drift — manifest final_receipt_sha256 does not match current bytes`);
      }
      if (!fs.existsSync(finalAckAbs)) {
        errors.push(`${finalAckRel}: final_receipt_ack_missing — run pack-workspace --finalize-final before settlement`);
      } else {
        const finalAck = readText(finalAckAbs);
        if (manifest.final_ack_sha256 !== sha256(finalAck)) {
          errors.push(`${finalAckRel}: final_receipt_ack_mismatch — manifest final_ack_sha256 does not match current bytes`);
        }
        if (!finalAck.includes(`approved_receipt_sha256: ${sha256(finalText)}`)) {
          errors.push(`${finalAckRel}: final_receipt_ack_mismatch — approved_receipt_sha256 does not equal sha256(${finalRel})`);
        }
      }
      const postRows = parseReceiptTable(finalText, '# POST-FREEZE ARTIFACTS');
      if (postRows.length === 0) {
        errors.push(`${finalRel}: clerk_projection_missing — the final receipt has no # POST-FREEZE ARTIFACTS table`);
      } else {
        const map = new Map(postRows.map((r) => [r[0], r[1]]));
        for (const relPath of Array.isArray(manifest.post_freeze_artifacts) ? manifest.post_freeze_artifacts : []) {
          const actual = fileHash(ws, relPath);
          if (actual && map.get(relPath) !== actual) {
            errors.push(`${relPath}: clerk_semantic_drift — post-freeze artifact changed after the final receipt was signed`);
          }
        }
      }
    }
  }

  // artifact records / sha map
  const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
  const declaredHashes = manifest.artifact_sha256_map && typeof manifest.artifact_sha256_map === 'object' ? manifest.artifact_sha256_map : {};
  const seen = new Set();
  for (const record of artifacts) {
    if (!record || typeof record.path !== 'string') { errors.push(`${MANIFEST_FILE}: artifact record without a path`); continue; }
    if (seen.has(record.path)) errors.push(`${MANIFEST_FILE}: duplicate artifact record ${record.path}`);
    seen.add(record.path);
    const actual = fileHash(ws, record.path);
    if (!actual) { errors.push(`${record.path}: clerk_artifact_drift — declared artifact is missing`); continue; }
    if (record.sha256 !== actual) {
      errors.push(`${record.path}: clerk_artifact_drift — manifest record ${record.sha256} != actual ${actual}`);
    }
    if (declaredHashes[record.path] !== actual) {
      errors.push(`${record.path}: clerk_artifact_drift — artifact_sha256_map ${declaredHashes[record.path] || 'absent'} != actual ${actual}`);
    }
    if (!record.kind || record.kind !== inferArtifactKind(record.path)) {
      warnings.push(`${MANIFEST_FILE}: artifact ${record.path} kind "${record.kind || '?'}" does not match its directory convention "${inferArtifactKind(record.path)}"`);
    }
    if (!Array.isArray(record.generated_fields) || record.generated_fields.length === 0) {
      errors.push(`${record.path}: source_note_anchor_missing — generated_fields[] must declare the fields the Clerk generated`);
    }
    const anchor = record.source_note_anchor;
    const resolved = resolveAnchor(ws, anchor);
    if (!resolved.ok) {
      if (/anchor_outside_notebook/.test(resolved.reason)) errors.push(`${record.path}: source_note_anchor_mismatch — anchors must live under notebook/ (got ${anchor && anchor.path})`);
      else errors.push(`${record.path}: source_note_anchor_missing — ${resolved.reason || 'missing'}`);
    } else if (anchor && anchor.sha256 !== undefined && anchor.sha256 !== null && anchor.sha256 !== resolved.hash) {
      errors.push(`${record.path}: source_note_anchor_mismatch — declared anchor sha256 does not match the manuscript slice`);
    }
  }
  for (const relPath of Object.keys(declaredHashes)) {
    if (!seen.has(relPath)) errors.push(`${MANIFEST_FILE}: artifact_sha256_map lists ${relPath} without an artifacts[] record`);
  }
  for (const relPath of [...(manifest.pre_freeze_artifacts || []), ...(manifest.post_freeze_artifacts || [])]) {
    if (!seen.has(relPath)) warnings.push(`${MANIFEST_FILE}: artifact ${relPath} is listed in pre/post_freeze_artifacts but has no artifacts[] record`);
  }

  // format_edits 不得触碰科学字段
  for (const edit of Array.isArray(manifest.format_edits) ? manifest.format_edits : []) {
    if (!edit || typeof edit.path !== 'string' || typeof edit.field !== 'string') {
      errors.push(`${MANIFEST_FILE}: format_edits entries need path+field`);
      continue;
    }
    if (!isFormatEditKind(edit.kind)) {
      errors.push(`${MANIFEST_FILE}: format_edits kind "${edit.kind}" must be formatting|default_metadata|hash_refresh`);
    }
    if (formatEditTouchesScience(edit)) {
      errors.push(`${MANIFEST_FILE}: clerk_semantic_drift — format_edits may not touch the scientific field "${edit.field}" (INV-V8-04)`);
    }
  }

  // 未决语义决策
  for (const decision of Array.isArray(manifest.semantic_decisions) ? manifest.semantic_decisions : []) {
    if (!decision || typeof decision.id !== 'string') { errors.push(`${MANIFEST_FILE}: semantic_decisions entries need an id`); continue; }
    if (decision.status === 'needs_philosopher') {
      errors.push(`${MANIFEST_FILE}: clerk_unresolved_decision — ${decision.id} needs a Philosopher decision before packing`);
    }
  }

  // 数值锚点：每个数字必须能在手稿/观察记录的精确行区间里逐字命中。
  for (const anchorEntry of Array.isArray(manifest.numeric_anchors) ? manifest.numeric_anchors : []) {
    if (!anchorEntry || typeof anchorEntry.artifact !== 'string' || typeof anchorEntry.field !== 'string') {
      errors.push(`${MANIFEST_FILE}: numeric_anchors entries need artifact+field`);
      continue;
    }
    if (typeof anchorEntry.anchor !== 'string' || typeof anchorEntry.text !== 'string') {
      errors.push(`${MANIFEST_FILE}: numeric_anchors entries need anchor+text (${anchorEntry.artifact})`);
      continue;
    }
    const resolved = resolveAnchor(ws, anchorEntry.anchor);
    if (!resolved.ok) {
      errors.push(`${anchorEntry.artifact}: source_note_anchor_missing — numeric anchor ${anchorEntry.anchor} (${resolved.reason})`);
      continue;
    }
    if (!resolved.text.includes(anchorEntry.text)) {
      errors.push(`${anchorEntry.artifact}: clerk_numeric_fabrication — "${anchorEntry.text}" does not appear verbatim at ${anchorEntry.anchor}`);
    }
  }

  // v8.0.1: Gadfly prose → kill card must be exact (no silent fail→pass); only
  // engine-grandfathered historical campaigns are exempted (workspace cannot self-exempt).
  const activeCampId = String(manifest.campaign_id || board.campaign_id || '');
  if (!V800_GRANDFATHERED_CAMPAIGNS.has(activeCampId)) {
    const killDocs = [];
    const killDir = path.join(ws, 'kills');
    if (fs.existsSync(killDir)) {
      for (const name of fs.readdirSync(killDir).filter((n) => /^K-[0-9]{4}\.json$/.test(n)).sort()) {
        const doc = readJsonSafe(path.join(killDir, name));
        if (doc) killDocs.push({ doc, where: `kills/${name}` });
      }
    }
    const gadfly = checkGadflyFidelity(ws, killDocs, { strict: requireFinal });
    errors.push(...gadfly.errors);
    warnings.push(...gadfly.warnings);
  } else {
    warnings.push(`${MANIFEST_FILE}: campaign ${activeCampId} is in the engine v8.0.0 grandfather allowlist; v8.0.1 strict settlement/task bolts are skipped`);
  }
  return { errors, warnings, manifest };
}

/* ---------------- 回执生成（确定性） ---------------- */

function readCampaignHypotheses(ws, manifest) {
  const ids = [];
  for (const relPath of [...(manifest.pre_freeze_artifacts || []), ...(manifest.post_freeze_artifacts || [])]) {
    if (/^hypotheses\/H-[0-9]{4}\.json$/.test(relPath)) ids.push(relPath);
  }
  return ids.sort().map((relPath) => ({ relPath, doc: readJsonIf(ws, relPath) })).filter((x) => x.doc);
}

function readCampaignMatrix(ws, manifest) {
  for (const relPath of manifest.pre_freeze_artifacts || []) {
    if (/^hypotheses\/matrices\/DM-.+\.json$/.test(relPath)) return { relPath, doc: readJsonIf(ws, relPath) };
  }
  return null;
}

export function buildPreReceipt(ws, manifest) {
  const manuscriptText = fs.existsSync(path.join(ws, MANUSCRIPT_FILE)) ? readText(path.join(ws, MANUSCRIPT_FILE)) : '';
  const hList = readCampaignHypotheses(ws, manifest);
  const dm = readCampaignMatrix(ws, manifest);
  const commitment = (manifest.pre_freeze_artifacts || [])
    .filter((p) => p.startsWith('ledger/commitments/'))
    .map((p) => readJsonIf(ws, p)).find(Boolean) || null;
  // 回执表的哈希必须来自**当前文件字节**，不能来自 manifest 里可能尚未刷新的记录：
  // 否则 emit → finalize 的顺序会让回执表永远落后一步（Clerk 自证陷阱）。
  const preRows = (manifest.artifacts || [])
    .filter((a) => (manifest.pre_freeze_artifacts || []).includes(a.path))
    .sort((a, b) => String(a.path).localeCompare(String(b.path)))
    .map((a) => [a.path, fileHash(ws, a.path) || a.sha256, a.source_note_anchor && a.source_note_anchor.path
      ? `${a.source_note_anchor.path}#L${a.source_note_anchor.start_line}-L${a.source_note_anchor.end_line}`
      : '']);
  const lines = [
    '# CLERK PREFREEZE RECEIPT',
    `- manuscript: ${MANUSCRIPT_FILE} (${manuscriptHash(manuscriptText)})`,
    `- campaign: ${manifest.campaign_id}`,
    '- generated_by: scripts/clerk/pack-workspace.mjs (drwho.clerk_manifest.v1)',
    '',
    '# HYPOTHESES / TIER INTENT',
    ...table(
      ['id', 'role', 'statement', 'predicted', 'tier_floor'],
      hList.map(({ doc }) => [
        doc.hypothesis_id,
        doc.role_in_set,
        String(doc.statement || '').slice(0, 160),
        Array.isArray(doc.matrix_predictions) ? doc.matrix_predictions.map((p) => `${p.regime_id}:${p.expected_order}`).join('; ') : '',
        doc.tier_floor || doc.prediction_shape || '',
      ]),
    ),
    '',
    '# FALSIFIERS',
    ...table(
      ['id', 'metric', 'operator', 'threshold', 'unit', 'gate'],
      hList.flatMap(({ doc }) => (Array.isArray(doc.falsifier_specs) ? doc.falsifier_specs : []).map((spec) => {
        const rule = spec.decision_rule || {};
        return [spec.id, rule.metric, rule.operator, rule.threshold, rule.unit, rule.uncertainty_gate];
      })),
    ),
    '',
    '# L3 HOLDOUT',
    ...table(
      ['regime', 'dataset', 'holdout', 'first_accessed_at', 'generated_at'],
      (() => {
        const holdout = commitment && commitment.holdout_declaration ? commitment.holdout_declaration : {};
        const regimes = dm && dm.doc && Array.isArray(dm.doc.regimes) ? dm.doc.regimes : [];
        return regimes.map((reg) => [
          reg.regime_id, reg.dataset_id,
          holdout.dataset_id === reg.dataset_id ? 'yes' : 'no',
          holdout.first_accessed_at || '', holdout.generated_at || '',
        ]);
      })(),
    ),
    '',
    '# ARTIFACTS',
    ...table(['path', 'sha256', 'source_anchor'], preRows),
    '',
    '# WARNINGS',
    '- This receipt certifies only faithful transcription of the pre-freeze manuscript; it does not certify that any conclusion is true.',
    ...(Array.isArray(manifest.semantic_decisions) && manifest.semantic_decisions.length
      ? manifest.semantic_decisions.map((d) => `- semantic_decision ${d.id}: ${d.status}`)
      : []),
    '',
  ];
  return lines.join('\n');
}

export function buildFinalReceipt(ws, manifest) {
  const manuscriptText = fs.existsSync(path.join(ws, MANUSCRIPT_FILE)) ? readText(path.join(ws, MANUSCRIPT_FILE)) : '';
  const post = (manifest.post_freeze_artifacts || []).map((relPath) => ({ relPath, hash: fileHash(ws, relPath) })).filter((x) => x.hash);
  const discoveryPath = `writing/${manifest.campaign_id}-discovery.json`;
  const discovery = readJsonIf(ws, discoveryPath);
  const sections = discovery ? ['confirmed', 'triangulated', 'frontier', 'contradictions', 'surprise_rounds'] : [];
  const lines = [
    '# CLERK FINAL RECEIPT',
    `- manuscript: ${MANUSCRIPT_FILE} (${manuscriptHash(manuscriptText)})`,
    `- campaign: ${manifest.campaign_id}`,
    '- generated_by: scripts/clerk/pack-workspace.mjs (drwho.clerk_manifest.v1)',
    '',
    '# POST-FREEZE ARTIFACTS',
    ...table(['path', 'sha256', 'kind'], post.sort((a, b) => a.relPath.localeCompare(b.relPath)).map((x) => [x.relPath, x.hash, inferArtifactKind(x.relPath)])),
    '',
    '# DISCOVERY',
    ...table(
      ['section', 'count', 'ids'],
      sections.map((section) => {
        const items = Array.isArray(discovery[section]) ? discovery[section] : [];
        return [section, items.length, items.map((x) => (x && (x.claim_id || x.id || (x.round !== undefined ? `round:${x.round}` : ''))) || '').filter(Boolean).join(',')];
      }),
    ),
    '',
    '# WARNINGS',
    '- The final receipt certifies that the post-freeze transcription matches the Philosopher manuscript and observations; it does not certify the conclusions.',
    '',
  ];
  return lines.join('\n');
}

/* ---------------- CLI ---------------- */

function writeText(ws, relPath, text) {
  const abs = path.join(ws, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
}

function writeManifest(ws, manifest) {
  writeText(ws, MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n');
}

export function refreshArtifactHashes(ws, manifest, list) {
  const errors = [];
  const records = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
  const map = {};
  for (const relPath of list) {
    const actual = fileHash(ws, relPath);
    if (!actual) { errors.push(`${relPath}: clerk_artifact_drift — artifact is missing`); continue; }
    const record = records.find((r) => r && r.path === relPath);
    if (!record) { errors.push(`${relPath}: clerk_manifest_artifact_record_missing — artifacts[] must declare kind/source_note_anchor/generated_fields for every packed file`); continue; }
    record.sha256 = actual;
    map[relPath] = actual;
  }
  manifest.artifact_sha256_map = { ...(manifest.artifact_sha256_map || {}), ...map };
  return errors;
}

export function finalizePre(ws, manifest) {
  const errors = [];
  if (manifest.manuscript_sha256 !== manuscriptHash(readText(path.join(ws, MANUSCRIPT_FILE)))) {
    errors.push(`${MANIFEST_FILE}: manuscript_sha256_mismatch — refresh the manuscript hash before signing`);
  }
  const receiptRel = manifest.pre_freeze_receipt_path || PRE_RECEIPT_FILE;
  const ackRel = manifest.pre_freeze_ack_path || PRE_ACK_FILE;
  if (!fs.existsSync(path.join(ws, receiptRel))) errors.push(`${receiptRel}: clerk_receipt_missing`);
  if (!fs.existsSync(path.join(ws, ackRel))) errors.push(`${ackRel}: receipt_ack_missing — the Philosopher must sign before --finalize-pre`);
  if (errors.length) return errors;
  errors.push(...refreshArtifactHashes(ws, manifest, manifest.pre_freeze_artifacts || []));
  const receiptText = readText(path.join(ws, receiptRel));
  const ackText = readText(path.join(ws, ackRel));
  manifest.pre_freeze_receipt_sha256 = sha256(receiptText);
  if (!ackText.includes(`approved_receipt_sha256: ${manifest.pre_freeze_receipt_sha256}`)) {
    errors.push(`${ackRel}: receipt_ack_mismatch — approved_receipt_sha256 does not equal sha256(${receiptRel}); re-sign after regenerating the receipt`);
  }
  manifest.pre_freeze_ack_sha256 = sha256(ackText);
  return errors;
}

export function finalizeFinal(ws, manifest) {
  const errors = [];
  const finalRel = manifest.final_receipt_path || FINAL_RECEIPT_FILE;
  const finalAckRel = manifest.final_ack_path || FINAL_ACK_FILE;
  if (!fs.existsSync(path.join(ws, finalRel))) errors.push(`${finalRel}: clerk_final_receipt_missing — emit + sign the final receipt before --finalize-final`);
  if (!fs.existsSync(path.join(ws, finalAckRel))) errors.push(`${finalAckRel}: final_receipt_ack_missing — the Philosopher must sign before --finalize-final`);
  if (errors.length) return errors;
  errors.push(...refreshArtifactHashes(ws, manifest, manifest.post_freeze_artifacts || []));
  const finalText = readText(path.join(ws, finalRel));
  const finalAck = readText(path.join(ws, finalAckRel));
  manifest.final_receipt_sha256 = sha256(finalText);
  if (!finalAck.includes(`approved_receipt_sha256: ${manifest.final_receipt_sha256}`)) {
    errors.push(`${finalAckRel}: final_receipt_ack_mismatch — approved_receipt_sha256 does not equal sha256(${finalRel})`);
  }
  manifest.final_ack_sha256 = sha256(finalAck);
  return errors;
}

function main() {
  const args = process.argv.slice(2);
  const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  let WS;
  try {
    WS = resolveCliWorkspace({ rootArg: valueOf('--root'), engineRoot: ROOT });
  } catch (error) {
    console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`);
    process.exit(2);
  }
  const isCheck = args.includes('--check');
  const finalizePreMode = args.includes('--finalize-pre');
  const finalizeFinalMode = args.includes('--finalize-final');
  const emitPre = args.includes('--emit-pre-receipt');
  const emitFinal = args.includes('--emit-final-receipt');
  const writes = finalizePreMode || finalizeFinalMode || emitPre || emitFinal;
  if (writes && !isCheck) {
    try { assertWritableWorkspace(WS); } catch (error) {
      console.error(`refused: ${error.code || 'workspace_write_denied'}: ${error.message}`);
      process.exit(2);
    }
  }
  const manifest = readJsonSafe(path.join(WS, MANIFEST_FILE));
  if (!manifest) {
    console.error(`${MANIFEST_FILE}: clerk_manifest_missing — create the manifest before packing`);
    process.exit(2);
  }

  if (emitPre) {
    writeText(WS, manifest.pre_freeze_receipt_path || PRE_RECEIPT_FILE, buildPreReceipt(WS, manifest));
    console.log(`pre-freeze receipt written: ${manifest.pre_freeze_receipt_path || PRE_RECEIPT_FILE} (${sha256(readText(path.join(WS, manifest.pre_freeze_receipt_path || PRE_RECEIPT_FILE)))})`);
    process.exit(0);
  }
  if (emitFinal) {
    writeText(WS, manifest.final_receipt_path || FINAL_RECEIPT_FILE, buildFinalReceipt(WS, manifest));
    console.log(`final receipt written: ${manifest.final_receipt_path || FINAL_RECEIPT_FILE} (${sha256(readText(path.join(WS, manifest.final_receipt_path || FINAL_RECEIPT_FILE)))})`);
    process.exit(0);
  }
  if (finalizePreMode) {
    const errors = finalizePre(WS, manifest);
    if (errors.length) {
      for (const e of errors) console.error(`  error ${e}`);
      console.error(`pack-workspace --finalize-pre: FAIL (${errors.length} error(s))`);
      process.exit(2);
    }
    writeManifest(WS, manifest);
    console.log(`pack-workspace --finalize-pre: OK receipt=${manifest.pre_freeze_receipt_sha256} ack=${manifest.pre_freeze_ack_sha256}`);
    process.exit(0);
  }
  if (finalizeFinalMode) {
    const errors = finalizeFinal(WS, manifest);
    if (errors.length) {
      for (const e of errors) console.error(`  error ${e}`);
      console.error(`pack-workspace --finalize-final: FAIL (${errors.length} error(s))`);
      process.exit(2);
    }
    writeManifest(WS, manifest);
    console.log(`pack-workspace --finalize-final: OK receipt=${manifest.final_receipt_sha256} ack=${manifest.final_ack_sha256}`);
    process.exit(0);
  }
  const requireFinal = args.includes('--require-final');
  const { errors, warnings } = checkClerkWorkspace(WS, { requireFinal });
  for (const w of warnings) console.log(`  warn  ${w}`);
  for (const e of errors) console.log(`  error ${e}`);
  if (errors.length) {
    console.error(`pack-workspace --check: FAIL (${errors.length} error(s))`);
    process.exit(2);
  }
  console.log('pack-workspace --check: PASS');
  process.exit(0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main();
