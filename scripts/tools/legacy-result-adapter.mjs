#!/usr/bin/env node
/**
 * Explicit v1 result -> v2 envelope adapter.
 *
 * The adapter is not a measurement tool: it never changes the source bytes and
 * marks the output as emitted_by=legacy-result-adapter. Registration metadata
 * lives in tools/adapters/legacy-result-adapter.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib.mjs';
import { detectResultProtocol } from './protocol.mjs';

const args = process.argv.slice(2);
const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const toolId = valueOf('--tool');
const inputPath = valueOf('--input');
const outPath = valueOf('--out');
if (!toolId || !inputPath || !outPath) {
  console.error('usage: node scripts/tools/legacy-result-adapter.mjs --tool TOOL-0001 --input <v1-result.json> --out <v2-envelope.json>');
  process.exit(2);
}
const sourceBytes = fs.readFileSync(path.resolve(inputPath));
const source = JSON.parse(sourceBytes.toString('utf8').replace(/^\uFEFF/, ''));
const protocol = detectResultProtocol(source);
if (!protocol.legacy || !protocol.mode) {
  console.error(`refused: source is not a recognized v1 result (${protocol.error || protocol.protocol})`);
  process.exit(2);
}
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'registry.json'), 'utf8'));
const entry = (registry.entries || []).find((e) => e.tool_id === toolId);
if (!entry) { console.error(`refused: ${toolId} has no registry entry`); process.exit(2); }
const adapterMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'adapters', 'legacy-result-adapter.json'), 'utf8'));
const text = sourceBytes.toString('utf8').replace(/^\uFEFF/, '');
const envelope = {
  ...source,
  protocol_version: 2,
  tool_id: toolId,
  tool_version: entry.version,
  result_schema: `${source.schema || 'drwho.legacy.result.v1'}.adapter.v2`,
  result_mode: protocol.mode,
  emitted_by: 'legacy-result-adapter',
  adapter_version: adapterMeta.version,
  adapter_artifact_sha256: adapterMeta.artifact_sha256,
  source_result_sha256: 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
};
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(path.resolve(outPath), JSON.stringify(envelope, null, 2) + '\n', 'utf8');
console.log(`adapter envelope written: ${outPath}`);
console.log(`  source=${envelope.source_result_sha256} mode=${envelope.result_mode} adapter=${adapterMeta.version}`);
