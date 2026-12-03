# DrWHO v7 具体实施方案：单源契约编译器与抗噪梯度收敛引擎

> 状态：**v1.3 · Sponsor 已书面确认 D1–D5 与 C-12（2026-12-03）；C-10 已补充「开跑前读取 DSH 可用模型清单」；release approval 改为「完整实验后签」并已加代码前置门**
> 修订：v1.1 修正了 v1.0 的 5 个 BLOCKER（schema 登记、historian 分权顺序、commitment 版本、E2E 夹具、v7 版本准入）与数学契约（双侧功效、七态优先级、聚合、D_power 归一、ECS 定位、单位表）；v1.2 按 Sponsor 2026-12-02 裁决固化：偏差 0.10/0.80/拒收 non_monotone、C-12 判别率双闸、P2 回放公开、跨战役限同 WS、归档回归条件硬门；v1.3 记录 2026-12-03 Sponsor 确认，并把 release approval 重定义为「一次完整实验之后」的动作（见 §19）。
> 目标发行：EpistemeLab **v7.0.0**（引擎版本号由 `6.5.0-dev` 升为 `7.0.0`）
> 基线：`main@733e995`（v6.4.1 引擎根 `D:\DrWho`；研究库 `D:\DrWho-studies`）
> 依据：`plans/v7-epistemic-convergence-blueprint.html`（v7 蓝图，2026-12-02）
> 日期：2026-12-02
> 审查方式：3 个**全新上下文** `subagent` 分别攻击（A）代码与回归、（B）数学与认识论、（C）蓝图覆盖度与发行交付；本会话 `list_subagent_models` 仅返回 `deepseek-official/deepseek-flash` 一条路由，故只能声明「全新上下文独立审查」，**不声称异构模型独立性**（与 `plans/architecture-decoupling-implementation.md` §6 同一降级口径）。

---

## 0. 现状核验：哪些蓝图判断成立、哪些必须修正

### 0.1 基线实测（2026-12-02，本机）

| 检查 | 命令 | 结果 |
|---|---|---|
| 判卷负测 | `node scripts/test-judge.mjs` | **PASS**：must-fail 103/103 caught、must-pass 2/2、FALSE-ALARM 0、fixture-error 0、工程性 case 全 ok |
| 架构验收 | `node tests/architecture/run.mjs` | **PASS**：23/23 |
| P2 归档（只读，报告写临时目录） | `node scripts/judge.mjs --root D:\DrWho-studies\archives\P2-sleep-cardiac-1\final --report %TEMP%\p2.json` | **PASS**（evidence=10/hypotheses=5/kills=2/history=8/recon=1/tickets=1） |
| P1 legacy 归档 | `node scripts/judge.mjs --root D:\DrWho-studies\archives\P0-P1-legacy --report %TEMP%\p1.json` | **PASS**（legacy-p1 降级 warning、T-0001 历史哈希漂移 warning 保留） |
| 研究库总账 | `D:\DrWho-studies\catalog.json` | campaigns=0、explorations=2、archives=3、open_debts=3、pending_predictions=0 |

结论：**v6.4.1 负测基线真实可靠（103/103）**；蓝图所说「局部负测极密、跨命令正向闭环缺失」属实——`tests/studies/run.mjs` 只验证 init/list/verify/archive 的空壳闭环，没有任何从 `studies init` 到 `full-v641` 冻结/结算的正向用例。

归档回归必须记录 **status + errors.length + warnings.length** 三字段：P1 = `PASS / 0 / 7`（legacy policy 降级、T-0001 工件漂移、3 条 probe 旧格式、2 条 kill 旧格式），P2 = `PASS / 0 / 0`；只断言 `status=pass` 不足以证明「零变化」。

### 0.2 三处阻断缺陷：逐行核验（全部成立，行号以基线为准）

**缺陷 A · 自举丢失 v2 `entries`，导致 `full-v641` 冻结票据缺 `allowed_tools`。**
`scripts/init-workspace.mjs:218–226` 当前代码：

```js
import { readJsonSafe } from './lib.mjs';   // v1.0 片段漏了这行；init-workspace 原本没有该 import
/* ---------- 7. 核心工具注册由 manifest 中已复制的 registry 决定 ---------- */
let coreTools = [];
const sourceRegistry = JSON.parse(fs.readFileSync(path.join(SOURCE, 'tools', 'registry.json'), 'utf8'));
if (withCoreTools) {
  coreTools = Array.isArray(sourceRegistry.tools) ? sourceRegistry.tools : [];
  writeJson('tools/registry.json', { schema: 'drwho.tool_registry.v1', tools: coreTools });
} else {
  writeJson('tools/registry.json', { schema: 'drwho.tool_registry.v1', tools: [] });
}
```

`SOURCE/tools/registry.json` 实际是 v2（含 4 个 `entries`、`epoch: EPOCH-0`，见 `tools/registry.json:1–129`），但这里被重写成 v1 且丢掉 `entries`/`epoch`。随后：
- `scripts/historian.mjs:462–469` 读 `toolRegistry.entries` 得空数组 → `allowedTools=[]` → 票据不写 `allowed_tools`（`historian.mjs:482` 的 `allowedTools.length ? {...} : {}`）；
- `scripts/judge.mjs:2328–2330` 在 `independence_required===true` 时强制票据必须有非空 `allowed_tools[]` → **任何 `--with-core-tools` 新建工作区一旦走 `full-v641` 冻结，必红**。
- 该后果没有被 `V641-07`（freeze-pass）抓住：`test-judge.mjs` 的 `v64Freeze()` **确实** spawn 了真实 `historian freeze-campaign`，但 V641-07 只断言 `freeze.status===0 && ticketExists && chainEvent`，**从不跑 judge**；而其他会跑 judge 的 v64 夹具没有 `campaign_policy:full-v641`，`independence_required===false`，`judge.mjs:2328` 的 `allowed_tools` 闸门根本不触发。
- 复现（本机实测）：`init-workspace --with-core-tools` 新建工作区后 `tools/registry.json` 为 `drwho.tool_registry.v1`、`entries` 缺失；随后 `historian freeze-campaign` 签出的票据无 `allowed_tools`。

**缺陷 B · `schema_version === 2` 硬等号使 v3 护照绕过三道闸门。**
`policies/full-v641.json:11–18` 明确 `evidence_passport: [2,3]`，但 `judge.mjs` 三处硬编码严格等于 2：

```js
// judge.mjs:2368  冻结后「哪些护照属于本战役」的选取
.filter(([id, doc]) => doc && doc.schema_version === 2 && (doc.frozen_against_seq === freezeEv.seq || supportIds.has(id)))
// judge.mjs:2421  contrast_key 全局唯一
if (!doc || doc.schema_version !== 2 || !doc.contrast_key) continue;
// judge.mjs:2445  源设计异常继承
if (!doc || doc.schema_version !== 2 || !doc.contrast_key) continue;
```

后果：v3 护照（v6.4 起 `full-v641` 的唯一合法护照形态）**完全绕过**「前瞻抓取必须晚于冻结」「同对比只能一张护照」「必须继承 recon 已记设计异常」三道 V63-06/09/10 闸门。P2 归档 10 张 v3 护照恰好字段齐全，所以这条漏门在存量绿档上看不出来。

**缺陷 C · 通用 `append` 可伪造 `campaign-freeze`。**
`scripts/historian.mjs:103–111` 的 `EVENT_TYPES` 包含 `campaign-freeze / recon-sealed / prefreeze-review / outcome-extracted`，而 `append()`（`:144–150`）直接把它交给 `appendEvent()`，只校验「类型在清单里 + payload 在工作区内 + JSON 可解析」。即：

```powershell
node scripts/historian.mjs append campaign-freeze judge/freeze-tickets/FAKE.json
```

可以不经 `freezeCampaign()` 的任何前置复核（承诺卡/JP/DM/H 数量、分组字典、PF 哈希、数据集对齐、H↔DM 镜像、recon 先序、术语穷尽）而直接在链上写入「冻结」事件。`judge.mjs:2294` 只按 `payload_path` 找 `campaign-freeze` 事件，不校验它是否由签票器产生，因此**这条伪造路径会实质污染物理冻结语义**。

### 0.3 蓝图数值勘误（必须在实现中修正，否则测试会写成假绿灯）

| # | 蓝图表述 | 核验 | 本方案处理 |
|---|---|---|---|
| 1 | `Power_gate = 1/(1+exp((MDE−\|θ\|)/(0.25·\|θ\|)))`，P2 回测「跌至 ≈0.0001」 | 代入 MDE=15.613、θ=2：指数 27.2 → `Power_gate≈1.5e-12`，**不是 1e-4**，蓝图自相矛盾；且 logistic 斜率无统计意义。蓝图验收 `<0.05` 也与 P2 实际双侧功效 0.0649 冲突 | 改用双侧精确 z 功效 `powerAtTarget = Φ(t−zα)+Φ(−t−zα)`（P2 = **0.064880**），剪枝阈值取 **0.10**（见 §3.1）；PR-09 回测按 0.0649±1e-4 断言 |
| 2 | 把 EIGR 称为「期望信息增益」 | `H_split` 是草稿池的**分歧香农熵**，不是后验期望信息增益；全票一致时它=0，但「全票一致且全错」的问题信息量最大，这是真实反例 | v1.1 更名为 **DIGR（Divergence-Information Gate Rate）**；`H_split=0` 只表示共识，不是「无信息」；J4 dissent 只在候选池层强制，剪枝条件改为「H_split=0 且无 dissent 题」；符号表 authored 身份在报告披露（§3.6） |
| 3 | 四态判定表 | 表内四态**不完备**：`U<−δ0 且 θ̂>−δ1`、`−δ1<L<−δ0`、CI 完全落在 ROPE 内等情形无归属；且把「CI 完全在无获益侧」与「反向危害」混为 `refuted` | 改为 §3.2 的**七态完备划分**（互斥穷尽、ROPE 优先、primary 规则聚合），区分 `refuted_directional` / `refuted_null_equivalent` / `refuted_insufficient_benefit` |
| 4 | Maximin 只要求 `min D_power ≥ 0.70` | 求和式闸门可被「7 个 w_r≈0.1 的低功效格」凑过 0.70，恰好放过蓝图最想拦的近亲假说 | 增加合取条件：每对假说必须存在**单格** `w_r ≥ 0.5 且 δ ≥ 0.7` 的分水岭格；`min D_power ≥ 0.70` 只是必要条件 |
| 5 | 「一次对比只发一张护照」门对 v3 失效 | 成立（缺陷 B） | PR-07A 修谓词；PR-07B/10 的前瞻/异常门复用同一 `isPassportV2Plus()` |
| 6 | P2 R9 单位错配「不影响方向」 | 方向确实不变（3.9 mg/dL = **39 mg/L**，仍为正、仍反获益方向）；但阈值 −0.5 mg/L = −0.05 mg/dL，未换算时比较的是 39 mg/L 对 −0.5 mg/L，**阈值量级差 10 倍**；且 R9 的 `decision_rule.metric` 写 mg/L、recon 表头写 mg/dl | PR-08 单位检查器按量纲归一并要求 `unit` 显式；P2 回放必须在统一单位后复算（见 §7.1、V7C-15） |
| 7 | sleep-heart DESIGN.md「18 字节静默漂移」 | 成立：`DESIGN.md` 现 11910 字节，`results/design-hash.json` 记录 `bytes: 11892`，即漂移 18 字节 | PR-07B 把设计哈希从「一次性生成物」升级为 `study.json` 内受 `studies verify` 守护的契约 |
| 8 | 「CRESCENT（n=36/49，配对 SD 更小）可作更大样本替代」 | 误导：若目标效应仍是 2 g/m²、σ≈11 g/m²，则 SE≈2.41、MDE₈₀≈6.76，功效≈0.13，仍远低于 0.80 | PR-09 回测**只验证「2 g/m² 目标被剪枝」**，并断言「换更大样本也必须让 \|θ_target\| 与 σ 匹配」，不宣称 CRESCENT 达标 |
| 9 | 蓝图说 `historian.mjs` 白名单只留 `failure / seed-payload` | 会误伤合法的 `probe-freeze-*` 预注册（`test-judge.mjs:635` 与 AGENTS 命令都在用） | §4.3 保留 `probe-freeze-<k>` 与专用 `dryrun/outcome` 通道，只封 `campaign-freeze/recon-sealed/prefreeze-review/outcome-extracted` 的**通用**入口 |
| 10 | 蓝图未提 schema/manifest/release 管线 | 新增 schema/脚本必须同步 `schemas/manifest.json`、`release/manifest.json`、`build-portable --check`；`ARCH-IMPORT` 会拒绝未入 manifest 的相对 import；**且 `judge.mjs:150-154` 会把任何未登记在 `schemas`/`SCHEMA_FILES` 的新 schema 判为 `declares unknown required schema`** | §12 把「四件套再生成 + dist 重建 + judge schema 登记」写成每个 PR 的 Definition of Done |
| 11 | 蓝图 §2.2 `mg/dL = 10 × mg/L = 10000 × pg/mL` | `1 mg = 1e9 pg`、`1 dL = 100 mL` → `1 mg/dL = 1e7 pg/mL`，蓝图 **少 1000 倍**；正确换算是 `1 mg/dL = 10 mg/L = 1e7 pg/mL = 1e4 ng/mL` | 单位表用 base-factor 表示：`mg/dL=10`、`mg/L=1`、`ng/mL=1e-3`、`pg/mL=1e-6`、`pg/dL=1e-8`；V7C-15 黄金用例锁定 |
| 12 | v7 工件版本与「已启用策略」 | `full-v641` 不接受 kill v6 / H v4 / DM v4 / recon v3；若各 PR 直接把 v7 工件写进 must-pass，会触发 `unsupported_artifact_version` | 每个引入新版本的 PR 在 **fixture 内**把 `full-v70.enabled` 置真（引擎侧保持 false 到 PR-10C）；`full-v70.accepted_versions` 按 PR 递增（kill6 → H4/DM4 → recon3 → IN2/SP2/JP2），judge 新增条件 `requireAcceptedVersion` 调用 |

> **Sponsor 裁决（2026-12-02）**：上表 #1（剪枝阈值）、#3（七态）、#4（Maximin 合取）、#11（单位换算）等与蓝图原文的偏差，已按 §16.5 D1 接受并固化到 §3/§8.5/C-12；#12（版本准入）按 D2/D5 的 fixture 内启用方案执行。

### 0.4 研究库实绩核验（P2 作为唯一可复算的 v6.4.1 全链路样本）

- `archives/P2-sleep-cardiac-1/final`：1 张冻结票据（seq=3）、1 张 PF、1 份 recon v2、DM v3、5 张 H v3、10 张 v3 护照、2 张 kill v5、1 份 IN-0001、1 份 settlement（`status: not_passed`）。
- R1（NCT01261390，LV mass，n=16/17）：MD=−6.5，Welch 95% CI **[−18.5104, +5.5104]**，与蓝图引用一致；K-0001 `kill_rate = {killed:5,total:5,rate:1.0}`，即蓝图批评的「5/5=100% 虚高击杀率」**实锤**。
- R9（NCT01446913，CRP，n=82/84，单位 mg/dl）：MD=+3.9，CI [0.3224, 7.4776]；而 `H-0002.json` 的 decision_rule metric 写「R9 CRP 变化组间差（**mg/L**）」——单位错配实锤；R2 表头单位 `m/m2`（应为 `mL/m2`）亦在 recon 原文。
- K-0001 的 `hypothesis_decision_details` 同时写明：H-0001/H-0005 的若干规则是「CI 未排除阈值/含 0」。按新七态语义（§3.2/§5.5）忠实映射，回放结果应为 **4 refuted（H-0001/H-0002/H-0003/H-0004）+ 1 inconclusive（H-0005）**：H-0001 的 R3 规则 CI 上界 2.0051 < MCID 3，属「排除 MCID 获益」（`refuted_insufficient_benefit`），而 H-0005 全部规则跨阈值 → 不再 kill。**这是演示性回放，不是重判**；旧 5/5 与任何 4/4 都不得作为判别力证据（§3.2 的 decided_count/CP 下界规则）。
- `explorations/sleep-heart`：`DESIGN.md` 11910 B vs 记录 11892 B（18 B 漂移）；`explorations/compaction-quality` 结构同理。探索层当前**没有任何设计哈希守护命令**——`studies verify` 对 exploration 只检查 `study.json` 是否存在（`scripts/studies.mjs:382–387`）。

### 0.5 开工结论

**可以开工，但顺序必须调整为：先修主干（PR-07A），再语义纠偏（PR-07B），最后才允许编译器/搜索/梯度三件套。** 任何把 PR-08/09/10 放在 PR-07A 之前的排期都会让新 gate 建立在「v3 护照漏门 + 票据不可签 + 冻结可伪造」的流沙上。

---

## 1. 目标与非目标

### 1.1 本版本交付

1. **PR-07A 主干闭环**：自举 v2 registry 快照、v3 护照谓词、签票入口独占、从 `studies init` 到 `full-v641` 结算的 E2E 正向闭环。
2. **PR-07B 认识论纠偏**：七态判定机（`scripts/decision/states.mjs`）、kill v6、双比率（对比级与假设级分存，带 CI/not_estimable）、不够功效自动入边界卡、Exploration→Campaign 二级火箭（`studies promote` + 设计哈希守护 + hold-out 隔离）。
3. **PR-08 单源契约编译器**：`hypothesis_spec` 单一输入 → 确定性编译出 H/DM/power-mask；单位/估计量/符号静态检查；macro/system/case 三大非临床透镜实质 handler。
4. **PR-09 先验功效与分歧闸门**：recon v3（`denom_by_outcome` + `prior_sd_reference` + `prior_baseline_rate`）、`scripts/power/mde.mjs`、JP v2 的 DIGR（含四道硬剪枝，字段名沿用 `eigr`）、构造空间 v2（`cell_refine` / `axis_rotate` + 映射守恒）。
5. **PR-10 梯度与势函数**：Inference v2 精度加权残差张量与 logBF、抗噪进化硬约束、Maximin 合取闸门、ECS 势函数与碎片化熔断、`policies/full-v70.json` 与激活。
6. **配套**：schema/manifest/release 管线、dist 重建、测试矩阵（must-fail/must-pass/E2E/归档回归）、文档与约定修订。

### 1.2 本版本不做

- 不重写 TOOL-0001..0004 的统计算法；不新增证据生产工具（MDE/ECS 是**引擎契约计算**，不签 `verified` 护照）。
- 不改写、不重签、不删除任何 `archives/` 历史链字节；P2 的 `K-0001` 与 settlement 原样封存，新语义只用于**回放演示**与新战役。
- 不把 `RAG`、向量库、LLM 评分器引入内核；所有新闸门必须是确定性 JSON 工件 + 纯函数。
- 不做 Lite/thin workspace；不合并私链；不补造 P20/P22 工件。
- 不激活 `full-v70` 直到 PR-10B 的激活 PR 单独通过。

---

## 2. 不可破坏的不变量

| 编号 | 不变量 | 验证方式 |
|---|---|---|
| INV-01 | 公开历史旧事件的 `seq/hash/payload_path/payload_hash` 不变 | 与 `audit/protected-files.v1.json`（baseline `main@c79acc5`）对账；历史归档只读复核前后 status/warnings 不变 |
| INV-02 | 已锚定 payload 路径与内容不变 | judge/historian 现行为 + 归档回归 |
| INV-03 | `campaign-freeze / recon-sealed / prefreeze-review / outcome-extracted` 只能由专用内部函数签发 | 伪造 append 负测 |
| INV-04 | `full-v641`/`full-v70` 的护照闸门对**所有** `schema_version >= 2` 生效 | v3 篡改四连负测 |
| INV-05 | Judge 仍是最终裁决；任何 LLM 不得覆盖 exit code | 全量负测 + 文档 |
| INV-06 | 未知版本/未知策略/未知协议/未知 lens handler 失败关闭 | 现有 ARCH-T08/T15 + 新 schema 用例 |
| INV-07 | 单源契约：H 卡与 DM 的 `expected_order` 必须由同一编译器推导，不得手写双份 | `compiled_artifact_drift` 负测 |
| INV-08 | 单位/估计量在冻结前静态检查，禁止静默换算 | `unit_dimension_mismatch` / `estimand_kind_mismatch` 负测 |
| INV-09 | 欠功效未定论不得计入击杀分子/分母，不得触发机制补丁 | 七态负测 + `supersedes_on_underpowered_noise` |
| INV-10 | 低信噪比残差不得驱动 `supersedes` | `info_weight`/`z_residual` 回读负测 |
| INV-11 | 冻结前高功效格两两可分（Maximin 合取闸门） | freeze-reject 负测 |
| INV-12 | 跨轮碎片化补丁熔断（连续两代 `boundary_split` 且 ECS 下降） | `degenerating_fragmentation` 负测 |
| INV-13 | 构造空间拓扑演化不得让高价值格蒸发 | `evolution_log` 映射守恒负测 |
| INV-14 | Exploration 的设计哈希不可静默漂移；已暴露结局的数据不得冒充前瞻判决格 | `studies verify` / `promote` 负测 |
| INV-15 | v7 的引擎输入（schemas/policies/domains/handlers）只从 engineRoot 加载 | 现有边界 + 新 handler 注册表 |
| INV-16 | 新增 schema/脚本必须同时进入 `schemas/manifest.json` 与 `release/manifest.json` | `ARCH-IMPORT` + `build-portable --check` |
| INV-17 | 归档只读：不得为凑绿重签或改写 P2/P1 | 归档哈希与 judge 状态回归 |
| INV-18 | 无第二模型路由时不得声称异构独立性 | 报告 `independence_status=degraded` + 审查记录声明 |

---

## 3. 数学与判定规范（唯一权威定义，所有 PR 引用本节）

> 原则：所有公式必须给出**纯函数签名、可复算字段、边界拒绝码**；Judge 只允许「读工件 → 重算 → 比对」，不得调用 LLM 或任意工具代码。本节在 v1.1 按三轮对抗审查重写（记录见 §16）：修正了双侧功效漏尾项、二分类 H0 标准误、七态优先级、假设级聚合、D_power 无界、ECS 启发式定位、DIGR 命名等。

### 3.1 先验功效与 MDE（PR-07B 提供最小实现，PR-09A 扩展 recon 输入）

**符号**：α=0.05 双侧，power=0.80，`z_alpha = 1.959963984540054`，`z_power = 0.8416212335729143`，`K_MDE80 = z_alpha + z_power = 2.801585218112968`。

**metric_kind 统一词表**（v7 重命名，避免把「估计量类型」与「统计量类型」混在一起）：

| metric_kind | 含义 | 需要输入 |
|---|---|---|
| `continuous_mean` | 两组连续均值之差（level 或 change 均可，由 `estimand_kind` 区分） | `n1,n2,sigma_prior` |
| `continuous_mean_paired` | 配对差均值 | `n_pairs,sigma_diff` |
| `binary_event_rate` | 绝对风险差（proportion 尺度） | `n1,n2,p0,theta_target` |
| `time_curve_auc` | 曲线梯形面积差 | `n1,n2,sigma_prior`（AUC 先验 SD） |

```js
// scripts/power/mde.mjs
export const Z_ALPHA = 1.959963984540054;
export const Z_POWER = 0.8416212335729143;
export const K_MDE80 = Z_ALPHA + Z_POWER;

/** 标准正态 CDF：Abramowitz-Stegun 7.1.26，max|err|≈7e-8（单测 x=0,±1.96,±2.8,±5,±10 复核）。 */
export function normalCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-x * x / 2);
  const p = 1 - d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? p : 1 - p;
}

/** 设计期先验标准误。任何缺失/越界 → 抛 MdeInputError(code)，禁止默认 σ 猜值。 */
export function sePrior({ metric_kind, n1, n2, sigma_prior, sigma_diff, n_pairs, p0 }) {
  requireN(n1); requireN(n2);
  if (metric_kind === 'continuous_mean' || metric_kind === 'time_curve_auc') {
    requirePositive(sigma_prior, 'sigma_prior');
    return sigma_prior * Math.sqrt(1 / n1 + 1 / n2);
  }
  if (metric_kind === 'continuous_mean_paired') {
    requirePositive(sigma_diff, 'sigma_diff'); requireN(n_pairs);
    return sigma_diff / Math.sqrt(n_pairs);
  }
  if (metric_kind === 'binary_event_rate') {
    requireUnitRate(p0);                       // 0 < p0 < 1，proportion 尺度
    requireEvents(n1, p0); requireEvents(n2, p0); // n*p0 与 n*(1-p0) 均 >= 5，否则 exact/拒绝
    return Math.sqrt(p0 * (1 - p0) * (1 / n1 + 1 / n2)); // 仅用于 MDE 的一阶近似
  }
  throw new MdeInputError('mde_metric_kind_unsupported', metric_kind);
}

export function mde80(input) { return K_MDE80 * sePrior(input); }

/** 双侧 z 检验在目标效应下的精确功效：Φ(t−zα)+Φ(−t−zα) ∈ (α,1)。 */
export function powerAtTarget({ theta_target, se }) {
  requirePositive(Math.abs(theta_target), 'theta_target');
  requirePositive(se, 'se');
  const t = Math.abs(theta_target) / se;
  return normalCdf(t - Z_ALPHA) + normalCdf(-t - Z_ALPHA);
}

/** 二分类专用（合并比例检验的渐近功效；p1 = p0 + theta_target，theta 为绝对风险差）。 */
export function powerBinary({ p0, theta_target, n1, n2 }) {
  const p1 = p0 + theta_target;
  if (!(p1 > 0 && p1 < 1)) throw new MdeInputError('binary_p1_out_of_range');
  const pooled = (n1 * p0 + n2 * p0) / (n1 + n2);       // 检验 H0: π1=π0=p0
  const se0 = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  const se1 = Math.sqrt(p1 * (1 - p1) / n1 + p0 * (1 - p0) / n2);
  return normalCdf((theta_target - Z_ALPHA * se0) / se1);
}
```

**裁决语义（power mask；compile-contract、historian、judge 共用同一实现）**：

| 条件 | disposition | 说明 |
|---|---|---|
| 输入缺失/非法 | 编译失败 `mde_input_missing` / `binary_p1_out_of_range` | 禁止默认 σ 或默认基线率 |
| `power_at_target < params.mde.prune_below_power`（默认 **0.10**） | `pruned_underpowered_wall` | 不得选为主攻 |
| `prune_below_power <= power < 0.80` | `power_marginal` | 只作探索/收账格，不得作冻结主攻 |
| `power >= 0.80` | `power_ok` | 可作主攻；`w_r = power_at_target` |

- **阈值为什么是 0.10 而不是蓝图的 0.05**：蓝图给的 P2 回放实际功效是 `Φ(2/5.573−1.96)=0.0547`（v1.0 单尾写法；双侧精确为 0.0649）。若按 `power<0.05` 剪枝，P2 不会被剪——蓝图验收自相矛盾。v7 选择 0.10 使「n=16/17、θ=2、σ=16」进入 `pruned_underpowered_wall`。**Sponsor 裁决（2026-12-02）：接受 0.10**，作为 `full-v70.params.mde.prune_below_power` 的默认值，可用 policy 参数调整（§16.5 D1）。
- **MDE 与 power 的换算**：`mde80/|θ| > K/(zα − qnorm(prune))`；prune=0.10 时约 4.13（`qnorm(0.10)=−1.2816`）。v1.0 写的 3.3 是错的（对应 power≈0.133），v1.1 删除该快捷式，只保留 `power_at_target` 单一判据。
- **小样本**：`mde80` 用 z 近似（设计期 σ 为先验，不是样本估计）。若 regime 声明 `analysis_df`（Welch/Satterthwaite 自由度），power mask 必须记录 `mde_method: "t_approx"` 与 `t_crit(df)`；缺失时记 `z_approx` 并标 `small_sample_risk`（n<30 时 warning），不得静默当作精确 t。
- 输出字段：`{n1,n2,sigma_prior|p0,theta_target,se_prior,mde80,power_at_target,w_r,disposition,mde_method,denom_rule}`；`denom_rule:"min_analysis_set"`（同一 endpoint 多个分母时取最小），并在 mask 里列出被选中的 `denom_source`。

### 3.2 七态判定机（PR-07B 实现，PR-10 复用）

**输入粒度 = 一条预注册证伪规则**，不是「一个 regime」：同一 regime 可被多条规则以不同阈值/方向引用（P2 的 R1 被 5 条 H 规则引用，R9 被 3 条规则引用）。

```json
// kill v6 decision_inputs[i]（必填字段）
{ "hypothesis_id": "H-0001", "spec_id": "F-H0001-02", "regime_id": "R3",
  "primary": true,
  "theta_hat": -0.5, "ci_low": -3.0051, "ci_high": 2.0051, "unit": "mL/m2",
  "polarity": "lower_is_better", "predicted": "benefit",
  "null_band": { "delta0": 1.5, "delta1": 3.0 },
  "reachability": "exists_now" }
```

**归一化**：`b(θ) = polarity==='lower_is_better' ? −θ : θ`；获益区间 `[l,u] = polarity==='lower_is_better' ? [−ci_high, −ci_low] : [ci_low, ci_high]`；点估计 `p = b(theta_hat)`。`delta1 > delta0 > 0`（δ1=MCID，δ0=ROPE 半宽）。

```js
export const CONTRAST_STATES = Object.freeze([
  'corroborated',                 // 1 显著获益且点估计达 MCID
  'corroborated_subthreshold',    // 2 显著获益但点估计未达 MCID
  'refuted_null_equivalent',      // 3 CI 完全落在 ROPE 内（等效零）——必须先于方向判定
  'refuted_directional',          // 4 CI 完全越出 ROPE 的预测反方向
  'refuted_insufficient_benefit', // 5 仅排除 MCID 获益（CI 上界未达 δ1，但未越出 ROPE）
  'inconclusive_underpowered',    // 6 其余（CI 同时跨决策边界与零/太宽）
  'untested_parked',              // 7 非可达 / 显式挂起（前置短路）
]);

export function classifyContrast(input) {
  if (!['benefit', 'harm', 'null'].includes(input.predicted)) {
    throw new DecisionError(input.predicted === 'non_monotone' ? 'non_monotone_not_supported_v7' : 'invalid_predicted');
  }
  if (input.reachability !== 'exists_now') return { state: 'untested_parked' };
  const { theta_hat, ci_low, ci_high } = input;
  assertFinite(theta_hat); assertFinite(ci_low); assertFinite(ci_high);
  if (!(ci_low <= theta_hat && theta_hat <= ci_high)) throw new DecisionError('ci_inconsistent');
  const nb = input.null_band;
  if (!nb) throw new DecisionError('null_band_missing');
  const { delta0, delta1 } = nb;
  if (!(Number.isFinite(delta0) && Number.isFinite(delta1) && delta1 > delta0 && delta0 > 0)) {
    throw new DecisionError('invalid_null_band');
  }
  const sign = input.polarity === 'lower_is_better' ? -1 : 1;
  const [l, u] = sign === -1 ? [-ci_high, -ci_low] : [ci_low, ci_high];
  const p = sign * theta_hat;

  if (input.predicted === 'null') {
    if (l > -delta0 && u < delta0) return { state: 'corroborated', kind: 'null_equivalent' };
    if (u < -delta0 || l > delta0) return { state: 'refuted_directional', kind: 'null_refuted' };
    return { state: 'inconclusive_underpowered', reason: 'ci_straddles_rope' };
  }
  const s = input.predicted === 'benefit' ? 1 : -1;     // harm 镜像
  const [bl, bu, bp] = s === 1 ? [l, u, p] : [-u, -l, -p];
  if (bl > delta0 && bp >= delta1) return { state: 'corroborated', benefit_ci: [bl, bu], point: bp };
  if (bl > delta0) return { state: 'corroborated_subthreshold', benefit_ci: [bl, bu], point: bp };
  if (bl > -delta0 && bu < delta0) return { state: 'refuted_null_equivalent', benefit_ci: [bl, bu], point: bp }; // ROPE 优先
  if (bu < -delta0) return { state: 'refuted_directional', benefit_ci: [bl, bu], point: bp };
  if (bu < delta1) return { state: 'refuted_insufficient_benefit', benefit_ci: [bl, bu], point: bp };
  return { state: 'inconclusive_underpowered', benefit_ci: [bl, bu], point: bp, reason: 'ci_reaches_mcid' };
}
```

**完备性**：按顺序检查 `bl>δ0`；否则 `bl>−δ0∧bu<δ0`；否则 `bu<−δ0`；否则 `bu<δ1`；否则 `bu≥δ1` → 所有有限 `(bl,bu)` 恰落一支。**单测必须对 `(l,u) ∈ grid × polarity × predicted` 枚举并同时断言「恰一状态」与「与书面定义一致」**（不是只断言唯一性）。

**`non_monotone` 的裁决**：**Sponsor 裁决（2026-12-02）：v7.0 不支持**（§16.5 D1）。`classifyContrast` 对其抛 `non_monotone_not_supported_v7`；`hypothesis_spec` 的 `predicted`/`decision_rule.predicted` 枚举删除该值；DM 词表保留 `non_monotone` 仅用于历史矩阵兼容。曲线形状检验（early_slope vs late_slope、峰谷位置等）列入 v7.1，需新统计工具与三关校准。

**假设级聚合（必须由 Judge 重算，不接受自报）**：

```js
export function aggregateHypothesis({ rules }) {
  // rules: 同一 hypothesis_id 的每条规则 {spec_id, primary, state}
  const refuted = rules.filter((r) => r.state.startsWith('refuted_'));
  const primaryRefuted = refuted.filter((r) => r.primary);
  if (primaryRefuted.length > 0) return { state: 'refuted', refuted_by: primaryRefuted.map((r) => r.spec_id) };
  if (refuted.length > 0) return { state: 'partial_support', refuted_by: refuted.map((r) => r.spec_id) }; // 仅次要规则被排除
  if (rules.length > 0 && rules.every((r) => r.state === 'corroborated')) return { state: 'corroborated' };
  if (rules.every((r) => r.state === 'untested_parked')) return { state: 'untested_parked' };
  if (rules.some((r) => r.state === 'corroborated' || r.state === 'corroborated_subthreshold')) return { state: 'partial_support', supported_by: ... };
  return { state: 'inconclusive_underpowered' };
}
```

- **只有 primary 规则能把假说降为 `refuted`**；次要规则被排除只是 `partial_support`（防止「一条 5% 尾事件就击杀」的族错误，P2 单卡 26 条规则时该族错误可达 74%）。spec 必须为每条假说标 `primary:true` ≥1 条。
- `corroborated` 只由严格 `corroborated`（不含 subthreshold）且**全部规则通过**触发；subthreshold 单列为 partial support。
- 不做 Bonferroni 数值调整，而是用「主规则 + 全部规则合取」两步控制；`primary` 的选择必须在冻结前与 DM 一起上链。

**双比率（对比级与假设级分存，不得互相冒充）**：

```text
contrast:
  decided = |corroborated| + |corroborated_subthreshold| + |refuted_*|
  EDR_c   = decided === 0 ? null : |refuted_*| / decided
  IY_c    = (decided + |inconclusive|) === 0 ? null : decided / (decided + |inconclusive|)
hypothesis:
  decided_h = |refuted| + |corroborated| + |partial_support|
  EDR_h   = decided_h === 0 ? null : |refuted| / decided_h
  IY_h    = tested_h === 0 ? null : decided_h / tested_h
```

- 每个比率必须同时写 `{point, ci95_low, ci95_high, decided_count, not_estimable}`；空分母 → `null` + `not_estimable=true`（schema 允许 `["number","null"]`）。
- **禁止用点估计做 C-2 击杀率豁免**：要求 `decided_count >= params.mde.min_decided_cells`（默认 10）**且** Clopper-Pearson 95% 下界 ≥ 0.50；3/3、4/4 一律不达标（P2 旧 5/5、新回放的 4/4 均不构成判别力证据）。
- `untested_parked` 必须绑定 `ledger/predictions/PR-*.json` 或 `ledger/jumps` 的 `parked_frontier` 记录（新增 `parked_ref`），否则 `parked_without_ledger`；不进入任何分母。

### 3.3 Maximin 正交闸门（PR-10A 实现；delta 表与阈值全部来自 policy）

**符号距离（policy `params.maximin.delta`，不得在代码里硬编码）**：

| 组合 | δ |
|---|---|
| `exposed_gt_comparator` vs `exposed_lt_comparator` | 1.0 |
| 方向 vs `indistinguishable` | 0.7 |
| `non_monotone` vs 方向 | 0.5 |
| `non_monotone` vs `indistinguishable` | 0.3 |
| 相同 | 0 |

**数值距离（当两边都有 `predicted_center` 且同单位时优先）**：

```text
δ_num(H_i,H_j,r) = normalCdf( |μ_{i,r} − μ_{j,r}| / SE_r − z_alpha )   // 该格把两者分开的概率（正态近似）
δ_cell = max( δ_symbol, δ_num )          // 有数用数，无数退回符号
```

- 只做符号级比较会误拒「同向但幅度 2 vs 20」的假说对（二者 δ_symbol=0 但可分性很高）；数值距离修复这一点。若任一侧缺 `predicted_center`，标 `distance_mode:"symbolic"` 并在冻结报告里披露。

**归一化距离与合取闸门**：

```text
R_reach = { r | r.reachability=='exists_now' && w_r > 0 }
D_power(H_i,H_j) = Σ_{r∈R_reach} w_r·δ_cell / Σ_{r∈R_reach} w_r      // ∈ [0,1]，R 增多不膨胀
(G1) min_{i≠j} D_power >= params.maximin.min_pair_distance (0.70, 带 epsilon)
(G2) ∀ i≠j, ∃ r: w_r >= params.maximin.separator_min_weight (0.80) 且 δ_cell >= separator_min_delta (0.70)
(G3) 每条 H 至少有一格 w_r >= 0.80（power_ok），否则「全 marginal 矩阵」不得冻结
(G4) 每条 H 至少一格非 indistinguishable；至少一条 H 的 role_in_set=="null_or_artifact" 或主预测为 null
```

- **G2 的 0.80 与 §3.1 的 power_ok 对齐**（v1.0 写 0.50 会允许用 marginal 格担保正交性；蓝图原文是 `w_r ≥ 0.7`）。**Sponsor 裁决（2026-12-02）：接受 0.80**，作为 `full-v70.params.maximin.separator_min_weight` 的默认值（§16.5 D1）。
- **G1 归一化**：`Σ w_r δ / Σ w_r` 消除「加 regime 就能过」的漏洞；纯符号模式等价于符号距离的加权平均。
- 比较一律 `d + 1e-9 >= threshold`，避免 0.6999999/0.7000001 浮点刀锋。
- 参数（δ 表、0.70/0.80/0.70、epsilon）全部写 `params.maximin`；编译产物、签票器、Judge 必须读同一 policy 哈希（票据绑定 `policy_sha256`）。
- 拒绝冻结的错误码：`maximin_orthogonality_violated`（G1）、`maximin_separator_missing`（G2）、`maximin_no_powered_cell`（G3）、`matrix_strawman_hypothesis`（G4）。

### 3.4 精度加权残差张量与 logBF（PR-10A）

```js
// scripts/rules/residual.mjs
/** 信噪比权重：这是饱和信噪比，不是 Fisher 信息；reference_effect 由设计参数决定。 */
export function snrWeight({ se, reference_effect }) {
  if (!(se > 0)) throw new ResidualError('se_not_positive');
  if (!(reference_effect > 0)) return 0;
  return 1 / (1 + Math.pow(se / reference_effect, 2));
}
export function zResidual({ theta_hat, se, mu, tau }) {
  if (!(se > 0) || !(tau > 0)) throw new ResidualError('variance_not_positive');
  return (theta_hat - mu) / Math.sqrt(se * se + tau * tau);
}
/** 精确共轭 BF：H1: θ~N(μ,τ²) vs H0: θ=0（数值边际似然比复核 max diff 6e-14）。 */
export function logBF({ theta_hat, se, mu, tau }) {
  if (!(se > 0) || !(tau > 0)) throw new ResidualError('variance_not_positive');
  const v = se * se; const t2 = tau * tau;
  return 0.5 * Math.log(v / (v + t2))
       - 0.5 * Math.pow(theta_hat - mu, 2) / (v + t2)
       + 0.5 * Math.pow(theta_hat / se, 2);
}
```

- **命名降级**：字段可继续叫 `info_weight`（兼容蓝图），但文档与报告必须写明「SNR saturation weight, not Fisher information」；`reference_effect = max(|theta_target|, delta0)`，两者都 ≤0 时权重为 0。
- **抗噪进化硬约束（v7）**：
  1. 反常格必须来自 `power_ok` 的 regime（`power_at_target >= 0.80`，直接读 power mask，**不是** `info_weight>=0.5`——后者只对应约 17% 功效，会放过低功效噪声）；
  2. `|z_residual| >= z_min`，`z_min = qnorm(1 − params.residual.alpha / m)`（m = 该假说 decision rule 数；m=10 → 3.09，m=26 → 3.44），默认 `alpha=0.05`；`qnorm` 用 `scripts/power/mde.mjs` 的逆函数近似，精度 1e-4；
  3. `logBF` **只作描述**，不设门槛（对 null 假说，H1 是「围绕 0 的正态」而非「对立机制」，BF 语义不同；区间零 BF 留待后续版本）。
- 错误码：`supersedes_on_underpowered_noise`（不是 power_ok）、`supersedes_on_low_snr_noise`（z 未过多重性阈值）、`supersedes_on_inconclusive_kill`。
- 只有满足三条件的反常格才计入 `resolved_anomaly_refs` 的合法引用；CR/K 卡新增 `regime_refs[]`，复算时按 `(hypothesis_id, regime_id)` 定位残差。

### 3.5 ECS（解释压缩分，**启发式**，PR-10B）

> 明确降格：ECS 不是 MDL（bits/nats），也不是严格 Lyapunov 函数；它是「经验支持 / 理论复杂度」的启发式比值。所有系数进 policy，单测覆盖单调性与敏感性；不得用它单独决定科学结论。

```text
corroborated(H) = IN v2 中 state==='corroborated' 的对比（由 Judge 从残差+状态重算）
clusters(H)     = min(2, 不同 dataset_id 数)
EmpiricalGain(H)  = mean_{r∈corroborated} snrWeight(r) · (1 + 0.5·(clusters−1))
ModelComplexity(H)= 1.0 + 0.5·|latent_modulators(H)| + λ_part·|boundary_partitions(H)| + λ_rule·|falsifier_specs(H)|
ECS(H) = EmpiricalGain(H) / ModelComplexity(H)
```

- `λ_part=1.2`、`λ_rule=0.2`、`cross_dataset_bonus=0.5` 全部在 `params.convergence`；v1.1 增加 `λ_rule` 惩罚「靠堆规则/预测数」而非靠解释力。
- **主数据集预注册**：`cluster` 归属与「家族主数据集」在冻结时由 `dataset_primary` 固定，禁止用字典序；跨数据集奖励只到 2 个簇（防止拆小数据集刷分）。
- **时序**：`progressive_synthesis` 只在**子战役已有 IN v2（结算/红队阶段）**时评估，不在冻结时评估（冻结时 child 无数据，ECS 必为 0）。父/子必须在**同一工作区**的代际链内：**Sponsor 裁决（2026-12-02）v7.0 采用「同 WS 代际链」**（§16.5 D4）；跨战役只读库加载/父战役快照列入 v7.1 候选，不在本版本实现。
- **退化熔断**：连续两代 `mutation_type==='boundary_split'` 且 **两代 ECS 均 >0** 且 `ECS(child) < (1 − drop_ratio)·ECS(parent)`（`drop_ratio=0.20`）→ `degenerating_fragmentation`。零证据的相等（0 vs 0）**不熔断**；单代下降只记 warning。
- **阴性/零结果偏置披露**：null 假说的 `snrWeight` 参考效应取 δ0，通常小于方向假说的 δ1，因此 ECS 系统性低估「等效零」成果；在 §16/§17 列为已知局限，不得据此认为阴性结果「解释力低」。
- 敏感性网格（发行记录必附）：λ_part ∈ {0.6,1.2,2.4} × bonus ∈ {0,0.5,1.0}，对同一 IN 输出的 ECS 排名变化。

### 3.6 DIGR（分歧-信息闸门率；替代 JumpScore 的**可复算分歧度**）

> 命名修正：v1.0 的 `EIGR`（Expected Information Gain Rate）名不副实；v1.1 更名为 **DIGR = Divergence-Information Gate Rate**，并明确它不是后验期望信息增益。

```text
H_split(q) = -Σ_{s∈observed} p_s·log3(p_s)，p_s = |{draft: sign=|s}| / N_drafts
             // 只有三类别齐全时可达 1；两类别最大 log3(2)=0.6309；单类别=0
p_gate(q)  = min_{r∈q.regimes} powerAtTarget(r)          // 一个问题有多个 regime 时取最保守
Leverage(q)= 1 + 0.5·|linked_open_cracks(q)| + 0.3·|unattacked_high_value_cells(q)|
DIGR(q)    = H_split · p_gate · Leverage · 1(F_recon == 1) / C_compute

硬剪枝（优先级）：
  F_recon != 1            → pruned_zero_recon（F_recon 只有 1/0 两值，不再有 0<F<1 的灰区）
  p_gate < 0.10           → pruned_underpowered_wall
  H_split == 0 且无 dissent 题 → pruned_consensus_no_information
  C_compute <= 0 或非有限   → pruned_invalid_compute
选中规则：selected_question_id === argmax_{non-pruned} DIGR（Judge 重算并断言）
```

- **输入分类**（报告必须区分）：`recomputed = {H_split（符号表 hash）, p_gate（recon+MDE）, Leverage（SP/CR 计数）}`；`authored = {F_recon, C_compute}`。后两者是作者自报，必须来自 recon 字段与成本台账（`C_compute` 上限由 policy `max_compute` 约束，防止写 0.1 放大 10 倍）。
- **符号表**：`ledger/jumps/<JP>.divergence.json` 逐题记录每个 `HD-*` 的符号；Judge 检查覆盖、取值、与 DM 同源矛盾；符号表由 Abducer 填写这一事实**必须在报告里披露**，DIGR 只是「可复算分歧度」，不是客观信息增益。
- **J4 dissent 只在候选池层强制**（≥1 个 J4 挑战题），不要求每道题都有 dissent；否则 `H_split=0` 的剪枝不可达，「全票一致且全错」的问题反而逃过检查。
- 局限：`H_split` 无法区分「全票一致且正确」与「全票一致且全错」；这类问题只能靠 `J4` 挑战题与 recon 外部证据复核，不能靠熵值。

---

## 4. PR-07A · 主干止血闭环

**标签**：`behavior-change` `security-boundary` `test-only(部分)`
**依赖**：无
**范围控制**：只修三缺陷 + 建 E2E 夹具；不引入任何 v7 语义（七态/编译器/功效全部后置）。

### 4.1 文件与改动

#### 4.1.1 `scripts/init-workspace.mjs`（第 218–226 行整段替换）

```js
/* ---------- 7. 核心工具注册由 manifest 中已复制的 registry 决定 ---------- */
const sourceRegistry = readJsonSafe(path.join(SOURCE, 'tools', 'registry.json')) || {};
const coreTools = Array.isArray(sourceRegistry.tools) ? sourceRegistry.tools : [];
if (withCoreTools) {
  // v7：保留 v2 快照的 entries/epoch —— 冻结票据的 allowed_tools 从这里取，
  // 丢 entries 会让 full-v641 的 freeze-campaign 签出无 allowed_tools 的票据（V7A-A）。
  writeJson('tools/registry.json', {
    schema: 'drwho.tool_registry.v2',
    epoch: sourceRegistry.epoch || sourceRegistry.registry_epoch || 'EPOCH-0',
    tools: coreTools,
    entries: Array.isArray(sourceRegistry.entries) ? sourceRegistry.entries : [],
    epoch_note: sourceRegistry.epoch_note || 'Registry entries pin immutable card/artifact/report bytes by epoch.',
  });
} else {
  // 无核心工具时也必须是合法的 v2 空册（historian/judge 都按 entries 读）。
  writeJson('tools/registry.json', {
    schema: 'drwho.tool_registry.v2',
    epoch: 'EPOCH-0',
    tools: [],
    entries: [],
  });
}
```

同时把 README 模板里的 `coreTools.length` 引用改为上面的 `coreTools`（不要重新读取 registry）。**不改** `tools/registry.json` 源文件、不重注册、不改工具卡（`archived`/`tools/cards` 字节受保护）。

#### 4.1.2 `scripts/judge.mjs`（三处谓词 + 一处 schema）

1. 在 `evidenceIndex` 段落（约 `:437`）新增：

```js
const isV2Plus = (doc) => !!doc && Number(doc.schema_version) >= 2;
```

2. `:2368`：

```diff
-    .filter(([id, doc]) => doc && doc.schema_version === 2 && (doc.frozen_against_seq === freezeEv.seq || supportIds.has(id)))
+    .filter(([id, doc]) => isV2Plus(doc) && (doc.frozen_against_seq === freezeEv.seq || supportIds.has(id)))
```

3. `:2421` 与 `:2445` 同样改为 `if (!isV2Plus(doc) || !doc.contrast_key) continue;`。
4. `schemas/evidence_passport.schema.json` 增加 v3 分支，使 v3 与 v2 一样必须带三个 v6.3 字段（否则「修了 judge 谓词、schema 仍放行」会留下第二个漏门）：

```json
{
  "if": { "properties": { "schema_version": { "const": 3 } }, "required": ["schema_version"] },
  "then": { "required": ["epistemic_role", "contrast_key", "inherited_anomalies"] }
}
```

5. `scripts/core/findings.mjs` 的 `codeFor()` 增加映射（让 v7 负测可按稳定 code 断言，而不是靠中文文案）：`temporal_honesty_violation`、`duplicate_contrast_passport`、`dropped_source_anomaly_warning`、`forged_freeze_append_denied`、`compiled_artifact_drift`、`unit_dimension_mismatch`、`estimand_kind_mismatch`、`residual_tensor_mismatch`、`supersedes_on_underpowered_noise`、`degenerating_fragmentation`、`no_informative_question`、`promotion_*`。

#### 4.1.3 `scripts/historian.mjs`（入口分权）

```js
const EVENT_TYPES = new Set([
  'campaign-freeze', 'probe-dryrun', 'failure', 'recon-sealed', 'prefreeze-review',
  'outcome-extracted', 'seed-payload',
]);
// v7：通用 append 只允许"公开载荷"；冻结族只能由专用命令/内部签发（V7A-C）。
const PUBLIC_APPEND_TYPES = new Set(['failure', 'seed-payload']);
const INTERNAL_ONLY_TYPES = new Set(['campaign-freeze', 'recon-sealed', 'prefreeze-review', 'outcome-extracted']);
const isProbeFreezeType = (t) => /^probe-freeze-[A-Za-z0-9-]+$/.test(String(t));

function eventTypeAllowed(eventType, channel) {
  const t = String(eventType);
  if (isProbeFreezeType(t)) return true;          // 预注册探针仍是公开合法入口
  if (INTERNAL_ONLY_TYPES.has(t)) return channel === 'internal';
  return channel === 'internal' ? EVENT_TYPES.has(t) : PUBLIC_APPEND_TYPES.has(t);
}

function appendEvent(eventType, payloadFile, options = {}) {
  const channel = options.channel === 'internal' ? 'internal' : 'public';
  if (!eventTypeAllowed(eventType, channel)) {
    console.error(`refused: history event type "${eventType}" is internal-only (use freeze-campaign/outcome/dryrun); generic append may not forge ${eventType} (V7A-C)`);
    process.exit(2);
  }
  ...
}
```

调用点：`append()` → 默认 public；`fail()` → public；`dryrun()` → `appendEvent('probe-dryrun', payloadFile, { channel: 'internal' })`；`outcome()` → `{channel:'internal'}`；`freezeCampaign()` 内**三处** `appendEvent(..., { skipLock: true })`（`:502`、`:516`、`:525`，其中 `appendIfNotAnchored` 一处被两个事件复用）全部补 `channel: 'internal'`。保留 `releaseLock/finally` 结构不变。

**顺序与文案兼容（F-02）**：`appendEvent` 必须先执行 `requireWriteIdentity(); ensureHistoryStorage();`，**之后**才做类型/通道检查；未知类型的错误仍用 `unknown history event type` 原文案（`ARCH-T12` 断言此文案），只有「已知但内部专属」才用 `internal-only` 新文案（`ARCH-T13` 依赖身份检查先于类型检查，顺序不能反）。

#### 4.1.4 新夹具模块 `scripts/testing/campaign-fixture.mjs`（从 `test-judge.mjs` 抽出 v64 家族 + E2E）

导出：

```js
export const E2E_CAMPAIGN = 'E2E-V641';
export function seedV641Campaign(dir, { campaignId = E2E_CAMPAIGN, withOutcome = false } = {}) {}
export function freezeV641(dir, campaignId) {}          // spawnSync historian freeze-campaign
export function addV3Passport(dir, { claimId, overrides } = {}) {}
export function makeV3DuplicateContrast(dir) {}
export function makeV3DroppedAnomaly(dir) {}
export function makeV3ProspectiveBeforeFreeze(dir) {}
```

`seedV641Campaign` 的构造顺序（**用 `fs.utimesSync` 显式钉死 mtime，不依赖写文件的毫秒序**）：

```text
# 0) 基座由 studies init（= init-workspace --with-core-tools）生成；以下步骤全部显式钉 mtime
t0-900s  team/board.json 重写：campaign_id=E2E-V641, goal_id=goal-e2e, campaign_policy=full-v641,
         domain_id=clinical_rct, requires_scout=false, degraded_single_model=false, tasks=[]
t0-800s  map/spaces/SP-0001.json（3 轴 6 格，2 个 high_value；被 targeted 或 parked 覆盖）
t0-700s  ledger/jumps/JP-0001.json（v1：6 候选、四算子、五个数值因子与 expected_jump_score 自洽）
t0-600s  ledger/commitments/C-0001.json（schema_version 2；含 space_ref/jump_ref/study_mode/
         targeted_cells/parked_high_value_cells/targeted_datasets/domain_id）
t0-500s  sources/recon/E2E-V641-recon.json（v2；records≥1；adverse_event_terms/outcome_headers/
         participant_flow_headers 齐全；design_anomalies_noted≥1；不含逐臂计数）
t0-400s  hypotheses/drafts/E2E-V641/HD-0001..0008（四槽齐全；draft_count 与真实文件数一致）
t0-350s  hypotheses/matrices/DM-E2E-V641.json（v3；matrix_hash 自洽；datasets_grouping 术语 100% 入桶；
         2 阴性对照；cell_orders ×3；draft_refs 指向真实 HD）
t0-300s  hypotheses/H-0001..H-0003（v3；domain_slots 四槽；matrix_predictions 与 DM 逐格镜像；
         falsifier_specs 每条带 decision_rule；falsifier_hash=sha256(canonical(specs))）
t0-250s  campaign/governance.json（spawn create-governance：policy/lens 哈希、critic_roles）
t0-200s  judge/prefreeze-reviews/PF-E2E-V641.json（checks 全 pass；checked_hashes 为当前 C/DM/H/recon 字节）
t0       spawn historian freeze-campaign E2E-V641（--root <dir>）
after    （withOutcome）sources/src-9901.json + `historian outcome` 事件；v3 护照（status=hypothesis）
         with contrast_key/inherited_anomalies/epistemic_role=prospective_test/frozen_against_seq=freeze seq
```

**字段清单（任一缺失都会让 E2E 必红）**：SP 的 high_value 格必须全部被 `targeted_cells` 或 `parked_high_value_cells` 覆盖；JP v1 的五因子与 `expected_jump_score` 必须能被 `judge.mjs:336-342` 逐候重复算；DM 必须有 `matrix_hash` 且 body 与哈希一致；H 必须有四个 `domain_slots`（`clinical_rct`）与 `falsifier_hash`；PF 的 `review_id/reviewer_role/reviewed_at/verdict/checks/checked_hashes` 必须齐全且哈希与当前字节一致；recon mtime 必须早于 DM 与全部 H。

#### 4.1.5 `tests/studies/run.mjs` 新增 E2E（蓝图要求）

新增用例 `E2E-FULL-V641`（在现有 exp/campaign 初始化之后、archive 之前）：

```js
import { copyFixture } from '../../scripts/testing/fixture-builder.mjs';
import { E2E_CAMPAIGN, seedV641Campaign, freezeV641, applyV3Tamper } from '../../scripts/testing/campaign-fixture.mjs';

// 1) 用独立 library，避免污染现有 catalog.counts 断言（campaigns===1 等）
const e2eLib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-e2e-lib-'));
const e2eInit = studies(['init', E2E_CAMPAIGN, '--kind', 'campaign', '--library', e2eLib]);
check(e2eInit.status === 0, 'E2E init campaign', e2eInit.out);
const e2eDir = path.join(e2eLib, 'campaigns', E2E_CAMPAIGN);
seedV641Campaign(e2eDir);                    // 含 board 重写 + create-governance
const freeze = freezeV641(e2eDir);           // spawn historian freeze-campaign <id> --root e2eDir
check(freeze.status === 0 && freeze.ticketExists && freeze.allowedToolsCount === 4, 'E2E freeze signs with allowed_tools', freeze.output);
const before = studies(['verify', E2E_CAMPAIGN, '--library', e2eLib]);
check(before.status === 0, 'E2E full-v641 campaign verifies (judge + historian)', before.out);

// 2) 三连 v3 篡改：复制到独立临时目录后直接跑引擎 judge（--root），不走 studies catalog
const e2eTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-e2e-tamper-'));
for (const tamper of ['duplicate_contrast', 'dropped_anomaly', 'prospective_before_freeze']) {
  const copy = path.join(e2eTmp, tamper);
  copyFixture(e2eDir, copy);
  applyV3Tamper(copy, tamper);
  const r = run('judge.mjs', ['--root', copy, '--report', path.join(e2eTmp, `${tamper}-report.json`)]);
  check(r.status !== 0, `E2E v3 tamper ${tamper} is caught`, r.out);
}

// 3) 伪造冻结入口
const forged = run('historian.mjs', ['append', 'campaign-freeze', 'judge/freeze-tickets/forged.json', '--root', e2eDir]);
check(forged.status === 2 && /internal-only/.test(forged.out), 'E2E forged campaign-freeze append denied', forged.out);
fs.rmSync(e2eLib, { recursive: true, force: true });
fs.rmSync(e2eTmp, { recursive: true, force: true });
```

> 注意：`copyFixture` 来自 `scripts/testing/fixture-builder.mjs`；复制后 `history/events.jsonl` 与 `HEAD.json` 原样保留，judge 只读，所以篡改用例不会污染 E2E 原件。E2E 副本必须用 `--report` 写临时文件，避免 `judge/report.json` 污染冻结字节（`studies verify` 已经用临时目录，OK）。

#### 4.1.6 `tests/architecture/run.mjs` 增设「归档只读回归」＋ `build-portable` 条件硬门

```js
if (process.env.ARCH_ARCHIVES === '1') {
  check('ARCH-ARCHIVE-REGRESSION P1/P2 still judge PASS', () => {
    const lib = process.env.DRWHO_STUDIES_DIR || path.resolve(ROOT, '..', 'DrWho-studies');
    const before = {};
    for (const rel of ['archives/P0-P1-legacy', 'archives/P2-sleep-cardiac-1/final']) {
      const dir = path.join(lib, rel);
      if (!fs.existsSync(dir)) return 'skipped (library absent)';
      before[rel] = hashTree(dir);                      // 只算哈希，不写
      const r = judgeExternal(dir);                     // node <engine>/scripts/judge.mjs --root dir --report <tmp>
      assert(r.status === 'pass', `${rel} is no longer PASS after v7 changes`);
    }
    for (const rel of Object.keys(before)) assert(hashTree(path.join(lib, rel)) === before[rel], `${rel} bytes changed`);
    return Object.keys(before).length + ' archive(s) unchanged';
  });
}
```

**Sponsor 裁决（2026-12-02）**：采用「条件硬门」（§16.5 D5）。因此：

1. `tests/architecture/run.mjs` 默认（未设 `ARCH_ARCHIVES=1`）仍跳过，保持纯引擎可独立运行；
2. `scripts/build-portable.mjs` 的**完整构建**（非 `--check`）在 staging judge 之后、原子替换 `dist/` 之前，自动执行：

```js
// build-portable.mjs（完整构建路径）
const lib = process.env.DRWHO_STUDIES_DIR || path.resolve(ROOT, '..', 'DrWho-studies');
const hasArchives = fs.existsSync(path.join(lib, 'archives'))
  && fs.readdirSync(path.join(lib, 'archives')).length > 0;
if (hasArchives) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'architecture', 'run.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 600000,
    env: { ...process.env, ARCH_ARCHIVES: '1', DRWHO_STUDIES_DIR: lib },
  });
  if (r.status !== 0) throw new Error('archive regression failed:\n' + (r.stdout || '') + (r.stderr || ''));
  console.log('archive regression: PASS (' + lib + ')');
} else {
  console.log('archive regression: SKIPPED (archives_not_available; pure engine build remains valid)');
}
```

3. 失败 → `build-portable` 拒绝替换 dist（旧 dist 保留）；跳过 → 在构建日志明确打印 `archives_not_available`，发行记录必须记录本次是 `PASS` 还是 `SKIPPED`；
4. `--check` 模式不跑归档回归（只做 dist 一致性），避免「纯引擎 CI 被研究库绑架」；发行 DoD 要求完整构建日志中出现 `archive regression: PASS`。

### 4.2 新错误码 / 新文案

| code | 触发 | 断言用 |
|---|---|---|
| `forged_freeze_append_denied` | 通用 append 冻结族 | `historian.mjs` stderr 含 `internal-only` |
| `duplicate_contrast_passport` | v3 护照同 `contrast_key` | judge errors |
| `dropped_source_anomaly_warning` | v3 护照无 `inherited_anomalies` 而 recon 有 `design_anomalies_noted` | judge errors |
| `temporal_honesty_violation` | v3 前瞻护照 `fetched_at`/结果 mtime ≤ freeze | judge errors |
| `freeze_ticket_missing_allowed_tools`（可复用现 `tool_epoch_outside_freeze_allowed_set`） | 票据无 allowed_tools | E2E 断言 |
| `compiled_artifact_drift` / `compiled_spec_drift` | H/DM 与 spec 编译投影不一致 | PR-08 负测 |
| `unit_dimension_mismatch` / `unrecognized_recon_unit` / `estimand_kind_mismatch` | 单位/估计量静态检查 | PR-08 负测 |
| `maximin_orthogonality_violated` / `maximin_separator_missing` / `maximin_no_powered_cell` | Maximin G1/G2/G3 | PR-10 freeze-reject |
| `residual_tensor_mismatch` / `hypothesis_evidence_mismatch` | IN v2 重算失败 | PR-10 |
| `supersedes_on_underpowered_noise` / `supersedes_on_inconclusive_kill` | 抗噪进化 | PR-10 |
| `degenerating_fragmentation` / `false_progressive_claim` | ECS | PR-10 |
| `design_byte_drift` / `design_hash_conflict` / `exploration_claimed_verified` | 探索层 | PR-07B |
| `promotion_underpowered` / `promotion_uses_exposed_outcome` / `promotion_artifact_drift` | 二级火箭 | PR-07B/08 |

### 4.3 验收

- `node scripts/test-judge.mjs`：**must-fail 不得减少**；新增 `V7A-01..V7A-09` 全 caught；must-pass 不出现 FALSE-ALARM。
- `node tests/studies/run.mjs`：E2E-FULL-V641 PASS（独立临时 library，不改变既有 `counts.campaigns===1` 断言）；三连 v3 篡改 + 伪造冻结全 fail。
- `node tests/architecture/run.mjs`：默认 23/23；`ARCH_ARCHIVES=1` 时 24/24（新增 `V7A-10 ARCHIVE-WARNINGS-PARITY`：P1 `{status:pass, errors:0, warnings:7}`、P2 `{status:pass, errors:0, warnings:0}` 逐字段相等且目录字节哈希不变）；`ARCH-IMPORT` 因新增 `scripts/testing/campaign-fixture.mjs` 需先再生成 release manifest。新增 `test-judge` 的 `kind=cli-expect` 用于 V7A-02/03（跑任意脚本并断言 exit/regex），V7A-01 扩展现有 `bootstrapWorkspace`（断言 registry v2 + entries=4 + epoch=EPOCH-0）。
- `node scripts/judge.mjs --root <P1/P2 归档>`：status/warnings 与 §0.1 基线完全一致（P2 PASS；P1 PASS + 7 条既有 warning）。
- `node scripts/build-portable.mjs` + `--check`：PASS（init→judge→registry 实测）。

### 4.4 回滚

纯代码回退三个文件 + 测试；无数据迁移。`init-workspace` 恢复 v1 写作会让新工作区重新缺 entries，因此回滚必须同时回退 E2E 用例，不得只回退一半。

---

## 5. PR-07B · 七态判别纠偏与「Exploration → Campaign」二级火箭

**标签**：`behavior-change` `epistemology`
**依赖**：PR-07A；同 PR 提供 `scripts/power/mde.mjs` 的最小实现（`sePrior/mde80/powerAtTarget`），供 promote 的功效闸门使用
**范围控制**：只改判别语义、探索层产品形态与最小功效接口；不引入证书编译器（PR-08）、recon v3 读取（PR-09A）。

### 5.1 新模块 `scripts/decision/states.mjs`

- 纯函数：`CONTRAST_STATES`、`classifyContrast`、`aggregateHypothesis`、`computeRateSnapshot`、`wilsonInterval`、`clopperPearson`（CP 用二分法求 Beta 分位，或用 Wilson 近似并在报告标注方法）。
- 语义与伪代码**以 §3.2 为唯一权威**：七态、ROPE 优先、primary 规则聚合、对比级/假设级分存、空分母 `not_estimable`。
- 错误码：`invalid_predicted` / `non_monotone_not_supported_v7` / `null_band_missing` / `invalid_null_band` / `ci_inconsistent` / `non_estimable`。
- 单测 `tests/decision/states.test.mjs`：
  1. `(l,u) ∈ grid × polarity × predicted` 全枚举，断言「恰一状态」**且**与书面定义一致；
  2. ROPE 优先级：`CI=[0.05,0.40]`（predicted benefit、δ0=0.5）必须是 `refuted_null_equivalent` 而非 `refuted_directional`；
  3. `non_monotone` 抛 `non_monotone_not_supported_v7`；`NaN` 阈值不得静默通过；
  4. `aggregateHypothesis`：一条次要规则 refuted → `partial_support`；一条 primary refuted → `refuted`；全部 corroborated → `corroborated`；
  5. 空分母比率 → `null + not_estimable`。

### 5.2 `schemas/kill.schema.json` → v6（**v1–v5 原样保留**）

v6 `allOf` 分支 required：`domain_id, checks, decision_inputs, hypothesis_states, discriminative_rates, boundary_refs`。

```json
"decision_inputs": {
  "type": "array", "minItems": 1,
  "items": {
    "type": "object",
    "required": ["hypothesis_id", "spec_id", "regime_id", "primary", "theta_hat", "ci_low", "ci_high", "unit", "polarity", "predicted", "null_band", "reachability"],
    "properties": {
      "hypothesis_id": { "type": "string", "pattern": "^H-[0-9]{4}$" },
      "spec_id": { "type": "string", "minLength": 2 },
      "regime_id": { "type": "string", "minLength": 2 },
      "primary": { "type": "boolean" },
      "theta_hat": { "type": "number" },
      "ci_low": { "type": "number" },
      "ci_high": { "type": "number" },
      "unit": { "type": "string", "minLength": 1 },
      "polarity": { "type": "string", "enum": ["lower_is_better", "higher_is_better"] },
      "predicted": { "type": "string", "enum": ["benefit", "harm", "null"] },
      "null_band": { "type": "object", "required": ["delta0", "delta1"],
        "properties": { "delta0": { "type": "number", "minimum": 1e-12 }, "delta1": { "type": "number", "minimum": 1e-12 } } },
      "reachability": { "type": "string", "enum": ["exists_now", "collectable_in_campaign", "future_dated", "impossible"] },
      "contrast_state": { "type": "string", "enum": ["corroborated", "corroborated_subthreshold", "refuted_null_equivalent", "refuted_directional", "refuted_insufficient_benefit", "inconclusive_underpowered", "untested_parked"] }
    }
  }
},
"hypothesis_states": { "type": "object" },
"discriminative_rates": {
  "type": "object",
  "required": ["formula_version", "contrast", "hypothesis"],
  "properties": {
    "formula_version": { "const": 2 },
    "contrast":   { "type": "object", "required": ["not_estimable"] },
    "hypothesis": { "type": "object", "required": ["not_estimable"] }
  }
},
"boundary_refs": { "type": "array", "items": { "type": "string", "pattern": "^B-[0-9]{4}$" } },
"parked_refs":   { "type": "array", "items": { "type": "string" } }
```

`discriminative_rates.contrast/hypothesis` 的结构：`{point:number|null, ci95_low:number|null, ci95_high:number|null, decided_count:int, not_estimable:boolean, counts:{...}}`。

### 5.3 Judge 新增闸门（插入点：`judge.mjs` 的 kill 循环 `:2019` 之后、`crackDocs` 之前）

```js
import { classifyContrast, aggregateHypothesis, computeRateSnapshot } from './decision/states.mjs';

for (const { doc: k, where: kw } of killDocs) {
  if (!(Number(k.schema_version) >= 6)) continue;
  const inputs = Array.isArray(k.decision_inputs) ? k.decision_inputs : [];
  if (inputs.length === 0) errors.push(`${kw}: decision_inputs must not be empty`);
  const byRule = new Map();
  for (const inp of inputs) {
    let res;
    try { res = classifyContrast(inp); } catch (e) { errors.push(`${kw}: ${e.code || 'decision_error'} at ${inp.spec_id || '?'}`); continue; }
    if (inp.contrast_state && inp.contrast_state !== res.state) errors.push(`${kw}: contrast_state mismatch ${inp.hypothesis_id}/${inp.spec_id}: declared ${inp.contrast_state}, recomputed ${res.state}`);
    const key = `${inp.hypothesis_id}`;
    if (!byRule.has(key)) byRule.set(key, []);
    byRule.get(key).push({ spec_id: inp.spec_id, primary: inp.primary === true, state: res.state, regime_id: inp.regime_id, unit: inp.unit });
  }
  const declared = k.hypothesis_states || {};
  for (const [hid, rules] of byRule.entries()) {
    const agg = aggregateHypothesis({ rules });
    const claimed = declared[hid] && declared[hid].state;
    if (claimed !== agg.state) errors.push(`${kw}: hypothesis_state mismatch for ${hid}: declared ${claimed}, recomputed ${agg.state}`);
    // 欠功效必须落样本量墙边界卡（使用现有 B-* 卡的真实字段）
    if (agg.state === 'inconclusive_underpowered') {
      const ok = (k.boundary_refs || []).some((ref) => {
        const b = readJsonSafe(path.join(WS, 'map', 'boundaries', `${ref}.json`));
        const listed = b && Array.isArray(b.affected_hypotheses) && b.affected_hypotheses.some((x) => x && x.hypothesis_id === hid);
        return listed && ['sample_size_wall', 'power_wall', 'insufficient_n'].includes(String(b.boundary_class));
      });
      if (!ok) errors.push(`${kw}: ${hid} is inconclusive_underpowered but no sample_size_wall boundary card names it (v7)`);
    }
  }
  // 比率必须能由 decision_inputs 重算，且必须带区间
  const snapshot = computeRateSnapshot(inputs);
  const d = k.discriminative_rates || {};
  for (const level of ['contrast', 'hypothesis']) {
    const want = snapshot[level], got = d[level] || {};
    if (want.not_estimable !== got.not_estimable) errors.push(`${kw}: discriminative_rates.${level}.not_estimable mismatch`);
    if (!want.not_estimable && Math.abs(Number(got.point) - Number(want.point)) > 1e-9) errors.push(`${kw}: discriminative_rates.${level}.point mismatch`);
    if (!want.not_estimable && !(typeof got.ci95_low === 'number' && typeof got.ci95_high === 'number')) errors.push(`${kw}: discriminative_rates.${level} must carry ci95_low/ci95_high`);
  }
  if (!d.hypothesis || d.hypothesis.decided_count < 10) warnings.push(`${kw}: decided_count < 10 — the rate is descriptive only and may not be used for a C-2 kill-rate exemption`);
  // parked 必须绑定 PR-* 或 frontier 记录
  for (const inp of inputs.filter((x) => x.reachability !== 'exists_now')) {
    const bound = (k.parked_refs || []).some((ref) => ref === `ledger/predictions/${ref}` || fs.existsSync(path.join(WS, 'ledger', 'predictions', `${ref}.json`)));
    if (!bound) errors.push(`${kw}: parked contrast ${inp.spec_id} needs parked_refs → ledger/predictions/PR-*.json`);
  }
}
```

> 旧的 `kill_rate`（v2–v5）继续由现有代码 `:1985-2016` 校验，v6 不再使用 `kill_rate`；`kill_rate` 在 v6 中作为可选历史字段保留。

### 5.4 `scripts/studies.mjs`：设计哈希、探索层天花板与升格骨架

#### 5.4.1 `study.json`（v2，**不放入 `schemas/`**，避免新增 judge schema 登记面）

由 `studies.mjs` 自校验（**不**加入 `schemas/manifest.json`）：

```json
{
  "schema": "drwho.study.v2",
  "study_id": "sleep-heart", "title": "…", "kind": "exploration",
  "preregistered": false, "status": "active", "created_at": "…",
  "design": { "path": "DESIGN.md", "sha256": "sha256:…", "bytes": 11892, "recorded_at": "…", "recorded_before_outcomes": true },
  "design_history": [ { "sha256": "sha256:…", "bytes": "…", "detected_at": "…", "reason": "legacy drift, sponsor-approved rebaseline" } ],
  "outcome_inspected": [ { "dataset_id": "NCT05062161", "endpoint": "any", "inspected_at": "…" } ],
  "exploratory_finding": true,
  "promoted_to": null
}
```

- `exploratory_finding: true` 是蓝图「认知天花板」的落地：探索层产物只能标记为探索性发现，不能出现 `verified` 护照、冻结票据或 settlement。
- 既有 `sleep-heart` 的旧记录在 `results/design-hash.json`（11892 B）与当前 `DESIGN.md`（11910 B）之间已漂移 18 B；迁移时 **`design lock` 必须拒绝无条件覆盖**，只能 `--force --reason` 并写 `design_history`，`studies verify` 输出 `design_rebaselined` warning。`compaction-quality` 没有 `DESIGN.md` 与 design-hash（只有 `docs/`、`report/`），必须先补设计文档再 lock，**不得**伪造哈希。

#### 5.4.2 `studies design lock|verify`

- `node scripts/studies.mjs design lock <exp-id> [--force --reason <text>] [--library <dir>]`：写 `study.json.design`；已有记录不一致时无 `--force` 直接拒绝（`design_hash_conflict`），有 `--force` 则把旧记录压入 `design_history` 并写 `reason`。
- `verifyExploration`：

```js
const rec = study.design;
if (!rec) {
  // legacy 只读兼容：允许 results/design-hash.json，但必须与当前 DESIGN.md 一致
  const legacy = readJsonSafe(path.join(row.path, 'results', 'design-hash.json'));
  if (!legacy) errors.push('design_hash_missing — run `studies design lock <id>`');
  else if (sha256Bytes(fs.readFileSync(path.join(row.path, legacy.design))) !== legacy.sha256) errors.push('design_byte_drift (legacy record)');
  else warnings.push('legacy_design_hash — lock it to v2');
} else {
  const bytes = fs.readFileSync(path.join(row.path, rec.path));
  if (sha256Bytes(bytes) !== rec.sha256) errors.push(`design_byte_drift: sha256 ${sha256Bytes(bytes)} != ${rec.sha256}`);
  if (bytes.length !== rec.bytes) errors.push(`design_byte_drift: bytes ${bytes.length} != ${rec.bytes}`);
}
// 认知天花板
for (const f of walkFiles(path.join(row.path, 'evidence')).filter((p) => /^CL-\d{4}\.json$/.test(path.basename(p)))) {
  if (readJsonSafe(f)?.status === 'verified') errors.push(`exploration_claimed_verified: ${path.relative(row.path, f)}`);
}
if (fs.existsSync(path.join(row.path, 'judge', 'freeze-tickets'))) errors.push('exploration_must_not_freeze — promote to a campaign first');
```

#### 5.4.3 `studies promote`（**只产骨架，不产契约/冻结**）

```
node scripts/studies.mjs promote <exp-id> --to <camp-id> --spec <hypothesis_spec.json> [--library <dir>] [--title <text>]
```

1. 前置：exploration 的设计哈希通过；`study.json.outcome_inspected` 存在；`--spec` 是 `drwho.hypothesis_spec.v1`（PR-08 schema；PR-07B 阶段可用最小 required 子集校验）。
2. **hold-out 硬锁**：`targeted = spec.regimes.filter(exists_now).map(dataset_id)`；`inspected = outcome_inspected.map(dataset_id)`；交集非空且未标 `prior_basis_only` → `promotion_uses_exposed_outcome`。
3. **功效硬锁**：对每个 `exists_now` regime 调 `mde.mjs`；`min(power_at_target) < 0.80` → `promotion_underpowered`。
4. 创建 campaign：`init-workspace --with-core-tools` → **重写 `team/board.json`**（`campaign_id/goal_id/domain_id/campaign_policy:full-v70` 或 PR 阶段对应的已启用策略、`degraded_single_model`）→ `create-governance`（full 策略要求 governance）→ 写 `study.json` v2（`kind:'campaign'`、`preregistered:true`、`promoted_from`）→ 写 `campaign/promotion.json`。
5. **不做**：commitment/space/JP/DM/H/PF/freeze；这些仍由标准十五步完成。因此 `studies verify` 在 promote 后允许因 `policy_resolution_required`/`governance_missing`/`missing freeze ticket` 而红——promote 的验收只检查骨架五件（study.json/board/governance/promotion.json/design 记录），**不得断言 judge PASS**。
6. Judge 闸门（PR-08 后升级为强制）：若 `campaign/promotion.json` 存在，校验 `spec_sha256`、`source_design_sha256`、`power_report` 重算、`holdout_contrasts` 与 `commitment.targeted_datasets` 不交叠。

### 5.5 P2 回放（演示，不是重判）：显式映射与正确计数

> **Sponsor 裁决（2026-12-02）**：采用公开呈现（§16.5 D3）。发行说明与项目文档必须同时给出三样东西：① 旧 `K-0001` 的 5/5 与新七态回放的 **4 refuted + 1 inconclusive** 对照；② 差异原因（H-0001 的 R3 规则「排除 MCID」vs 旧卡「未达阈值=kill」；H-0005 全部规则跨阈值）；③ 免责声明「回放是演示，不是重判；P2 归档字节、K-0001 与 settlement 均未改写」。只公开计数、不公开方法与免责声明属于违规。

**映射表（写进 `tests/decision/p2-replay.mjs` 的 fixture，不允许隐式全局值）**：

| 字段 | 来源 | 规则 |
|---|---|---|
| `theta_hat/ci_low/ci_high` | P2 `IN-0001.premises` / CL 护照 | 原值（不改写） |
| `unit` | CL 护照 `contrast_key.endpoint_term` 对应的 recon 表头 | `mg/dl` 与 `mg/L` 先按 §6.1 换成同一单位 |
| `delta1` | `falsifier_specs[].decision_rule.threshold` 的绝对值 | 方向规则取 MCID；null 规则取 ROPE 半宽 |
| `delta0` | 回放约定：`delta0 = delta1 / 2`（**显式写在 fixture 顶部并做敏感性**） | 不是 P2 冻结值；仅用于演示 |
| `polarity` | recon 表头/护照 `favorable_direction` | lower/higher |
| `predicted` | `matrix_predictions[].expected_order` + `benefit_polarity` | `exposed_lt + lower` 或 `exposed_gt + higher` → benefit；反之 harm；indistinguishable → null |
| `primary` | H 卡 `falsifier_specs` 的第一条方向规则 | 回放约定（P2 无 primary 字段） |

**回放结论（`tests/decision/p2-replay.test.mjs` 断言，按 §3.2 实算）**：

- 假设级：**4 refuted（H-0001/H-0002/H-0003/H-0004）+ 1 inconclusive（H-0005）**。与旧 `K-0001` 的 5/5 的差异来源必须写明：H-0001 的 `F-H0001-02`（R3 EF 规则 `>3`）的 CI 上界 2.0051 < δ1=3，按「排除 MCID」即 `refuted_insufficient_benefit`；旧卡把「未达阈值」直接记 kill。H-0005 的全部规则 CI 都跨过其阈值 → 不再 kill。
- 比率：`EDR_h = 4/4 = 1.0`，但 `decided_count=4 < 10`、CP95 下界约 0.398 → **不得用于 C-2 豁免**；`IY_h = 4/5 = 0.8`。旧 5/5 与新的 4/4 都必须被拒绝当判别力证据。
- **不做对比级 1/9 的断言**（P2 的 10 个 contrast 没有单一 predicted 向量；对比级比率只在单假说 kill 卡内报告）。
- 敏感性：`delta0 ∈ {0.25·δ1, 0.5·δ1, 0.75·δ1}` 与 `primary` 选择改变时，报告状态表；若 H-0001 变为 inconclusive，必须在报告中说明是 δ0 假设变化而非数据变化。
- 回放**只读** P2 归档副本，绝不写回归档；K-0001/settlement 字节不变。

### 5.6 验收

- `V7B-01` must-pass：n=16/17 宽 CI + 规则未达 MCID → `inconclusive_underpowered`（若另有 primary 规则被排除，则 `refuted_insufficient_benefit`；断言以 fixture 的 primary 声明为准）。
- `V7B-02` must-pass：R9 类高信噪比反向格 → `refuted_directional`；`decided_count` 与 CP 区间写入。
- `V7B-03` P2-REPLAY（engineering）：§5.5 的 4/1 与 `not_estimable`/CI 字段全对；**不得出现 5/5**。
- `V7B-04` must-fail：`inconclusive_underpowered` 但无 `boundary_class=sample_size_wall` 的 B 卡。
- `V7B-05` must-fail：`hypothesis_states` 手写与 `decision_inputs` 聚合不符 → `hypothesis_state_mismatch`。
- `V7B-06` must-fail：宽 CI 配 `contrast_state:"refuted_directional"`。
- `V7B-07` must-fail：`studies verify` 捕获 `DESIGN.md` 1 字节漂移（`design_byte_drift`）。
- `V7B-08` must-fail：exploration 内出现 `verified` 护照 → `exploration_claimed_verified`。
- `V7B-09` must-fail：`promote` 无 hold-out → `promotion_uses_exposed_outcome`。
- `V7B-10` must-fail：`promote` 功效 <0.80 → `promotion_underpowered`。
- `V7B-11` must-pass：合法 `promote` → study.json v2 + 重写后的 board + governance + promotion.json 四件齐备（**不**断言 judge PASS）。
- `V7B-11b` must-fail：promote 后未走标准十五步就宣称结算 → judge 红（`governance_missing`/freeze ticket missing 之一）。
- `V7B-12` must-fail：`promotion.json` 的 spec/design 哈希不符 → `promotion_artifact_drift`。
- `V7B-13` must-fail：`untested_parked` 未绑定 PR-* → `parked_without_ledger`。
- `V7B-14` must-fail：`studies design lock` 对已漂移文件无 `--force` → `design_hash_conflict`。

### 5.7 回滚

> 本 PR 同时创建 `policies/full-v70.json`（`enabled:false`，`accepted_versions.kill=[6]`）；所有 v6 kill 的 must-pass 在 **fixture 内**把该策略置真后运行，引擎根保持 disabled。

kill v6 与 study.json v2 都是**新版本分支**，v5/v1 不受影响；回滚 = 关闭 `full-v70` 的 kill[6] 接受 + 移除 v6 闸门与 promote/design lock 命令。P2 归档不动。

---

## 6. PR-08 · 单源契约编译器、量纲类型系统与非临床透镜

**标签**：`architecture` `behavior-change`
**依赖**：PR-07A、PR-07B（promotion 要读 spec）；PR-09 的 `mde.mjs` 与 PR-08 同期落地（PR-08 先只依赖接口，PR-09 填充功率字段）
**拆分**：`PR-08A`（units + compiler）、`PR-08B`（lenses），两个独立可回滚 PR。

### 6.1 PR-08A-1 `scripts/contracts/units.mjs`

```js
export const UNIT_TABLE = Object.freeze({
  // family: { base, units: { unit: { factor, aliases } } }
  mass_concentration: { base: 'mg/L', units: {
    'mg/l':  { factor: 1 }, 'mg/dl': { factor: 10, aliases: ['mg%'] },
    'pg/ml': { factor: 0.000001 }, 'ug/ml': { factor: 1 }, 'ng/ml': { factor: 0.001 },
    'pg/dl': { factor: 0.00000001, suspectFor: ['IL-6', 'CRP'] },   // 1 pg/dL = 1e-8 mg/L（v1.0 少 1000 倍）
  } },
  volume_index: { base: 'mL/m2', units: {
    'ml/m2': { factor: 1 }, 'm/m2': { factor: null, anomaly: 'unit_typo_m2' }, 'ml/m^2': { factor: 1 },
  } },
  pressure: { base: 'mmHg', units: { 'mmhg': { factor: 1 } } },
  ratio: { base: 'ratio', units: { '%': { factor: 0.01 }, 'percent': { factor: 0.01 }, 'ratio': { factor: 1 } } },
  velocity: { base: 'cm/sec', units: { 'cm/sec': { factor: 1 }, 'm/s': { factor: 100 } } },
  time: { base: 'ms', units: { 'ms': { factor: 1 }, 'milliseconds': { factor: 1 }, 's': { factor: 1000 } } },
  score: { base: 'score', units: { 'units on a scale': { factor: 1 }, 'points': { factor: 1 } } },
  rate: { base: 'per_unit', units: { 'hours/night': { factor: 1 }, 'ml/min/1.73m2': { factor: 1 } } },
});

export function parseUnit(raw) {}            // → {family, canonical, factor} | throws UnitError('unrecognized_recon_unit')
export function convert(value, fromRaw, toRaw) {}  // → {value, factor, dim} | throws ('unit_dimension_mismatch')
export function toBase(value, rawUnit) {}
export function classifyEstimandKind(headerLike) {}  // → 'post_level' | 'change_from_baseline' | 'event_proportion' | 'auc'
```

**确定性规则**：

- `parseUnit`：小写、去空格、`²→2`、`m^2→m2`、`percent→%`；命中 `UNIT_TABLE` 才返回；`m/m2` 这类**可解析但语义畸形**的单位返回 `{ anomaly: 'unit_typo_m2' }`，编译器必须要求 `unit_anomaly_override`。
- **v1.1 黄金用例（V7C-15）**：`1 mg/dL = 10 mg/L`、`1 ng/mL = 1e-3 mg/L`、`1 pg/mL = 1e-6 mg/L`、`1 pg/dL = 1e-8 mg/L`、`3.9 mg/dL = 39 mg/L`、`−0.5 mg/L = −0.05 mg/dL`；`m/m2` 无 override 必报 `unrecognized_recon_unit`。
- `convert`：只允许同 family；`factor===null` → `unrecognized_recon_unit`；跨 family → `unit_dimension_mismatch`。四舍五入策略：只做乘法，不 round（哈希与复算需要原值），展示层才 round。
- `classifyEstimandKind`（纯字符串规则，写进 `tests/contracts/units.test.mjs` 的 20 条 golden）：
  1. 标题含 `change from baseline|mean change|change in .* from baseline|percent change` → `change_from_baseline`；
  2. 标题以 `- baseline$` 结尾或存在同名 `- baseline`/`- 12 month` 成对行 → `post_level`；
  3. `param_type` 为比例/计数或标题含 `proportion|incidence|rate of` → `event_proportion`；
  4. 标题含 `area under|auc|curve` → `auc`；
  5. 其余 → `post_level`（并要求 spec 显式声明，否则 `estimand_kind_ambiguous`）。
- `pg/dL` 这类「可换算但量级可疑」的单位：若 `suspectFor` 包含该结局名，编译器产生 **warning** `suspect_unit_magnitude`（不是 error），要求 spec 显式确认 `unit_reviewed:true`；P2 的 IL-6 `pg/dL` 正是此类。

### 6.2 PR-08A-2 `schemas/hypothesis_spec.schema.json`

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "drwho.hypothesis_spec.v1",
  "type": "object",
  "required": ["schema", "spec_id", "campaign_id", "domain_id", "space_ref", "jump_ref", "recon_ref", "regimes", "hypotheses"],
  "properties": {
    "schema": { "const": "drwho.hypothesis_spec.v1" },
    "spec_id": { "type": "string", "minLength": 4 },
    "campaign_id": { "type": "string", "minLength": 2 },
    "domain_id": { "type": "string" },
    "space_ref": { "type": "string", "pattern": "^SP-[0-9]{4}$" },
    "jump_ref": { "type": "string", "pattern": "^JP-[0-9]{4}$" },
    "recon_ref": { "type": "string", "minLength": 4 },
    "compiler_version": { "type": "integer", "minimum": 1 },
    "regimes": {
      "type": "array", "minItems": 2,
      "items": {
        "type": "object",
        "required": ["regime_id", "dataset_id", "exposed_arm", "comparator_arm", "reachability", "metric_kind", "estimand_kind", "endpoint_header", "unit", "benefit_polarity", "null_band", "target_effect"],
        "properties": {
          "regime_id": { "type": "string", "minLength": 2 },
          "dataset_id": { "type": "string", "minLength": 2 },
          "exposed_arm": { "type": "string", "minLength": 2 },
          "comparator_arm": { "type": "string", "minLength": 2 },
          "reachability": { "type": "string", "enum": ["exists_now", "collectable_in_campaign", "future_dated", "impossible"] },
          "metric_kind": { "type": "string", "enum": ["binary_event_rate", "continuous_mean_change", "continuous_mean_change_paired", "time_curve_auc"] },
          "estimand_kind": { "type": "string", "enum": ["post_level", "change_from_baseline", "event_proportion", "auc"] },
          "endpoint_header": { "type": "string", "minLength": 4 },
          "unit": { "type": "string", "minLength": 1 },
          "benefit_polarity": { "type": "string", "enum": ["lower_is_better", "higher_is_better"] },
          "null_band": { "type": "object", "required": ["delta0", "delta1"],
            "properties": { "delta0": { "type": "number", "minimum": 0 }, "delta1": { "type": "number", "minimum": 0 } } },
          "target_effect": { "type": "object", "required": ["value", "unit"],
            "properties": { "value": { "type": "number" }, "unit": { "type": "string" } } },
          "power_inputs": { "type": "object" },
          "unit_anomaly_override": {
            "type": "object",
            "required": ["declared_input_unit", "canonical_unit", "factor", "rationale", "source_ref"],
            "properties": {
              "declared_input_unit": { "type": "string" },
              "canonical_unit": { "type": "string" },
              "factor": { "type": "number", "minimum": 0 },
              "rationale": { "type": "string", "minLength": 10 },
              "source_ref": { "type": "string", "minLength": 2 }
            }
          },
          "unit_reviewed": { "type": "boolean" }
        }
      }
    },
    "hypotheses": {
      "type": "array", "minItems": 2,
      "items": {
        "type": "object",
        "required": ["hypothesis_id", "role_in_set", "statement", "predicted", "falsifiers"],
        "properties": {
          "hypothesis_id": { "type": "string", "pattern": "^H-[0-9]{4}$" },
          "role_in_set": { "type": "string", "enum": ["contender", "synthesis", "null_or_artifact"] },
          "statement": { "type": "string", "minLength": 10 },
          "system_and_unit": { "type": "string" },
          "generative_mechanism": { "type": "string" },
          "boundary_and_modulator": { "type": "object" },
          "observable_signature": { "type": "string" },
          "domain_slots": { "type": "object" },
          "latent_modulators": { "type": "array", "items": { "type": "string" } },
          "predicted": {
            "type": "object",
            "description": "regime_id → benefit|harm|null|non_monotone",
            "additionalProperties": { "type": "string", "enum": ["benefit", "harm", "null", "non_monotone"] }
          },
          "predicted_center": {
            "type": "object",
            "description": "regime_id → {value, unit}（用于残差 μ；unit 必须等于 regime.unit）",
            "additionalProperties": { "type": "object" }
          },
          "prior_scale": {
            "type": "object",
            "description": "regime_id → {value, unit}（τ）",
            "additionalProperties": { "type": "object" }
          },
          "falsifiers": {
            "type": "array", "minItems": 1,
            "items": {
              "type": "object",
              "required": ["id", "predicate", "reachability", "evidence_mode", "regime_id", "decision_rule"],
              "properties": {
                "id": { "type": "string" }, "predicate": { "type": "string", "minLength": 8 },
                "reachability": { "type": "string", "enum": ["exists_now", "collectable_in_campaign", "future_dated", "impossible"] },
                "evidence_mode": { "type": "string", "enum": ["A_counterfactual_contrast", "B_dated_prediction", "C_invariant_or_identity"] },
                "regime_id": { "type": "string" },
                "decision_rule": {
                  "type": "object",
                  "required": ["metric", "operator", "threshold", "uncertainty_gate", "unit"],
                  "properties": {
                    "metric": { "type": "string" }, "operator": { "type": "string" },
                    "threshold": { "type": "number" }, "uncertainty_gate": { "type": "string" },
                    "unit": { "type": "string" }, "predicted": { "type": "string", "enum": ["benefit", "harm", "null", "non_monotone"] }
                  }
                }
              }
            }
          },
          "novel_predictions": { "type": "array", "items": { "type": "string" } },
          "supersedes": { "type": ["string", "null"] },
          "mutation_type": { "type": ["string", "null"] },
          "retained_evidence_refs": { "type": "array", "items": { "type": "string" } },
          "resolved_anomaly_refs": { "type": "array", "items": { "type": "string" } }
        }
      }
    }
  }
}
```

**校验器事实（v1.1 订正）**：`lib.mjs` 的 `SUPPORTED_SCHEMA_KEYS` **包含** `additionalProperties`，因此不会报「unsupported schema keyword」；但 `validate()` 只在 `additionalProperties === false` 时检查未声明字段，**对象形式会被静默忽略（fail-open）**。为避免「看起来有约束、实际零校验」，本方案统一改为数组写法：`predicted: [{ regime_id, value }]`、`predicted_center: [{ regime_id, value, unit }]`、`prior_scale: [{ regime_id, value, unit }]`、`jump_divergence.signs: [{ draft_id, sign }]`。上文的 object 写法仅作语义示意，**不进入实现**；`lib.mjs` 不改 `additionalProperties` 语义（新增数组项类型校验已足够）。

**`non_monotone`（D1）**：`hypothesis_spec` 的 `predicted` 与 `falsifier.decision_rule.predicted` 枚举**删除 `non_monotone`**，v7.0 编译期报 `non_monotone_not_supported_v7`；DM 词表保留该值仅用于历史矩阵兼容。

### 6.3 PR-08A-3 `scripts/campaign/compile-contract.mjs`

**职责**：把「人只写一次」的 spec + recon + commitment 编译成 H/DM/power-mask；所有派生字段由编译器唯一产生。

```js
#!/usr/bin/env node
// usage:
//   node scripts/campaign/compile-contract.mjs --root <ws> --spec hypotheses/spec/SPEC-X.json [--write] [--check]
//   --check: 只编译、不写；有漂移 exit 1（供 judge/PF 调用）
// 退出码：0 ok / 1 漂移或校验失败 / 2 用法/工作区错误
export const COMPILER_VERSION = 1;

export function compileContract({ workspaceRoot, spec, recon, commitment }) {
  // 1) 语义校验（失败抛 CompileError(code, json_path)）
  //    - dataset/arm 必须逐字等于 recon.records[].dataset_id / arm_or_series_labels
  //    - endpoint_header 必须逐字出现在 recon 的 outcome_measures_headers[].title
  //    - unit：parseUnit(reconHeader.unit) 与 parseUnit(regime.unit) 同 family；
  //      不一致时必须存在 unit_anomaly_override 且 factor 与换算表一致
  //    - estimand：classifyEstimandKind(reconHeader) 必须等于 regime.estimand_kind
  //    - benefit_polarity 必须显式；predicted 与 polarity 推导 expected_order
  //    - delta1 > delta0 > 0；target_effect.unit 与 regime.unit 同 family
  //    - decision_rule.unit 与 regime.unit 同 family；predicted 一致
  // 2) 推导 expected_order / predictions 符号
  //    benefit: lower_is_better→exposed_lt_comparator, higher_is_better→exposed_gt_comparator
  //    harm: 镜像；null→indistinguishable；non_monotone→non_monotone
  // 3) 计算 power mask（PR-09 后为必填；PR-08 阶段允许 mde_pending）
  // 4) 计算 Maximin D_power + G1/G2（PR-10 后为必填；PR-08 阶段标 provisional）
  // 5) 返回 { hypotheses, matrix, powerMask }（纯对象，deterministic key order）
}

export function compileProjection(hypothesisSpecItem, compiled) {
  // judge 只比对「编译器拥有的字段」：matrix_predictions / falsifier_specs /
  // falsifier_hash / decision_rule.unit / predicted_center / prior_scale
  return { matrix_predictions: ..., falsifier_specs: ..., falsifier_hash: ..., ... };
}
```

**冻结语义**：

- `--write` 前检查 `judge/freeze-tickets/<campaign>.json`：已冻结且目标字节不一致 → `freeze_then_compile_refused`；一致 → 幂等 no-op。
- 写 `judge/power-mask-<campaign>.json`（含 `compiler_version`、`spec_sha256`、`recon_sha256`、逐 regime 的 `n_exposed/n_comparator/denom_rule/mde80/power_at_target/w_r/disposition`、`maximin.matrix/min_pair_distance/conjunctive_ok`）。
- H 卡新增 `compiled_from: {spec_path, spec_sha256, compiler_version}`；DM 新增 `compiled_from` 与 `matrix_hash`（编译后重算）。两者都是**派生字段**，作者不得手改；Judge 重算 `compileProjection` 与文件比对，任何不一致 → `compiled_artifact_drift`。

**Judge 接入**（`judge.mjs` 在 v6.4 闸门 1 之前）：

```js
for (const { doc: dm, where: mw } of dmDocs) {
  if (!(Number(dm.schema_version) >= 4)) continue;   // v4 矩阵才强制单源编译
  const camp = dm.campaign_id;
  const specRef = dm.compiled_from;
  if (!specRef) { errors.push(`${mw}: compiled_from_missing — v7 matrices must be compiled from a hypothesis_spec`); continue; }
  const specPath = path.join(WS, specRef.spec_path);
  if (!fs.existsSync(specPath)) { errors.push(`${mw}: compiled_spec_missing ${specRef.spec_path}`); continue; }
  const specText = readText(specPath);
  if (sha256(specText) !== specRef.spec_sha256) errors.push(`${mw}: compiled_spec_drift`);
  let compiled;
  try { compiled = compileContract({ workspaceRoot: WS, spec: JSON.parse(specText), recon: findRecon(camp), commitment: findCommitment(camp) }); }
  catch (e) { errors.push(`${mw}: ${e.code || 'compile_failed'} at ${e.jsonPath || '$'}: ${e.message}`); continue; }
  if (Number(dm.schema_version) !== 4 || dm.compiler_version !== COMPILER_VERSION) errors.push(`${mw}: compiler_version_mismatch`);
  for (const h of compiled.hypotheses) {
    const actual = hypothesisIndex.get(h.hypothesis_id);
    if (!actual) { errors.push(`${mw}: compiled hypothesis ${h.hypothesis_id} missing`); continue; }
    const expected = compileProjection(h.spec, h.compiled);
    const got = compileProjection(actual.doc, actual.doc.compiled || {});
    if (canonical(expected) !== canonical(got)) errors.push(`${mw}: compiled_artifact_drift for ${h.hypothesis_id}`);
  }
  if (canonical(compiled.matrix.body) !== canonical(matrixBody(dm))) errors.push(`${mw}: compiled_artifact_drift for ${dm.matrix_id}`);
}
```

**实现说明（v1.1 订正）**：上面的 `matrixBody(dm)`、`findRecon(camp)`、`findCommitment(camp)` 不是 `judge.mjs` 现有 API（现有的是 `findReconRecord`、`reconDocsForCampaign`、`commitByCampaign`、`dmDocs`）。实现时：把 `matrixBody` 与 `findRecon/findCommitment` 作为 `compile-contract.mjs` 的导出（或 judge 顶部的小 helper），并**把 Judge 接入代码插在 `:2457-2462` 的 `matrixByCampaign/commitByCampaign/reconDocsForCampaign` 定义之后**，否则会 TDZ。`compileContract` 的调用需要 `commitByCampaign.get(camp)?.doc`、`reconDocsForCampaign(camp)[0]?.doc` 两个入参。

### 6.4 PR-08B · 三大非临床透镜 handler

新增 `scripts/lenses/handlers/{macro,system,case}.mjs`，并在 `scripts/lenses/registry.mjs` 汇总：

```js
import { CLINICAL_HANDLERS } from './handlers/clinical.mjs';
import { MACRO_HANDLERS } from './handlers/macro.mjs';
import { SYSTEM_HANDLERS } from './handlers/system.mjs';
import { CASE_HANDLERS } from './handlers/case.mjs';
export const HANDLERS = new Map(Object.entries({ ...CLINICAL_HANDLERS, ...MACRO_HANDLERS, ...SYSTEM_HANDLERS, ...CASE_HANDLERS }));
```

Domains 的 `rule_pack` 从 `[]` 变为（同时提升 `schema` 不变）：

```json
// domains/macro_accounting.json
"rule_pack": [
  { "id": "macro.identity_closure", "version": 1, "params": { "residual_tolerance": 1e-6 } },
  { "id": "macro.stock_flow_guard", "version": 1, "params": {} }
]
// domains/mechanistic_system.json
"rule_pack": [
  { "id": "system.ablation_delta", "version": 1, "params": { "min_relative_ablation": 1e-12 } },
  { "id": "system.budget_fairness", "version": 1, "params": { "tolerance": 1e-6 } }
]
// domains/idiographic_case.json
"rule_pack": [
  { "id": "case.barnum_permutation", "version": 1, "params": { "min_permutations": 999, "alpha": 0.05 } },
  { "id": "case.anti_barnum_profile", "version": 1, "params": { "min_anchors": 3 } }
]
```

Handler 契约（**纯函数，只读已落盘工件，不 spawn 子进程、不发网络**）：

```js
// macro.identity_closure.run({ passport, result }) -> Finding[]  (Finding.shape 同 clinical)
// 1) result.channels[] + result.total：total == Σchannels + residual（|residual| <= tolerance），
//    与 TOOL-0003 impliedGap 的 {total, absorbed, gap, gapShare} 字段逐一比对（独立算术复算）
// 2) result.denominator_rule 与 passport.denominator_rule 逐字一致；unit_dimension 必须同族
// macro.stock_flow_guard.run({ passport, result })
//    - result.unit_dimension ∈ {stock, flow, ratio}；分子/分母单位维度不同 → 必须声明 window_bridge 或报 dimension_mix
// system.ablation_delta.run({ passport, result })
//    - result.intervention / result.ablation_off 的受控不变量集合必须相同（canonical 相等）
//    - delta = intervention − ablation_off 必须可复算；ablation_baseline 必须等于 result.ablation_off.label
// system.budget_fairness.run({ passport, result })
//    - result.budget { total, content, template_overhead }：|total − content − template_overhead| <= tolerance
//    - 两臂的 template_overhead 必须相等（否则工具上下文预算不公平）
// case.barnum_permutation.run({ passport, result })
//    - result.permutation { observed, permuted_scores[], alpha }：recompute p = (1 + #{perm >= observed})/(N+1)
//      N>=min_permutations；declared p 与重算一致（1e-12）；p <= alpha
// case.anti_barnum_profile.run({ passport })
//    - passport.specificity_anchors.length >= min_anchors；
//    - passport.negative_profile_ref 指向 sources/src-*.json 且 source_status=fetched；
//    - 自陈材料 self_report=true 时必须 status=hypothesis（judge 已挡，再在 handler 里报一次便于定位）
```

**Judge 接入**：现有 evidence 卫生门（`judge.mjs:588–617`）只处理 `accounting_identity / intervention_curve / case_specificity` 的字段级检查；PR-08B 在字段级检查之后追加：

```js
const handlers = passportLens && Array.isArray(passportLens.rule_pack) ? passportLens.rule_pack : [];
if (doc.status === 'verified' && handlers.length > 0) {
  const resultJson = readJsonSafe(path.join(WS, doc.recompute.result_path));
  for (const rule of handlers) {
    const h = handlerFor(rule.id);
    if (!h) { errors.push(`${where}: lens handler ${rule.id} is not registered`); continue; }
    for (const f of h.run({ passport: doc, result: resultJson, params: rule.params || {} })) errors.push(`${where}: ${f.message}`);
  }
}
```

同时保留 `macro`/`mechanistic`/`idiographic` 的 **must-pass** 夹具（各 1 条合法护照），证明「非临床域不需要临床字段」这条 ARCH-T14 的扩展不被新 handler 破坏。

### 6.5 PR-08 验收

- `V7C-01` must-pass：spec→compile→judge 全绿，H/DM 100% 镜像，power-mask 生成。
- `V7C-02` must-fail：手改 DM 任一 `cell_orders` → `compiled_artifact_drift`。
- `V7C-03` must-fail：spec `mg/dL` vs recon `mg/L` 无 override → `unit_dimension_mismatch`（禁止静默 10×）。
- `V7C-04` must-pass：`m/m2 → mL/m2` 带 `unit_anomaly_override`（factor=1）→ 编译成功并在 power-mask 记录转换；无 override → `unrecognized_recon_unit`。
- `V7C-05` must-fail：声称 `continuous_mean_change` 却绑定 `post_level` 表头 → `estimand_kind_mismatch`（P2 R1/R2 事故类）。
- `V7C-06` must-fail：缺 `benefit_polarity` → `benefit_polarity_missing`。
- `V7C-07` must-fail：冻结后 `--write` 改字节 → `freeze_then_compile_refused`。
- `V7C-08..13`：三透镜各 2 条实质负测（identity residual 不符 / stock-flow 混除 / ablation baseline 缺 / template_overhead 不等 / permutation p 不符 / 缺 negative profile）+ 各 1 条 must-pass。
- `V7C-14`（engineering）：spec→`compile-contract --write`→PF `checks` 全 pass 且 `checked_hashes` 与编译产物字节一致→`historian freeze-campaign` exit 0→judge PASS（落实蓝图「单一 spec 编译产物 100% 通过 PF 与冻结」）。
- `V7C-15`（engineering）：`tests/contracts/units.test.mjs` 20 条黄金换算（含 `pg/mL=1e-6 mg/L`、`pg/dL=1e-8`、`3.9 mg/dL=39 mg/L`），锁死 v1.0 的 1000× 错误。
- `V7C-16`（must-fail）：clinical 透镜既有实质负测（`sparse-flag-missing`/`sparse-flag-wrong`）在 §11 表内点名，防止后续重构删除；三透镜各 2 负测 + 1 must-pass 显式登记。
- `ARCH-T14` 扩展：macro/mechanistic/idiographic 的合法护照仍 PASS。
- `validateLensRulePack` 的单源一致性测试：handler `version` 与 rule_pack `version` 不一致 → fail。

### 6.6 回滚

`rule_pack` 是 domains 文件级开关；回滚 = 把三个 domains 的 rule_pack 还原为 `[]` + 移除 handler 导入，即可回到「仅字段级卫生门」。compiler 回滚 = 停止 `--write`，v4 矩阵闸门只在 `full-v70` 打开。

---

## 7. PR-09 · 零泄漏先验功效（MDE）与分歧熵搜索

**标签**：`behavior-change` `design-optimization`
**依赖**：PR-07A；与 PR-08 并行（compiler 调用 `mde.mjs`）
**拆分**：`PR-09A`（recon v3 + mde.mjs 扩展 + P2 回放）、`PR-09B`（JP v2/DIGR + SP v2 演化）。

### 7.1 PR-09A-1 `schemas/recon_snapshot.schema.json` → v3

在 record 内新增两个**纯规模元数据**字段（不放任何结局统计量）：

```json
"denom_by_outcome": {
  "type": "array",
  "items": {
    "type": "object",
    "required": ["endpoint_header", "n_exposed", "n_comparator", "denominator_source"],
    "properties": {
      "endpoint_header": { "type": "string", "minLength": 4 },
      "n_exposed": { "type": "integer", "minimum": 2 },
      "n_comparator": { "type": "integer", "minimum": 2 },
      "denominator_source": { "type": "string", "enum": ["participant_flow_milestone", "outcome_group_denom", "protocol_planned"] },
      "denominator_note": { "type": "string" }
    }
  }
},
"prior_sd_reference": {
  "type": "array",
  "items": {
    "type": "object",
    "required": ["value", "unit", "source_id", "applicable_to", "pre_trial"],
    "properties": {
      "value": { "type": "number", "minimum": 0 },
      "unit": { "type": "string", "minLength": 1 },
      "source_id": { "type": "string", "pattern": "^src-[A-Za-z0-9-]+$" },
      "applicable_to": { "type": "array", "minItems": 1, "items": { "type": "string" } },
      "pre_trial": { "type": "boolean" },
      "text_span_anchor": { "type": "string" }
    }
  }
}
```

**v1.1 补充字段**：
- `outcome_measures_headers[]` 增加 `estimand_kind`（`post_level|change_from_baseline|event_proportion|auc`），由 `classifyEstimandKind` 确定性推导后写入；编译器重算并比对，不一致报 `estimand_kind_mismatch`。
- 增加 `prior_baseline_rate[]`（二分类 MDE 必需，蓝图未列但公式需要）：`{endpoint_header, value(proportion), unit:"proportion", source_id, pre_trial, text_span_anchor}`；无此字段的 binary regime 编译失败 `mde_input_missing`。

**零泄漏规则（Judge 强制）**：

1. `denom_by_outcome[].endpoint_header` 必须逐字出现在同 record 的 `outcome_measures_headers[].title` 中；不得出现未声明的 endpoint。
2. `denominator_source` 只允许流程里程碑/结果组分母/方案计划三种；`participant_flow_milestone` 必须同时满足 `participant_flow_headers.has_flow_module === true`。
3. 现有 `RECON_LEAK_KEYS` 扩展为：`numAffected|affected|numEvents|events|mean|median|sd|standardDeviation|p_value|rr|or|rd|hr|ci95|ci_95|effect`；`denom_by_outcome` 只允许 `n_exposed/n_comparator` 两个计数字段，其他计数键一律 `recon_label_leak`。
4. `prior_sd_reference.source_id` 必须存在于 `sources/src-*.json`、`source_status==='fetched'`；若给出 `text_span_anchor`，必须是该 source `text` 的逐字子串（复用 D-0001 的 substring 规则）；`pre_trial===false` 时 power mask 标 `prior_sd_post_trial_risk`，且在 v7 policy 下**不得**作为主攻格的唯一 σ。
5. recon 的 `inspected_at` 与文件 mtime 必须早于 DM/H（现有 V64-04 已查 mtime；PR-09 再加 `inspected_at` 与矩阵 `compiled_from` 时间戳的一致性，避免「mtime 新、声明时间旧」的洗白）。

### 7.2 PR-09A-2 `scripts/power/mde.mjs`

即 §3.1 的完整模块。额外导出：

```js
export function buildPowerMask({ campaignId, spec, recon, policyParams }) {
  // -> { schema:'drwho.power_mask.v1', campaign_id, compiler_version,
  //      spec_sha256, recon_sha256, regimes:[{regime_id, dataset_id, endpoint_header,
  //      unit, n_exposed, n_comparator, denom_rule, sigma_prior, se_prior,
  //      mde80, theta_target, power_at_target, w_r, disposition}],
  //      maximin:{pairs:[{a,b,D}], min_pair_distance, conjunctive_ok, separator:[...]} }
}
```

**确定性**：`normalCdf` 用固定多项式；不调 `Math.erf`（Node 无）。power mask 的哈希进入冻结票据（§8.4）。

**P2 回放** `tests/power/p2-replay.mjs`（新增目录，纯夹具，不读研究库）：

- fixture：`NCT01261390`-style recon v3，`denom_by_outcome` 含 `Left Ventricular Mass Index (4 Arm) - 12 Month`：n1=16、n2=17；`prior_sd_reference`：value=16、unit=g/m2、pre_trial=true（source 用夹具 src-0001）；spec：metric_kind=`continuous_mean_change`、target_effect=2 g/m2、delta0=0.5、delta1=2。
- 断言：`sePrior=5.573044`、`mde80=15.613359`、双侧 `power_at_target=0.064880`（各 ±1e-6）、`disposition==='pruned_underpowered_wall'`（阈值 0.10，见 §3.1）。
- 反例：把 target_effect 改 20 g/m2 → `power=0.948316`、`power_ok`；证明公式单调且可区分。
- **fixture 分层（F23）**：(1) 纯公式夹具只验证 `sePrior/mde80/powerAtTarget`，`metric_kind=continuous_mean`（R1 的估计量是 12 个月绝对水平，`estimand_kind=post_level`），不经过 `compileContract`；(2) 编译夹具另用真正的 `change_from_baseline` 表头（如 CRP Change From Baseline）走 §6.3 全链路；R1/R2 的 post_level 只作为 V7C-05 的负测，不得同时充当 MDE 正常路径。
- 断言**不**宣称 CRESCENT 通过（见 §0.3 #8）。

### 7.3 PR-09B-1 `schemas/jump_portfolio.schema.json` → v2

> **版本分支写法（F-06）**：顶层 `schema` 由 `const "drwho.jump_portfolio.v1"` 改为 `{ "type": "string" }`，新增 `schema_version` 属性；把 v1 的 candidate `required`（含 `V_voi/S_leverage/P_prior/expected_jump_score`）整体搬进 `allOf.if schema_version 不存在或 1` 的分支，v2 的 required 单独一支。`judge.mjs:315-365` 的旧 JumpScore 循环必须加 `if (Number(doc.schema_version) >= 2) continue;`，v2 走 §7.4 的 DIGR 重算；否则 v2 会先撞 `missing a numeric score factor`（WRONG-REASON）。

在 v2 分支（`schema_version:2`）新增：

```json
"divergence_ref": { "type": "string", "minLength": 4 },
"divergence_sha256": { "type": "string", "pattern": "^sha256:[0-9a-f]{64}$" },
"candidates": { "items": { "required": ["question_id","operator","target_cells","question_text","decision_stake","prior_basis","divergence_inputs","power_inputs","f_recon","c_compute","eigr","disposition"],
  "properties": {
    "divergence_inputs": { "type": "object", "description": "question_id→每个草稿符号的引用；由 judge 从 divergence 文件重算" },
    "power_inputs": { "type": "object", "required": ["dataset_id","endpoint_header","theta_target","unit"] },
    "linked_crack_refs": { "type": "array", "items": { "type": "string", "pattern": "^CR-[0-9]{4}$" } },
    "target_cells": { "type": "array", "minItems": 1, "items": { "type": "string" } },
    "f_recon": { "type": "number", "minimum": 0, "maximum": 1 },
    "c_compute": { "type": "number", "minimum": 0.1 },
    "eigr": { "type": "number", "minimum": 0 },
    "eigr_factors": { "type": "object", "required": ["h_split","power_gate","leverage","f_recon"] },
    "disposition": { "type": "string", "enum": ["selected_primary","parked_frontier","pruned_zero_recon","pruned_underpowered_wall","pruned_consensus_no_information","rejected_low_digr"] }
  }
}}
```

`schemas/jump_divergence.schema.json`（新增）：

```json
{
  "$id": "drwho.jump_divergence.v1",
  "required": ["schema", "jump_id", "campaign_id", "draft_ids", "questions", "recorded_at"],
  "properties": {
    "schema": { "const": "drwho.jump_divergence.v1" },
    "draft_ids": { "type": "array", "minItems": 6, "items": { "type": "string", "pattern": "^HD-[0-9]{4}$" } },
    "questions": { "type": "array", "minItems": 6, "items": {
      "type": "object", "required": ["question_id", "signs"],
      "properties": {
        "question_id": { "type": "string", "minLength": 2 },
        "signs": { "type": "object", "description": "HD-0001 → +|-|0；judge 按 draft_ids 全覆盖校验" }
      } } }
  }
}
```

> 由于 `lib.mjs` 的校验器不支持 object `additionalProperties` 的对象语义，本方案在 PR-08A 已把它补上（见 §6.2 末尾说明）；`signs` 也可改写成 `[{draft_id, sign}]` 数组以避免依赖校验器扩展——实现时二选一，**优先数组**，减少对基础校验器的改动面。

### 7.4 PR-09B-2 Judge 的 DIGR 重算（字段名沿用 `eigr` 以兼容 schema）

> **实现说明（F-11）**：`normalizedEntropy`、`powerForCandidate`、`isOpenCrack`、`countUnattackedHighValue` 是本方案要新增的导出（建议放 `scripts/power/metrics.mjs` 与 `scripts/rules/space-topology.mjs`），不是现有 API；`draftsByCampaign` 在 `:919` 已有，但 `reconDocsForCampaign/commitByCampaign` 在 `:2457-2462`，**必须把这段插在其后**；`div.questions.find(...)` 需先判 `undefined`（`if (!q) { errors.push(...); continue; }`），否则崩溃。

```js
/* v7：JP v2 的客观重算（H_split 来自 divergence；power 来自 recon；leverage 来自 SP/CR） */
for (const { doc: jp, where: jw } of jumpDocs) {
  if (!(Number(jp.schema_version) >= 2)) {
    /* v1 走旧 JumpScore 校验（现有 :336–363 保持） */ continue;
  }
  const div = readJsonSafe(path.join(WS, jp.divergence_ref));
  if (!div) { errors.push(`${jw}: divergence_missing ${jp.divergence_ref}`); continue; }
  if (sha256(readText(path.join(WS, jp.divergence_ref))) !== jp.divergence_sha256) errors.push(`${jw}: divergence_sha256_mismatch`);
  const pool = draftsByCampaign.get(jp.campaign_id) || [];
  const poolIds = new Set(pool.map((p) => p.doc.draft_id));
  if (div.draft_ids.length < 6) errors.push(`${jw}: divergence needs >=6 drafts`);
  for (const q of div.questions) {
    for (const id of poolIds) if (!(id in q.signs)) errors.push(`${jw}: divergence question ${q.question_id} missing sign for ${id}`);
  }
  const recon = reconDocsForCampaign(jp.campaign_id)[0];
  const commit = commitByCampaign.get(jp.campaign_id);
  const space = spaceIndex.get(commit?.doc.space_ref);
  for (const cand of jp.candidates) {
    const hSplit = normalizedEntropy(Object.values(div.questions.find((q) => q.question_id === cand.question_id).signs));
    const pw = powerForCandidate(cand, recon);          // 调 mde.mjs
    const leverage = 1 + 0.5 * (cand.linked_crack_refs || []).filter(isOpenCrack).length
                       + 0.3 * countUnattackedHighValue(space, cand.target_cells || []);
    const eigr = hSplit * pw.power_at_target * leverage * (cand.f_recon === 1 ? 1 : 0) / cand.c_compute;
    if (Math.abs(cand.eigr - eigr) > 1e-9) errors.push(`${jw}: eigr_mismatch for ${cand.question_id}`);
    if (hSplit === 0) errors.push(`${jw}: candidate ${cand.question_id} has H_split=0 — consensus questions carry no discriminative information`);
    if (pw.power_at_target < mdeParams.prune_below_power) errors.push(`${jw}: candidate ${cand.question_id} is below the MDE power wall (${pw.power_at_target.toFixed(4)} < ${mdeParams.prune_below_power})`);
  }
  // 选中者必须是非剪枝候选里 DIGR 最高（argmax 重算，不得只写在注释里）
}
```

`countUnattackedHighValue`：SP 的 `high_value===true && status!=='verified'` 且 `cell_id ∈ target_cells` 的数量（与 V63-01 的覆盖账本共用同一 `spaceIndex`）。`isOpenCrack`：`map/cracks/CR-*.json` 中 `status==='open'`。

### 7.5 PR-09B-3 构造空间 v2（自适应演化）

`schemas/construction_space.schema.json` 升 v2（**保留 v1 兼容**），新增：

> **版本分支写法（M5）**：不要改顶层 `schema` 的 `const "drwho.construction_space.v1"`（P2 的 `SP-0001.json` 没有 `schema_version`）；保留 v1 顶层 `required`，把 `evolution_log` 放进 `allOf.if schema_version const 2` 的 then 分支。v2 文档写 `schema_version:2` 但 `schema` 字符串仍可为 v1 常量；Judge 只在 v2 分支跑拓扑守恒。

```json
"schema_version": { "type": "integer", "minimum": 2 },
"evolution_log": {
  "type": "array",
  "items": {
    "type": "object",
    "required": ["op", "at", "reason", "before", "after", "artifact_refs"],
    "properties": {
      "op": { "type": "string", "enum": ["cell_refine", "axis_rotate"] },
      "at": { "type": "string" },
      "reason": { "type": "string", "minLength": 10 },
      "before": { "type": "object", "required": ["axis_ids", "cell_ids"] },
      "after": { "type": "object", "required": ["axis_ids", "cell_ids"] },
      "parent_cell_id": { "type": "string" },
      "child_cell_ids": { "type": "array", "items": { "type": "string" } },
      "old_axes": { "type": "array", "items": { "type": "object" } },
      "new_axes": { "type": "array", "items": { "type": "object" } },
      "cell_mapping": { "type": "array", "items": { "type": "object", "required": ["from", "to"] } },
      "retired_high_value": { "type": "array", "items": { "type": "object", "required": ["cell_id", "reason"] } },
      "artifact_refs": { "type": "array", "items": { "type": "string" } }
    }
  }
}
```

Judge 拓扑守恒算法（`scripts/rules/space-topology.mjs`）：

```js
export function replaySpaceState(space) {
  let state = { axis_ids: null, cell_ids: null };
  const history = Array.isArray(space.evolution_log) ? space.evolution_log : [];
  for (const [i, ev] of history.entries()) {
    const before = { axis_ids: ev.before.axis_ids.slice().sort(), cell_ids: ev.before.cell_ids.slice().sort() };
    const after = { axis_ids: ev.after.axis_ids.slice().sort(), cell_ids: ev.after.cell_ids.slice().sort() };
    if (state.cell_ids && canonical(state) !== canonical(before)) throw new SpaceTopologyError(`evolution_log[${i}] before-state does not chain`);
    state = after;
  }
  const finalIds = (space.cells || []).map((c) => c.cell_id).sort();
  if (history.length && canonical(state.cell_ids) !== canonical(finalIds)) throw new SpaceTopologyError('final cells do not match last evolution state');
  return state;
}
export function checkHighValueConservation(space) {
  // 每个 evolution 步：before 的 high_value 格必须出现在 cell_mapping 目标或 retired_high_value（带 reason）
  // 整个文件：high_value 格不得静默消失；axis_rotate 的 mapping 必须对 before 全部 cell 覆盖（满射到 after）
}
```

- `cell_refine`：`parent_cell_id` 必须存在，`child_cell_ids` 必须出现在 `after.cell_ids`，且父子坐标扩展一致（父坐标轴值被新轴水平细分）。
- `axis_rotate`：`cell_mapping` 必须覆盖 `before.cell_ids` 全部（每个 from 至少一个 to），`new_axes` ≥ 旧轴且给出 `orthogonality_rationale`；`retired_high_value` 允许显式退役但必须写 reason 且 `map/boundaries` 或 `parked` 引用，否则 `high_value_cell_evaporated`。
- 承诺卡/JP 对 SP 的引用在演化后由 `cell_mapping` 解析（Judge 提供 `resolveCell(space, cellId)`）；`targeted_cells` 指向旧 id 时自动解析到新 id，解析不到 → `stale_cell_ref`。

### 7.6 PR-09 验收

- `V7D-01`（must-pass）：P2 power replay（§7.2）→ MDE=15.613359、power=0.064880 < 0.10、`pruned_underpowered_wall`。
- `V7D-02`（must-pass）：θ_target=20、同 σ/n → power=0.948316 ≥ 0.80 → `power_ok`，可入主攻。
- `V7D-03`（must-fail）：`H_split=0` 的候选被选为 primary → `consensus_question_selected`；全部候选 H_split=0 → `no_informative_question`。
- `V7D-04`（must-fail）：手改 `eigr` 数值 → `eigr_mismatch`。
- `V7D-05`（must-fail）：`leverage` 虚增（target_cells 加不存在的格 / linked_crack 加 closed）→ `leverage_mismatch` / `linked_crack_not_open`。
- `V7D-06`（must-fail）：候选 `power_inputs` 的 n 与 recon `denom_by_outcome` 不符 → `power_input_denom_mismatch`。
- `V7D-07`（must-fail）：recon v3 缺 `denom_by_outcome` 或端点未覆盖 → `denom_missing`。
- `V7D-08`（must-fail）：`prior_sd_reference.source_id` 不存在 / `text_span_anchor` 不是逐字子串 → `prior_sd_source_invalid`。
- `V7D-09`（must-fail）：`prior_sd_reference.pre_trial=false` 且候选被选为 primary → `prior_sd_post_trial`.
- `V7D-10`（must-fail）：`SP v2` `cell_refine` 父格不存在 / 子格未出现 → `space_topology_invalid`。
- `V7D-11`（must-fail）：`axis_rotate` 映射漏旧格 → `high_value_cell_evaporated`。
- `V7D-12`（must-pass）：合法 `cell_refine`/`axis_rotate` 序列 + 承诺卡引用旧 cell → 解析成功、judge PASS。
- `V7D-13`（must-fail）：recon 新增 `denom_by_outcome` 里夹带 `mean/sd/events` 键 → `recon_label_leak`。

### 7.7 回滚

recon v3 / JP v2 / SP v2 都是**新版本分支**，`full-v641` 仍接受 v2/v1；回滚 = 关闭 `full-v70`（PR-10B 前本就 disabled）+ 移除 v3 新闸门；已有工件不受影响。

---

## 8. PR-10 · 残差梯度、Maximin 正交与收敛势函数

**标签**：`behavior-change` `convergence-dynamics`
**依赖**：PR-08（spec/units）、PR-09（power mask/recon v3）
**拆分**：`PR-10A`（IN v2 残差 + Maximin 冻结闸门）、`PR-10B`（ECS + `full-v70` disabled）、`PR-10C`（激活 + 发行）。

### 8.1 PR-10A-1 `schemas/inference.schema.json` → v2（**条件分支，保留 v1**）

**不得**替换顶层 `required`（否则 P2 的 `IN-0001` 缺 `freeze_seq/contrasts/residuals` 会红）。写法与 `kill.schema.json` 同构：

```json
{
  "$id": "drwho.inference.v2",
  "type": "object",
  "required": ["inference_id", "derivation_hash"],
  "properties": {
    "inference_id": { "type": "string", "pattern": "^IN-[0-9]{4}$" },
    "schema_version": { "type": "integer", "minimum": 1 },
    "campaign_id": { "type": "string" },
    "freeze_seq": { "type": "integer", "minimum": 1 },
    "contrasts": { "type": "array", "minItems": 1, "items": { "type": "object" } },
    "residuals": { "type": "array", "items": { "type": "object" } },
    "hypothesis_evidence": { "type": "object" },
    "premises": { "type": "array", "items": { "type": "string" } },
    "conclusion": { "type": "string" },
    "derivation_hash": { "type": "string", "pattern": "^sha256:[0-9a-f]{64}$" }
  },
  "allOf": [
    { "if": { "properties": { "schema_version": { "const": 2 } }, "required": ["schema_version"] },
      "then": { "required": ["campaign_id", "freeze_seq", "contrasts", "residuals", "hypothesis_evidence"] } },
    { "if": { "properties": { "schema_version": { "const": 1 } }, "required": ["schema_version"] },
      "then": { "required": ["premises", "conclusion"] } }
  ]
}
```

v2 仍必须带 `derivation_hash`；v1 的语义（`sha256(canonical({premises, conclusion}))`）由 judge 现有 `:2080-2084` 分支保留，**但该分支要改成 `if (Number(schema_version||1) < 2)`**（否则 v2 会撞旧哈希）。v2 的 `derivation_hash = sha256(canonical({contrasts, residuals}))`。

`contrasts[]` required：`contrast_id, regime_id, dataset_id, theta_hat, se, ci_low, ci_high, unit, theta_target, delta0, info_weight`；`residuals[]` required：`hypothesis_id, contrast_id, mu, tau, z_residual, log_bf, counted_in_evolution`；`hypothesis_evidence` 结构为 `H-xxxx → {corroborated:[{contrast_id,info_weight,dataset_id}], partial:[...], refuted:[...], inconclusive:[...]}`。

**Judge 重算（插入点：现有 inference 循环 `:2072-2090` 内，`derivation_hash` 旧分支之后）**：

```js
if (Number(inf.schema_version) >= 2) {
  const freezeEv = historyEvents.find((ev) => ev && ev.type === 'campaign-freeze'
    && ev.payload_path === `judge/freeze-tickets/${inf.campaign_id}.json`);
  if (!freezeEv || inf.freeze_seq !== freezeEv.seq) errors.push(`${iw}: freeze_seq must equal the on-chain campaign-freeze seq`);
  const mask = readJsonSafe(path.join(WS, 'judge', `power-mask-${inf.campaign_id}.json`));
  const spec = readJsonSafe(path.join(WS, dmFor(inf.campaign_id)?.doc?.compiled_from?.spec_path || ''));
  for (const c of inf.contrasts || []) {
    // 单位/设计参数必须与编译产物绑定，防止开牌后换口径
    const regime = spec && spec.regimes.find((r) => r.regime_id === c.regime_id);
    if (regime && regime.unit !== c.unit) errors.push(`${iw}: unit_dimension_mismatch ${c.contrast_id}`);
    if (mask) {
      const m = mask.regimes.find((r) => r.regime_id === c.regime_id);
      if (m && Math.abs(m.theta_target - c.theta_target) > 1e-12) errors.push(`${iw}: theta_target_power_mask_mismatch ${c.contrast_id}`);
      if (m && Math.abs(m.delta0 - c.delta0) > 1e-12) errors.push(`${iw}: delta0_spec_mismatch ${c.contrast_id}`);
    }
    const expected = snrWeight({ se: c.se, reference_effect: Math.max(Math.abs(c.theta_target), c.delta0) });
    if (Math.abs(expected - c.info_weight) > 1e-12) errors.push(`${iw}: info_weight_mismatch ${c.contrast_id}`);
  }
  for (const r of inf.residuals || []) {
    const c = (inf.contrasts || []).find((x) => x.contrast_id === r.contrast_id);
    if (!c) { errors.push(`${iw}: residual refers to unknown contrast ${r.contrast_id}`); continue; }
    const z = zResidual({ theta_hat: c.theta_hat, se: c.se, mu: r.mu, tau: r.tau });
    const bf = logBF({ theta_hat: c.theta_hat, se: c.se, mu: r.mu, tau: r.tau });
    if (Math.abs(z - r.z_residual) > 1e-12) errors.push(`${iw}: z_residual_mismatch ${r.hypothesis_id}/${r.contrast_id}`);
    if (Math.abs(bf - r.log_bf) > 1e-9) errors.push(`${iw}: log_bf_mismatch ${r.hypothesis_id}/${r.contrast_id}`);
  }
  const recomputedEvidence = rebuildHypothesisEvidence(inf);   // 从 residuals + kill 状态重算
  if (canonical(recomputedEvidence) !== canonical(inf.hypothesis_evidence || {})) {
    errors.push(`${iw}: hypothesis_evidence_mismatch — ECS may not consume hand-written evidence`);
  }
  if (inf.derivation_hash !== sha256(canonical({ contrasts: inf.contrasts, residuals: inf.residuals }))) {
    errors.push(`${iw}: derivation_hash mismatch`);
  }
}
```

生成端：新增 `scripts/rules/build-inference.mjs`（`node ... --root <ws> --campaign <id> --write`），从冻结的 decision_rule、TOOL-0004 结果、power mask 生成 IN v2；**它只能读已落盘工件，不得读源数据**；Judge 仍独立重算（生成器不是信任边界）。

### 8.2 PR-10A-2 抗噪进化硬约束（**插入点必须在 `inferenceDocs` 之后，约 `:2090` 后、crack backlog 之前**）

> v1.0 把这段写成「supersedes 段扩展」会触发 TDZ（`inferenceDocs` 定义在 `:2072`，supersedes 段在 `:852`）。v1.1 明确：抽成 `function checkAntiNoiseSupersedes({ hypothesisIndex, inferenceDocs, killDocs, powerMaskByCampaign, policyParams, errors })`，在 `:2090` 之后调用。

```js
for (const [id, { doc, where }] of hypothesisIndex.entries()) {
  if (!doc.supersedes || !(Number(doc.schema_version) >= 4)) continue;
  const inf = inferenceDocs.find((d) => d.doc.campaign_id === doc.campaign_id && Number(d.doc.schema_version) >= 2);
  if (!inf) { errors.push(`${where}: v4 supersedes requires inference v2`); continue; }
  const mask = powerMaskByCampaign.get(doc.campaign_id);
  const anomalies = (doc.resolved_anomaly_refs || []).filter((a) => /^CR-[0-9]{4}$|^K-[0-9]{4}$/.test(a));
  let qualified = 0;
  for (const ref of anomalies) {
    const card = readJsonSafe(path.join(WS, ref.startsWith('K-') ? 'kills' : 'map/cracks', `${ref}.json`));
    const regimes = card && Array.isArray(card.regime_refs) ? card.regime_refs : [];
    for (const rid of regimes) {
      const c = inf.doc.contrasts.find((x) => x.regime_id === rid);
      const res = inf.doc.residuals.find((x) => x.hypothesis_id === doc.supersedes && x.contrast_id === (c && c.contrast_id));
      const m = mask && mask.regimes.find((x) => x.regime_id === rid);
      const rules = (inf.doc.residuals || []).filter((x) => x.hypothesis_id === doc.supersedes).length || 1;
      const zMin = qnorm(1 - (policyParams.residual.alpha || 0.05) / Math.max(1, rules));
      if (!c || !res || !m) continue;
      if (m.disposition === 'power_ok' && Math.abs(res.z_residual) >= zMin) qualified++;
    }
  }
  if (qualified === 0) errors.push(`${where}: supersedes_on_underpowered_noise — no anomaly cell passes power_ok + multiplicity-adjusted z`);
  const inconclusive = anomalies.some((ref) => /^K-/.test(ref)
    && String(readJsonSafe(path.join(WS, 'kills', `${ref}.json`))?.hypothesis_states?.[doc.supersedes]?.state || '').startsWith('inconclusive'));
  if (inconclusive) errors.push(`${where}: supersedes_on_inconclusive_kill — an underpowered cell may not justify a mechanism patch`);
}
```

- CR/K 卡新增 `regime_refs[]`（v7 必填）与 `campaign_id`；**跨战役父假说**在自包含工作区下不可读，v7 只允许同一工作区内的代际链（§3.5/§17）。
- 该规则同时复用 §5.3 的 `hypothesis_states`（若 kill v6 与 IN v2 同时存在，两者必须一致；不一致报 `kill_inference_state_conflict`）。

### 8.3 PR-10A-3 Maximin 冻结闸门（编译器 / 签票器 / Judge 三处共用同一实现）

新增 `scripts/rules/maximin.mjs`：

```js
export function computeMaximin({ matrix, hypotheses, powerWeights, policyParams }) { /* §3.3，返回 {pairs, min_pair_distance, conjunctive_ok, no_powered_cell, strawman} */ }
```

- `compileContract` 写 `judge/power-mask-<campaign>.json` 的 `maximin` 段；`historian.freezeCampaign` 与 `judge` **调用同一函数**重算（不是信任 mask 里的值）。
- `historian.mjs` 的 v7 判定**不依赖 policy resolver**（historian 目前不 import policy，且 `full-v70.enabled=false` 时 `resolvePolicy` 会抛错）：

```js
const isV7 = Number(matrixDoc.schema_version) >= 4;   // v7 矩阵即 v7 冻结
if (isV7) {
  const maskPath = path.join(WS, 'judge', `power-mask-${campId}.json`);
  const mask = readJsonSafe(maskPath);
  if (!mask) { console.error('refused: missing_or_failed_power_mask'); process.exit(2); }
  const policyDoc = readJsonSafe(path.join(ROOT, 'policies', `${String(board.campaign_policy)}.json`)) || {};
  const params = (policyDoc.params && policyDoc.params.maximin) || {};
  const expected = computeMaximin({ matrix: matrixDoc, hypotheses: hyps.map((h) => h.doc), powerWeights: mask.regimes, policyParams: params });
  if (!(expected.min_pair_distance + 1e-9 >= (params.min_pair_distance ?? 0.70))) { console.error('refused: maximin_orthogonality_violated'); process.exit(2); }
  if (!expected.conjunctive_ok) { console.error('refused: maximin_separator_missing'); process.exit(2); }
  if (expected.no_powered_cell) { console.error('refused: maximin_no_powered_cell'); process.exit(2); }
  if (expected.strawman) { console.error('refused: matrix_strawman_hypothesis'); process.exit(2); }
}
```

- 票据新增 `power_mask: {path, sha256}` 与 `policy_sha256`（`schemas/freeze_ticket.schema.json` 加属性）；`judge.mjs:2319` 的 `bindings` 数组加入 `ticket.power_mask`，并校验 `ticket.policy_sha256` 与 governance/policy 字节一致（防止「policy 改了、mask 没改」）。
- PF（`schemas/prefreeze_review.schema.json`）`checked_hashes` 增加可选 `power_mask_sha256`；v7 战役由 historian/judge 要求非空且匹配。
- `full-v641` 的 v3 矩阵（`schema_version 3`）不触发本闸门；只有 v4 触发。

### 8.4 PR-10B-1 `scripts/rules/convergence.mjs`（ECS，启发式）

```js
export function ecsForHypothesis({ hypothesis, inference, policyParams }) {
  const ev = (inference && inference.hypothesis_evidence || {})[hypothesis.hypothesis_id] || {};
  const corroborated = Array.isArray(ev.corroborated) ? ev.corroborated : [];
  const datasets = [...new Set(corroborated.map((c) => c.dataset_id))];
  const clusters = Math.min(2, datasets.length);
  const meanWeight = corroborated.length ? corroborated.reduce((s, c) => s + c.info_weight, 0) / corroborated.length : 0;
  const gain = meanWeight * (1 + (policyParams.cross_dataset_bonus || 0.5) * Math.max(0, clusters - 1));
  const partitions = hypothesis.boundary_and_modulator?.boundary_partitions?.length || 0;
  const modulators = Array.isArray(hypothesis.latent_modulators) ? hypothesis.latent_modulators.length : 0;
  const rules = Array.isArray(hypothesis.falsifier_specs) ? hypothesis.falsifier_specs.length : 0;
  const complexity = 1.0 + 0.5 * modulators + (policyParams.lambda_partitions || 1.2) * partitions
                   + (policyParams.lambda_rules || 0.2) * rules;
  return { empirical_gain: gain, model_complexity: complexity, ecs: gain / complexity, dataset_clusters: clusters, corroborated_count: corroborated.length };
}

export function checkFamilyConvergence({ hypothesisIndex, inferenceByCampaign, policyParams, errors }) {
  // 只在同一 WS 内、且 child 已有 IN v2（结算/红队）时评估；冻结时不评估
  // progressive_synthesis：child ECS > parent ECS 且 child 为 synthesis/≥2 cracks
  // degenerating_fragmentation：连续两代 boundary_split 且两代 ECS>0 且 child < (1-drop)*parent
}
```

- Judge 调用点：在 `checkAntiNoiseSupersedes` 之后（同一位置，都在 `inferenceDocs` 收集完成后）；`full-v70` 下若 H 自报 `convergence_claim.status==='progressive_synthesis'` 而重算不成立 → `false_progressive_claim`；连续退化 → `degenerating_fragmentation`；单代下降 >20% → warning `degenerating_fragmentation_risk`。
- `ECS` 的系数、drop_ratio、clusters 上限全在 policy；发行记录附 §3.5 的敏感性网格。
- **跨战役**：**Sponsor 裁决（2026-12-02）v7.0 不实现跨 WS 的 ECS 比较**（§16.5 D4）；`progressive_synthesis` 只在同一 WS 的代际链内成立。v7.1 可评估「父战役只读快照（带 hash）」方案；`judge --library` 需单独安全评审，本版本不做。

### 8.5 PR-10B-2 `policies/full-v70.json`

**落地时点**：PR-07B 就创建该文件（`enabled:false`），此后每个 PR 只**追加** `accepted_versions` 与 `params`；PR-10C 才把 `enabled` 置真。这样各 PR 的 must-pass 可以在 **fixture 内** `enabled:true` 验证，而不必提前激活引擎级策略。

```json
{
  "schema": "drwho.campaign_policy.v1",
  "policy_id": "full-v70",
  "version": "7.0.0",
  "enabled": false,
  "description": "Full v7.0 policy: single-source contract compiler, MDE power mask, maximin orthogonality, precision-weighted residual tensor, heuristic ECS. Activation is a separate PR.",
  "independence_required": true,
  "allow_settlement": true,
  "legacy": false,
  "assurance_level": "local_sequence_only",
  "accepted_versions": {
    "evidence_passport": [3],
    "hypothesis": [4],
    "kill": [6],
    "commitment": [2],
    "discrimination_matrix": [4],
    "recon_snapshot": [3],
    "construction_space": [2],
    "jump_portfolio": [2],
    "inference": [2]
  },
  "gates": [
    "core.integrity", "campaign.structure", "campaign.independence", "campaign.temporal",
    "campaign.explicit-order", "campaign.full-modal", "campaign.tool-admission",
    "campaign.power-mask", "campaign.maximin", "campaign.residual-tensor", "campaign.convergence"
  ],
  "params": {
    "mde": { "alpha": 0.05, "power": 0.80, "prune_below_power": 0.10, "min_decided_cells": 10, "max_compute": 3.0 },
    "maximin": {
      "delta": { "opposite_direction": 1.0, "direction_vs_null": 0.7, "non_monotone_vs_direction": 0.5, "non_monotone_vs_null": 0.3 },
      "min_pair_distance": 0.70, "separator_min_weight": 0.80, "separator_min_delta": 0.70, "epsilon": 1e-9
    },
    "residual": { "alpha": 0.05, "tau_floor": 1e-12 },
    "convergence": { "lambda_partitions": 1.2, "lambda_rules": 0.2, "cross_dataset_bonus": 0.5, "degenerate_chain_length": 2, "ecs_drop_ratio": 0.20 }
  }
}
```

- `commitment` 保持 **v2**（`prior_basis/promoted_from` 作为 v2 可选扩展字段，`additionalProperties` 未禁止）；v1.0 的 commitment v3 方案被撤回，理由见 §16（historian `:302` 与 judge `:2249/:2282` 的 v2 硬门）。
- **Sponsor 已批参数（2026-12-02）**：`prune_below_power=0.10`、`separator_min_weight=0.80`、`non_monotone` 不进 v7.0；C-12 判别率双闸（§16.5）。
- `requireAcceptedVersion` 新增**条件调用**：judge 在 construction_space / jump_portfolio / inference 循环里写 `if (selectedPolicy.accepted_versions && selectedPolicy.accepted_versions[kind]) requireAcceptedVersion(kind, doc, where);`——只有策略显式声明才检查，避免 `full-v641`（未声明这些 kind）误伤。
- 激活 PR（PR-10C）单独执行：`enabled:true` → 全量 + E2E + `ARCH_ARCHIVES=1` → dist 重建 → 文档。

### 8.6 PR-10 验收

- `V7E-01` must-pass：IN v2 合法残差张量重算一致、`hypothesis_evidence` 一致、`derivation_hash` 一致（fixture 内 `full-v70.enabled=true`）。
- `V7E-02..04` must-fail：手改 `info_weight` / `z_residual` / `log_bf`。
- `V7E-05` must-fail：`supersedes` 只踩 `inconclusive_underpowered` 格 → `supersedes_on_inconclusive_kill` / `_underpowered_noise`。
- `V7E-06` must-pass：`supersedes` 踩 power_ok + 多重性 z 的 R9 类格 → PASS。
- `V7E-07` must-fail：同构假说对（D_power<0.7）→ freeze `maximin_orthogonality_violated`。
- `V7E-08` must-fail：低功效格凑和 / 无单格分水岭 → `maximin_separator_missing` / `maximin_no_powered_cell`。
- `V7E-09` must-fail：票据缺 `power_mask`/`policy_sha256` 或 mask 被改 → `power_mask_mismatch` / `policy_hash_mismatch`。
- `V7E-10` must-pass：`progressive_synthesis` 真成立（同 WS、跨两个数据集、结算后 IN v2）→ PASS；`V7E-11` must-fail：自报 progressive 但 ECS 未升 → `false_progressive_claim`。
- `V7E-12` must-fail：连续两代 `boundary_split` 且两代 ECS>0 单调下降 → `degenerating_fragmentation`；单代下降仅 warning（`V7E-12b`）。
- `V7E-13` must-fail：零证据相等（0 vs 0）被误判熔断（必须 not melt）。
- `V7E-14` must-fail：`full-v70` 下 v1 SP/JP/IN → `unsupported_artifact_version`（条件 `requireAcceptedVersion`）。
- `V7E-15` must-fail：compiler / historian / judge 三处 Maximin 重算不一致 → `maximin_recompute_mismatch`。
- `V7E-16` must-fail：触发退化熔断后没有 `CR-*`/`D-*` 的 `J3_bridge_projection`/`unit_shift` 回退登记 → `missing_backtrack_obligation`。
- `V7E-17` must-pass：`full-v70.enabled=false` 时声明该策略 → `policy_disabled`；fixture 置真后同一工件 PASS（staging 行为）。

### 8.7 回滚

`full-v70` 先以 disabled 落地；回滚 = `enabled:false` + 移除 v7 闸门（H v4/DM v4/IN v2/SP v2/JP v2 分支保留但不再被策略接受）。数据层无需迁移。

## 9. 工件 Schema 变更总表

> **新增 schema 必须同时登记进 `judge.mjs` 的 `schemas` 与 `SCHEMA_FILES` 两个映射**，否则 `generate-schema-manifest` 之后 judge 会对**每个**工作区报 `schemas/manifest.json: declares unknown required schema`（引擎根、P1/P2 回归、`build-portable` 自举同时红）。每个 PR 的 DoD 含「登记 + 负测：manifest 声明未登记 schema 必红」。

| 文件 | 新版本 | 新增/修改字段 | 版本分支写法 | 是否登记 judge 映射 |
|---|---|---|---|---|
| `schemas/evidence_passport.schema.json` | 内容扩展（`$id` 不变） | `allOf` 增加 `schema_version const 3` 分支（要求 `epistemic_role/contrast_key/inherited_anomalies`） | 保留 v2 分支 | 已登记（evidence） |
| `schemas/recon_snapshot.schema.json` | v3 | `denom_by_outcome[]`、`prior_sd_reference[]`、`prior_baseline_rate[]`、`outcome_measures_headers[].estimand_kind` | 顶层 required 不动；v3 字段放 `if schema_version const 3` 分支 | 已登记（reconSnapshot / clinicalReconV2） |
| `schemas/jump_portfolio.schema.json` | v2 | `divergence_ref/sha256`、`eigr/eigr_factors`、`power_inputs`、`linked_crack_refs`、`pruned_underpowered_wall` | 顶层 `schema` 改 `type:string` + 新增 `schema_version`；v1 candidate required 搬进 v1 分支（见 §7.3） | 已登记（jumpPortfolio） |
| `schemas/jump_divergence.schema.json` | 新增 v1 | `draft_ids[]`、`questions[].signs[]` | — | **新增登记**（`jumpDivergence`） |
| `schemas/construction_space.schema.json` | v2 | `schema_version`、`evolution_log[]` | 保留 v1 顶层 required；v2 分支 only（见 §7.5） | 已登记（constructionSpace） |
| `schemas/hypothesis.schema.json` | v4 | `matrix_predictions[].predicted_center/prior_scale`、`latent_modulators[]`、`compiled_from`、`convergence_claim` | 新增 `const 4` 分支 required；v2/v3 原样 | 已登记（hypothesis） |
| `schemas/discrimination_matrix.schema.json` | v4 | `regimes[].endpoint_header`、`compiled_from`、`compiler_version` | 新增 `const 4` 分支 required；v2/v3 原样 | 已登记（matrix） |
| `schemas/hypothesis_spec.schema.json` | 新增 v1 | 见 §6.2（`predicted` 等用数组写法） | — | **新增登记**（`hypothesisSpec`） |
| `schemas/inference.schema.json` | v2 | `campaign_id/freeze_seq/contrasts/residuals/hypothesis_evidence` | 顶层 required 只留 `inference_id+derivation_hash`；v1/v2 双分支（见 §8.1） | 已登记（inference） |
| `schemas/kill.schema.json` | v6 | `decision_inputs[]`、`hypothesis_states`、`discriminative_rates{contrast,hypothesis}`、`boundary_refs`、`parked_refs` | 新增 `const 6` 分支；v1–v5 原样 | 已登记（kill） |
| `schemas/commitment.schema.json` | **保持 v2** | 可选 `prior_basis[]`、`promoted_from`（`additionalProperties` 未禁止，无需升版） | 不新增分支 | 已登记（commitment） |
| `schemas/freeze_ticket.schema.json` | 字段扩展 | `power_mask{path,sha256}`、`policy_sha256` | 可选属性；v7 由 historian/judge 要求非空 | 已登记（freezeTicket） |
| `schemas/prefreeze_review.schema.json` | 字段扩展 | `checked_hashes.power_mask_sha256`（可选） | 可选属性；v7 要求非空 | 已登记（prefreezeReview） |
| `schemas/tool_card.schema.json` | 不变 | — | — | — |
| `schemas/study.schema.json` | **不新增** | study.json v2 由 `studies.mjs` 自校验 | — | — |
| `schemas/boundary.schema.json` | **不新增** | 沿用 P2 的 `B-0001/B-0002` 字段（`boundary_class`、`affected_hypotheses`） | — | — |

> 所有 schema 改动后必须运行 `node scripts/testing/generate-schema-manifest.mjs`；`release/manifest.json` 由 `node scripts/release/generate-manifest.mjs` 再生成。**不得手改两个 manifest。**

---

## 10. 引擎代码变更总表（函数级）

| 文件 | 新增/修改 | 关键函数/常量 |
|---|---|---|
| `scripts/init-workspace.mjs` | 改 §4.1.1；新增 `hypotheses/spec/` 目录；`team/manifest.version/spec` 升 v7；`import { readJsonSafe }` | 保留 v2 registry 快照；DIRS 增 `hypotheses/spec` |
| `scripts/historian.mjs` | 入口分权（先身份后类型、保留旧文案）；v7 冻结闸门（`isV7 = matrix.schema_version>=4`，**不引入 policy resolver**）；票据 `power_mask`/`policy_sha256`；`appendEvent` 三处 internal | `PUBLIC_APPEND_TYPES`、`eventTypeAllowed`、`computeMaximin`（import） |
| `scripts/judge.mjs` | `isV2Plus` 护照；`isV2` 假说谓词改 `>=2`（`:755/2050/2097`）；kill v6 闸门；recon v3 闸门；JP v2 DIGR；SP v2 拓扑；IN v2 残差；supersedes 抗噪（插在 `:2090` 后）；compiler drift；maximin 票据；**新增条件 `requireAcceptedVersion`（inference/construction_space/jump_portfolio）**；**新增 schema 映射登记** | `isV2Plus`、`isV2`、`checkAntiNoiseSupersedes`、`compileProjection`、`computeRateSnapshot`、`ecsForHypothesis` |
| `scripts/studies.mjs` | `design lock`、`promote`、`verifyExploration`、study.json v2 | `verifyExploration`、`promoteStudy` |
| `scripts/decision/states.mjs` | 新增 | `classifyContrast`、`aggregateHypothesis`、`computeRateSnapshot`、`wilsonInterval`/`clopperPearson` |
| `scripts/contracts/units.mjs` | 新增（修正因子） | `parseUnit`、`convert`、`classifyEstimandKind`、`UNIT_TABLE` |
| `scripts/power/mde.mjs` | 新增（PR-07B 最小版，PR-09A 扩展 binary/prior） | `sePrior`、`mde80`、`powerAtTarget`、`powerBinary`、`normalCdf`、`qnorm`、`buildPowerMask` |
| `scripts/power/metrics.mjs` | 新增 | `normalizedEntropy`、`powerForCandidate`、`isOpenCrack`、`countUnattackedHighValue` |
| `scripts/campaign/compile-contract.mjs` | 新增 | `COMPILER_VERSION`、`compileContract`、`compileProjection`、`matrixBody`、CLI |
| `scripts/rules/maximin.mjs` | 新增 | `computeMaximin`（compiler/historian/judge 共用） |
| `scripts/rules/residual.mjs` | 新增 | `snrWeight`、`zResidual`、`logBF` |
| `scripts/rules/convergence.mjs` | 新增 | `ecsForHypothesis`、`checkFamilyConvergence` |
| `scripts/rules/space-topology.mjs` | 新增 | `replaySpaceState`、`checkHighValueConservation`、`resolveCell` |
| `scripts/rules/build-inference.mjs` | 新增 | 生成 IN v2（只读已落盘工件；judge 仍独立重算） |
| `scripts/lenses/registry.mjs` | 改 | 汇总四个 handler 模块 |
| `scripts/lenses/handlers/{macro,system,case}.mjs` | 新增 | 见 §6.4；`version` 与 rule_pack 必须一致 |
| `scripts/core/findings.mjs` | 改 | 新错误码映射（§4.2） |
| `scripts/testing/campaign-fixture.mjs` | 新增 | E2E 夹具（board 重写、governance、v3 护照、篡改分派器） |
| `scripts/testing/fixture-builder.mjs` | 改 | 支持 E2E 独立 library 与只读复制 |
| `scripts/release/generate-manifest.mjs` | 改 | `engine_version` 由 `package.json`/常量读 7.0.0（不得硬编码 6.5.0-dev）；`engine_commit = git rev-parse HEAD`（生成时点） |
| `scripts/build-portable.mjs` | 改 | 完整构建增加**归档条件硬门**（D5）：有 `../DrWho-studies` 则跑 `ARCH_ARCHIVES=1`，失败拒绝发版；无则打印 `SKIPPED (archives_not_available)`；`--check` 不跑 |
| `scripts/release/media.mjs` | 改（如需要） | 若要求 README 随发行，加入 `ROOT_FILES`；当前 README 不在 manifest |
| `policies/full-v70.json` | 新增（PR-07B 起，disabled；PR-10C 激活） | 见 §8.5 |
| `domains/{macro_accounting,mechanistic_system,idiographic_case}.json` | 改 | `rule_pack` 实装 |
| `team/conventions.md` | 改（PR-10C） | **C-12 定稿文本（Sponsor 已批）**：七态判别率口径（`decided_count>=10` 且 CP95 下界>=0.5 才可用于 C-2 豁免；否则仅描述）、单源契约、两级火箭、full-v70 参数（0.10/0.80/无 non_monotone）、P2 回放公开声明 |
| `AGENTS.md` / `README.md` | 改 | v7 命令、十五步顺序（草稿→JP）、power mask、promote、版本 |
| `release/manifest.json` / `schemas/manifest.json` | 再生成 | 见 §12 |

**已知兼容点（不得回退）**：`commitment` 保持 v2（不升 v3）；`schemas/` 不新增 `study.schema.json` 与 `boundary.schema.json`；`lib.mjs` 不扩展 `additionalProperties` 对象语义（改用数组）；`historian` 不 import policy。

---

## 11. 测试矩阵（新增用例与既有计数目标）

### 11.1 既有基线

- `scripts/test-judge.mjs`：103/103 must-fail、2/2 must-pass、0 FALSE-ALARM、1 leak。
- `tests/architecture/run.mjs`：23/23。
- `tests/studies/run.mjs`：现有集成断言（catalog campaigns=1 等）必须保持不变（E2E 用独立临时 library）。

### 11.2 新增用例

| ID | 位置 | 类型 | 断言要点 |
|---|---|---|---|
| V7A-01 | test-judge（扩展 `bootstrapWorkspace`） | engineering | init 后 registry schema=v2、entries=4、epoch=EPOCH-0 |
| V7A-02/03 | test-judge（新 `cli-expect`） | must-fail | `append campaign-freeze` / `append recon-sealed` → exit 2 + `internal-only` |
| V7A-04/05/06/07 | test-judge | must-fail | v3 护照：重复 contrast / 丢异常 / 前瞻早于冻结（fetched_at）/ 结果 mtime 早于冻结 |
| V7A-08 | test-judge | must-pass | `append probe-freeze-4` 仍合法 |
| E2E-FULL-V641 | tests/studies | engineering | init→board→governance→SP/JP/C/recon/DM/H/PF→freeze（allowed_tools=4）→outcome→v3 护照→verify 全 0 |
| V7A-09 | tests/studies | must-fail | 三连 v3 篡改全部变红 |
| V7A-10 | architecture（`ARCH_ARCHIVES=1`，由完整 `build-portable` 强制触发） | engineering | P1/P2 `{status,errors,warnings}` 与基线逐字段相等 + 目录哈希不变 |
| V7A-11 | tests/studies | engineering | E2E 的 board/goal/policy/domain 播种与 `create-governance` exit 0 |
| V7B-01..14 | test-judge | 见 §5.6 | 七态/边界/design hash/promote/parked |
| P2-REPLAY | test-judge（`tests/decision/p2-replay.test.mjs`） | engineering | 4 refuted + 1 inconclusive；`not_estimable`/CI；无 5/5 |
| V7C-01..13 | test-judge | 见 §6.5 | 编译器/单位/估计量/透镜 |
| V7C-14 | test-judge | engineering | spec→compile→PF ready_to_freeze（哈希一致）→freeze exit 0→judge PASS |
| V7C-15 | `tests/contracts/units.test.mjs` | engineering | 20 条黄金换算（含 pg/mL=1e-6、pg/dL=1e-8、3.9 mg/dL=39 mg/L） |
| V7C-16 | test-judge | must-fail | clinical 透镜既有实质负测（sparse-flag-missing/wrong）在 §11 表内点名，防止重构删除 |
| V7D-01..13 | test-judge | 见 §7.6 | MDE/DIGR/SP |
| V7D-14 | test-judge | must-fail | 同一 record 同时给 N=169 与 n=16/17 → power mask 用最小分析集并记录 `denom_rule` |
| V7E-01..17 | test-judge | 见 §8.6 | 残差/Maximin/ECS/policy staging |
| V7-POLICY-01/02 | test-judge | 见 §8.5 | disabled→error；fixture 置真→v7 工件按版本接受 |

### 11.3 计数目标（发行门槛）

- must-fail：**≥103 + 47 = 150**（逐组：V7A 6、V7B 8、V7C 11、V7D 10、V7E 10、V7-POLICY 2），全部 caught；`WRONG-REASON=0`、`MISSED=0`、`fixture-error=0`。
- must-pass：**≥18**（V7A 2、V7B 4、V7C 5、V7D 3、V7E 4；另 E2E 与 replay 记 engineering），`FALSE-ALARM=0`。
- 工程性 case（task-scope/registry/freeze-pass/bootstrap/E2E/cli-expect）全 ok。
- 归档回归由完整 `build-portable` **条件硬门**执行（有研究库则必须 PASS；无则 SKIPPED 并记录）；`ARCH_DIST=1` 在终版跑一次。

---

## 12. 发行与激活顺序

### 12.1 每个 PR 的固定五件套

```powershell
# 1) 新 schema 字节哈希 + judge 的 schemas/SCHEMA_FILES 已登记（否则 judge 全局红）
node scripts/testing/generate-schema-manifest.mjs
# 2) 发行清单（engine_commit = 生成时的 HEAD）
node scripts/release/generate-manifest.mjs
# 3) 全量测试（含新增纯测）
node scripts/test-judge.mjs
node tests/architecture/run.mjs
node tests/studies/run.mjs
node tests/decision/p2-replay.test.mjs
node tests/contracts/units.test.mjs
# 4) 发行自举
node scripts/build-portable.mjs
node scripts/build-portable.mjs --check
# 5) 发行前归档回归（需要研究库）
# 归档回归已内置到完整 build-portable；单独跑用：
$env:ARCH_ARCHIVES='1'; $env:DRWHO_STUDIES_DIR='..\DrWho-studies'; node tests/architecture/run.mjs
```

`ARCH-IMPORT` 要求每个新 `.mjs` 的相对 import 都在 `release/manifest.json`；新增 `scripts/decision|contracts|campaign|power|rules` 模块后必须先再生成 manifest。**版本号**：`scripts/release/generate-manifest.mjs` 的 `engine_version` 与 `init-workspace` 的 `team/manifest.version/spec` 必须升为 `7.0.0` / `EpistemeLab v7.0.0`；README 当前不在 release manifest（由 init 模板生成工作区 README），文档更新不改变发行文件集。

**归档条件硬门（D5）**：完整 `build-portable` 自动检测 `../DrWho-studies` 并跑 `ARCH_ARCHIVES=1`，失败拒绝发版；无研究库时打印 `SKIPPED (archives_not_available)` 并继续（纯引擎克隆仍可构建）。发行记录必须写 `PASS` 或 `SKIPPED`。

### 12.2 合入顺序

```text
PR-07A（主干止血）
 → PR-07B（七态 + kill v6 + mde 最小版 + promote 骨架 + full-v70 文件 disabled）
 → PR-08A（units + compile-contract + H v4/DM v4 分支 + power mask 接入）
 → PR-08B（三透镜 handler）
 → PR-09A（recon v3 + mde 扩展 + prior_sd/baseline/P2 replay）
 → PR-09B（JP v2 + SP v2）
 → PR-10A（IN v2 + Maximin）
 → PR-10B（ECS + full-v70 disabled 完整）
 → PR-10C（full-v70 enabled + 文档 + dist 终版）
```

**每个 PR 在 fixture 内启用 `full-v70` 验证新版本**（`enabled:true` 只改工作区副本，引擎根保持 false 到 PR-10C）；`full-v70.accepted_versions` 按 PR 递增（07B: kill[6]；08A: hypothesis[4]、matrix[4]；09A: recon[3]；09B: construction_space[2]、jump_portfolio[2]；10A: inference[2]）。

### 12.3 终版发行

1. `full-v70.enabled=true`，全量 + E2E + `ARCH_DIST=1`，并用完整 `build-portable` 让归档条件硬门实际跑一次（日志须为 `archive regression: PASS`）；
2. 提交后重跑 `generate-schema-manifest` 与 `generate-manifest`（使 `engine_commit` 指向发行提交）；
3. `build-portable` + `--check`（`--check` 不跑归档门；完整构建日志必须含 `archive regression: PASS`）；
4. 写 `plans/v7-implementation-log.md`（逐 PR 实测计数、敏感性网格、偏差声明）；
5. 生成 release approval（如启用）。

---

## 13. 迁移、兼容与归档回归

| 对象 | 处理 |
|---|---|
| P1 legacy | 不动；legacy scope 仅引擎侧；`full-v70` 不接受无版本旧件，但 P1 走 `legacy-p1` 不受影响 |
| P2（`archives/.../final`） | 不动；v3 护照谓词修复后仍 PASS（prospective 门只对 `prospective_test`；contrast 10 个互异；异常已继承；recompute 脚本 mtime 晚于 freeze 16ms）。`ARCH_ARCHIVES=1` 断言 `{pass,0,0}` |
| P2 `K-0001`/settlement | 原样封存；新七态只在 `P2-REPLAY` 夹具演示；回放明确标注「演示，不是重判」 |
| 已冻结 v6.4 战役 | 继续 `full-v641`；`commitment` 保持 v2；v7 新 schema 不被旧策略接受 |
| `tools/registry.json` | 源文件不动；新工作区从 v2 快照复制 entries |
| `schemas/manifest.json` / `release/manifest.json` | 每个 PR 再生成；不得手改 |
| `dist/` | 由 `build-portable` 重建；旧 dist 不手工编辑 |
| `audit/protected-files.v1.json` | 基线 `main@c79acc5`，不重新生成；新增文件不在受保护清单 |
| `docs/` | `docs/v6-dsh-blueprint.html` 在 `ROOT_FILES` 中随发行；`plans/`、`tests/` 不进 manifest |
| `README.md` | 不在 release manifest；工作区 README 由 `init-workspace` 模板生成 |

---

### 13.1 C-12 定稿文本（PR-10C 写入 `team/conventions.md`，Sponsor 已批）

```markdown
C-12 · v7 判别率与单源契约（2026-12-02，Human Sponsor 裁决）

- **七态与双比率**：`verdict` 不再只有 kill/survive。对比级与假设级分别报告 `EffectiveDiscriminativeRate = |refuted|/|decided|`、`InformationYield = |decided|/|tested|`；两比率只作描述性指标，必须带 `decided_count`、Clopper-Pearson 95% 区间与 `not_estimable`（空分母禁止写 0/100%）。
- **C-2 豁免双闸**：只有 `decided_count >= 10` **且** CP95 下界 `>= 0.50` 时，判别率才可用于 C-2 的击杀率豁免；3/3、4/4 一律不达标。欠功效 `inconclusive_underpowered` 从分子/分母剔除，并写入 `map/boundaries/B-*.json`（`boundary_class: sample_size_wall`）。
- **回放不是重判**：对历史战役的新语义复算只能作为演示；归档字节、K 卡与 settlement 不得改写。P2 回放对外呈现「旧 5/5 → 新 4/1」时必须同时给出差异原因与免责声明。
- **单源契约**：H 的 `matrix_predictions` 与 DM 的 `cell_orders` 只能由 `compile-contract` 从同一 spec 推导；手改即 `compiled_artifact_drift`。单位/估计量在编译期检查。
- **两级火箭**：Exploration 只产 `exploratory_finding`，不得 verified/冻结/结算；`studies promote` 必须有 hold-out 与 `power_at_target >= 0.80`，已暴露结局的数据只能进 `prior_basis`。
- **v7 参数**：`prune_below_power=0.10`、`separator_min_weight=0.80`、v7.0 不支持 `non_monotone`（曲线形状检验留 v7.1）。
```

## 14. 风险登记

| 风险 | 控制 |
|---|---|
| v3 谓词修复让 P2 变红 | 已实测四门可过；`ARCH_ARCHIVES=1` 发行前回归；变红先查 mtime 精度 |
| E2E 夹具与 judge 前置不一致 | 夹具集中在 `campaign-fixture.mjs`；每步失败带 code；先复用 `v64PreFreeze` 同源字段 |
| 七态/聚合被用来重判历史 | 回放只读归档、标注演示；C-12 写明「回放不是重新裁决」 |
| DIGR 的符号表仍由人填 | 报告披露 authored/recomputed 分栏；J4 候选池强制；与 DM 交叉矛盾检查 |
| 单位检查器误杀/漏杀 | 不可解析=error；可疑量级=warning+review；20 条黄金用例；P2 事故类做负测 |
| σ 先验事后挑选 | `pre_trial` + source 逐字锚定 + `prior_sd_post_trial_risk` 禁主攻 |
| ECS 系数任意 | 全部进 policy；§3.5 敏感性网格；仅作启发式；零证据不熔断 |
| 跨战役 ECS/supersedes 不可读 | **已裁决**：v7 限定同 WS 代际链；跨战役留 v7.1（父战役只读快照候选），`judge --library` 不在本版本 |
| 测试膨胀 runtime | fixture 复制；预计 +90–150s；可 `--only` 分组调试（不得冒充全量） |
| 新 schema 未登记导致全局红 | §12.1 第 1 步 + 负测 |
| 归档回归依赖私库 | 完整 `build-portable` 条件硬门：有库必须 PASS，无库 SKIPPED 并记录；`--check` 不跑 |

---

## 15. 完成定义（DoD）

1. PR-07A/07B/08A/08B/09A/09B/10A/10B/10C 全部合入，`full-v70` 已激活。
2. 测试：must-fail ≥150 全 caught、must-pass ≥18 全 pass、FALSE-ALARM=0、WRONG-REASON=0、E2E + P2-REPLAY 全绿；完整 `build-portable` 的归档条件硬门为 PASS（无研究库环境允许 SKIPPED，但发行机必须 PASS）。
3. 架构计数：默认 **23/23**；`ARCH_ARCHIVES=1` → 24/24；`ARCH_DIST=1` → 24/24；两者同时 → 25/25。
4. `build-portable` + `--check` PASS。
5. P1/P2 归档 `{status, errors, warnings}` 与基线逐字段一致、字节零变化（由完整 `build-portable` 的归档门证明，日志留档）。
6. 一份真实新战役可走完：`studies promote`（hold-out/功效）→ compile-contract（单位/估计量/符号）→ freeze（power mask + maximin + PF）→ 开牌 → IN v2 残差 → kill v6 七态 → ECS 结算。
7. 文档：AGENTS/README/conventions C-12/实施日志更新；无改写旧工件/旧链的提交。

---

## 16. 对抗审查处理记录（v1.1 审查 · v1.2 Sponsor 裁决）

**审查方式**：3 个全新上下文 `subagent`（代码回归 `code-challenger`、数学认识论 `math-challenger`、覆盖度交付 `coverage-challenger`），均为只读审查；本会话仅 `deepseek-official/deepseek-flash` 一条路由，故声明「全新上下文独立审查」，**不声称异构模型独立性**（`degraded_single_model`）。三份报告均为 **BLOCK**，共 13 个 BLOCKER、30+ MAJOR。v1.1 已按下列处置修订。

### 16.1 BLOCKER 处置

| # | 审查发现 | 处置 |
|---|---|---|
| B1 | 新 schema 未登记 `judge.mjs` 的 `schemas`/`SCHEMA_FILES` → 每次判卷全红 | **接受**：§9 增「必须登记」列与 DoD；§10 judge 行增登记；§12.1 第 1 步；新增负测 |
| B2 | hypothesis v4 被 `isV2 = ===2||===3` 旁路 | **接受**：§10 明确改 `>=2`（`:755/2050/2097`），schema 增 `const 4` 分支 |
| B3 | commitment v3 与 historian `:302` 硬门互斥 | **接受（撤回 v3）**：commitment 保持 v2，`prior_basis/promoted_from` 作可选字段；§8.5 accepted `[2]`；§9/§10 同步 |
| B4 | 无已启用策略接受 v7 版本 → must-pass 不可通过 | **接受**：`full-v70` 从 PR-07B 起存在但 disabled；每个 PR 在 **fixture 内**置真验证，accepted_versions 逐 PR 递增（§0.3 #12、§12.2） |
| B5 | E2E 缺 board 播种 → 必然失败 | **接受**：§4.1.4 增 board 重写与完整字段清单；E2E 用独立 library、直接 judge 篡改副本（§4.1.5） |
| F-01 | 同 B1 | 同 B1 |
| F-02 | historian 分权破坏 ARCH-T12/T13 | **接受**：先身份后类型、保留 `unknown history event type` 旧文案、仅内部专属用新文案（§4.1.3） |
| F-03 | 同 B3 | 同 B3 |
| F-04 | 同 B5 | 同 B5 |
| F-05 | inference v2 整表替换会红 P2 | **接受**：§8.1 改条件分支（顶层只留 `inference_id+derivation_hash`；v1/v2 双分支） |
| F-06 | JP v2 被旧 required/循环拦住 | **接受**：§7.3 顶层 `schema` 改 type、v1 required 搬进分支、judge 旧循环加 `>=2 continue` |
| F-07 | 边界卡字段名不存在 | **接受**：改用 P2 真实字段 `boundary_class` + `affected_hypotheses[].hypothesis_id`（§5.3） |
| F-08 | supersedes 抗噪段 TDZ | **接受**：§8.2 明确插在 `inferenceDocs` 之后（`:2090`），抽函数 |
| M-序 | PR-08 依赖 mde 但 mde 在 PR-09 | **接受**：`mde.mjs` 最小版前移到 PR-07B，PR-09A 扩展（§12.2） |
| F-13 | 单位表 pg/mL、pg/dL 各差 1000 倍 | **接受**：改为 1e-6/1e-8；蓝图的 `10000 pg/mL` 亦错，§0.3 #11 |
| F-14 | 剪枝阈值二义（0.0548 vs <0.05） | **接受**：统一 `power_at_target < 0.10`；P2=0.064880 → pruned；删除 ratio 3.3；V7D-02 改 0.948316 |
| F-16 | `design lock` 会把 18B 漂移洗白；compaction-quality 无 DESIGN.md | **接受**：lock 无 `--force` 拒绝；`--force` 写 `design_history` 并 warn；§0.4 更正 |
| F-19 | `additionalProperties` 对象语义是静默盲区而非报错 | **接受**：统一数组写法；删除「会报 unsupported」；lib.mjs 不改 |
| F-20 | 发行事实错误（README 不在 manifest、engine_version 不升） | **接受**：§12.1/§13/§10 更正 |
| F-21 | init 片段缺 `readJsonSafe` import | **接受**：§4.1.1 加 import |
| F-22 | 缺陷 A 漏测原因与 append 调用点数错误 | **接受**：§0.2 改为「V641-07 只验签票不验 judge」；§4.1.3 改三处 |
| F-23 | kill v6 不重算 hypothesis_states；缺 decision_threshold | **接受**：§5.3 增聚合重算；非单调在 v7.0 不支持（§3.2） |
| F-24 | 新用例 kind 与 helper 不存在 | **接受**：§11 增 `cli-expect` 扩展与 helper 说明 |

### 16.2 数学/认识论 BLOCKER 处置

| # | 发现 | 处置 |
|---|---|---|
| M-F01 | 剪枝判据自相矛盾 | **接受**：见 F-14；`prune_below_power=0.10`，P2 双侧功效 0.064880 |
| M-F02 | `powerAtTarget` 漏第二侧尾项 | **接受**：改双侧 `Φ(t−zα)+Φ(−t−zα)`，下限 α；小样本 t 修正披露 |
| M-F05 | 七态优先级错误（ROPE 内被误判方向反证） | **接受**：ROPE 判定提到方向判定之前（§3.2），全枚举单测 |
| M-F06 | 聚合不可重算、比率无处存放 | **接受**：decision_inputs 增 `hypothesis_id/spec_id/primary/null_band/delta`；judge 聚合重算；rates 分存（§5.2/5.3） |
| M-F07 | P2 回放 3/2 不可唯一推出 | **接受**：显式映射表；忠实回放 = **4 refuted + 1 inconclusive**；删除对比级 1/9；标注演示（§5.5） |
| M-F11 | separator 0.50 与 power_ok 0.80 冲突 | **接受**：separator 0.80、G3 要求每条 H 有 power_ok 格（§3.3） |
| M-F16 | 跨战役 K/IN 不可读 | **接受**：v7 限定同 WS 代际链；跨战役列 §17 待决（§3.5/8.4）——后由 **§16.5 D4 裁决**：v7.0 同 WS，v7.1 再评估快照 |

### 16.3 部分接受 / 拒绝

| 质疑 | 本方案选择 |
|---|---|
| 要求 `corroborated` 仅严格态且做 Bonferroni 数值校正 | **部分接受**：加 primary 规则与「全部规则合取」两步控制；不引入 p 值重算（CI 已含 α），在 §3.2 披露族错误风险 |
| 要求把 `info_weight` 改名为 Fisher 信息权重 | **拒绝改名、接受降格**：字段名兼容 blueprint，但文档明确「SNR saturation weight」；抗噪门改用 power_ok + 多重性 z（§3.4） |
| 要求把 ECS 改成严格 MDL/BF | **部分接受**：降格为启发式、加规则数惩罚、主数据集预注册、零证据不熔断、敏感性网格；严格 MDL 留待后续（§17） |
| 要求 v7 支持 `non_monotone` 形状检验 | **拒绝**：v7.0 不支持（schema 拒收），留待曲线形状检验版本；DM 仍保留该符号以兼容历史 |
| 要求把 `full-v641.accepted_versions` 直接加 v7 版本 | **拒绝**：改为 fixture 内启用 `full-v70`；`full-v641` 语义不变（P2 冻结政策不动） |
| 要求给 `lib.mjs` 补 `additionalProperties` 对象语义 | **拒绝**：改用数组写法，减少对核心校验器的改动面 |
| 要求 `studies promote` 后 judge PASS | **拒绝**：promote 只产骨架；judge PASS 由后续标准十五步达成（§5.4.3/§5.6） |

### 16.4 已核对且正确（保留）

- 103/103、23/23、P1 `PASS+7 warnings`、P2 `PASS+0` 基线；缺陷行号；P2 v3 护照谓词修复后可过；`probe-freeze-*` 保留；`protected-files` 不需重生成；`normalCdf` AS 7.1.26 误差 <7e-8；`logBF` 为精确共轭 BF（max diff 6e-14）；δ 表为合法伪度量；P2 MD/CI/SE 与 K-0001 自洽；CRESCENT 数字（SE 2.41497、MDE 6.7657、power 0.1288）；P2 的 5/5 实锤与 R9 单位错配实锤；`DESIGN.md` 18B 漂移实锤。

---

### 16.5 Sponsor 裁决记录（2026-12-02）

| 编号 | 事项 | 裁决 | 对方案的改动 |
|---|---|---|---|
| D1 | 三处偏差：剪枝 0.05→0.10、separator 0.70→0.80、v7.0 不支持 `non_monotone` | **接受** | §3.1/§3.3/§3.2/§6.2/§8.5 固化；v7.1 立项曲线形状检验；C-12 记录 |
| D2 | 七态判别率口径写入 C-12 | **接受** | §13.1 给出 C-12 定稿文本（`decided_count>=10` 且 CP95 下界>=0.5；只描述否则）；PR-10C 落盘 |
| D3 | P2 回放对外呈现 | **公开**（附差异原因 + 免责声明） | §5.5 增公开要求；发行说明必须三件套 |
| D4 | 跨战役证据 | **v7.0 同 WS 代际链**；v7.1 再评估快照；`judge --library` 本版本不做 | §3.5/§8.4/§14 更新；§17.2 保留 v7.1 候选 |
| D5 | 归档回归发行门 | **条件硬门**（有库必须 PASS，无库 SKIPPED 并记录） | §4.1.6 给出 `build-portable` 代码；§12.1/§12.3/§11.3/§15 更新；`--check` 不跑 |

**裁决后的放行口径**：PR-07A 可直接开工；D2/D3 影响的是 PR-07B 的回放验收与 PR-10C 的文档；D1 影响 PR-09/10 的参数与 schema；D4 不阻塞任何 PR；D5 只改 `build-portable` 与发行 DoD。

## 17. Sponsor 裁决与剩余事项

### 17.1 已确认（2026-12-03，Sponsor 书面确认）

| 编号 | 事项 | 裁决 |
|---|---|---|
| D1 | 与蓝图的三处显式偏差 | **接受**：剪枝 0.10、separator 0.80、v7.0 拒收 `non_monotone`（曲线形状检验留 v7.1） |
| D2 | 七态判别率口径 | **写入 C-12**（PR-10C 定稿）：比率仅描述；C-2 豁免须 `decided_count>=10` 且 CP95 下界>=0.5；对比级/假设级分存；空分母 `not_estimable` |
| D3 | P2 回放对外呈现 | **公开**：旧 5/5 → 新 4/1 + 差异原因 + 「演示，不是重判；归档未改写」声明 |
| D4 | 跨战役证据 | **v7.0 限定同 WS 代际链**；v7.1 再评估父战役只读快照；`judge --library` 本版本不做 |
| D5 | 归档回归发行门 | **条件硬门**：完整 `build-portable` 有研究库则必须 PASS，无则 SKIPPED 并记录；`--check` 不跑 |

### 17.2 仍需 Sponsor 决策

1. **σ 与基线先验的准入**：`prior_sd_reference`/`prior_baseline_rate` 是否只接受「试验开始前发表的方法学/同类基线」，是否允许更早同类 RCT 的基线 SD。
2. **严格 MDL/BF 与曲线形状检验**：v7.1 是否立项（需新的统计工具、三关校准与工具卡；涉及 TOOL-0005）。
3. **跨战役只读快照（v7.1 候选）**：父战役 K/CR/IN 复制成带 hash 的只读快照 vs 维持同 WS；若选前者需定义副本的证据等级与 archive 只读约束。
4. **工具缺口**：MDE/DIGR/ECS 是否只作引擎契约（不签证据），或新建 TOOL-0005（需三关校准 + 卡 + registry）。
5. **模型独立性债务**：本方案审查与后续战役的 Skeptic/Reader 路由仍受单模型限制；是否在本轮之外补第二路由（C-10）。
6. **发行说明措辞**：P2 公开段落、偏差声明、归档门 `SKIPPED` 场景的对外口径。

## 18. 执行清单（第一周）

1. PR-07A：init-workspace v2 registry、judge 三谓词、historian 分权（先身份后类型）、schema v3 分支、`campaign-fixture` 抽离。
2. PR-07A：E2E-FULL-V641（board/governance/PF/冻结/v3 篡改/伪造）+ `ARCH_ARCHIVES=1` P1/P2 回归；`test-judge` 增 `cli-expect`。
3. PR-07B：`states.mjs` + kill v6 + 聚合重算 + 边界卡 + `mde.mjs` 最小版 + `studies design lock/promote` + P2 回放 4/1；`full-v70.json`（disabled）。
4. PR-08A：`units.mjs`（修正因子 + 20 黄金用例）+ `hypothesis_spec`（数组写法）+ `compile-contract` + H v4/DM v4 分支 + schema 登记 + V7C-14。
5. 每周五跑 `ARCH_ARCHIVES=1` 全量并记录；**PR-07A 未达标前不进入 PR-08**；`full-v70` 引擎级激活必须单独 PR-10C 并由 Sponsor 批准。
6. **已裁决项不再回头讨论**（§16.5 D1–D5）：0.10/0.80/无 non_monotone、C-12 双闸、P2 回放公开、同 WS 代际链、归档条件硬门；实现中若发现新证据，走「新 PR + Sponsor 复议」，不得在 PR 内静默改口径。

---

## 19. Sponsor 确认记录（2026-12-03）

2026-12-03 Sponsor 对 §16.5 / §17.1 的 D1–D5 与 C-12 全文作出书面确认，无修改；同时补充两条指令：

| 项 | 确认/指令 | 落点 |
|---|---|---|
| D1 | 接受 剪枝 0.10 / 分水岭 0.80 / v7.0 拒收 `non_monotone` | `policies/full-v70.json`、`scripts/power/mde.mjs`、`scripts/decision/states.mjs`、测试 |
| D2 | 接受 C-12 的「`decided_count ≥ 10` 且 CP95 下界 ≥ 0.50」双闸；比率仅描述 | `scripts/decision/states.mjs`、kill v6 闸门、C-12 |
| D3 | 同意 P2 回放公开；批准「旧 5/5 → 新 4/1 + 原因 + 演示非重判」三件套 | C-12、`tests/decision/p2-replay.test.mjs`、发行说明模板 |
| D4 | v7.0 维持同 WS 代际链；跨战役留 v7.1 | `scripts/rules/convergence.mjs`、judge supersedes 闸门 |
| D5 | 接受归档条件硬门（有库必须 PASS；无库 SKIPPED 记录；`--check` 不跑） | `scripts/build-portable.mjs`、`tests/architecture/run.mjs` |
| **C-10 补充** | 实验/战役开始前必须先读取 DSH 当前可用模型清单（`list_subagent_models`），原样呈给 Sponsor 选择并询问；不得凭记忆列候选、不得默认 deepseek | `team/conventions.md` C-10、`AGENTS.md` §二 |
| **Release approval** | 改为「**先跑完一次完整实验，再签**」；在此之前只改代码、不生成批准件 | `scripts/release/approve.mjs` 增加前置门：必须 `--campaign <id>`，且该战役 `judge/report.json=pass` 并有 `writing/*-settlement.json`；批准件记录 `experiment_basis` |

**代码变更证据**：
- `scripts/release/approve.mjs`：无 `--campaign` → usage（exit 2）；战役不存在/未过判/未结算 → 拒绝（exit 1）；通过后批准件绑定 `archive_manifest_sha256` + `experiment_basis`（study/judge/settlement 哈希）。
- `tests/release/approve.test.mjs`：覆盖上述四类拒绝与一类成功，全部通过。
- C-12 标题已补「2026-12-03 Human Sponsor 确认」与范围说明；C-10 已加「开跑前读取 DSH 可用模型清单」。

**当前未做**：正式 release approval 批准件尚未生成（按 Sponsor 指令，等一次完整实验跑完后再签）；`release/approvals/` 目录仍为空/不存在。
