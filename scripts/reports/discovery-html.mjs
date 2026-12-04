#!/usr/bin/env node
/**
 * v8 三层发现报告的可读渲染器（PR-13B）。
 *
 * 把 `writing/<campaign>-discovery.json` 渲染成 `writing/<campaign>-discovery.html`
 * ——只读、零依赖、不引入任何新 JSON。HTML 是给人看的投影，不是契约；
 * Judge 只校验 JSON（`drwho.discovery_report.v1`），不校验 HTML。
 *
 * 用法：node scripts/reports/discovery-html.mjs --root <ws> [--out <path>] [--check]
 *   退出码：0 ok / 2 报告缺失或不可解析
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, readJsonSafe } from '../lib.mjs';
import { resolveCliWorkspace } from '../core/workspace.mjs';

export const REPORT_SCHEMA = 'drwho.discovery_report.v1';

function esc(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function tierBadge(tier) {
  const map = { L3: 'l3', L2: 'l2', L1: 'l1', L0: 'l0' };
  return `<span class="tier ${map[tier] || 'l0'}">${esc(tier)}</span>`;
}

function listOrEmpty(items, render) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return '<p class="empty">（本轮为空——没有就写空，禁止凑数）</p>';
  return `<ul>${list.map((item) => `<li>${render(item)}</li>`).join('')}</ul>`;
}

/**
 * 纯函数：discovery report JSON → HTML 字符串。
 */
export function renderDiscoveryReport(report) {
  if (!report || report.schema !== REPORT_SCHEMA) throw new Error('not a drwho.discovery_report.v1 document');
  const confirmed = Array.isArray(report.confirmed) ? report.confirmed : [];
  const triangulated = Array.isArray(report.triangulated) ? report.triangulated : [];
  const frontier = Array.isArray(report.frontier) ? report.frontier : [];
  const contradictions = Array.isArray(report.contradictions) ? report.contradictions : [];
  const rounds = Array.isArray(report.surprise_rounds) ? report.surprise_rounds : [];
  const limitations = Array.isArray(report.limitations) ? report.limitations : [];
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(report.campaign_id)} · 三层发现报告</title>
<style>
:root { color-scheme: light dark; --fg:#1f2328; --muted:#57606a; --line:#d0d7de; --bg:#ffffff; --card:#f6f8fa; }
@media (prefers-color-scheme: dark) { :root { --fg:#e6edf3; --muted:#9198a1; --line:#30363d; --bg:#0d1117; --card:#161b22; } }
body { font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; margin: 0; padding: 2rem; color: var(--fg); background: var(--bg); line-height: 1.55; }
main { max-width: 980px; margin: 0 auto; }
h1 { font-size: 1.6rem; margin: 0 0 .25rem; }
.sub { color: var(--muted); margin: 0 0 1.5rem; }
section { border: 1px solid var(--line); border-radius: 10px; padding: 1rem 1.25rem; margin: 1rem 0; background: var(--card); }
section h2 { font-size: 1.05rem; margin: 0 0 .6rem; }
.tier { display: inline-block; padding: .05rem .45rem; border-radius: 999px; font-size: .78rem; font-weight: 600; border: 1px solid currentColor; }
.l3 { color: #1a7f37; } .l2 { color: #9a6700; } .l1 { color: #0969da; } .l0 { color: #8250df; }
.refs { color: var(--muted); font-size: .85rem; }
.empty { color: var(--muted); font-style: italic; }
table { border-collapse: collapse; width: 100%; font-size: .9rem; }
th, td { border-bottom: 1px solid var(--line); padding: .35rem .4rem; text-align: left; vertical-align: top; }
footer { color: var(--muted); font-size: .8rem; margin-top: 2rem; }
</style>
</head>
<body>
<main>
<h1>${esc(report.campaign_id)} · 三层发现报告</h1>
<p class="sub">discovery_mode = <strong>${esc(report.discovery_mode)}</strong> · schema ${esc(report.schema)} · 由 <code>scripts/reports/discovery-html.mjs</code> 只读渲染</p>

<section>
<h2>L3 · 确证（confirmed，${confirmed.length}）</h2>
${listOrEmpty(confirmed, (c) => `${tierBadge(c.tier)} <strong>${esc(c.claim_id)}</strong> — ${esc(c.statement)}<div class="refs">evidence: ${esc((c.evidence_refs || []).join(', '))} · decision: ${esc(c.decision)}</div>`)}
</section>

<section>
<h2>L2 · 三角互证（triangulated，${triangulated.length}）</h2>
${listOrEmpty(triangulated, (c) => `${tierBadge(c.tier)} <strong>${esc(c.claim_id)}</strong> — ${esc(c.statement)}<div class="refs">independent_lineages=${esc(c.independent_lineages)} · composite=${esc(c.composite_score)} · evidence: ${esc((c.evidence_refs || []).join(', '))}</div>`)}
</section>

<section>
<h2>L0/L1 · 前沿与最小判决实验（frontier，${frontier.length}）</h2>
${listOrEmpty(frontier, (c) => `${tierBadge(c.tier)} <strong>${esc(c.claim_id)}</strong> — ${esc(c.statement)}<div class="refs">minimal_test: ${esc(c.minimal_test)}${c.bridge_ref ? ` · bridge: ${esc(c.bridge_ref)}` : ''}${Array.isArray(c.crack_refs) && c.crack_refs.length ? ` · cracks: ${esc(c.crack_refs.join(', '))}` : ''}</div>`)}
</section>

<section>
<h2>矛盾（contradictions，${contradictions.length}）</h2>
${listOrEmpty(contradictions, (c) => `<strong>${esc(c.id)}</strong> — ${esc(c.statement)}<div class="refs">refs: ${esc((c.refs || []).join(', '))}</div>`)}
</section>

<section>
<h2>惊奇回旋（surprise_rounds，最多 2 轮且每轮必须有新证据）</h2>
${rounds.length === 0 ? '<p class="empty">（本轮没有触发惊奇）</p>' : `<table><thead><tr><th>round</th><th>triggers</th><th>new sources</th><th>new contrasts</th><th>decision</th><th>reason</th></tr></thead><tbody>${rounds.map((r) => `<tr><td>${esc(r.round)}</td><td>${esc((r.trigger_refs || []).join(', '))}</td><td>${esc((r.new_sources || []).join(', '))}</td><td>${esc((r.new_contrasts || []).join(', '))}</td><td>${esc(r.decision)}</td><td>${esc(r.reason)}</td></tr>`).join('')}</tbody></table>`}
</section>

<section>
<h2>局限（limitations）</h2>
${listOrEmpty(limitations, (l) => esc(l))}
</section>

<footer>这是给人看的投影，不是契约。Judge 只校验 <code>${esc(report.schema)}</code> JSON；L2 永远不进 confirmed，L3 必须有一手重算与 notebook 锚点。</footer>
</main>
</body>
</html>
`;
}

export function renderForCampaign(ws, campaignId) {
  const relPath = `writing/${campaignId}-discovery.json`;
  const report = readJsonSafe(path.join(ws, relPath));
  if (!report) throw new Error(`missing or invalid ${relPath}`);
  return { relPath, report, html: renderDiscoveryReport(report) };
}

function main() {
  const args = process.argv.slice(2);
  const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const campaignId = valueOf('--campaign');
  let WS;
  try { WS = resolveCliWorkspace({ rootArg: valueOf('--root'), engineRoot: ROOT }); }
  catch (error) { console.error(`refused: ${error.code || 'workspace_required'}: ${error.message}`); process.exit(2); }
  if (!campaignId) { console.error('usage: node scripts/reports/discovery-html.mjs --root <ws> --campaign <id> [--out <path>] [--check]'); process.exit(2); }
  let rendered;
  try { rendered = renderForCampaign(WS, campaignId); }
  catch (error) { console.error(`refused: ${error.message}`); process.exit(2); }
  const outPath = valueOf('--out') || path.join(WS, 'writing', `${campaignId}-discovery.html`);
  if (args.includes('--check')) {
    if (!fs.existsSync(outPath)) { console.error(`missing rendered report: ${path.relative(WS, outPath)}`); process.exit(2); }
    const current = fs.readFileSync(outPath, 'utf8');
    if (current !== rendered.html) { console.error('rendered discovery report is stale; re-run without --check'); process.exit(2); }
    console.log(`discovery html --check: PASS (${rendered.relPath})`);
    process.exit(0);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, rendered.html, 'utf8');
  console.log(`rendered ${rendered.relPath} -> ${path.relative(WS, outPath)} (${Buffer.byteLength(rendered.html)} bytes)`);
  process.exit(0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main();
