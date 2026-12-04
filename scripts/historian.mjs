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
  ROOT, sha256, canonical, rel, readText, inside, readJsonSafe, validate,
} from './lib.mjs';
import { assertWritableWorkspace, resolveCliWorkspace } from './core/workspace.mjs';
import { computeMaximin } from './rules/maximin.mjs';
import { validateJumpPortfolioForFreeze } from './rules/jump-digr.mjs';
import { validateTargetEffectBasis } from './rules/target-effect.mjs';
import { validateDivergenceAgainstDrafts } from './rules/draft-divergence.mjs';

const cliArgs = process.argv.slice(2);
const rootAt = cliArgs.indexOf('--root');
const rootArg = rootAt >= 0 ? cliArgs[rootAt + 1] : null;
if (rootAt >= 0) cliArgs.splice(rootAt, 2);
let WS;
try {
  WS = resolveCliWorkspace({ rootArg, engineRoot: ROOT });
} catch (error) {
  console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`);
  process.exit(2);
}
const [command, type, payloadArg] = cliArgs;
const historyDir = path.join(WS, 'history');
const historyFile = path.join(historyDir, 'events.jsonl');
const headFile = path.join(historyDir, 'HEAD.json');

function ensureHistoryStorage() {
  fs.mkdirSync(historyDir, { recursive: true });
  if (!fs.existsSync(historyFile)) fs.writeFileSync(historyFile, '', 'utf8');
}

function readLines() {
  if (!fs.existsSync(historyFile)) return [];
  return readText(historyFile).split(/\r?\n/).filter(Boolean);
}

function requireWriteIdentity() {
  try {
    return assertWritableWorkspace(WS);
  } catch (error) {
    console.error(`refused: ${error.code || 'workspace_write_denied'}: ${error.message}`);
    process.exit(2);
  }
}

function acquireHistoryLock() {
  const lock = path.join(historyDir, '.write.lock');
  fs.mkdirSync(historyDir, { recursive: true });
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
    fs.writeFileSync(fd, `${process.pid}\n`, 'utf8');
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      console.error(`refused: history write lock is held (${lock}); one writer at a time`);
      process.exit(2);
    }
    throw error;
  }
  return () => {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(lock); } catch { /* ignore */ }
  };
}

function signature(prev, ev) {
  const body = ev.sig === 2
    ? { seq: ev.seq, at: ev.at, type: ev.type, payload_path: ev.payload_path, payload_hash: ev.payload_hash }
    : { seq: ev.seq, at: ev.at, type: ev.type, payload_hash: ev.payload_hash };
  return sha256(prev + canonical(body));
}

function writeHead(count, headHash) {
  const identity = assertWritableWorkspace(WS);
  fs.writeFileSync(headFile, JSON.stringify({
    schema: 'drwho.history_head.v1',
    workspace_id: identity.workspace_id,
    count,
    head_hash: headHash,
    at: new Date().toISOString(),
  }, null, 2) + '\n', 'utf8');
}

const EVENT_TYPES = new Set([
  'campaign-freeze', 'probe-dryrun', 'failure', 'recon-sealed', 'prefreeze-review',
  'outcome-extracted', 'seed-payload', 'exploration-opened',
]);
// v7：通用 append 只允许"公开载荷"；冻结族只能由专用命令/内部签发（V7A-C）。
// 保留 probe-freeze-* 的公开入口，因为预注册探针锚点本来就由 CLI 写入。
const PUBLIC_APPEND_TYPES = new Set(['failure', 'seed-payload']);
const INTERNAL_ONLY_TYPES = new Set(['campaign-freeze', 'recon-sealed', 'prefreeze-review', 'outcome-extracted', 'exploration-opened']);
const isProbeFreezeType = (t) => /^probe-freeze-[A-Za-z0-9-]+$/.test(String(t));

function eventTypeAllowed(eventType, channel) {
  const t = String(eventType);
  if (isProbeFreezeType(t)) return true;
  if (INTERNAL_ONLY_TYPES.has(t)) return channel === 'internal';
  return channel === 'internal' ? EVENT_TYPES.has(t) : PUBLIC_APPEND_TYPES.has(t);
}

function appendEvent(eventType, payloadFile, options = {}) {
  requireWriteIdentity();
  ensureHistoryStorage();
  if (!EVENT_TYPES.has(String(eventType)) && !isProbeFreezeType(eventType)) {
    // 未知类型保留旧文案，ARCH-T12 依赖它。
    console.error(`refused: unknown history event type "${eventType}" (event types must be allowlisted)`);
    process.exit(2);
  }
  const channel = options.channel === 'internal' ? 'internal' : 'public';
  if (!eventTypeAllowed(eventType, channel)) {
    console.error(`refused: history event type "${eventType}" is internal-only (use freeze-campaign/outcome/dryrun); generic append may not forge ${eventType} (V7A-C)`);
    process.exit(2);
  }
  if (!inside(WS, payloadFile)) {
    console.error(`refused: payload ${payloadFile} is outside the workspace`);
    process.exit(2);
  }
  const text = readText(payloadFile);
  if (options.skipJsonCheck !== true) JSON.parse(text); // 只校验形状，哈希算原始字节（v8 的 Markdown 回执必须显式豁免）
  const release = options.skipLock ? null : acquireHistoryLock();
  try {
    const lines = readLines();
    const seq = lines.length + 1;
    const prev = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
    const event = {
      sig: 2,
      seq,
      at: new Date().toISOString(),
      type: String(eventType),
      payload_path: rel(payloadFile, WS),
      payload_hash: sha256(text),
    };
    event.hash = signature(prev, event);
    event.prev_hash = prev;
    fs.appendFileSync(historyFile, JSON.stringify(event) + '\n', 'utf8');
    writeHead(seq, event.hash);
    console.log(`appended seq=${seq} sig=2 type=${eventType} hash=${event.hash}`);
    return event;
  } finally {
    if (release) release();
  }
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
  const target = path.join(WS, 'failures', `F-${String(seq).padStart(4, '0')}.json`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, 'utf8');
  appendEvent('failure', target);
  console.log(`failure registered -> ${rel(target, WS)}`);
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
  if (!inside(WS, payloadFile)) {
    console.error(`refused: payload ${payloadFile} is outside the workspace`);
    process.exit(2);
  }
  const relPath = rel(payloadFile, WS);
  if (!/^probes\/[A-Z0-9-]+-dryrun\.json$/.test(relPath)) {
    console.error(`refused: probe-dryrun payload must be probes/<probe_id>-dryrun.json (got ${relPath})`);
    process.exit(2);
  }
  const text = readText(payloadFile);
  JSON.parse(text);
  appendEvent('probe-dryrun', payloadFile, { channel: 'internal' });
}

function seal() {
  requireWriteIdentity();
  ensureHistoryStorage();
  const lines = readLines();
  const headHash = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
  writeHead(lines.length, headHash);
  console.log(`sealed: count=${lines.length} head=${headHash}`);
}

function verify() {
  let errors = 0;
  if (!fs.existsSync(historyFile)) {
    console.error('history/events.jsonl missing');
    errors += 1;
  }
  const lines = readLines();
  let prev = 'GENESIS';
  let seq = 0;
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
      const payloadFile = path.join(WS, ev.payload_path);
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
      const workspaceFile = path.join(WS, 'history', 'WORKSPACE.json');
      if (head.workspace_id && fs.existsSync(workspaceFile)) {
        try {
          const identity = JSON.parse(readText(workspaceFile));
          if (identity.workspace_id !== head.workspace_id) { console.error('HEAD workspace_id does not match history/WORKSPACE.json'); errors += 1; }
        } catch { console.error('history/WORKSPACE.json invalid JSON'); errors += 1; }
      }
    }
  }

  console.log(`history: ${lines.length} events, ${errors} error(s)`);
  process.exit(errors === 0 ? 0 : 1);
}

/**
 * freeze-campaign <campaign_id>（v6.3）：
 * 在 Experimenter 提取任何结局计数之前，一次性锁定本轮的承诺卡、跳跃池、
 * 判别矩阵（含 operational_grouping_spec 分组字典）与全部入围假说，
 * 签发 judge/freeze-tickets/<campaign_id>.json 并写入链上 campaign-freeze 事件。
 *
 * 票据本身只记录「路径 + 字节哈希」；链上事件提供 freeze_seq / freeze_at。
 * 票据作为 payload 被 v2 事件签名锚定，之后任何改动都会使 payload_hash 失配。
 */
/**
 * open-exploration <campaign_id>（v8 exploratory_open）：
 * 不签 campaign-freeze，而是把锁前回执钉上链——这是 open 模式的「物理睁眼点」。
 * 只锚 notebook/clerk/PREFREEZE-RECEIPT.md（锁后不再改动）；绝不锚可变 clerk_manifest.json。
 */
function openExploration() {
  const campId = type;
  if (!campId) {
    console.error('usage: node scripts/historian.mjs open-exploration <campaign_id>');
    process.exit(2);
  }
  const boardPath = path.join(WS, 'team', 'board.json');
  const board = JSON.parse(readText(boardPath));
  if (board.campaign_id !== campId) {
    console.error(`refused: team/board.json campaign_id (${board.campaign_id}) != ${campId}`);
    process.exit(2);
  }
  if (board.campaign_policy !== 'philosopher-v8') {
    console.error('refused: exploration-opened is philosopher-v8 only — other policies must freeze');
    process.exit(2);
  }
  const mode = board.discovery_mode || 'locked_decision';
  if (mode !== 'exploratory_open') {
    console.error(`refused: board.discovery_mode=${mode}; locked_decision must use freeze-campaign (v8)`);
    process.exit(2);
  }
  const receiptRel = 'notebook/clerk/PREFREEZE-RECEIPT.md';
  const ackRel = 'notebook/clerk/PREFREEZE-RECEIPT.ack';
  const receiptPath = path.join(WS, receiptRel);
  const ackPath = path.join(WS, ackRel);
  if (!fs.existsSync(receiptPath)) {
    console.error(`refused: clerk_receipt_missing — ${receiptRel} must exist (run pack-workspace --emit-pre-receipt)`);
    process.exit(2);
  }
  if (!fs.existsSync(ackPath)) {
    console.error(`refused: receipt_ack_missing — the Philosopher must sign ${ackRel} before open`);
    process.exit(2);
  }
  const receiptHash = sha256(readText(receiptPath));
  if (!readText(ackPath).includes(`approved_receipt_sha256: ${receiptHash}`)) {
    console.error(`refused: receipt_ack_mismatch — ${ackRel} does not approve the current ${receiptRel}`);
    process.exit(2);
  }
  const commitmentDir = path.join(WS, 'ledger', 'commitments');
  const commitments = fs.existsSync(commitmentDir)
    ? fs.readdirSync(commitmentDir).filter((n) => n.endsWith('.json')).map((n) => readJsonSafe(path.join(commitmentDir, n)))
      .filter((d) => d && d.campaign_id === campId) : [];
  if (commitments.length !== 1) {
    console.error(`refused: open-exploration requires exactly 1 commitment for ${campId} (got ${commitments.length})`);
    process.exit(2);
  }
  const existing = readLines().map((line) => JSON.parse(line)).find((ev) => ev
    && ev.type === 'exploration-opened' && ev.payload_path === receiptRel && ev.payload_hash === receiptHash);
  if (existing) {
    console.log(`exploration already opened (idempotent): ${campId} seq=${existing.seq}`);
    return;
  }
  const late = readLines().map((line) => JSON.parse(line)).filter((ev) => ev
    && ev.type === 'exploration-opened' && ev.payload_path === receiptRel);
  if (late.length > 0) {
    console.error('refused: an exploration-opened event already anchors different receipt bytes; re-open requires a new campaign, not a re-sign');
    process.exit(2);
  }
  const releaseLock = acquireHistoryLock();
  try {
    const ev = appendEvent('exploration-opened', receiptPath, { skipLock: true, channel: 'internal', skipJsonCheck: true });
    console.log(`exploration opened: ${campId} -> anchored ${receiptRel}`);
    console.log(`  open_seq=${ev.seq} open_at=${ev.at}`);
    console.log('  note: exploratory_open never settles and its discovery report must keep confirmed=[]');
  } finally {
    releaseLock();
  }
}

function freezeCampaign() {
  const campId = type;
  if (!campId) {
    console.error('usage: node scripts/historian.mjs freeze-campaign <campaign_id>');
    process.exit(2);
  }
  const boardPath = path.join(WS, 'team', 'board.json');
  const board = JSON.parse(readText(boardPath));
  if (board.campaign_id !== campId) {
    console.error(`refused: team/board.json campaign_id (${board.campaign_id}) != ${campId}`);
    process.exit(2);
  }
  const findForCampaign = (dir, pred) => {
    const hits = [];
    if (!fs.existsSync(dir)) return hits;
    for (const e of fs.readdirSync(dir)) {
      const p = path.join(dir, e);
      if (!fs.statSync(p).isFile() || !e.endsWith('.json')) continue;
      let j = null;
      try { j = JSON.parse(readText(p)); } catch { continue; }
      if (pred(j)) hits.push({ path: rel(p, WS), abs: p, hash: sha256(readText(p)), doc: j });
    }
    return hits;
  };
  const commitments = findForCampaign(path.join(WS, 'ledger', 'commitments'), (d) => d.campaign_id === campId);
  const jumps = findForCampaign(path.join(WS, 'ledger', 'jumps'), (d) => d.campaign_id === campId);
  const matrices = findForCampaign(path.join(WS, 'hypotheses', 'matrices'), (d) => d.campaign_id === campId);
  const hyps = findForCampaign(path.join(WS, 'hypotheses'), (d) => d.campaign_id === campId && /^H-[0-9]{4}$/.test(String(d.hypothesis_id || '')));

  if (commitments.length !== 1 || jumps.length !== 1 || matrices.length !== 1 || hyps.length < 2) {
    console.error(`refused: freeze-campaign requires exactly 1 commitment (${commitments.length}), 1 jump portfolio (${jumps.length}), 1 matrix (${matrices.length}), and >=2 hypotheses (${hyps.length}) for ${campId}`);
    process.exit(2);
  }
  if (commitments[0].doc.schema_version !== 2) {
    console.error('refused: the bound commitment is not schema_version 2 — freeze-campaign is a v6.3 gate');
    process.exit(2);
  }
  const matrixDoc = matrices[0].doc;
  // v8：policy 由 board 声明（historian 不 import resolvePolicy，与 v7 路径一致）。
  const isV8Policy = board.campaign_policy === 'philosopher-v8';
  const discoveryMode = commitments[0].doc.discovery_mode || (isV8Policy ? 'locked_decision' : null);
  if (isV8Policy && discoveryMode !== 'locked_decision') {
    console.error(`refused: discovery_mode=${discoveryMode} — exploratory_open must use open-exploration, not freeze-campaign (v8)`);
    process.exit(2);
  }
  const isV64 = Number(matrixDoc.schema_version) >= 3;
  const isV7 = Number(matrixDoc.schema_version) >= 4;
  if (isV64) {
    if (!Array.isArray(matrixDoc.datasets_grouping) || matrixDoc.datasets_grouping.length === 0) {
      console.error('refused: v6.4 matrix has no datasets_grouping — per-dataset grouping must be frozen before outcome extraction (V64-05)');
      process.exit(2);
    }
    if (matrixDoc.operational_grouping_spec !== undefined && matrixDoc.operational_grouping_spec !== null) {
      console.error('refused: dual_grouping_dictionary — v6.4 matrices must use datasets_grouping only; the legacy operational_grouping_spec is not accepted by freeze-campaign (V641-DUAL-DICT)');
      process.exit(2);
    }
  } else if (!matrixDoc.operational_grouping_spec) {
    console.error('refused: the bound discrimination matrix has no operational_grouping_spec — grouping must be frozen before outcome extraction');
    process.exit(2);
  }
  const spaceRef = commitments[0].doc.space_ref;
  const jumpRef = commitments[0].doc.jump_ref;
  if (!spaceRef || !fs.existsSync(path.join(WS, 'map', 'spaces', `${spaceRef}.json`))) {
    console.error(`refused: commitment.space_ref ${spaceRef} has no map/spaces/${spaceRef}.json`);
    process.exit(2);
  }
  if (!jumpRef || jumps[0].doc.jump_id !== jumpRef) {
    console.error(`refused: commitment.jump_ref ${jumpRef} != jump portfolio id ${jumps[0].doc.jump_id}`);
    process.exit(2);
  }

  let pfBinding = null;
  let reconBinding = null;
  if (isV64) {
    const commit = commitments[0].doc;
    const pfPath = path.join(WS, 'judge', 'prefreeze-reviews', `PF-${campId}.json`);
    const pf = readJsonSafe(pfPath);
    if (!pf) {
      console.error(`refused: missing_or_failed_prefreeze_review — v6.4 freeze requires judge/prefreeze-reviews/PF-${campId}.json with verdict ready_to_freeze (V64-06)`);
      process.exit(2);
    }
    const pfSchema = readJsonSafe(path.join(ROOT, 'schemas', 'prefreeze_review.schema.json'));
    const pfErrors = [];
    if (pfSchema) validate(pfSchema, pf, rel(pfPath, WS), pfErrors);
    if (pf.campaign_id !== campId) pfErrors.push(`campaign_id ${pf.campaign_id} != ${campId}`);
    if (pf.verdict !== 'ready_to_freeze') pfErrors.push(`verdict=${pf.verdict} (need ready_to_freeze)`);
    for (const [name, state] of Object.entries(pf.checks || {})) if (state !== 'pass') pfErrors.push(`checks.${name}=${state}`);
    if (pfErrors.length) {
      console.error(`refused: missing_or_failed_prefreeze_review:\\n  - ${pfErrors.join('\\n  - ')}`);
      process.exit(2);
    }
    const reconFiles = [];
    const reconDir = path.join(WS, 'sources', 'recon');
    if (fs.existsSync(reconDir)) {
      for (const e of fs.readdirSync(reconDir)) {
        if (!/-recon\.json$/.test(e)) continue;
        const p = path.join(reconDir, e);
        const doc = readJsonSafe(p);
        if (doc && doc.campaign_id === campId) reconFiles.push({ path: p, abs: p, doc, hash: sha256(readText(p)) });
      }
    }
    if (reconFiles.length !== 1) {
      console.error(`refused: v6.4 freeze requires exactly 1 recon snapshot for ${campId} (got ${reconFiles.length})`);
      process.exit(2);
    }
    const recon = reconFiles[0];
    const hashes = {
      recon_sha256: recon.hash,
      commitment_sha256: commitments[0].hash,
      matrix_sha256: matrices[0].hash,
    };
    for (const [field, actual] of Object.entries(hashes)) {
      if (pf.checked_hashes[field] !== actual) pfErrors.push(`checked_hashes.${field} != ${actual}`);
    }
    for (const h of hyps) {
      if (!pf.checked_hashes.hypotheses_sha256 || pf.checked_hashes.hypotheses_sha256[h.doc.hypothesis_id] !== h.hash) {
        pfErrors.push(`checked_hashes.hypotheses_sha256.${h.doc.hypothesis_id} mismatch`);
      }
    }
    if (pfErrors.length) {
      console.error(`refused: missing_or_failed_prefreeze_review: checked hashes do not match current artifacts — re-run the PreFreezeAuditor:\\n  - ${pfErrors.join('\\n  - ')}`);
      process.exit(2);
    }
    // v6.4 编译锁：数据集集合、臂名、H↔DM 方向。
    const existsNow = new Set((Array.isArray(matrixDoc.regimes) ? matrixDoc.regimes : [])
      .filter((r) => r && r.reachability === 'exists_now' && typeof r.dataset_id === 'string').map((r) => r.dataset_id));
    const targeted = new Set(Array.isArray(commit.targeted_datasets) ? commit.targeted_datasets : []);
    if (targeted.size === 0) { console.error('refused: v6.4 commitment is missing targeted_datasets (V64-03)'); process.exit(2); }
    for (const ds of existsNow) if (!targeted.has(ds)) { console.error(`refused: untargeted_dataset_in_matrix ${ds} (V64-03)`); process.exit(2); }
    for (const ds of targeted) if (!existsNow.has(ds)) { console.error(`refused: targeted_dataset_not_in_matrix ${ds} (V64-03)`); process.exit(2); }
    const recs = Array.isArray(recon.doc.records) ? recon.doc.records : [];
    const byId = new Map(recs.map((r) => [r.dataset_id, r]));
    for (const reg of Array.isArray(matrixDoc.regimes) ? matrixDoc.regimes : []) {
      const rec = byId.get(reg.dataset_id);
      if (!rec) continue;
      const labels = Array.isArray(rec.arm_or_series_labels) ? rec.arm_or_series_labels : [];
      for (const arm of [reg.exposed_arm, reg.comparator_arm]) {
        if (arm && !labels.includes(arm)) { console.error(`refused: arm_label_not_in_recon "${arm}" for ${reg.dataset_id} (V64-02)`); process.exit(2); }
      }
    }
    // v6.4.1：冻结前必须验证 recon 物理先于矩阵与全部 H（V64-04）。
    const reconMtime = fs.statSync(recon.abs).mtimeMs;
    const matrixMtime = fs.statSync(matrices[0].abs).mtimeMs;
    if (!(reconMtime < matrixMtime)) {
      console.error(`refused: recon_postdates_matrix — ${rel(recon.abs, WS)} must be written before ${matrices[0].path} (V64-04)`);
      process.exit(2);
    }
    for (const h of hyps) {
      const hMtime = fs.statSync(path.join(WS, h.path)).mtimeMs;
      if (!(reconMtime < hMtime)) {
        console.error(`refused: recon_postdates_matrix — ${rel(recon.abs, WS)} must be written before ${h.path} (V64-04)`);
        process.exit(2);
      }
    }
    // v6.4.1：冻结前核对每个 recon 术语都在本数据集桶中归组/阴性/书面排除（V64-05）。
    for (const bucket of Array.isArray(matrixDoc.datasets_grouping) ? matrixDoc.datasets_grouping : []) {
      if (!bucket || typeof bucket.dataset_id !== 'string') continue;
      const rec = byId.get(bucket.dataset_id);
      if (!rec) {
        console.error(`refused: datasets_grouping dataset ${bucket.dataset_id} has no recon record (V64-05)`);
        process.exit(2);
      }
      const terms = Array.isArray(rec.adverse_event_terms_present) ? rec.adverse_event_terms_present : [];
      const accounted = new Set();
      for (const a of Array.isArray(bucket.term_assignments) ? bucket.term_assignments : []) accounted.add(String(a && a.term).toLowerCase());
      for (const t of Array.isArray(bucket.negative_control_terms) ? bucket.negative_control_terms : []) accounted.add(String(t).toLowerCase());
      for (const e of Array.isArray(bucket.excluded_with_reason) ? bucket.excluded_with_reason : []) accounted.add(String(e && e.term).toLowerCase());
      const targetOrgan = terms.length <= 40 || terms.some((t) => /gastro|respir|oropharyn/i.test(String(t && t.organ_system)));
      if (!targetOrgan) continue;
      for (const term of terms) {
        const name = String(term && term.term);
        if (!accounted.has(name.toLowerCase())) {
          console.error(`refused: unaccounted_recon_endpoint_term — ${bucket.dataset_id} recon lists "${name}" but the bucket neither assigns, controls nor excludes it (V64-05)`);
          process.exit(2);
        }
      }
    }
    for (const row of Array.isArray(matrixDoc.rows) ? matrixDoc.rows : []) {
      const h = hyps.find((x) => x.doc.hypothesis_id === row.hypothesis_id);
      if (!h) { console.error(`refused: matrix row ${row.hypothesis_id} has no frozen hypothesis`); process.exit(2); }
      const preds = new Map((Array.isArray(h.doc.matrix_predictions) ? h.doc.matrix_predictions : []).map((p) => [p.regime_id, p.expected_order]));
      for (let i = 0; i < (matrixDoc.regimes || []).length; i++) {
        const rid = matrixDoc.regimes[i].regime_id;
        if (preds.get(rid) !== (row.cell_orders || [])[i]) {
          console.error(`refused: contract_direction_conflict: ${row.hypothesis_id}/${rid} H=${preds.get(rid)} DM=${(row.cell_orders || [])[i]} (V64-01)`);
          process.exit(2);
        }
      }
    }
    // v7（PR-10A）：power mask + Maximin 正交闸门（只对 schema_version>=4 的矩阵生效）。
    if (Number(matrixDoc.schema_version) >= 4) {
    const maskPath = path.join(WS, 'judge', `power-mask-${campId}.json`);
    const mask = readJsonSafe(maskPath);
    if (!mask) {
      console.error('refused: missing_or_failed_power_mask — run compile-contract --write before freezing (v7)');
      process.exit(2);
    }
    const policyDoc = readJsonSafe(path.join(ROOT, 'policies', `${String(board.campaign_policy || '')}.json`)) || {};
    const existingFreezeTicket = fs.existsSync(path.join(WS, 'judge', 'freeze-tickets', `${campId}.json`));
    const specPath = matrixDoc.compiled_from && matrixDoc.compiled_from.spec_path
      ? path.join(WS, String(matrixDoc.compiled_from.spec_path)) : null;
    if (specPath && !inside(WS, specPath)) {
      console.error('refused: compiled_from.spec_path escapes the workspace');
      process.exit(2);
    }
    if (!existingFreezeTicket && specPath && fs.existsSync(specPath)) {
      const specDoc = readJsonSafe(specPath);
      const requireBasis = Boolean(policyDoc.params && policyDoc.params.mde
        && policyDoc.params.mde.require_target_effect_basis !== false);
      const basisErrors = [];
      for (const regime of Array.isArray(specDoc?.regimes) ? specDoc.regimes : []) {
        for (const issue of validateTargetEffectBasis({
          regime,
          requireBasis,
          maxSdMultiple: policyDoc.params?.mde?.max_target_sd_multiple ?? 2.0,
        })) basisErrors.push(`${regime.regime_id || '?'}: ${issue.code}: ${issue.message}`);
      }
      if (basisErrors.length) {
        console.error(`refused: target_effect_basis_invalid — cannot freeze a power mask with an unanchored/inflated MCID:\n  - ${basisErrors.join('\n  - ')}`);
        process.exit(2);
      }
    } else if (!existingFreezeTicket && policyDoc.params?.mde && policyDoc.params.mde.require_target_effect_basis !== false) {
      console.error('refused: target_effect_basis_unavailable — matrix has no readable compiled_from.spec_path');
      process.exit(2);
    }
    const maximinParams = (policyDoc.params && policyDoc.params.maximin) || {};
    const v7HardMaximin = !(maximinParams.advisory === true);
    const weightMap = new Map((Array.isArray(mask.regimes) ? mask.regimes : [])
      .map((r) => [r.regime_id, { w_r: r.w_r, se_prior: r.se_prior }]));
    const maximin = computeMaximin({
      matrix: matrixDoc, hypotheses: hyps.map((h) => h.doc), powerWeights: weightMap, policyParams: maximinParams,
    });
    const minDist = maximinParams.min_pair_distance ?? 0.70;
    // v8：maximin 只作 advisory 台账，不因低功率/正交不足拒签（R2：只跳过这几条 exit，MCID/DIGR 照旧执行）。
    if (v7HardMaximin) {
      if (!(maximin.min_pair_distance + 1e-9 >= minDist)) {
        console.error(`refused: maximin_orthogonality_violated — min D_power=${maximin.min_pair_distance.toFixed(3)} < ${minDist} (v7)`);
        process.exit(2);
      }
      if (!maximin.conjunctive_ok) {
        console.error('refused: maximin_separator_missing — every pair needs one powered separating cell (w>=0.80, delta>=0.70) (v7)');
        process.exit(2);
      }
      if (maximin.no_powered_cell) {
        console.error('refused: maximin_no_powered_cell — at least one regime must be power_ok for a frozen attack (v7)');
        process.exit(2);
      }
      if (maximin.strawman) {
        console.error('refused: matrix_strawman_hypothesis — all rows predict indistinguishable; no discriminative contrast (v7)');
        process.exit(2);
      }
      if (maximin.missing_se_cells > 0) {
        console.error(`refused: maximin_se_missing — ${maximin.missing_se_cells} reachable cell(s) have no power-mask SE; numeric separation would silently fall back to symbol-only (v7.0.1)`);
        process.exit(2);
      }
    }
    // v7.0.1：DIGR 的 leverage 依赖 SP 的「未 verified 高价值格」；签票后 SP 会被回写，
    // 因此必须在 freeze 前用当时的 SP 快照做一次权威复算，否则冻结后的 judge 只能盲信 JP。
    if (!existingFreezeTicket) {
    if (!jumpRef || !spaceRef) {
      console.error('refused: v7 freeze requires commitment.space_ref and commitment.jump_ref');
      process.exit(2);
    }
    const spacePath = path.join(WS, 'map', 'spaces', `${spaceRef}.json`);
    const spaceDoc = readJsonSafe(spacePath);
    if (!spaceDoc) {
      console.error(`refused: SP ${spaceRef} missing for DIGR freeze gate`);
      process.exit(2);
    }
    const jumpDoc = jumps[0].doc;
    const divPath = path.join(WS, String(jumpDoc.divergence_ref || ''));
    if (!jumpDoc.divergence_ref || !inside(WS, divPath) || !fs.existsSync(divPath)) {
      console.error(`refused: JP divergence_ref ${jumpDoc.divergence_ref || '?'} missing/outside workspace`);
      process.exit(2);
    }
    const divergenceText = readText(divPath);
    const divergence = readJsonSafe(divPath);
    const draftDir = path.join(WS, 'hypotheses', 'drafts', campId);
    const draftDocs = fs.existsSync(draftDir)
      ? fs.readdirSync(draftDir).filter((n) => /^HD-[0-9]{4}\.json$/.test(n)).sort()
        .map((n) => readJsonSafe(path.join(draftDir, n))).filter(Boolean)
      : [];
    const poolIds = draftDocs.map((d) => d.draft_id).filter(Boolean);
    const draftDivergenceErrors = validateDivergenceAgainstDrafts({
      jump: jumpDoc, divergence, drafts: draftDocs,
    });
    if (draftDivergenceErrors.length) {
      console.error(`refused: draft_divergence_invalid — divergence signs do not match HD draft predictions:\n  - ${draftDivergenceErrors.join('\n  - ')}`);
      process.exit(2);
    }
    const crackDocs = [];
    const crackDir = path.join(WS, 'map', 'cracks');
    if (fs.existsSync(crackDir)) {
      for (const n of fs.readdirSync(crackDir).filter((x) => /^CR-[0-9]{4}\.json$/.test(x))) {
        const doc = readJsonSafe(path.join(crackDir, n));
        if (doc) crackDocs.push({ doc });
      }
    }
    const jumpAudit = { ...jumpDoc, _computedDivergenceSha256: sha256(divergenceText) };
    const digr = validateJumpPortfolioForFreeze({
      jump: jumpAudit, recon: recon.doc, spaceDoc, crackDocs,
      divergence, divergenceText, poolIds,
      allowParkedWeakSignal: isV8Policy,
    });
    if (digr.errors.length) {
      console.error(`refused: jump_portfolio_digr_invalid — pre-freeze DIGR replay failed:\n  - ${digr.errors.join('\n  - ')}`);
      process.exit(2);
    }

    }
    } // close v7 power/DIGR block
    pfBinding = { path: rel(pfPath, WS), sha256: sha256(readText(pfPath)) };
    reconBinding = { path: rel(recon.abs, WS), sha256: recon.hash };
  } // close v6.4 campaign block

  // v8 locked_decision：冻结必须绑定锁前回执 + Philosopher ack。
  // 只绑 PREFREEZE-RECEIPT（锁后不改），绝不绑可变 clerk_manifest.json / FINAL-RECEIPT。
  let clerkReceiptBinding = null;
  let clerkAckBinding = null;
  if (isV8Policy && discoveryMode === 'locked_decision') {
    const receiptRel = 'notebook/clerk/PREFREEZE-RECEIPT.md';
    const ackRel = 'notebook/clerk/PREFREEZE-RECEIPT.ack';
    const receiptPath = path.join(WS, receiptRel);
    const ackPath = path.join(WS, ackRel);
    if (!fs.existsSync(receiptPath)) {
      console.error(`refused: clerk_receipt_missing — ${receiptRel} is required before a v8 locked_decision freeze (run pack-workspace --emit-pre-receipt)`);
      process.exit(2);
    }
    if (!fs.existsSync(ackPath)) {
      console.error(`refused: receipt_ack_missing — ${ackRel} is required before a v8 locked_decision freeze (Philosopher signs ${receiptRel})`);
      process.exit(2);
    }
    const receiptHash = sha256(readText(receiptPath));
    if (!readText(ackPath).includes(`approved_receipt_sha256: ${receiptHash}`)) {
      console.error(`refused: receipt_ack_mismatch — ${ackRel} does not approve the current ${receiptRel}`);
      process.exit(2);
    }
    clerkReceiptBinding = { path: receiptRel, sha256: receiptHash };
    clerkAckBinding = { path: ackRel, sha256: sha256(readText(ackPath)) };
  }

  const identity = requireWriteIdentity();
  const releaseLock = acquireHistoryLock();
  try {
    const ticketPath = path.join(WS, 'judge', 'freeze-tickets', `${campId}.json`);
    fs.mkdirSync(path.dirname(ticketPath), { recursive: true });
    const governanceFile = path.join(WS, 'campaign', 'governance.json');
    const governanceBinding = fs.existsSync(governanceFile)
      ? { path: rel(governanceFile, WS), sha256: sha256(readText(governanceFile)) } : null;
    const toolRegistry = readJsonSafe(path.join(WS, 'tools', 'registry.json')) || { entries: [] };
    const allowedTools = (Array.isArray(toolRegistry.entries) ? toolRegistry.entries : []).map((e) => ({
      tool_id: e.tool_id,
      version: e.version,
      card_sha256: e.card_sha256,
      artifact_sha256: e.artifact_sha256,
      registry_epoch: e.registry_epoch,
    }));
    const preTicket = {
      schema: 'drwho.freeze_ticket.v1',
      ticket_id: `FT-${campId}`,
      campaign_id: campId,
      workspace_id: identity.workspace_id,
      freeze_policy: isV8Policy ? 'v8.0' : (isV7 ? 'v7.0' : (isV64 ? 'v6.4.1' : 'v6.3')),
      issued_by: 'historian.mjs freeze-campaign',
      ticket_note: '票据只记录路径与字节哈希；链上 campaign-freeze 事件提供 freeze_seq / freeze_at。v6.4 票据额外绑定锁前契约盲审（PF）与全模态探路快照（recon）；v7 再绑定 power mask 与 policy 字节。',
      commitment: { path: commitments[0].path, sha256: commitments[0].hash },
      jump_portfolio: { path: jumps[0].path, sha256: jumps[0].hash },
      discrimination_matrix: { path: matrices[0].path, sha256: matrices[0].hash },
      ...(isV64 ? { prefreeze_review: pfBinding, recon_snapshot: reconBinding } : {}),
      ...(isV64 && allowedTools.length ? { allowed_tools: allowedTools } : {}),
      ...((isV7 || isV8Policy) ? {
        power_mask: { path: `judge/power-mask-${campId}.json`, sha256: sha256(readText(path.join(WS, 'judge', `power-mask-${campId}.json`))) },
        ...((fs.existsSync(path.join(ROOT, 'policies', `${String(board.campaign_policy || '')}.json`))
          || fs.existsSync(path.join(WS, 'policies', `${String(board.campaign_policy || '')}.json`)))
          ? {
            policy_sha256: sha256(readText(fs.existsSync(path.join(ROOT, 'policies', `${String(board.campaign_policy || '')}.json`))
              ? path.join(ROOT, 'policies', `${String(board.campaign_policy || '')}.json`)
              : path.join(WS, 'policies', `${String(board.campaign_policy || '')}.json`))),
          }
          : {}),
      } : {}),
      ...(isV8Policy ? {
        discovery_mode: discoveryMode,
        ...(clerkReceiptBinding ? { receipt: clerkReceiptBinding, ack: clerkAckBinding } : {}),
      } : {}),
      ...(governanceBinding ? { governance: governanceBinding } : {}),
      hypotheses: hyps.map((h) => ({ id: h.doc.hypothesis_id, path: h.path, sha256: h.hash })).sort((a, b) => a.id.localeCompare(b.id)),
    };
    const ticketText = JSON.stringify(preTicket, null, 2) + '\n';
    const existingEvent = readLines().map((line) => JSON.parse(line)).find((ev) => ev
      && ev.type === 'campaign-freeze' && ev.payload_path === rel(ticketPath, WS));
    const ticketExists = fs.existsSync(ticketPath);
    if (ticketExists) {
      const current = readText(ticketPath);
      if (current !== ticketText) {
        console.error(`refused: freeze ticket ${rel(ticketPath, WS)} already exists with different bytes; refusing to overwrite an immutable ticket`);
        process.exit(2);
      }
      if (existingEvent) {
        console.log(`campaign already frozen (idempotent): ${campId} seq=${existingEvent.seq}`);
        return;
      }
      if (!existingEvent) {
        // Ticket bytes exist but no anchoring event: append only the existing exact bytes.
        const ev = appendEvent('campaign-freeze', ticketPath, { skipLock: true, channel: 'internal' });
        console.log(`recovered missing campaign-freeze event: ${campId} seq=${ev.seq}`);
        return;
      }
    } else if (existingEvent) {
      console.error(`refused: campaign-freeze event seq ${existingEvent.seq} exists but ${rel(ticketPath, WS)} is missing; restore the ticket, do not re-sign`);
      process.exit(2);
    }
    const appendIfNotAnchored = (eventType, file) => {
      const fileText = readText(file);
      const fileHash = sha256(fileText);
      const existing = readLines().map((line) => JSON.parse(line)).find((ev) => ev
        && ev.type === eventType && ev.payload_path === rel(file, WS) && ev.payload_hash === fileHash);
      if (existing) return existing;
      return appendEvent(eventType, file, { skipLock: true, channel: 'internal' });
    };
    if (isV64) {
      appendIfNotAnchored('recon-sealed', path.join(WS, reconBinding.path));
      appendIfNotAnchored('prefreeze-review', path.join(WS, pfBinding.path));
    }
    const tmpTicket = `${ticketPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmpTicket, ticketText, 'utf8');
    fs.renameSync(tmpTicket, ticketPath);
    const ev = appendEvent('campaign-freeze', ticketPath, { skipLock: true, channel: 'internal' });
    console.log(`campaign frozen: ${campId} -> ticket=judge/freeze-tickets/${campId}.json`);
    console.log(`  freeze_seq=${ev.seq} freeze_at=${ev.at}`);
    console.log(`  bound: ${commitments[0].path}, ${jumps[0].path}, ${matrices[0].path}, ${hyps.length} hypotheses`);
  } finally {
    releaseLock();
  }
}

function outcome() {
  if (!type) { console.error('usage: node scripts/historian.mjs outcome <artifact.json>'); process.exit(2); }
  appendEvent('outcome-extracted', path.resolve(type), { channel: 'internal' });
}

if (command === 'append') append();
else if (command === 'fail') fail();
else if (command === 'dryrun') dryrun();
else if (command === 'outcome') outcome();
else if (command === 'freeze-campaign') freezeCampaign();
else if (command === 'open-exploration') openExploration();
else if (command === 'seal') seal();
else if (command === 'verify') verify();
else {
  console.error('usage: node scripts/historian.mjs append <type> <payload.json> | fail <payload.json> | dryrun <probes/P0-XXXX-dryrun.json> | outcome <artifact.json> | freeze-campaign <campaign_id> | open-exploration <campaign_id> | seal | verify [--root <workspace>]');
  process.exit(2);
}
