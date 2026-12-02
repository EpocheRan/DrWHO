#!/usr/bin/env node
/**
 * PR-01A workspace boundary and artifact hashing.
 *
 * engineRoot is trusted code/contracts; workspaceRoot is untrusted research
 * data. Read-only consumers may point at any workspace, but writers must prove
 * workspace identity from the genesis/HEAD metadata.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class WorkspaceBoundaryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkspaceBoundaryError';
    this.code = code;
  }
}

export function isInside(root, candidate) {
  const r = path.resolve(root);
  const c = path.resolve(candidate);
  if (process.platform === 'win32' && r.toLowerCase() === c.toLowerCase()) return true;
  const rel = path.relative(r, c);
  return rel === '' || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..');
}

export function safeResolve(root, relPath) {
  if (typeof relPath !== 'string' || !relPath) throw new WorkspaceBoundaryError('invalid_path', 'path must be a non-empty string');
  if (path.isAbsolute(relPath)) throw new WorkspaceBoundaryError('absolute_path', `absolute path is forbidden: ${relPath}`);
  const abs = path.resolve(root, relPath);
  if (!isInside(root, abs)) throw new WorkspaceBoundaryError('path_escape', `path escapes workspace: ${relPath}`);
  let cursor = abs;
  while (!fs.existsSync(cursor) && cursor !== path.dirname(cursor)) cursor = path.dirname(cursor);
  if (fs.existsSync(cursor)) {
    const realRoot = fs.realpathSync.native(path.resolve(root));
    const realCursor = fs.realpathSync.native(cursor);
    if (!isInside(realRoot, realCursor)) throw new WorkspaceBoundaryError('symlink_escape', `path resolves outside workspace: ${relPath}`);
  }
  return abs;
}

export function hashBytes(bytes) {
  return 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
}

export function readTextArtifact(root, relPath) {
  const abs = safeResolve(root, relPath);
  return fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
}

export function hashArtifact(root, relPath, policy = 'utf8-text-v1') {
  const abs = safeResolve(root, relPath);
  if (policy === 'bytes-v1') return hashBytes(fs.readFileSync(abs));
  if (policy === 'utf8-text-v1') {
    return 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''), 'utf8').digest('hex');
  }
  throw new WorkspaceBoundaryError('unknown_hash_policy', `unknown hash policy ${policy}`);
}

export function readJsonArtifact(root, relPath) {
  return JSON.parse(readTextArtifact(root, relPath));
}

export function loadReleaseManifest(engineRoot) {
  const manifestPath = path.join(engineRoot, 'release', 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new WorkspaceBoundaryError('release_manifest_missing', `missing ${manifestPath}`);
  const doc = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!doc || doc.schema !== 'drwho.release_manifest.v1' || !Array.isArray(doc.files)) {
    throw new WorkspaceBoundaryError('release_manifest_invalid', 'release/manifest.json is malformed');
  }
  return doc;
}

export function verifyReleaseManifest(engineRoot, manifest = loadReleaseManifest(engineRoot)) {
  const problems = [];
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!entry || typeof entry.path !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(String(entry.bytes_sha256 || ''))) {
      problems.push('release/manifest.json: malformed file entry');
      continue;
    }
    if (seen.has(entry.path)) problems.push(`release/manifest.json: duplicate path ${entry.path}`);
    seen.add(entry.path);
    const abs = safeResolve(engineRoot, entry.path);
    if (!fs.existsSync(abs)) {
      problems.push(`release file missing: ${entry.path}`);
      continue;
    }
    if (entry.mutable === true) continue;
    const actual = hashBytes(fs.readFileSync(abs));
    if (actual !== entry.bytes_sha256) problems.push(`release file changed: ${entry.path} (${actual} != ${entry.bytes_sha256})`);
  }
  return problems;
}

const WORKSPACE_MARKERS = [
  'history',
  'team/board.json',
  'team/manifest.json',
  'evidence',
  'sources',
  'probes',
  'ledger',
];

export function isWorkspaceRoot(dir) {
  const resolved = path.resolve(dir);
  return WORKSPACE_MARKERS.some((relPath) => fs.existsSync(path.join(resolved, relPath)));
}

export function resolveCliWorkspace({ rootArg, engineRoot }) {
  if (rootArg) return path.resolve(rootArg);
  if (isWorkspaceRoot(engineRoot)) return path.resolve(engineRoot);
  throw new WorkspaceBoundaryError(
    'pure_engine_root',
    `${path.resolve(engineRoot)} is a pure engine repository (no research workspace at root). Pass --root <workspace> or use node scripts/studies.mjs.`,
  );
}

export function readWorkspaceIdentity(workspaceRoot) {
  for (const relPath of ['history/WORKSPACE.json', 'history/HEAD.json']) {
    const abs = path.join(workspaceRoot, relPath);
    if (!fs.existsSync(abs)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
      if (typeof doc.workspace_id === 'string' && doc.workspace_id.length >= 8) {
        return { workspace_id: doc.workspace_id, source: relPath, legacy: false };
      }
    } catch { /* try next */ }
  }
  return { workspace_id: null, source: null, legacy: true };
}

export function assertWritableWorkspace(workspaceRoot, options = {}) {
  const identity = readWorkspaceIdentity(workspaceRoot);
  if (identity.workspace_id) return identity;
  if (options.allowLegacyWithScope === true && options.legacyWorkspaceId) {
    return { workspace_id: options.legacyWorkspaceId, source: 'legacy-scope', legacy: true };
  }
  throw new WorkspaceBoundaryError(
    'workspace_identity_missing',
    'write refused: workspace has no genesis workspace_id; legacy writes require an engine-side exact scope',
  );
}

export class WorkspaceContext {
  constructor({ engineRoot, workspaceRoot, mode = 'audit', reportPath = null }) {
    this.engineRoot = path.resolve(engineRoot);
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.mode = mode;
    this.reportPath = reportPath;
    this.identity = readWorkspaceIdentity(this.workspaceRoot);
    this.release = null;
    this.artifacts = new Map();
  }

  static load(options) {
    const ctx = new WorkspaceContext(options);
    ctx.release = loadReleaseManifest(ctx.engineRoot);
    return ctx;
  }

  enginePath(relPath) { return safeResolve(this.engineRoot, relPath); }
  workspacePath(relPath) { return safeResolve(this.workspaceRoot, relPath); }

  readWorkspaceJson(relPath) { return readJsonArtifact(this.workspaceRoot, relPath); }
  readWorkspaceText(relPath) { return readTextArtifact(this.workspaceRoot, relPath); }
  hashWorkspace(relPath, policy = 'utf8-text-v1') { return hashArtifact(this.workspaceRoot, relPath, policy); }
  hashEngine(relPath, policy = 'bytes-v1') { return hashArtifact(this.engineRoot, relPath, policy); }
}
