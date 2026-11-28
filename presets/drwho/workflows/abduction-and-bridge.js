/**
 * DrWHO v6.2 · DSH workflow 标准脚本模板
 * 双模型平行发散溯因 + 盲态跨界架桥 + 合成收敛。
 *
 * 这是给 DSH `workflow` 工具用的脚本体（不是 DrWHO 仓库的判卷脚本，judge 不读它）。
 * 用法：把 args 传进来，在 workflow 工具里直接跑。
 *
 * args = {
 *   campaign: "P19-...",
 *   routeA: { provider, model },        // 例：主模型
 *   routeB: { provider, model },        // 例：第二个家族（若为 null → 走降级单模型）
 *   abducerPrompt: "...",               // 必须包含：只写 hypotheses/drafts/<campaign>/HD-*.json、
 *                                       // 覆盖 mainstream/counter_consensus/unit_shift/artifact_or_selection、
 *                                       // 免锁（不要 falsifier_hash）、不得引用未晋升草稿
 *   blindFingerprintPrompt: "...",      // 必须只给 FP-* 的 relational_signature + structural_claims，
 *                                       // 明确禁止读裂缝原文与原始材料
 *   synthesizerPrompt: "..."            // 汇总去重 → 填 DM-* 判别矩阵（行向量互异 + 至少一对对立）
 * }
 *
 * 产出约定（与本仓库 judge 对齐）：
 *   - 草稿落 hypotheses/drafts/<campaign>/，≥6 条覆盖四槽；
 *   - 矩阵落 hypotheses/matrices/DM-<campaign>.json，draft_count 与真实文件数一致；
 *   - 桥梁落 map/bridges/BR-*.json（≥3 同构 + ≥2 反同构 + 1 新推论），指纹落 map/fingerprints/FP-*.json。
 */

phase('Phase A: heterogeneous divergent abduction + blind bridge');

const routeB = args.routeB || args.routeA; // 单路由时显式降级（board 必须已声明 degraded_single_model）

const [alphaDrafts, betaDrafts, blindBridges] = await parallel([
  () => agent(args.abducerPrompt, {
    label: 'Abducer-A',
    provider: args.routeA.provider,
    model: args.routeA.model,
  }),
  () => agent(args.abducerPrompt, {
    label: 'Abducer-B',
    provider: routeB.provider,
    model: routeB.model,
  }),
  () => agent(args.blindFingerprintPrompt, {
    label: 'BridgeScout-Blind',
    provider: routeB.provider,
    model: routeB.model,
  }),
]);

phase('Phase B: synthesis into a discrimination matrix');

const synthesis = await agent(
  `${args.synthesizerPrompt}\n\nAbducer-A 草稿：\n${alphaDrafts}\n\nAbducer-B 草稿：\n${betaDrafts}\n\n盲态桥：\n${blindBridges}`,
  { label: 'Synthesizer', provider: args.routeA.provider, model: args.routeA.model },
);

return {
  campaign: args.campaign,
  degraded: !args.routeB,
  alphaDrafts,
  betaDrafts,
  blindBridges,
  synthesis,
};
