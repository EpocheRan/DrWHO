# 架构解耦实施日志

> 分支：`feat/architecture-decoupling`  
> 实现提交：`9adc530`；发行绑定：`63924af`  
> 基线：`main@c79acc5`  
> 开始：2026-12-02  
> 目标：按 `plans/architecture-decoupling-implementation.md` v1.1 完整落地，过程问题在此记录。

## 已完成

### PR-00A · 纯夹具安全网
- 新增 `scripts/testing/fixture-builder.mjs`：用 `init-workspace` 生成一次 pristine base，每个 case 只复制该 base。
- 修复三个依赖主仓文件的 fixture error：`CL-0001/src-0001` → case 自建 `CL-9901/src-9901`。
- 为 V62-05/06 增加自建父假说、裂缝和 verified 证据。
- 新增 `scripts/testing/generate-protected-files.mjs`，从 `main@c79acc5` Git blob 生成 `audit/protected-files.v1.json`（1105 个受保护文件）。
- 实测：旧主仓直接跑负测会 ABORT；纯夹具 runner 达到 **103/103 must-fail caught、2/2 must-pass、0 false alarm、overall PASS**；随后新增 schema/freeze 用例后记录最新计数。

### PR-00B · Schema 失败关闭
- 新增 `schemas/manifest.json` 与生成器。
- `judge.mjs` 缺失/损坏/哈希不符 Schema 均报 `schema_missing_or_tampered`，不再 warning 放行。
- `lib.mjs` 增加 Schema 关键字白名单；`oneOf/$ref` 等未支持关键字在加载期失败。
- 新增 3 个 schema 负测，全部 caught。

### PR-01A · 根与 release manifest
- 新增 `scripts/core/workspace.mjs`、`scripts/release/media.mjs`、`scripts/release/generate-manifest.mjs`。
- `init-workspace.mjs` 改为消费单一 release manifest，实际校验源文件字节后复制；新工作区获得 `history/WORKSPACE.json` 与 HEAD `workspace_id`。
- `judge.mjs` 校验 release manifest；报告使用显式 `--report`，归档审计不污染工作区。
- 新增 `scripts/archive.mjs`：确定性 ZIP（stored）、manifest inventory、链头/计数/必需路径对账、zip-slip/符号链接/重复条目防护、外部 manifest hash 校验。
- 新增 `scripts/build-portable.mjs` 的 staging → bootstrap → judge → registry → atomic replace 流程。

### PR-02A/02B · 核心模块
- 新增 `core/artifacts.mjs`、`core/findings.mjs`、`core/report.mjs`。
- Judge 报告升级为 `drwho.judge_report.v2`，保留旧 errors 字符串并新增 findings/code/rule_id、independence/assurance/settlement_eligibility。
- 版本分叉开始收口为 policy accepted_versions + fail-closed。

### PR-03A/03B · Policy / legacy
- 新增 `policies/empty.json`、`legacy-p1.json`、`full-v62/63/64/641.json`（full 全部 disabled）。
- 新增 `policies/legacy-p1.scope.json`：从基线清单生成 board/tasks/commitments/sponsor approval 快照；`eligible_through_seq=14`。
- 新增 `scripts/contracts/policy.mjs`：工作区不能自声明 legacy；未知/禁用 policy 失败关闭。
- 旧 P1 主仓解析为 engine-legacy-scope；报告标记 degraded/legacy_unattested，且历史链不被改写。

### PR-04A/04B · 写入与冻结
- Historian `--root`、workspace identity 校验、写锁、event type allowlist。
- 冻结票据同字节幂等、已存在不同字节拒绝、临时文件+rename、锁覆盖。
- 新增 `outcome` 事件入口与 `recon-sealed/prefreeze-review/outcome-extracted` 类型。
- 新增 V641 freeze idempotency/conflict 反测，均通过。
- 新增独立 oracle 方向由架构测试与后续 Skeptic 审查覆盖；高风险规则仍保留双实现。

### PR-05 · 透镜与 board
- 新增 `scripts/lenses/registry.mjs` 与 `scripts/lenses/handlers/clinical.mjs`；domains 只声明 handler/参数，参数越界/未知 handler 失败关闭。
- 临床 sparse、全模态 recon、术语覆盖、PF checks、源内完整性从 Judge 内联块迁入可信 handler。
- recon Schema 拆出 `clinical_recon_v2` 扩展；macro 域不再被要求 AE/flow 字段。
- 新增 `campaign/governance`、`campaign/create-governance.mjs`、`board.mjs` declared/derived 投影。
- Judge full policy 校验 governance、board projection、policy/lens 哈希。

### PR-06A/06B/06C · 工具与校准
- `tools/registry.json` 升级 v2：保留 tools 数组，entries 绑定 card/artifact/report 哈希、EPOCH-0、assurance `retroactive_snapshot`。
- 新增 `tools/protocol.mjs`：显式 v2 信封、result_mode、adapter 字段；未知 protocol fail-closed。
- `rules/legacy/tool-results.mjs` 隔离旧 TOOL-ID 识别。
- 证据 full policy 强制 `passport_protocol`、tool_bindings、registry epoch 与冻结 allowed_tools。
- 新增 `tools/calibration.mjs`、`tools/calibration/contracts.json`、`tools/calibration/dependencies.json`；TOOL-0002 明确 `legacy_not_independently_replayable`。
- 新增 `scripts/tools/replay-calibration.mjs`：临时 workspace 重放，按语义摘要比较，不覆盖原报告；TOOL-0001 实测 PASS。
- 新增 registry 重注册 `--reissue`、卡哈希检查。

### 架构验收
- 新增 `scripts/tools/legacy-result-adapter.mjs` 与 `tools/adapters/legacy-result-adapter.json`：把已识别 v1 结果包装成显式 v2 信封，保留 source_result_sha256，不伪装原生 v2；Judge 校验 adapter 版本/源码哈希。
- 冻结在有票据时自动锚定 `recon-sealed` 与 `prefreeze-review` 事件；Judge 要求票据绑定的 recon/PF 各 exactly-one 且早于 campaign-freeze。
- 新增 `tests/architecture/run.mjs`，覆盖 fixture 身份、protected inventory、legacy 自声明、未知版本、非临床 recon、未知 lens handler、epoch0、协议边界、hash policy、archive tamper、workspace identity、board projection、governance 哈希、新工具注册、校准门、语义重放、事件 allowlist、adapter。
- 当前实测 23/23（含 dist 一致性、独立 oracle、full policy 证据绑定、新工具注册、校准重放、adapter）。

## 过程中发现并修复的问题

1. **Schema 清单自举遗漏**：`media.mjs` 最初把所有 `manifest.json` 排除，导致 `schemas/manifest.json` 没有进入新工作区。已改为只排除 `release/manifest.json`。
2. **可变的工具卡被 release manifest 误判**：注册/夹具修改工具卡导致 `evidence-valid-passport` 出现 false alarm。已给 `tools/cards` 与 `tools/registry.json` 标注 `mutable`，release 校验跳过其字节。
3. **策略版本检查的 TDZ**：早期 recon 循环调用版本检查时 `policyEntry` 还未初始化，导致 V63/V64 judge 崩溃。已提前声明并在解析后赋值。
4. **PF lens 访问错位**：新增 PF handler 时写了 `c.doc.domain_id`，而循环变量 `c` 已是 doc，导致 V64 全套用例崩溃。已改为 `c.domain_id`。
5. **术语覆盖错误信息丢 code**：迁入 handler 后消息没有包含 `unaccounted_recon_endpoint_term`，负测无法按 code 定位。已补 code 前缀。
6. **旧 TOOL-0003 校准报告 gates 在顶层而非 `gates`**：语义解析器最初读不到，导致 contracts 构建失败。已支持 direct known_answer/metamorphic/cross_tool + summary 字符串 + cases。
7. **新工具/校准契约与 release manifest 的边界**：工具卡注册是可变的，校准报告是受绑的；两者现在分开处理。
8. **旧主仓任务哈希漂移**：`scripts/lib.mjs` 改动后，旧 `T-0001` 输入工件哈希不再匹配，主仓 legacy audit 明确报此错。这是设计上保留的真实历史漂移，没有修改旧任务卡。
9. **主仓没有 workspace_id**：旧 P1 是 legacy 档案，写命令现在拒绝无身份工作区；新 init 工作区有 `history/WORKSPACE.json`。
10. **发布包重建前旧 dist 不应作为验收**：最终以 staging build + bootstrap + judge + registry + archive 实测为准。
11. **bootstrap.cmd 的 `->` 是批处理重定向符**：`echo [DrWHO] bootstrapping -> %TARGET%` 会把 stdout 重定向并创建一个名为目标路径的文件，随后 init 因 EEXIST 失败。已改为 `bootstrapping to %TARGET%`，并从实际 dist 重新测试 bootstrap → judge → registry → historian，全部通过。
12. **TOOL-0002 校准依赖与 cache 重叠**：不把研究 cache 打进便携包，显式标记 `legacy_not_independently_replayable`；TOOL-0001/3/4 已在临时工作区完成语义重放。

## 最终验收（2026-12-02）

| 检查 | 结果 |
|---|---|
| `node scripts/test-judge.mjs` | **PASS**：103/103 must-fail caught、2/2 must-pass、0 FALSE-ALARM、1 个已知 leak、3 个 gap-closed |
| `node tests/architecture/run.mjs`（含 ARCH_DIST=1） | **PASS**：23/23 |
| `node scripts/judge.mjs`（旧 P1 档案） | **PASS**：明确 `legacy-p1`、degraded、legacy_unattested；T-0001 输入哈希漂移记录为 warning，不改旧卡 |
| `node scripts/historian.mjs verify` | **PASS**：公开链 14 events，0 error |
| `node scripts/registry.mjs check TOOL-0001..0004` | **PASS** |
| `tool-0004.mjs --selftest` | **PASS**：12/12 |
| TOOL-0001/0003/0004 calibration replay | **PASS**：语义摘要匹配，原报告未覆盖 |
| TOOL-0002 replay | **EXPECTED SKIP**：`legacy_not_independently_replayable`（cache 与研究源隔离限制） |
| `build-portable.mjs` + `--check` | **PASS**：dist staging、bootstrap、judge、registry 全过，tree hash 与源 manifest 一致 |
| 从真实 `dist/bootstrap.cmd` 自举 | **PASS**：init → judge → registry check → historian verify |
| 主仓 archive pack/verify --run-audit | **PASS**：818 文件、manifest hash 固定、extracted judge/historian 均 PASS |
| 空工作区 archive/run-audit | **PASS** |

## 已知剩余事项（不影响本次改造验收）

1. **公开 Git 跟踪的 runtime 文件仍很多**：本次没有执行 `git rm --cached` 大清理；方案要求它作为独立、需 Sponsor 批准的 PR。工作区行为已由 archive manifest 和新目录边界支撑。
2. **旧 P1 历史任务 T-0001 的输入哈希漂移**：`scripts/lib.mjs` 演进后旧任务卡记录的哈希不再匹配；judge 以 `legacy_task_artifact_drift` warning 记录，未改写旧工件。历史断言“当时通过”仍然真实，但不能说“今天用同一引擎重跑字节哈希一致”。
3. **TOOL-0002 的历史校准不可独立重放**：其 cache 原始响应与研究 sources 重叠，未打包；显式标记，不伪装可复放。新工具校准要求隔离依赖。
4. **D-0014 仍是悬空引用**：公开树无卡，历史 D-0002 为 open；按方案交由 Sponsor 对账，不在本次为凑绿创建假卡。
5. **mtime 旧证据只能标 legacy_unattested**：归档保存观测 mtime，但不把 checkout 时间洗成创作时间；新战役用链序。
6. **`git diff --check` 对生成的 CRLF bootstrap.cmd 报 trailing whitespace**：`* -text` 下保持 Windows 批处理 CRLF，这是生成文件格式而非源码空白缺陷。
7. **P20/P22 私人工件未在当前树中**，因此没有声称其回归覆盖；只在 scope 机制和 P22 兼容位置留了扩展点。
