#!/usr/bin/env node
/** Single media definition for init-workspace, build-portable and manifest generation. */
import fs from 'node:fs';
import path from 'node:path';

export const ROOT_FILES = [
  'AGENTS.md',
  '.gitignore',
  '.gitattributes',
  'team/conventions.md',
  'docs/v6-dsh-blueprint.html',
];

export const MEDIA_DIRS = [
  'scripts',
  'schemas',
  'domains',
  'policies',
  'tools/cards',
  'tools/sandbox',
  'tools/calibration',
  'tools/adapters',
];

const EXCLUDED_SEGMENTS = new Set(['cache', 'node_modules', '.git', 'tmp']);

export function isMediaFile(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  const segments = norm.split('/');
  if (segments.some((s) => EXCLUDED_SEGMENTS.has(s))) return false;
  if (norm === 'release/manifest.json' || norm === 'tools/registry.json') {
    return norm === 'tools/registry.json';
  }
  if (norm.startsWith('tools/calibration/') && /-card\.json$/.test(norm)) return false;
  if (norm.startsWith('release/') && norm !== 'release/media.mjs') return false;
  if (ROOT_FILES.includes(norm)) return norm !== 'release/manifest.json';
  if (!MEDIA_DIRS.some((d) => norm.startsWith(d + '/'))) return false;
  if (norm.endsWith('.tmp') || norm.endsWith('.bak') || norm.endsWith('.log')) return false;
  if (/\.(docx|xlsx|pdf|png|jpe?g|zip)$/i.test(norm)) return false;
  return true;
}

export function walkFiles(root, dir, out = []) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = path.join(dir, entry.name).replace(/\\/g, '/');
    if (entry.isDirectory()) walkFiles(root, child, out);
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

export function collectMediaPaths(engineRoot) {
  const out = [];
  for (const rel of ROOT_FILES) {
    if (fs.existsSync(path.join(engineRoot, rel))) out.push(rel);
  }
  for (const dir of MEDIA_DIRS) walkFiles(engineRoot, dir, out);
  out.push('tools/registry.json');
  if (fs.existsSync(path.join(engineRoot, 'release/media.mjs'))) out.push('release/media.mjs');
  return [...new Set(out)].filter(isMediaFile).sort();
}
