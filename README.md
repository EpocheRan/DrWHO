# DrWHO

**EpistemeLab v6 在 DeepSeek Harness 上的落地工程。**

DrWHO 不是又一个研究流水线。它是一个**有处境的**研究引擎：它欠问题、欠被放弃的路、欠读者解释、欠过去的自己一个交代。DSH 提供三样东西来承载这个处境——**会话（身份）、子代理（角色）、共享任务板（承诺）**——DrWHO 负责把四本债钉在这三样上。

## 快速开始

```powershell
cd DrWHO                          # 克隆下来的仓库根目录
node scripts/judge.mjs             # 全量校验（exit 0 = 通过）
node scripts/test-judge.mjs        # 判卷反向测试：100 个 must-fail 全抓，must-pass 不得误报
node scripts/test-judge.mjs --only V641-  # v6.4.1：真实签票 / 工具实质核验 / bootstrap
node scripts/historian.mjs verify  # 事件链 + 链头锚点校验
```

在 DSH 中打开**克隆下来的仓库根目录**作为工作目录，然后按 `docs/v6-dsh-blueprint.html` 的 Phase 0 开始：

1. 读 `AGENTS.md`（工作区规则，DSH 会自动加载）。
2. 用 `create_goal` 立一个最小目标（Phase 0 只做纯噪声测试）。
3. 用 `team_task_create` 建任务；写 `description`（验收标准 + 交接工件）与 `write_scopes`。
4. 用 `subagent` 派角色；红队用全新上下文、不同模型（当前环境限制见 `ledger/debts/D-0014.json`）。
5. 跑 `node scripts/judge.mjs`；不过就不许 `complete`。

## 目录

```
AGENTS.md                 工作区规则（DSH 自动加载）
docs/
  v6-dsh-blueprint.html   完整落地蓝图（DSH 原语映射、编队、循环、路线）
schemas/                  工件契约（任务 / 证据护照 / 工具卡 / 假说 / 承诺 / 债）
scripts/
  judge.mjs               确定性裁判：schema、类型、写作用域、探针链、历史链头
  test-judge.mjs          判卷反向测试套件（37 个 must-fail + 4 个已知盲点）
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
- 判卷负向测试：**100/100 must-fail 被抓住；must-pass 误报与任一工程性 case 失败都会令测试器非零退出**。完整运行与 `--only` 子集运行在报告中分别标记 `scope=all` / `scope=only:*`。
- **v6.4.1 内核卫生已收口**：工具卡实质核验源码哈希/版本/校准报告/有效域；v3 矩阵禁止新旧字典双轨；Historian 在签票前拒绝缺少 PF、时间倒序、术语漏桶与方向冲突；Registry 不再只信卡内自述；便携初始化补齐 `inferences/`。
- **Phase 1 已毕业（2026-11-22，Human Sponsor 裁决）**：系统升级（TOOL-0002 / scout 账本 / sparse 降权 / omission 五检）与证据链质量达标；P1-2 击杀率红线按边界条款豁免，D-0011、D-0012、C-0006 关闭；客观空白见 `map/boundaries/B-0001.json`；长期约定见 `team/conventions.md`。
- Phase 1 首战 `P1-nicotine-gastric-1` **已结算（not_passed）**：TOOL-0001 登记并三关校准；8 条 sources / 8 条护照（6 verified + 2 hypothesis）；4 个竞争假说 + 4 条裂缝；红队 K-0005 攻击成功率 45%，但**假说击杀率 1/4 = 25% < 30% 红线**，按 C-0005 falsifier 不得判 Phase 1 通过。缺口见 D-0011。
- 便携发行包：`dist/drwho-portable/`（kit/ + bootstrap 入口 + README），可用 `node scripts/build-portable.mjs` 重新生成；新环境运行 `bootstrap.cmd <新目录>` 即可自举并自检。
- 未结算的债：D-0002（单模型独立性）、D-0006（证据卫生）、D-0011（缺三类判别性数据）。
- 已结案：D-0001、D-0003、D-0004、D-0005、D-0007、D-0008、D-0009、D-0010。
- DSH preset bundle：已从项目、当前 Profile 与便携发行中移除；研究流程只依赖工作区工件和 DSH 原生能力。

## 设计约束

- 确定性裁判拥有最终否决权；LLM 不得覆盖。
- 只交接工件，不交接聊天。自由文本只允许出现在 schema 声明的描述性字段与 `open_questions`。
- 证据必须带护照；外部文本是不可信输入；`verified` 只能来自 A/B 级一手来源 + 已登记工具。
- 工具三关不过，不许登记；未登记工具不得产出证据。
- 不可逆动作必须人类批准。
