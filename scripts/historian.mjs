#!/usr/bin/env node
/**
 * DrWHO historian: append-only event ledger with a hash chain.
 *
 * Usage:
 *   node scripts/historian.mjs append <type> <payload.json>
 *   node scripts/historian.mjs fail <payload.json>      # 写 failures/ 并入链
 *   node scripts/historian.mjs seal                     # 由现有链生成 history/HEAD.json
 *   node scripts/historian.mjs verify
 *
 * 事件签名有两个版本：
 *   v1（历史遗留）: sha256(prev + canonical({seq, at, type, payload_hash}))
 *   v2（当前）    : sha256(prev + canonical({seq, at, type, payload_path, payload_hash}))
 * v2 把 payload_path 也签进去，避免「把路径改到别处」绕过 payload 校验。
 * 旧事件不重签（重写历史本身就是改史），v1 事件靠另一条规则兜底：
 * payload 文件不存在即判失败。
 *
 * history/HEAD.json 记录链长与链头哈希。删除尾部事件（截断）不会破坏
 * 剩余链的自洽性，但会让 HEAD 失配——这是检测「静默撤回一次结算」的
 * 唯一手段。局限：能同时改 events 与 HEAD 的人仍可伪造；本层防的是
 * 失误与单点篡改，不是拥有完整写权限的对手。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, sha256, canonical, rel, readText, inside,
} from './lib.mjs';

const [command, type, payloadArg] = process.argv.slice(2);
const historyDir = path.join(ROOT, 'history');
const historyFile = path.join(historyDir, 'events.jsonl');
const headFile = path.join(historyDir, 'HEAD.json');
fs.mkdirSync(historyDir, { recursive: true });
if (!fs.existsSync(historyFile)) fs.writeFileSync(historyFile, '', 'utf8');

function readLines() {
  return readText(historyFile).split(/\r?\n/).filter(Boolean);
}

function signature(prev, ev) {
  const body = ev.sig === 2
    ? { seq: ev.seq, at: ev.at, type: ev.type, payload_path: ev.payload_path, payload_hash: ev.payload_hash }
    : { seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash };
  return sha256(prev + canonical(body));
}

function writeHead(count, headHash) {
  fs.writeFileSync(headFile, JSON.stringify({
    schema: 'drwho.history_head.v1',
    count,
    head_hash: headHash,
    at: new Date().toISOString(),
  }, null, 2) + '\n', 'utf8');
}

function appendEvent(eventType, payloadFile) {
  if (!inside(ROOT, payloadFile)) {
    console.error(`refused: payload ${payloadFile} is outside the workspace`);
    process.exit(2);
  }
  const text = readText(payloadFile);
  JSON.parse(text); // 只校验形状，哈希算原始字节
  const lines = readLines();
  const seq = lines.length + 1;
  const prev = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
  const event = {
    sig: 2,
    seq,
    at: new Date().toISOString(),
    type: String(eventType),
    payload_path: rel(payloadFile),
    payload_hash: sha256(text),
  };
  event.hash = signature(prev, event);
  event.prev_hash = prev;
  fs.appendFileSync(historyFile, JSON.stringify(event) + '\n', 'utf8');
  writeHead(seq, event.hash);
  console.log(`appended seq=${seq} sig=2 type=${eventType} hash=${event.hash}`);
  return event;
}

function append() {
  if (!type || !payloadArg) {
    console.error('usage: node scripts/historian.mjs append <type> <payload.json>');
    process.exit(2);
  }
  appendEvent(type, path.resolve(payloadArg));
}

function fail() {
  if (!type) {
    console.error('usage: node scripts/historian.mjs fail <payload.json>');
    process.exit(2);
  }
  const payloadFile = path.resolve(type);
  const text = readText(payloadFile);
  JSON.parse(text);
  const seq = readLines().length + 1;
  const target = path.join(ROOT, 'failures', `F-${String(seq).padStart(4, '0')}.json`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, 'utf8');
  appendEvent('failure', target);
  console.log(`failure registered -> ${rel(target)}`);
}

/**
 * probe-dryrun: 把 200-replica 干跑工件也锚进链（D-0008）。
 * 只接受 probes/<probe_id>-dryrun.json；judge 会用链上事件的 payload_hash
 * 校验文件，并据此重算整条规则的家族假失败率。
 */
function dryrun() {
  if (!type) {
    console.error('usage: node scripts/historian.mjs dryrun <probes/P0-XXXX-dryrun.json>');
    process.exit(2);
  }
  const payloadFile = path.resolve(type);
  if (!inside(ROOT, payloadFile)) {
    console.error(`refused: payload ${payloadFile} is outside the workspace`);
    process.exit(2);
  }
  const relPath = rel(payloadFile);
  if (!/^probes\/[A-Z0-9-]+-dryrun\.json$/.test(relPath)) {
    console.error(`refused: probe-dryrun payload must be probes/<probe_id>-dryrun.json (got ${relPath})`);
    process.exit(2);
  }
  const text = readText(payloadFile);
  JSON.parse(text);
  appendEvent('probe-dryrun', payloadFile);
}

function seal() {
  const lines = readLines();
  const headHash = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
  writeHead(lines.length, headHash);
  console.log(`sealed: count=${lines.length} head=${headHash}`);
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
    if (!('payload_path' in ev)) { console.error(`line ${seq}: missing payload_path`); errors += 1; }
    if (ev.hash !== signature(prev, ev)) { console.error(`line ${seq}: hash mismatch`); errors += 1; }
    if (ev.payload_path) {
      const payloadFile = path.join(ROOT, ev.payload_path);
      if (!fs.existsSync(payloadFile)) {
        console.error(`line ${seq}: anchored payload is missing (${ev.payload_path})`);
        errors += 1;
      } else {
        const actual = sha256(readText(payloadFile));
        if (actual !== ev.payload_hash) { console.error(`line ${seq}: payload changed (${ev.payload_path})`); errors += 1; }
      }
    }
    prev = ev.hash;
  }

  // 链头锚点：防尾部截断（删掉最新事件后剩余链仍然自洽）
  if (!fs.existsSync(headFile)) {
    console.error('history/HEAD.json missing (run: node scripts/historian.mjs seal)');
    errors += 1;
  } else {
    let head = null;
    try { head = JSON.parse(readText(headFile)); } catch { console.error('history/HEAD.json invalid JSON'); errors += 1; }
    if (head) {
      if (head.count !== lines.length) { console.error(`HEAD count ${head.count} != ${lines.length} events (truncated?)`); errors += 1; }
      if (head.head_hash !== prev) { console.error('HEAD hash does not match chain head (truncated or rewritten?)'); errors += 1; }
    }
  }

  console.log(`history: ${lines.length} events, ${errors} error(s)`);
  process.exit(errors === 0 ? 0 : 1);
}

if (command === 'append') append();
else if (command === 'fail') fail();
else if (command === 'dryrun') dryrun();
else if (command === 'seal') seal();
else if (command === 'verify') verify();
else {
  console.error('usage: node scripts/historian.mjs append <type> <payload.json> | fail <payload.json> | dryrun <probes/P0-XXXX-dryrun.json> | seal | verify');
  process.exit(2);
}
