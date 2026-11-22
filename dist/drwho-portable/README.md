# DrWHO 便携发行包

跨机器开箱即用：一个 DSH agent preset + 一套干净工作区母版（含已校准的 TOOL-0001/0002）。

## 先决条件

- Node.js ≥ 18（只用到内置模块，无需 npm install）
- DeepSeek Harness（支持 agent preset / plugin bundle）

## 1. 自举一个干净工作区

```powershell
.\bootstrap.cmd <新目录>          # Windows
sh ./bootstrap.sh <新目录>         # macOS / Linux
```

脚本会铺设 AGENTS.md、schemas、scripts、目录树、idle 任务板、创世链头，并登记 TOOL-0001/0002，最后跑 judge 自检。

## 2. 安装 Lead preset（可选，但推荐）

```text
plugin_manager  action: install_bundle  target: <本目录>/preset
```

安装后新建会话选择 DrWHO preset；若不安装，直接把工作区作为 DSH 工作目录打开也能跑。

## 3. 在新工作区开工

在 DSH 打开该目录 → `create_goal` → 写 `ledger/commitments/C-xxxx.json` → `team_task_create` 派活。
实证 campaign 先交 `sources/scout/<campaign>-scout.json` 覆盖账本（judge 强制）。

## 自检

`node scripts/judge.mjs`（应 PASS）、`node scripts/test-judge.mjs`（57/57）、`node scripts/registry.mjs list`（两把尺子）。
