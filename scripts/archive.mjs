#!/usr/bin/env node
/**
 * Deterministic archive pack/verify for DrWHO workspaces.
 *
 * A green judge run is NOT archive verification: the manifest inventory, history
 * head, required paths and counts are reconciled first. ZIP entries are stored
 * uncompressed and restricted to regular files, so verification rejects
 * zip-slip, absolute paths, duplicate entries and symlink entries.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT } from './lib.mjs';

const args = process.argv.slice(2);
const command = args[0];
const valueOf = (flag, fallback = null) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
};
const sourceArg = args[1] && !args[1].startsWith('--') ? args[1] : null;
const sourceRoot = path.resolve(sourceArg || '.');
const outArg = valueOf('--out', path.join(process.cwd(), 'drwho-archive.zip'));
const kind = valueOf('--kind', 'public');
const expectHash = valueOf('--expect-manifest-hash', null);
const MANIFEST_SUFFIX = '.manifest.json';

const PRIVATE_PATTERNS = [
  /^writing\/P1[3-6]-/, /^writing\/P1[3-6]_/, /^writing\/能力.*商务清单/,
  /^sources\/src-(self|deep)-/, /^evidence\/CL-00(79|8[0-6])\.json$/,
  /^kills\/K-001[2-6]/, /^kills\/recompute-K001[2-6]/,
  /^team\/tasks\/T-00(7[7-9]|8[0-9]|9[0-9]|10[0-5])\.json$/,
  /^audit\/TA-000[34]/, /^writing\/review\/RV-000[6-9]\.json$/, /^writing\/review\/RV-0010\.json$/,
  /^map\/cracks\/CR-00(2[1-9]|3[0-2])\.json$/, /^hypotheses\/H-00(1[6-9]|2[0-4])\.json$/,
  /^ledger\/commitments\/C-00(1[7-9])\.json$/, /^inferences\/IN-00(1[0-6])\.json$/,
  /^inferences\/P15-model\.json$/,
];
const EXCLUDED_RE = /^(\.git|dist|research|plans|tmp|node_modules)(\/|$)|^tools\/sandbox\/cache\/|^judge\/report|^judge\/negative-tests\.json$/;

function sha256Bytes(bytes) {
  return 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
}
function sha256Text(text) {
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
function walk(root, rel = '', out = []) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = path.posix.join(rel.replace(/\\/g, '/'), entry.name);
    if (EXCLUDED_RE.test(child)) continue;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(root, child, out);
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | Math.floor(date.getSeconds() / 2),
    date: (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
    year,
  };
}

function writeZip(zipPath, entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path, 'utf8');
    const data = fs.readFileSync(path.join(sourceRoot, entry.path));
    const dt = dosTime(new Date(entry.mtime));
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt16LE(dt.time, 10); local.writeUInt16LE(dt.date, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    chunks.push(local, name, data);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); centralHeader.writeUInt16LE(20, 4); centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8); centralHeader.writeUInt16LE(0, 10); centralHeader.writeUInt16LE(dt.time, 12);
    centralHeader.writeUInt16LE(dt.date, 14); centralHeader.writeUInt32LE(crc, 16); centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24); centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30); centralHeader.writeUInt16LE(0, 32); centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36); centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  fs.writeFileSync(zipPath, Buffer.concat([...chunks, centralBuffer, eocd]));
}

function safeEntryName(name) {
  const normalized = name.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false;
  if (normalized.split('/').includes('..')) return false;
  return normalized === path.posix.normalize(normalized);
}

function readZip(zipPath) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let cursor = cdOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) throw new Error('zip: bad central directory');
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const crc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const size = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    if (!safeEntryName(name)) throw new Error(`zip: unsafe entry name ${name}`);
    if ((flags & 0x1) !== 0) throw new Error('zip: encrypted entries are forbidden');
    if (method !== 0) throw new Error('zip: only stored entries are accepted');
    if (((externalAttr >>> 16) & 0o170000) === 0o120000) throw new Error(`zip: symlink entry forbidden: ${name}`);
    if (entries.has(name)) throw new Error(`zip: duplicate entry ${name}`);
    if (size > 512 * 1024 * 1024 || compSize > 512 * 1024 * 1024) throw new Error(`zip: entry too large ${name}`);
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`zip: bad local header ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const localName = buf.toString('utf8', localOffset + 30, localOffset + 30 + localNameLen);
    if (localName !== name) throw new Error(`zip: local/central name mismatch ${name}`);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buf.subarray(dataStart, dataStart + size);
    if (data.length !== size) throw new Error(`zip: truncated entry ${name}`);
    if (crc32(data) !== crc) throw new Error(`zip: CRC mismatch ${name}`);
    entries.set(name, Buffer.from(data));
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function historyHead(root) {
  const file = path.join(root, 'history', 'HEAD.json');
  if (!fs.existsSync(file)) return null;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { count: doc.count, head_hash: doc.head_hash };
}
function countsFor(entries) {
  const count = (prefix, re) => entries.filter((e) => e.path.startsWith(prefix) && (!re || re.test(e.path))).length;
  return {
    evidence: count('evidence/', /^evidence\/CL-[0-9]{4}\.json$/),
    probes: count('probes/', /-result\.json$/),
    sources: count('sources/', /^sources\/src-[A-Za-z0-9-]+\.json$/),
    history: count('history/', /^history\/events\.jsonl$/),
    kills: count('kills/', /^kills\/K-[0-9]{4}\.json$/),
  };
}
function workspaceId(root) {
  for (const rel of ['history/WORKSPACE.json', 'history/HEAD.json']) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    try { const doc = JSON.parse(fs.readFileSync(file, 'utf8')); if (doc.workspace_id) return doc.workspace_id; } catch { /* ignore */ }
  }
  return null;
}

function pack() {
  const all = walk(sourceRoot).sort();
  const denied = all.filter((rel) => kind === 'public' && PRIVATE_PATTERNS.some((re) => re.test(rel)));
  if (denied.length) throw new Error(`public archive contains private paths:\n  - ${denied.join('\n  - ')}`);
  const entries = all.map((rel) => {
    const abs = path.join(sourceRoot, rel);
    const bytes = fs.readFileSync(abs);
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    return {
      path: rel,
      size: bytes.length,
      bytes_sha256: sha256Bytes(bytes),
      text_sha256: sha256Text(text),
      mtime_ms: fs.statSync(abs).mtimeMs,
      classification: rel.startsWith('scripts/') || rel.startsWith('schemas/') || rel.startsWith('domains/')
        ? 'engine' : (rel.startsWith('judge/') || rel.startsWith('release/') ? 'generated' : 'public_research'),
    };
  });
  const manifest = {
    schema: 'drwho.archive_manifest.v1',
    archive_kind: kind,
    workspace_id: workspaceId(sourceRoot),
    engine_commit: fs.existsSync(path.join(sourceRoot, 'release', 'manifest.json'))
      ? JSON.parse(fs.readFileSync(path.join(sourceRoot, 'release', 'manifest.json'), 'utf8')).engine_commit : null,
    hash_policy: { bytes: 'bytes-v1', text: 'utf8-text-v1' },
    required_paths: ['history/events.jsonl', 'history/HEAD.json', 'team/manifest.json'],
    artifact_counts: countsFor(entries),
    history_head: historyHead(sourceRoot),
    source_classification: {
      engine: entries.filter((e) => e.classification === 'engine').length,
      generated: entries.filter((e) => e.classification === 'generated').length,
      public_research: entries.filter((e) => e.classification === 'public_research').length,
      private: denied.length,
    },
    timeline_attestation: {
      note: 'mtime_ms is preserved as observed evidence only. It can never upgrade a legacy archive to prospective proof.',
      files: entries.map((e) => ({ path: e.path, mtime_ms: e.mtime_ms })),
      assurance: 'legacy_timing_unverifiable',
    },
    inventory: entries,
  };
  writeZip(outArg, entries);
  const manifestPath = outArg + MANIFEST_SUFFIX;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`archive packed: ${outArg}`);
  console.log(`  kind=${kind} files=${entries.length} manifest_hash=${sha256Bytes(fs.readFileSync(manifestPath))}`);
  console.log(`  manifest=${manifestPath}`);
}

function verify() {
  const manifestPath = outArg + MANIFEST_SUFFIX;
  if (!fs.existsSync(outArg)) throw new Error(`archive missing: ${outArg}`);
  if (!fs.existsSync(manifestPath)) throw new Error(`archive manifest missing: ${manifestPath}`);
  const manifestBytes = fs.readFileSync(manifestPath);
  const manifestHash = sha256Bytes(manifestBytes);
  const problems = [];
  if (expectHash && expectHash !== manifestHash) problems.push(`manifest hash ${manifestHash} != expected ${expectHash}`);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.schema !== 'drwho.archive_manifest.v1') problems.push('archive manifest schema mismatch');
  if (kind === 'public' && manifest.archive_kind !== 'public') problems.push('archive kind does not match required public verification');
  const entries = readZip(outArg);
  const inventory = Array.isArray(manifest.inventory) ? manifest.inventory : [];
  const invByPath = new Map(inventory.map((e) => [e.path, e]));
  if (invByPath.size !== inventory.length) problems.push('manifest contains duplicate inventory paths');
  if (entries.size !== inventory.length) problems.push(`zip entry count ${entries.size} != inventory ${inventory.length}`);
  for (const [name, data] of entries) {
    const item = invByPath.get(name);
    if (!item) { problems.push(`undeclared archive entry ${name}`); continue; }
    if (sha256Bytes(data) !== item.bytes_sha256) problems.push(`bytes hash mismatch ${name}`);
    if (sha256Text(data.toString('utf8').replace(/^\uFEFF/, '')) !== item.text_sha256) problems.push(`text hash mismatch ${name}`);
    if (kind === 'public' && PRIVATE_PATTERNS.some((re) => re.test(name))) problems.push(`private path in public archive: ${name}`);
  }
  for (const item of inventory) if (!entries.has(item.path)) problems.push(`missing archive entry ${item.path}`);
  for (const required of Array.isArray(manifest.required_paths) ? manifest.required_paths : []) {
    if (!entries.has(required)) problems.push(`missing required archive path ${required}`);
  }
  if (manifest.history_head) {
    const raw = entries.get('history/HEAD.json');
    if (!raw) problems.push('archive has no history/HEAD.json');
    else {
      const head = JSON.parse(raw.toString('utf8'));
      if (head.count !== manifest.history_head.count || head.head_hash !== manifest.history_head.head_hash) {
        problems.push('history HEAD does not match manifest');
      }
    }
  }
  const actualCounts = countsFor(inventory);
  for (const [key, value] of Object.entries(manifest.artifact_counts || {})) {
    if (actualCounts[key] !== value) problems.push(`artifact count ${key} ${actualCounts[key]} != manifest ${value}`);
  }
  if (!expectHash) console.warn('warning: archive_not_externally_approved — pass --expect-manifest-hash from a release approval');
  if (problems.length) {
    console.error(`archive verify: FAIL (${problems.length} problem(s))`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`archive verify: PASS (${entries.size} files, manifest ${manifestHash})`);
  if (args.includes('--run-audit')) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-archive-audit-'));
    try {
      for (const [name, data] of entries) {
        const dest = path.join(tmp, name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, data);
        // mtime_ms 是清单中保留的观测证据；审计必须按清单恢复时间，
        // 否则按 ZIP 字母顺序写文件会让 recon 看似晚于矩阵（V64-04 误报）。
        const original = invByPath.get(name);
        if (original && Number.isFinite(original.mtime_ms)) {
          const stamp = new Date(original.mtime_ms);
          fs.utimesSync(dest, stamp, stamp);
        }
      }
      const report = path.join(tmp, '..', `report-${path.basename(tmp)}.json`);
      const judge = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'judge.mjs'), '--root', tmp, '--report', report], { encoding: 'utf8', timeout: 120000 });
      process.stdout.write(judge.stdout || '');
      process.stderr.write(judge.stderr || '');
      if (judge.status !== 0) problems.push(`archive judge audit failed (exit ${judge.status})`);
      const hist = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'historian.mjs'), 'verify', '--root', tmp], { encoding: 'utf8', timeout: 60000 });
      process.stdout.write(hist.stdout || '');
      process.stderr.write(hist.stderr || '');
      if (hist.status !== 0) problems.push(`archive historian verify failed (exit ${hist.status})`);
      if (problems.length) process.exit(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

try {
  if (command === 'pack') pack();
  else if (command === 'verify') verify();
  else {
    console.error('usage: node scripts/archive.mjs pack <workspace> --out <zip> [--kind public|private]');
    console.error('       node scripts/archive.mjs verify <workspace> --out <zip> [--expect-manifest-hash <sha256>] [--run-audit] [--kind public]');
    process.exit(2);
  }
} catch (error) {
  console.error(`archive ${command}: ${error.message}`);
  process.exit(1);
}
