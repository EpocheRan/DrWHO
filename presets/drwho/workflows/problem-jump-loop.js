/**
 * DrWHO v6.4 · DSH workflow 标准前哨脚本（问题发现内环）
 * 领域构造空间测绘 → J1–J4 四算子先验跳跃 → 零结局全模态表头探路 → 最优跳跃收敛 → 显式臂序与锁前盲审提示。
 *
 * 这是给 DSH `workflow` 工具用的脚本体（judge 不读它）。落盘位置：
 *   presets/drwho/workflows/problem-jump-loop.js
 *
 * v6.4 变化：
 *   - reconPrompt 必须记录 adverse_event_terms_present / outcome_measures_headers / participant_flow_headers；
 *   - selectorPrompt 必须把矩阵写成 schema_version=3 的 explicit arm order + datasets_grouping；
 *   - 该脚本只做 1–6 步；PF 盲审与 freeze-campaign 必须由独立 PreFreezeAuditor/Historian 在脚本外执行。
 *
 * args = {
 *   campaign: "P20-...",
 *   topic: "...",
 *   domain_id: "clinical_rct",
 *   routeA: { provider, model },
 *   routeB: { provider, model },   // 单路由时省略或传 null（board 必须显式声明 degraded_single_model）
 *   cartographerPrompt: "...",     // 产出 map/spaces/SP-*.json 草案（3–5 条正交轴 + 各格覆盖状态）
 *   operatorPrompts: {             // 四个算子各自的先验提示词
 *     J1_crack_refraction: "...",
 *     J2_boundary_bypass: "...",
 *     J3_bridge_projection: "...",
 *     J4_voi_challenger: "..."
 *   },
 *   reconPrompt: "...",            // 只查元数据表头与可用列名；严禁提取逐臂结局计数
 *   selectorPrompt: "..."          // 汇总计算 JumpScore，产出 ledger/jumps/JP-<campaign>.json
 * }
 *
 * 产出约定（与 judge.mjs v6.4 闸门对齐）：
 *   - SP：3–5 条正交轴、每格 status/high_value/summary；高价值未攻格必须能被 C-*.parked 接住；
 *   - JP：≥6 个候选、四算子全覆盖、expected_jump_score = V_voi × S_leverage × P_prior × (F_recon / C_compute)，
 *         选中的主攻问题 F_recon 必须 > 0；
 *   - recon：只写 dataset_id / 总样本量 / 臂标签 / 可用协变量列名 / 术语名 / 门限元数据，
 *         严禁出现逐臂计数、效应量或跨臂方向词（judge 会扫）；v2 还要写
 *         adverse_event_terms_present / outcome_measures_headers / participant_flow_headers（全模态表头）；
 *   - DM：v3 的每个 regime 必须写 dataset_id/exposed_arm/comparator_arm，行必须写 cell_orders；
 *         datasets_grouping 按数据集 100% 交代全部口咽/上消化道术语。
 */

const routeA = args.routeA;
const routeB = args.routeB || args.routeA; // 单路由时显式降级

phase('Stage 1: Domain Construction Space Cartography');
const spaceMap = await agent(args.cartographerPrompt, {
  label: 'SpaceCartographer',
  provider: routeA.provider,
  model: routeA.model,
});

phase('Stage 2: 4-Operator Heterogeneous Prior Jump Generation');
const [j1Crack, j2Bypass, j3Bridge, j4VoI] = await parallel([
  () => agent(`${args.operatorPrompts.J1_crack_refraction}\n\n[构造空间]\n${spaceMap}`, {
    label: 'J1-CrackRefractor',
    provider: routeA.provider,
    model: routeA.model,
  }),
  () => agent(`${args.operatorPrompts.J2_boundary_bypass}\n\n[构造空间]\n${spaceMap}`, {
    label: 'J2-BoundaryBypass',
    provider: routeB.provider,
    model: routeB.model,
  }),
  () => agent(`${args.operatorPrompts.J3_bridge_projection}\n\n[构造空间]\n${spaceMap}`, {
    label: 'J3-BridgeProjector',
    provider: routeB.provider,
    model: routeB.model,
  }),
  () => agent(`${args.operatorPrompts.J4_voi_challenger}\n\n[构造空间]\n${spaceMap}`, {
    label: 'J4-VoIChallenger',
    provider: routeA.provider,
    model: routeA.model,
  }),
]);

phase('Stage 3: Zero-Leak Metadata Reconnaissance (headers only, no outcome counts)');
const reconSnapshot = await agent(
  `${args.reconPrompt}\n\n[候选跳跃问题集]\nJ1:${j1Crack}\nJ2:${j2Bypass}\nJ3:${j3Bridge}\nJ4:${j4VoI}`,
  {
    label: 'ReconScout-MetadataOnly',
    provider: routeA.provider,
    model: routeA.model,
  },
);

phase('Stage 4: Expected JumpScore Pruning & Commitment Selection');
const jumpPortfolio = await agent(
  `${args.selectorPrompt}\n\n[构造空间]\n${spaceMap}\n\n[J1]\n${j1Crack}\n[J2]\n${j2Bypass}\n[J3]\n${j3Bridge}\n[J4]\n${j4VoI}\n\n[表头探路反馈]\n${reconSnapshot}`,
  {
    label: 'JumpSelector',
    provider: routeB.provider,
    model: routeB.model,
  },
);

return {
  campaign: args.campaign,
  degraded_single_model: !args.routeB,
  spaceMap,
  candidates: { j1Crack, j2Bypass, j3Bridge, j4VoI },
  reconSnapshot,
  jumpPortfolio,
};
