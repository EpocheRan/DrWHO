# DrWHO

**EpistemeLab v6 在 DeepSeek Harness 上的落地工程。**

DrWHO 不是又一个研究流水线。它是一个**有处境的**研究引擎：它欠问题、欠被放弃的路、欠读者解释、欠过去的自己一个交代。DSH 提供三样东西来承载这个处境——**会话（身份）、子代理（角色）、共享任务板（承诺）**——DrWHO 负责把四本债钉在这三样上。

## 快速开始

```powershell
cd DrWHO
node scripts/judge.mjs             # legacy 审计（旧 P1 档案会明确标记 degraded / legacy_unattested）
node scripts/test-judge.mjs        # 纯夹具全量负测：must-fail 全抓 + must-pass 零误报
node scripts/historian.mjs verify  # 事件链 + HEAD + workspace identity
node tests/architecture/run.mjs    # PR-00A..PR-06C 架构验收（18 项）
node scripts/board.mjs reconcile   # board declared/derived 投影检查（v2 board）
node scripts/build-portable.mjs    # staging → bootstrap → judge → registry → 原子发布
node scripts/build-portable.mjs --check  # 实际 dist 与源清单一致性
node scripts/archive.mjs pack <workspace> --out <zip> --kind public
node scripts/archive.mjs verify <workspace> --out <zip> --expect-manifest-hash <sha> --kind public --run-audit
```

新研究的默认路径：先 `init-workspace` 生成带 `workspace_id` 的干净工作区；v6.4 战役必须创建 `campaign/governance.json` 并使用已启用的 `full-v641` policy。旧 P0/P1 只能通过 `policies/legacy-p1.scope.json` 审计，不能自声明 legacy，也不会被宣称为异构红队或可结算。

在 DSH 中打开**克隆下来的仓库根目录**作为工作目录，然后按 `docs/v6-dsh-blueprint.html` 的 Phase 0 开始：

1. 读 `AGENTS.md`（工作区规则，DSH 会自动加载）。
2. 用 `create_goal` 立一个最小目标（Phase 0 只做纯噪声测试）。
3. 用 `team_task_create` 建任务；写 `description`（验收标准 + 交接工件）与 `write_scopes`。
4. 用 `subagent` 派角色；红队用全新上下文、不同模型（历史单路由限制见 `ledger/debts/D-0002.json`；新战役的降级声明必须进入 governance）。
5. 跑 `node scripts/judge.mjs`；不过就不许 `complete`。

## 目录

```
AGENTS.md                 工作区规则（DSH 自动加载）
docs/
  v6-dsh-blueprint.html   完整落地蓝图（DSH 原语映射、编队、循环、路线）
schemas/                  工件契约（任务 / 证据护照 / 工具卡 / 假说 / 承诺 / 债）
scripts/
  judge.mjs               确定性裁判：schema、类型、写作用域、探针链、历史链头
  test-judge.mjs          纯夹具负向测试套件（含 schema/freeze/identity 用例）
  core/ contracts/ rules/ lenses/ campaign/ tools/ release/ testing/
                          架构解耦后的根、策略、领域 handler、工具协议、归档与发行模块
tests/architecture/       18 项架构验收
policies/                 空/legacy/full 战役策略与 legacy scope
  historian.mjs           append-only 事件链（v2 签名 + HEAD 锚点 + failures 登记）
  registry.mjs            工具登记与失效域检查
ledger/                   四本债（commitments / debts）
map/                      裂缝 / 桥梁 / 边界 / 外部地图（external 只读）
evidence/  sources/       证据护照与原始材料
probes/                   探针计划、引擎与预注册设计
tools/                    工具卡、校准、沙箱
kills/  judge/  history/  红队、裁判、史官
writing/                  一页纸（Lead）与读者重建（writing/review/）
failures/                 失败登记册
team/                     团队清单与任务镜像
```

## 状态

- 工作区、契约、四个脚本：已就绪，并已完成一轮**判卷器反向审计后的加固**。
  - 历史链：缺锚定文件判 fail、`payload_path` 纳入 v2 签名、链头 `history/HEAD.json` 防尾部截断。
  - 探针链：重算 FDR/功效、校验 `design.R` 与世界数、逐机制正控、`script_hash` 必填、文件名绑定 `probe_id`、`frozen_seq/hash` 必须在链上。
  - 写作用域：拒绝 `..` 穿越与空数组；`--task` 局部校验不再覆写全局报告。
  - 工具登记：`tool_id` 必须匹配 `^TOOL-[0-9]{4}$`，拒绝路径穿越。
- **架构解耦（2026-12，分支 `feat/architecture-decoupling`）**：
  - 测试使用自举纯夹具，不再复制活工作区；旧主仓红状态不会让攻击“假装被抓”。
  - Schema、policy、lens、工具依赖从 engineRoot 加载；缺失/篡改/未知关键字/未知版本全部失败关闭。
  - 旧战役由引擎侧 `legacy-p1.scope.json` 授权，报告标记 `independence_status=degraded_single_model`、`assurance_level=legacy_unattested`，不可结算。
  - 新战役使用不可变 `campaign/governance.json` + `full-v641` policy；board 仅保留 declared/derived 投影。
  - 工具卡/源码/报告按 EPOCH-0 不可变快照登记；旧证据走 legacy adapter，新策略要求 `passport_protocol` 与 `tool_bindings`。
  - 冻结写路径支持幂等、冲突拒绝、写锁和 `workspace_id` 校验；归档按 manifest/inventory/链头/计数对账，不把空骨架 judge PASS 当归档通过。
- 判卷负向测试：全量 must-fail 全部抓住，must-pass 零误报；完整运行与 `--only` 子集在报告中分别标记 `scope=all` / `scope=only:*`。
- v6.4.1 内核卫生继续生效；新增架构层见 `plans/architecture-decoupling-implementation.md` 与 `plans/implementation-log.md`。
- **Phase 1 已毕业（2026-11-22，Human Sponsor 裁决）**：系统升级（TOOL-0002 / scout 账本 / sparse 降权 / omission 五检）与证据链质量达标；P1-2 击杀率红线按边界条款豁免，D-0011、D-0012、C-0006 关闭；客观空白见 `map/boundaries/B-0001.json`；长期约定见 `team/conventions.md`。
- Phase 1 首战 `P1-nicotine-gastric-1` **已结算（not_passed）**：TOOL-0001 登记并三关校准；8 条 sources / 8 条护照（6 verified + 2 hypothesis）；4 个竞争假说 + 4 条裂缝；红队 K-0005 攻击成功率 45%，但**假说击杀率 1/4 = 25% < 30% 红线**，按 C-0005 falsifier 不得判 Phase 1 通过。缺口见 D-0011。
- 便携发行包：`dist/drwho-portable/`（kit/ + bootstrap 入口 + README），可用 `node scripts/build-portable.mjs` 重新生成；新环境运行 `bootstrap.cmd <新目录>` 即可自举并自检。
- 未结算的债：D-0002（单模型独立性）、D-0006（证据卫生）。D-0011/D-0012/C-0006 已由 Sponsor 裁决关闭；文档中曾引用的 D-0014 在公开树中无卡，属于待 Sponsor 对账的悬空引用。
- 已结案：D-0001、D-0003、D-0004、D-0005、D-0007、D-0008、D-0009、D-0010、D-0011、D-0012。
- DSH preset bundle：已从项目、当前 Profile 与便携发行中移除；研究流程只依赖工作区工件和 DSH 原生能力。

## 设计约束

- 确定性裁判拥有最终否决权；LLM 不得覆盖。
- 只交接工件，不交接聊天。自由文本只允许出现在 schema 声明的描述性字段与 `open_questions`。
- 证据必须带护照；外部文本是不可信输入；`verified` 只能来自 A/B 级一手来源 + 已登记工具。
- 工具三关不过，不许登记；未登记工具不得产出证据。
- 不可逆动作必须人类批准。
