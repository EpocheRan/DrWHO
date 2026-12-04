# DrWHO v8「机器哲人」代码级实施方案 v1.4

> 状态：**v1.4（v1.3 的 4 处施工接缝已收口；代码尚未实施）**  
> 基线：`main@49c14bd`（v7.0.1：154/154 neg-test、25/25 architecture、P3 v2 已结算）  
> 依据：`plans/v8-machine-philosopher-blueprint.html`  
> 目标：EpistemeLab **v8.0.0**（新增 `philosopher-v8` policy；`full-v70`/`full-v641` 完全保留）  
> 一句话：**科学作者只写自然语言与计算脚本；Clerk 子代理负责组装全部契约 JSON；确定性脚本只做回执校验；Judge 只守原数、层级与历史链。**

### 0.0.0 v1.4 最后收口（优先于下文 v1.3）

| 级别 | v1.3 的问题 | v1.4 修正 |
|---|---|---|
| **R1** | 锁前 `RECEIPT.md` 已被冻结票据钉死；`T-Clerk-04` 若把开牌后的 CL/IN/K/REPORT 转录进同一份 `RECEIPT.md`，必触发 `mutated_after_campaign_freeze` | 拆成 **`PREFREEZE-RECEIPT.{md,ack}`**（入冻结票据、锁后不动）与 **`FINAL-RECEIPT.{md,ack}`**（结案前核对锁后转录，入 `clerk_manifest.final_*`，不入冻结票据） |
| **R2** | `historian.mjs:475` 的 `schema_version>=4` 块同时包着 MCID 校验、Maximin 硬退、锁前 DIGR；若用 `!isV8Policy` 跳过整块，会漏掉 MCID/DIGR 前置检 | **保留整块进入**；只把 [historian.mjs:517–532](<scripts/historian.mjs#L517-L532>) 的 Maximin `exit(2)` 包在 `if (!maximinParams.advisory)`；MCID/DIGR 照旧执行；`jump-digr.mjs` 对 v8 传入 `allow_parked_weak_signal` |
| **R3** | `DM v4` 的 v8 可选字段若由 Clerk 在 `compile-contract` 后手塞，会撞 `judge.mjs:2810-2814` 的整张 DM 字节比对；`IN v3` 的 `derivation_hash` 仍按 v2 公式 | 所有 `matrix_mode/advisory_maximin/regimes[].advisory_power/tier` 必须由 `compileContract()` 生成；`judge` 对 `infVersion===2` 与 `>=3` 分支，v3 把 `contrasts/exploratory_contrasts/residuals/triangulation` 全部纳入 hash |
| **R4** | `§4.8` 还残留 v1.2 的 13 列 `# JUMPS` 宽表，以及“`compileContract` 算 eigr”的旧话（与松散手稿矛盾，eigr 实际由 `jump-digr.mjs` 计算） | 删除旧宽表；`# JUMPS` 保持自然语言；`DIV-*.json` 由 Clerk 生成；`eigr/expected_jump_score` 由 `jump-digr.mjs` 计算，`compile-contract` 不碰 |

### 0.0.1 不可动摇的底线

- 原数保真（`sources`/工具见证）；
- 反虚标（L3 才可 `verified`）；
- 历史归档只读；
- v7 代码路径不变；
- **科学作者不写 JSON**（Philosopher/Explorer/Gadfly/Reader 只写 Markdown/探针；Clerk 子代理写 JSON）。

### 0.1 六个不变量

| 编号 | 不变量 | 代码守护 |
|---|---|---|
| INV-V8-01 | 原数保真：外部数据/引文必须能从 `sources/` 回读；数字必须来自工具输出 | evidence `text_span`+`locator`+`source_id`；`clerk_manifest.numeric_anchors`；`judge` 复算 |
| INV-V8-02 | 反虚标：任何证据/推断必须挂 `L3/L2/L1/L0`；L3 才可 `verified` | `confidence-spectrum.mjs`；evidence v4；`assertTierStatus` |
| INV-V8-03 | 弱信号不拒收：欠功效、观察性、组内轨迹、跨界类比、非单调可入账，但默认最高 L2/L1/L0 | 删除 `power<0.80` 硬拒签；`maximin` advisory；L2 `directional_signal`、`post_freeze_exploratory` |
| INV-V8-04 | Clerk 零语义裁量：只做 Markdown→JSON 映射、格式、哈希；不改数值/阈值/方向/层级 | `clerk_manifest` + `PREFREEZE/FINAL-RECEIPT.ack` + `judge` 的 manuscript→artifact 投影 |
| INV-V8-05 | v7/历史归档完全兼容：`full-v70`/`full-v641` 代码路径、历史链字节不变 | policy 分派；154 neg-test；archive 基线回归 |
| INV-V8-06 | DSH 宿主优先：任务板/子代理/工作区身份是唯一底座，不引入外部数据库/RAG | `team/tasks`、`subagent`、`notebook/` |

### 0.2 三层架构

```text
Philosopher / Explorer：notebook/NOTES.md、notebook/observations/*.md、notebook/REPORT.md、probes/*.py
        │  （零 JSON、零 Schema；只写科学语言与计算）
        ▼
Clerk 子代理：读 Markdown + sources/recon + sources/src-*，组装全部契约 JSON
        │  SP/JP/C/spec/H/DM/power-mask/CL/IN/K/DIV
        ▼
pack-workspace.mjs（确定性）：生成/校验 notebook/clerk/PREFREEZE-RECEIPT.md 与 FINAL-RECEIPT.md，校对哈希与回执
        ▼
Philosopher 签 PREFREEZE-RECEIPT.ack / FINAL-RECEIPT.ack（只确认“我被如实转录”，不是确认结论为真）
        ▼
Judge：只校验原数、置信度层级、Clerk 投影、报告三层；不指导科学
```

Clerk 是**子代理**，不是纯正则脚本；`pack-workspace.mjs` 只做确定性回执/哈希，不负责理解科学内容。

### 0.3 蓝图覆盖

| 蓝图 | 本方案 |
|---|---|
| §00 病灶（合规税、门禁异化、线性结案） | §0/§1/§9 |
| §01 五大哲学器官 | §3（Clerk 减负）、§4.3（shape）、§4.7（J1–J4）、§5.1（surprise）、§5.2（tension）、§5.4（SP 演化） |
| §02 四阶光谱、弱信号合流、反虚标 | §4.1–§4.6 |
| §03 哲人院 × 书记处 | §3 |
| §04 四幕螺旋、双轨、三层报告 | §5 |
| §05 六大注意事项 | §9 |
| §06 Phase A/B/C | §8 |

---

## 1. 基线审计：v7 中要改的硬点

| 位置 | v7 行为 | v8 处理 |
|---|---|---|
| `compile-contract.mjs:142-158` | `power<0.10` 剪枝、`<0.80` marginal；`non_monotone` 拒绝 | v8 policy 下只写 advisory；`non_monotone` 允许；v7 默认不变 |
| `historian.mjs:513-535` | maximin 三项/SE 缺失直接 `exit(2)` | v8 写 `advisory_maximin`；不因低功率/正交不足拒签 |
| `judge.mjs:490-505` | `verified` 限 primary A/B + recompute；无 tier | v8 evidence v4 加 tier；L2 用 `directional_signal` |
| `decision/states.mjs:52` | 直接拒绝 `non_monotone` | v8 走 `classifyShapeContrast`；v7 仍拒绝 |
| `studies.mjs:476-479` | promote 要求 `power>=0.80` | `locked_decision` 仍要求 holdout+power；`exploratory_open` 不 promote，直接 campaign 内探索 |
| `judge.mjs:2515-2539` | 高价值格未挂起判红 | 保留防蒸发；`open_tension` 可跨轮挂起 |
| `judge.mjs:2836-2910` | JP pruned/selected 强约束 | v8 低功效候选 `parked_weak_signal`，不消失 |

---

## 1.1 v1.4 必须补的现行代码硬编码（P0-3）

以下是 `v1.2` 漏掉的真实接缝，实施时逐条进 PR：

| # | 位置 | 现行行为 | v8 要求 |
|---|---|---|---|
| 1 | `judge.mjs:2407-2408` | `builders=['Abducer','Experimenter']`、`critics=['Skeptic','Reader']` | v8 的 builders 加 `Philosopher/Explorer/BridgeWeaver`，critics 加 `Gadfly`；`Clerk` 不参与异构比较；否则新角色互审完全轮空 |
| 2 | `judge.mjs:2550-2558` | 所有 `commitment.schema_version===2` 无 freeze ticket 即红 | `isV8 && discovery_mode==='exploratory_open'` 跳过 ticket，但必须有 `exploration-opened` 链上事件 |
| 3 | `judge.mjs:2263-2268` | `inference.schema_version>=2` 强制 `freeze_seq===campaign-freeze.seq` | v8 open 允许 `freeze_seq` 指向 `exploration-opened` 事件；locked 仍指向 `campaign-freeze` |
| 4 | `judge.mjs:2270-2280` | IN 每个 contrast 都必须在 power-mask 中有 `theta_target` | `IN.contrasts`（锁定主矩阵）走严格核对；`IN.exploratory_contrasts`（锁后 L2）只做层级/来源核对，不要求 power-mask 对齐 |
| 5 | `compile-contract.mjs:135-136`、`historian.mjs:492-493` | `params.mde` 存在才校验 MCID basis | `philosopher-v8.json` **保留 `params.mde`**（`require_target_effect_basis:true`、`max_target_sd_multiple:2.0`），否则 P3 手拍 MCID 漏洞重开 |
| 6 | `judge.mjs:2613` | `ticket.freeze_policy==='v7.0'` 才校验 `policy_sha256` | 改为 `['v7.0','v8.0'].includes(...)`；`historian` v8 写 `freeze_policy:'v8.0'` |
| 7 | `judge.mjs:2233` | `readerGate = campaign_policy==='full-v70'` | 改为 `['full-v70','philosopher-v8'].includes(...)`，且 v8 仅 `locked_decision` 生效 |
| 8 | `judge.mjs:2837-2871` | JP v2 要求外部 `divergence_ref` 指向含 `draft_ids/questions` 的 JSON | v8 继续让 Clerk 生成既有 `ledger/jumps/DIV-<camp>.json`（不是新 schema、不是 manifest 内嵌），复用现有校验；`judge` 仅对 v8 放宽 `pruned_underpowered_wall` 枚举 |

---

## 2. Policy 与版本矩阵

### 2.1 `policies/philosopher-v8.json`

```json
{
  "schema": "drwho.campaign_policy.v1",
  "policy_id": "philosopher-v8",
  "version": "8.0.0",
  "enabled": true,
  "description": "Machine philosopher: tiered uncertainty, advisory power/maximin, open exploration + locked decision, Clerk-generated contracts.",
  "independence_required": true,
  "allow_settlement": true,
  "legacy": false,
  "assurance_level": "local_sequence_only",
  "accepted_versions": {
    "evidence_passport": [4],
    "hypothesis": [4],
    "kill": [6, 7],
    "commitment": [2],
    "discrimination_matrix": [4],
    "recon_snapshot": [3],
    "construction_space": [2],
    "jump_portfolio": [2],
    "inference": [3]
  },
  "gates": [
    "core.integrity", "campaign.structure", "campaign.independence",
    "campaign.temporal", "campaign.explicit-order", "campaign.full-modal",
    "campaign.tool-admission", "campaign.confidence-spectrum",
    "campaign.composite-evidence", "campaign.discovery-report",
    "campaign.clerk-provenance", "campaign.surprise-loop"
  ],
  "params": {
    "confidence": {
      "tiers": ["L3", "L2", "L1", "L0"],
      "verified_tier": "L3",
      "directional_status": "directional_signal",
      "post_freeze_status": "post_freeze_exploratory",
      "prior_cap": {"L1": 0.25, "L2_composite": 0.50, "L0": 0.10},
      "max_composite_tier": "L2",
      "same_lineage_discount": 0.25
    },
    "mde": {
      "alpha": 0.05,
      "power": 0.80,
      "prune_below_power": 0.10,
      "min_decided_cells": 10,
      "max_compute": 3.0,
      "require_target_effect_basis": true,
      "max_target_sd_multiple": 2.0
    },
    "power": {"advisory": true, "prune_below_power": 0.10, "power_ok": 0.80},
    "maximin": {
      "advisory": true,
      "min_pair_distance": 0.70,
      "separator_min_weight": 0.80,
      "separator_min_delta": 0.70
    },
    "discovery": {
      "modes": ["exploratory_open", "locked_decision"],
      "locked_requires_freeze": true,
      "allow_post_freeze_l2": true,
      "max_surprise_rounds": 2,
      "surprise_triggers": ["residual_z", "within_between_divergence", "same_table_divergence", "cross_lineage_conflict", "gadfly_unmined"],
      "surprise_z_threshold": 1.96,
      "max_new_contrasts_per_round": 8
    },
    "clerk": {
      "require_manuscript": true,
      "require_manifest": true,
      "require_receipt_ack": true,
      "allow_semantic_edit": false
    }
  }
}
```

> 说明：`gates[]` 目前只是策略标签，**代码必须手写分支**，不能靠 gate 名自动生效。`create-governance` 对 v8 要求 `board.sponsor_approval_ref` 指向真实文件。

### 2.2 只升必要的版本

| 工件 | v7 | v8 | 变更 |
|---|---:|---:|---|
| `evidence_passport` | 3 | **4** | `epistemic_tier`、`tier_basis`、`source_note_anchor`、`numeric_anchors`、`composite_refs`、`status:directional_signal/post_freeze_exploratory` |
| `kill` | 6 | **7** | `tier_audit`、`surprise_findings`、`clerk_provenance_ref` |
| `inference` | 2 | **3** | `contrasts[].tier`、`triangulation`（派生 lineages + composite）、`surprise_candidates` |
| `hypothesis` | 4 | **4 可选** | `prediction_shape`、`tier_floor`、`bridge_refs`、`open_tension_refs`、`l2_support_refs`、`shape_rule` |
| `commitment` | 2 | **2 可选** | `discovery_mode`、`tension_refs`、`tier_policy`、`holdout_declaration` |
| `discrimination_matrix` | 4 | **4 可选** | `matrix_mode`、advisory power/maximin、`prediction_shape` |
| `construction_space` | 2 | **2 可选** | `evolution_log[].trigger_refs`、`cells[].tier_refs` |
| `jump_portfolio` | 2 | **2 可选** | `tier`、`advisory`、`parked_weak_signal`/`eligible_directional` |

**不升 H/DM/JP/commitment 主版本**，避免 `compile-contract` 字面量 v4、`compiled_artifact_drift`、`historian` `commitment.schema_version===2` 断裂。所有新字段只加 `properties`，不修改旧 `required`。

### 2.3 新增 JSON 只有两张

| 路径 | schema | 用途 |
|---|---|---|
| `clerk_manifest.json`（工作区根） | `drwho.clerk_manifest.v1` | Manuscript hash、receipt/ack hash、artifact map、format edits、未决决策 |
| `writing/<campaign>-discovery.json` | `drwho.discovery_report.v1` | L3/L2/L0 三层发现 + `surprise_rounds` + limitations |

不再新增 `BRIEF`、`access-log`、`lineages`、`surprise`、`tension-pool` JSON。`notebook/NOTES.md`、`notebook/TENSIONS.md`、`notebook/clerk/RECEIPT.md` 是 Markdown，不进 `schemas/manifest.json`。

### 2.4 Schema 注册

`judge.mjs` 的 `schemas`/`SCHEMA_FILES` 只新增：

```js
schemas.clerkManifest = readJsonSafe(path.join(ROOT, 'schemas', 'clerk_manifest.schema.json'));
schemas.discoveryReport = readJsonSafe(path.join(ROOT, 'schemas', 'discovery_report.schema.json'));
SCHEMA_FILES.clerkManifest = 'clerk_manifest.schema.json';
SCHEMA_FILES.discoveryReport = 'discovery_report.schema.json';
```

并同步 `scripts/testing/generate-schema-manifest.mjs`、`scripts/release/generate-manifest.mjs`（`engine_version` 从 `6.5.0-dev` 改为 `8.0.0`）。**没有 `philosopher_brief.schema.json`、`access_log.schema.json`、`lineage_registry.schema.json`、`surprise_ledger.schema.json`。**

---

## 3. Phase A（PR-11）：Notebook、Markdown 协议与 Clerk

### 3.1 目录

`init-workspace.mjs` 的 `DIRS` 增加：

```js
'notebook',
'notebook/figures',
'notebook/observations',
'notebook/clerk',
'notebook/review',
```

`.gitignore`（`ROOT_FILES`）增加：

```text
/notebook/
/clerk_manifest.json
```

不建 `ledger/tensions/`（tension 是内存派生 + `TENSIONS.md`）。`notebook/` 是工作区私域，archive 打包时会快照，但 `required_paths` 仅在存在 `clerk_manifest.json` 时追加这两个文件。

### 3.2 `notebook/NOTES.md` 的松散 Markdown 手稿（不是 Schema）

Philosopher 只写一份自然 Markdown，**不写 JSON，也不被强制填 13 列宽表**。下面的标题/表格是推荐结构，Clerk 子代理负责理解并补齐 `SP/JP/C/spec/H/DM/CL/IN/K`；缺字段时 Clerk 必须向 Philosopher 提问，**不得猜值**。

```markdown
# QUESTION
...

# HARD CORE
...

# TENSIONS
- CR-0010 | ...
- B-0002 | ...

# SPACE
（可用表格或自然段描述轴/格；Clerk 转 SP v2）

# JUMPS
（只需写清问题、算子、目标格、决策价值、先验依据；eigr/功率由 Clerk 计算）

# COMMITMENT
（targeted cells/datasets、study_mode、holdout 数据集）

# HYPOTHESES
## H-0001
- role_in_set / statement / predicted / tier_floor
- shape（可选）
- falsifiers（自然语言 + 阈值 + 单位）

# TIER INTENT
...

# SOURCE NOTES
- [S1] notebook/observations/OBS-0001.md#L12-L18 | ...
```

Clerk 只要求：

- 至少含 `# QUESTION`、`# HARD CORE`、`# HYPOTHESES`、`# SOURCE NOTES`；
- `# SOURCE NOTES` 的 `path#Lstart-Lend` 是 `source_note_anchor` 的唯一来源；锚哈希固定为 UTF-8/去 BOM/CRLF→LF/行区间 join+尾 `\n`/`sha256`；
- 缺关键字段 → 写 `notebook/clerk/QUEUE.md` 并 `NEEDS_PHILOSOPHER_DECISION`，不生成契约；
- Clerk 不得把自然语言自行“翻译”成新的科学阈值；只能从手稿抽取或让 Philosopher 补写。

### 3.3 `clerk_manifest.json` schema

```json
{
  "schema": "drwho.clerk_manifest.v1",
  "campaign_id": "P8-...",
  "manuscript_path": "notebook/NOTES.md",
  "manuscript_sha256": "sha256:...",
  "pre_freeze_receipt_path": "notebook/clerk/PREFREEZE-RECEIPT.md",
  "pre_freeze_receipt_sha256": "sha256:...",
  "pre_freeze_ack_path": "notebook/clerk/PREFREEZE-RECEIPT.ack",
  "pre_freeze_ack_sha256": "sha256:...",
  "final_receipt_path": "notebook/clerk/FINAL-RECEIPT.md",
  "final_receipt_sha256": "sha256:...",
  "final_ack_path": "notebook/clerk/FINAL-RECEIPT.ack",
  "final_ack_sha256": "sha256:...",
  "pre_freeze_artifacts": [
    "map/spaces/SP-0001.json",
    "ledger/jumps/JP-0001.json",
    "hypotheses/spec/P8-....json",
    "hypotheses/H-0001.json"
  ],
  "post_freeze_artifacts": [
    "evidence/CL-0001.json",
    "inferences/IN-0001.json",
    "kills/K-0001.json"
  ],
  "post_freeze_notes_path": "notebook/SURPRISE-LOG.md",
  "artifacts": [
    {
      "path": "map/spaces/SP-0001.json",
      "kind": "space",
      "sha256": "sha256:...",
      "source_note_anchor": {"path":"notebook/NOTES.md","start_line":...},
      "generated_fields": ["space_id","axes","cells"]
    }
  ],
  "artifact_sha256_map": {
    "map/spaces/SP-0001.json": "sha256:...",
    "ledger/jumps/JP-0001.json": "sha256:..."
  },
  "format_edits": [
    {"path":"...","field":"created_at","kind":"default_metadata"}
  ],
  "semantic_decisions": [
    {"id":"DEC-1","question":"...","status":"resolved","resolution_ref":"..."}
  ],
  "numeric_anchors": [
    {"artifact":"evidence/CL-0001.json","field":"claim.md","anchor":"notebook/observations/OBS-0001.md#L12-L18","text":"-6.5"}
  ]
}
```

字段必填：`campaign_id`、`manuscript_path`、`manuscript_sha256`、`pre_freeze_receipt_sha256`、`pre_freeze_ack_sha256`、`final_receipt_sha256`（结案前可 null）、`final_ack_sha256`（结案前可 null）、`artifacts`、`artifact_sha256_map`、`pre_freeze_artifacts`、`post_freeze_artifacts`、`post_freeze_notes_path`、`format_edits`、`semantic_decisions`、`numeric_anchors`。`format_edits.kind` 只能是 `formatting|default_metadata|hash_refresh`，且不得触及 `tier_basis|status|null_band|threshold|predicted|target_effect|direction`。

`schemas/clerk_manifest.schema.json` 的最小约束：

```json
{
  "$id": "drwho.clerk_manifest.v1",
  "type": "object",
  "required": ["schema","campaign_id","manuscript_path","manuscript_sha256","pre_freeze_receipt_path","pre_freeze_receipt_sha256","pre_freeze_ack_path","pre_freeze_ack_sha256","final_receipt_path","final_receipt_sha256","final_ack_path","final_ack_sha256","artifacts","artifact_sha256_map","pre_freeze_artifacts","post_freeze_artifacts","post_freeze_notes_path","format_edits","semantic_decisions","numeric_anchors"],
  "properties": {
    "schema": {"const":"drwho.clerk_manifest.v1"},
    "campaign_id": {"type":"string","minLength":2},
    "manuscript_path": {"const":"notebook/NOTES.md"},
    "manuscript_sha256": {"$ref":"#/$defs/sha"},
    "pre_freeze_receipt_path": {"type":"string"},
    "pre_freeze_receipt_sha256": {"$ref":"#/$defs/sha"},
    "pre_freeze_ack_path": {"type":"string"},
    "pre_freeze_ack_sha256": {"type":["string","null"],"pattern":"^sha256:[0-9a-f]{64}$"},
    "final_receipt_path": {"type":"string"},
    "final_receipt_sha256": {"type":["string","null"],"pattern":"^sha256:[0-9a-f]{64}$"},
    "final_ack_path": {"type":"string"},
    "final_ack_sha256": {"type":["string","null"],"pattern":"^sha256:[0-9a-f]{64}$"},
    "pre_freeze_artifacts": {"type":"array","items":{"type":"string"}},
    "post_freeze_artifacts": {"type":"array","items":{"type":"string"}},
    "post_freeze_notes_path": {"type":"string"},
    "artifacts": {"type":"array","items":{"type":"object","required":["path","kind","sha256","source_note_anchor","generated_fields"]}},
    "artifact_sha256_map": {"type":"object","additionalProperties":{"$ref":"#/$defs/sha"}},
    "format_edits": {"type":"array","items":{"type":"object","required":["path","field","kind"]}},
    "semantic_decisions": {"type":"array","items":{"type":"object","required":["id","question","status"]}},
    "numeric_anchors": {"type":"array","items":{"type":"object","required":["artifact","field","anchor","text"]}}
  },
  "$defs": {"sha":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"}}
}
```

`schemas/discovery_report.schema.json` 的最小约束：

```json
{
  "$id": "drwho.discovery_report.v1",
  "type": "object",
  "required": ["schema","campaign_id","discovery_mode","confirmed","triangulated","frontier","contradictions","surprise_rounds","limitations"],
  "properties": {
    "schema": {"const":"drwho.discovery_report.v1"},
    "campaign_id": {"type":"string","minLength":2},
    "discovery_mode": {"enum":["exploratory_open","locked_decision"]},
    "confirmed": {"type":"array"},
    "triangulated": {"type":"array"},
    "frontier": {"type":"array"},
    "contradictions": {"type":"array"},
    "surprise_rounds": {"type":"array"},
    "limitations": {"type":"array","items":{"type":"string"}}
  }
}
```

### 3.4 Clerk 子代理：Markdown → 契约 JSON

`Clerk` 是**低成本子代理**，不是纯正则脚本；它读 `notebook/NOTES.md`、`notebook/observations/*.md`、`sources/recon/*-recon.json`、`sources/src-*.json`，负责把科学手稿组装成：

```text
HD-* / SP-* / JP-* / C-* / spec / H-* / DM / power-mask / CL-* / IN-* / K-* / DIV-*
```

工作流：

1. 读手稿与观察记录；缺失的科学字段 → 写 `notebook/clerk/QUEUE.md`，标 `NEEDS_PHILOSOPHER_DECISION`，不猜；
2. 按 `hypothesis_spec.v1` 组装 spec（包括 regimes 的臂名/量纲/估计量/`null_band`/`target_effect.basis`/`power_inputs`、H 四元骨架、`domain_slots`、≥6 `HD-*`、`datasets_grouping`）；
3. 调 `compile-contract.mjs --write`，得到 H/DM/power-mask；
4. 由 `OBS-*.md` 组装 `CL-*`，由 `IN` 计算脚本组装 `IN-*`，由 `GADFLY-*.md` 组装 `K-*`；
5. 写 `clerk_manifest.json`（artifact map、anchors、semantic decisions、numeric anchors）；
6. 调 `pack-workspace.mjs` 生成 `PREFREEZE-RECEIPT.md` 并校验哈希；结案前再生成 `FINAL-RECEIPT.md`。

Clerk 的硬约束：

- 不改 Philosopher/Explorer 手稿中的数值、方向、阈值、tier；只做结构映射；
- 不补科学内容；缺什么问什么；
- 每个数字必须能追到 `OBS` 或 `sources`/工具结果；
- 不写 `notebook/NOTES.md`、`notebook/observations/`；
- `Clerk` 生成 `DIV-*.json` 是复用 v7 既有工件，不是新增 schema。

Clerk 不是确定性解析器；确定性的是 `pack-workspace.mjs` 的哈希/回执校验。`Clerk` 的每次输出都必须被 `PREFREEZE-RECEIPT.md` / `FINAL-RECEIPT.md` 反向呈现给 Philosopher 签字。

### 3.4.1 Explorer 的观察记录（Clerk 生成 CL/IN/K 的原料）

Explorer 不写 `evidence/*.json`，只写 `notebook/observations/OBS-*.md`：

```markdown
# OBS-0001
# SOURCE
src-0001 | NCT04119999 | primary_text | reliability A
# TOOL
TOOL-0004 | result_path: probes/OBS-0001-result.json | result_sha256: sha256:...
# CLAIM
CL-0001 | 12 个月诊室收缩压组间差
# RESULT
md=-6.5 | ci95_low=-18.51 | ci95_high=5.51 | se=6.13 | unit=mmHg
# LINES
notebook/NOTES.md#L42-L48
# NOTES
...
```

`Clerk` 读取 `OBS-*.md`，把 `# RESULT` 的每个数字写入 `evidence/CL-*.json`，并要求：

- `result_path` 必须在 `probes/` 内，`result_sha256` 匹配；
- `numeric_anchors` 指向 `# RESULT` 的精确行；
- `# SOURCE` 的 `src-*` 必须存在且 `fetched_at` 可读；
- 缺 `TOOL`/`RESULT`/`LINES` 任一项 → `NEEDS_PHILOSOPHER_DECISION`，不生成 CL。

`Gadfly` 同理只写 `notebook/review/GADFLY-*.md`，Clerk 转 `kills/K-*.json`；`Reader` 只写 `writing/review/READER-*.md`，Clerk 转 `writing/review/READER-*.json`。**科学作者不碰 JSON。**

### 3.5 `PREFREEZE-RECEIPT` / `FINAL-RECEIPT` 与 `PREFREEZE/FINAL-RECEIPT.ack`

`PREFREEZE-RECEIPT.md` 由 Clerk 在锁前生成，必须包含锁前的关键转录：

```markdown
# CLERK PREFREEZE RECEIPT
- manuscript: notebook/NOTES.md (sha256:...)
- campaign: P8-...
# HYPOTHESES / TIER INTENT
| id | role | statement | predicted | tier_floor |
# FALSIFIERS
| id | metric | operator | threshold | unit | gate |
# L3 HOLDOUT
| regime | dataset | holdout | first_accessed_at | generated_at |
# ARTIFACTS
| path | sha256 | source_anchor |
# WARNINGS
...
```

Philosopher 只在锁前写 `notebook/clerk/PREFREEZE-RECEIPT.ack`：

```text
approved_receipt_sha256: sha256:...
approved_by: Philosopher
approved_at: 2026-12-04T10:00:00Z
note: 我确认这份回执如实转录了我的锁前手稿；不确认结论为真。
```

锁后 Clerk 再生成 `FINAL-RECEIPT.md`，核对开牌后追加的 `CL/IN/K` 与 `discovery_report`；Philosopher 写 `FINAL-RECEIPT.ack`。**FINAL 不进冻结票据**，只作为结案前“锁后转录也如实”的确认。

`judge` 校验：

- `PREFREEZE-RECEIPT.ack.approved_receipt_sha256 == sha256(PREFREEZE-RECEIPT.md)`；
- `clerk_manifest.pre_freeze_receipt_sha256 == sha256(PREFREEZE-RECEIPT.md)`；
- `clerk_manifest.pre_freeze_ack_sha256 == sha256(PREFREEZE-RECEIPT.ack)`；
- locked 结算前：`FINAL-RECEIPT.ack` 的哈希与 `clerk_manifest.final_*` 一致；
- `clerk_manifest.manuscript_sha256 == sha256(NOTES.md)`（锁后只写 `SURPRISE-LOG.md`，不改 NOTES）。

**签收是两阶段：** Clerk 子代理先写 manifest（`pre_freeze_ack_sha256` 允许 `null`）；Philosopher 写 `PREFREEZE-RECEIPT.ack` 后，运行

```powershell
node scripts/clerk/pack-workspace.mjs --root <ws> --finalize-pre
```

结案前写 `FINAL-RECEIPT.ack` 后再运行：

```powershell
node scripts/clerk/pack-workspace.mjs --root <ws> --finalize-final
```

`judge` 只在 `pre_freeze_ack_sha256` 非空时过锁；`--check` 发现 null 直接拒绝，不允许拿草稿过闸。

**锁前/锁后边界（P0-2）：** `freeze_ticket` 只绑定 `PREFREEZE-RECEIPT.md` + `PREFREEZE-RECEIPT.ack`，**不绑定 `clerk_manifest.json` 或 `FINAL-RECEIPT`**。开牌后 Clerk 可以在 `clerk_manifest.post_freeze_artifacts` 追加 `CL/IN/K`，不会触发 `mutated_after_campaign_freeze`；锁后二阶思考写 `notebook/SURPRISE-LOG.md`，不修改锁定前的 `notebook/NOTES.md`。

### 3.5.1 `pack-workspace.mjs`

```powershell
node scripts/clerk/pack-workspace.mjs --root <ws> [--check] [--finalize-pre|--finalize-final]
```

职责：

1. 校验 `notebook/NOTES.md`、`clerk_manifest.json`、`PREFREEZE-RECEIPT.md`、`PREFREEZE-RECEIPT.ack`、`FINAL-RECEIPT.md`、`FINAL-RECEIPT.ack`；
2. `--finalize-pre` 计算锁前 ack hash、pre artifact map；`--finalize-final` 计算结案前 ack hash、post artifact map；
3. `--check` 不写文件，只报错；finalize 不得改任何科学字段；
4. 校验 `artifact_sha256_map` 与当前文件哈希一致；不一致 → `clerk_artifact_drift`，exit 2；
5. 可选调用 `compile-contract --check` 与 `board reconcile`。



### 3.6 写作用域

`team/manifest.json.roles`：

```json
"Philosopher": ["notebook/", "writing/"],
"Explorer": ["notebook/observations/", "probes/", "sources/"],
"MapKeeper": ["map/", "notebook/"],
"BridgeWeaver": ["notebook/", "map/fingerprints/", "map/bridges/"],
"Gadfly": ["notebook/review/"],
"Clerk": ["hypotheses/", "ledger/", "map/", "sources/", "evidence/", "inferences/", "kills/", "writing/", "notebook/clerk/"]
```

- Clerk 是**标准 JSON 的唯一格式化者**；Philosopher/Explorer/Gadfly/Reader 只写 Markdown/探针脚本。
- `sources/` 的写域是“阶段互斥”：Explorer 负责 `recon`/原始抓取（`sources/raw/` 与 `sources/recon/`），Clerk 只负责把 `OBS` 归一化写成 `sources/src-*.json`；任务图先 Explorer 后 Clerk，避免并发覆盖。
- Clerk 不写 `notebook/NOTES.md`、`notebook/observations/`（科学私域）。
- Clerk 写 `writing/review/` 时只做 Reader Markdown→JSON 的格式转换；Reader 仍是唯一审阅作者。
- `task_card.schema` 的 `owner_role` 增加 `Philosopher, Explorer, BridgeWeaver, Gadfly, Clerk`；`team/manifest.json.spec` 升 `EpistemeLab v8.0.0`。

### 3.7 `judge` 的 Clerk 闸门（只在 v8 policy 下）

在 `policyEntry` 解析之后（当前 428–438 行）执行：

```js
const isV8 = policyEntry?.policy?.policy_id === 'philosopher-v8';
if (isV8) {
  const manifest = readJsonSafe(path.join(WS, 'clerk_manifest.json'));
  requireFields(manifest, [...], 'clerk_manifest.json', errors);
  if (!manifest) errors.push('clerk_manifest.json: missing (v8)');
  else {
    const manuscriptHash = sha256(readText(path.join(WS, 'notebook/NOTES.md')));
    if (manifest.manuscript_sha256 !== manuscriptHash) errors.push('manuscript_sha256 mismatch');
    const receiptHash = sha256(readText(path.join(WS, manifest.pre_freeze_receipt_path)));
    if (manifest.pre_freeze_receipt_sha256 !== receiptHash) errors.push('pre_freeze_receipt_sha256 mismatch');
    if (!manifest.pre_freeze_ack_sha256) errors.push('pre_freeze_ack_missing: run pack-workspace --finalize-pre after Philosopher signs');
    const ack = readText(path.join(WS, manifest.pre_freeze_ack_path));
    if (!ack.includes(`approved_receipt_sha256: ${receiptHash}`)) errors.push('pre_freeze_receipt_ack_mismatch');
    if (board.discovery_mode === 'locked_decision') {
      const finalHash = sha256(readText(path.join(WS, manifest.final_receipt_path)));
      if (manifest.final_receipt_sha256 !== finalHash) errors.push('final_receipt_sha256 mismatch');
      if (!manifest.final_ack_sha256) errors.push('final_receipt_ack_missing: run pack-workspace --finalize-final before settlement');
    }
    for (const a of manifest.artifacts) {
      if (!fs.existsSync(path.join(WS, a.path))) errors.push(`${a.path}: missing artifact`);
      if (!a.source_note_anchor) errors.push(`${a.path}: missing source_note_anchor`);
      else assertAnchor(WS, a.source_note_anchor, errors);
    }
    for (const d of manifest.semantic_decisions) {
      if (d.status === 'needs_philosopher') errors.push(`${d.id}: unresolved semantic decision`);
    }
    assertProjection(WS, manifest, errors); // 从 manifest 回读 SP/JP/spec，与 Clerk 生成物 canonical 比较
  }
}
```

`assertProjection` 不读 `BRIEF`（已删除），而是比较 `manifest.artifact_sha256_map` 与当前文件哈希，并检查 `format_edits` 未触及科学字段。`assertAnchor` 只允许 `notebook/` 路径。

---

## 4. Phase B（PR-12）：四阶置信度与弱信号

### 4.1 `scripts/rules/confidence-spectrum.mjs`

```js
export const EPISTEMIC_TIERS = Object.freeze(['L3', 'L2', 'L1', 'L0']);

export function classifyEvidenceTier({
  source_type, reliability, power_at_target, pre_registered, holdout,
  recomputed_locally, status, shape_tier,
}) {
  // L3：primary A/B + (power>=0.80 或 预注册 holdout) + recompute
  // L2：primary/observational A/B + 无 holdout 或 power<0.80；status=directional_signal/post_freeze_exploratory
  // L1：bridge/机制/动物/二手；prior<=0.25
  // L0：LLM/未溯源；prior<=0.10
}

export function assertTierStatus(tier, status) {
  if (tier === 'L3' && status !== 'verified') throw new Error('l3_requires_verified');
  if (tier !== 'L3' && status === 'verified') throw new Error('only_l3_may_be_verified');
  if (tier === 'L2' && !['directional_signal', 'post_freeze_exploratory'].includes(status)) {
    throw new Error('l2_status_invalid');
  }
}

export function deriveLineages(items) {
  // 从 dataset_id/nct_id/source_id 派生；同 dataset 只能一个 lineage
  // 返回 [{lineage_id, dataset_ids, source_ids, discount}]
}

export function compositeEvidence(items, policy) {
  // score = Σ_g discount(g) * max_{i∈g} logBF_i
  // max_tier = 'L2'; independent_lineages>=2 才可 triangulated
}
```

### 4.2 L3 的事实来源（没有 access-log）

`judge` 不再读 `access-log`/`lineages.json`，而用已有可核验时间：

1. `sources/src-*.json.fetched_at`（已有）；
2. `sources/recon/<id>-recon.json.inspected_at`（已有）；
3. `historian` 链上 `campaign-freeze.at`（已有）；
4. `H-*.json` 的 `generated_at`（v8 可选字段；没有则取 `C-*.created_at`）；
5. `DM v4` 的 `regimes[].advisory_power`（由 compiler 重算）。

L3 条件：

- `tier_basis.power_at_target` 必须等于 `judge` 从 `spec` + `recon` + `power-mask` 重算的值；
- `holdout_ref` 必须等于 commitment `holdout_declaration.dataset_id`；
- **header-only recon 允许早于 H**；真正会污染 holdout 的是 `sources/src-*.json` 的 `fetched_at`。因此 `sources` 中该 dataset 的 outcome 抓取必须晚于 `H.generated_at`（或 late binding 的 `freeze_at`）；若早于，则 `holdout_contaminated`；
- `recon` 只准表头，不含逐臂计数/方向；若 `recon` 记录中出现结局数值，按 v7 的 `recon_label_leak` 处理；
- 不再要求额外的“访问日志”；`fetched_at`/`recon.inspected_at` 是 DSH 工具调用留下的真实时间。

### 4.2.1 第一幕睁眼与 `recon_label_leak` 的边界

- **拟作 L3 盲测分水岭**的数据集：冻结前只准在 `sources/recon/` 写数据集 ID/N/臂标签/列名/门限元数据；不得抓 `outcomeMeasures` 数值，否则 `recon_label_leak`。
- **拟作先验/背景或 L2 拼图**的公开数据集/文献：Explorer 可以在第一幕直接抓 `sources/src-*.json` 并写 `notebook/observations/` 看分布；其 `fetched_at < freeze_at`，自动标 `L2 directional_signal`，**永远不能进 L3 confirmed**。
- 这两类数据物理分流：`sources/recon/` 是 L3 盲测专用；`sources/src-*` + `notebook/observations/` 是 L2 先验/探索专用。不要为了“第一幕看地形”把结局数字写进 recon。

### 4.3 Evidence passport v4



字段：

```json
{
  "epistemic_tier": "L3",
  "tier_basis": {
    "source_type": "primary_text",
    "reliability": "A",
    "regime_id": "R1",
    "mask_sha256": "sha256:...",
    "power_at_target": 0.92,
    "pre_registered": true,
    "holdout": true,
    "holdout_ref": "NCT04119999",
    "recomputed_locally": true,
    "lineage_id": "LIN-0007"
  },
  "lineage_id": "LIN-0007",
  "generated_at": "2026-12-04T09:40:20Z",
  "source_note_anchor": {"path":"notebook/NOTES.md","start_line":12,"end_line":18,"sha256":"..."},
  "numeric_anchors": {"md":{"anchor":"notebook/observations/OBS-0001.md#L12-L18","text":"-6.5"}},
  "composite_refs": [],
  "status": "verified"
}
```

`status` 枚举：`verified|directional_signal|post_freeze_exploratory|hypothesis|disputed|retracted`。L3 只能 `verified`；L2 只能 `directional_signal`/`post_freeze_exploratory`；L1/L0 只能 `hypothesis`。`composite_refs` 非空时 `epistemic_tier` 最多 `L2`，且 `status` 不能 `verified`。

### 4.4 H v4 可选 shape 与支持引用

- `prediction_shape`：`monotone|u_shaped|threshold_saturation|biphasic_time_course`；
- `tier_floor`；
- `bridge_refs`；
- `open_tension_refs`；
- `l2_support_refs`（L2，不冒充 verified）；
- `falsifier_specs[].shape_rule`：

```json
{
  "shape_kind": "u_shaped",
  "curve_family": "quadratic",
  "pre_registered_windows": [0, 6, 12],
  "turning_point_in_range": true,
  "shape_metric": "early_slope_diff_minus_late_slope_diff",
  "tool_id": "TOOL-0005",
  "delta1": 1.0,
  "unit": "mmHg/month"
}
```

`delta0` 由所用工具的 `shape_se * 1.96` 自动算；`delta1` 由 `target_effect.basis` 算。没有 `shape_se` 或切点在窗口外 → `inconclusive_shape_untested`，不得 `refuted`。**不设 `shape_max_tier`**：高功效 + 预注册 + replicate 的 shape 可 L3；否则 L2/L1。L2 shape 不进入 `aggregateHypothesis` 的 refuted。

工具不强制单一：连续多时间点可用 `TOOL-0005`，离散分层 U 型（短/正常/长）可用 `TOOL-0001` 或 `TOOL-0004` 的两段对比；`shape_rule.tool_id` 由 Philosopher 指定，`judge` 只检查该工具卡 `allowed_result_modes` 与 `validity_domain`，不硬认 `TOOL-0005`。

### 4.5 `inference v3`

```json
{
  "schema_version": 3,
  "freeze_seq": 42,
  "contrasts": [
    {"contrast_id":"C-BP","regime_id":"R1","tier":"L3","dataset_id":"NCT04119999","source_id":"src-0001"}
  ],
  "exploratory_contrasts": [
    {"contrast_id":"C-LVEF-LATE","regime_id":"R1","tier":"L2","status":"post_freeze_exploratory","dataset_id":"NCT04119999","source_id":"src-0001"}
  ],
  "triangulation": {
    "formula_version": 1,
    "lineages": [
      {"lineage_id":"LIN-0007","dataset_ids":["NCT04119999"],"source_ids":["src-0001","src-0004"],"discount":0.25}
    ],
    "composite_evidence": [
      {"hypothesis_id":"H-0002","score":1.37,"max_tier":"L2","independent_lineages":3,"contributors":["CL-0007","CL-0008","CL-0009"]}
    ],
    "surprise_candidates": [
      {"contrast_id":"C-BP","z_residual":2.43,"tier":"L2","trigger":"residual_z","followup_required":true}
    ]
  }
}
```

`judge` 从 `contrasts[].dataset_id/source_id` 与 `sources` 的 `nct_id` 重新派生 `lineages`，与声明比对；`score` 用每 lineage 最大 `logBF`；`independent_lineages>=2` 才可 `triangulated`；`max_tier` 最多 L2；`derivation_hash` 包含 `triangulation`。**没有独立 `lineages.json`。**

`judge` 的 v8 分数组校验：

- `contrasts[]` 是锁前主矩阵，必须能在 `judge/power-mask-<camp>.json` 找到 `regime_id` 且 `theta_target` 一致；
- `exploratory_contrasts[]` 是锁后 L2 拼图，允许没有 power-mask 记录；但必须有真实 `source_id`、`tier=L2`、`status=post_freeze_exploratory`，且不得出现在 `confirmed`；
- `freeze_seq`：locked 必须等于 `campaign-freeze` seq；open 允许等于 `exploration-opened` seq。

**R3 的 `derivation_hash` 分支：**

```js
if (infVersion === 2) {
  // 既有 v2 行为：sha256(canonical({contrasts, residuals}))
} else if (infVersion >= 3) {
  // v3: 把锁后探索与三角张量也纳入
  const body = { contrasts: doc.contrasts, exploratory_contrasts: doc.exploratory_contrasts, residuals: doc.residuals, triangulation: doc.triangulation };
  if (doc.derivation_hash !== sha256(canonical(body))) errors.push(...);
}
```

### 4.6 DM v4 / JP v2 / commitment v2 可选字段

DM v4：

```json
{
  "matrix_mode": "locked_decision",
  "advisory_maximin": {"min_pair_distance":0.57,"conjunctive_ok":false},
  "regimes": [{"regime_id":"R1","advisory_power":0.31,"tier":"L2"}],
  "rows": [{"hypothesis_id":"H-0001","prediction_shape":"u_shaped","cell_orders":["..."]}]
}
```

`compile-contract` 在 `policyParams.power.advisory=true` 时：不因 `power<0.10` 抛 `no_informative_question`；低功效候选 `parked_weak_signal`；`maximin` 只写 `advisory_maximin`；`non_monotone` 允许；`orderSymbol(non_monotone)` 返回 `~`，行互异/`C-1` 改用 `cell_orders`。

**R3：** `matrix_mode`、`advisory_maximin`、`regimes[].advisory_power`、`regimes[].tier`、`rows[].prediction_shape` 必须由 `compileContract()` 在生成 DM 时写入；Clerk 不得在编译后手塞，否则 `judge` 的整张 DM 字节比对会报 `compiled_artifact_drift`。

JP v2 可选：`tier`、`advisory`、`disposition: parked_weak_signal|eligible_directional`。commitment v2 可选：`discovery_mode`、`tension_refs`、`tier_policy`、`holdout_declaration`、`exploratory_seed_ref`。

### 4.7 搜索可加性（不惩罚多看）

```js
// scripts/rules/exploration.mjs
export function exploratoryDiscriminativePower({ coreCells, orthogonalSignals, lambdaExplore=0.25, maxExchange=0.20 }) {
  const core = Math.max(0, ...coreCells.map(c => c.w_r * c.delta_r));
  const seen = new Set();
  const explore = orthogonalSignals.reduce((sum, s) => {
    if (seen.has(s.lineage_id)) return sum;
    seen.add(s.lineage_id);
    return sum + clamp(s.w_r * s.delta_r, 0, maxExchange);
  }, 0);
  return core + lambdaExplore * explore;
}
```

只影响 JP 排序/报告，不提升 tier。

### 4.8 JP 四算子

每个 candidate 写 `operator_semantics`：

- J1 `crack_refraction`：绑定真实 `CR-*`；
- J2 `boundary_bypass`：绑定真实 `B-*` + `bypass_design`；
- J3 `bridge_projection`：绑定真实 `BR-*`；`imported_prediction` 按 schema 必填，但 `PR-*` 可选；
- J4 `voi_challenger`：来自 `null_or_artifact`/`counter_consensus` 的 HD。

四项 `covered_operators` 仍齐全，但 **不要求每条反同构都绑 `PR-*`**（避免 BR 归零）。

**首轮无存量卡片时：** 若工作区尚无 `CR-*`/`B-*`/`BR-*`（全新课题），允许 J1/J2/J3 用手稿文字描述“潜在张力/潜在数据墙/跨界启发”，在 JP 标 `parked_frontier`；`judge` 只要求 `prior_basis` 非空，不强制引用不存在的卡。已有卡时必须引用真实卡。

`BR-*` 的 schema **不改**：

- 保持 `schemas/bridge.schema.json` 现有字符串数组：`isomorphic_relations>=3`、`anti_isomorphisms>=2`、`imported_prediction` 一句自然语言（≥12 字）；
- v8 只取消“每条反同构必须绑 `PR-*`”的额外要求，不把反同构改成对象；
- 有 `imported_prediction` 时允许挂 `PR-*`，但不挂不判红；`prior_cap<=0.25` 仍生效。

这样不会打崩 `V62-08` 与存量 `BR-*`。

**JP 的 divergence 不新增 JSON。** `# JUMPS` 继续在松散 Markdown 里写问题、算子、目标格、决策价值与先验依据；`Clerk` 把自然语言结构化为 `ledger/jumps/JP-*.json` 与既有 `ledger/jumps/DIV-<camp>.json`（复用 v7 工件，不是新 schema、不塞进 manifest）。`eigr`/`expected_jump_score` 由 `scripts/rules/jump-digr.mjs` 计算，`compileContract` 不负责。`judge.mjs:2837-2871` 与 `historian` 的 DIGR 复算原样可用；只对 v8 放宽 `power<0.10` 的 `pruned_underpowered_wall` 枚举（改为 `parked_weak_signal`），`selected_question_id` 仍必须在非剪枝候选中取最高 DIGR。

### 4.9 `historian` v8 冻结

`historian.mjs` 不 import `resolvePolicy`，用 `board.campaign_policy`；**不能因为 v8 就跳过 `schema_version>=4` 整块**（里面还有 MCID 与锁前 DIGR）。v8 只跳过 Maximin 三连 `exit`，MCID/DIGR 仍执行：

```js
const isV8Policy = board.campaign_policy === 'philosopher-v8';
const isV7 = Number(matrixDoc.schema_version) >= 4; // 主块照旧进入
const v7HardMaximin = isV7 && !isV8Policy;
const bindPower = isV7;
const freezePolicy = isV8Policy ? 'v8.0' : isV7 ? 'v7.0' : 'v6.4.1';
const mode = commitment.doc.discovery_mode;
// ticket body: ...(bindPower ? { power_mask, policy_sha256 } : {}), freeze_policy: freezePolicy
// maximin exits: if (v7HardMaximin && !maximinParams.advisory) { ...exit... }
// DIGR: validateJumpPortfolioForFreeze({ ..., allow_parked_weak_signal: isV8Policy })
```

- `locked_decision`：必须绑定 `PREFREEZE-RECEIPT.md` + `PREFREEZE-RECEIPT.ack`（不绑 `clerk_manifest.json`，允许锁后追加 CL/IN/K）；保留 PF/recon/方向/数据集/覆盖检查；**仅当 `!maximinParams.advisory` 才执行 maximin 三连 exit**；MCID basis 与锁前 DIGR 仍执行；允许 `post_freeze_exploratory` 的 L2 在冻结后写入，但不得进 `confirmed`；
- `exploratory_open`：不签 `campaign-freeze`，通过内部 `append('exploration-opened', notebook/clerk/PREFREEZE-RECEIPT.md)` 上链；不得 settlement；**不要锚可变 `clerk_manifest.json`**，否则锁后追加会撞 payload hash；
- `EVENT_TYPES` 增加内部 `exploration-opened`（加入 `INTERNAL_ONLY_TYPES`）；
- `freeze_ticket` 保持 `drwho.freeze_ticket.v1`，只加可选 `receipt`/`ack`/`discovery_mode`；**不写 `clerk_manifest` 绑定**；`freeze_policy: v8.0`；`power_mask` 绑定条件 `isV7 || isV8Policy`。

```js
// historian v8 locked branch
...(isV8Policy && mode === 'locked_decision' ? {
  receipt: { path: 'notebook/clerk/PREFREEZE-RECEIPT.md', sha256: sha256(readText(path.join(WS,'notebook/clerk/PREFREEZE-RECEIPT.md'))) },
  ack: { path: 'notebook/clerk/PREFREEZE-RECEIPT.ack', sha256: sha256(readText(path.join(WS,'notebook/clerk/PREFREEZE-RECEIPT.ack'))) },
  discovery_mode: mode,
} : {}),
```

`judge` 对 v8 票据只校验 `receipt`/`ack` 哈希与 `discovery_mode`；**不校验 `clerk_manifest.json` 的冻结哈希**，因此锁后追加 CL/IN/K 合法。`freeze_policy` 写 `v8.0`；`power_mask` **与 `policy_sha256`** 的绑定条件改为 `isV7 || isV8Policy`，否则 v8 的 policy/power 哈希不会入票；`judge.mjs:2613` 的 `ticket.freeze_policy==='v7.0'` 改为 `['v7.0','v8.0'].includes(...)`。

---

## 5. Phase C（PR-13）：四幕螺旋、张力与三层报告

### 5.1 `detectSurprise`（五类触发器，不做 Bonferroni）

新文件 `scripts/discovery/triggers.mjs`：

```js
export function deriveSurpriseTriggers({ contrasts, residuals, cracks, gadflyFindings }) {
  const out = [];
  for (const r of residuals) {
    if (Math.abs(r.z_residual) >= 1.96) out.push({ ...r, trigger: 'residual_z' });
  }
  for (const c of contrasts) {
    // 组内下降/上升显著，但组间差落在 ROPE 内
    if (c.within_arm_signal && c.between_arm_null) out.push({ ...c, trigger: 'within_between_divergence' });
    // 同表两个相关指标方向劈叉（如 LV mass↓ 但 LVEF→）
    if (c.same_table_discordance) out.push({ ...c, trigger: 'same_table_divergence' });
  }
  for (const cr of cracks || []) out.push({ crack_ref: cr, trigger: 'cross_lineage_conflict' });
  for (const g of gadflyFindings || []) out.push({ ...g, trigger: 'gadfly_unmined' });
  return dedupeByContrast(out);
}
```

`scripts/discovery/surprise.mjs` 只做排序/限量：

```js
export function detectSurprise({ inference, report, policyParams }) {
  const z = policyParams.discovery.surprise_z_threshold; // 1.96
  const maxNew = policyParams.discovery.max_new_contrasts_per_round ?? 8;
  const triggers = (inference.triangulation?.surprise_candidates || [])
    .filter((c) => ['residual_z', 'within_between_divergence', 'same_table_divergence', 'cross_lineage_conflict', 'gadfly_unmined'].includes(c.trigger))
    .slice(0, maxNew);
  return { triggers, max_rounds: policyParams.discovery.max_surprise_rounds };
}
```

- 不做 `qnorm(1-α/m)`；多指标不抬高门槛；
- 每条 trigger 只产 `L2` 追问候选，不改动 `L3 confirmed`；
- 每轮 `new_contrasts<=8`，需新 `source_id` 或新 `contrast_id`；无新证据 → `B-*`/`PR-*`，最多 2 轮；
- `surprise_rounds` 内嵌 `discovery_report`，不再单独 JSON。

### 5.2 张力池（Markdown，不是 JSON）

`scripts/discovery/tension.mjs` 扫描研究库的 `ledger/debts`、`map/cracks`、`map/boundaries`、`ledger/predictions`，生成：

```text
notebook/TENSIONS.md
```

内容只列 `T-xxxx | kind | ref | study | weight`。Philosopher 在 `NOTES.md#TENSIONS` 引用；`judge` 不校验该文件，避免新增 JSON 和死门。可选 `scripts/studies.mjs tensions` 只读打印。

### 5.3 `discovery_report` v1（第二张新 JSON）

Philosopher 只写 `notebook/REPORT.md`（三层发现 + surprise 轮次 + limitations），由 Clerk 转成 `writing/<campaign>-discovery.json`；Philosopher 不直接写 JSON。JSON 形态：

```json
{
  "schema": "drwho.discovery_report.v1",
  "campaign_id": "P8-...",
  "discovery_mode": "locked_decision",
  "confirmed": [
    {"claim_id":"D-0001","tier":"L3","statement":"...","evidence_refs":["CL-0001"],"decision":"refuted_insufficient_benefit"}
  ],
  "triangulated": [
    {"claim_id":"D-0002","tier":"L2","statement":"...","evidence_refs":["CL-0002","CL-0007"],"independent_lineages":3,"composite_score":1.37}
  ],
  "frontier": [
    {"claim_id":"D-0003","tier":"L0","statement":"...","crack_refs":["CR-0010"],"bridge_ref":"BR-0001","minimal_test":"..."}
  ],
  "contradictions": [{"id":"X-0001","statement":"...","refs":["CR-0010"]}],
  "surprise_rounds": [
    {"round":1,"trigger_refs":["C-BP"],"new_sources":["src-0009"],"new_contrasts":["C-LVEF-LATE"],"decision":"continue","reason":"..."}
  ],
  "limitations": ["..."]
}
```

`judge` v8：

- `confirmed[].tier=L3` 且引用全是 L3 verified；`triangulated[].tier=L2`，`independent_lineages>=2`；`frontier` 为 L0/L1；
- `locked_decision` 结算前必须有报告；`exploratory_open` 也可有，但 `confirmed` 必须空；
- `surprise_rounds` 必须满足 §5.1 的继续/关闭规则；`ECS` 只作为诊断（两者 >0 且下降时告警），不是硬门；
- **没有 `surprise.json`**，轮次只在此处。

### 5.4 SP 演化（v2 可选字段）

`MapKeeper` 在 `IN-0001` 后写 `evolution_log`：

```json
{
  "op": "cell_refine",
  "trigger_refs": ["IN-0001", "C-BP"],
  "before": {"cell_ids":["C01"]},
  "after": {"cell_ids":["C01a","C01b"]},
  "parent_cell_id": "C01",
  "child_cell_ids": ["C01a","C01b"],
  "reason": "组间差接近零但组内下降显著，按基线严重度拆分"
}
```

`judge` 检查 `trigger_refs` 指向 `IN-*`/`CR-*`、父格映射守恒；`axis_rotate` 需旧→新满射/双射与理由；未攻高价值格可继续 `open_tension`，不得蒸发。

### 5.5 任务顺序（修正 v1.1 的倒序）

```text
T-Explorer-01       recon/摸底（看地形、表头、分布；不锁假设）       Explorer
      ↓
T-Philosopher-01    NOTES.md（问题/硬核/空间/跳跃/假说/分级意图）      Philosopher
      ↓
T-Clerk-01          manuscript → SP/JP/C/spec/H/DM/power-mask         Clerk
      ↓
T-Clerk-02          PREFREEZE-RECEIPT.md；Philosopher 签 PREFREEZE-RECEIPT.ack             Clerk/Philosopher
      ↓
T-Clerk-03          L3 冻结准备（PF、ticket 前置）                     Clerk
      ↓
T-Explorer-02       开牌：L3 结果 + post_freeze_exploratory L2 拼图     Explorer
      ↓
T-Surprise/Bridge   detectSurprise / BridgeWeaver（可选 1–2 轮）       Philosopher/BridgeWeaver
      ↓
T-Gadfly-01         牛虻审阅（漏挖、混杂、置信度虚标）                 Gadfly
      ↓
T-Philosopher-02    notebook/REPORT.md（三层发现 + surprise_rounds）  Philosopher
      ↓
T-Clerk-04          REPORT.md → writing/<camp>-discovery.json       Clerk
```

要点：

- Recon 先于 hypothesis，避免“闭眼拍脑袋”；
- `locked_decision` 不禁止 `post_freeze_exploratory` L2；这些 L2 不进 `confirmed`，但进 `triangulated/frontier` 与 `surprise_rounds`；
- `exploratory_open` 走同一链但跳过 freeze；`discovery_report.confirmed=[]`；
- `Gadfly` 必须 fresh context + 异构模型；`Clerk` 不共享上下文；
- `notebook/` 只由 Philosopher/Explorer/MapKeeper/Gadfly 写；Clerk 只写 `notebook/clerk/`。

---

## 6. `judge` 分派与旧门降级

`policyEntry` 在 428–438 行解析；`isV8` 必须在之后定义，不能放文件顶部：

```js
const isV8 = policyEntry?.policy?.policy_id === 'philosopher-v8';
const isV7 = policyEntry?.policy?.policy_id === 'full-v70';
const v8Open = isV8 && board?.discovery_mode === 'exploratory_open';
```

`v8Open` 分支：

- commitment 校验跳过 `freeze-ticket` / `mutated_after_campaign_freeze`，但必须有 `history` 的 `exploration-opened` 事件（payload 指向 `notebook/clerk/RECEIPT.md`，不能锚可变 `clerk_manifest.json`）；
- `IN v3.freeze_seq` 可等于该 `exploration-opened` 事件 seq；
- `IN.contrasts` 走主矩阵核对，`IN.exploratory_contrasts` 只查来源/层级；
- `confirmed` 必须为空，settlement 拒绝。

`locked_decision` 仍走 `campaign-freeze` 与 ticket。

**v8 角色/读者门补丁（P0-3）：**

```js
// 异构 critic：v8 的建造者/批评者
const builders = campaignTasks.filter((t) =>
  ['Abducer','Experimenter','Philosopher','Explorer','BridgeWeaver'].includes(t.doc.owner_role));
const critics = campaignTasks.filter((t) =>
  ['Skeptic','Reader','Gadfly'].includes(t.doc.owner_role));
// Clerk 不参与 builder/critic 对比，避免把格式代理当科学作者

// Reader 盲读门：v8 只在 locked_decision 结算时生效
const readerGate = ['full-v70','philosopher-v8'].includes(board.campaign_policy)
  && (board.campaign_policy !== 'philosopher-v8' || board.discovery_mode === 'locked_decision');
```

只有 `isV8` 执行：`campaign.clerk-provenance`、`campaign.confidence-spectrum`、`campaign.composite-evidence`、`campaign.discovery-report`、`campaign.surprise-loop`。`isV7` 保持 154 条既有路径不变。

新增错误码（`scripts/core/findings.mjs`）：

```text
l3_requires_verified
only_l3_may_be_verified
tier_mismatch
l2_claim_in_confirmed_section
composite_requires_two_lineages
same_lineage_inflation
clerk_manuscript_missing
clerk_manifest_missing
clerk_semantic_drift
clerk_unresolved_decision
receipt_ack_missing
receipt_ack_mismatch
source_note_anchor_missing
source_note_anchor_mismatch
non_monotone_shape_missing
surprise_round_without_new_evidence
surprise_round_exceeded
discovery_report_missing
exploratory_mode_cannot_settle
locked_mode_requires_freeze
```

v7 硬门在 v8 下：

| v7 | v8 |
|---|---|
| `pruned_underpowered_wall` | 计算但不拒签；`parked_weak_signal` |
| `maximin_*` | `advisory_maximin`；不 exit |
| `matrix_strawman` | 仍拒绝“全零矩阵唯一”；允许一 null + 多 L2 |
| `supersedes_on_underpowered_noise` | L2 可作方向线索，但不得用 `inconclusive` 作父假说受挫依据 |
| C-2 击杀率 | 只描述，不做晋级门 |

---

## 7. 测试

### 7.1 纯函数

`tests/philosopher/confidence-spectrum.test.mjs`（10）：
1 L3 high power/recompute；2 L2 `directional_signal`；3 L2 标 verified 抛错；4 L3 无 recompute 抛错；5 同 dataset 只算一个 lineage；6 两条独立 L2 合流仍 L2；7 100 条 L2 仍不得 L3；8 L1 prior 0.30 抛错；9 L0 引用 sources 仍 hypothesis；10 LLP 生成只能 L0。

`tests/philosopher/composite-evidence.test.mjs`（5）：
lineage 派生、`max(logBF)` 不累加、单 lineage 不得 triangulated、max_tier<=L2、`prior_cap`。

`tests/philosopher/shape-states.test.mjs`（5）：
形状有 `shape_rule` + 工具结果（`TOOL-0005` 或 `TOOL-0001/0004` 分层对比）；无 `shape_se` → inconclusive；L2 shape 不触发 hypothesis refuted；高功效 shape 可 L3；v7 `classifyContrast` 仍拒绝 non_monotone。

`tests/philosopher/receipt.test.mjs`（4）：
manuscript hash、receipt hash、ack 批准；Clerk 改阈值后 receipt 变红。

### 7.2 `test-judge` V8 用例（33 条，七条 must-pass）

| 编号 | 期望 | 场景 |
|---|---|---|
| V8-01 | must-pass | locked + L3 + freeze + discovery report |
| V8-02 | must-pass | exploratory_open + L2 + `exploration-opened`，不可结算 |
| V8-03 | must-fail | L2 标 verified |
| V8-04 | must-fail | L3 无 recompute/manuscript anchor |
| V8-05 | must-fail | L2 合流写 L3 |
| V8-06 | must-fail | 同 dataset 重复计 lineage |
| V8-07 | must-fail | confirmed 区出现 L2 |
| V8-08 | must-fail | frontier 把 L2 写成 L3 |
| V8-09 | must-fail | Clerk 改 `target_effect` 数值，manuscript/receipt 未变 |
| V8-10 | must-fail | semantic_decisions 未决 |
| V8-11 | must-fail | receipt_ack 缺失/哈希不符 |
| V8-12 | must-fail | 冻结后修改锁前 `notebook/NOTES.md`（锁后思考只能写 `SURPRISE-LOG.md`） |
| V8-13 | must-fail | surprise 第 3 轮仍 continue |
| V8-14 | must-fail | 第 2 轮无新源/新对比却继续 |
| V8-15 | must-fail | discovery_report 缺失仍结算 |
| V8-16 | must-fail | exploratory_open 尝试 settlement |
| V8-17 | must-fail | locked 无 freeze |
| V8-18 | must-fail | BR 缺反同构 |
| V8-19 | must-fail | FP 含业务禁词 |
| V8-20 | must-fail | 低功率格 confirmed L3 |
| V8-21 | must-fail | v8 用 evidence v3 |
| V8-22 | must-fail | L3 holdout 与 commitment 不一致 |
| V8-23 | must-fail | Clerk 把 notebook 外路径当 anchor |
| V8-24 | must-fail | manifest manuscript hash 不符 |
| V8-25 | must-fail | shape 无曲线族/窗口/切点 |
| V8-26 | must-fail | numeric_anchors 数字不在原文 |
| V8-27 | must-pass | 合法 BR（3 同构+2 反同构+`imported_prediction`；`PR-*` 可选） |
| V8-28 | must-pass | 合法 surprise 第 1 轮带新源 |
| V8-29 | must-pass | 合法 L2 post_freeze_exploratory 追加，不进 confirmed |
| V8-30 | must-fail | `triangulated` 单 lineage 自称 triangulated |
| V8-31 | must-pass | locked 后向 `clerk_manifest.post_freeze_artifacts` 追加 CL/IN/K，不触发 `mutated_after_campaign_freeze` |
| V8-32 | must-pass | `exploratory_open` 无 freeze ticket，但 `exploration-opened` 事件与 `IN.freeze_seq` 可通过 |
| V8-33 | must-fail | locked 结算前缺 `FINAL-RECEIPT.ack` 或 `final_receipt_sha256` 不符 |

### 7.3 Architecture

- `ARCH-V8-01`：`scripts/clerk/*`、`schemas/clerk_manifest*`、`discovery_report*`、`policies/philosopher-v8.json` 同时在 release manifest 与 dist；**没有 BRIEF/access/lineage/surprise schema**。
- `ARCH-V8-02`：init 生成 `notebook/`、`notebook/observations`、`notebook/clerk`；`.gitignore` 忽略 `/notebook/`、`/clerk_manifest.json`；任务卡/角色包含新角色。
- `ARCH-V8-03`：`full-v70` 154 条负测路径不变。
- `ARCH-V8-04`：全量 `build-portable` 后 `--check`；staged bootstrap 有 v8 文件冒烟。
- `ARCH-V8-05`：archive 实测基线（P0/P1 pass，P2-final pass，P2-superseded fail/1/0，P3-v1 fail/2/4，P3-v2 pass/0/4）。
- `ARCH-V8-06`：`generate-schema-manifest`/`generate-manifest`/`SCHEMA_FILES` 顺序与登记完整。

### 7.4 Studies E2E

`E2E-PHILOSOPHER-V8`（campaign 夹具，非 exploration）：
```text
init campaign → board discovery_mode=exploratory_open
→ Explorer recon (先)
→ Philosopher NOTES.md
→ Clerk manuscript→契约 + PREFREEZE-RECEIPT
→ Explorer L2 evidence + IN
→ Philosopher REPORT.md
→ Clerk FINAL-RECEIPT + discovery_report
→ judge=0（无 freeze）
```

`E2E-LOCKED-V8`：
```text
same + board locked_decision → Clerk PREFREEZE-RECEIPT → Philosopher ack → freeze
→ Explorer L3 + post_freeze L2 → Gadfly → Philosopher REPORT.md → Clerk FINAL-RECEIPT + discovery_report → judge/verify
```

验收：open 不要求 freeze 但必须有 `exploration-opened`；locked 必须 freeze；Clerk 篡改阈值必须 `NEEDS_PHILOSOPHER_DECISION`。

### 7.5 命令顺序

```powershell
node scripts/testing/generate-schema-manifest.mjs
node scripts/release/generate-manifest.mjs
node scripts/test-judge.mjs
node tests/contracts/units.test.mjs
node tests/rules/v7-guards.test.mjs
node tests/philosopher/confidence-spectrum.test.mjs
node tests/philosopher/composite-evidence.test.mjs
node tests/philosopher/shape-states.test.mjs
node tests/philosopher/receipt.test.mjs
$env:ARCH_ARCHIVES='1'; $env:DRWHO_STUDIES_DIR='D:\DrWho-studies'; node tests/architecture/run.mjs
node tests/studies/run.mjs
node scripts/studies.mjs verify P3-sleep-cardiac-crescent-v2
node scripts/archive.mjs verify D:\DrWho-studies\archives\P3-sleep-cardiac-crescent-v2.zip --expect-manifest-hash sha256:721aba769f01daa32a010af7e7ca78091d666b05b14b135bb25109840a336a5a --kind public --run-audit
node scripts/build-portable.mjs
node scripts/build-portable.mjs --check
```

---

## 8. PR 拆分

| PR | 内容 | 依赖 | 验收 |
|---|---|---|---|
| **PR-11A** | notebook 目录、Markdown 协议、角色/任务卡、init/.gitignore | 无 | init/架构/角色测试 |
| **PR-11B** | Clerk 子代理协议、`pack-workspace.mjs`、RECEIPT/ack、`clerk_manifest` schema、Clerk 闸门 | PR-11A | E2E-CLERK；篡改阈值负测 |
| **PR-12A** | `philosopher-v8` policy、confidence-spectrum、evidence v4 | PR-11B | tier 单测；v7 全量不变 |
| **PR-12B** | H/DM/JP/C v8 可选字段、compiler advisory、historian v8 | PR-12A | v8 schema 负测；归档基线全等 |
| **PR-12C** | TOOL-0005 shapeContrast + classifyShape | PR-12A | 工具三关、shape 单测 |
| **PR-12D** | inference v3、派生 lineage、composite | PR-12B | lineage/composite 负测 |
| **PR-13A** | surprise 五触发、tension Markdown、SP 演化 | PR-12D | surprise 2 轮/无新源 |
| **PR-13B** | discovery_report v1 + HTML + judge 闸门 | PR-13A | 三层报告 E2E |
| **PR-13C** | DSH 编排（Explorer→Philosopher→Clerk→L3→L2→Gadfly→Report）、C-13、模型路由 | PR-11A | harness E2E |
| **PR-13D** | manifest/schema registry/portable/归档基线 | PR-12B/13C | 全量 build + check + archive |
| **PR-14** | P8 真实睡眠-心脏全谱战役 | 全部 | 与 P2/P3 对比报告 |

### C-13 新约定

```text
C-13 · v8 置信度光谱与 Clerk 分权（2026-12-04）
- 证据/推断必须挂 L3/L2/L1/L0；L3 才可 verified，L2 只能 directional_signal/post_freeze_exploratory。
- L2 合流最高 L2，且必须 >=2 个独立 lineage；同 lineage 只取最大 logBF。
- notebook/ 是科学私域；Philosopher/Explorer/Gadfly 只写 Markdown/脚本；Clerk 是 JSON 唯一格式化者，但不得改数值/阈值/方向/层级。
- locked_decision 允许冻结后追加 L2 post_freeze_exploratory；exploratory_open 不冻结、不结算、confirmed 必须空。
- 惊奇是五类触发器（残差/组内-组间背离/同表劈叉/跨血统冲突/牛虻漏挖），不做 Bonferroni 门；最多 2 轮，无新证据必须落 B-*/PR-*。
- BR-* 只要求失效边界与 `imported_prediction`（schema 必填）；`PR-*` 可选；shape 不设 L2 封顶，高功效可 L3。
- 每次实验前按 C-10 重新读取 DSH 模型清单并询问 Sponsor。
```

---

## 9. 六大实施注意事项

1. **Clerk 不得改科学**
   - Clerk 只解析 Markdown、生成 JSON、做格式/hash；`format_edits` 禁止 `tier_basis/status/null_band/threshold/predicted/target_effect/direction`；
   - 任何歧义 → `NEEDS_PHILOSOPHER_DECISION`，不猜；
   - `PREFREEZE/FINAL-RECEIPT.ack` 是哲人对“如实转录”的确认，不是结论背书；
   - 每个数值必须命中 `numeric_anchors` 或 `sources/src-*.json` 原文，否则 `clerk_numeric_fabrication`。

2. **防同源回声室**
   - lineage 从 `dataset_id/nct_id` 派生，不手写；
   - 每 lineage 只取 `max(logBF)`；
   - 独立 lineage >=2 才可 `triangulated`；
   - L2 composite 先验 <=0.50，永远不得生成 L3。

3. **死磕有燃料表**
   - 五类 surprise trigger；不搞 Bonferroni；
   - 每轮新 `source_id`/`contrast_id`；每轮 <=8 个新对比；最多 2 轮；
   - 无新证据 → `B-*`/`PR-*`；`ECS` 下降且两者 >0 → 退化；0vs0 不误判。

4. **触类旁通拒绝廉价比喻**
   - `FP-*` 用关系/存量/流量/反馈图，不用业务名词；
   - `BR-*` 必须有 >=3 同构、>=2 反同构、`imported_prediction`（schema 必填）；`PR-*` 可选；
   - `BR` 只在 L1/L0，prior<=0.25；不强制 `PR-*`，避免 BR=0。

5. **模型算力**
   - Philosopher/BridgeWeaver 高推理；Gadfly/Reader 异构 fresh；Clerk 低成本；
   - 选型只写战役 `team/manifest.model_routing`/`writing/<id>-model-selection.json`；不写引擎代码；
   - 每次实验前 C-10 重新读模型清单并询问 Sponsor。

6. **保护公证底座**
   - 不改 historian 哈希链、archive 只读、registry 三关；
   - `full-v70`/`full-v641` 代码路径不变；
   - archive 基线按实测，不假定全部 PASS；
   - 新 JSON 只有两张，勿再膨胀。

---

## 10. 验收

```text
[ ] 154 个 v7 must-fail 全 caught；5/5 must-pass；0 false-alarm
[ ] V8-01..V8-33 全按 code 断言（含 7 条 must-pass：01/02/27/28/29/31/32）
[ ] tests/philosopher/*.test.mjs 全 PASS
[ ] tests/architecture 25+6=31/31
[ ] E2E-PHILOSOPHER-V8 / E2E-LOCKED-V8 PASS
[ ] generate-schema-manifest → generate-manifest → build-portable（全量）→ --check
[ ] P0/P1/P2/P3 归档按实测基线 status/errors/warnings 全等
[ ] TOOL-0005 注册后 tests/studies 动态 tool 计数为 5
[ ] locked 结案前存在 `FINAL-RECEIPT.md` + `FINAL-RECEIPT.ack`，且不与 `PREFREEZE` 哈希混用
[ ] 新 JSON 仅 clerk_manifest.json + discovery_report.json；无 BRIEF/access/lineage/surprise/tension JSON
```

Phase C 研究验收：

- `confirmed` 只 L3；没有 L3 时写空并说明；
- `triangulated` 只 L2 且独立 lineage>=2；没有时写空并登记 `B-*`/债务，禁止凑数；
- `frontier` 至少记录一条下一步最小判决实验，不要求数据支持；
- `contradictions` 没有时写空并明示“未发现”，禁止虚构；
- `surprise_rounds` 必须符合五类触发器与 2 轮/新证据规则；
- 不得把 P2 sham 数值直接搬入 P8。

---

## 11. 待 Sponsor 决策

1. `philosopher-v8` 默认仅 `exploratory_open`，还是允许 `locked_decision` 直接使用？（policy 已 `enabled:true`，正式使用由 governance `sponsor_approval_ref`）
2. L2 `post_freeze_exploratory` 是否允许进入 `triangulated/frontier`（建议允许，但不得进 `confirmed`）；
3. `TOOL-0005` 是否接受“无逐点 SE 只给 frontier”的软降级；
4. Clerk 是否可用低成本模型；是否要求与 Philosopher 不同 provider；
5. 是否正式取消 C-2 击杀率晋级门（建议取消，仅描述）；
6. L3 holdout 的时序证据是否接受 `sources.fetched_at/recon.inspected_at/H.generated_at`（不引入 access-log）。

---

## 12. 风险

| 风险 | 缓解 |
|---|---|
| L2 洗白 | `max_composite_tier=L2` + V8-05/07/30 |
| Clerk 篡改 | receipt/ack + numeric anchors + V8-09/23/24 |
| 同源回声室 | 派生 lineage + max(logBF) + V8-06 |
| 死磕无限 | 2 轮 + 新证据 + V8-13/14 |
| BR 归零 | `imported_prediction` 保留、`PR-*` 可选 + V8-27 |
| shape p-hacking | 曲线族/窗口/切点 + 软降级 |
| 模型同质化 | C-10 + Gadfly 异构 |
| 历史污染 | policy 分离 + archive 基线 |
| 新 JSON 膨胀 | 只允许 2 张；ARCH-V8-01 检查 |

---

## 13. 结论

v8 的「机器哲人」不是更多的门，而是：
- **哲人不再填 JSON**：只写 `NOTES.md`、观察记录和探针脚本；
- **Clerk 不再只做复制**：它把科学手稿编译成全部契约，并生成可签字的回执；
- **锁 L3 不锁想象力**：冻结后仍可追加 L2 拼图，反常触发五类追问，而不是 Bonferroni 门；
- **触类旁通与非单调不再被额外惩罚**；
- **只新增两张 JSON**：`clerk_manifest.json` 与 `discovery_report.json`。

唯一底线仍是：**弱信号可以被看见，但必须如实挂牌；L3 必须有原始数据、重算哈希、时间时序与独立血统。**
