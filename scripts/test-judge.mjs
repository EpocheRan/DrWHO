#!/usr/bin/env node
/**
 * DrWHO judge negative test suite.
 *
 * 目的：证明 scripts/judge.mjs 不是「永远绿灯」。每个 case 在临时副本里
 * 注入一个具体缺陷，然后断言两件事：
 *   1. judge 的 exit code / report.status 符合预期；
 *   2. 报错**来自注入的那个缺陷**（expect 正则），而不是别的原因。
 * 第 2 点是关键：旧版本只判断 `status !== 0`，一旦工作区本来就有一处错误，
 * 所有 must-fail 会假装被抓住。
 *
 * 前置：先跑一次基线。基线不绿则直接中止——在坏工作区上测「会不会报错」
 * 没有意义。
 *
 * 三类预期：
 *   must-fail  必须红，且报错匹配 expect
 *   must-pass  必须绿
 *   leak       已知盲点：仍然通过（记为债，不影响退出码）
 * 另有 task-scope / registry 两类工程性 case。
 *
 * 用法：node scripts/test-judge.mjs
 * 产出：judge/negative-tests.json（生成物）
 * 退出码：0 = 基线绿 + 所有 must-fail 被抓住（leak 不影响）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ROOT, sha256, canonical,
} from './lib.mjs';

const CASES = [];
const add = (id, kind, name, mutate, expect) => CASES.push({ id, kind, name, mutate, expect });

/* ---------------- fixture helpers ---------------- */
function writeText(dir, relPath, text) {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}
function writeJson(dir, relPath, obj) {
  writeText(dir, relPath, JSON.stringify(obj, null, 2) + '\n');
}
const hex = (n) => 'sha256:' + String(n).repeat(64);

function registerTool(dir, id = 'TOOL-0001', over = {}) {
  const card = {
    tool_id: id, measures: '合成可观测量', level: 'C_inference', inputs: [], outputs: [],
    validity_domain: { description: '合成世界' }, known_failure_modes: ['样本量不足'],
    calibration: { known_answer_tests: 3, metamorphic: 'pass', cross_tool: 'pass' },
    calibrated_at: '2026-11-21', version: '1.0.0', ...over,
  };
  writeJson(dir, `tools/cards/${id}.json`, card);
  const regPath = path.join(dir, 'tools', 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  reg.tools = [...new Set([...(reg.tools || []), id])].sort();
  writeJson(dir, 'tools/registry.json', reg);
  return card;
}

function passport(over = {}) {
  return {
    claim_id: 'CL-0001',
    text_span: '原文逐字片段',
    locator: { url: 'https://example.org/paper', fetched_at: '2026-11-21T00:00:00Z' },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 2,
    status: 'hypothesis',
    ...over,
  };
}
function verifiedPassport(over = {}) {
  return passport({
    status: 'verified',
    tool_id: 'TOOL-0001',
    recomputed_locally: true,
    recompute: { script_hash: hex(0), result_hash: hex(1) },
    ...over,
  });
}
function hypothesis(over = {}) {
  return {
    hypothesis_id: 'H-0001',
    type: 'behavioral',
    statement: '当 X 发生时，Y 会上升。',
    agent: '某类参与者', incentive: '规避约束', friction: '交易成本',
    proxy: '订单流', horizon: '周', sign: '+',
    falsifiers: ['若 X 后 Y 不上升，则本假说为伪。'],
    falsifier_hash: sha256(canonical(['若 X 后 Y 不上升，则本假说为伪。'])),
    ...over,
  };
}
function taskCard(over = {}) {
  return {
    task_id: 'T-0100',
    type: 'experiment',
    owner_role: 'Experimenter',
    state: 'pending',
    acceptance: { kind: 'deterministic', verdict: 'pending' },
    write_scopes: ['probes/'],
    ...over,
  };
}
function probeFixture(dir, worlds, { declared = {}, designOverrides = {}, withEngine = true } = {}) {
  const probe_id = 'P0-9999';
  const noiseCount = worlds.filter((w) => w.kind === 'noise').length;
  const design = {
    probe_id, alpha: 0.05, n_mechanisms: 3, R: noiseCount || 1,
    acceptance: { fdr_noise_max: 0.075, power_min: 0.8 },
    ...designOverrides,
  };
  const design_hash = sha256(canonical(design));
  writeJson(dir, `probes/${probe_id}-design.json`, { ...design, design_hash });

  const raw = { probe_id, worlds };
  writeJson(dir, `probes/${probe_id}-raw.json`, raw);

  const engine = '// synthetic test engine\n';
  if (withEngine) writeText(dir, `probes/${probe_id}-engine.mjs`, engine);

  const discovered = (w) => w.p_values.some((p) => p < design.alpha / design.n_mechanisms);
  const noise = worlds.filter((w) => w.kind === 'noise');
  const power = worlds.filter((w) => w.kind === 'power');
  const fdr_noise = noise.filter(discovered).length / noise.length;
  const powerRate = power.filter(discovered).length / power.length;
  const result = {
    probe_id, alpha: design.alpha, R: design.R,
    fdr_noise, power: powerRate, verdict: 'pass',
    design_hash,
    script_hash: withEngine ? sha256(engine) : hex(9),
    result_hash: sha256(canonical(raw)),
    ...declared,
  };
  writeJson(dir, `probes/${probe_id}-result.json`, result);
}
const world = (kind, p, extra = {}) => ({ world_id: kind + '-' + p, kind, p_values: [p, 0.5, 0.5], ...extra });

/** 写一份自洽的 suite v2（默认全部一致），over 可覆盖单道闸门来伪造。 */
function writeSuiteV2(dir, worlds, over = {}) {
  const probe_id = 'P0-9999';
  const alpha = 0.05;
  const K = 3;
  const noise = worlds.filter((w) => w.kind === 'noise');
  const disc = (w) => w.p_values.some((p) => p < alpha / K);
  const suite = {
    schema: 'drwho.probe_suite.v2',
    suite_version: 2,
    probe_id,
    gates: {
      G3: {
        k: 61,
        m1: { noise_discoveries: noise.filter(disc).length, p_values_by_world: noise.map((w) => w.p_values), pass: true },
        m2: { noise_discoveries: noise.filter(disc).length, p_values_by_world: noise.map((w) => w.p_values), pass: true },
      },
      G5: {
        agreement: worlds.filter(disc).length / worlds.length,
        cross_discovered_by_world: worlds.map(disc),
        threshold: 0.5,
        pass: true,
      },
      G6: {
        fdr_max: 0.075,
        power_min: 0.8,
        engines: { E0: { transform: 'identity', verdict: 'pass' } },
        pass: true,
      },
      ...(over.gates || {}),
    },
  };
  writeJson(dir, `probes/${probe_id}-suite.json`, suite);
  return suite;
}

/* ---------------- D-0008: anchored dry-run fixtures ---------------- */
const DR_FAMILY = ['G1', 'G2', 'G3', 'G4', 'G5'];
const DR_ALL_PASS = () => ({ G1: true, G2: true, G3: true, G4: true, G5: true, G6: true });

/** Append a correctly signed sig=2 history event (and keep HEAD.json in sync). */
function appendSignedEvent(dir, type, relPath) {
  const eventsFile = path.join(dir, 'history/events.jsonl');
  const lines = fs.readFileSync(eventsFile, 'utf8').split(/\r?\n/).filter(Boolean);
  const seq = lines.length + 1;
  const prev = lines.length ? JSON.parse(lines[lines.length - 1]).hash : 'GENESIS';
  const text = fs.readFileSync(path.join(dir, relPath), 'utf8');
  const at = new Date(Date.UTC(2026, 10, 21, 0, seq % 60, 0)).toISOString();
  const body = { seq, at, type, payload_path: relPath, payload_hash: sha256(text) };
  const ev = { sig: 2, ...body };
  ev.hash = sha256(prev + canonical(body));
  ev.prev_hash = prev;
  fs.writeFileSync(eventsFile, lines.concat(JSON.stringify(ev)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'history/HEAD.json'), JSON.stringify({ schema: 'drwho.history_head.v1', count: seq, head_hash: ev.hash, at }, null, 2) + '\n', 'utf8');
  return ev;
}

function buildDryrunDoc(probeId, replicas, gatePassByR) {
  const per = [];
  for (let r = 0; r < replicas; r++) {
    const gatePass = gatePassByR(r);
    const familyFailing = DR_FAMILY.filter((g) => gatePass[g] === false);
    const e4 = 'fail';
    per.push({
      r, replica_seed: 1000 + r, gate_pass: gatePass, e4_verdict: e4,
      family_failing: familyFailing, whole_rule_fail: familyFailing.length > 0 || e4 === 'pass',
      noise_discoveries: 0, m1_noise_discoveries: 0, m2_noise_discoveries: 0,
      min_ks_p: 0.5, g2_min_rate: 1, g5_agreement: 1,
    });
  }
  let family = 0, e4l = 0, whole = 0;
  for (const p of per) {
    const fam = DR_FAMILY.some((g) => p.gate_pass[g] === false);
    if (fam) family++;
    if (p.e4_verdict === 'pass') e4l++;
    if (fam || p.e4_verdict === 'pass') whole++;
  }
  const threshold = 0.10;
  return {
    schema: 'drwho.probe_dryrun.v2', probe_id: probeId, design_seed: 1, replicas,
    family_gate_set: DR_FAMILY,
    per_replica: per,
    summary: {
      family_false_failure: { failures: family, rate: family / replicas, pass: family / replicas < threshold },
      e4_false_pass: { count: e4l, rate: e4l / replicas },
      whole_rule: { failures: whole, rate: whole / replicas, threshold, pass: whole / replicas < threshold },
    },
  };
}

/**
 * Anchored-dryrun probe fixture (D-0008): design.dryrun.anchor_required,
 * dryrun v2 artifact, probe-freeze-4 event and (unless anchor:false) a
 * probe-dryrun event. opts: { replicas, gatePassByR, anchor, resultPatch }.
 */
function anchoredDryrunFixture(dir, opts = {}) {
  const probeId = 'P0-9999';
  const replicas = opts.replicas || 4;
  const worlds = [world('noise', 0.5), world('noise', 0.5), world('power', 0.001), world('power', 0.001)];
  probeFixture(dir, worlds, {
    designOverrides: {
      dryrun: { anchor_required: true, event_type: 'probe-dryrun', design_seed: 1, replicas, artifact: `probes/${probeId}-dryrun.json` },
      family_budget: { whole_rule_threshold: 0.10 },
    },
  });
  const dry = buildDryrunDoc(probeId, replicas, opts.gatePassByR || (() => DR_ALL_PASS()));
  writeJson(dir, `probes/${probeId}-dryrun.json`, dry);
  const freeze = appendSignedEvent(dir, 'probe-freeze-4', `probes/${probeId}-design.json`);
  const dryrun = opts.anchor === false ? null : appendSignedEvent(dir, 'probe-dryrun', `probes/${probeId}-dryrun.json`);

  const resultPath = path.join(dir, 'probes/P0-9999-result.json');
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  result.frozen_seq = freeze.seq;
  result.frozen_hash = freeze.hash;
  result.dryrun_seq = dryrun ? dryrun.seq : freeze.seq;
  result.dryrun_hash = dryrun ? dryrun.hash : freeze.hash;
  result.family_budget = {
    whole_rule_threshold: 0.10,
    whole_rule_measured_failures: dry.summary.whole_rule.failures,
    whole_rule_measured_replicas: replicas,
    whole_rule_measured_rate: dry.summary.whole_rule.rate,
    whole_rule_pass: dry.summary.whole_rule.pass,
    measured_pass: dry.summary.whole_rule.pass,
  };
  Object.assign(result, opts.resultPatch || {});
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  return { freeze, dryrun, dry };
}

/* ---------------- cases ---------------- */
add('baseline-empty', 'must-pass', '干净工作区不得误报', null);

// —— 历史链（P0）——
add('history-payload-missing', 'must-fail', '已锚定文件被删除，链校验必须失败', (d) => {
  fs.rmSync(path.join(d, 'writing/P0-0001-settlement.json'));
}, /anchored payload is missing/);
add('history-payload-path-tampered', 'must-fail', '把 payload_path 改成不存在的路径', (d) => {
  const f = path.join(d, 'history/events.jsonl');
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
  const ev = JSON.parse(lines[0]);
  ev.payload_path = 'sources/does-not-exist.json';
  lines[0] = JSON.stringify(ev);
  fs.writeFileSync(f, lines.join('\n') + '\n', 'utf8');
}, /anchored payload is missing/);
add('history-truncated', 'must-fail', '删除尾部事件（静默撤回一次结算）', (d) => {
  const f = path.join(d, 'history/events.jsonl');
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
  fs.writeFileSync(f, lines.slice(0, lines.length - 1).join('\n') + '\n', 'utf8');
}, /HEAD/);
add('history-empty', 'must-fail', '删空事件链', (d) => {
  fs.writeFileSync(path.join(d, 'history/events.jsonl'), '', 'utf8');
}, /HEAD/);
add('history-file-deleted', 'must-fail', '删除整个事件链文件', (d) => {
  fs.rmSync(path.join(d, 'history/events.jsonl'));
}, /history\/events\.jsonl: missing/);
add('history-payload-tampered', 'must-fail', '事件登记后 payload 被篡改', (d) => {
  const f = path.join(d, 'writing/P0-0002-settlement.json');
  fs.appendFileSync(f, ' ');
}, /payload_hash does not match/);
add('history-broken-prev', 'must-fail', '事件链 prev_hash 断链', (d) => {
  const f = path.join(d, 'history/events.jsonl');
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
  const ev = JSON.parse(lines[1]);
  ev.prev_hash = 'GENESIS';
  lines[1] = JSON.stringify(ev);
  fs.writeFileSync(f, lines.join('\n') + '\n', 'utf8');
}, /prev_hash mismatch|hash mismatch/);

// —— 探针链（P0）——
add('probe-fabricated-worlds', 'must-fail', '2 个世界冒充 design.R=1000', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)], { designOverrides: { R: 1000 } });
}, /noise worlds but design\.R is 1000/);
add('probe-missing-engine', 'must-fail', '不交引擎源码，script_hash 无法校验', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)], { withEngine: false });
}, /engine\.mjs is missing/);
add('probe-class-coverage-broken', 'must-fail', '某个机制悄悄失效，池化均值掩盖不了', (d) => {
  probeFixture(d, [
    world('noise', 0.5), world('noise', 0.5),
    { world_id: 'p1', kind: 'power', class: 'power_1', p_values: [0.001, 0.5, 0.5] },
    { world_id: 'p2', kind: 'power', class: 'power_2', p_values: [0.001, 0.5, 0.5] },
    { world_id: 'p3', kind: 'power', class: 'power_3', p_values: [0.5, 0.5, 0.5] },
  ], { declared: { verdict: 'fail' }, designOverrides: { R: 1 } });
}, /mechanism 3 own-signal power/);
add('probe-filename-spoof', 'must-fail', '结果文件名借用其他 probe_id 的 design/raw', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)]);
  const src = path.join(d, 'probes/P0-9999-result.json');
  fs.copyFileSync(src, path.join(d, 'probes/FAKE-result.json'));
}, /file name must be P0-9999-result\.json/);
add('probe-frozen-not-on-chain', 'must-fail', '预注册锚点不在历史链上', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)], {
    declared: { frozen_seq: 99, frozen_hash: hex(7) },
  });
}, /frozen_seq 99 is not in history/);
add('probe-frozen-hash-mismatch', 'must-fail', '预注册锚点哈希与链上事件不符', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)], {
    declared: { frozen_seq: 1, frozen_hash: hex(8) },
  });
}, /frozen_hash does not match history event/);
add('probe-result-hash-mismatch', 'must-fail', 'result_hash 与 raw 文件不符', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)], { declared: { result_hash: hex(9) } });
}, /result_hash does not match/);
add('probe-tampered-design', 'must-fail', '结果之后改预注册设计', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)]);
  const p = path.join(d, 'probes/P0-9999-design.json');
  const design = JSON.parse(fs.readFileSync(p, 'utf8'));
  design.acceptance = { fdr_noise_max: 0.99, power_min: 0.0 };
  fs.writeFileSync(p, JSON.stringify(design, null, 2) + '\n', 'utf8');
}, /design_hash does not match/);
add('probe-pass-but-fails-gate', 'must-fail', '自报 pass 但重算闸门不达标', (d) => {
  probeFixture(d, [world('noise', 0.001), world('power', 0.001)]);
}, /verdict "pass" but recomputed/);

// —— suite v2：闸门必须可复算（D-0005）——
const suiteWorlds = [world('noise', 0.5), world('noise', 0.5), world('power', 0.001), world('power', 0.001)];
add('suite-v2-fake-g5', 'must-fail', 'G5 一致率被手改成 0.99', (d) => {
  probeFixture(d, suiteWorlds);
  writeSuiteV2(d, suiteWorlds, {
    gates: { G5: { agreement: 0.99, cross_discovered_by_world: suiteWorlds.map(() => false), threshold: 0.5, pass: true } },
  });
}, /G5 agreement declared/);
add('suite-v2-fake-g6', 'must-fail', 'G6 把 E1 的 verdict 改成 pass', (d) => {
  probeFixture(d, suiteWorlds);
  writeSuiteV2(d, suiteWorlds, {
    gates: {
      G6: {
        fdr_max: 0.075, power_min: 0.8,
        engines: {
          E0: { transform: 'identity', verdict: 'pass' },
          E1: { transform: 'always_false', verdict: 'pass' },
        },
        pass: true,
      },
    },
  });
}, /G6\.engines\.E1 declares pass but recomputes fail/);
add('suite-v2-fake-g3', 'must-fail', 'G3 噪声发现数被手改成 0', (d) => {
  probeFixture(d, suiteWorlds);
  const fakeM1 = { noise_discoveries: 0, p_values_by_world: [[0.001, 0.5, 0.5], [0.5, 0.5, 0.5]], pass: true };
  writeSuiteV2(d, suiteWorlds, {
    gates: { G3: { k: 61, m1: fakeM1, m2: { ...fakeM1 } } },
  });
}, /G3\.m1 declares 0 noise discoveries but recomputes 1/);
add('suite-required-missing', 'must-fail', 'design 要求 suite 但没交', (d) => {
  probeFixture(d, [world('noise', 0.5), world('power', 0.001)], { designOverrides: { suite_required: true } });
}, /suite_required.*is missing/);

// —— D-0008: 锚定 dryrun、整条规则口径与 verdict 一致性 ——
add('dryrun-tampered-rate', 'must-fail', 'dryrun 被事后篡改（文件字节不再与链上 probe-dryrun 锚点一致）', (d) => {
  anchoredDryrunFixture(d);
  const p = path.join(d, 'probes/P0-9999-dryrun.json');
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  doc.summary.whole_rule.rate = 0.05;   // forged smaller rate; file bytes no longer match the anchored payload_hash
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n', 'utf8');
}, /probe-dryrun/);
add('dryrun-verdict-contradiction', 'must-fail', '干跑整条规则失败率 >=10% 但 result.verdict 仍写 pass', (d) => {
  anchoredDryrunFixture(d, {
    gatePassByR: (r) => (r === 0 ? { ...DR_ALL_PASS(), G1: false } : DR_ALL_PASS()),
    resultPatch: { verdict: 'pass' },
  });
}, /measured_pass|contradicts/);
add('dryrun-not-anchored', 'must-fail', '新探针的 dryrun 未入链', (d) => {
  anchoredDryrunFixture(d, { anchor: false });
}, /anchored by exactly one probe-dryrun|probe-dryrun/);

// —— 写作用域 / 任务板（P0）——
add('scope-traversal', 'must-fail', 'write_scopes 用 .. 穿越到别的角色目录', (d) => {
  writeJson(d, 'team/tasks/T-0100.json', taskCard({ write_scopes: ['probes/../ledger/'] }));
}, /contains a "\.\." segment/);
add('scope-empty', 'must-fail', 'write_scopes 空数组', (d) => {
  writeJson(d, 'team/tasks/T-0100.json', taskCard({ write_scopes: [] }));
}, /non-empty array/);
add('scope-cross-role', 'must-fail', '写作用域越出角色目录', (d) => {
  writeJson(d, 'team/tasks/T-0100.json', taskCard({ write_scopes: ['ledger/commitments/'] }));
}, /is outside role/);
add('task-done-without-pass', 'must-fail', '任务 done 但验收不是 pass', (d) => {
  writeJson(d, 'team/tasks/T-0100.json', taskCard({
    state: 'done', acceptance: { kind: 'deterministic', verdict: 'fail' },
  }));
}, /acceptance\.verdict is not "pass"/);
add('task-input-hash-mismatch', 'must-fail', '输入工件哈希与内容不符', (d) => {
  const p = path.join(d, 'team/tasks/T-0004.json');
  const c = JSON.parse(fs.readFileSync(p, 'utf8'));
  c.input_artifacts[0].hash = hex(4);
  fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8');
}, /input artifact .* hash does not match/);
add('task-output-missing', 'must-fail', 'done 任务的产出文件不存在', (d) => {
  const p = path.join(d, 'team/tasks/T-0001.json');
  const c = JSON.parse(fs.readFileSync(p, 'utf8'));
  c.output_artifacts = [...c.output_artifacts, 'probes/nonexistent-output.json'];
  fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8');
}, /output artifact .* does not exist/);
add('board-goal-null', 'must-fail', '任务板没有绑定 goal', (d) => {
  const p = path.join(d, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  b.goal_id = null;
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
}, /goal_id must not be null/);
add('board-ghost-task', 'must-fail', '任务板里的任务没有卡片', (d) => {
  const p = path.join(d, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  b.tasks = [...b.tasks, 'T-9999'];
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
}, /has no card/);

// —— 契约（P1）——
add('hypothesis-falsifier-tampered', 'must-fail', '证伪条件事后被改（HARKing）', (d) => {
  writeJson(d, 'hypotheses/H-0001.json', hypothesis({ falsifier_hash: sha256(canonical(['另一组证伪条件'])) }));
}, /falsifier_hash does not match/);
add('hypothesis-missing-core-fields', 'must-fail', '假说缺少机制字段', (d) => {
  const h = hypothesis();
  delete h.agent;
  writeJson(d, 'hypotheses/H-0001.json', h);
}, /missing required "agent"/);
add('evidence-secondary-verified', 'must-fail', '二手来源被标成 verified 证据', (d) => {
  registerTool(d);
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ source_type: 'secondary' }));
}, /must come from a primary source/);
add('evidence-low-reliability', 'must-fail', 'C 级可靠性被标成 verified', (d) => {
  registerTool(d);
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ reliability: 'C' }));
}, /requires reliability A or B/);
add('evidence-tool-unregistered', 'must-fail', '未登记工具产出证据', (d) => {
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ tool_id: 'TOOL-9999' }));
}, /is not registered/);
add('evidence-source-missing', 'must-fail', '护照指向不存在的 source', (d) => {
  registerTool(d);
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ source_id: 'src-9999' }));
}, /has no sources/);
add('evidence-contradiction-not-cracked', 'must-fail', '矛盾引用的裂缝不存在（不许取平均）', (d) => {
  registerTool(d);
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ contradictions: ['CR-9999'] }));
}, /contradictions must be recorded as cracks/);
add('inference-derived-hash-tampered', 'must-fail', '推导链哈希与前提不符', (d) => {
  writeJson(d, 'inferences/IN-0001.json', {
    inference_id: 'IN-0001',
    premises: ['A', 'A→B'],
    conclusion: 'B',
    derivation_hash: hex(5),
    status: 'verified',
  });
}, /derivation_hash does not match/);
add('kill-invalid-verdict', 'must-fail', '红队卡 verdict 非法', (d) => {
  writeJson(d, 'kills/K-0100.json', { kill_id: 'K-0100', target: 'X', verdict: 'maybe', findings: [] });
}, /verdict must be kill\/survive/);

// —— leak：已知盲点（记为债）——
add('leak-fake-recompute-hash', 'leak', '重算哈希只校验格式，不对应真实工件', (d) => {
  registerTool(d);
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport());
});
add('leak-fabricated-span', 'leak', '逐字片段不校验是否真的出自 sources/', (d) => {
  registerTool(d);
  writeJson(d, 'sources/src-0001.json', {
    url: 'https://example.org/p', fetched_at: '2026-11-21', source_status: 'fetched', text: '原文只有这一句。',
  });
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ source_id: 'src-0001', text_span: '原文里根本没有这句话。' }));
});
add('leak-absolute-path', 'leak', '工件里的本机绝对路径不检查', (d) => {
  writeJson(d, 'team/tasks/T-0100.json', taskCard({ summary: '结论来自 D:\\DrWHO\\data\\x.csv' }));
});
add('leak-credibility-semantics', 'leak', 'Admiralty 分级只校验取值域不校验语义', (d) => {
  registerTool(d);
  writeJson(d, 'evidence/CL-0001.json', verifiedPassport({ reliability: 'A', credibility: 6 }));
});

// —— 工程性 case：--task 不得覆写全局报告；registry 不得路径穿越 ——
add('task-scope-isolation', 'task-scope', '--task 不得覆写全局 judge/report.json', (d) => {
  const p = path.join(d, 'team/tasks/T-0002.json');
  const c = JSON.parse(fs.readFileSync(p, 'utf8'));
  c.write_scopes = ['ledger/'];
  fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8');
});
add('registry-traversal', 'registry', 'registry.mjs 拒绝 ../ 的 tool_id', (d) => {
  const card = {
    tool_id: '../../escaped-tool', measures: 'x', level: 'C_inference', inputs: [], outputs: [],
    validity_domain: { description: 'x' }, known_failure_modes: ['x'],
    calibration: { known_answer_tests: 1, metamorphic: 'pass', cross_tool: 'pass' },
    calibrated_at: '2026-11-21', version: '1.0.0',
  };
  writeJson(d, 'tmp-card.json', card);
});

/* ---------------- D-0001 / D-0010 fixtures ---------------- */
function runNode(dir, script, args) {
  return spawnSync(process.execPath, [path.join(dir, 'scripts', script), ...args], { cwd: dir, stdio: 'ignore', timeout: 60000 });
}
function readEvents(dir) {
  return fs.readFileSync(path.join(dir, 'history/events.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}
const SOURCE_SPAN = 'Nicotine patch group: nausea 10/179; placebo 7/143.';

/** 清空副本里的其它证据护照，避免夹具与真实 campaign 证据交叉依赖。 */
function isolateEvidence(dir) {
  const evDir = path.join(dir, 'evidence');
  if (!fs.existsSync(evDir)) return;
  for (const f of fs.readdirSync(evDir)) {
    if (/^CL-[0-9]{4}\.json$/.test(f)) fs.rmSync(path.join(evDir, f));
  }
}

function verifiedEvidence(dir, over = {}) {
  isolateEvidence(dir);
  registerTool(dir);
  writeJson(dir, 'sources/src-0001.json', {
    url: 'https://example.org/pmc', pmid: '12345678', fetched_at: '2026-11-22T00:00:00Z',
    source_status: 'fetched', text: SOURCE_SPAN,
  });
  writeText(dir, 'evidence/verify-CL-0001.mjs', '// deterministic recompute\n');
  writeText(dir, 'evidence/CL-0001-result.json', '{"rr":1.14}\n');
  const scriptHash = sha256(fs.readFileSync(path.join(dir, 'evidence/verify-CL-0001.mjs'), 'utf8'));
  const resultHash = sha256(fs.readFileSync(path.join(dir, 'evidence/CL-0001-result.json'), 'utf8'));
  const doc = {
    claim_id: 'CL-0001', source_id: 'src-0001',
    text_span: 'Nicotine patch group: nausea 10/179',
    locator: { url: 'https://example.org/pmc', fetched_at: '2026-11-22T00:00:00Z' },
    source_type: 'primary_text', reliability: 'B', credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/verify-CL-0001.mjs', script_hash: scriptHash,
      result_path: 'evidence/CL-0001-result.json', result_hash: resultHash,
    },
    status: 'verified', tool_id: 'TOOL-0001',
    ...over,
  };
  for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
  writeJson(dir, 'evidence/CL-0001.json', doc);
}

function buildAnchoredProbe(dir, { corruptGatePass = false, wrongEngineSha = false, suiteRequired = false, suiteK = 3 } = {}) {
  const probeId = 'P1-9999';
  const engineText = '// fixture engine\n';
  writeText(dir, `probes/${probeId}-engine.mjs`, engineText);
  const engineHash = sha256(engineText);
  const design = {
    probe_id: probeId, alpha: 0.05, n_mechanisms: 3, R: 1,
    gates: {
      G1: { k_G1: 3 }, G2: { threshold: 0.8 }, G3: { k: 3 },
      G4: { p_threshold: 0.002 }, G5: { threshold: 0.95 }, G6: { fdr_max: 0.05, power_min: 0.8 },
    },
    acceptance: { fdr_noise_max: 0.075, power_min: 0.8 },
    family_budget: { whole_rule_threshold: 0.10 },
    dryrun: { anchor_required: true },
    engine_sha256: wrongEngineSha ? hex(9) : engineHash,
    ...(suiteRequired ? { suite_required: true } : {}),
  };
  const designHash = sha256(canonical(design));
  writeJson(dir, `probes/${probeId}-design.json`, { ...design, design_hash: designHash });
  runNode(dir, 'historian.mjs', ['append', 'probe-freeze-4x', `probes/${probeId}-design.json`]);
  const freeze = readEvents(dir).slice(-1)[0];

  const per = {
    r: 0,
    gate_pass: { G1: true, G2: true, G3: true, G4: true, G5: true, G6: true },
    e4_verdict: 'fail', family_failing: [], whole_rule_fail: false,
    noise_discoveries: corruptGatePass ? 5 : 0,
    m1_noise_discoveries: 0, m2_noise_discoveries: 0,
    min_ks_p: 0.5, g2_min_rate: 0.9, g5_agreement: 0.99,
  };
  writeJson(dir, `probes/${probeId}-dryrun.json`, {
    probe_id: probeId, replicas: 1, per_replica: [per],
    summary: {
      family_false_failure: { failures: 0, rate: 0, pass: true },
      e4_false_pass: { count: 0, rate: 0 },
      whole_rule: { failures: 0, rate: 0, threshold: 0.1, pass: true },
    },
  });
  runNode(dir, 'historian.mjs', ['dryrun', `probes/${probeId}-dryrun.json`]);
  const dryEv = readEvents(dir).slice(-1)[0];

  const raw = {
    probe_id: probeId,
    worlds: [
      { world_id: 'n0', kind: 'noise', p_values: [0.5, 0.5, 0.5], discovered: false },
      { world_id: 'p0', kind: 'power', class: 'power_1', p_values: [0.001, 0.5, 0.5], discovered: true },
    ],
  };
  writeJson(dir, `probes/${probeId}-raw.json`, raw);
  writeJson(dir, `probes/${probeId}-result.json`, {
    probe_id: probeId, alpha: 0.05, R: 1, fdr_noise: 0, power: 1, verdict: 'pass',
    design_hash: designHash, script_hash: engineHash, result_hash: sha256(canonical(raw)),
    frozen_seq: freeze.seq, frozen_hash: freeze.hash,
    dryrun_seq: dryEv.seq, dryrun_hash: dryEv.hash,
    family_budget: {
      whole_rule_measured_rate: 0, whole_rule_measured_failures: 0,
      whole_rule_pass: true, measured_pass: true, whole_rule_measured_replicas: 1,
    },
  });
  if (suiteRequired) {
    writeJson(dir, `probes/${probeId}-suite.json`, {
      schema: 'drwho.probe_suite.v2', suite_version: 2, probe_id: probeId,
      gates: {
        G3: {
          k: suiteK,
          m1: { noise_discoveries: 0, p_values_by_world: [[0.5, 0.5, 0.5]], pass: true },
          m2: { noise_discoveries: 0, p_values_by_world: [[0.5, 0.5, 0.5]], pass: true },
        },
      },
    });
  }
}

add('evidence-valid-passport', 'must-pass', '合法 verified 护照（原文子串 + 重算工件哈希）', (d) => {
  verifiedEvidence(d);
});
add('evidence-span-not-substring', 'must-fail', 'text_span 不是 sources 原文的逐字子串', (d) => {
  verifiedEvidence(d, { text_span: '这句话不在原文里' });
}, /not a verbatim substring/);
add('evidence-verified-no-source-id', 'must-fail', 'verified 护照没有 source_id', (d) => {
  verifiedEvidence(d, { source_id: undefined });
}, /must name source_id/);
add('evidence-recompute-script-missing', 'must-fail', '重算脚本文件不存在', (d) => {
  verifiedEvidence(d);
  const doc = JSON.parse(fs.readFileSync(path.join(d, 'evidence/CL-0001.json'), 'utf8'));
  doc.recompute.script_path = 'evidence/does-not-exist.mjs';
  writeJson(d, 'evidence/CL-0001.json', doc);
}, /script_path .* is missing/);
add('evidence-recompute-hash-mismatch', 'must-fail', '重算脚本哈希与文件不符', (d) => {
  verifiedEvidence(d);
  const doc = JSON.parse(fs.readFileSync(path.join(d, 'evidence/CL-0001.json'), 'utf8'));
  doc.recompute.script_hash = hex(9);
  writeJson(d, 'evidence/CL-0001.json', doc);
}, /script_hash does not match/);
add('evidence-absolute-path', 'must-fail', '证据里出现本机绝对路径', (d) => {
  verifiedEvidence(d, { locator: { url: 'D:\\data\\paper.pdf', fetched_at: '2026-11-22T00:00:00Z' } });
}, /local absolute path/);
add('evidence-admiralty-inconsistent', 'must-fail', 'source_type 与 Admiralty 分级不一致', (d) => {
  verifiedEvidence(d, { source_type: 'secondary', reliability: 'B' });
}, /inconsistent with reliability/);
add('source-fetched-without-text', 'must-fail', '抓取成功的来源没有正文', (d) => {
  verifiedEvidence(d);
  const src = JSON.parse(fs.readFileSync(path.join(d, 'sources/src-0001.json'), 'utf8'));
  delete src.text;
  writeJson(d, 'sources/src-0001.json', src);
}, /must carry non-empty text/);
add('dryrun-gatepass-contradicts-diagnostics', 'must-fail', 'gate_pass 自报通过但诊断数值不达标', (d) => {
  buildAnchoredProbe(d, { corruptGatePass: true });
}, /gate_pass\.G1=true contradicts its own diagnostics/);
add('engine-sha-not-bound', 'must-fail', 'design.engine_sha256 与引擎字节不符', (d) => {
  buildAnchoredProbe(d, { wrongEngineSha: true });
}, /engine_sha256 does not match/);
add('suite-threshold-not-bound', 'must-fail', 'suite 阈值无法回绑 design', (d) => {
  buildAnchoredProbe(d, { suiteRequired: true, suiteK: 999 });
}, /suite G3\.k 999 != design\.gates\.G3\.k 3/);

/* ---------------- C-0006 防漏检机制 fixtures ---------------- */
function campaignId(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'team/board.json'), 'utf8')).campaign_id;
}
function scoutPathFor(dir) {
  return `sources/scout/${campaignId(dir)}-scout.json`;
}

function scoutLedger(dir, over = {}) {
  return {
    schema: 'drwho.scout_ledger.v1',
    campaign_id: campaignId(dir),
    created_at: '2026-11-22T18:00:00+08:00',
    libraries: [
      { id: 'clinicaltrials.gov', api: 'https://clinicaltrials.gov/api/v2', queries: ['nicotine patch nausea'], n_hits: 12 },
      { id: 'europepmc', api: 'https://www.ebi.ac.uk/europepmc/webservices/rest', queries: ['nicotine patch adverse events'], n_hits: 40 },
    ],
    exposure_synonyms: ['nicotine patch', 'nicotine gum', 'lozenge', 'sublingual', 'pouch', 'snus', 'NRT'],
    outcome_terms: ['nausea', 'dyspepsia', 'abdominal pain'],
    snowballing: [{ from_source: 'sources/src-0008.json', extracted_primary_refs: [{ pmid: '12345678' }] }],
    ...over,
  };
}
function setRequiresScout(dir) {
  const p = path.join(dir, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  b.requires_scout = true;
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
}

/** 自造一条 verified 护照（带 2×2 与 RR CI），不依赖主仓库历史工件。 */
function evidenceWithCounts(dir, { claimId = 'CL-0001', a, b, c, d, rrCi, sparseFlag }) {
  isolateEvidence(dir);
  registerTool(dir);
  const span = `synthetic table a=${a} b=${b} c=${c} d=${d}`;
  writeJson(dir, 'sources/src-0001.json', {
    url: 'https://example.org/t', pmid: '99999999', fetched_at: '2026-11-22T00:00:00Z',
    source_status: 'fetched', text: span,
  });
  writeText(dir, `evidence/verify-${claimId}.mjs`, '// deterministic recompute\n');
  writeJson(dir, `evidence/${claimId}-result.json`, {
    input: { studies: [{ a, b, c, d, study: 'synthetic' }] },
    results: { studies: [{ rr: { estimate: (rrCi[0] + rrCi[1]) / 2, ci95: rrCi, flags: [] } }] },
  });
  const scriptPath = `evidence/verify-${claimId}.mjs`;
  const resultPath = `evidence/${claimId}-result.json`;
  const doc = {
    claim_id: claimId, source_id: 'src-0001', text_span: 'synthetic table',
    locator: { url: 'https://example.org/t', fetched_at: '2026-11-22T00:00:00Z' },
    source_type: 'primary_text', reliability: 'B', credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: scriptPath, script_hash: sha256(fs.readFileSync(path.join(dir, scriptPath), 'utf8')),
      result_path: resultPath, result_hash: sha256(fs.readFileSync(path.join(dir, resultPath), 'utf8')),
    },
    status: 'verified', tool_id: 'TOOL-0001',
  };
  if (sparseFlag !== undefined) doc.sparse_underpowered = sparseFlag;
  writeJson(dir, `evidence/${claimId}.json`, doc);
}

add('sparse-flag-missing', 'must-fail', '稀疏护照未标 sparse_underpowered', (d) => {
  evidenceWithCounts(d, { claimId: 'CL-0001', a: 3, b: 4, c: 1, d: 6, rrCi: [0.4, 22.3] });
}, /sparse_underpowered must be true/);
add('sparse-flag-wrong', 'must-fail', '非稀疏护照被误标 sparse_underpowered', (d) => {
  evidenceWithCounts(d, { claimId: 'CL-0002', a: 33, b: 25, c: 26, d: 33, rrCi: [0.9, 1.86], sparseFlag: true });
}, /sparse_underpowered must be false/);
add('scout-ledger-missing', 'must-fail', '启用 requires_scout 却没有检索账本', (d) => {
  setRequiresScout(d);
  fs.rmSync(path.join(d, 'sources/scout'), { recursive: true, force: true });
}, /missing scout coverage ledger/);
add('scout-single-library', 'must-fail', '检索账本只有 1 个一级库（缺 ClinicalTrials.gov）', (d) => {
  setRequiresScout(d);
  writeJson(d, scoutPathFor(d), scoutLedger(d, {
    libraries: [{ id: 'europepmc', queries: ['nicotine patch'], n_hits: 5 }],
  }));
}, /at least 2 independent primary libraries|must include clinicaltrials\.gov/);
add('scout-missing-synonym', 'must-fail', '暴露同义词谱系缺 snus', (d) => {
  setRequiresScout(d);
  writeJson(d, scoutPathFor(d), scoutLedger(d, {
    exposure_synonyms: ['nicotine patch', 'nicotine gum', 'lozenge', 'sublingual', 'pouch'],
  }));
}, /must include "snus"/);
add('scout-no-snowball', 'must-fail', '抓到综述却没有 Snowballing 记录', (d) => {
  setRequiresScout(d);
  writeJson(d, scoutPathFor(d), scoutLedger(d, { snowballing: [] }));
}, /snowballing record is required/);
add('kill-v3-no-omission', 'must-fail', 'schema v3 红队卡缺 omission 检查', (d) => {
  writeJson(d, 'kills/K-0099.json', {
    schema_version: 3, kill_id: 'K-0099', target: 'X', verdict: 'survive', findings: [],
    checks: { artifact: {}, placebo: {}, icm: {}, direction: {} },
  });
}, /requires checks\.omission/);

/* ---------------- runner ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-negative-'));
let copyNo = 0;

/** 在副本里补种最小夹具，使负向测试不依赖主仓库的 campaign 历史工件。 */
function ensureTask(dir, id, over = {}) {
  const p = path.join(dir, 'team', 'tasks', `${id}.json`);
  if (fs.existsSync(p)) return;
  const card = {
    schema: 'drwho.task_card.v1', task_id: id, type: 'experiment', owner_role: 'Experimenter', state: 'pending',
    input_artifacts: [], output_artifacts: [],
    acceptance: { kind: 'deterministic', verdict: 'pending' },
    blocked_by: [], write_scopes: ['probes/'], rejections: [],
    ...over,
  };
  writeJson(dir, path.join('team', 'tasks', `${id}.json`), card);
  const bp = path.join(dir, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(bp, 'utf8'));
  if (!Array.isArray(b.tasks)) b.tasks = [];
  if (!b.tasks.includes(id)) b.tasks.push(id);
  fs.writeFileSync(bp, JSON.stringify(b, null, 2) + '\n', 'utf8');
}

function seedFixtures(dir) {
  const evFile = path.join(dir, 'history/events.jsonl');
  const lines = fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  if (lines.length < 2) {
    writeJson(dir, 'writing/P0-0001-settlement.json', { seed: 'payload-1' });
    writeJson(dir, 'writing/P0-0002-settlement.json', { seed: 'payload-2' });
    runNode(dir, 'historian.mjs', ['append', 'seed-payload', 'writing/P0-0001-settlement.json']);
    runNode(dir, 'historian.mjs', ['append', 'seed-payload', 'writing/P0-0002-settlement.json']);
  }
  const judgeHash = sha256(fs.readFileSync(path.join(dir, 'scripts/judge.mjs'), 'utf8'));
  ensureTask(dir, 'T-0001', { state: 'done', acceptance: { kind: 'deterministic', verdict: 'pass' }, output_artifacts: [] });
  ensureTask(dir, 'T-0002', {});
  ensureTask(dir, 'T-0004', { input_artifacts: [{ path: 'scripts/judge.mjs', hash: judgeHash }] });
}

function fresh() {
  const dir = path.join(tmp, 'ws-' + (++copyNo));
  fs.cpSync(ROOT, dir, {
    recursive: true,
    filter: (src) => {
      const relPath = path.relative(ROOT, src);
      if (relPath.startsWith('.git')) return false;
      if (relPath.split(path.sep).includes('node_modules')) return false;
      // 大体积侦察原始输出与工具缓存不参与判卷，复制时跳过以保持负向测试速度。
      if (relPath.split(path.sep)[0] === 'sources' && relPath.split(path.sep)[1] === 'raw') return false;
      if (relPath.split(path.sep)[0] === 'sources' && relPath.split(path.sep)[1] === 'scout') {
        const second = relPath.split(path.sep)[2];
        if (second && !/-scout\.json$/.test(second)) return false;
      }
      if (relPath.split(path.sep)[0] === 'tools' && relPath.split(path.sep)[1] === 'sandbox' && relPath.split(path.sep)[2] === 'cache') return false;
      const base = path.basename(relPath);
      if (/^report(\..+)?\.json$/.test(base) && relPath.split(path.sep)[0] === 'judge') return false;
      if (base === 'negative-tests.json') return false;
      return true;
    },
  });
  seedFixtures(dir);
  return dir;
}

function runJudge(dir, args = []) {
  const proc = spawnSync(process.execPath, [path.join(dir, 'scripts/judge.mjs'), ...args], {
    cwd: dir, stdio: 'ignore', timeout: 120000,
  });
  const reportFor = args.includes('--task') ? `report.${args[args.indexOf('--task') + 1]}.json` : 'report.json';
  let report = null;
  try { report = JSON.parse(fs.readFileSync(path.join(dir, 'judge', reportFor), 'utf8')); } catch { /* none */ }
  return { exit: proc.status, report };
}

function cleanup() { fs.rmSync(tmp, { recursive: true, force: true }); }

// 1) 基线：工作区必须先绿，否则后面的断言没有意义
const baseline = runJudge(fresh());
if (!baseline.report || baseline.report.status !== 'pass') {
  console.error('ABORT: the workspace itself is not clean, so negative tests cannot be trusted.');
  for (const e of baseline.report?.errors || ['(no report produced)']) console.error('  ' + e);
  cleanup();
  process.exit(1);
}

const results = [];
for (const item of CASES) {
  const dir = fresh();
  let mutateError = null;
  try { item.mutate?.(dir); } catch (e) { mutateError = String(e?.stack || e); }

  let result;
  let detail = '';

  if (item.kind === 'task-scope') {
    const r = runJudge(dir, ['--task', 'T-0001']);
    const globalExists = fs.existsSync(path.join(dir, 'judge', 'report.json'));
    result = (r.exit === 0 && r.report?.status === 'pass' && !globalExists) ? 'ok' : 'FAILED';
    detail = `exit=${r.exit} taskReport=${r.report?.status} globalWritten=${globalExists}`;
  } else if (item.kind === 'registry') {
    const proc = spawnSync(process.execPath, [path.join(dir, 'scripts/registry.mjs'), 'register', path.join(dir, 'tmp-card.json')], {
      cwd: dir, stdio: 'ignore', timeout: 60000,
    });
    const escaped = fs.existsSync(path.join(dir, 'escaped-tool.json'));
    result = (proc.status !== 0 && !escaped) ? 'ok' : 'FAILED';
    detail = `exit=${proc.status} escapedFile=${escaped}`;
  } else if (mutateError) {
    result = 'fixture-error';
    detail = mutateError;
  } else {
    const r = runJudge(dir);
    const status = r.report?.status ?? null;
    const all = (r.report?.errors || []).join('\n');
    if (item.kind === 'must-pass') {
      result = status === 'pass' ? 'pass' : 'FALSE-ALARM';
      detail = status === 'pass' ? '' : (r.report?.errors || []).slice(0, 2).join(' | ');
    } else if (item.kind === 'must-fail') {
      const expected = item.expect ? new RegExp(item.expect) : null;
      if (r.exit === 0 || status !== 'fail') { result = 'MISSED'; detail = 'judge stayed green'; }
      else if (expected && !expected.test(all)) { result = 'WRONG-REASON'; detail = `no /${item.expect}/ in errors`; }
      else result = 'caught';
    } else { // leak
      result = status === 'pass' ? 'leak' : 'gap-closed';
      detail = status === 'pass' ? '' : 'now caught by judge';
    }
  }

  results.push({ id: item.id, kind: item.kind, name: item.name, result, detail });
}

const summary = {
  total: results.length,
  must_fail: results.filter((r) => r.kind === 'must-fail').length,
  caught: results.filter((r) => r.result === 'caught').length,
  missed: results.filter((r) => r.result === 'MISSED' || r.result === 'WRONG-REASON').length,
  wrong_reason: results.filter((r) => r.result === 'WRONG-REASON').length,
  leaks: results.filter((r) => r.kind === 'leak' && r.result === 'leak').length,
  gap_closed: results.filter((r) => r.result === 'gap-closed').length,
  baseline: baseline.report.status === 'pass',
  fixture_errors: results.filter((r) => r.result === 'fixture-error').length,
  engineering: results.filter((r) => r.kind === 'task-scope' || r.kind === 'registry'),
};

fs.mkdirSync(path.join(ROOT, 'judge'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'judge', 'negative-tests.json'), JSON.stringify({
  schema: 'drwho.judge_negative_tests.v1',
  at: new Date().toISOString(),
  judge: 'scripts/judge.mjs',
  summary: {
    total: summary.total, must_fail: summary.must_fail, caught: summary.caught,
    missed: summary.missed, wrong_reason: summary.wrong_reason,
    leaks: summary.leaks, gap_closed: summary.gap_closed,
    baseline: summary.baseline, fixture_errors: summary.fixture_errors,
  },
  results,
}, null, 2) + '\n', 'utf8');
cleanup();

/* ---------------- human output ---------------- */
const pad = (s, n) => String(s).padEnd(n);
console.log(pad('CASE', 30) + pad('EXPECT', 11) + pad('RESULT', 15) + 'DETAIL');
for (const r of results) {
  const good = r.result === 'caught' || r.result === 'pass' || r.result === 'gap-closed' || r.result === 'ok' || r.result === 'leak';
  console.log(`${good ? 'ok' : '@@'} ${pad(r.id, 28)}${pad(r.kind, 11)}${pad(r.result, 15)}${r.detail}`);
}
console.log('');
console.log(`must-fail 抓住 ${summary.caught}/${summary.must_fail}` + (summary.missed ? `（漏 ${summary.missed}，其中错因 ${summary.wrong_reason}）` : ''));
console.log(`基线误报: ${summary.baseline ? '无' : '有'}`);
console.log(`已知盲点: ${summary.leaks} 项仍可通过` + (summary.gap_closed ? `，${summary.gap_closed} 项已收窄` : ''));
console.log(`工程性 case: ${summary.engineering.map((r) => `${r.id}=${r.result}`).join(', ')}`);
console.log('报告: judge/negative-tests.json');

const ok = summary.baseline === true && summary.missed === 0 && summary.fixture_errors === 0 &&
  summary.engineering.every((r) => r.result === 'ok');
process.exit(ok ? 0 : 1);
