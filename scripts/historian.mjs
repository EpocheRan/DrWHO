#!/usr/bin/env node
/**
 * DrWHO historian: append-only event ledger with a hash chain.
 * Usage:
 *   node scripts/historian.mjs append <type> <payload.json>
 *   node scripts/historian.mjs verify
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, sha256, canonical, rel, readText,
} from './lib.mjs';

const [command, type, payloadArg] = process.argv.slice(2);
const historyDir = path.join(ROOT, 'history');
const historyFile = path.join(historyDir, 'events.jsonl');
fs.mkdirSync(historyDir, { recursive: true });
if (!fs.existsSync(historyFile)) fs.writeFileSync(historyFile, '', 'utf8');

function readLines() {
  return readText(historyFile).split(/\r?\n/).filter(Boolean);
}

function append() {
  if (!type || !payloadArg) {
    console.error('usage: node scripts/historian.mjs append <type> <payload.json>');
    process.exit(2);
  }
  const payloadFile = path.resolve(payloadArg);
  const text = readText(payloadFile);
  JSON.parse(text); // validate shape only; hash the bytes we keep
  const lines = readLines();
  const seq = lines.length + 1;
  const prev = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
  const payloadHash = sha256(text);
  const event = {
    seq,
    at: new Date().toISOString(),
    type: String(type),
    payload_path: rel(payloadFile),
    payload_hash: payloadHash,
  };
  event.hash = sha256(prev + canonical({ seq: event.seq, at: event.at, type: event.type, payload_hash: event.payload_hash }));
  event.prev_hash = prev;
  fs.appendFileSync(historyFile, JSON.stringify(event) + '\n', 'utf8');
  console.log(`appended seq=${seq} type=${type} hash=${event.hash}`);
}

function verify() {
  const lines = readLines();
  let prev = 'GENESIS';
  let seq = 0;
  let errors = 0;
  for (const line of lines) {
    seq += 1;
    let ev;
    try { ev = JSON.parse(line); } catch {
      console.error(`line ${seq}: invalid JSON`);
      errors += 1;
      continue;
    }
    if (ev.seq !== seq) { console.error(`line ${seq}: seq mismatch (${ev.seq})`); errors += 1; }
    if (ev.prev_hash !== prev) { console.error(`line ${seq}: prev_hash mismatch`); errors += 1; }
    const expected = sha256(prev + canonical({ seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash }));
    if (ev.hash !== expected) { console.error(`line ${seq}: hash mismatch`); errors += 1; }
    if (ev.payload_path) {
      const payloadFile = path.join(ROOT, ev.payload_path);
      if (fs.existsSync(payloadFile)) {
        const actual = sha256(readText(payloadFile));
        if (actual !== ev.payload_hash) { console.error(`line ${seq}: payload changed (${ev.payload_path})`); errors += 1; }
      }
    }
    prev = ev.hash;
  }
  console.log(`history: ${lines.length} events, ${errors} error(s)`);
  process.exit(errors === 0 ? 0 : 1);
}

if (command === 'append') append();
else if (command === 'verify') verify();
else {
  console.error('usage: node scripts/historian.mjs append <type> <payload.json> | verify');
  process.exit(2);
}
