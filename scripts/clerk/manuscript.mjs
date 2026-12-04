#!/usr/bin/env node
/**
 * v8 Clerk 共享手稿工具（manuscript.mjs）。
 *
 * 这里只放**确定性**的文本/哈希/锚点逻辑；Clerk 子代理负责理解科学语言并组装 JSON，
 * pack-workspace.mjs 与 judge.mjs 共用本模块，保证「锚点哈希」与「科学字段禁改」
 * 只有一份实现。
 *
 * 锚点哈希口径（v8 固定，不得漂移）：
 *   - 读文件时去 BOM，换行统一为 LF；
 *   - 取 [start_line, end_line]（1-based，含端点）的行；
 *   - join('\n') 后再补一个尾部 '\n'；
 *   - sha256(utf8) → "sha256:<hex>"。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256, inside } from '../lib.mjs';

/** 合法的手稿/观察记录根目录：锚点只准落在科学家私域。 */
export const NOTEBOOK_PREFIX = 'notebook/';

/** format_edits 永远不得触碰的科学字段（INV-V8-04：Clerk 零语义裁量）。 */
export const SCIENTIFIC_FIELDS = Object.freeze([
  'tier_basis', 'epistemic_tier', 'status', 'null_band', 'threshold', 'predicted',
  'target_effect', 'direction', 'expected_order', 'matrix_hash', 'falsifier_hash',
  'derivation_hash', 'turning_point', 'shape_rule', 'discovery_mode',
]);

export const FORMAT_EDIT_KINDS = Object.freeze(['formatting', 'default_metadata', 'hash_refresh']);

export function normalizeText(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function splitLines(text) {
  const normalized = normalizeText(text);
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * 取行区间文本（1-based，含端点）。区间非法返回 null。
 */
export function sliceLines(text, startLine, endLine) {
  const start = Number(startLine);
  const end = Number(endLine === undefined || endLine === null ? startLine : endLine);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) return null;
  const lines = splitLines(text);
  if (end > lines.length) return null;
  return lines.slice(start - 1, end).join('\n');
}

/** 锚点哈希：见文件头口径。 */
export function anchorHash(text, startLine, endLine) {
  const slice = sliceLines(text, startLine, endLine);
  if (slice === null) return null;
  return sha256(slice + '\n');
}

/** 手稿文件哈希（去 BOM + CRLF→LF 后取 sha256）。 */
export function manuscriptHash(text) {
  return sha256(normalizeText(text));
}

/**
 * 解析 `path#L12-L18` / `path#L12` / `path.json` 形式锚点。
 * 只接受 workspace 内、且位于 notebook/ 的路径。
 */
export function parseAnchor(anchor) {
  if (!anchor) return { ok: false, reason: 'anchor_missing' };
  if (typeof anchor === 'string') {
    const m = /^([^#]+)(?:#L(\d+)(?:-L?(\d+))?)?$/.exec(anchor.trim());
    if (!m) return { ok: false, reason: 'anchor_unparseable' };
    return { ok: true, path: m[1].replace(/\\/g, '/'), start_line: m[2] ? Number(m[2]) : null, end_line: m[3] ? Number(m[3]) : null };
  }
  if (typeof anchor === 'object' && typeof anchor.path === 'string') {
    return {
      ok: true,
      path: anchor.path.replace(/\\/g, '/'),
      start_line: anchor.start_line === undefined ? null : anchor.start_line,
      end_line: anchor.end_line === undefined ? null : anchor.end_line,
    };
  }
  return { ok: false, reason: 'anchor_unparseable' };
}

/**
 * 解析并核对锚点：路径必须在 notebook/ 内、文件存在、行区间存在。
 * 返回 { ok, path, text, hash, reason }。
 */
export function resolveAnchor(workspaceRoot, anchor) {
  const parsed = parseAnchor(anchor);
  if (!parsed.ok) return parsed;
  const relPath = parsed.path;
  if (!relPath.startsWith(NOTEBOOK_PREFIX)) {
    return { ok: false, reason: `anchor_outside_notebook:${relPath}` };
  }
  const abs = path.resolve(workspaceRoot, relPath);
  if (!inside(workspaceRoot, abs)) return { ok: false, reason: `anchor_escapes_workspace:${relPath}` };
  if (!fs.existsSync(abs)) return { ok: false, reason: `anchor_file_missing:${relPath}` };
  const text = fs.readFileSync(abs, 'utf8');
  if (parsed.start_line === null) {
    return { ok: true, path: relPath, text: normalizeText(text), hash: manuscriptHash(text) };
  }
  const slice = sliceLines(text, parsed.start_line, parsed.end_line === null ? parsed.start_line : parsed.end_line);
  if (slice === null) {
    return { ok: false, reason: `anchor_lines_out_of_range:${relPath}#L${parsed.start_line}` };
  }
  return {
    ok: true,
    path: relPath,
    text: slice,
    hash: anchorHash(text, parsed.start_line, parsed.end_line === null ? parsed.start_line : parsed.end_line),
  };
}

/** format_edits 是否触碰科学字段。 */
export function formatEditTouchesScience(edit) {
  if (!edit || typeof edit !== 'object') return true;
  const field = String(edit.field || '').toLowerCase();
  return SCIENTIFIC_FIELDS.some((f) => field === f.toLowerCase() || field.startsWith(`${f.toLowerCase()}.`));
}

export function isFormatEditKind(kind) {
  return FORMAT_EDIT_KINDS.includes(String(kind));
}

/** 手稿必备章节（松散 Markdown 契约，不是 Schema）。 */
export const REQUIRED_NOTEBOOK_SECTIONS = Object.freeze(['# QUESTION', '# HARD CORE', '# HYPOTHESES', '# SOURCE NOTES']);

export function missingNotebookSections(text) {
  const normalized = normalizeText(text);
  return REQUIRED_NOTEBOOK_SECTIONS.filter((heading) => {
    const re = new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
    return !re.test(normalized);
  });
}

/** 从手稿 SOURCE NOTES 区抽取 `- [S1] notebook/observations/OBS-0001.md#L12-L18 | ...`。 */
export function sourceNotesFromManuscript(text) {
  const out = [];
  const lines = splitLines(text);
  let inSection = false;
  for (const line of lines) {
    if (/^#\s+SOURCE NOTES\s*$/.test(line)) { inSection = true; continue; }
    if (inSection && /^#\s+/.test(line)) break;
    if (!inSection) continue;
    const hit = /^-\s*\[([A-Za-z0-9_-]+)\]\s*([^\s|]+)/.exec(line.trim());
    if (hit) out.push({ label: hit[1], anchor: hit[2] });
  }
  return out;
}
