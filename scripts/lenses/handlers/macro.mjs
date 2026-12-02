#!/usr/bin/env node
/** macro_accounting lens handlers（PR-08B）。纯函数，只读已落盘工件。 */
export const MACRO_HANDLERS = {
  'macro.identity_closure': {
    version: 1,
    params: { residual_tolerance: { type: 'number', minimum: 1e-12 } },
    run({ passport, result, params }) {
      const findings = [];
      if (!result || typeof result !== 'object') return findings;
      const channels = Array.isArray(result.channels) ? result.channels : null;
      if (!channels) {
        findings.push({ code: 'macro_identity_missing_channels', message: 'accounting identity requires result.channels[] (channel-level components)' });
        return findings;
      }
      const total = Number(result.total);
      if (!Number.isFinite(total)) {
        findings.push({ code: 'macro_identity_missing_total', message: 'accounting identity requires a finite result.total' });
        return findings;
      }
      const sum = channels.reduce((s, c) => s + Number(c && c.value || 0), 0);
      const tolerance = Number(params?.residual_tolerance ?? 1e-6);
      const residual = total - sum;
      if (Math.abs(residual) > tolerance) {
        findings.push({ code: 'macro_identity_not_closed', message: `macro identity not closed: total ${total} != sum ${sum} (residual ${residual} > tolerance ${tolerance})` });
      }
      if (passport && typeof result.denominator_rule === 'string' && passport.denominator_rule !== result.denominator_rule) {
        findings.push({ code: 'macro_denominator_rule_mismatch', message: `result.denominator_rule "${result.denominator_rule}" != passport.denominator_rule "${passport.denominator_rule}"` });
      }
      return findings;
    },
  },
  'macro.stock_flow_guard': {
    version: 1,
    params: {},
    run({ passport, result }) {
      const findings = [];
      const unitDimension = result && result.unit_dimension;
      if (!['stock', 'flow', 'ratio'].includes(String(unitDimension))) {
        findings.push({ code: 'macro_unit_dimension_missing', message: 'accounting results must declare unit_dimension ∈ {stock, flow, ratio}' });
        return findings;
      }
      const numerator = result.numerator_dimension;
      const denominator = result.denominator_dimension;
      if (unitDimension === 'ratio' && numerator && denominator && numerator !== denominator && !result.window_bridge) {
        findings.push({ code: 'macro_stock_flow_mixed', message: `ratio mixes ${numerator} numerator with ${denominator} denominator without a window_bridge (stock/flow may not be silently divided)` });
      }
      if (passport && passport.unit_dimension && passport.unit_dimension !== unitDimension) {
        findings.push({ code: 'macro_unit_dimension_mismatch', message: `passport.unit_dimension "${passport.unit_dimension}" != result "${unitDimension}"` });
      }
      return findings;
    },
  },
};
