# DrWHO 架构解耦具体实施方案

> 状态：**v1.1 · 经三方对抗审查及最终开工复核**<br>
> 分支：`feat/architecture-decoupling`<br>
> 基线：`main@c79acc5`（EpistemeLab v6.4.1）<br>
> 日期：2026-12-02<br>
> 审查方式：三个全新上下文子代理分别攻击内核、历史兼容、工具与发行；另一次独立复核确认 PR-00A 可开工。处理记录见第 10 节。

---

## 0. 修订后的开工结论

**可以开工，但只能从 PR-00A 开始，且第一阶段不是“拆 judge”，而是建立可信的失败关闭基线。**

三个审查者均对 v0.9 给出 No-Go，主要因为初稿存在六个未闭合问题：

1. 测试基线与主仓红状态形成循环依赖；
2. 缺失 Schema 仍可能 PASS，归档跑绿不能证明完整；
3. legacy、降级和工具 epoch 可能被工作区自声明或回填；
4. mtime 与链序都不能自动证明“先看结局还是先冻结”；
5. 新护照绑定、结果协议与现有版本闸门存在冲突；
6. PR-01/02/06 过大，无法独立验收和回滚。

v1.0 对此作出以下根本调整：

- **测试只使用纯夹具基线，不要求主仓先绿，也不为了主仓凑绿修改旧数据。**
- **Schema、策略、透镜、工具依赖全部进入 engineRoot 的信任边界，缺失即失败。**
- **legacy 资格由引擎侧精确白名单授予，工作区不能自声明。**
- **动态 board 不整体冻结；冻结不可变的 campaign governance。**
- **epoch 0 明确是迁移回填，不冒充证据签发时的原始工具绑定。**
- **链序只证明“事件被追加的顺序”；没有外部锚时，不声称它能证明实际未看结局。**
- **PR 进一步拆小，Lite 从当前实施版本剔除。**

最终独立复核结论为 **“PR-00A 可开工，未发现阻断”**。其提出的三项后续注意事项也已纳入：legacy 的 board 哈希仅用于迁移识别（PR-03A）、降级债需要引擎白名单与 Sponsor 证明（PR-03A）、现有 v1 工具结果通过登记适配器进入 v2 协议（PR-06B）。

---

## 1. 目标与非目标

### 1.1 本版本交付

- 自包含、可重复、失败关闭的测试与归档验收；
- engineRoot / workspaceRoot 分离及统一 CLI 根语义；
- 共享 WorkspaceContext、结构化 Finding、显式 Policy 和 legacy scope；
- 冻结幂等、写命令工作区绑定、独立对抗 oracle；
- 声明式领域透镜及可信检查器；
- 工具 legacy epoch 0、结果协议、证据工具绑定和可重放校准；
- 单一 release manifest 与实际 dist 验收；
- board 的 declared / derived 分离。

### 1.2 本版本不做

- 不新增 agent 运行时、微服务、数据库或新的插件平台；
- 不重写 TOOL-0001..0004 的统计算法；
- 不重签、删除、截断公开历史链，不把私链并入公开链；
- 不给旧任务卡补造 `model_route`，不为凑绿新增旧债卡或修改旧 board；
- 不把 mtime sidecar、链 seq 或回填快照包装成 retrospective 物理证明；
- 不让工作区 lens/Schema/policy 动态执行代码或覆盖引擎输入；
- 不实施 Lite；Lite 仅保留为未来独立需求，见第 12 节。

---

## 2. 不可破坏的不变量

| 编号 | 不变量 | 验证方式 |
|---|---|---|
| INV-01 | 公开历史旧事件的 `seq/hash/payload_path/payload_hash` 不变 | 与 `main@c79acc5` 的 Git 对象逐一比较 |
| INV-02 | 已锚定 payload 的相对路径和内容不变 | 从基线 Git 对象生成受保护清单，而非从当前工作树生成 |
| INV-03 | legacy 的 `utf8-text-v1` 与 canonical 语义不变 | 原语单测 + 全报告 golden |
| INV-04 | 旧工件不补造执行元数据 | 变更范围审查 + 精确 allowlist |
| INV-05 | Judge 仍是最终裁决；Historian 不得覆盖其 exit code | CLI 与恶意输入测试 |
| INV-06 | 缺失 Schema、未知版本、未知协议、未知策略均失败关闭 | must-fail |
| INV-07 | 工作区不能自声明 legacy、降级、透镜或工具 epoch | 自声明攻击夹具 |
| INV-08 | 归档跑 judge 只是验收之一，不能替代 inventory/链头/计数对账 | 缺文件归档 must-fail |
| INV-09 | 语义变化与代码移动分开提交 | PR 标签 + 完整报告 golden |
| INV-10 | 公开归档不得包含私件，也不得把混链截断后冒充原链 | public/private 分类与公开链头对账 |
| INV-11 | 迁移快照、链序、mtime sidecar 均不得提升历史证明等级 | 报告 `assurance_level` 强制打标 |
| INV-12 | 校准重放不得覆盖受绑报告原件 | 临时目录重放 + 原文件哈希复核 |

---

## 3. 信任边界与核心接口

### 3.1 两个根目录

```js
const ctx = await WorkspaceContext.load({
  engineRoot,             // 唯一可信：Schema、policy、lens handler、release manifest
  workspaceRoot,          // 不可信：研究工件、board、history、sources/evidence
  mode: 'audit',          // audit | preflight | freeze | registry | exploration
  reportPath: null,       // 归档审计时写到工作区之外
});
```

规则：

1. Schema/domains/policies 只从 engineRoot 加载；工作区同名文件不得覆盖。
2. release manifest 固定必需文件及哈希；缺失、损坏、哈希不符均 error。
3. Judge 核心校验不写任何文件；CLI 显式控制 reportPath，归档审计默认写到引擎侧临时目录。
4. 读命令可对任意归档根运行；写命令必须校验 genesis 中的 `workspace_id`，拒绝向任意目录签票或注册。
5. engineRoot 与工作区所有路径均执行 containment、符号链接逃逸和重复条目检查。

### 3.2 结构化 Finding 与双维状态

```json
{
  "code": "contract_direction_conflict",
  "rule_id": "core.direction_mirror",
  "severity": "error",
  "artifact": "hypotheses/matrices/DM-TEST.json",
  "json_path": "$.rows[0].cell_orders[1]",
  "message": "保留旧可读文案",
  "details": { "hypothesis_id": "H-0092", "regime_id": "R1" }
}
```

报告同时给出：

- `integrity_status`：机械完整性 pass/fail；
- `independence_status`：heterogeneous / degraded_single_model / unknown；
- `assurance_level`：legacy_unattested / local_sequence_only / externally_attested；
- `settlement_eligibility`：是否满足当前策略的结算资格，不能只由 integrity_status 推导。

迁移期保留旧 `errors: string[]` 和原文案，同时新增 `findings`、`warnings`、`counts`、`gate_results`，golden 必须覆盖 warnings 与 counts，不能只比 errors。

### 3.3 两阶段规则管线

```js
registerGate({
  id: 'core.tool_result_domain',
  version: 1,
  phase: ['validate', 'finalize'],
  tier: 'full',
  applies(ctx) { /* 读显式 policy */ },
  validate(ctx) { /* 单工件与索引建立 */ },
  finalize(ctx) { /* 跨工件、计数、全局不变量 */ },
});
```

`ctx` 暴露类型化索引和计数快照。注册顺序不得影响报告；每条现有 error/warning 必须有唯一 owning gate。

### 3.4 Schema 分派

```text
(artifact_kind, schema_version, domain_id?) → Schema + adapter
```

旧 PF/recon 没有 `domain_id` 时，由 legacy scope 从绑定承诺卡推导；新工件必须显式声明。缺少对应 Schema 或 adapter 即 `unsupported_artifact_version`，不得回退到最宽松 v1。

---

## 4. PR 分解

## PR-00A · 纯夹具安全网与受保护基线

**标签**：`test-only`、`no-rule-change`<br>
**依赖**：无<br>
**工作量**：M–L（负测基础设施重写，不低估）

### 文件改动

- 保留 `scripts/test-judge.mjs` 为兼容入口；
- 新增 `scripts/testing/{fixture-builder,run-negative,golden}.mjs`；
- 新增 `tests/{fixtures,golden}/`；
- 新增 `audit/protected-files.v1.json` 的生成器。

### 实施步骤

1. `FixtureBuilder` 只复制引擎运行所需文件，**不复制主仓证据、任务、历史、dist 或私件**。
2. 负测基线固定为 `baseline-empty`，不再以主仓 judge PASS 为前置。
3. 主仓当前 5 个 V62-12 错误仅保存为 characterization，不进入“必须先修”的依赖链。主仓直接运行旧负测会 ABORT；此前 95/100 + 3 fixture error + 2 WRONG-REASON 是在 `init-workspace` 生成的空工作区上测得，最终验收以新 runner 的实际报告为准。
4. 每个 case 显式创建 CL/src/H/board/history 依赖：
   - 三个 fixture error 改用 case 自己生成的 `CL-9901/src-9901`；
   - V62-05/06 由夹具提供符合前提的父假说及完整 support 集，避免空断言。
5. 受保护清单从 **`main@c79acc5` 的 Git 对象**生成，不从当前工作树生成；清单自身由单独 Git commit 固定，不写入研究历史链。
6. 保存完整 golden：errors + warnings + counts + gate 结果 + 受保护工件哈希，顺序无关。
7. 在两个不同临时目录各运行一次，比较去时间戳结果。

### 验收

- 新 runner：`scope=all`、100/100 caught、0 fixture error、0 false alarm、工程 case 全过；
- 主仓仍可为已知红，但不会影响纯夹具基线；
- 不修改 board、任务卡、债卡或任何旧研究工件。

### 回滚

只回退测试基础设施；无需数据回滚。

---

## PR-00B · Schema 与引擎输入失败关闭

**标签**：`behavior-change`、`security-boundary`<br>
**依赖**：PR-00A<br>
**目的**：消除“缺 Schema 仍 PASS”。

### 实施步骤

1. 建立必需 Schema 清单及哈希；缺失、JSON 损坏、哈希不符统一 `schema_missing_or_tampered`。
2. 当前零依赖校验器增加支持关键字白名单；未知关键字在 Schema 加载期失败。
3. 本 PR 不新增 `$ref/oneOf/anyOf`；核心与领域 Schema 采用分派后按序应用，避免扩大范围。
4. 新增逐 Schema 删除/篡改/远程引用/未知关键字负测。
5. 归档验收出现任何 `schemas: ... missing` warning 即失败，不能降级为提示。

### 验收

- 删除任一必需 Schema 后不再可能 PASS；
- 仅含 manifest/board/空 history 的空骨架被明确拒绝；
- 当前完整 Schema 集合的行为 golden 不变。

---

## PR-01A · 工作区根、报告隔离与 release manifest

**标签**：`infrastructure`<br>
**依赖**：PR-00B<br>
**范围控制**：只做根语义和清单，不做 archive 实现或 runtime 清理。

### 实施步骤

1. 所有 CLI 统一 `--root`；读命令与写命令分别定义允许范围。
2. Judge 核心改为只返回 report；reportPath 由 CLI 显式指定，归档验证默认在工作区外写报告。
3. 写命令增加工作区身份校验：新工作区从 genesis 读取 `workspace_id`；没有该字段的 legacy 工作区只能从精确 scope/迁移批准中取得身份，不能现场生成一个身份后补装成旧工作区。拒绝向任意空目录 freeze/register/append。
4. 建立单一 `release/manifest.json`，包含：
   - `engine/scripts`；
   - `schemas`；
   - `policies`；
   - `domains`；
   - `templates`；
   - `tools/registry.json`、工具卡、源码、报告及声明依赖。
5. init/build 都消费同一 manifest；每次新增模块时同步更新。
6. 新工作区的 HEAD Schema 名与 Historian 统一为 `drwho.history_head.v1`；已存在的旧 HEAD 字节不改。
7. 增加 import 可达性测试：从 judge/historian/registry/predictions 起解析相对 import，断言每个模块均在 manifest 内。

### 验收

- 两个不同绝对路径下审计结果一致；
- 归档目录在验证前后字节不变；
- 向无 genesis 的任意目录执行写命令被拒绝；
- 缺少新 `scripts/core|contracts|lenses|policies` 时构建必失败。

---

## PR-01B · 归档规范与实现

**标签**：`archive + security`<br>
**依赖**：PR-01A<br>
**范围控制**：不清理 Git 跟踪，不重建 dist。

### MANIFEST v1 必填

```text
archive_kind / workspace_id / engine_commit
required_paths[] / artifact_counts / inventory[]
bytes_sha256 / text_sha256 / hash_policy
schema_hashes / policy_hashes / lens_hashes
history_head{count,head_hash}
timeline_attestation? / tool_binding_assurance
source_classification{engine,public_research,private,generated}
```

同时提供 `archive verify --expect-manifest-hash <sha>`；期望值来自 `release/approvals/<archive-id>.json`，其中包含 Sponsor、日期、范围与批准哈希。

### 安全与语义规则

1. 使用路径 allowlist，不用“ denylist 应该能盖住私件”的推断。
2. 防 zip-slip、绝对路径、符号链接逃逸、重复条目和超长路径。
3. 同时记录 bytes/text 双哈希；旧 BOM 文件保留并显式标策略，新工件统一 UTF-8 无 BOM。
4. `archive verify` 先对账 required_paths、inventory、链头、计数，再运行 historian/judge；空骨架 judge PASS 不算归档通过。
5. 公开快照与私有完整档案分开：
   - 当前公开快照只能声称 `main@c79acc5` 的 14 事件链完整；
   - 原机若存在更长混链，只能制作 private-full；
   - 从混链过滤出的公开材料是新快照，**不得宣称是原历史链的完整验证**。
6. mtime sidecar 只保存已有信息，不能把 checkout 时间洗成创作时间；无法证明时标 `legacy_timing_unverifiable`。

### 验收

- 缺任一 evidence/probe payload、HEAD 不符、计数不符、私件混入均 must-fail；
- 两次确定性打包的 manifest 一致；
- `archive verify --expect-manifest-hash` 可拒绝被同步篡改的 zip + manifest。

---

## PR-01C · 真实便携发行基线

**标签**：`release`<br>
**依赖**：PR-01A；归档功能可与本 PR 并行<br>
**范围控制**：不做 runtime 退跟踪。

### 实施步骤

1. `build-portable` 改为 staging → manifest 校验 → 临时 target init → judge → registry check → 原子替换。
2. 修复目录过滤只匹配文件而漏掉 fixtures 目录的问题；缺失必需文件即失败。
3. 当前旧 dist 只保留为历史参考，新的 dist 不得手工编辑。
4. dist 验收增加 policy 解析、Schema 完整性和 import 可达性测试。
5. 另开独立、需 Sponsor 批准的 runtime 清理 PR；不得夹带在本 PR 中。

### 验收

- 从实际 dist 初始化并运行 judge/registry check；
- 缺少 registry、policies、tool snapshots 或新模块时构建必红；
- 构建中途失败不会留下半份正式 dist。

---

## PR-02A · Context、Findings、Report

**标签**：`refactor`、`no-rule-change`<br>
**依赖**：PR-01A；建议 PR-01B/C 完成后再合并

### 实施步骤

1. `ArtifactStore` 统一读取、索引与哈希，显式 `bytes-v1` / `utf8-text-v1`。
2. `WorkspaceContext` 建立全部工件、历史、工具与策略索引。
3. 所有 error/warning 映射到稳定 code；保留旧 errors 数组与文案。
4. 报告加入 independence/assurance/coverage/gate_results。
5. `--task` 在本 PR 保持现有语义；任何“局部化”改动另开 behavior-change PR。

### 验收

- 完整报告 golden（errors + warnings + counts）一致；
- 归档审计不写被验目录；
- 不出现超过 20% 的非预期性能回退。

---

## PR-02B · 按工件族迁移规则

**标签**：`refactor`、`no-rule-change`<br>
**依赖**：PR-02A<br>
**拆分**：至少 5 个可独立回滚的小 PR，不再以一个大 PR 搬完整 judge。

### 顺序

1. tool/source/ledger；
2. evidence/hypothesis/matrix；
3. probe/suite/dryrun；
4. kill/map/inference；
5. v6.2–v6.4 跨工件 gates。

每个小 PR 必须：

- 先注册 `validate/finalize` 两阶段 owning gate；
- 证明每条旧 error/warning 有且只有一个新 owner；
- 打乱 gate 注册顺序后结果不变；
- 完整 golden 一致后才允许合并。

TOOL-ID 的旧结果识别先迁入 `rules/legacy/tool-results.mjs`，避免把“核心无 TOOL-ID”的验收推迟到 PR-06。

---

## PR-03A · Policy Resolver 与不可自声明的 legacy scope

**标签**：`architecture + governance`<br>
**依赖**：PR-02B<br>
**注意**：所有 full-v6x policy 初始均为 `enabled:false`。

### legacy scope 文件

`policies/legacy-p1.scope.json` 由引擎侧维护，至少包含：

```text
campaign_id
artifact_path_globs + exact hashes
migration_snapshot{board_sha256,tasks_sha256,commitment_sha256}
eligible_through_seq
sponsor_approval_ref
allowed_findings[]
```

规则：

1. 工作区在承诺卡写 `campaign_policy: legacy-p1` **没有授权作用**。
2. legacy 只能由 resolver 命中 scope 文件；任何新 campaign-freeze/recon-sealed 晚于 `eligible_through_seq` 即失去资格。`migration_snapshot` 中的 board/tasks/commitment 哈希只用于**一次性确认迁移对象**，不是要求动态 board 永远不变的活条件；确认后由不可变 governance 承接，后续派生字段变化不使 legacy 失效。
3. 无法唯一解析时返回 `policy_resolution_required`，不默认 latest 或 legacy。
4. `campaign_policy` 与 lens 哈希进入 campaign governance 和冻结票据。
5. `board.degraded_single_model` 只声明环境事实，不能给 full 战役提供全局豁免。full 战役在冻结 governance 中引用的降级债必须同时满足：债卡为 open、债卡哈希匹配、债 ID 位于引擎侧 `degraded-models.allowlist`、并附 Sponsor attestation。Lead 新写一张 D 卡或复用 D-0002 本身不构成豁免资格。
6. legacy 报告允许机械完整性通过，但必须标 `independence_status=degraded` 与 `assurance_level=legacy_unattested`，不得宣称异构红队。
7. D-0014 缺失与 D-0002 状态矛盾由单独数据对账 PR 处理；不得在 PR-00 或本 PR 为凑绿临时造卡。

### 验收

- 新战役自写 legacy-p1 被拒绝；
- scope 外文件、超 seq、哈希不符均无法使用 legacy；
- legacy-p1 的机械 PASS 不消除 degraded/assurance 标记。

---

## PR-03B · 版本失败关闭与策略激活

**标签**：`behavior-change`<br>
**依赖**：PR-03A

### 实施步骤

1. 所有 `=== 2 / !== 2` 改为“工件类型 → accepted_versions + adapter”查询。
2. 无版本旧工件只能由精确 legacy scope 映射；scope 外的无版本工件不得自动视为 v1。
3. 新增 v3 护照、v3 承诺、v4 假说等攻击用例，分别验证时序、去重、异常继承、骨架不能绕过。
4. full policy 只有在对应测试与真实工件覆盖就绪后才能从 `enabled:false` 转为 true；每个激活独立 PR。
5. 新 `tool_bindings` 不通过升高旧 `schema_version` 实现，避免与旧闸门冲突。

### 验收

- 未知版本一律 fail-closed；
- full policy 未激活时即使工作区自声明也不能使用；
- legacy scope 内旧工件行为保持。

---

## PR-04A · 冻结幂等、写路径锁与事件治理

**标签**：`integrity + behavior-change`<br>
**依赖**：PR-03B

### 实施步骤

1. 冻结前读取既有票据与链：
   - 同字节同事件 → 返回原结果，不追加；
   - 不同内容 → 拒绝，要求新 campaign 或显式 supersede；
   - 有票无事件/有事件无票 → 进入显式恢复流程，不直接覆盖。
2. 票据临时文件 + rename；锁覆盖 freeze、append、fail、register 等所有写链命令。
3. 事件类型白名单，每类具有 Schema、campaign_id、artifact path+hash、role 与 workspace_id。
4. `recon-sealed` exactly-one；PF/freeze 相互记录 `(seq,hash)`。
5. 新增 `outcome-extracted`，护照/kill/settlement 的结果工件必须入链并位于 freeze 之后。
6. 写命令必须绑定 genesis workspace_id，不能用 `--root` 在任意目录制造“合法历史”。

### 验收

- 连续两次冻结后历史链仍绿，第二次不追加；
- 修改 C/DM/H 后重复冻结被拒绝，不覆盖旧票；
- 并发 append/freeze 不产生 seq 冲突或 HEAD 撕裂；
- 伪造 recon-sealed、PF 顺序错误、outcome 未入链均 must-fail。

---

## PR-04B · 独立 oracle 与“有限共享”原则

**标签**：`verification-architecture`<br>
**依赖**：PR-04A

### 原则

- 共享：canonical、哈希、路径、读取原语、机器可读契约数据。
- 不盲目共享：方向判决、术语覆盖、PF 结论等高风险语义谓词。

Historian/preflight 与 Judge/audit 对高风险规则保留独立实现，避免同一个 bug 同时签票与验收。

### 独立 oracle

1. `tests/oracle/` 由 Skeptic 独立编写输入→期望表，两边分别执行。
2. 增加随机化差分测试，覆盖：
   - `cell_orders` 数字/字符串/空格的归一差异；
   - 术语大小写、全角、别名；
   - `GI`、`Gastro-intestinal disorders` 等不被当前正则识别的器官值；
   - 缺 Schema、缺绑定、缺 recon 的交叉缺陷。
3. ARCH-T17 不再以“共用代码且结果一致”为通过条件，而以“独立 fixture 表两边都作出正确判决”为条件。
4. 现有 targetOrgan 逃生逻辑先留在 legacy，修复单独提 behavior-change PR。

---

## PR-05 · 领域透镜、campaign governance 与 board 分离

**标签**：`architecture + behavior-change`<br>
**依赖**：PR-04B

### 5.1 透镜信任边界

1. domains/Schema/policy 只从 engineRoot 加载并纳入 manifest 哈希。
2. 每个 handler 声明参数 Schema、允许范围和兼容 result_mode；未知参数或不兼容模态 fail-closed。
3. PF/recon 新版本加入 domain_id；旧版本由 legacy scope 推导。
4. 核心/领域 Schema 按 `(kind,version,domain)` 分派，不能把“固定四项变 optional”当作解耦。
5. 冻结绑定 lens/policy 哈希；工作区不得新增“宽松透镜”。

### 5.2 不可变 campaign governance

新增 `campaign/governance.json`，包含：

- campaign_id、goal_id、policy_id/version、domain/lens 版本与哈希；
- independence 模式及真实开放债引用；
- 必需的 Skeptic/Reader 角色与模型独立性要求；
- allowed tool policy；
- Sponsor approvals / legacy scope ref（如适用）。

**冻结绑定 governance，不绑定整个动态 board。** 后续 board 的任务状态、债务投影和 settlement 引用可以变化，但不能删除治理中要求的独立审查角色。

### 5.3 board declared / derived

- `declared`：campaign_id、goal_id、policy flags、Sponsor attestation ref、legacy 任务成员清单；
- `derived`：debts、settlements 引用、任务计数和投影状态。

旧任务卡没有 campaign_id，legacy 成员关系由 scope 中的精确清单提供，不回填旧卡。`graduated` 只能来自 Sponsor 类型 settlement + 外部 attestation，不能由 Lead 自写 settlement 派生。

### 5.4 验收

- macro/mechanistic 无 AE/器官/participantFlow 字段可完成对应战役；
- clinical 缺必需字段仍红；
- 删除 board 中 Skeptic 任务不会消除 governance 的审查要求；
- lens 参数越界、模态不符、恶意 import/eval/远程 ref 全部失败。

---

## PR-06A · 工具 legacy epoch 0 与结果适配器

**标签**：`tool-migration + legacy`<br>
**依赖**：PR-05

### epoch 0 的诚实定义

- epoch 0 是**迁移时回填基线**，不是证据签发时的原始注册证明；
- 现有工具卡、源码、报告从 `main@c79acc5` 的 Git 对象形成 `retroactive_snapshot`，不是从可能已漂移的工作树补拍；
- 旧证据显示 `tool_binding_assurance=legacy_unattested`；
- 在新 Judge 能识别 epoch 0 之前，现有工具源码与卡保持字节冻结；
- 支持 epoch 0 后允许同 tool_id 发行新版本，但旧证据仍解析 epoch 0，不能被新卡重判；不必强迫所有新工具换新 ID。

### 实施步骤

1. registry v2 保留旧 `tools` 数组，新增 entries、卡/源码/报告哈希和 epoch。
2. 旧结果只由 legacy Schema 映射识别；不执行工具源码。
3. 结果 tool_id 必须与护照 tool_id 一致，缺失或不一致按策略报错。
4. v1 registry 保持权威，v2 由 campaign policy 显式启用，支持独立回滚。
5. 新增 `legacy_evidence_epoch_reissue_forbidden`：在 epoch 0 支持上线前重注册导致旧证据失配必须失败。

### 验收

- 旧 26 条 verified 可复算，但不被升级宣称为“原签发 epoch 已证明”；
- 当前卡语义被修改会被 entry 哈希抓住；
- 旧证据不会因新工具版本发布而静默改用新卡。

---

## PR-06B · 新结果协议、passport_protocol 与冻结工具集合

**标签**：`tool-protocol + behavior-change`<br>
**依赖**：PR-06A

### 协议分离

- 工件 `schema_version`：继续描述护照自身版本；
- `passport_protocol`：例如 `drwho.evidence.tool-bindings.v1`，声明是否存在工具绑定；
- `result.protocol_version=2`：声明结果信封与模态。

新 policy 要求新护照必须带 `passport_protocol` 和 `tool_bindings[]`；legacy policy 下的旧护照可没有。结果检测顺序为 protocol 优先，未知 protocol/mode 即 error。

### v1 → v2 的显式结果适配

现有工具不会在迁移当天突然产出 v2 信封，因此提供两条合法路径：

1. **legacy-result-adapter**：由经评审的引擎适配器读取原 v1 结果，生成新的派生 v2 信封。信封必须带 `adapter_version`、原 `result_schema`、原结果 SHA-256、`emitted_by=legacy-result-adapter` 和实际模态；不得伪装成工具原生 v2 输出，原结果字节保持不变。
2. **工具原生 v2**：后续工具版本在重新校准后原生输出 v2；旧版本和旧结果仍走 epoch 0，不被覆盖。

新 policy 的护照可同时引用原结果哈希与派生信封哈希。适配器本身也纳入工具绑定和 release manifest，未登记适配器、源哈希不符或模态不一致均失败。

### 工具绑定

每个 binding 至少包含：

```text
role / tool_id / tool_version
card_sha256 / artifact_sha256 / registry_epoch
result_schema / result_mode
```

多阶段分为 extraction / inference / verification；提取器不能单独签 verified。

### 冻结工具集合

冻结票据绑定 `allowed_tools[]`：精确 tool_id、version、card hash、epoch，而非整个动态 registry。Judge 强制：

- 每个 binding 均在 allowed set；
- result/tool/card/epoch 一致；
- 新增无关工具不会使旧冻结失效；
- 越出 allowed set 报 `tool_epoch_outside_freeze_allowed_set`。

### 验收

- 新 policy 下缺 `passport_protocol` 或 binding 不得偷走 legacy 通道；
- v2 信封错 mode、未知 protocol、跨工具结果、epoch 不符均 must-fail；
- 现有 v1 工具可经登记适配器签出新协议护照，适配器版本/源结果哈希不符时失败；
- TOOL-0005 不改核心即可注册与签发。

---

## PR-06C · 校准依赖、语义重放与发行闭环

**标签**：`calibration + release`<br>
**依赖**：PR-06B

### 6.1 机器可读依赖

工具卡新增：

- `runtime_dependencies[]`；
- `calibration_dependencies[]`；
- 每项 path、sha256、role、是否必需。

TOOL-0002 必须覆盖 fixtures、校准脚本实际读取的 draft card 以及经过分类的输入快照。**不得复制整个 `tools/sandbox/cache/`。**

校准快照迁至 `tools/calibration/snapshots/` 并带独立 manifest；与研究 `sources/` 重叠的原始响应不得混入“synthetic-only”包。重放时由 legacy dependency adapter 把快照**在临时目录按旧脚本期待的 fixtures/cache 相对布局物化**，不改旧校准脚本、不覆盖原 cache，也不要求旧报告改路径。若旧校准依赖不满足隔离要求，则：

- 标记该旧报告为 `legacy_not_independently_replayable`；
- 先建立合成/隔离校准集，再把 replay 设为新注册必需条件。

### 6.2 重放不等于改写原报告

注册卡同时保存：

- `report_bytes_sha256`：原始报告存证；
- `report_semantic_digest`：剔除时间戳、环境字段后的规范化语义；
- `comparison_policy`：每工具的数值容差和跨引擎规则。

重放只在临时目录执行，比较：

- gate/case ID、pass/total、被测源码哈希；
- 组合报告底层报告哈希；
- 语义摘要及声明容差内的数值结果。

不得以重放后的 `generated_at/calibrated_at/node` 覆盖原报告或使原卡失配。Judge 不自动执行任意校准代码；只有 Registry 对经评审的工具在声明的离线沙箱中执行重放。

### 6.3 发行闭环

- init/build 从 registry entries 和依赖清单复制；
- runtime 与 calibration dependencies 分开打包；
- bootstrap/dist 实际执行工具 selftest；满足隔离与依赖条件后再执行 calibration replay；
- 缺依赖、目录为空、文件哈希不符均 fail-closed。

### 验收

- TOOL-0002 selftest 和符合条件的 replay 在 dist 中可运行；
- 不同时间/Node 环境下，符合 comparison_policy 的语义比较不被时间字段干扰；
- `pass < total`、主体漂移、底层报告漂移、缺 fixture/draft/snapshot 全部 must-fail。

---

## PR-07 · 全量最终验收与发行

**标签**：`release`<br>
**依赖**：PR-06C<br>
**不包含 Lite**

1. 从干净目录执行：build → bootstrap → judge → full negative suite → registry check → archive verify。
2. 对真实可用私人工件先做 inventory；缺 P20/P22 实物时不得声称它们已被回归覆盖。
3. README/文档只更新明确标注的机器状态块，不重写人类规则与 Sponsor 约定。
4. Skeptic 用全新上下文对最终变更做攻击审查，Reader 盲读迁移说明。
5. 形成 release approval，记录 engine commit、manifest hash、archive hash、报告计数和剩余风险。

---

## 5. 测试矩阵（修订版）

| ID | 必须证明 |
|---|---|
| ARCH-T01 | 纯夹具基线不受主仓工件和红状态影响 |
| ARCH-T02 | 完整 golden（errors+warnings+counts）在纯移动后一致 |
| ARCH-T03 | 受保护清单来自基线 Git 对象，当前工作树漂移不会反向认证 |
| ARCH-T04 | 缺 Schema、坏 Schema、远程 ref、未知关键字全部失败 |
| ARCH-T05 | 空骨架/缺 payload/链头或计数不符的归档不能靠 judge PASS 通过 |
| ARCH-T06 | zip-slip、符号链接、重复条目、私件混入均被拒绝 |
| ARCH-T07 | 工作区自声明 legacy/degraded/lens/epoch 均无效 |
| ARCH-T08 | 未知工件版本、未知 policy、未知 protocol/mode 全部 fail-closed |
| ARCH-T09 | full policy 未激活前不能使用；scope 外无版本工件不自动成为 v1 |
| ARCH-T10 | 高风险规则由独立 oracle 验证，而不是只证明共享实现自洽 |
| ARCH-T11 | 冻结同字节幂等、不同内容拒绝、并发不撕裂、全链持续可验证 |
| ARCH-T12 | outcome 未入链、顺序错误、workspace_id 不符均失败 |
| ARCH-T13 | mtime 丢失只标 unverifiable，不能被 sidecar 或 checkout 时间洗白 |
| ARCH-T14 | macro/mechanistic 不需要临床字段，clinical 缺字段仍失败 |
| ARCH-T15 | lens 参数越界、模态不符、恶意代码/远程路径均失败 |
| ARCH-T16 | 删除 board 中 critic 任务不能绕过 governance 的审查要求 |
| ARCH-T17 | epoch 0 只标 retroactive/legacy_unattested，不能冒充原签发证明 |
| ARCH-T18 | 结果/tool/card/epoch 不一致、越出 allowed_tools 全部失败 |
| ARCH-T19 | 新 policy 缺 passport_protocol/binding 不能走 legacy 通道 |
| ARCH-T20 | TOOL-0005 不改核心即可注册、签发、初始化、发行 |
| ARCH-T21 | 校准缺 fixture/draft/snapshot、部分通过、主体或底层漂移均失败 |
| ARCH-T22 | 重放只写临时目录，语义比较不受时间戳/环境字段干扰 |
| ARCH-T23 | 实际 dist 含全部 import/policy/registry/依赖，selftest 可运行 |
| ARCH-T24 | bytes-v1 与 utf8-text-v1、BOM、换行策略明确且可复算 |

---

## 6. 角色与审查分工

| 角色 | 责任 | 限制 |
|---|---|---|
| Human Sponsor | 批准 public/private 边界、legacy scope、行为变更、runtime 清理、最终发行 | 不得口头豁免 |
| Builder | 引擎、policy、lens handler、release | 不改旧工件凑绿 |
| Calibrator | 校准依赖、独立实现、语义重放 | 不自校自批，不改旧证据 |
| Skeptic | 独立 oracle、攻击实现、反例复现 | 不与 Builder 共享上下文 |
| Reader | 盲读迁移说明和报告 | 不参与写作 |
| Judge / Historian | 最终裁决 / 受控写入 | 不被 LLM 覆盖 |

本次会话 `list_subagent_models` 只返回 `kimi-coding/k3.1-pro`，因此本次挑战只能声明“全新上下文独立审查”。历史 D-0002 记录的是当时的 `deepseek-official/deepseek-flash` 环境；二者是不同时间的环境事实，方案不得混写，正式战役仍需保留对应的 degraded 开放债。

---

## 7. 风险登记（新增/修订）

| 风险 | 控制 |
|---|---|
| 用纯夹具绿掩盖主仓真实红 | 报告分开保存 characterization 与 fixture；主仓问题单独对账，不强制 PR-00 修数据 |
| legacy scope 成为永久弱化通道 | 精确路径+哈希+seq+Sponsor 批准；新战役自声明无效 |
| 动态 board 被误冻结或删任务绕审 | 冻结 governance，不冻结整个 board；critic 要求来自 governance |
| mtime/链序被当作物理时间 | assurance 分级；无外部锚只标 local_sequence_only |
| 回填工具快照被当作原始签发证明 | epoch 0 强制 retroactive/legacy_unattested 标记 |
| 共享定义造成共模 bug | 高风险谓词双实现 + 独立 oracle + 差分测试 |
| 校准重放破坏原哈希 | 临时重放 + bytes hash 与 semantic digest 分离 |
| 校准快照污染研究数据 | curated snapshots + 来源分类；重叠时禁止宣称 synthetic-only |
| 新协议借 legacy 逃逸 | passport_protocol 独立判别，新 policy 强制 binding |
| PR 过大无法回滚 | 00/01/02/06 全拆小，各自独立 gate 和回滚 |
| 私件缺失却宣称全量兼容 | 明确实物覆盖范围，私件未盘点前不宣称 P20/P22 已验证 |
| Lite 扩大交付范围 | 从当前版本剔除，另立需求与 PR |

---

## 8. 完成定义（DoD）

### Release A：可信基线

- PR-00A 至 PR-04B 完成；
- 纯夹具全绿，Schema/版本/协议失败关闭；
- 旧报告 golden 完整，冻结写路径幂等；
- legacy scope 不可自声明，独立 oracle 生效；
- 归档和实际 dist 不再只靠空骨架 PASS。

### Release B：领域与工具解耦

- PR-05 至 PR-07 完成；
- 新领域、新工具无需修改通用内核；
- board/governance 来源清晰，Sponsor 裁决不可由 Lead 派生；
- 旧工具/证据不被回填快照重新解释；
- 新工具绑定进入冻结 allowed set；
- 校准依赖完整，语义重放可重复；
- 实际 dist、公开归档与历史链全部通过验收。

**Lite 不属于本版本 DoD。**

---

## 9. 第一周的具体执行清单

只启动 PR-00A，不同时开其他分支：

1. 写 `FixtureBuilder`，建立 empty 基线；
2. 修复三个 CL/src 夹具引用错误；
3. 为 V62-05/06 自建完整父假说；
4. 从 `main@c79acc5` 的 Git 对象生成受保护清单；
5. 保存完整 errors+warnings+counts golden；
6. 在至少两个临时目录跑全套；
7. 提交 test-only diff，附原始 95/100 → 目标 100/100 的逐 case 对照；
8. Skeptic 复核“没有通过隐藏主仓错误来换绿”。

**PR-00A 未达标前，不进入 Schema 搬家或内核重构。**

---

## 10. 对抗审查处理记录

### 10.1 接受并已修改

| 质疑 | 处理 |
|---|---|
| 主仓红与测试基线循环依赖 | 改为纯 fixture baseline；主仓红只作 characterization |
| 缺 Schema 仍 PASS | 新增 PR-00B，引擎输入失败关闭 |
| archive 不能只跑 judge | MANIFEST 增加 inventory/链头/计数/外部批准哈希，先对账再跑 judge |
| legacy 可自声明 | 引擎侧精确 scope + hashes + seq + Sponsor approval |
| 动态 board 哈希会让 legacy 随日常变化失效 | board/tasks/commitment 哈希仅用于迁移时一次性识别，后续由不可变 governance 承接 |
| Lead 可自写开放债取得降级豁免 | 降级债还需 open + 卡哈希 + 引擎 allowlist + Sponsor attestation |
| 现有 v1 工具无法直接签发 v2 结果 | 登记 legacy-result-adapter，保留源结果哈希并明确非原生 v2；原生 v2 留待后续校准 |
| full policy 可能先于版本收紧激活 | 所有 full policy 初始 disabled，逐项激活 |
| 共享谓词导致共模 bug | 高风险规则双实现 + 独立 oracle，不只测“两边一致” |
| 冻结覆盖与并发可毁链 | 同字节幂等、不同拒绝、全写路径加锁、恢复流程 |
| epoch 0 是回填而非原证明 | 强制 retroactive/legacy_unattested 标记 |
| 新 binding 与 schema_version 冲突 | 独立 passport_protocol，新 policy 强制，旧 schema_version 不被迫升级 |
| 校准依赖不完整 | runtime/calibration dependencies + curated snapshots + dist 实测 |
| 重放改变报告哈希 | bytes hash 与 semantic digest 分离，临时目录重放 |
| manifest 漏新模块/策略/registry | 单一 manifest + import 可达性测试 |
| board 派生会丢失 Sponsor/环境状态 | declared/derived 分离 + 不可变 governance + Sponsor attestation |
| PR-01/02/06 过大 | 拆成 00A/00B、01A/B/C、02A/B、06A/B/C |
| 私件与混链不能公开全验 | public snapshot 与 private-full 分离，过滤快照不冒充原链 |
| 当前可验证需求不足、Lite 过早 | Lite 从当前版本剔除 |

### 10.2 部分接受，采用更约束的修法

| 质疑 | 本方案选择 |
|---|---|
| “先补 D-0014/board 让主仓绿” | 不为测试凑绿改旧数据；债务数据另开 Sponsor 对账 PR，测试不依赖它 |
| “绑定整个 board/manifest 字节” | 不绑定动态 board；改绑不可变 governance，派生字段允许变化 |
| “mtime sidecar 可恢复旧时序证明” | 只能保存现有证据；原 mtime 已丢失时标 unverifiable，不追认 prospective |
| “链序可替代物理时钟” | 链序只证明追加顺序；无外部锚只标 local_sequence_only |
| “所有高风险纯定义都应共享” | 只共享原语和契约数据，高风险谓词保留独立实现 |
| “新工具版本必须换 tool_id” | 不必；epoch 0 支持后可同 ID 发新版，旧证据仍固定旧快照 |
| “当前路由应写回 deepseek-flash” | 不写回；区分历史工件环境与会话当前 Kimi 路由 |

### 10.3 不接受的做法

- 通过修改旧 board、任务卡或债卡使测试基线 artificially green；
- 把 checkout 的 mtime 写入清单后当成创作时间；
- 把过滤后的混链称为“原历史链完整验证”；
- 把当前回填工具快照称为“证据签发时的注册状态”；
- 为了降低复杂度而删除所有 legacy/独立性约束；
- 在没有实物的情况下声称 P20/P22 已回归覆盖。

---

## 11. 剩余需 Sponsor 决策的事项

这些不是 Builder 可以自行决定的技术细节：

1. 公开工作区 of record：当前 14 事件公开快照与原机可能存在的私链如何各自保存；
2. D-0014 缺失、D-0002 open 与文档“已结案”之间的真实债务状态；
3. legacy scope 的精确文件清单、eligible_through_seq 与批准人；
4. P20/P22 私人工件是否可用于私有回归，及 P22 双字典例外的原始票据/矩阵哈希；
5. runtime 文件退出 Git 跟踪的具体清单与时机；
6. 哪些历史校准输入能与研究数据隔离，哪些只能标 `legacy_not_independently_replayable`；
7. 是否引入外部签名 tag/Sponsor attestation 作为新战役的高保证冻结锚。

---

## 12. 后续独立需求：Lite（本版本不实施）

只有在 Release B 稳定且出现真实轻量研究需求后，才另立 `exploration.descriptive`：

- 只允许来源、重算、描述性证据和开放问题；
- 不允许 freeze、正式 settlement、graduation、prospective_test；
- 已有材料升级正式战役时只能作为 prior_anchor 或 retrospective；
- 不得以 Lite 报告替代 Full judge。

它不再是本轮架构解耦的前置依赖，也不用来证明项目“更易用”。
