# DrWHO（纯引擎仓）

**EpistemeLab v7.0.0 在 DeepSeek Harness 上的确定性研究引擎（单源契约编译器 + 抗噪梯度收敛）。**

本仓库仅包含**纯引擎代码、工件契约、领域透镜、战役策略、核心工具及测试套件**，不再存放任何具体研究数据或历史战役运行状态。所有研究资产统一收口在仓库外的独立研究库（默认相对路径 `../DrWho-studies/`），引擎本身对该目录**零依赖**，克隆到任意新环境均可独立完成全套自检、校准与便携构建。

## 快速开始（纯引擎仓）

```powershell
cd DrWho

# 1. 引擎自检与验收（纯夹具在系统临时目录运行，零外部依赖）
node scripts/test-judge.mjs                  # 全量判卷负向测试：must-fail 全抓 + must-pass 零误报
node tests/architecture/run.mjs              # 架构不变量与纯引擎边界验收
node tests/studies/run.mjs                   # 研究库编排集成测试
node scripts/registry.mjs list               # 查看已登记核心工具（TOOL-0001..0004）
node scripts/tools/replay-calibration.mjs TOOL-0001

# 2. 便携发行包构建与校验（输出至本地 gitignored 的 dist/）
node scripts/build-portable.mjs
node scripts/build-portable.mjs --check

# 3. 研究库管理（默认指向 ../DrWho-studies，新环境首次 init 自动创建）
node scripts/studies.mjs list
node scripts/studies.mjs dashboard
node scripts/studies.mjs init <id> --kind campaign|exploration [--from <prev-id>] [--title "<标题>"]
node scripts/studies.mjs verify <id>         # 跨 --root 调用引擎 judge + historian
node scripts/studies.mjs archive <id> [--reason "<原因>"]

# 4. 对任意外部工作区直接运行底层脚本（纯引擎根下必须显式传 --root）
node scripts/judge.mjs --root <workspace> [--report <out.json>]
node scripts/historian.mjs verify --root <workspace>
```

## 引擎目录结构

```text
AGENTS.md                 工作区与战役铁律（初始化新战役时自动复制到工作区）
schemas/                  工件 JSON Schema 契约与 schemas/manifest.json（失败关闭）
domains/                  声明式领域透镜（clinical_rct / macro_accounting / mechanistic_system / idiographic_case）
policies/                 战役策略（empty / legacy-p1 / full-v62..641）与引擎侧 legacy scope / allowlist
scripts/
  judge.mjs               确定性裁判：schema、类型、写作用域、探针链、冻结票据、历史链头
  historian.mjs           append-only 哈希事件链（v2 签名 + HEAD 锚点 + campaign-freeze）
  registry.mjs            工具实质核验与登记
  predictions.mjs         跨战役到期预言巡检器
  studies.mjs             研究库统一入口（init / list / verify / archive / dashboard）
  init-workspace.mjs      自包含研究工作区自举器
  build-portable.mjs      便携发行包原子构建器（staging -> bootstrap -> judge -> dist/）
  archive.mjs             确定性工作区归档打包与清单对账校验
  test-judge.mjs          100+ 用例纯夹具判卷负向测试套件
  core/ contracts/ rules/ lenses/ campaign/ tools/ release/ testing/
tools/
  cards/                  核心工具卡（TOOL-0001..0004）
  sandbox/                工具源码与离线自检夹具（不含任何研究抓取缓存）
  calibration/            三关校准脚本、报告与语义重放契约
  adapters/               显式 legacy 结果信封适配器
  registry.json           v2 工具登记册快照
release/manifest.json     单一引擎发行文件清单与字节哈希
audit/                    历史基线受保护清单（protected-files.v1.json，供 ARCH-T03 校验）
tests/                    架构验收、独立 oracle 与研究库集成测试
team/conventions.md       跨轮次工程与模型独立性约定（C-1..C-11）
docs/                     v6 DSH 落地蓝图说明
plans/                    架构解耦方案与实施日志
```

## 研究库分层（`../DrWho-studies/`，不入引擎 Git）

```text
../DrWho-studies/
├── catalog.json          自动扫描生成的总索引
├── dashboard.html        一键生成的人类可读总览页（报告直达 / 未结债务 / 到期预言）
├── campaigns/            正式 DrWHO 战役（自包含工作区，受 judge + historian 严格约束）
├── explorations/         直接探索研究（明确标 preregistered: false，不冒充预注册战役）
├── archives/             只读历史封存区（含 P0-P1-legacy 与 P2-sleep-cardiac-1 等历史档案）
└── shared-data/          可复用外部原始数据（禁止软链直入正式战役冻结契约）
```

## 核心约束

- **确定性裁判拥有最终否决权**：任何 Agent（含 Lead）不得覆盖 `judge.mjs` 的退出码。
- **engineRoot 与 workspaceRoot 严格分离**：纯引擎根不承载 `history/`、`evidence/`、`sources/` 等运行目录；裸跑工作区命令会直接拒绝（`pure_engine_root`），防止误污染引擎源码树。
- **异构独立性与诚实归档**：正式战役开工前须按 `team/conventions.md` C-10 由 Sponsor 选定独立模型；历史 legacy 战役仅通过引擎侧 `policies/legacy-p1.scope.json` 只读审计并明确标记 `legacy_unattested`；归档允许保留红灯状态，严禁重签历史链凑绿。
- **不可逆动作必须人类批准**。
