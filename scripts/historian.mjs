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

/**
 * freeze-campaign <campaign_id>（v6.3）：
 * 在 Experimenter 提取任何结局计数之前，一次性锁定本轮的承诺卡、跳跃池、
 * 判别矩阵（含 operational_grouping_spec 分组字典）与全部入围假说，
 * 签发 judge/freeze-tickets/<campaign_id>.json 并写入链上 campaign-freeze 事件。
 *
 * 票据本身只记录「路径 + 字节哈希」；链上事件提供 freeze_seq / freeze_at。
 * 票据作为 payload 被 v2 事件签名锚定，之后任何改动都会使 payload_hash 失配。
 */
function freezeCampaign() {
  const campId = type;
  if (!campId) {
    console.error('usage: node scripts/historian.mjs freeze-campaign <campaign_id>');
    process.exit(2);
  }
  const boardPath = path.join(ROOT, 'team', 'board.json');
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
      if (pred(j)) hits.push({ path: rel(p), hash: sha256(readText(p)), doc: j });
    }
    return hits;
  };
  const commitments = findForCampaign(path.join(ROOT, 'ledger', 'commitments'), (d) => d.campaign_id === campId);
  const jumps = findForCampaign(path.join(ROOT, 'ledger', 'jumps'), (d) => d.campaign_id === campId);
  const matrices = findForCampaign(path.join(ROOT, 'hypotheses', 'matrices'), (d) => d.campaign_id === campId);
  const hyps = findForCampaign(path.join(ROOT, 'hypotheses'), (d) => d.campaign_id === campId && /^H-[0-9]{4}$/.test(String(d.hypothesis_id || '')));

  if (commitments.length !== 1 || jumps.length !== 1 || matrices.length !== 1 || hyps.length < 2) {
    console.error(`refused: freeze-campaign requires exactly 1 commitment (${commitments.length}), 1 jump portfolio (${jumps.length}), 1 matrix (${matrices.length}), and >=2 hypotheses (${hyps.length}) for ${campId}`);
    process.exit(2);
  }
  if (commitments[0].doc.schema_version !== 2) {
    console.error('refused: the bound commitment is not schema_version 2 — freeze-campaign is a v6.3 gate');
    process.exit(2);
  }
  const matrixDoc = matrices[0].doc;
  const isV64 = Number(matrixDoc.schema_version) >= 3;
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
  if (!spaceRef || !fs.existsSync(path.join(ROOT, 'map', 'spaces', `${spaceRef}.json`))) {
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
    const pfPath = path.join(ROOT, 'judge', 'prefreeze-reviews', `PF-${campId}.json`);
    const pf = readJsonSafe(pfPath);
    if (!pf) {
      console.error(`refused: missing_or_failed_prefreeze_review — v6.4 freeze requires judge/prefreeze-reviews/PF-${campId}.json with verdict ready_to_freeze (V64-06)`);
      process.exit(2);
    }
    const pfSchema = readJsonSafe(path.join(ROOT, 'schemas', 'prefreeze_review.schema.json'));
    const pfErrors = [];
    if (pfSchema) validate(pfSchema, pf, rel(pfPath), pfErrors);
    if (pf.campaign_id !== campId) pfErrors.push(`campaign_id ${pf.campaign_id} != ${campId}`);
    if (pf.verdict !== 'ready_to_freeze') pfErrors.push(`verdict=${pf.verdict} (need ready_to_freeze)`);
    for (const [name, state] of Object.entries(pf.checks || {})) if (state !== 'pass') pfErrors.push(`checks.${name}=${state}`);
    if (pfErrors.length) {
      console.error(`refused: missing_or_failed_prefreeze_review:\\n  - ${pfErrors.join('\\n  - ')}`);
      process.exit(2);
    }
    const reconFiles = [];
    const reconDir = path.join(ROOT, 'sources', 'recon');
    if (fs.existsSync(reconDir)) {
      for (const e of fs.readdirSync(reconDir)) {
        if (!/-recon\.json$/.test(e)) continue;
        const p = path.join(reconDir, e);
        const doc = readJsonSafe(p);
        if (doc && doc.campaign_id === campId) reconFiles.push({ path: p, doc, hash: sha256(readText(p)) });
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
    const reconMtime = fs.statSync(recon.path).mtimeMs;
    const matrixMtime = fs.statSync(matrices[0].path).mtimeMs;
    if (!(reconMtime < matrixMtime)) {
      console.error(`refused: recon_postdates_matrix — ${rel(recon.path)} must be written before ${matrices[0].path} (V64-04)`);
      process.exit(2);
    }
    for (const h of hyps) {
      const hMtime = fs.statSync(path.join(ROOT, h.path)).mtimeMs;
      if (!(reconMtime < hMtime)) {
        console.error(`refused: recon_postdates_matrix — ${rel(recon.path)} must be written before ${h.path} (V64-04)`);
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
    pfBinding = { path: rel(pfPath), sha256: sha256(readText(pfPath)) };
    reconBinding = { path: rel(recon.path), sha256: recon.hash };
  }

  const ticketPath = path.join(ROOT, 'judge', 'freeze-tickets', `${campId}.json`);
  fs.mkdirSync(path.dirname(ticketPath), { recursive: true });
  const preTicket = {
    schema: 'drwho.freeze_ticket.v1',
    ticket_id: `FT-${campId}`,
    campaign_id: campId,
    freeze_policy: isV64 ? 'v6.4.1' : 'v6.3',
    issued_by: 'historian.mjs freeze-campaign',
    ticket_note: '票据只记录路径与字节哈希；链上 campaign-freeze 事件提供 freeze_seq / freeze_at。v6.4 票据额外绑定锁前契约盲审（PF）与全模态探路快照（recon）。',
    commitment: { path: commitments[0].path, sha256: commitments[0].hash },
    jump_portfolio: { path: jumps[0].path, sha256: jumps[0].hash },
    discrimination_matrix: { path: matrices[0].path, sha256: matrices[0].hash },
    ...(isV64 ? { prefreeze_review: pfBinding, recon_snapshot: reconBinding } : {}),
    hypotheses: hyps.map((h) => ({ id: h.doc.hypothesis_id, path: h.path, sha256: h.hash })).sort((a, b) => a.id.localeCompare(b.id)),
  };
  fs.writeFileSync(ticketPath, JSON.stringify(preTicket, null, 2) + '\n', 'utf8');
  const ev = appendEvent('campaign-freeze', ticketPath);
  console.log(`campaign frozen: ${campId} -> ticket=judge/freeze-tickets/${campId}.json`);
  console.log(`  freeze_seq=${ev.seq} freeze_at=${ev.at}`);
  console.log(`  bound: ${commitments[0].path}, ${jumps[0].path}, ${matrices[0].path}, ${hyps.length} hypotheses`);
}

if (command === 'append') append();
else if (command === 'fail') fail();
else if (command === 'dryrun') dryrun();
else if (command === 'freeze-campaign') freezeCampaign();
else if (command === 'seal') seal();
else if (command === 'verify') verify();
else {
  console.error('usage: node scripts/historian.mjs append <type> <payload.json> | fail <payload.json> | dryrun <probes/P0-XXXX-dryrun.json> | freeze-campaign <campaign_id> | seal | verify');
  process.exit(2);
}
