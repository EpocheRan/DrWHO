#!/usr/bin/env node
/**
 * Record a human Sponsor approval for an archive manifest hash.
 * This is an engine-side release record; it does not append to the research chain.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib.mjs';

const args = process.argv.slice(2);
const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const archive = valueOf('--archive');
const sponsor = valueOf('--sponsor');
const scope = valueOf('--scope');
if (!archive || !sponsor || !scope) {
  console.error('usage: node scripts/release/approve.mjs --archive <zip> --sponsor <name> --scope <public|private-full>');
  process.exit(2);
}
const manifestPath = path.resolve(archive) + '.manifest.json';
if (!fs.existsSync(manifestPath)) { console.error(`missing archive manifest ${manifestPath}`); process.exit(2); }
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const manifestHash = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex');
const id = `APPR-${new Date().toISOString().slice(0, 10)}-${manifestHash.slice(7, 15)}`;
const outDir = path.join(ROOT, 'release', 'approvals');
fs.mkdirSync(outDir, { recursive: true });
const doc = {
  schema: 'drwho.release_approval.v1',
  id,
  archive_manifest_sha256: manifestHash,
  archive_kind: manifest.archive_kind,
  workspace_id: manifest.workspace_id,
  scope,
  sponsor,
  approved_at: new Date().toISOString(),
  note: 'Approval records the exact manifest hash; archive verify must be called with --expect-manifest-hash.',
};
fs.writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(`approval written: release/approvals/${id}.json`);
console.log(`  manifest ${manifestHash}`);
