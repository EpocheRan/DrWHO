#!/usr/bin/env node
/** Generate schemas/manifest.json with byte-exact hashes of all schema files. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib.mjs';

const dir = path.join(ROOT, 'schemas');
const files = fs.readdirSync(dir)
  .filter((name) => name.endsWith('.schema.json'))
  .sort();
const entries = files.map((name) => {
  const bytes = fs.readFileSync(path.join(dir, name));
  return {
    file: name,
    bytes_sha256: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  };
});
const doc = {
  schema: 'drwho.schema_manifest.v1',
  hash_policy: 'bytes-v1',
  required: entries,
};
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(`schema manifest: ${entries.length} files`);
