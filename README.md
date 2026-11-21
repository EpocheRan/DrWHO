# DrWHO

**EpistemeLab v6 在 DeepSeek Harness 上的落地工程。**

DrWHO 不是又一个研究流水线。它是一个**有处境的**研究引擎：它欠问题、欠被放弃的路、欠读者解释、欠过去的自己一个交代。DSH 提供三样东西来承载这个处境——**会话（身份）、子代理（角色）、共享任务板（承诺）**——DrWHO 负责把四本债钉在这三样上。

## 快速开始

```powershell
cd DrWHO                     # 克隆下来的仓库根目录
node scripts/judge.mjs        # 全量校验（初始为空即通过）
node scripts/historian.mjs verify
```

在 DSH 中打开**克隆下来的仓库根目录**作为工作目录，然后按 `docs/v6-dsh-blueprint.html` 的 Phase 0 开始：

1. 读 `AGENTS.md`（工作区规则，DSH 会自动加载）。
2. 用 `create_goal` 立一个最小目标（Phase 0 只做纯噪声测试）。
3. 用 `team_task_create` 建 3 个任务（生成噪声世界 / 跑引擎 / 判卷）。
4. 用 `subagent` 派 3 个角色；红队用不同模型。
5. 跑 `node scripts/judge.mjs`；不过就不许 `complete`。

## 目录

```
AGENTS.md                 工作区规则（DSH 自动加载）
docs/
  v6-dsh-blueprint.html   完整落地蓝图（DSH 原语映射、编队、循环、路线）
schemas/                  工件契约（任务卡 / 证据护照 / 工具卡 / 假说）
scripts/
  judge.mjs               确定性裁判：schema、类型、写作用域、哈希链
  historian.mjs           append-only 事件链
  registry.mjs            工具登记与失效域检查
presets/drwho/            自定义 DSH agent preset（待安装，未改动 profile）
ledger/                   四本债
map/                      裂缝 / 桥梁 / 边界 / 外部地图
evidence/  sources/       证据护照与原始材料
tools/                    工具卡、校准、沙箱
kills/  judge/  history/  红队、裁判、史官
team/                     团队清单与任务镜像
```

## 状态

- 工作区、契约、裁判脚本、史官脚本、工具登记脚本：已就绪。
- DSH preset `drwho`：模板已写好，**未安装**。确认后用 `plugin_manager` `install_bundle` 安装 `<仓库根>\presets\drwho`。
- 研究数据与工具：尚未接入；Phase 0 先用合成世界。

## 设计约束

- 确定性裁判拥有最终否决权；LLM 不得覆盖。
- 只交接工件，不交接聊天。
- 证据必须带护照；外部文本是不可信输入。
- 工具三关不过，不许登记；未登记工具不得产出证据。
- 不可逆动作必须人类批准。
