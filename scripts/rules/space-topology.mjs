#!/usr/bin/env node
/** v7 构造空间拓扑守恒（PR-09B）。实施方案 §7.5。纯函数。 */
export class SpaceTopologyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'SpaceTopologyError';
    this.code = code;
  }
}

const sort = (arr) => [...arr].map(String).sort();

export function replaySpaceState(space) {
  const history = Array.isArray(space && space.evolution_log) ? space.evolution_log : [];
  let state = null;
  for (const [i, ev] of history.entries()) {
    if (!ev || typeof ev !== 'object') throw new SpaceTopologyError('space_topology_invalid', `evolution_log[${i}] is not an object`);
    if (!ev.before || !ev.after) throw new SpaceTopologyError('space_topology_invalid', `evolution_log[${i}] needs before/after`);
    const before = { axis_ids: sort(ev.before.axis_ids || []), cell_ids: sort(ev.before.cell_ids || []) };
    const after = { axis_ids: sort(ev.after.axis_ids || []), cell_ids: sort(ev.after.cell_ids || []) };
    if (state) {
      if (JSON.stringify(state) !== JSON.stringify(before)) {
        throw new SpaceTopologyError('space_topology_invalid', `evolution_log[${i}] before-state does not chain from previous after-state`);
      }
    }
    state = after;
  }
  const finalCells = sort((space.cells || []).map((c) => c.cell_id));
  if (state && JSON.stringify(state.cell_ids) !== JSON.stringify(finalCells)) {
    throw new SpaceTopologyError('space_topology_invalid', 'final cells do not match the last evolution state');
  }
  return state || { axis_ids: sort((space.axes || []).map((a) => a.axis_id)), cell_ids: finalCells };
}

export function checkHighValueConservation(space) {
  const history = Array.isArray(space && space.evolution_log) ? space.evolution_log : [];
  const byId = new Map((space && space.cells || []).map((c) => [String(c.cell_id), c]));
  let previous = new Map((space && space.cells || []).map((c) => [String(c.cell_id), c]));
  const errors = [];
  for (const [i, ev] of history.entries()) {
    if (!ev || typeof ev !== 'object') continue;
    const mapping = Array.isArray(ev.cell_mapping) ? ev.cell_mapping : [];
    const mappedFrom = new Set(mapping.map((m) => String(m && m.from)));
    const retired = new Set((Array.isArray(ev.retired_high_value) ? ev.retired_high_value : []).map((x) => String(x && x.cell_id)));
    // 优先使用 before.high_value_cell_ids（显式快照）；否则只能从当前 cells 推断。
    const beforeHigh = Array.isArray(ev.before && ev.before.high_value_cell_ids)
      ? ev.before.high_value_cell_ids.map(String)
      : [...previous.entries()].filter(([, c]) => c && c.high_value === true).map(([id]) => id);
    for (const id of beforeHigh) {
      if (!mappedFrom.has(id) && !retired.has(id)) {
        errors.push(`high_value_cell_evaporated: ${id} disappeared at evolution_log[${i}] without mapping or retirement`);
      }
    }
    if (ev.op === 'axis_rotate') {
      for (const [id, cell] of previous.entries()) {
        if (!mappedFrom.has(id) && !retired.has(id) && history[i].strict !== false) {
          errors.push(`axis_rotate_mapping_incomplete: ${id} has no cell_mapping entry`);
        }
      }
    }
    if (ev.op === 'cell_refine') {
      const parent = String(ev.parent_cell_id || '');
      const children = Array.isArray(ev.child_cell_ids) ? ev.child_cell_ids.map(String) : [];
      const beforeIds = new Set(((ev.before && ev.before.cell_ids) || []).map(String));
      if (!parent || !beforeIds.has(parent)) errors.push(`cell_refine_parent_missing: ${parent}`);
      for (const child of children) {
        if (!byId.has(child) && !(ev.after && (ev.after.cell_ids || []).map(String).includes(child))) {
          errors.push(`cell_refine_child_missing: ${child}`);
        }
      }
    }
    // 更新“当前状态”为 after 中的格子（按 cells 定义重建）
    previous = new Map((ev.after && ev.after.cell_ids || []).map((id) => [String(id), byId.get(String(id)) || { cell_id: String(id), high_value: false }]));
  }
  return errors;
}

export function resolveCell(space, cellId) {
  let target = String(cellId);
  const history = Array.isArray(space && space.evolution_log) ? space.evolution_log : [];
  for (const ev of history) {
    const mapping = Array.isArray(ev && ev.cell_mapping) ? ev.cell_mapping : [];
    const hit = mapping.filter((m) => m && String(m.from) === target);
    if (hit.length === 0) continue;
    const next = hit.map((m) => String(m.to)).filter(Boolean);
    if (next.length === 0) return null;
    target = next[0];
  }
  return (space.cells || []).some((c) => String(c.cell_id) === target) ? target : null;
}
