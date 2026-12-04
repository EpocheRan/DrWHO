# DrWHO 团队约定（Team Conventions）

本文件由 Lead 维护，记录**人类 Sponsor 的正式裁决**与由此产生的长期约定。约定一旦写入，优先级高于单个 campaign 的临时战术；与 `AGENTS.md` 冲突时以 AGENTS.md 的铁律为准。

## C-1 · 假说设计：首轮必须用互斥对立对（H vs ¬H）

**来源**：Human Sponsor 对 P1-nicotine-gastric-2 的收官裁决（2026-11-22）。

- 新课题**首轮**必须至少包含一对逻辑互斥的假说（H 与 ¬H），或明确写出"若 H 为真则 ¬H 必假"的判决实验。
- 理由：P1-2 的 5 个假说是"各有侧重"而非互斥，证据增加只会同时削弱/支持多个假说，导致**机械套用单轮 ≥30% 击杀率会惩罚优质假说**（假说集含真率高 → 可击杀数天然少）。
- 例外：若课题本身是探索性（无明确对立面），必须在承诺卡中写明"本轮不适用击杀率闸门"，并改用其它准出标准（如证据覆盖、机制区分度）。

## C-2 · 击杀率闸门的解释边界

- ≥30% 击杀率是**判别力检查**，不是"必须杀掉三成假说"的 KPI。
- 当满足以下全部条件时，可由 Human Sponsor 行使边界豁免：① omission 盲搜确认公开一级可重算库穷尽；② 剩余缺口属于客观数据空白（写入 `map/boundaries/`）；③ 假说集含真率高且证据链完整。
- 豁免必须**留痕**：写入本文件 + 对应 campaign 的 final settlement + 历史链事件，不得口头豁免。

## C-3 · 边界卡制度

- 任何"找不到数据"的结论，必须先由 `map/boundaries/B-*.json` 记录：缺口、为什么是客观空白、影响哪个假说、证据引用。
- 未写入边界卡的"缺数据"一律视为**未完成检索**，不得进入结案。

## C-4 · P1 毕业记录

- 2026-11-22：P1-nicotine-gastric-2 经 Human Sponsor 裁决毕业。系统升级（TOOL-0002、scout 账本、sparse 降权、omission 第五检查）与证据链质量达标；D-0011、D-0012、C-0006 关闭；边界卡 B-0001 入账。
- 遗留客观空白见 `map/boundaries/B-0001.json`；后续课题若继续本问题域，必须从该边界卡出发，不得重复已穷尽的检索。

## C-5 · v6.2 升级后的长期约定（Lead 维护）

- **透镜先于战役**：新战役必须在 `team/board.json` 与承诺卡上声明 `domain_id`。未声明 `domain_id` 只用于历史战役的 `legacy_v61` 兼容，不得作为新战役的默认。
- **草稿与结论物理隔离**：`HD-*` 只能出现在 `hypotheses/drafts/<campaign_id>/` 与 `hypotheses/matrices/`；`inferences/`、`kills/`、`writing/` 里出现 `HD-*` 一律判红。想引用，先过判别矩阵并冻结成 `H-*`。
- **未来判断先入账**：任何「某年某指标会怎样」必须在 `ledger/predictions/` 落 `PR-*`（到期日 + 分子分母定义 + 唯一核验源 + 证伪阈值 + 家族编号），到期由 `node scripts/predictions.mjs due` 收账；同 `family_id` 合并算命中率。
- **单模型环境显式降级**：只有一条模型路由时，`board.degraded_single_model=true` + `degraded_single_model_ref` 指向未结债务卡（当前 D-0014），不得静默同模型互审。
- **合龙 ≠ 确证**：裂缝标 `bridged` 只表示「有一个带阈值的机制能同时解释两端并输出可证伪预言」，不表示机制为真；预言的执行状态必须写在结算里。

## C-7 · v6.3 问题发现内环的三条长期约定（Lead 维护）

- **先测绘，再提问**：任何新主题必须先有 `map/spaces/SP-*.json`（3–5 条正交轴），承诺卡 `schema_version: 2` 绑定 `space_ref` 与 `targeted_cells`；所有未攻的 `high_value` 格必须写进 `parked_high_value_cells` 并给出 `defer_reason`。高价值格只准显式挂起，严禁静默蒸发（V63-01）。
- **探路与开牌物理分离**：`sources/recon/` 只准写字段名、样本量、臂标签、术语名与门限元数据；一旦探路者看到逐臂计数，必须在 `failures/` 记账（本轮 P20 就是一次：`F-0053`）。归组字典、零格规则与阴性对照必须在看数之前写死进 `DM-*.operational_grouping_spec`，随冻结票据一起锁字节（V63-03/08）。
- **票据先于开牌，时钟可查**：`node scripts/historian.mjs freeze-campaign <campaign_id>` 是唯一签票入口；票据上链后 C/JP/DM/H 的字节不得再改（`mutated_after_campaign_freeze`），前瞻护照的抓取时间与重算结果 mtime 必须晚于冻结点；存量重析必须明牌 `study_mode: retrospective_reanalysis`、重算脚本晚于冻结、并预注册 ≥2 条同表阴性对照（V63-06/07）。

## C-6 · 版本库卫生：公共仓库与私人工件分家（2026-11-27，Lead）

- 版本库只收「代码 / 契约 / 公共战役工件」。私人产物（P13/P14 职业路径、P15 自我审计、P16 深度人格及其自述源、护照、裂缝、假说、红队、任务卡与二进制报告）一律写进 `.gitignore`，永不入库；本机草稿（`/tmp/`）、工具缓存与 judge 生成物同样不入库。
- 已核对 `git ls-files`：当前没有任何私人产物处于已跟踪状态，因此不需要 `git rm --cached`。
- **已知代价（必须记住）**：`history/events.jsonl` 的 seq 28–35 锚定的是私人工件（`C-0018`/`C-0019`、`writing/P15-0000-freeze.json`、`kills/K-0014`/`K-0015`/`K-0016`、`writing/P16-0008-settlement.json`、`writing/P16-0009-correction.json`）。这些文件不在版本库里，所以在任何「只含公共工件」的克隆上跑 `node scripts/historian.mjs verify` 会在这几条上报 `anchored payload is missing`。那不是篡改，是隐私换来的已知代价。
- 因此：公共仓库的验收口径是 `judge.mjs` + `test-judge.mjs`；`historian verify` 只能在原始机器上（私人工件齐全时）作为完整验收。发布公共版前如果要让 verify 在克隆上也过，只能由人类裁决（例如发布 dist 快照、或另建不含私人事件的仓库），**不得**在现有链上删事件或重签。


## C-8 · v6.4 契约自洽与全模态挖潜（Lead 维护）

- **裸符号是禁语**：v6.4 矩阵不再接受 `+/-` 作为最终契约，必须声明 `dataset_id / exposed_arm / comparator_arm` 与 `expected_order`；假说卡与矩阵逐格镜像，任何不一致在冻结前由 PF 盲审或 `freeze-campaign` 直接拒收（CR-0039 的类型错误不得再靠 Reader 事后发现）。
- **术语字典按数据集分桶**：每个数据集的全部口咽/上消化道 AE 术语必须在 `datasets_grouping` 里「归组 / 作为阴性对照 / 书面排除」三选一；漏一个即 `unaccounted_recon_endpoint_term`。矩阵 `exists_now` 数据集集合必须等于承诺卡 `targeted_datasets`，禁止临时拉试验凑行。
- **审图先于浇筑**：v6.4 战役必须先由独立 PreFreezeAuditor 出 `PF-<campaign>.json`（四项 checks 全 pass + C/DM/H/recon 哈希一致），Historian 才允许签票；票据同时绑定 PF 与 recon，recon mtime 必须早于矩阵。
- **全模态即义务**：`recon` v2 必须记录 AE 术语、outcomeMeasures 表头、participantFlow 表头；Experimenter 必须把同一 `src-*.json` 的主疗效/退组模块一并提取，红队 v5 必检 `intra_source_completeness`，且 `recomputed` 摘要由 judge 回读机器结果，手抄布尔反写直接判红。
- **工具准入**：连续型/曲线统计只准用已三关校准并登记的 `TOOL-0004`；AUC 是由组均值曲线算出的点估计，不得伪造个体级 CI。

## C-9 · v6.4.1 内核卫生与六项底座（Lead 维护）

- **字典单轨**：`schema_version >= 3` 的矩阵只写 `datasets_grouping`。旧的 `operational_grouping_spec` 仅保留为已冻结 P22 的兼容副本，且两套字典必须逐项等价；新矩阵带旧字典即 `dual_grouping_dictionary`。v3 推导的 `grouping_terms_used` 不得引用 `excluded_with_reason` 中的术语。
- **签票器自己复核**：`freeze-campaign` 不再只计算哈希，还必须在落盘前拒绝缺 PF、recon 晚于 DM/H、数据集越出承诺、术语漏桶与 H↔DM 方向冲突。
- **反测自身可信**：`test-judge.mjs` 只在完整基线绿、must-fail 全抓、must-pass 无误报、fixture/工程性 case 全过时 exit 0；报告必须写明 `scope=all` 或 `scope=only:*`，子集运行不得冒充全量。
- **工具准入实质化**：工具卡必须绑定源码字节哈希、源码导出版本、真实校准报告及哈希；Judge 交叉校验重算结果模态和 `allowed_result_modes`，纯提取器不得单独签 verified。
- **自举可继续**：`init-workspace` 必须预建 `inferences/` 并把写作用域赋给 Experimenter；bootstrap 反测必须实际初始化并跑 Judge，而不是只检查目录存在。

## C-13 · v8 置信度光谱与 Clerk 分权（2026-12-04，Lead 按实施方案 v1.4 落库）

> 依据：`plans/v8-machine-philosopher-implementation.md`（v1.4 定稿，含 §0.0.0 R1–R4 收口）与 `plans/v8-machine-philosopher-blueprint.html`；Human Sponsor 已签批实施方案 §11 全部决策与 C-10 授权（2026-12-04）。

- **证据必须挂能级**：任何证据/推断必须挂 `L3/L2/L1/L0`；L3 才可 `verified`，L2 只能 `directional_signal` / `post_freeze_exploratory`，L1/L0 只能 `hypothesis`。L3 需要一手 A/B、本地重算哈希、`notebook/` 源注锚点，以及 `power_at_target >= 0.80` 或承诺卡里预先声明的 holdout；holdout 数据的抓取不得早于 H 生成时间。
- **合成上限 L2**：血统从 `dataset_id/nct_id` 派生，同 dataset 的多个切片只算一条；每条血统只取 `max(logBF)`，绝不累加；`independent_lineages >= 2` 才可 `triangulated`；`max_composite_tier = L2`，先验封顶 L2≤0.50 / L1≤0.25 / L0≤0.10。
- **书记处只管形式**：`notebook/` 是科学私域；`Philosopher / Explorer / Gadfly / Reader / BridgeWeaver` 只写 Markdown 与探针脚本；`Clerk` 是 JSON 的唯一格式化者，但不得改数值/阈值/方向/层级；歧义写 `notebook/clerk/QUEUE.md` 并标 `NEEDS_PHILOSOPHER_DECISION`。
- **双回执**：锁前 `PREFREEZE-RECEIPT.{md,ack}` 入冻结票据、锁后只读；锁后结案前 `FINAL-RECEIPT.{md,ack}` 入 `clerk_manifest.final_*`，**不进票据**——因此锁后追加 `CL/IN/K` 不触发 `mutated_after_campaign_freeze`。`pack-workspace --finalize-pre|--finalize-final` 是唯一写这些哈希的入口。
- **两种 discovery_mode**：`locked_decision` 必须真实冻结，锁后可追加 L2 拼图但不得进 `confirmed`；`exploratory_open` 不冻结、不结算、`confirmed=[]`，用 `historian.mjs open-exploration` 把锁前回执锚上链（`exploration-opened`），`IN.freeze_seq` 指向该事件。
- **惊奇是五类触发器**（残差 / 组内-组间背离 / 同表劈叉 / 跨血统冲突 / 牛虻漏挖），不做 Bonferroni 门；最多 2 轮，每轮 ≤8 个新对比且必须有新 `source_id`/`contrast_id`；没有新证据就关闭并落 `B-*`/`PR-*`。
- **形态不设封顶**：`u_shaped / threshold_saturation / biphasic_time_course` 必须在 `falsifier_specs[].shape_rule` 预注册曲线族、窗口、切点、工具与 `delta1`；无逐点 SE 或切点在窗口外 → `inconclusive_shape_untested`（不得 refuted），L2 形态不得单独把假说判为 refuted。工具不硬认 `TOOL-0005`：连续曲线用 TOOL-0005，离散分层可用 TOOL-0001/TOOL-0004 的两段对比。
- **跨界桥梁**：`FP-* → BR-*` 仍要求 ≥3 同构、≥2 反同构与 `imported_prediction`（schema 必填）；v8 不再要求每条反同构都绑 `PR-*`，避免 BR 归零。
- **新增 JSON 只有两张**：`clerk_manifest.json` 与 `writing/<campaign>-discovery.json`；张力池是 `notebook/TENSIONS.md`，惊奇轮次只在发现报告里。严禁重新引入 `BRIEF/access-log/lineages/surprise/tension-pool` JSON。
- **v7/历史不变**：`policies/full-v70.json`、`policies/full-v641.json` 的既有字节哈希不得改动；154 条 v7 负测、v7 代码路径与归档基线全部保留。v8 的 `C-2 击杀率` 只作描述性统计，不再作为晋级门。
- **模型选择**：每次实验前按 C-10 重新读取 DSH 模型清单并询问 Sponsor；建造者（Philosopher/Explorer/BridgeWeaver）用高推理模型，批评者（Gadfly/Reader）用异构 fresh 路由，Clerk 用低成本模型。

## C-10 · 研究/战役开工前的人工模型选择（2026-12-02，Human Sponsor 裁决）

- **触发**：任何新研究或 full 战役，在写承诺卡/创建 campaign governance 之前，Lead 必须停一次并向 Sponsor 提问，不得替选、不得默认。问题模板按**实测清单**生成，不得预设候选：
  「本轮独立模型（Skeptic / Reader / PreFreezeAuditor / BridgeScout）用哪条路由？
   <把 `list_subagent_models`（必要时按 provider 查询）返回的实际 provider/model 原样列出>
   建造者/Lead 路由：<由 Sponsor 指定，可与本轮独立角色不同>」
- **开跑前读取 DSH 可用模型清单（2026-12-03 Sponsor 补充）**：提上述问题之前，Lead 必须先调用 DSH 的模型发现能力（`list_subagent_models`；需要细分时再按 provider 查询）读取**当前实际可用/已授权的路由**，把完整清单原样呈给 Sponsor 选择。不得凭记忆列举候选、不得默认某条路由、不得以「用户没回答」代替选择；若清单为空或只有一条路由，必须如实报告并按降级程序处理。
- **不得固化选型（2026-12-03 Sponsor 补充）**：模型选型只能写入**本战役的数据工件**（`team/manifest.json.model_routing`、任务卡 `model_route`、`writing/` 的 selection record）；**不得**写进 `scripts/`、`policies/`、`domains/`、`tests/` 等引擎代码或任何全局默认配置。迁移到新环境后必须重新读取清单、重新询问 Sponsor，不得沿用旧选型。
- **留痕**：Sponsor 的选择写入该战役 `team/manifest.json` 的 `model_routing`、承诺卡/任务卡 `model_route`，并在 `writing/` 留一条 selection record。没有记录不得开 full 战役。
- **执行通道**（按本机 DSH 现状）：
  1. 若 `subagent` 显式 `provider/model` 被接受，直接传 Sponsor 选定的路由；
  2. 若显式路由被拒（本机 DSH 未开会话级子代理模型授权时的现状），用 `subagent_model_admin defaults_set` 把默认路由切到 Sponsor 选定的路由，派完独立角色再切回**本轮会话的默认路由**（以实际清单为准，不得写死某个 model id）；一批只派一个角色，禁止混批；
  3. 每次切换后用 `subagent_model_admin children_list` 或 Settings → Subagent models 的实时列表核对实际路由；任务卡必须与实跑一致，不一致按失败任务重派。
- **禁止**：Lead 自选；把「用户没回答」当默认 deepseek；静默同模型互审；战役期间在其它会话派子代理（默认路由是全局的，会被同一份设置带走）。
- **降级**：Sponsor 明确选择「没有第二模型/不开」时，本轮不得声称异构独立性；按旧降级程序（未结债务卡 + Sponsor attestation + 引擎降级白名单）处理，否则不开 full 战役。
- **升格**：若后续 DSH 设置页提供「允许 Agent 为子智能体选择模型」，优先用它打开会话级授权，显式路由优先；本约定的「人工选择」仍是前置闸门。

## C-11 · 研究库与引擎分家（2026-12-02，Phase 1–3 落地）

- **唯一研究库**：所有研究资产放在引擎根的相对路径 `../DrWho-studies/`；`campaigns/` 放受 judge/historian 约束的正式战役，`explorations/` 放明确非预注册的直接研究，`archives/` 只读，`shared-data/` 只存可共享的外部数据。引擎根不再新建 `research/` 或 `DrWho-runs/`。
- **自包含战役**：正式战役继续使用自包含工作区（`release/manifest.json` 全量复制 + `--with-core-tools`），不启用 thin workspace；引擎升级不得悄悄替换战役内的 frozen 工具/校准快照。
- **跨根校验**：`studies.mjs verify` 只从引擎根调用 `judge.mjs` / `historian.mjs --root <ws>`；Schema/policies/domains 只从 engineRoot 读取，工作区同名文件不得覆盖。
- **归档诚实**：`studies.mjs archive` 只保证 inventory 与链验证可追溯，**不要求 judge PASS**；允许红链原样封存并记录 `judge_status`。任何归档都不得修改、重签或删除已锚定 payload。
- **不入库**：`../DrWho-studies` 不进入本仓库 Git；迁移到该目录前先做 archive manifest 与链校验，迁移后不得把旧 `research/` 或 `DrWho-runs/` 作为活入口。


## C-12 · v7 判别率与单源契约（2026-12-02 起草；2026-12-03 Human Sponsor 确认）

> Sponsor 确认：Human Sponsor（2026-12-03），确认范围 D1–D5 与本节全文。变更须按「新裁决 → 同步 conventions / policy / 代码 / 测试」处理，不得在 PR 内静默改口径。

- **七态与双比率**：`verdict` 不再只有 kill/survive。对比级与假设级分别报告 `EffectiveDiscriminativeRate = |refuted|/|decided|`、`InformationYield = |decided|/|tested|`；两比率只作描述性指标，必须带 `decided_count`、Clopper-Pearson 95% 区间与 `not_estimable`（空分母禁止写 0/100%）。
- **C-2 豁免双闸**：只有 `decided_count >= 10` 且 CP95 下界 `>= 0.50` 时，判别率才可用于 C-2 的击杀率豁免；3/3、4/4 一律不达标。欠功效 `inconclusive_underpowered` 从分子/分母剔除，并写入 `map/boundaries/B-*.json`（`boundary_class: sample_size_wall`）。
- **回放不是重判**：对历史战役的新语义复算只能作为演示；归档字节、K 卡与 settlement 不得改写。P2 回放对外呈现「旧 5/5 → 新 4/1」时必须同时给出差异原因与免责声明。
- **单源契约**：H 的 `matrix_predictions` 与 DM 的 `cell_orders` 只能由 `compile-contract` 从同一 spec 推导；手改即 `compiled_artifact_drift`。单位/估计量在编译期检查。
- **两级火箭**：Exploration 只产 `exploratory_finding`，不得 verified/冻结/结算；`studies promote` 必须有 hold-out 与 `power_at_target >= 0.80`，已暴露结局的数据只能进 `prior_basis`。
- **v7 参数**：`prune_below_power=0.10`、`separator_min_weight=0.80`、v7.0 不支持 `non_monotone`（曲线形状检验留 v7.1）。
