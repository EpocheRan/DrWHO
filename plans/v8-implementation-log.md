# DrWHO v8「机器哲人」实施日志

> 依据：`plans/v8-machine-philosopher-blueprint.html` + `plans/v8-machine-philosopher-implementation.md` v1.4（含 §0.0.0 R1–R4 收口）。
> 基线：`main@49c14bd`（v7.0.1）。目标：EpistemeLab **v8.0.0**（`philosopher-v8`），`full-v70` / `full-v641` 完全保留。
> 全部记录以「实际跑过的命令 + 真实结果」为准；失败与修复也留档。

## 0. 实施原则

- 科学作者零 JSON：`notebook/` 只写 Markdown/探针；Clerk 组装契约；`pack-workspace.mjs` 只做确定性哈希/回执；Judge 只守原数、层级与历史链。
- 新增 JSON 只有两张：`clerk_manifest.json`、`writing/<campaign>-discovery.json`（对应 2 个 Schema）。
- `policies/full-v70.json` / `policies/full-v641.json` 字节不变；`archives/` 只读；v7 154 条负测路径不变。
- Windows 下所有中文文本显式 UTF-8 无 BOM，统一用 read/edit/write 工具落盘。

## 1. Phase A（书记处分权）

### PR-11A · Notebook 目录、手稿规范、角色作用域
- `scripts/init-workspace.mjs`：`DIRS` 增加 `notebook`、`notebook/figures`、`notebook/observations`、`notebook/clerk`、`notebook/review`；`team/manifest.json` 升 `version 8.0.0` / `spec EpistemeLab v8.0.0`，新增 `Philosopher / Explorer / BridgeWeaver / Gadfly / Clerk` 写作用域与 v8 模型路由说明；MapKeeper 作用域扩为 `map/` + `notebook/`。
- `.gitignore`：新增 `/notebook/`、`/clerk_manifest.json`。
- `schemas/task_card.schema.json`：`owner_role` 枚举加入五个 v8 角色。
- 自测：bootstrap 后 `scripts/judge.mjs` PASS（含 5 个已登记工具）。

### PR-11B · Clerk 协议、`pack-workspace.mjs`、双回执、`clerk_manifest` schema
- `scripts/clerk/manuscript.mjs`：手稿哈希口径（去 BOM / CRLF→LF / 行区间 join + 尾 `\n` + sha256）、锚点解析/校验（只准 `notebook/`）、科学字段禁改清单、必备章节。
- `scripts/clerk/pack-workspace.mjs`：`--check / --emit-pre-receipt / --finalize-pre / --emit-final-receipt / --finalize-final`；校验 manuscript/receipt/ack/final 哈希、`artifact_sha256_map`、`format_edits`、`numeric_anchors`；回执的 `# ARTIFACTS` 表是锁前防篡改锚（改阈值即 `clerk_semantic_drift`）。
- 新增 `schemas/clerk_manifest.schema.json`、`schemas/discovery_report.schema.json`，并注册进 `judge.mjs` 的 `schemas` / `SCHEMA_FILES`。
- `judge.mjs`：v8 Clerk 闸门（manifest/手稿/回执/ack/锚点/数值锚点/未决决策），`FINAL-RECEIPT` 只在 `hasSettlement` 或 `final_receipt_sha256 !== null` 时强制（避免盘中误判）。
- 自测：`tests/philosopher/receipt.test.mjs` 4/4 PASS（含「Clerk 改阈值 → 回执变红」）。

## 2. Phase B（置信度光谱与连续秤）

### PR-12A · `philosopher-v8` policy、光谱、护照 v4
- `policies/philosopher-v8.json`：`enabled: true`、`independence_required: true`、`accepted_versions`（evidence 4 / hypothesis 4 / kill 6,7 / commitment 2 / DM 4 / recon 3 / space 2 / JP 2 / inference 3）、gates 12 项、params（confidence/mde/power.advisory/maximin.advisory/discovery/clerk）。
- `scripts/rules/confidence-spectrum.mjs`：`classifyEvidenceTier`、`assertTierStatus`、`assertPriorCap`、`deriveLineages`、`compositeEvidence`、`detectSameLineageInflation`。
- `schemas/evidence_passport.schema.json`：v4 必填 `epistemic_tier/tier_basis/source_note_anchor`；`status` 增 `directional_signal/post_freeze_exploratory`。
- 自测：`tests/philosopher/confidence-spectrum.test.mjs` 12/12 PASS。

### PR-12B · H/DM/JP/C v8 可选字段、编译器 advisory、historian v8
- `compile-contract.mjs`：`power.advisory` 下允许 `non_monotone`（`orderSymbol` → `~`）、低功效格 `parked_weak_signal`、由编译器统一生成 `matrix_mode / advisory_maximin / regimes[].advisory_power / regimes[].tier / rows[].prediction_shape` 与 H 的 `prediction_shape/tier_floor/bridge_refs/open_tension_refs/l2_support_refs/generated_at`（R3：严禁编译后手塞）。
- `jump-digr.mjs`：`allow_parked_weak_signal`，低功效候选不消失。
- `historian.mjs`：v8 分支——保留 `schema_version>=4` 主块（MCID/DIGR 照旧），只把 Maximin 硬退包进 `if (!maximinParams.advisory)`；`freeze_policy: v8.0`；票据绑定 `receipt/ack/discovery_mode` + `power_mask/policy_sha256`；新增 `open-exploration` 命令（`exploration-opened` 内部事件，锚锁前回执，不锚可变 manifest）。
- `judge.mjs`：v8 分派（`isV8/v8Open/v8Locked`）、commitment 票据门对 open 跳过并校验 `exploration-opened`、IN v3 的 `freeze_seq` 双口径、Reader 门仅 locked、异构审查加入 `Philosopher/Explorer/BridgeWeaver` 与 `Gadfly`（排除 Clerk）、票据 `freeze_policy ∈ {v7.0,v8.0}`。
- 自测：v7 全量 154/154 仍全抓（见 §5 基线回归）。

### PR-12C · TOOL-0005 三关校准 + `classifyShapeContrast`
- `tools/sandbox/tool-0005.mjs`（形态/非单调曲线重算：`shapeContrast` 与 `groupedShape`，解析式 SE）、`tools/calibration/TOOL-0005-{calibrate.mjs,report.json}`、`tools/calibration/tool-0005-selftest.txt`、`tools/cards/TOOL-0005.json`（经 `registry.mjs register` 实质门登记）、`tools/registry.json`、`tools/calibration/contracts.json`、`dependencies.json`。
- 校准实测：已知答案 25/25、蜕变 11/11、独立比对 15/15（合计 51/51，`verdict: pass`），`--selftest` 24/24 PASS，三次重跑字节一致。
- `scripts/decision/shape.mjs`：`assertShapeRule`、`classifyShapeContrast`（`delta0 = 1.96×shape_se`；无 SE / 切点越窗 → `inconclusive_shape_untested`；L2 形态不得单独 refuted）、`aggregateWithShape`。
- 自测：`tests/philosopher/shape-states.test.mjs` 6/6 PASS。

### PR-12D · inference v3 三角张量、派生血统、composite
- `judge.mjs`：v3 `derivation_hash` 纳入 `{contrasts, exploratory_contrasts, residuals, triangulation}`；`exploratory_contrasts` 只查来源/层级（不要求 power-mask）；由 contrasts 重新派生血统并与声明比对（`same_lineage_inflation` / `triangulation_lineage_mismatch`）；`composite_evidence` 用每血统 `max(logBF)` 复算 score/max_tier/independent_lineages。
- 自测：`tests/philosopher/composite-evidence.test.mjs` 5/5 PASS。

## 3. Phase C（四幕螺旋与全量回归）

### PR-13A · 五触发器、tension、SP 演化
- `scripts/discovery/triggers.mjs`（五类触发器 + L2 候选）、`scripts/discovery/surprise.mjs`（`detectSurprise` / `auditSurpriseRounds`：≤2 轮、≤8 新对比、每轮必须有新证据）、`scripts/discovery/tension.mjs`（四本债 → `notebook/TENSIONS.md`，Markdown）。
- `judge.mjs`：v8 SP 演化闸门（`trigger_refs` 必须指向真实 IN/CR；`cell_refine` 父子格守恒）。

### PR-13B · `discovery_report` v1 + HTML + judge 闸门
- 新增 `schemas/discovery_report.schema.json`；`scripts/reports/discovery-html.mjs` 只读渲染 `writing/<campaign>-discovery.html`（HTML 不是契约）。
- `judge.mjs`：三层发现闸门——`confirmed` 只 L3 且引用 L3 verified；`triangulated` 只 L2 且 ≥2 独立血统；`frontier` 只 L0/L1；`exploratory_open` 的 `confirmed` 必须为空；`surprise_rounds` 走 audit；`locked` 结算前必须有报告。

### PR-13C · 文档升级、C-13、E2E 夹具与 V8-01..V8-33
- `AGENTS.md`：升 v8（标题/概述/新增铁律 21–28/notebook 与两张 JSON 目录/新角色/v8 光谱与命令/不要做）。
- `team/conventions.md`：新增 C-13（置信度光谱与 Clerk 分权）。
- `scripts/testing/campaign-fixture.mjs`：新增 `seedV8Campaign`（board → SP → recon v3 双数据集 → HD/divergence → spec → commitment → governance → compile-contract → PF → notebook/OBS → clerk_manifest → 双回执 → 真实 freeze/open-exploration → L3+L2 证据 → IN v3 → 三层报告 → FINAL 回执 → settlement），以及 `appendV8PostArtifact` / `resignV8FinalReceipt` / `addV8BridgeScenario`。
- `scripts/test-judge.mjs`：V8-01..V8-33 共 33 条（7 条 must-pass：01/02/27/28/29/31/32；其余 26 条 must-fail）。
- `tests/architecture/run.mjs`：ARCH-V8-01..06。
- `tests/studies/run.mjs`：E2E-PHILOSOPHER-V8（open）与 E2E-LOCKED-V8（locked），含 Clerk 改阈值负测。
- 自测（`--only V8-`）：26/26 must-fail 全抓；must-pass 7/7。

### PR-13D · manifest/portable/归档基线（固定顺序）
1. `node scripts/testing/generate-schema-manifest.mjs`
2. `node scripts/release/generate-manifest.mjs`（`engine_version: 8.0.0`）
3. 全套单测 + `node scripts/test-judge.mjs`
4. `$env:ARCH_ARCHIVES='1'; node tests/architecture/run.mjs`
5. `node tests/studies/run.mjs`
6. `node scripts/build-portable.mjs`（全量）
7. `node scripts/build-portable.mjs --check`

（结果见 §5；任何一步失败都在当轮修到全绿。）

## 4. PR-14 · P8-sleep-cardiac-philosopher 实战战役（Phase C 同题实证）

- 位置：`D:\DrWho-studies\campaigns\P8-sleep-cardiac-philosopher`。
- 流程：C-10 模型清单 → 战役 governance（Sponsor 批准文件 + `board.sponsor_approval_ref`）→ Explorer recon（表头）→ Philosopher 手稿/观察/探针 → Clerk 组装契约 + 双回执 → locked_decision 冻结（L3 分水岭）→ 锁后 L2 拼图（同表 CMR 次要终点 + 跨血统队列）→ 惊奇回旋 → 异构 Gadfly/Reader 审阅 → 三层发现报告 + HTML → 与 P2 / P3-v2 深度对比。
- 详细记录见战役内 `notebook/`、`clerk_manifest.json`、`writing/P8-...-discovery.json` 与本日志 §6。

## 5. 验收证据（实测记录，逐条追加）

| 项 | 命令 | 结果 |
|---|---|---|
| v7 基线回归 | `node scripts/test-judge.mjs`（v8 改动前） | must-fail 154/154、must-pass 5/5、FALSE-ALARM 0 |
| v8 负测 | `node scripts/test-judge.mjs --only V8-` | 26/26 must-fail 全抓；must-pass 7/7（首轮 V8-28 因未重签 FINAL 回执误报，修复夹具后转绿） |
| 光谱单测 | `node tests/philosopher/confidence-spectrum.test.mjs` | 12/12 |
| 合成单测 | `node tests/philosopher/composite-evidence.test.mjs` | 5/5 |
| 形态单测 | `node tests/philosopher/shape-states.test.mjs` | 6/6 |
| 回执单测 | `node tests/philosopher/receipt.test.mjs` | 4/4 |
| TOOL-0005 | `node scripts/registry.mjs check TOOL-0005` + `--selftest` | substantive PASS；24/24；三关 25/25 + 11/11 + 15/15 |
| v8 夹具（locked/open） | `seedV8Campaign` + `judge` | 两模式均 PASS |
| **全量负测（v7+v8）** | `node scripts/test-judge.mjs` | **must-fail 183/183、must-pass 12/12、FALSE-ALARM 0、工程性 case 全 ok，overall PASS**（含 V8-34..36） |
| **v8.0.1 Gadfly 单测** | `node tests/philosopher/gadfly.test.mjs` | **4/4 PASS**（fail 不得转录为 pass；artifact/omission fail 阻断结案；PMC/NCT identity） |
| **架构验收** | `$env:ARCH_ARCHIVES='1'; node tests/architecture/run.mjs` | **30/30 PASS**（含 P0/P1 与 P2 归档只读字节校验、ARCH-V8-01..06） |
| **研究库 E2E** | `node tests/studies/run.mjs` | **PASS (0 failures)**，含 E2E-PHILOSOPHER-V8 / E2E-LOCKED-V8 |
| **便携包（全量）** | `node scripts/build-portable.mjs` | **PASS**：archive regression PASS；`dist/drwho-portable` 158 files 原子发布；staged bootstrap + judge + registry 实测 |
| **便携包一致性** | `node scripts/build-portable.mjs --check` | **PASS** |
| **P8/P9/P10 旧战役** | `node scripts/studies.mjs verify ...` | 三者均 judge=0 / historian=0；但旧 manifest 无 `engine_version`，仅给 v8.0.1 grandfather warning |

> 注：`build-portable` 与 `--check` 在最后一次引擎改动（`pack-workspace` 的 receipts 哈希自洽修复、ARCH-T17 的 epoch 语义校正）之后重跑全量；`test-judge`/architecture/studies 与 portable 在最终回归批次里按 7.5 的固定顺序执行。

## 6. PR-14 · P8-sleep-cardiac-philosopher 实战战役（Phase C 同题实证）

- **位置**：`D:\DrWho-studies\campaigns\P8-sleep-cardiac-philosopher`（自包含工作区；`archives/` 全程未触碰）。
- **C-10**：开跑前 `list_subagent_models` 实测只有 `deepseek-official/deepseek-flash` 一条路由 → 原样写入 `writing/P8-sleep-cardiac-philosopher-model-selection.json`，按 Sponsor 预授权声明 `degraded_single_model: true`（D-0014 未结债务，批评者只保证 fresh 上下文）。
- **预注册边界**：`locked_decision`；四条 regime（R1 holdout NCT01807897 LVEF；R2 NCT00701038 住院 LVEF；R3 NCT01261390 四盲假对照 24h SBP；R4 SERVE-HF NCT00733343 ASV 全因死亡伤害对照）；六条 HD 草稿 + 四算子全覆盖的 JP、SP、C、spec、H、DM 全部由 Clerk 从 `notebook/NOTES.md` 组装；独立 PreFreezeAuditor（fresh 子代理）盲审 4 项 check 全 pass 后，`historian.mjs freeze-campaign` 签出真实票据（**freeze_seq=3**）。
- **锁后开牌**：抓取 5 个 posted-results 数据集（`src-0003..src-0007`，均在冻结之后带新 `fetched_at`），用两个已登记工具本地重算——TOOL-0004（连续型 Welch）与 TOOL-0001（2×2 死亡风险差）；证据 10 张（L3×1、L2×8、L1×1）、IN v3 四血统三角张量、2 张边界卡（B-0001 CMR 治疗端点分母为 0；B-0002 holdout 对照臂 n=13）、3 张裂缝卡（CR-0001 文献层间劈叉；CR-0002 稳定期 vs 急性期；CR-0003 ASV 伤害信号）。
- **主要结果**：L3 holdout LVEF **−2.79 个百分点**（95% CI −6.24 至 0.66），与预注册获益方向相反；L2 拼图：住院期 LVEF **+4.80**（CI 0.23–9.37）、四盲 24h SBP **−0.66**（CI −6.24–4.92）、12 个月 LV mass **−2.70**、ASV 死亡风险差 **+5.55 个百分点**（RR 1.19，Fisher p=0.034）、审稿后补抓 NCT01446913 的 24h SBP **−7.10**（与四盲结果正面冲突）；CMR 治疗层不可重算（B-0001）。
- **惊奇回旋**：第 1 轮由住院期 LVEF 残差 z=2.07 触发；第 2 轮加入 SERVE-HF 死亡信号与 CMR 不可重算边界后关闭（2 轮上限，每轮都有新 source/contrast）。
- **批评者**：Gadfly（fresh 子代理）独立重算 9 条连续对比 + 2×2，逐位复现；仍判 omission 为 weaken（另发现 NCT00984308 N=225 未收）、intra_source_completeness 为 fail（participantFlow/adverseEvents 模块未挖、SERVE-HF 主复合终点为阴性、holdout 完成者集 24/31 vs 13/14）；其 F-1..F-7 全部转录进 `kills/K-0001.json` 的 findings 与报告 limitations。Reader（fresh 子代理）盲读重建 `recreated: true`（3 条非阻断 mismatch）。
- **三层报告**：`writing/P8-sleep-cardiac-philosopher-discovery.json`（confirmed 仅 L3 D-0001；triangulated L2 D-0002 四条独立血统、合成 0.2659 封顶 L2；frontier L1/L0 D-0003–D-0005）+ 只读 HTML 渲染；`writing/P8-sleep-cardiac-philosopher-vs-P2-P3.md` 深度对比 P2/P3-v2（同一个 sleep/cardiac 问题域，但反事实、人群与层级不同，不跨战役借证据）。
- **机械验收**：`judge PASS`（10 evidence / 3 hypotheses / 1 kill / 1 inference / 3 cracks / 2 boundaries / 1 ticket），`historian verify 0 error`，`studies.mjs verify` judge=0 / historian=0；双回执（PREFREEZE + FINAL）与结算均在链上可核验。
- **过程诚实性**：本战役因机械回执/链记账错误重启两次，前两次工作区整体移到 `D:\DrWho-studies\_aborted\`（未改任何已入链字节、未触碰 archives）；最终战役的 Gadfly/Reader 评审文本来自 fresh 子代理对**同一证据集**的评审，重启只修复了 Clerk/历史链的机械缺陷，没有改科学数字。


## 7. v8.0.1 收口（2026-12-04）

针对 P8/P9/P10 实跑后暴露的四类“v8 新型失真”做了确定性补丁：

1. **Gadfly 转录硬核对**：新增 `scripts/clerk/gadfly.mjs`，解析 `notebook/review/GADFLY-*.md` 的 `## CHECKS` 表，要求 `kills/K-*.json.checks` 的 verdict 逐项一致；`artifact` / `omission` 为 `fail` 时禁止 `locked_decision` 结案。`pack-workspace` 与 `judge` 共用同一实现。
2. **结案账本对账**：`scripts/rules/v801.mjs` 校验 `settlement.json.evidence_ladder` 与 `evidence/*.json` 的 `epistemic_tier/status`；对 `sourceIdentityKeys` 增加 `dataset_id/nct_id/pmcid/pmid` 四键，修复 EuropePMC 源因无 `nct_id` 而静默跳过防污染的问题。
3. **原文输入锚**：v8 护照的 `text_span` 必须包含探针 `*-input.json` 的主中心值（归一化负号/逗号/前导零），拒绝只截 HTML `<title>`/表头/基线表；`L2` 与 `L3` 同规。
4. **残差先验**：`residualPriorErrors` 要求方向性预测的 `mu` 等于 `H.matrix_predictions[].predicted_center`，零假说才允许 `mu=0`。

同时：
- `scripts/studies.mjs list` 识别 `settled` 与 `exploratory` 状态；
- `philosopher-v8` 战役的 `clerk_manifest.engine_version: "8.0.1"` 才启用上述严格审计；旧 P8/P9/P10 保持可验证但只给 grandfather warning（避免篡改已入链的旧战役）；
- 负测从 33 条扩展到 36 条（V8-34 text span、V8-35 ladder、V8-36 residual prior）；新增 `tests/philosopher/gadfly.test.mjs`；
- `release/manifest.json` engine_version 升 8.0.1，架构测试同步。

**已知遗留**：`P8/P9/P10` 是 v8.0.0 下完成的旧战役，未回填 `engine_version`，因此不会触发 v8.0.1 的严格审计（否则会因旧 GADFLY/K 记录与 P10 的单位/SE 问题整体变红）。若要重判，需单独迁移/重跑，不在本次引擎升级中篡改其历史链。
