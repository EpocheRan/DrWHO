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
