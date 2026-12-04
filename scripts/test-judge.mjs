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
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  ROOT, sha256, canonical,
} from './lib.mjs';
import { createFixtureBase, copyFixture } from './testing/fixture-builder.mjs';
import { isWorkspaceRoot } from './core/workspace.mjs';
import {
  E2E_CAMPAIGN, seedV641Campaign, freezeV641, addV3Passport, applyV3Tamper, seedV7Artifacts, seedV7ConvergenceArtifacts,
  V8_CAMPAIGN, V8_DISCOVERY, V8_TICKET, V8_NOTES, V8_OBS, V8_SPEC,
  seedV8Campaign, appendV8PostArtifact, addV8BridgeScenario, resignV8FinalReceipt,
} from './testing/campaign-fixture.mjs';
import { computeRateSnapshot } from './decision/states.mjs';

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const onlyFilter = onlyAt >= 0 ? args[onlyAt + 1] : null;
const outAt = args.indexOf('--out');
const outFilter = outAt >= 0 ? args[outAt + 1] : null;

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
  const artifactRel = `tools/sandbox/${id.toLowerCase()}-fixture.mjs`;
  const reportRel = `tools/calibration/${id}-fixture-report.json`;
  const artifactText = "export const VERSION = '1.0.0';\n";
  const report = {
    schema: 'drwho.tool_calibration.v1', tool_id: id, version: '1.0.0',
    synthetic_only: true, verdict: 'pass',
    gates: {
      known_answer: { total: 3, pass: 3 },
      metamorphic: { total: 3, pass: 3 },
      cross_tool: { total: 3, pass: 3 },
    },
    summary: { total: 9, pass: 9, all_pass: true },
  };
  writeText(dir, artifactRel, artifactText);
  writeText(dir, reportRel, JSON.stringify(report, null, 2) + '\n');
  const card = {
    tool_id: id, measures: '合成可观测量', level: 'C_inference', inputs: [], outputs: [],
    validity_domain: {
      description: '合成世界',
      can_verify_passport: true,
      allowed_result_modes: ['binary_2x2'],
    },
    known_failure_modes: ['样本量不足'],
    calibration: { known_answer_tests: 3, metamorphic: 'pass', cross_tool: 'pass' },
    calibrated_at: '2026-11-21', version: '1.0.0',
    artifact: { path: artifactRel, sha256: sha256(artifactText) },
    provenance: {
      builder: 'fixture', verifier: 'fixture',
      calibration_report: reportRel,
      calibration_report_sha256: sha256(fs.readFileSync(path.join(dir, reportRel), 'utf8')),
    },
    registration: { registry_status: 'registered' },
    ...over,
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
add('schema-required-missing', 'must-fail', '必需 Schema 被删除时不得降级为字段检查', (d) => {
  fs.rmSync(path.join(d, 'schemas/evidence_passport.schema.json'));
}, /schema_missing_or_tampered/);
add('schema-hash-tampered', 'must-fail', 'Schema 文件字节与清单不符必须失败', (d) => {
  const p = path.join(d, 'schemas/crack.schema.json');
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('"title"', '"title"  '), 'utf8');
}, /schema_missing_or_tampered/);
add('schema-unknown-keyword', 'must-fail', 'Schema 使用不支持的关键字必须失败关闭', (d) => {
  const rel = 'schemas/crack.schema.json';
  const p = path.join(d, rel);
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  doc.oneOf = [];
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  const mp = path.join(d, 'schemas/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const entry = manifest.required.find((x) => x.file === 'crack.schema.json');
  entry.bytes_sha256 = sha256(fs.readFileSync(p, 'utf8'));
  fs.writeFileSync(mp, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}, /unsupported schema keyword "oneOf"/);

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

function verifiedEvidence(dir, over = {}) {
  // Positive fixtures use a high id range so they cannot collide with, or require deleting,
  // real campaign passports in the copied workspace.
  registerTool(dir);
  writeText(dir, 'sources/src-9901.json', JSON.stringify({
    url: 'https://example.org/pmc', pmid: '99999901', fetched_at: '2026-11-22T00:00:00Z',
    source_status: 'fetched', text: SOURCE_SPAN,
  }, null, 2) + '\n');
  writeText(dir, 'evidence/_fixture-verify-CL-9901.mjs', '// deterministic recompute\n');
  writeText(dir, 'evidence/_fixture-CL-9901-result.json', '{"tool_id":"TOOL-0001","rr":1.14}\n');
  const scriptHash = sha256(fs.readFileSync(path.join(dir, 'evidence/_fixture-verify-CL-9901.mjs'), 'utf8'));
  const resultHash = sha256(fs.readFileSync(path.join(dir, 'evidence/_fixture-CL-9901-result.json'), 'utf8'));
  const doc = {
    claim_id: 'CL-9901', source_id: 'src-9901',
    text_span: 'Nicotine patch group: nausea 10/179',
    locator: { url: 'https://example.org/pmc', fetched_at: '2026-11-22T00:00:00Z' },
    source_type: 'primary_text', reliability: 'B', credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: 'evidence/_fixture-verify-CL-9901.mjs', script_hash: scriptHash,
      result_path: 'evidence/_fixture-CL-9901-result.json', result_hash: resultHash,
    },
    status: 'verified', tool_id: 'TOOL-0001',
    ...over,
  };
  for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
  writeJson(dir, 'evidence/CL-9901.json', doc);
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
  const doc = JSON.parse(fs.readFileSync(path.join(d, 'evidence/CL-9901.json'), 'utf8'));
  doc.recompute.script_path = 'evidence/does-not-exist.mjs';
  writeJson(d, 'evidence/CL-9901.json', doc);
}, /script_path .* is missing/);
add('evidence-recompute-hash-mismatch', 'must-fail', '重算脚本哈希与文件不符', (d) => {
  verifiedEvidence(d);
  const doc = JSON.parse(fs.readFileSync(path.join(d, 'evidence/CL-9901.json'), 'utf8'));
  doc.recompute.script_hash = hex(9);
  writeJson(d, 'evidence/CL-9901.json', doc);
}, /script_hash does not match/);
add('evidence-absolute-path', 'must-fail', '证据里出现本机绝对路径', (d) => {
  verifiedEvidence(d, { locator: { url: 'D:\\data\\paper.pdf', fetched_at: '2026-11-22T00:00:00Z' } });
}, /local absolute path/);
add('evidence-admiralty-inconsistent', 'must-fail', 'source_type 与 Admiralty 分级不一致', (d) => {
  verifiedEvidence(d, { source_type: 'secondary', reliability: 'B' });
}, /inconsistent with reliability/);
add('source-fetched-without-text', 'must-fail', '抓取成功的来源没有正文', (d) => {
  verifiedEvidence(d);
  const src = JSON.parse(fs.readFileSync(path.join(d, 'sources/src-9901.json'), 'utf8'));
  delete src.text;
  writeJson(d, 'sources/src-9901.json', src);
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
/**
 * 这些 fixture 模拟旧的尼古丁 campaign：删除 board 上可选的 required_exposure_terms，
 * 让 judge 必须回落到 C-0006 的默认六词（含 snus）。
 */
function setRequiresScout(dir) {
  const p = path.join(dir, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  b.requires_scout = true;
  delete b.required_exposure_terms;
  // 这些 fixture 模拟 v6.1 的尼古丁 campaign：没有透镜，回落到临床硬编码路径。
  delete b.domain_id;
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
}

/** 自造一条 verified 护照（带 2×2 与 RR CI），不依赖主仓库历史工件。 */
function evidenceWithCounts(dir, { claimId = 'CL-9902', a, b, c, d, rrCi, sparseFlag }) {
  registerTool(dir);
  const span = `synthetic table a=${a} b=${b} c=${c} d=${d}`;
  writeJson(dir, 'sources/src-9902.json', {
    url: 'https://example.org/t', pmid: '99999902', fetched_at: '2026-11-22T00:00:00Z',
    source_status: 'fetched', text: span,
  });
  writeText(dir, `evidence/_fixture-verify-${claimId}.mjs`, '// deterministic recompute\n');
  writeJson(dir, `evidence/_fixture-${claimId}-result.json`, {
    tool_id: 'TOOL-0001',
    input: { studies: [{ a, b, c, d, study: 'synthetic' }] },
    results: { studies: [{ rr: { estimate: (rrCi[0] + rrCi[1]) / 2, ci95: rrCi, flags: [] } }] },
  });
  const scriptPath = `evidence/_fixture-verify-${claimId}.mjs`;
  const resultPath = `evidence/_fixture-${claimId}-result.json`;
  const doc = {
    claim_id: claimId, source_id: 'src-9902', text_span: 'synthetic table',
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
  evidenceWithCounts(d, { claimId: 'CL-9902', a: 3, b: 4, c: 1, d: 6, rrCi: [0.4, 22.3] });
}, /sparse_underpowered must be true/);
add('sparse-flag-wrong', 'must-fail', '非稀疏护照被误标 sparse_underpowered', (d) => {
  evidenceWithCounts(d, { claimId: 'CL-9903', a: 33, b: 25, c: 26, d: 33, rrCi: [0.9, 1.86], sparseFlag: true });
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
add('scout-declared-terms-missing', 'must-fail', 'board 声明的暴露谱系缺 tea 时必须按声明的词报错', (d) => {
  const p = path.join(d, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  b.requires_scout = true;
  delete b.domain_id;
  b.required_exposure_terms = [
    'sugar-sweetened', 'soft drink', 'soda', 'cola', 'fruit juice',
    'coffee', 'tea', 'water', 'milk', 'alcohol',
  ];
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
  writeJson(d, scoutPathFor(d), scoutLedger(d, {
    exposure_synonyms: b.required_exposure_terms.filter((t) => t !== 'tea'),
  }));
}, /must include "tea"/);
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

/* ---------------- v6.2 fixtures（Domain Lens / 两相溯因 / 跨界桥 / 预言账本 / 异构编队） ---------------- */
const CLINICAL_SLOTS = {
  exposure_and_route: '经皮稳态给药（排除经口速释高 Cmax 剂型）',
  comparator_and_blinding: '双盲匹配安慰剂，分层记录单模拟/双模拟',
  biological_pathway: '外周化学感受器轻度刺激 vs 自主神经失衡缓冲',
  endpoint_window: '治疗期 8–24 周急性事件率差',
};
const MACRO_SLOTS = {
  accounting_identity: '名义变量与价格变量的恒等式闭合',
  stock_vs_flow_unit: '存量（万人）与流量（万人年）分列',
  denominator_rule: '分子分母同口径：均取当年过审人数 ÷ 当年招录人数',
  counterfactual_world: '无 AI 冲击的基准招录序列',
};
function defaultSpec() {
  return [{ id: 'F1', predicate: '在 ≥3 项独立试验上效应量对基线率的加权回归斜率为负', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast' }];
}
function v2Hypothesis(over = {}, specs = null) {
  const specList = specs || defaultSpec();
  const base = {
    schema: 'drwho.hypothesis.v2',
    schema_version: 2,
    hypothesis_id: 'H-0033',
    campaign_id: 'P99-test',
    domain_id: 'clinical_rct',
    role_in_set: 'contender',
    testability: 'testable',
    statement: '外源输入的净效应由受试系统的基线失衡率门控，基线越高净效应越负。',
    system_and_unit: '双盲安慰剂对照试验中的受试臂对',
    generative_mechanism: '稳态输入同时产生轻度直接刺激与对基线失衡的补偿，净效应随基线单调下降。',
    boundary_and_modulator: { modulator: '对照组基线发生率 B0', switching_condition: 'B0 < 0.12 时净效应为正；B0 > 0.20 时为负' },
    observable_signature: '跨试验效应差对基线率的回归斜率为负。',
    domain_slots: { ...CLINICAL_SLOTS },
    falsifiers: ['若跨试验效应差对基线率的回归斜率不为负，则本假说被证伪。'],
    falsifier_specs: specList,
    falsifier_hash: sha256(canonical(specList)),
    support_refs: [],
    crack_refs: [],
  };
  return { ...base, ...over };
}
/** V62-05/06 need a real parent hypothesis with a real anomaly and support set. */
function seedV62Parent(dir) {
  verifiedEvidence(dir);
  writeJson(dir, 'map/cracks/CR-0001.json', {
    schema: 'drwho.crack.v1', crack_id: 'CR-0001',
    claim_a: 'fixture claim A', claim_b: 'fixture claim B',
    statement: 'fixture contradiction used by the supersedes tests',
    evidence_refs: ['CL-9901'], status: 'open', bridge_ref: null,
  });
  writeJson(dir, 'hypotheses/H-0001.json', v2Hypothesis({ hypothesis_id: 'H-0001', support_refs: ['CL-9901'] }));
}
function writeDraftPool(dir, campaign = 'P99-test', slots = ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection']) {
  for (let i = 0; i < 6; i++) {
    const slot = slots[i % slots.length];
    writeJson(dir, `hypotheses/drafts/${campaign}/HD-000${i + 1}.json`, {
      schema: 'drwho.hypothesis_draft.v1',
      draft_id: `HD-000${i + 1}`,
      campaign_id: campaign,
      draft_slot: slot,
      statement: `草稿 ${i + 1}：一条方向不同的解释，用于覆盖 ${slot} 槽位。`,
      mechanism: `机制草稿 ${i + 1}：在 ${slot} 槽位下竞争的解释路径描述。`,
      confidence: 0.4,
    });
  }
}
function writeMatrix(dir, over = {}) {
  const body = {
    schema: 'drwho.discrimination_matrix.v1',
    matrix_id: 'DM-P99-test',
    campaign_id: 'P99-test',
    draft_count: 6,
    draft_refs: ['HD-0001', 'HD-0002', 'HD-0003', 'HD-0004', 'HD-0005', 'HD-0006'],
    covered_draft_slots: [...new Set(['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'])],
    regimes: [
      { regime_id: 'R1', description: '低基线人群给药', reachability: 'exists_now' },
      { regime_id: 'R2', description: '高基线人群给药', reachability: 'exists_now' },
      { regime_id: 'R3', description: '同 AUC 经口 vs 经皮', reachability: 'collectable_in_campaign' },
    ],
    rows: [
      { hypothesis_id: 'H-0001', predictions: ['+', '-', '0'] },
      { hypothesis_id: 'H-0002', predictions: ['0', '+', 'non_monotone'] },
    ],
    ...over,
  };
  delete body.matrix_hash;
  writeJson(dir, 'hypotheses/matrices/DM-P99-test.json', { ...body, matrix_hash: sha256(canonical(body)) });
}
function setBoard(dir, over = {}) {
  const p = path.join(dir, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  Object.assign(b, over);
  fs.writeFileSync(p, JSON.stringify(b, null, 2) + '\n', 'utf8');
  return b;
}
function addTask(dir, id, over = {}) {
  const p = path.join(dir, `team/tasks/${id}.json`);
  const card = {
    schema: 'drwho.task_card.v1', task_id: id, type: 'experiment', owner_role: 'Experimenter',
    state: 'pending', input_artifacts: [], output_artifacts: [],
    acceptance: { kind: 'deterministic', verdict: 'pending' },
    blocked_by: [], write_scopes: ['probes/'], rejections: [],
    ...over,
  };
  writeJson(dir, `team/tasks/${id}.json`, card);
  const bp = path.join(dir, 'team/board.json');
  const b = JSON.parse(fs.readFileSync(bp, 'utf8'));
  b.tasks = [...new Set([...(b.tasks || []), id])];
  fs.writeFileSync(bp, JSON.stringify(b, null, 2) + '\n', 'utf8');
}
function writeFingerprint(dir, over = {}) {
  const body = {
    schema: 'drwho.fingerprint.v1',
    fingerprint_id: 'FP-0001',
    source_cracks: ['CR-0001'],
    forbidden_terms_checked: ['nicotine', 'patch', 'nausea'],
    relational_signature: {
      input_U: '外源恒定速率弱激动输入（固定剂量连续给入）',
      state_B0: '受试系统内源失衡基线噪声率（两个环境相差约 4 倍）',
      response_Y: '二值不适事件发生率',
      observed_flip: '基线低时边际输入升高事件率；基线高时同向输入降低事件率',
      censoring: '观测表存在低频事件截断门限',
    },
    ...over,
  };
  writeJson(dir, `map/fingerprints/${body.fingerprint_id}.json`, body);
  return body;
}
function writeBridge(dir, over = {}) {
  const body = {
    schema: 'drwho.bridge.v1',
    bridge_id: 'BR-0001',
    fingerprint_ref: 'FP-0001',
    crack_refs: ['CR-0001'],
    source_domain: '受体药理学 / 稳态控制论',
    archetype_name: '状态依赖双向缓冲（部分激动剂交叉效应）',
    isomorphic_relations: ['低基线态下外源输入产生净正向刺激', '高基线态下外源补偿内源赤字，净效应为负', '存在唯一交叉基线阈值使净效应趋近于零'],
    anti_isomorphisms: ['失效域一：双模拟口服药片的吞咽负担无法与纯生理基线分离', '失效域二：经口速释剂型跨越稳态缓冲区间，不可套用'],
    imported_prediction: '若收集 ≥3 项独立试验，效应差对对照基线率的加权回归斜率必显著为负，交叉零点落在 12%–20% 之间。',
    ...over,
  };
  writeJson(dir, `map/bridges/${body.bridge_id}.json`, body);
  return body;
}
function writePrediction(dir, over = {}) {
  const body = {
    schema: 'drwho.prediction.v1',
    prediction_id: 'PR-0001',
    family_id: 'fam-test',
    campaign_id: 'P99-test',
    hypothesis_id: 'H-0033',
    due_date: '2028-11-30',
    metric_definition: '当年过审人数 ÷ 当年计划招录人数',
    authoritative_source: '国家公务员局年度招录公告',
    refute_condition: '过审/招录比 < 110',
    status: 'pending',
    ...over,
  };
  writeJson(dir, `ledger/predictions/${body.prediction_id}.json`, body);
  return body;
}

add('V62-01', 'must-fail', '草稿泄漏至结算/推导', (d) => {
  writeJson(d, 'inferences/IN-0099.json', {
    inference_id: 'IN-0099', premises: ['PH'], conclusion: 'HD-0002 显示机制成立', status: 'hypothesis',
  });
}, /references unpromoted draft hypothesis HD-/);
add('V62-02', 'must-fail', '判别矩阵同向陪跑', (d) => {
  writeDraftPool(d);
  writeMatrix(d, {
    rows: [
      { hypothesis_id: 'H-0001', predictions: ['+', '-', '0'] },
      { hypothesis_id: 'H-0002', predictions: ['+', '-', '0'] },
    ],
  });
}, /identical prediction vector/);
add('V62-03', 'must-fail', '判别矩阵无对立判别点', (d) => {
  writeDraftPool(d);
  writeMatrix(d, {
    rows: [
      { hypothesis_id: 'H-0001', predictions: ['+', '+', '0'] },
      { hypothesis_id: 'H-0002', predictions: ['+', '+', 'non_monotone'] },
    ],
  });
}, /lacks pairwise sharp contrast/);
add('V62-04', 'must-fail', '假说陈述内嵌事后点估计', (d) => {
  writeJson(d, 'hypotheses/H-0033.json', v2Hypothesis({
    statement: '基线门控机制成立：RR=1.447（95% CI 1.174–1.782），高基线人群效应反号。',
  }));
}, /statement leaks posterior point estimates/);
add('V62-05', 'must-fail', '特设打补丁伪装进化', (d) => {
  seedV62Parent(d);
  writeJson(d, 'hypotheses/H-0034.json', v2Hypothesis({
    hypothesis_id: 'H-0034',
    supersedes: 'H-0001',
    mutation_type: 'boundary_split',
    resolved_anomaly_refs: ['CR-0001'],
    retained_evidence_refs: ['CL-0001', 'CL-0004', 'CL-0005', 'CL-0006', 'CL-0009', 'CL-0010', 'CL-0012', 'CL-0014', 'CL-0015', 'CL-0016'],
    novel_predictions: [],
  }));
}, /degenerating_ad_hoc_patch|novel_predictions/);
add('V62-06', 'must-fail', '进化链丢弃父假说已证包袱', (d) => {
  seedV62Parent(d);
  writeJson(d, 'hypotheses/H-0035.json', v2Hypothesis({
    hypothesis_id: 'H-0035',
    supersedes: 'H-0001',
    mutation_type: 'latent_modulator',
    resolved_anomaly_refs: ['CR-0001'],
    retained_evidence_refs: ['CL-0009'],
    novel_predictions: ['在 ≥5 项独立经皮试验上，效应差对基线率的分层回归斜率为负且交叉点位于 12%–20%。'],
  }));
}, /retained_evidence_refs missing parent support/);
add('V62-07', 'must-fail', '结构指纹泄露领域业务名词', (d) => {
  setBoard(d, { forbidden_fingerprint_terms: ['尼古丁', '贴片', '恶心'] });
  writeJson(d, 'map/fingerprints/FP-0002.json', {
    schema: 'drwho.fingerprint.v1',
    fingerprint_id: 'FP-0002',
    source_cracks: ['CR-0001'],
    forbidden_terms_checked: ['尼古丁'],
    relational_signature: { input_U: '尼古丁贴片恒定速率输入', state_B0: '基线失衡', response_Y: '事件率', observed_flip: '符号翻转', censoring: '截断' },
  });
}, /domain noun leaked into structural fingerprint/);
add('V62-08', 'must-fail', '跨界桥梁缺失反同构失效域', (d) => {
  setBoard(d, { forbidden_fingerprint_terms: ['nicotine'] });
  writeFingerprint(d);
  writeBridge(d, { bridge_id: 'BR-0002', anti_isomorphisms: ['只有一条失效域'] });
}, /anti_isomorphisms.*minItems|requires at least 2/);
add('V62-09', 'must-fail', '缺失领域透镜专属槽位', (d) => {
  setBoard(d, { campaign_id: 'P99-lens', domain_id: 'macro_accounting' });
  const slots = { ...MACRO_SLOTS };
  delete slots.denominator_rule;
  writeJson(d, 'hypotheses/H-0036.json', v2Hypothesis({
    hypothesis_id: 'H-0036',
    campaign_id: 'P99-lens',
    domain_id: 'macro_accounting',
    domain_slots: slots,
    crack_refs: ['CR-0013', 'CR-0015'],
    role_in_set: 'synthesis',
  }, [{ id: 'F1', predicate: '同口径过审/招录序列在 2028 年 ≥110', reachability: 'exists_now', evidence_mode: 'C_invariant_or_identity' }]));
}, /missing required domain slot.*denominator_rule/);
add('V62-10', 'must-fail', '未来预言未入账', (d) => {
  writeJson(d, 'hypotheses/H-0037.json', v2Hypothesis({ hypothesis_id: 'H-0037' }, [
    { id: 'F1', predicate: '2028 年过审/招录比 ≥110', reachability: 'future_dated', evidence_mode: 'B_dated_prediction' },
  ]));
}, /future_dated falsifier must bind ledger\/predictions/);
add('V62-11', 'must-fail', '全不可测假说冒充存活', (d) => {
  writeJson(d, 'hypotheses/H-0038.json', v2Hypothesis({ hypothesis_id: 'H-0038', testability: 'testable' }, [
    { id: 'F1', predicate: '对活动期人类受试者做纯暴露 RCT', reachability: 'impossible', evidence_mode: 'A_counterfactual_contrast' },
    { id: 'F2', predicate: '在伦理不可行的条件下做随机化对照', reachability: 'impossible', evidence_mode: 'A_counterfactual_contrast' },
  ]));
}, /all falsifiers impossible.*must mark untestable_boundary/);
add('V62-12', 'must-fail', '同模型伪装异构红队', (d) => {
  const mp = path.join(d, 'team/manifest.json');
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  m.independence = { ...(m.independence || {}), enforce_heterogeneous_critic: true };
  fs.writeFileSync(mp, JSON.stringify(m, null, 2) + '\n', 'utf8');
  const policyPath = path.join(d, 'policies/full-v641.json');
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  policy.enabled = true;
  writeJson(d, 'policies/full-v641.json', policy);
  setBoard(d, { degraded_single_model: false, campaign_id: 'P99-test', campaign_policy: 'full-v641' });
  addTask(d, 'T-0901', { owner_role: 'Abducer', type: 'abduce', write_scopes: ['hypotheses/'], model_route: { provider: 'deepseek-official', model: 'deepseek-flash' } });
  addTask(d, 'T-0902', { owner_role: 'Skeptic', type: 'redteam', write_scopes: ['kills/'], model_route: { provider: 'deepseek-official', model: 'deepseek-flash' } });
}, /heterogeneous critic violation/);

/* ---------------- v6.3 fixtures（构造空间 / 探路 / 跳跃池 / 冻结票据 / 护照去重） ---------------- */
const V63_CAMP = 'TEST-V63';

function v63Space(dir, over = {}) {
  const doc = {
    schema: 'drwho.construction_space.v1',
    space_id: 'SP-0001',
    domain_id: 'clinical_rct',
    topic: 'nicotine gastric construction space (synthetic fixture)',
    updated_at: '2026-11-27T00:00:00Z',
    axes: [
      { axis_id: 'A1', name: 'exposure timing', orthogonality_rationale: 'time axis is independent of the response layer', levels: ['oral pulse', 'transdermal 24h', 'transdermal 16h'] },
      { axis_id: 'A2', name: 'response layer', orthogonality_rationale: 'anatomical layer is independent of exposure timing', levels: ['contact mucosa', 'CNS sleep', 'ulcer healing'] },
      { axis_id: 'A3', name: 'host baseline', orthogonality_rationale: 'host state is independent of both axes above', levels: ['healthy', 'ulcer H pylori'] },
    ],
    cells: [
      { cell_id: 'C11', coordinates: { A1: 'oral pulse', A2: 'contact mucosa' }, status: 'contested_crack', high_value: true, summary: 'contact mirror, grouping not pre-registered' },
      { cell_id: 'C12', coordinates: { A1: 'transdermal 24h', A2: 'contact mucosa' }, status: 'verified', high_value: true, summary: 'skin irritation mirror already verified' },
      { cell_id: 'C13', coordinates: { A1: 'transdermal 16h', A2: 'CNS sleep' }, status: 'blocked_boundary', high_value: true, summary: 'sleep excess under 24h exposure needs a 16h comparator' },
      { cell_id: 'C14', coordinates: { A1: 'transdermal 16h', A2: 'ulcer healing' }, status: 'blocked_boundary', high_value: true, summary: 'ulcer healing window, ethics wall' },
      { cell_id: 'C15', coordinates: { A1: 'oral pulse', A2: 'CNS sleep' }, status: 'unexplored_blank', high_value: false, summary: 'blank control cell' },
      { cell_id: 'C16', coordinates: { A1: 'transdermal 24h', A2: 'ulcer healing' }, status: 'unexplored_blank', high_value: false, summary: 'blank control cell' },
    ],
    ...over,
  };
  writeJson(dir, 'map/spaces/SP-0001.json', doc);
  return doc;
}

function v63Commitment(dir, over = {}) {
  const doc = {
    schema: 'drwho.commitment.v1',
    schema_version: 2,
    commitment_id: 'C-0099',
    campaign_id: V63_CAMP,
    domain_id: 'clinical_rct',
    space_ref: 'SP-0001',
    jump_ref: 'JP-0001',
    study_mode: 'retrospective_reanalysis',
    targeted_cells: ['C11'],
    parked_high_value_cells: [
      { cell_id: 'C13', defer_reason: 'no 24h vs 16h comparator with a results table in the registry' },
      { cell_id: 'C14', defer_reason: 'ethics wall: ulcer healing endpoints need an unexposed ulcer cohort' },
    ],
    phase: 2,
    created_at: '2026-11-27T00:00:00Z',
    goal_id: 'goal-test-v63',
    public_question: 'Does the contact-group mirror survive a same-table negative control double difference?',
    hard_core: ['same-table negative controls must be pre-registered before any outcome extraction'],
    falsifiers: ['if the contact double difference is not larger than the negative-control difference, the mirror is refuted'],
    status: 'open',
    ...over,
  };
  writeJson(dir, 'ledger/commitments/C-0099.json', doc);
  return doc;
}

const v63Score = (c) => Number((c.V_voi * c.S_leverage * c.P_prior * (c.F_recon / c.C_compute)).toFixed(6));

function v63Jump(dir, mutate) {
  const base = [
    { question_id: 'Q1', operator: 'J2_boundary_bypass', target_cells: ['C11'], question_text: 'same-table contact group minus non-contact negative control double difference', decision_stake: 'decides whether the oral contact mirror is a grouping artifact', prior_basis: 'conservation of contact surface plus pre-registered negative controls', V_voi: 0.88, S_leverage: 0.9, P_prior: 0.75, F_recon: 1, C_compute: 1, disposition: 'selected_primary' },
    { question_id: 'Q2', operator: 'J1_crack_refraction', target_cells: ['C11'], question_text: 'does a pre-treatment baseline gate the cross-route slope on the same table', decision_stake: 'would close the P19 second gate', prior_basis: 'baseline buffering mechanism carried over from the parent hypothesis', V_voi: 0.75, S_leverage: 0.85, P_prior: 0.7, F_recon: 0, C_compute: 1, disposition: 'pruned_zero_recon' },
    { question_id: 'Q3', operator: 'J3_bridge_projection', target_cells: ['C13'], question_text: 'does 24h versus 16h transdermal exposure collapse the sleep disturbance excess', decision_stake: 'changes night-time dosing advice for every transdermal user', prior_basis: 'circadian receptor desensitisation archetype from the bridge', V_voi: 0.95, S_leverage: 0.88, P_prior: 0.65, F_recon: 0.3, C_compute: 2.2, disposition: 'parked_frontier' },
    { question_id: 'Q4', operator: 'J4_voi_challenger', target_cells: ['C15'], question_text: 'confirm that oral spray irritates the throat more than placebo', decision_stake: 'no decision changes, it is already known', prior_basis: 'trivial local irritation', V_voi: 0.2, S_leverage: 0.15, P_prior: 0.85, F_recon: 1, C_compute: 0.6, disposition: 'rejected_low_voi' },
    { question_id: 'Q5', operator: 'J2_boundary_bypass', target_cells: ['C14'], question_text: 'registry cohort re-bleeding rate after switching ulcer patients to pure NRT', decision_stake: 'would inform clinical advice for ulcer patients', prior_basis: 'natural experiment bypassing the ethics wall', V_voi: 0.95, S_leverage: 0.88, P_prior: 0.65, F_recon: 0, C_compute: 2.2, disposition: 'pruned_zero_recon' },
    { question_id: 'Q6', operator: 'J1_crack_refraction', target_cells: ['C16'], question_text: 'does day-only exposure leave an ulcer healing window of measurable acid rebound', decision_stake: 'would justify a dosing holiday in ulcer patients', prior_basis: 'prostaglandin recovery half-life', V_voi: 0.9, S_leverage: 0.8, P_prior: 0.6, F_recon: 0, C_compute: 2.6, disposition: 'pruned_zero_recon' },
  ];
  const doc = {
    schema: 'drwho.jump_portfolio.v1',
    jump_id: 'JP-0001',
    campaign_id: V63_CAMP,
    space_ref: 'SP-0001',
    recon_ref: 'test-recon',
    generated_at: '2026-11-27T00:00:00Z',
    covered_operators: ['J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection', 'J4_voi_challenger'],
    candidates: base.map((c) => ({ ...c, expected_jump_score: v63Score(c) })),
    selected_question_id: 'Q1',
  };
  if (typeof mutate === 'function') mutate(doc);
  writeJson(dir, 'ledger/jumps/JP-0001.json', doc);
  return doc;
}

function v63Recon(dir, over = {}) {
  const record = {
    dataset_id: 'NCT00332644',
    design_metadata: 'RANDOMIZED / DOUBLE, 6 arms',
    total_enrollment_or_rows: 1504,
    arm_or_series_labels: ['Patch', 'Lozenge', 'Combination', 'Bupropion', 'Bupropion+Lozenge', 'Placebo'],
    available_covariate_headers: ['Age', 'Sex', 'BMI', 'Region'],
    endpoint_terms_present: ['nausea', 'heartburn', 'skin irritation', 'sleep disturbance', 'cough'],
    reporting_threshold_meta: 'frequencyThreshold=5, timeFrame=6 months',
    design_anomalies_noted: [],
  };
  const doc = {
    schema: 'drwho.recon_snapshot.v1',
    recon_id: 'test-recon',
    campaign_id: V63_CAMP,
    inspected_at: '2026-11-27T00:00:00Z',
    outcome_counts_inspected: false,
    scope_note: 'headers only; no per-arm counts were read',
    records: [record],
    ...over,
  };
  if (Array.isArray(over.anomalies)) doc.records = [{ ...record, design_anomalies_noted: over.anomalies }];
  delete doc.anomalies;
  writeJson(dir, 'sources/recon/test-recon.json', doc);
  return doc;
}

function v63Hypotheses(dir) {
  writeJson(dir, 'hypotheses/H-0090.json', v2Hypothesis({ hypothesis_id: 'H-0090', campaign_id: V63_CAMP }));
  writeJson(dir, 'hypotheses/H-0091.json', v2Hypothesis({
    hypothesis_id: 'H-0091',
    campaign_id: V63_CAMP,
    statement: '接触部位镜像只是含片臂总体报症更多的产物，扣除阴性对照后应当消失。',
  }));
}

function v63Matrix(dir, over = {}) {
  const body = {
    schema: 'drwho.discrimination_matrix.v2',
    schema_version: 2,
    matrix_id: 'DM-TEST-V63',
    campaign_id: V63_CAMP,
    domain_id: 'clinical_rct',
    draft_count: 6,
    draft_refs: ['HD-0001', 'HD-0002', 'HD-0003', 'HD-0004', 'HD-0005', 'HD-0006'],
    covered_draft_slots: ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'],
    operational_grouping_spec: {
      zero_cell_rule: 'exclude_zero_cells',
      negative_control_terms: ['cold', 'flu'],
      term_assignments: [
        { term: 'heartburn', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'anatomical overlap with mouth, throat and esophagus' },
        { term: 'skin irritation', assigned_group: 'skin_contact', anatomical_or_structural_basis: 'local skin contact surface only' },
      ],
    },
    regimes: [
      { regime_id: 'R1', description: 'same-table negative control difference', reachability: 'exists_now' },
      { regime_id: 'R2', description: 'contact group absolute rate', reachability: 'exists_now' },
      { regime_id: 'R3', description: '24h vs 16h sleep disturbance', reachability: 'collectable_in_campaign' },
    ],
    rows: [
      { hypothesis_id: 'H-0090', predictions: ['+', '+', '0'] },
      { hypothesis_id: 'H-0091', predictions: ['-', '-', '+'] },
    ],
    ...over,
  };
  delete body.matrix_hash;
  writeJson(dir, 'hypotheses/matrices/DM-TEST-V63.json', { ...body, matrix_hash: sha256(canonical(body)) });
  return body;
}

function v63Freeze(dir) {
  const h = (relPath) => sha256(fs.readFileSync(path.join(dir, relPath), 'utf8'));
  const ticket = {
    schema: 'drwho.freeze_ticket.v1',
    ticket_id: `FT-${V63_CAMP}`,
    campaign_id: V63_CAMP,
    freeze_policy: 'v6.3',
    issued_by: 'test fixture',
    commitment: { path: 'ledger/commitments/C-0099.json', sha256: h('ledger/commitments/C-0099.json') },
    jump_portfolio: { path: 'ledger/jumps/JP-0001.json', sha256: h('ledger/jumps/JP-0001.json') },
    discrimination_matrix: { path: 'hypotheses/matrices/DM-TEST-V63.json', sha256: h('hypotheses/matrices/DM-TEST-V63.json') },
    hypotheses: [
      { id: 'H-0090', path: 'hypotheses/H-0090.json', sha256: h('hypotheses/H-0090.json') },
      { id: 'H-0091', path: 'hypotheses/H-0091.json', sha256: h('hypotheses/H-0091.json') },
    ],
  };
  writeJson(dir, `judge/freeze-tickets/${V63_CAMP}.json`, ticket);
  return appendSignedEvent(dir, 'campaign-freeze', `judge/freeze-tickets/${V63_CAMP}.json`);
}

function seedV63Evidence(dir) {
  writeJson(dir, 'sources/src-0001.json', {
    url: 'https://example.org/t', pmid: '99999999', fetched_at: '2026-11-22T00:00:00Z',
    source_status: 'fetched', text: 'synthetic table a=10 b=20 c=12 d=21',
  });
  writeText(dir, 'evidence/verify-v63.mjs', '// deterministic recompute v63 fixture\n');
  writeJson(dir, 'evidence/v63-result.json', {
    input: { studies: [{ a: 10, b: 20, c: 12, d: 21, study: 'synthetic' }] },
    results: { studies: [{ rr: { estimate: 0.9, ci95: [0.5, 1.6], flags: [] } }] },
  });
}

function v63Passport(dir, over = {}) {
  const scriptPath = 'evidence/verify-v63.mjs';
  const resultPath = 'evidence/v63-result.json';
  const doc = {
    schema: 'drwho.evidence_passport.v2',
    schema_version: 2,
    claim_id: 'CL-0200',
    tool_id: 'TOOL-0001',
    source_id: 'src-0001',
    domain_id: 'clinical_rct',
    epistemic_role: 'prior_anchor',
    text_span: 'synthetic table',
    locator: { url: 'https://example.org/t', doi: null, page: null, fetched_at: '2026-11-22T00:00:00Z' },
    source_type: 'primary_text',
    reliability: 'B',
    credibility: 2,
    recomputed_locally: true,
    recompute: {
      script_path: scriptPath, script_hash: sha256(fs.readFileSync(path.join(dir, scriptPath), 'utf8')),
      result_path: resultPath, result_hash: sha256(fs.readFileSync(path.join(dir, resultPath), 'utf8')),
    },
    sparse_underpowered: false,
    contrast_key: { dataset_id: 'NCT00332644', exposed_arm: 'lozenge', control_arm: 'patch', endpoint_term: 'heartburn' },
    inherited_anomalies: ['interventionModel SINGLE_GROUP contradicts 6 arm groups'],
    status: 'verified',
    ...over,
  };
  writeJson(dir, `evidence/${doc.claim_id}.json`, doc);
  return doc;
}

function v63Base(dir, opts = {}) {
  v63Space(dir, opts.space || {});
  v63Commitment(dir, opts.commitment || {});
  v63Jump(dir, opts.jumpMutate);
  v63Recon(dir, opts.recon || {});
  v63Hypotheses(dir);
  writeDraftPool(dir, V63_CAMP);
  v63Matrix(dir, opts.matrix || {});
  return v63Freeze(dir);
}

add('V63-01', 'must-fail', '高价值空白格静默蒸发', (d) => {
  v63Base(d, { commitment: { parked_high_value_cells: [{ cell_id: 'C13', defer_reason: 'no 24h vs 16h comparator available' }] } });
}, /high_value cell .* silently dropped from parked_high_value_cells/);
add('V63-02', 'must-fail', '构造空间引用缺失或轴不足', (d) => {
  v63Base(d, { commitment: { space_ref: 'SP-9999' } });
}, /space_ref .* missing|axes.*minItems/);
add('V63-03', 'must-fail', '探路快照偷看结局计数', (d) => {
  v63Base(d);
  const p = path.join(d, 'sources/recon/test-recon.json');
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.records[0].numAffected = 44;
  writeJson(d, 'sources/recon/test-recon.json', r);
}, /recon_label_leak/);
add('V63-04', 'must-fail', '跳跃池缺算子或算分造假', (d) => {
  v63Base(d, { jumpMutate: (j) => {
    j.covered_operators = ['J1_crack_refraction', 'J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection'];
    j.candidates[0].expected_jump_score = 0.999;
  } });
}, /covered_operators|expected_jump_score mismatch/);
add('V63-05', 'must-fail', '强行立项探路已判死墙的问题', (d) => {
  v63Base(d, { jumpMutate: (j) => {
    const q1 = j.candidates.find((c) => c.question_id === 'Q1');
    q1.F_recon = 0;
    q1.expected_jump_score = 0;
  } });
}, /selected_question_id has F_recon=0/);
add('V63-06', 'must-fail', '先算护照后补交冻结票据', (d) => {
  seedV63Evidence(d);
  const ev = v63Base(d);
  v63Passport(d, {
    claim_id: 'CL-0200',
    epistemic_role: 'prospective_test',
    frozen_against_seq: ev.seq,
    locator: { url: 'https://example.org/t', doi: null, page: null, fetched_at: '2026-11-20T00:00:00Z' },
  });
}, /temporal_honesty_violation: prospective evidence predates campaign-freeze/);
add('V63-07', 'must-fail', '冻结票据签发后篡改矩阵', (d) => {
  v63Base(d);
  const p = path.join(d, 'hypotheses/matrices/DM-TEST-V63.json');
  const dm = JSON.parse(fs.readFileSync(p, 'utf8'));
  dm.convergence_note = 'edited after the freeze ticket was signed';
  writeJson(d, 'hypotheses/matrices/DM-TEST-V63.json', dm);
}, /mutated_after_campaign_freeze/);
add('V63-08', 'must-fail', '看数后临时发明术语分组', (d) => {
  v63Base(d);
  const premises = ['H-0090 predicts a contact double difference larger than the negative controls'];
  const conclusion = 'the contact group difference is larger than the negative control difference';
  writeJson(d, 'inferences/IN-0099.json', {
    schema: 'drwho.inference.v1',
    inference_id: 'IN-0099',
    campaign_id: V63_CAMP,
    premises,
    conclusion,
    derivation_hash: sha256(canonical({ premises, conclusion })),
    evidence_refs: [],
    status: 'verified',
    grouping_terms_used: ['heartburn', 'flatulence'],
  });
}, /unregistered_post_hoc_grouping/);
add('V63-09', 'must-fail', '同源同对比重复签发双号护照', (d) => {
  seedV63Evidence(d);
  v63Base(d);
  v63Passport(d, { claim_id: 'CL-0200' });
  v63Passport(d, { claim_id: 'CL-0201' });
}, /duplicate_contrast_passport/);
add('V63-10', 'must-fail', '二次提取静默抹除源元数据缺陷', (d) => {
  seedV63Evidence(d);
  v63Base(d, { recon: { anomalies: ['interventionModel SINGLE_GROUP contradicts the 6 arm groups'] } });
  v63Passport(d, { claim_id: 'CL-0200', inherited_anomalies: [] });
}, /dropped_source_anomaly_warning/);

/* ---------------- v6.4 fixtures（显式臂序 / 分桶字典 / 锁前盲审 / TOOL-0004 / 源内审计） ---------------- */
const V64_CAMP = 'TEST-V64';
const V64_DS = 'NCT00000064';

function v64Space(dir) {
  const doc = {
    schema: 'drwho.construction_space.v1', space_id: 'SP-0003', domain_id: 'clinical_rct',
    topic: 'v6.4 contract fixture space', updated_at: '2026-11-28T00:00:00Z',
    axes: [
      { axis_id: 'A1', name: 'route', orthogonality_rationale: 'route is independent of the response layer', levels: ['film', 'lozenge'] },
      { axis_id: 'A2', name: 'layer', orthogonality_rationale: 'layer is independent of route', levels: ['oral contact', 'systemic'] },
      { axis_id: 'A3', name: 'host', orthogonality_rationale: 'host tolerance is independent of both', levels: ['naive', 'smoker'] },
    ],
    cells: Array.from({ length: 6 }, (_, i) => ({
      cell_id: `C0${i + 1}`, coordinates: { A1: i % 2 ? 'film' : 'lozenge', A2: 'oral contact', A3: 'smoker' },
      status: 'unexplored_blank', high_value: false, summary: 'fixture cell',
    })),
  };
  writeJson(dir, 'map/spaces/SP-0003.json', doc);
}
function v64Commitment(dir, over = {}) {
  const doc = {
    schema: 'drwho.commitment.v1', schema_version: 2, commitment_id: 'C-0101', campaign_id: V64_CAMP,
    domain_id: 'clinical_rct', space_ref: 'SP-0003', jump_ref: 'JP-0004', study_mode: 'retrospective_reanalysis',
    targeted_cells: ['C01'], parked_high_value_cells: [], targeted_datasets: [V64_DS],
    phase: 2, created_at: '2026-11-28T00:00:00Z', goal_id: 'goal-test-v64',
    public_question: 'Does the film reduce oral contact events relative to the lozenge at equal systemic exposure?',
    hard_core: ['explicit arm order must be compiled, not typed as bare signs'],
    falsifiers: ['if film does not reduce oral contact events, the local contact story fails'],
    status: 'open', ...over,
  };
  writeJson(dir, 'ledger/commitments/C-0101.json', doc);
}
const v64Score = (c) => Number((c.V_voi * c.S_leverage * c.P_prior * (c.F_recon / c.C_compute)).toFixed(6));
function v64Jump(dir) {
  const base = [
    { question_id: 'Q1', operator: 'J2_boundary_bypass', target_cells: ['C01'], question_text: 'does short contact film lower oral events than lozenge', decision_stake: 'route advice', prior_basis: 'contact time', V_voi: 0.9, S_leverage: 0.9, P_prior: 0.6, F_recon: 1, C_compute: 1, disposition: 'selected_primary' },
    { question_id: 'Q2', operator: 'J1_crack_refraction', target_cells: ['C01'], question_text: 'does baseline tolerance gate the film-lozenge gap', decision_stake: 'host stratification', prior_basis: 'receptor tolerance', V_voi: 0.7, S_leverage: 0.7, P_prior: 0.5, F_recon: 0, C_compute: 1, disposition: 'pruned_zero_recon' },
    { question_id: 'Q3', operator: 'J3_bridge_projection', target_cells: ['C02'], question_text: 'does buccal AUC predict the oral event gap', decision_stake: 'mechanism test', prior_basis: 'exposure bridge', V_voi: 0.8, S_leverage: 0.8, P_prior: 0.5, F_recon: 1, C_compute: 2, disposition: 'parked_frontier' },
    { question_id: 'Q4', operator: 'J4_voi_challenger', target_cells: ['C03'], question_text: 'does film taste better than lozenge', decision_stake: 'no clinical decision', prior_basis: 'trivial preference', V_voi: 0.2, S_leverage: 0.2, P_prior: 0.5, F_recon: 1, C_compute: 1, disposition: 'rejected_low_voi' },
    { question_id: 'Q5', operator: 'J2_boundary_bypass', target_cells: ['C04'], question_text: 'does swallowing volume explain the residual gap', decision_stake: 'mechanism', prior_basis: 'salivary swallowing', V_voi: 0.85, S_leverage: 0.8, P_prior: 0.55, F_recon: 1, C_compute: 2, disposition: 'parked_frontier' },
    { question_id: 'Q6', operator: 'J1_crack_refraction', target_cells: ['C05'], question_text: 'does the 30 minute tail differ between film and lozenge', decision_stake: 'dosing advice', prior_basis: 'time curve', V_voi: 0.8, S_leverage: 0.7, P_prior: 0.5, F_recon: 1, C_compute: 1.5, disposition: 'parked_frontier' },
  ];
  const doc = {
    schema: 'drwho.jump_portfolio.v1', jump_id: 'JP-0004', campaign_id: V64_CAMP, space_ref: 'SP-0003', recon_ref: 'test-v64-recon',
    generated_at: '2026-11-28T00:00:00Z', covered_operators: ['J1_crack_refraction', 'J2_boundary_bypass', 'J3_bridge_projection', 'J4_voi_challenger'],
    candidates: base.map((c) => ({ ...c, expected_jump_score: v64Score(c) })), selected_question_id: 'Q1',
  };
  writeJson(dir, 'ledger/jumps/JP-0004.json', doc);
}
function v64Recon(dir, opts = {}) {
  const record = {
    dataset_id: V64_DS, design_metadata: 'RANDOMIZED / OPEN', total_enrollment_or_rows: 321,
    arm_or_series_labels: ['Film', 'Lozenge'], available_covariate_headers: ['Age', 'Sex'],
    endpoint_terms_present: ['Nausea', 'Hiccups', 'Throat irritation'],
    adverse_event_terms_present: [
      { term: 'Nausea', organ_system: 'Gastrointestinal disorders' },
      { term: 'Hiccups', organ_system: 'Respiratory, thoracic and mediastinal disorders' },
      { term: 'Throat irritation', organ_system: 'Respiratory, thoracic and mediastinal disorders' },
    ],
    outcome_measures_headers: [{ title: 'Craving relief', measure_type: 'MEAN', param_type: 'MEAN', time_frame: '0-30 min' }],
    participant_flow_headers: { has_flow_module: true, drop_withdraw_reasons_listed: ['Adverse event'] },
    reporting_threshold_meta: 'frequencyThreshold=1', design_anomalies_noted: [],
  };
  if (opts.extraDataset) {
    record.extra = true;
  }
  const records = [record];
  if (opts.extraDataset) {
    records.push({
      dataset_id: 'NCT00000065', design_metadata: 'RANDOMIZED / OPEN', total_enrollment_or_rows: 100,
      arm_or_series_labels: ['Film', 'Lozenge'], available_covariate_headers: ['Age'],
      endpoint_terms_present: ['Nausea'], adverse_event_terms_present: [{ term: 'Nausea', organ_system: 'Gastrointestinal disorders' }],
      outcome_measures_headers: [{ title: 'Craving', measure_type: 'MEAN', param_type: 'MEAN', time_frame: '0-30 min' }],
      participant_flow_headers: { has_flow_module: false, drop_withdraw_reasons_listed: [] },
      reporting_threshold_meta: 'frequencyThreshold=1', design_anomalies_noted: [],
    });
  }
  const doc = {
    schema: 'drwho.recon_snapshot.v2', schema_version: 2, recon_id: 'test-v64-recon', campaign_id: V64_CAMP,
    inspected_at: '2026-11-28T00:00:00Z', outcome_counts_inspected: false,
    scope_note: 'headers only; no per-arm counts were read', records,
  };
  if (opts.missingOutcomeHeaders) delete doc.records[0].outcome_measures_headers;
  writeJson(dir, 'sources/recon/test-v64-recon.json', doc);
  const t = new Date('2026-11-27T20:00:00Z');
  fs.utimesSync(path.join(dir, 'sources/recon/test-v64-recon.json'), t, t);
}
function v64Hypothesis(over = {}) {
  const base = {
    id: 'H-0092', statement: '口含膜比含片减少口腔接触事件，因为短接触减少唾液吞咽入胃。',
    role: 'contender',
    preds: [
      { regime_id: 'R1', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'Film has fewer oral events than lozenge.' },
      { regime_id: 'R2', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'Film has a lower craving AUC tail than lozenge.' },
    ],
  };
  const x = { ...base, ...over };
  const specs = (x.specs || [
    { id: `${x.id}-F1`, predicate: 'Film oral event rate is not lower than lozenge', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast' },
  ]).map((s) => ({ decision_rule: { metric: 'rd', baseline_or_null: '0', operator: 'ci_excludes_null', threshold: 0, uncertainty_gate: 'ci95_excludes_threshold' }, ...s }));
  return {
    schema: 'drwho.hypothesis.v3', schema_version: 3, hypothesis_id: x.id, campaign_id: V64_CAMP,
    domain_id: 'clinical_rct', role_in_set: x.role, testability: 'testable', statement: x.statement,
    system_and_unit: 'trial arm × event term', generative_mechanism: 'longer buccal contact increases salivary swallowing of nicotine',
    boundary_and_modulator: { modulator: 'contact time', switching_condition: 'when contact time goes to zero the local term vanishes' },
    observable_signature: 'film has fewer oral contact events than lozenge at similar systemic exposure',
    domain_slots: { exposure_and_route: 'oral film vs lozenge', comparator_and_blinding: 'open label active comparator', biological_pathway: 'local contact and salivary swallowing', endpoint_window: 'acute 5 day window' },
    matrix_predictions: x.preds,
    falsifiers: ['film oral event rate is not lower than lozenge'],
    falsifier_specs: specs,
    falsifier_hash: sha256(canonical(specs)),
  };
}
function v64Matrix(dir, opts = {}) {
  const ds2 = { dataset_id: 'NCT00000065', zero_cell_rule: 'exclude_zero_cells', negative_control_terms: [], term_assignments: [{ term: 'Nausea', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'mouth and throat contact surface' }], excluded_with_reason: [] };
  const body = {
    schema: 'drwho.discrimination_matrix.v3', schema_version: 3, matrix_id: 'DM-TEST-V64', campaign_id: V64_CAMP,
    domain_id: 'clinical_rct', draft_count: 6, draft_refs: ['HD-0001', 'HD-0002', 'HD-0003', 'HD-0004', 'HD-0005', 'HD-0006'],
    covered_draft_slots: ['mainstream', 'counter_consensus', 'unit_shift', 'artifact_or_selection'],
    datasets_grouping: [
      {
        dataset_id: V64_DS, zero_cell_rule: 'haldane_anscombe_0_5', negative_control_terms: ['Headache'],
        term_assignments: [
          { term: 'Nausea', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'mouth and throat contact surface' },
          { term: 'Throat irritation', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'pharyngeal contact surface' },
        ],
        excluded_with_reason: [{ term: 'Hiccups', reason: 'phrenic reflex, not a direct mucosal contact event' }],
      },
      ...(opts.extraDataset ? [ds2] : []),
    ],
    regimes: [
      { regime_id: 'R1', dataset_id: V64_DS, exposed_arm: 'Film', comparator_arm: 'Lozenge', metric_kind: 'binary_event_rate', description: 'oral event rate', reachability: 'exists_now' },
      { regime_id: 'R2', dataset_id: V64_DS, exposed_arm: 'Film', comparator_arm: 'Lozenge', metric_kind: 'time_curve_auc', description: 'craving AUC', reachability: 'exists_now' },
      ...(opts.extraDataset ? [{ regime_id: 'R3', dataset_id: 'NCT00000065', exposed_arm: 'Film', comparator_arm: 'Lozenge', metric_kind: 'binary_event_rate', description: 'extra trial', reachability: 'exists_now' }] : []),
    ],
    rows: [
      { hypothesis_id: 'H-0092', predictions: ['-', '-', ...(opts.extraDataset ? ['0'] : [])], cell_orders: ['exposed_lt_comparator', 'exposed_lt_comparator', ...(opts.extraDataset ? ['indistinguishable'] : [])] },
      { hypothesis_id: 'H-0093', predictions: ['+', '+', ...(opts.extraDataset ? ['0'] : [])], cell_orders: ['exposed_gt_comparator', 'exposed_gt_comparator', ...(opts.extraDataset ? ['indistinguishable'] : [])] },
    ],
    prediction_semantics: 'exposed_lt_comparator = film lower than lozenge',
    ...(opts.matrixOver || {}),
  };
  delete body.matrix_hash;
  writeJson(dir, 'hypotheses/matrices/DM-TEST-V64.json', { ...body, matrix_hash: sha256(canonical(body)) });
}
function v64HFiles(dir, opts = {}) {
  const p1 = v64Hypothesis(opts.h1 || {});
  const p2 = v64Hypothesis({ id: 'H-0093', role: 'null_or_artifact', statement: '口含膜与含片的口腔事件差别是开放标签报告偏倚造成。', preds: [{ regime_id: 'R1', expected_order: 'exposed_gt_comparator', plain_direction_sentence: 'Film reports more oral events than lozenge.' }, { regime_id: 'R2', expected_order: 'exposed_gt_comparator', plain_direction_sentence: 'Film has a higher craving tail than lozenge.' }], specs: [{ id: 'H-0093-F1', predicate: 'Film oral event rate is not higher than lozenge', reachability: 'exists_now', evidence_mode: 'A_counterfactual_contrast' }], ...(opts.h2 || {}) });
  if (opts.dropDecisionRule) delete p1.falsifier_specs[0].decision_rule;
  writeJson(dir, 'hypotheses/H-0092.json', p1);
  writeJson(dir, 'hypotheses/H-0093.json', p2);
}
function v64PF(dir) {
  const h = (p) => sha256(fs.readFileSync(path.join(dir, p), 'utf8'));
  const doc = {
    schema: 'drwho.prefreeze_review.v1', review_id: 'PF-TEST-V64', campaign_id: V64_CAMP,
    reviewer_role: 'PreFreezeAuditor', reviewed_at: '2026-11-27T22:00:00Z',
    checked_hashes: {
      recon_sha256: h('sources/recon/test-v64-recon.json'),
      commitment_sha256: h('ledger/commitments/C-0101.json'),
      matrix_sha256: h('hypotheses/matrices/DM-TEST-V64.json'),
      hypotheses_sha256: { 'H-0092': h('hypotheses/H-0092.json'), 'H-0093': h('hypotheses/H-0093.json') },
    },
    checks: {
      prose_vs_matrix_direction_match: 'pass', exhaustive_recon_term_partition: 'pass',
      quantitative_decision_rules_bound: 'pass', intra_source_outcome_headers_accounted: 'pass',
    },
    verdict: 'ready_to_freeze', notes: ['fixture'],
  };
  writeJson(dir, 'judge/prefreeze-reviews/PF-TEST-V64.json', doc);
  const t = new Date('2026-11-27T22:00:00Z');
  fs.utimesSync(path.join(dir, 'judge/prefreeze-reviews/PF-TEST-V64.json'), t, t);
}
function v64PreFreeze(dir, opts = {}) {
  setBoard(dir, {
    campaign_id: V64_CAMP, domain_id: 'clinical_rct', requires_scout: false,
    degraded_single_model: true, degraded_single_model_ref: 'D-0014', open_debts: ['D-0014'],
    tasks: [], settlements: [], state: 'open', next_task: null,
  });
  v64Space(dir);
  v64Commitment(dir, opts.commitment || {});
  v64Jump(dir);
  v64Recon(dir, opts.recon || {});
  writeDraftPool(dir, V64_CAMP);
  v64Matrix(dir, opts.matrix || {});
  v64HFiles(dir, opts.hyp || {});
  v64PF(dir);
}
function v64Freeze(dir) {
  const proc = runNode(dir, 'historian.mjs', ['freeze-campaign', V64_CAMP]);
  if (proc.status !== 0) return null;
  return readEvents(dir).filter((ev) => ev && ev.type === 'campaign-freeze').slice(-1)[0] || null;
}
function v64Base(dir, opts = {}) {
  v64PreFreeze(dir, opts);
  return v64Freeze(dir);
}
function v64Kill(dir, over = {}) {
  const result = { did_positive: true, did: 0.1, event_total_film: 6, event_total_lozenge: 28 };
  writeJson(dir, 'kills/recompute-K0099.json', result);
  const doc = {
    schema: 'drwho.kill.v5', schema_version: 5, kill_id: 'K-0099', campaign_id: V64_CAMP,
    domain_id: 'clinical_rct', target: 'H-0092', verdict: 'survive', findings: [],
    checks: { artifact: { verdict: 'pass' }, omission: { verdict: 'pass' }, placebo_and_blinding: { verdict: 'pass' }, exposure_matching: { verdict: 'pass' }, intra_source_completeness: { verdict: 'pass' } },
    kill_rate: { hypotheses_killed: 0, testable_hypotheses_total: 2, testable_hypothesis_ids: ['H-0092', 'H-0093'], excluded_untestable_ids: [], rate: 0 },
    recomputed: { did_positive: true, did: 0.1 }, recompute_result_path: 'kills/recompute-K0099.json',
    script_hash: hex(1), result_hash: hex(2), ...over,
  };
  writeJson(dir, 'kills/K-0099.json', doc);
  return doc;
}

add('V64-01', 'must-fail', '假说卡与矩阵预测方向自相矛盾', (d) => {
  v64Base(d, { hyp: { h1: { preds: [{ regime_id: 'R1', expected_order: 'exposed_gt_comparator', plain_direction_sentence: 'Film reports more oral events.' }, { regime_id: 'R2', expected_order: 'exposed_lt_comparator', plain_direction_sentence: 'Film has lower AUC.' }] } } });
}, /contract_direction_conflict/);
add('V64-02', 'must-fail', '矩阵声明的对比臂名不在探路表头中', (d) => {
  v64Base(d);
  const p = path.join(d, 'hypotheses/matrices/DM-TEST-V64.json');
  const dm = JSON.parse(fs.readFileSync(p, 'utf8'));
  dm.regimes[0].exposed_arm = 'Film2';
  const { matrix_hash: _omit, ...body } = dm;
  writeJson(d, 'hypotheses/matrices/DM-TEST-V64.json', { ...body, matrix_hash: sha256(canonical(body)) });
}, /arm_label_not_in_recon/);
add('V64-03', 'must-fail', '承诺卡挂起 B 试验却偷偷塞进矩阵', (d) => {
  v64Base(d, { recon: { extraDataset: true }, matrix: { extraDataset: true } });
}, /untargeted_dataset_in_matrix/);
add('V64-04', 'must-fail', '先写完判别矩阵后补交探路快照', (d) => {
  v64Base(d);
  const later = Date.now() / 1000 + 120;
  fs.utimesSync(path.join(d, 'sources/recon/test-v64-recon.json'), later, later);
}, /recon_postdates_matrix/);
add('V64-05', 'must-fail', '探路表头术语未 100% 入桶交代', (d) => {
  v64Base(d);
  const p = path.join(d, 'sources/recon/test-v64-recon.json');
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.records[0].adverse_event_terms_present.push({ term: 'Epigastric discomfort', organ_system: 'Gastrointestinal disorders' });
  writeJson(d, 'sources/recon/test-v64-recon.json', r);
}, /unaccounted_recon_endpoint_term/);
add('V64-06', 'must-fail', '未通过锁前契约盲审强行冻结', (d) => {
  v64Base(d);
  fs.rmSync(path.join(d, 'judge/prefreeze-reviews/PF-TEST-V64.json'));
}, /missing_or_failed_prefreeze_review/);
add('V64-07', 'must-fail', '证伪器缺少定量统计判决规则', (d) => {
  v64Base(d, { hyp: { dropDecisionRule: true } });
}, /decision_rule/);
add('V64-08', 'must-fail', '探路快照剪丢主疗效表头', (d) => {
  v64Base(d, { recon: { missingOutcomeHeaders: true } });
}, /outcome_measures_headers/);
add('V64-09', 'must-fail', '红队漏做同源模块漏挖审计', (d) => {
  v64Base(d);
  const k = v64Kill(d);
  delete k.checks.intra_source_completeness;
  writeJson(d, 'kills/K-0099.json', k);
}, /intra_source_completeness/);
add('V64-10', 'must-fail', '红队手抄复算摘要与真实结果不符', (d) => {
  v64Base(d);
  v64Kill(d, { recomputed: { did_positive: false, did: 0.1 } });
}, /hand_authored_recompute_mismatch/);

/* ---------------- v6.4.1 fixtures（字典单轨 / v3 推导词表 / 真实签票 / 工具实质核验） ---------------- */
function v64AddLegacyDictionary(dir) {
  const p = path.join(dir, 'hypotheses/matrices/DM-TEST-V64.json');
  const dm = JSON.parse(fs.readFileSync(p, 'utf8'));
  dm.operational_grouping_spec = {
    zero_cell_rule: 'haldane_anscombe_0_5',
    negative_control_terms: ['Headache'],
    term_assignments: [
      { term: 'Nausea', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'mouth and throat contact surface' },
      { term: 'Throat irritation', assigned_group: 'oral_contact', anatomical_or_structural_basis: 'pharyngeal contact surface' },
    ],
  };
  const { matrix_hash: _drop, ...body } = dm;
  writeJson(dir, 'hypotheses/matrices/DM-TEST-V64.json', { ...body, matrix_hash: sha256(canonical(body)) });
}
function v64Inference(dir, terms) {
  const premises = ['H-0092 predicts an oral-contact double difference larger than the negative controls'];
  const conclusion = 'the oral-contact group difference is larger than the negative control difference';
  writeJson(dir, 'inferences/IN-0099.json', {
    schema: 'drwho.inference.v1', inference_id: 'IN-0099', campaign_id: V64_CAMP,
    premises, conclusion,
    derivation_hash: sha256(canonical({ premises, conclusion })),
    evidence_refs: [], grouping_terms_used: terms, status: 'verified',
  });
}

add('V641-01', 'must-fail', 'v3 矩阵偷带第二套旧分组字典', (d) => {
  v64PreFreeze(d);
  v64AddLegacyDictionary(d);
}, /dual_grouping_dictionary/);
add('V641-02', 'must-fail', 'v3 推导引用已在排除表中的术语', (d) => {
  v64PreFreeze(d);
  v64Inference(d, ['Hiccups']);
}, /unregistered_post_hoc_grouping/);
add('V641-03', 'freeze-reject', '真实 freeze-campaign 拒绝无 PF 的签名', (d) => {
  v64PreFreeze(d);
  fs.rmSync(path.join(d, 'judge/prefreeze-reviews/PF-TEST-V64.json'));
}, /missing_or_failed_prefreeze_review/);
add('V641-04', 'freeze-reject', '真实 freeze-campaign 拒绝 H↔DM 方向冲突', (d) => {
  v64PreFreeze(d);
  const p = path.join(d, 'hypotheses/H-0092.json');
  const h = JSON.parse(fs.readFileSync(p, 'utf8'));
  h.matrix_predictions[0].expected_order = 'exposed_gt_comparator';
  writeJson(d, 'hypotheses/H-0092.json', h);
  v64PF(d);
}, /contract_direction_conflict/);
add('V641-05', 'freeze-reject', '真实 freeze-campaign 拒绝未承诺数据集', (d) => {
  v64PreFreeze(d, { recon: { extraDataset: true }, matrix: { extraDataset: true } });
}, /untargeted_dataset_in_matrix/);
add('V641-06', 'freeze-reject', '真实 freeze-campaign 拒绝 v3 双字典', (d) => {
  v64PreFreeze(d);
  v64AddLegacyDictionary(d);
  v64PF(d);
}, /dual_grouping_dictionary/);
add('V641-07', 'freeze-pass', '真实 freeze-campaign 对干净单轨 v3 契约签票', (d) => {
  v64PreFreeze(d);
}, null);
add('V641-08', 'must-fail', '已登记工具卡源码哈希与文件不符', (d) => {
  v64Base(d);
  registerTool(d);
  const p = path.join(d, 'tools/cards/TOOL-0001.json');
  const card = JSON.parse(fs.readFileSync(p, 'utf8'));
  card.artifact.sha256 = hex(9);
  writeJson(d, 'tools/cards/TOOL-0001.json', card);
}, /tool_artifact_hash_mismatch/);
add('V641-09', 'must-fail', '卡片版本与源码导出版本不一致', (d) => {
  v64Base(d);
  registerTool(d);
  const artifactRel = 'tools/sandbox/tool-0001-fixture.mjs';
  writeText(d, artifactRel, "export const VERSION = '2.0.0';\n");
  const p = path.join(d, 'tools/cards/TOOL-0001.json');
  const card = JSON.parse(fs.readFileSync(p, 'utf8'));
  card.artifact.sha256 = sha256(fs.readFileSync(path.join(d, artifactRel), 'utf8'));
  writeJson(d, 'tools/cards/TOOL-0001.json', card);
}, /tool_version_drift/);
add('V641-10', 'must-fail', '校准报告文件缺失仍声称通过', (d) => {
  v64Base(d);
  registerTool(d);
  fs.rmSync(path.join(d, 'tools/calibration/TOOL-0001-fixture-report.json'));
}, /calibration_report missing on disk/);
add('V641-11', 'must-fail', '工具有效域与结果结构不匹配', (d) => {
  v64Base(d);
  verifiedEvidence(d);
  const resultPath = path.join(d, 'evidence/_fixture-CL-9901-result.json');
  writeText(d, 'evidence/_fixture-CL-9901-result.json', JSON.stringify({ tool_id: 'TOOL-0004', auc_a: 1, auc_diff: 2 }) + '\n');
  const p = path.join(d, 'evidence/CL-9901.json');
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  doc.recompute.result_hash = sha256(fs.readFileSync(resultPath, 'utf8'));
  writeJson(d, 'evidence/CL-9901.json', doc);
}, /tool_validity_domain_mismatch/);
add('V641-12', 'bootstrap', '便携初始化必须预建 inferences 与合法作用域', () => {}, null);
add('ARCH-T11-freeze-idempotency', 'freeze-idempotent', '同字节重复冻结必须幂等且不追加事件', (d) => {
  v64PreFreeze(d);
}, null);
add('ARCH-T11-freeze-conflict', 'freeze-conflict', '已签票据字节被改后不得覆盖或重签', (d) => {
  v64PreFreeze(d);
}, null);

/* ---------------- v7 / PR-07A：主干闭环与 v3 护照闸门 ---------------- */
add('V7A-01', 'bootstrap', 'init-workspace 必须保留 v2 registry 快照（entries/epoch）', () => {}, null);
add('V7A-02', 'cli-expect', '通用 append 不得伪造 campaign-freeze', (d) => {
  writeJson(d, 'writing/fake-freeze.json', { fake: true });
}, { script: 'historian.mjs', args: ['append', 'campaign-freeze', 'writing/fake-freeze.json'], expectExit: 2, expect: /internal-only/ });
add('V7A-03', 'cli-expect', '通用 append 不得伪造 recon-sealed', (d) => {
  writeJson(d, 'writing/fake-recon.json', { fake: true });
}, { script: 'historian.mjs', args: ['append', 'recon-sealed', 'writing/fake-recon.json'], expectExit: 2, expect: /internal-only/ });
add('V7A-08', 'cli-expect', 'probe-freeze-* 公开预注册入口必须保留', (d) => {
  writeJson(d, 'writing/probe-design.json', { probe: 'fixture' });
}, { script: 'historian.mjs', args: ['append', 'probe-freeze-4x', 'writing/probe-design.json'], expectExit: 0, expect: /appended seq=/ });
add('V7A-04', 'must-fail', 'v3 护照重复 contrast_key 必须判红', (d) => {
  seedV641Campaign(d);
  addV3Passport(d, { claimId: 'CL-9901' });
  addV3Passport(d, { claimId: 'CL-9902' });
}, /duplicate_contrast_passport/);
add('V7A-05', 'must-fail', 'v3 护照丢失继承设计异常必须判红', (d) => {
  seedV641Campaign(d);
  addV3Passport(d, { claimId: 'CL-9901' });
  applyV3Tamper(d, 'dropped_anomaly');
}, /dropped_source_anomaly_warning/);
add('V7A-06', 'must-fail', 'v3 前瞻护照抓取时间早于冻结必须判红', (d) => {
  seedV641Campaign(d);
  const doc = addV3Passport(d, { claimId: 'CL-9901' });
  applyV3Tamper(d, 'prospective_before_freeze');
  if (!doc.contrast_key) throw new Error('fixture passport missing contrast_key');
}, /temporal_honesty_violation/);
add('V7A-07', 'must-fail', 'v3 前瞻护照重算结果 mtime 早于冻结必须判红', (d) => {
  seedV641Campaign(d);
  const doc = addV3Passport(d, { claimId: 'CL-9901' });
  writeText(d, 'evidence/e2e-result.json', '{"fixture":true}\n');
  const resultPath = path.join(d, 'evidence/e2e-result.json');
  const scriptPath = path.join(d, 'evidence/recompute-e2e.mjs');
  fs.writeFileSync(scriptPath, '// fixture recompute\n', 'utf8');
  doc.recompute = {
    script_path: 'evidence/recompute-e2e.mjs', script_hash: sha256(fs.readFileSync(scriptPath, 'utf8')),
    result_path: 'evidence/e2e-result.json', result_hash: sha256(fs.readFileSync(resultPath, 'utf8')),
  };
  fs.utimesSync(resultPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  writeJson(d, 'evidence/CL-9901.json', doc);
}, /temporal_honesty_violation/);

/* ---------------- v7 / PR-07B：kill v6 七态判定 ---------------- */
const WIDE = { hypothesis_id: 'H-0001', spec_id: 'F-1', regime_id: 'R1', primary: true, theta_hat: -6.5, ci_low: -18.51, ci_high: 5.51, unit: 'g/m2', polarity: 'lower_is_better', predicted: 'benefit', null_band: { delta0: 1, delta1: 2 }, reachability: 'exists_now' };
const REFUTED_DIR = { hypothesis_id: 'H-0002', spec_id: 'F-2', regime_id: 'R9', primary: true, theta_hat: 3.9, ci_low: 0.32, ci_high: 7.48, unit: 'mg/L', polarity: 'lower_is_better', predicted: 'benefit', null_band: { delta0: 0.25, delta1: 0.5 }, reachability: 'exists_now' };

function v7KillCard(dir, inputs, { boundary = false, tweak = null, skipSnapshot = false } = {}) {
  // 清掉测试基座自带的 T-* 任务卡，使 board.tasks=[] 与 team/tasks 投影一致。
  const tasksDir = path.join(dir, 'team/tasks');
  if (fs.existsSync(tasksDir)) {
    for (const name of fs.readdirSync(tasksDir)) {
      if (/^T-[0-9]{4}\.json$/.test(name)) fs.rmSync(path.join(tasksDir, name), { force: true });
    }
  }
  // 在 create-governance/freeze 之前放宽夹具内 kill 版本白名单（只改工作区副本，不动引擎策略），
  // 这样 governance 与冻结票据绑定的是放宽后的字节，不会触发 mutated_after_campaign_freeze。
  const policyPath = path.join(dir, 'policies/full-v641.json');
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  policy.accepted_versions.kill = [...new Set([...(policy.accepted_versions.kill || []), 6])];
  fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2) + '\n', 'utf8');
  const releasePath = path.join(dir, 'release/manifest.json');
  const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
  const entry = (release.files || []).find((f) => f.path === 'policies/full-v641.json');
  if (entry) {
    entry.bytes_sha256 = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(policyPath)).digest('hex');
    fs.writeFileSync(releasePath, JSON.stringify(release, null, 2) + '\n', 'utf8');
  }
  seedV641Campaign(dir);
  const snap = skipSnapshot ? null : computeRateSnapshot(inputs);
  const doc = {
    schema: 'drwho.kill.v5', schema_version: 6, kill_id: 'K-0099', campaign_id: 'P99-test',
    domain_id: 'clinical_rct', target: 'H-0001', verdict: 'kill', findings: [],
    checks: {
      artifact: { verdict: 'pass' },
      omission: { verdict: 'pass' },
      placebo_and_blinding: { verdict: 'weaken' },
      exposure_matching: { verdict: 'weaken' },
      intra_source_completeness: { verdict: 'pass' },
    },
    kill_rate: { testable_hypotheses_total: 1, hypotheses_killed: 1, rate: 1 },
    recomputed: { fixture: 1 },
    recompute_result_path: 'kills/recompute-K0099.json',
    decision_inputs: inputs,
    hypothesis_states: snap ? snap.states : {},
    discriminative_rates: snap ? { formula_version: 2, contrast: snap.contrast, hypothesis: snap.hypothesis } : { formula_version: 2, contrast: { not_estimable: true }, hypothesis: { not_estimable: true } },
    boundary_refs: boundary ? ['B-0001'] : [],
  };
  if (tweak) tweak(doc, snap);
  writeJson(dir, 'kills/K-0099.json', doc);
  writeJson(dir, 'kills/recompute-K0099.json', { fixture: 1 });
  if (boundary) {
    writeJson(dir, 'map/boundaries/B-0001.json', {
      schema: 'drwho.boundary.v1', boundary_id: 'B-0001', boundary_class: 'sample_size_wall',
      affected_hypotheses: [{ hypothesis_id: 'H-0001', relation: 'blocks', impact: 'wide CI; underpowered' }],
    });
  }
  return doc;
}

add('V7B-01', 'must-pass', '宽 CI 判 inconclusive 且不虚增击杀率；高信噪比反向判 refuted', (d) => {
  v7KillCard(d, [WIDE, REFUTED_DIR], { boundary: true });
}, null);
add('V7B-04', 'must-fail', 'inconclusive 未落样本量墙边界卡必须判红', (d) => {
  v7KillCard(d, [WIDE], { boundary: false });
}, /inconclusive_underpowered but no sample_size_wall/);
add('V7B-05', 'must-fail', 'hypothesis_states 手写与 decision_inputs 聚合不符', (d) => {
  v7KillCard(d, [WIDE, REFUTED_DIR], { boundary: true, tweak: (doc) => { doc.hypothesis_states = { 'H-0001': { state: 'corroborated' }, 'H-0002': { state: 'corroborated' } }; } });
}, /hypothesis_state mismatch/);
add('V7B-06', 'must-fail', '宽 CI 被自报为 refuted_directional', (d) => {
  v7KillCard(d, [{ ...WIDE, contrast_state: 'refuted_directional' }, REFUTED_DIR], { boundary: true });
}, /contrast_state mismatch/);
add('V7B-13', 'must-fail', 'parked 对比必须绑定 PR 账本', (d) => {
  v7KillCard(d, [{ ...WIDE, reachability: 'future_dated' }, REFUTED_DIR], { boundary: true });
}, /parked contrast .* needs parked_refs/);

/* ---------------- v7 / PR-09–10：JP v2 / SP v2 / recon v3 闸门 ---------------- */
add('V7D-01', 'must-pass', '合法 JP v2 + SP v2 + recon v3 夹具通过判卷', (d) => {
  seedV7Artifacts(d);
}, null);
add('V7D-02', 'must-fail', 'DIGR 数值手改必须判红', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  jp.candidates[0].eigr = Number(jp.candidates[0].eigr) + 0.01;
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /eigr_mismatch/);
add('V7D-03', 'must-fail', 'cell_refine 父格必须在演化前状态中存在', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'map/spaces/SP-0001.json');
  const sp = JSON.parse(fs.readFileSync(p, 'utf8'));
  sp.evolution_log[0].parent_cell_id = 'C99';
  writeJson(d, 'map/spaces/SP-0001.json', sp);
}, /cell_refine_parent_missing/);
add('V7D-04', 'must-fail', 'denom_by_outcome 端点必须是 recon 表头', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'sources/recon/v7-recon.json');
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.records[0].denom_by_outcome[0].endpoint_header = 'Not a header';
  writeJson(d, 'sources/recon/v7-recon.json', r);
}, /denom_by_outcome endpoint .* is not an outcome header/);
add('V7D-05', 'must-fail', 'prior_sd_reference 的 source 必须 fetched 且锚定', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'sources/recon/v7-recon.json');
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.records[0].prior_sd_reference[0].text_span_anchor = 'not in the source text';
  writeJson(d, 'sources/recon/v7-recon.json', r);
}, /text_span_anchor is not a verbatim substring/);
add('V7D-06', 'must-fail', '被剪枝候选不得被选为主攻', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  const victim = jp.candidates.find((c) => c.question_id !== jp.selected_question_id);
  victim.f_recon = 0;
  victim.disposition = 'selected_primary';
  jp.candidates.forEach((c) => { if (c !== victim) c.disposition = 'parked_frontier'; });
  jp.selected_question_id = victim.question_id;
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /pruned|selected_question_id/);
add('V7D-07', 'must-fail', 'divergence 文件哈希不符', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  jp.divergence_sha256 = 'sha256:' + '0'.repeat(64);
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /divergence_sha256_mismatch/);
add('V7D-08', 'must-fail', 'divergence 未覆盖全部草稿符号', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/v7-divergence.json');
  const div = JSON.parse(fs.readFileSync(p, 'utf8'));
  div.questions[0].signs.pop();
  writeJson(d, 'ledger/jumps/v7-divergence.json', div);
  const jpPath = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(jpPath, 'utf8'));
  jp.divergence_sha256 = sha256(fs.readFileSync(p, 'utf8'));
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /missing sign for/);
add('V7D-09', 'must-fail', 'selected 不是非剪枝候选的最高 DIGR', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  const ranked = [...jp.candidates].sort((a, b) => Number(a.eigr) - Number(b.eigr));
  jp.selected_question_id = ranked[0].question_id;
  for (const c of jp.candidates) c.disposition = c.question_id === ranked[0].question_id ? 'selected_primary' : 'parked_frontier';
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /not the highest non-pruned DIGR/);
add('V7D-10', 'must-fail', 'leverage 的 linked_crack_refs 虚增/抹除导致 eigr 不符', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const c of jp.candidates) c.linked_crack_refs = [];
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /eigr_mismatch/);
add('V7D-11', 'must-fail', 'f_recon 非 0/1 必须判红', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  jp.candidates[0].f_recon = 2;
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /f_recon must be 0\/1/);
add('V7D-12', 'must-fail', 'prior_sd_reference 的 source 未抓取必须判红', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'sources/src-0001.json');
  const src = JSON.parse(fs.readFileSync(p, 'utf8'));
  src.source_status = 'blocked';
  writeJson(d, 'sources/src-0001.json', src);
}, /missing or not fetched/);
add('V7D-13', 'must-fail', 'SP 演化 before 状态不链式', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'map/spaces/SP-0001.json');
  const sp = JSON.parse(fs.readFileSync(p, 'utf8'));
  sp.evolution_log.push({
    ...sp.evolution_log[0],
    before: { axis_ids: ['A1', 'A2', 'A3'], cell_ids: ['C99'] },
  });
  writeJson(d, 'map/spaces/SP-0001.json', sp);
}, /space_topology_invalid/);
add('V7-POLICY-03', 'must-fail', 'full-v70 下 v1 JP 必须被版本门拒绝', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  delete jp.schema_version;
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /unsupported_artifact_version.*jump_portfolio|jump_portfolio version/);
add('V7-POLICY-04', 'must-fail', 'full-v70 下 v1 IN 必须被版本门拒绝', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  delete inf.schema_version;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /unsupported_artifact_version.*inference|inference version/);
add('V7B-15', 'must-fail', 'kill v6 比率点估计手改', (d) => {
  v7KillCard(d, [WIDE, REFUTED_DIR], { boundary: true, tweak: (doc) => { doc.discriminative_rates.contrast.point = 0.123; } });
}, /discriminative_rates\.contrast\.point/);
add('V7B-16', 'must-fail', 'kill v6 比率缺 CI 必须判红', (d) => {
  v7KillCard(d, [WIDE, REFUTED_DIR], { boundary: true, tweak: (doc) => { delete doc.discriminative_rates.hypothesis.ci95_low; } });
}, /must carry ci95_low/);
add('V7B-17', 'must-fail', '边界卡类别必须是样本量墙', (d) => {
  v7KillCard(d, [WIDE], { boundary: true });
  const p = path.join(d, 'map/boundaries/B-0001.json');
  const b = JSON.parse(fs.readFileSync(p, 'utf8'));
  b.boundary_class = 'outcome_window_and_endpoint_gap';
  writeJson(d, 'map/boundaries/B-0001.json', b);
}, /no sample_size_wall boundary card/);
add('V7B-18', 'must-fail', 'kill v6 decision_inputs 缺 spec_id', (d) => {
  v7KillCard(d, [WIDE], { boundary: true, tweak: (doc) => { delete doc.decision_inputs[0].spec_id; } });
}, /spec_id/);
add('V7A-11', 'must-fail', 'v3 护照缺 epistemic_role 必须被判红', (d) => {
  seedV641Campaign(d);
  const doc = addV3Passport(d, { claimId: 'CL-9901' });
  delete doc.epistemic_role;
  writeJson(d, 'evidence/CL-9901.json', doc);
}, /epistemic_role/);
add('V7A-12', 'must-fail', 'v3 护照缺 contrast_key 必须被判红', (d) => {
  seedV641Campaign(d);
  const doc = addV3Passport(d, { claimId: 'CL-9901' });
  delete doc.contrast_key;
  writeJson(d, 'evidence/CL-9901.json', doc);
}, /contrast_key/);
add('V7B-19', 'must-fail', 'kill v6 缺 boundary_refs 字段', (d) => {
  v7KillCard(d, [WIDE, REFUTED_DIR], { boundary: true, tweak: (doc) => { delete doc.boundary_refs; } });
}, /boundary_refs/);
add('V7B-20', 'must-fail', 'null_band 的 delta1 必须大于 delta0', (d) => {
  v7KillCard(d, [{ ...WIDE, null_band: { delta0: 2, delta1: 1 } }, REFUTED_DIR], { boundary: true, skipSnapshot: true });
}, /invalid_null_band/);
add('V7B-21', 'must-fail', 'decision_inputs 的 predicted 不得为 non_monotone', (d) => {
  v7KillCard(d, [{ ...WIDE, predicted: 'non_monotone' }, REFUTED_DIR], { boundary: true, skipSnapshot: true });
}, /non_monotone|predicted/);
add('V7D-14', 'must-fail', 'divergence 符号必须是 +\/-\/0', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/v7-divergence.json');
  const div = JSON.parse(fs.readFileSync(p, 'utf8'));
  div.questions[0].signs[0].sign = 'X';
  writeJson(d, 'ledger/jumps/v7-divergence.json', div);
  const jpPath = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(jpPath, 'utf8'));
  jp.divergence_sha256 = sha256(fs.readFileSync(p, 'utf8'));
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /invalid draft sign/);
add('V7D-15', 'must-fail', 'candidate disposition 与重算剪枝状态不符', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  const selected = jp.candidates.find((c) => c.question_id === jp.selected_question_id);
  selected.disposition = 'parked_frontier';
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /should be selected_primary|disposition/);
add('V7D-16', 'must-fail', 'candidate c_compute 不得为 0', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'ledger/jumps/JP-0001.json');
  const jp = JSON.parse(fs.readFileSync(p, 'utf8'));
  jp.candidates[0].c_compute = 0;
  writeJson(d, 'ledger/jumps/JP-0001.json', jp);
}, /c_compute/);
add('V7D-17', 'must-fail', 'divergence 符号必须与 HD 草稿显式方向一致', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'hypotheses/drafts/P99-V7/HD-0001.json');
  const draft = JSON.parse(fs.readFileSync(p, 'utf8'));
  draft.draft_predictions[0].sign = '-';
  writeJson(d, 'hypotheses/drafts/P99-V7/HD-0001.json', draft);
}, /draft_direction_mismatch/);
add('V7D-18', 'must-fail', 'Reader 的 needs_correction 不得为结算放行', (d) => {
  seedV7Artifacts(d);
  writeJson(d, 'writing/review/R-0001.json', {
    schema: 'drwho.review.v1', review_id: 'R-0001', onepager: 'writing/onepager.md',
    recreated: true, verdict: 'needs_correction', confusions: [],
  });
}, /reader verdict=needs_correction/);
add('V7E-17', 'must-fail', 'IN contrast 的 se 必须为正', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.contrasts[0].se = 0;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /se_not_positive|se/);
add('V7E-18', 'must-fail', 'residual 引用不存在的 contrast', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.residuals[0].contrast_id = 'C99';
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /unknown contrast/);
add('V7E-19', 'must-fail', 'IN v2 缺 contrasts 字段', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  delete inf.contrasts;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /contrasts/);
add('V7-POLICY-05', 'must-fail', 'full-v70 下 v2 recon 必须被版本门拒绝', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'sources/recon/v7-recon.json');
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.schema_version = 2;
  writeJson(d, 'sources/recon/v7-recon.json', r);
}, /unsupported_artifact_version.*recon_snapshot|recon_snapshot version/);

/* ---------------- v7 / PR-10：IN v2 残差 / 抗噪 / ECS ---------------- */
add('V7E-01', 'must-pass', '合法 IN v2 + supersedes + ECS progressive 通过判卷', (d) => {
  seedV7ConvergenceArtifacts(d);
}, null);
add('V7E-02', 'must-fail', 'IN v2 info_weight 手改必须判红', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.contrasts[0].info_weight = 0.123;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /info_weight_mismatch/);
add('V7E-03', 'must-fail', 'IN v2 z_residual 手改必须判红', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.residuals[0].z_residual = 0.01;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /z_residual_mismatch/);
add('V7E-05', 'must-fail', '低功效格不得作为 supersedes 的反常依据', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'judge/power-mask-P99-V7.json');
  const mask = JSON.parse(fs.readFileSync(p, 'utf8'));
  mask.regimes[0].disposition = 'power_marginal';
  writeJson(d, 'judge/power-mask-P99-V7.json', mask);
}, /supersedes_on_underpowered_noise/);
add('V7E-11', 'must-fail', '无证据却自报 progressive_synthesis 必须判红', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.hypothesis_evidence = {};
  inf.derivation_hash = sha256(canonical({ contrasts: inf.contrasts, residuals: inf.residuals }));
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /false_progressive_claim/);
add('V7E-12', 'must-fail', 'IN v2 log_bf 手改必须判红', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.residuals[0].log_bf = 99;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /log_bf_mismatch/);
add('V7E-13', 'must-fail', 'IN v2 derivation_hash 手改必须判红', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.derivation_hash = 'sha256:' + '0'.repeat(64);
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /derivation_hash mismatch/);
add('V7E-14', 'must-fail', 'IN v2 freeze_seq 必须等于链上 campaign-freeze seq', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'inferences/IN-0001.json');
  const inf = JSON.parse(fs.readFileSync(p, 'utf8'));
  inf.freeze_seq = 999;
  writeJson(d, 'inferences/IN-0001.json', inf);
}, /freeze_seq must equal/);
add('V7E-15', 'must-fail', 'v4 supersedes 没有 IN v2 必须判红', (d) => {
  seedV7ConvergenceArtifacts(d);
  fs.rmSync(path.join(d, 'inferences/IN-0001.json'));
}, /requires inference v2/);
add('V7E-16', 'must-fail', '反常卡缺 regime_refs 时不得作为 supersedes 依据', (d) => {
  seedV7ConvergenceArtifacts(d);
  const p = path.join(d, 'map/cracks/CR-0001.json');
  const cr = JSON.parse(fs.readFileSync(p, 'utf8'));
  delete cr.regime_refs;
  writeJson(d, 'map/cracks/CR-0001.json', cr);
}, /supersedes_on_underpowered_noise/);
add('V7-POLICY-01', 'must-fail', 'full-v70 未启用时必须拒绝其战役', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'policies/full-v70.json');
  const policy = JSON.parse(fs.readFileSync(p, 'utf8'));
  policy.enabled = false;
  writeJson(d, 'policies/full-v70.json', policy);
  const rel = path.join(d, 'release/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(rel, 'utf8'));
  const entry = (manifest.files || []).find((f) => f.path === 'policies/full-v70.json');
  if (entry) {
    entry.bytes_sha256 = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    writeJson(d, 'release/manifest.json', manifest);
  }
}, /policy_disabled|not activated/);
add('V7-POLICY-02', 'must-fail', 'full-v70 下 v1 构造空间必须被版本门拒绝', (d) => {
  seedV7Artifacts(d);
  const p = path.join(d, 'map/spaces/SP-0001.json');
  const sp = JSON.parse(fs.readFileSync(p, 'utf8'));
  delete sp.schema_version;
  delete sp.evolution_log;
  writeJson(d, 'map/spaces/SP-0001.json', sp);
}, /unsupported_artifact_version.*construction_space|construction_space version/);

/* ---------------- runner ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-negative-'));
let copyNo = 0;
/* ================================================================== *
 * v8 机器哲人负向/正向用例（V8-01..V8-33）
 * ================================================================== */
function editJsonFile(dir, relPath, mutate) {
  const p = path.join(dir, relPath);
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  mutate(doc);
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return doc;
}
function rewriteInference(dir, mutate) {
  editJsonFile(dir, 'inferences/IN-0001.json', (doc) => {
    mutate(doc);
    doc.derivation_hash = sha256(canonical({
      contrasts: doc.contrasts,
      exploratory_contrasts: doc.exploratory_contrasts === undefined ? [] : doc.exploratory_contrasts,
      residuals: doc.residuals,
      triangulation: doc.triangulation === undefined ? {} : doc.triangulation,
    }));
  });
}
function rewriteDiscoveryReport(dir, mutate) {
  editJsonFile(dir, V8_DISCOVERY, mutate);
}
function rewriteClerkManifest(dir, mutate) {
  editJsonFile(dir, 'clerk_manifest.json', mutate);
}

add('V8-01', 'must-pass', 'locked_decision + L3 + freeze + discovery report 全程合规', (d) => {
  seedV8Campaign(d);
});
add('V8-02', 'must-pass', 'exploratory_open + L2 拼图 + exploration-opened，不结算', (d) => {
  seedV8Campaign(d, { mode: 'exploratory_open' });
});
add('V8-03', 'must-fail', 'L2 证据被标成 verified', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'evidence/CL-9902.json', (doc) => { doc.status = 'verified'; });
}, /only_l3_may_be_verified|tier_mismatch|l3_requires_verified/);
add('V8-04', 'must-fail', 'L3 护照没有本地重算/手稿锚点', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'evidence/CL-9901.json', (doc) => { delete doc.source_note_anchor; delete doc.recompute; });
}, /source_note_anchor_missing|recompute/);
add('V8-05', 'must-fail', 'L2 合成证据自称 L3', (d) => {
  seedV8Campaign(d);
  rewriteInference(d, (doc) => { doc.triangulation.composite_evidence[0].max_tier = 'L3'; });
}, /composite_requires_two_lineages|only_l3_may_be_verified/);
add('V8-06', 'must-fail', '同一 dataset 被计成两条独立血统', (d) => {
  seedV8Campaign(d);
  rewriteInference(d, (doc) => {
    const first = doc.triangulation.lineages[0];
    doc.triangulation.lineages.push({ ...first, lineage_id: 'LIN-0009' });
  });
}, /same_lineage_inflation|triangulation_lineage_mismatch/);
add('V8-07', 'must-fail', 'confirmed 区塞进 L2 结论', (d) => {
  seedV8Campaign(d);
  rewriteDiscoveryReport(d, (doc) => {
    doc.confirmed.push({ claim_id: 'D-0009', tier: 'L2', statement: 'a directional slice disguised as proof', evidence_refs: ['CL-9902'], decision: 'corroborated' });
  });
}, /l2_claim_in_confirmed_section/);
add('V8-08', 'must-fail', 'frontier 把 L2 猜想写成 L3', (d) => {
  seedV8Campaign(d);
  rewriteDiscoveryReport(d, (doc) => { doc.frontier[0].tier = 'L3'; });
}, /tier_mismatch/);
add('V8-09', 'must-fail', 'Clerk 编译后手改 target_effect 数值', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, V8_SPEC, (doc) => {
    doc.regimes[0].target_effect.value = 7;
    doc.regimes[0].target_effect.basis.value = 7;
  });
}, /clerk_artifact_drift|clerk_semantic_drift|compiled_artifact_drift|clerk_numeric/);
add('V8-10', 'must-fail', 'semantic_decisions 未决仍试图打包', (d) => {
  seedV8Campaign(d);
  rewriteClerkManifest(d, (doc) => { doc.semantic_decisions[0].status = 'needs_philosopher'; });
}, /clerk_unresolved_decision/);
add('V8-11', 'must-fail', 'PREFREEZE ack 缺失', (d) => {
  seedV8Campaign(d);
  fs.rmSync(path.join(d, 'notebook/clerk/PREFREEZE-RECEIPT.ack'));
}, /receipt_ack_missing/);
add('V8-12', 'must-fail', '冻结后修改锁前笔记本手稿', (d) => {
  seedV8Campaign(d);
  fs.appendFileSync(path.join(d, V8_NOTES), '\n# LATE THOUGHT\nthis should have gone to notebook/SURPRISE-LOG.md\n', 'utf8');
}, /manuscript_sha256_mismatch/);
add('V8-13', 'must-fail', '惊奇追问超过 2 轮仍然 continue', (d) => {
  seedV8Campaign(d);
  rewriteDiscoveryReport(d, (doc) => {
    doc.surprise_rounds[0].decision = 'continue';
    doc.surprise_rounds.push({ round: 2, trigger_refs: ['C-SBP'], new_sources: ['src-9906'], new_contrasts: ['C-LVEF-LATE2'], decision: 'continue', reason: 'second round' });
    doc.surprise_rounds.push({ round: 3, trigger_refs: ['C-SBP'], new_sources: ['src-9907'], new_contrasts: ['C-EXTRA'], decision: 'close', reason: 'third round should be forbidden' });
  });
}, /surprise_round_exceeded/);
add('V8-14', 'must-fail', '惊奇第二轮没有新增来源/对比却继续', (d) => {
  seedV8Campaign(d);
  rewriteDiscoveryReport(d, (doc) => {
    doc.surprise_rounds[0].decision = 'continue';
    doc.surprise_rounds.push({ round: 2, trigger_refs: ['C-SBP'], new_sources: [], new_contrasts: [], decision: 'close', reason: 'no new evidence' });
  });
}, /surprise_round_without_new_evidence/);
add('V8-15', 'must-fail', 'locked 结算缺少三层发现报告', (d) => {
  seedV8Campaign(d);
  fs.rmSync(path.join(d, V8_DISCOVERY));
}, /discovery_report_missing/);
add('V8-16', 'must-fail', 'exploratory_open 试图结算', (d) => {
  seedV8Campaign(d, { mode: 'exploratory_open' });
  writeJson(d, `writing/${V8_CAMPAIGN}-settlement.json`, { campaign_id: V8_CAMPAIGN, status: 'settled', note: 'exploratory campaigns may not settle' });
}, /exploratory_mode_cannot_settle/);
add('V8-17', 'must-fail', 'locked_decision 没有冻结票据', (d) => {
  seedV8Campaign(d);
  fs.rmSync(path.join(d, V8_TICKET));
}, /missing freeze ticket|locked_mode_requires_freeze/);
add('V8-18', 'must-fail', '跨界桥梁缺少反同构', (d) => {
  seedV8Campaign(d);
  addV8BridgeScenario(d, { dropAntiIsomorphism: true });
}, /anti_isomorphisms/);
add('V8-19', 'must-fail', '结构指纹泄露业务禁词', (d) => {
  seedV8Campaign(d);
  addV8BridgeScenario(d, { fingerprintLeak: true });
}, /domain noun leaked/);
add('V8-20', 'must-fail', '低功效格声称 L3 证据', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'evidence/CL-9901.json', (doc) => { doc.tier_basis.power_at_target = 0.30; });
}, /tier_mismatch/);
add('V8-21', 'must-fail', 'philosopher-v8 战役使用 evidence v3 护照', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'evidence/CL-9902.json', (doc) => { doc.schema_version = 3; });
}, /unsupported_artifact_version/);
add('V8-22', 'must-fail', 'L3 holdout 与承诺卡声明不一致', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'evidence/CL-9901.json', (doc) => { doc.tier_basis.holdout_ref = 'NCT-DIFFERENT'; });
}, /holdout_mismatch/);
add('V8-23', 'must-fail', 'Clerk 把 notebook 之外的路径当锚点', (d) => {
  seedV8Campaign(d);
  rewriteClerkManifest(d, (doc) => {
    const record = doc.artifacts.find((a) => a.path === 'map/spaces/SP-0001.json');
    record.source_note_anchor = { path: 'sources/src-0001.json', start_line: 1, end_line: 1 };
  });
}, /source_note_anchor/);
add('V8-24', 'must-fail', 'manifest 手稿哈希与真实手稿不符', (d) => {
  seedV8Campaign(d);
  rewriteClerkManifest(d, (doc) => { doc.manuscript_sha256 = 'sha256:' + '0'.repeat(64); });
}, /manuscript_sha256/);
add('V8-25', 'must-fail', '非线性形态缺少曲线族/窗口/切点', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'hypotheses/H-0092.json', (doc) => { delete doc.falsifier_specs[0].shape_rule; });
}, /non_monotone_shape_missing/);
add('V8-26', 'must-fail', 'numeric_anchors 的数字不在手稿原文里', (d) => {
  seedV8Campaign(d);
  rewriteClerkManifest(d, (doc) => { doc.numeric_anchors[0].text = '-9.9'; });
}, /clerk_numeric_fabrication/);
add('V8-27', 'must-pass', '合法跨界桥梁（3 同构 + 2 反同构 + imported_prediction，PR 可选）', (d) => {
  seedV8Campaign(d);
  addV8BridgeScenario(d);
});
add('V8-28', 'must-pass', '合法惊奇第 2 轮带新来源后关闭', (d) => {
  seedV8Campaign(d);
  writeJson(d, 'sources/src-9905.json', { url: 'https://example.org/src-9905', fetched_at: new Date().toISOString(), source_status: 'fetched', doi: '10.0000/v8.fixture.9905', text: 'an additional post-freeze source slice' });
  rewriteDiscoveryReport(d, (doc) => {
    doc.surprise_rounds[0].decision = 'continue';
    doc.surprise_rounds.push({ round: 2, trigger_refs: ['C-SBP'], new_sources: ['src-9905'], new_contrasts: ['C-LVEF-LATE2'], decision: 'close', reason: 'second round adds a genuinely new source then closes' });
  });
  // 改的是锁后工件：按 v8 协议重签 FINAL 回执（冻结票据不动）。
  resignV8FinalReceipt(d);
});
add('V8-29', 'must-pass', '锁后追加 L2 post_freeze_exploratory，不进 confirmed', (d) => {
  seedV8Campaign(d);
  appendV8PostArtifact(d, { claimId: 'CL-9904' });
});
add('V8-30', 'must-fail', 'triangulated 只有一条血统却自称三角互证', (d) => {
  seedV8Campaign(d);
  rewriteDiscoveryReport(d, (doc) => { doc.triangulated[0].independent_lineages = 1; });
}, /composite_requires_two_lineages/);
add('V8-31', 'must-pass', 'locked 后向 post_freeze_artifacts 追加 CL 工件不触发 mutated_after_campaign_freeze', (d) => {
  seedV8Campaign(d);
  const ticketBefore = sha256(fs.readFileSync(path.join(d, V8_TICKET), 'utf8'));
  appendV8PostArtifact(d, { claimId: 'CL-9904' });
  const ticketAfter = sha256(fs.readFileSync(path.join(d, V8_TICKET), 'utf8'));
  if (ticketBefore !== ticketAfter) throw new Error('the freeze ticket must not be rewritten by a post-freeze append');
});
add('V8-32', 'must-pass', 'exploratory_open 无票据但 exploration-opened 与 IN.freeze_seq 可通过', (d) => {
  seedV8Campaign(d, { mode: 'exploratory_open' });
  if (fs.existsSync(path.join(d, V8_TICKET))) throw new Error('exploratory_open must not have a freeze ticket');
  const inference = JSON.parse(fs.readFileSync(path.join(d, 'inferences/IN-0001.json'), 'utf8'));
  const events = fs.readFileSync(path.join(d, 'history/events.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const opened = events.filter((ev) => ev.type === 'exploration-opened').slice(-1)[0];
  if (!opened || inference.freeze_seq !== opened.seq) throw new Error('IN.freeze_seq must equal the exploration-opened seq');
});
add('V8-33', 'must-fail', 'locked 结算前缺少 FINAL-RECEIPT.ack', (d) => {
  seedV8Campaign(d);
  fs.rmSync(path.join(d, 'notebook/clerk/FINAL-RECEIPT.ack'));
}, /final_receipt_ack_missing|final_receipt_ack/);
add('V8-34', 'must-fail', 'v8.0.1 护照 text_span 不含重算输入的主中心值', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, 'evidence/CL-9901.json', (doc) => { doc.text_span = 'a prose-only span without the recomputed input value'; });
}, /text_span_missing_input|text_span/);
add('V8-35', 'must-fail', 'v8.0.1 settlement evidence_ladder 与护照层级不符', (d) => {
  seedV8Campaign(d);
  editJsonFile(d, `writing/${V8_CAMPAIGN}-settlement.json`, (doc) => {
    doc.evidence_ladder.L3 = ['CL-9902'];
    doc.evidence_ladder.L2 = ['CL-9901', 'CL-9903'];
  });
}, /evidence_ladder_mismatch/);
add('V8-36', 'must-fail', 'v8.0.1 方向性假说的残差 mu 被硬编码为 0', (d) => {
  seedV8Campaign(d);
  rewriteInference(d, (doc) => {
    doc.residuals[0].mu = 0;
    doc.residuals[0].z_residual = 4.65;
    doc.residuals[0].log_bf = 2.34;
  });
}, /residual_prior_mismatch|z_residual|log_bf/);
add('V8-37', 'must-fail', 'v8.0.1 清空 board.tasks 企图用外部脚本绕过角色与异构审查', (d) => {
  seedV8Campaign(d);
  const taskDir = path.join(d, 'team/tasks');
  for (const name of fs.readdirSync(taskDir)) {
    if (/^T-[0-9]{4}\.json$/.test(name)) fs.rmSync(path.join(taskDir, name));
  }
  editJsonFile(d, 'team/board.json', (b) => { b.tasks = []; });
}, /campaign_tasks_shortcut/);
add('V8-38', 'must-fail', 'v8.0.1 Gadfly 检出 intra_source_completeness=fail 未补挖即试图结案', (d) => {
  seedV8Campaign(d);
  writeText(d, 'notebook/review/GADFLY-001.md', [
    '# GADFLY REVIEW 001',
    '',
    '## CHECKS',
    '| check | verdict | finding |',
    '|---|---|---|',
    '| artifact | pass | clean |',
    '| omission | pass | clean |',
    '| placebo_and_blinding | pass | clean |',
    '| exposure_matching | pass | clean |',
    '| intra_source_completeness | fail | adverseEventsModule and participantFlow unmined |',
    '',
  ].join('\n'));
  writeJson(d, 'kills/recompute-K0001.json', { contrasts: 1, mismatches: 0 });
  writeJson(d, 'kills/K-0001.json', {
    schema: 'drwho.kill.v7',
    schema_version: 7,
    kill_id: 'K-0001',
    campaign_id: V8_CAMPAIGN,
    domain_id: 'clinical_rct',
    target: 'H-0092',
    verdict: 'survive',
    findings: [{ id: 'F-1', severity: 'high', finding: 'intra-source modules unmined' }],
    checks: {
      artifact: { verdict: 'pass' },
      omission: { verdict: 'pass' },
      placebo_and_blinding: { verdict: 'pass' },
      exposure_matching: { verdict: 'pass' },
      intra_source_completeness: { verdict: 'fail' },
    },
    kill_rate: { hypotheses_killed: 0, testable_hypotheses_total: 2, testable_hypothesis_ids: ['H-0092', 'H-0093'], excluded_untestable_ids: [], rate: 0 },
    recomputed: { contrasts: 1, mismatches: 0 },
    recompute_result_path: 'kills/recompute-K0001.json',
    decision_inputs: [{
      hypothesis_id: 'H-0092', spec_id: 'H-0092-F1', regime_id: 'R1', primary: true,
      theta_hat: -6.4, ci_low: -10.5, ci_high: -2.3, unit: 'mmHg', polarity: 'lower_is_better',
      predicted: 'benefit', null_band: { delta0: 1, delta1: 4 }, reachability: 'exists_now', contrast_state: 'corroborated',
    }],
    hypothesis_states: { 'H-0092': { state: 'corroborated' } },
    discriminative_rates: computeRateSnapshot([{
      hypothesis_id: 'H-0092', spec_id: 'H-0092-F1', regime_id: 'R1', primary: true,
      theta_hat: -6.4, ci_low: -10.5, ci_high: -2.3, unit: 'mmHg', polarity: 'lower_is_better',
      predicted: 'benefit', null_band: { delta0: 1, delta1: 4 }, reachability: 'exists_now',
    }]),
    boundary_refs: [],
    clerk_provenance_ref: 'clerk_manifest.json',
  });
}, /gadfly_fail_blocks_settlement/);

let BASE_FIXTURE;
try {
  BASE_FIXTURE = createFixtureBase(ROOT, path.join(tmp, 'base-fixture'));
} catch (error) {
  console.error(`ABORT: cannot build fixture base: ${error.message}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}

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
  // A case starts from a pristine self-bootstrapped engine fixture, never from
  // the live workspace. A red live workspace must not make attacks look caught.
  const dir = path.join(tmp, 'ws-' + (++copyNo));
  copyFixture(BASE_FIXTURE, dir);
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

function cleanup() { if (!process.env.KEEP_NEG) fs.rmSync(tmp, { recursive: true, force: true }); }

function freezeCli(dir) {
  const proc = spawnSync(process.execPath, [path.join(dir, 'scripts', 'historian.mjs'), 'freeze-campaign', V64_CAMP], {
    cwd: dir, encoding: 'utf8', timeout: 60000,
  });
  const ticket = path.join(dir, 'judge', 'freeze-tickets', `${V64_CAMP}.json`);
  const events = fs.existsSync(path.join(dir, 'history/events.jsonl'))
    ? fs.readFileSync(path.join(dir, 'history/events.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    : [];
  return {
    status: proc.status,
    output: `${proc.stdout || ''}\n${proc.stderr || ''}`,
    ticketExists: fs.existsSync(ticket),
    ticketHash: fs.existsSync(ticket) ? sha256(fs.readFileSync(ticket, 'utf8')) : null,
    eventCount: events.filter((ev) => ev && ev.type === 'campaign-freeze').length,
    chainEvent: events.some((ev) => ev && ev.type === 'campaign-freeze' && ev.payload_path === `judge/freeze-tickets/${V64_CAMP}.json`),
  };
}

function bootstrapWorkspace(dir) {
  const target = path.join(tmp, `bootstrap-${++copyNo}`);
  const proc = spawnSync(process.execPath, [path.join(dir, 'scripts', 'init-workspace.mjs'), '--target', target, '--with-core-tools'], {
    cwd: tmp, encoding: 'utf8', timeout: 120000,
  });
  let judgeStatus = null;
  let judgeErrors = [];
  let manifest = null;
  let registry = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(target, 'team/manifest.json'), 'utf8')); } catch { /* keep null */ }
  try { registry = JSON.parse(fs.readFileSync(path.join(target, 'tools/registry.json'), 'utf8')); } catch { /* keep null */ }
  if (fs.existsSync(path.join(target, 'scripts/judge.mjs'))) {
    const judge = spawnSync(process.execPath, [path.join(target, 'scripts/judge.mjs')], {
      cwd: target, stdio: 'ignore', timeout: 120000,
    });
    judgeStatus = judge.status;
    try {
      judgeErrors = JSON.parse(fs.readFileSync(path.join(target, 'judge/report.json'), 'utf8')).errors || [];
    } catch { /* keep empty */ }
  }
  return {
    status: proc.status,
    output: `${proc.stdout || ''}\n${proc.stderr || ''}`,
    inferencesDir: fs.existsSync(path.join(target, 'inferences')),
    registry,
    experimenterScope: manifest?.roles?.Experimenter || [],
    judgeStatus,
    judgeErrors,
    target,
  };
}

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
  if (onlyFilter && !item.id.includes(onlyFilter)) continue;
  const dir = fresh();
  let mutateError = null;
  try { item.mutate?.(dir); } catch (e) { mutateError = String(e?.stack || e); }

  let result;
  let detail = '';

  if (item.kind === 'freeze-idempotent') {
    const first = freezeCli(dir);
    const second = freezeCli(dir);
    result = (first.status === 0 && first.eventCount === 1 && second.status === 0
      && second.eventCount === 1 && first.ticketHash === second.ticketHash) ? 'ok' : 'FAILED';
    detail = `first=${first.status}/${first.eventCount} second=${second.status}/${second.eventCount} sameTicket=${first.ticketHash === second.ticketHash}`;
  } else if (item.kind === 'freeze-conflict') {
    const first = freezeCli(dir);
    const ticket = path.join(dir, 'judge', 'freeze-tickets', `${V64_CAMP}.json`);
    if (!fs.existsSync(ticket)) {
      result = 'FAILED'; detail = 'first freeze did not produce a ticket';
    } else {
      fs.writeFileSync(ticket, fs.readFileSync(ticket, 'utf8') + '\n', 'utf8');
      const second = freezeCli(dir);
      result = (first.status === 0 && second.status !== 0 && second.eventCount === first.eventCount) ? 'ok' : 'FAILED';
      detail = `first=${first.status} second=${second.status} events=${first.eventCount}->${second.eventCount}`;
    }
  } else if (item.kind === 'task-scope') {
    const r = runJudge(dir, ['--task', 'T-0001']);
    const globalExists = fs.existsSync(path.join(dir, 'judge', 'report.json'));
    result = (r.exit === 0 && r.report?.status === 'pass' && !globalExists) ? 'ok' : 'FAILED';
    detail = `exit=${r.exit} taskReport=${r.report?.status} globalWritten=${globalExists}`;
  } else if (item.kind === 'freeze-reject' || item.kind === 'freeze-pass') {
    const freeze = freezeCli(dir);
    const expected = item.expect ? new RegExp(item.expect) : null;
    if (item.kind === 'freeze-pass') {
      result = freeze.status === 0 && freeze.ticketExists && freeze.chainEvent ? 'ok' : 'FAILED';
      detail = `exit=${freeze.status} ticket=${freeze.ticketExists} chain=${freeze.chainEvent}`;
    } else if (freeze.status === 0 || freeze.ticketExists) {
      result = 'MISSED';
      detail = `freeze unexpectedly signed (exit=${freeze.status}, ticket=${freeze.ticketExists})`;
    } else if (expected && !expected.test(freeze.output)) {
      result = 'WRONG-REASON';
      detail = `no /${item.expect}/ in freeze output`;
    } else {
      result = 'caught';
      detail = `exit=${freeze.status}`;
    }
  } else if (item.kind === 'bootstrap') {
    const boot = bootstrapWorkspace(dir);
    const scopeOk = boot.experimenterScope.includes('inferences/');
    const engineRegistry = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'registry.json'), 'utf8'));
    const expectedEntries = Array.isArray(engineRegistry.entries) ? engineRegistry.entries.length : 0;
    const registryOk = boot.registry && boot.registry.schema === 'drwho.tool_registry.v2'
      && Array.isArray(boot.registry.entries) && boot.registry.entries.length === expectedEntries
      && boot.registry.epoch === 'EPOCH-0';
    result = boot.status === 0 && boot.inferencesDir && scopeOk && registryOk && boot.judgeStatus === 0 ? 'ok' : 'FAILED';
    detail = `init=${boot.status} inferences=${boot.inferencesDir} scope=${scopeOk} registry=${registryOk} judge=${boot.judgeStatus} ${boot.judgeErrors.slice(0, 2).join(' | ')}`;
  } else if (item.kind === 'cli-expect') {
    const proc = spawnSync(process.execPath, [path.join(dir, 'scripts', item.expect.script), ...item.expect.args], {
      cwd: dir, encoding: 'utf8', timeout: 60000,
    });
    const out = `${proc.stdout || ''}${proc.stderr || ''}`;
    const exitOk = proc.status === item.expect.expectExit;
    const regexOk = !item.expect.expect || new RegExp(item.expect.expect).test(out);
    result = exitOk && regexOk ? 'ok' : 'FAILED';
    detail = `exit=${proc.status} expected=${item.expect.expectExit} regex=${regexOk}`;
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

const mustFailKinds = new Set(['must-fail', 'freeze-reject']);
const summary = {
  total: results.length,
  must_fail: results.filter((r) => mustFailKinds.has(r.kind)).length,
  caught: results.filter((r) => mustFailKinds.has(r.kind) && r.result === 'caught').length,
  missed: results.filter((r) => r.result === 'MISSED' || r.result === 'WRONG-REASON').length,
  wrong_reason: results.filter((r) => r.result === 'WRONG-REASON').length,
  must_pass: results.filter((r) => r.kind === 'must-pass').length,
  must_pass_passed: results.filter((r) => r.kind === 'must-pass' && r.result === 'pass').length,
  false_alarms: results.filter((r) => r.result === 'FALSE-ALARM').length,
  leaks: results.filter((r) => r.kind === 'leak' && r.result === 'leak').length,
  gap_closed: results.filter((r) => r.result === 'gap-closed').length,
  baseline: baseline.report.status === 'pass',
  fixture_errors: results.filter((r) => r.result === 'fixture-error').length,
  engineering: results.filter((r) => ['task-scope', 'registry', 'freeze-pass', 'bootstrap'].includes(r.kind)),
};
const exitOk = summary.baseline === true
  && summary.missed === 0
  && summary.fixture_errors === 0
  && summary.false_alarms === 0
  && summary.engineering.every((r) => r.result === 'ok');

const reportOutPath = outFilter
  ? path.resolve(outFilter)
  : (isWorkspaceRoot(ROOT) ? path.join(ROOT, 'judge', 'negative-tests.json') : path.join(os.tmpdir(), 'drwho-negative-tests.json'));
fs.mkdirSync(path.dirname(reportOutPath), { recursive: true });
fs.writeFileSync(reportOutPath, JSON.stringify({
  schema: 'drwho.judge_negative_tests.v1',
  at: new Date().toISOString(),
  judge: 'scripts/judge.mjs',
  scope: onlyFilter ? `only:${onlyFilter}` : 'all',
  summary: {
    total: summary.total, must_fail: summary.must_fail, caught: summary.caught,
    missed: summary.missed, wrong_reason: summary.wrong_reason,
    must_pass: summary.must_pass, must_pass_passed: summary.must_pass_passed,
    false_alarms: summary.false_alarms,
    leaks: summary.leaks, gap_closed: summary.gap_closed,
    baseline: summary.baseline, fixture_errors: summary.fixture_errors,
    exit_ok: exitOk,
  },
  results,
}, null, 2) + '\n', 'utf8');
cleanup();

/* ---------------- human output ---------------- */
const pad = (s, n) => String(s).padEnd(n);
console.log(pad('CASE', 30) + pad('EXPECT', 11) + pad('RESULT', 15) + 'DETAIL');
for (const r of results) {
  const good = r.result === 'caught' || r.result === 'pass' || r.result === 'gap-closed' || r.result === 'ok' || r.result === 'leak';
  console.log(`${good ? 'ok' : '@@'} ${pad(r.id, 28)}${pad(r.kind, 15)}${pad(r.result, 15)}${r.detail}`);
}
console.log('');
console.log(`must-fail 抓住 ${summary.caught}/${summary.must_fail}` + (summary.missed ? `（漏 ${summary.missed}，其中错因 ${summary.wrong_reason}）` : ''));
console.log(`must-pass 通过 ${summary.must_pass_passed}/${summary.must_pass}；FALSE-ALARM: ${summary.false_alarms}`);
console.log(`基线误报: ${summary.baseline ? '无' : '有'}`);
console.log(`已知盲点: ${summary.leaks} 项仍可通过` + (summary.gap_closed ? `，${summary.gap_closed} 项已收窄` : ''));
console.log(`工程性 case: ${summary.engineering.map((r) => `${r.id}=${r.result}`).join(', ')}`);
console.log(`overall: ${exitOk ? 'PASS' : 'FAIL'}`);
console.log(`报告: ${isWorkspaceRoot(ROOT) && !outFilter ? 'judge/negative-tests.json' : reportOutPath}`);
process.exit(exitOk ? 0 : 1);
