#!/usr/bin/env node
/** Bind the legacy-result-adapter source hash into its registry metadata. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib.mjs';

const cardPath = path.join(ROOT, 'tools', 'adapters', 'legacy-result-adapter.json');
const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
const sourcePath = path.join(ROOT, card.artifact);
const hash = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
card.artifact_sha256 = hash;
fs.writeFileSync(cardPath, JSON.stringify(card, null, 2) + '\n', 'utf8');
console.log(`adapter contract: ${card.id}@${card.version} ${hash}`);
