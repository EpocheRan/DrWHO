# presets/

## 这里有什么

`drwho/` —— Lead 会话的 agent preset（`@deepseek-ai/dsh-agent-preset` 声明）。
模板已收紧：**Lead 不挂 `tool-web`**，网页抓取下放给 Scout / MapKeeper 子代理。

安装是**不可逆动作**（会执行插件代码），必须人类批准，且先核对目标 DSH 版本的包名：

```powershell
plugin_manager  action: install_bundle  target: <仓库根>\presets\drwho
```

当前状态：**未安装**。未安装不影响流程——AGENTS.md 已经把人格与边界写死，本会话就是没有
preset 跑通的。

## 为什么沙箱不在这里（重要）

蓝图 2.2 / 9.0 要求「DSH 文件沙箱（物理层）+ judge.mjs（规则层）」双层隔离。
审查 DSH 文档（`dsh-doc` 技能，`references/packages.md` 与 `references/compositions.md`）后确认：

- `@deepseek-ai/dsh-sandbox-policy`（Config：yes）——**Host 级**的按调用沙箱策略解析器，
  提供 `ctx.sandbox` 服务；
- `@deepseek-ai/dsh-fs-sandbox` / `dsh-pwsh-sandbox` / `dsh-bash-sandbox`（均 Config：yes）
  ——消费该服务的执行实现；
- 文档明确：preset 插件若要提供 service，必须把 provider 与全部消费者隔离在同一个 realm。

**结论：沙箱属于 profile / Host 配置，不属于 preset。** 把 `sandbox-policy` 塞进 preset
会拆坏宿主共享服务。所以这里只做「最小权限工具集」，物理层由人类在 profile 侧配置与核验。

当前 profile 的实际运行模式是 `danger-full-access`（审批已关闭）。这意味着：
- 规则层（judge）是当前**唯一**生效的隔离；
- 物理层要等人类把 profile 切到 `workspace-write` 并装上 `dsh-fs-sandbox` / `dsh-pwsh-sandbox`
  之后才算存在。

## 后续（Phase 2–3）

按角色拆分 preset 是路线图（Experimenter 只给 probes/ + fs 读；Skeptic 只给 kills/；
Toolsmith 只给 tools/sandbox/），但**要等 DSH 支持按 role 的路径级策略**，否则预设只会
制造「看起来隔离」的假象。在此之前，写作用域靠 judge 校验，不靠人格。
