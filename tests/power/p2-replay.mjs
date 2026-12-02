#!/usr/bin/env node
/** PR-09A P2 功效回放（纯公式夹具，不读研究库、不经过 compiler）。 */
import assert from 'node:assert/strict';
import { sePrior, mde80, powerAtTarget, powerBinary, qnorm, normalCdf } from '../../scripts/power/mde.mjs';

const SEX = sePrior({ metric_kind: 'continuous_mean', n1: 16, n2: 17, sigma_prior: 16 });
assert.ok(Math.abs(SEX - 5.573044368153887) < 1e-12, `SE ${SEX}`);
const MDE = mde80({ metric_kind: 'continuous_mean', n1: 16, n2: 17, sigma_prior: 16 });
assert.ok(Math.abs(MDE - 15.613358721707659) < 1e-9, `MDE ${MDE}`);
const power = powerAtTarget({ theta_target: 2, se: SEX });
assert.ok(Math.abs(power - 0.0648800956) < 5e-6, `power ${power}`);
assert.ok(power < 0.10, 'P2 target must fall under the v7 prune gate (0.10)');
const power20 = powerAtTarget({ theta_target: 20, se: SEX });
assert.ok(Math.abs(power20 - 0.948316) < 5e-6, `power20 ${power20}`);
assert.ok(power20 >= 0.80, 'theta=20 must be power_ok');

// 二分类：H1 标准误（不是 H0 标准误）
const pb = powerBinary({ p0: 0.2, theta_target: 0.15, n1: 100, n2: 100 });
assert.ok(pb > 0.6 && pb < 0.75, `binary power ${pb}`);
assert.ok(Math.abs(normalCdf(qnorm(0.975)) - 0.975) < 1e-6, 'qnorm/normalCdf roundtrip');

console.log(`P2 power replay: SE=${SEX.toFixed(6)} MDE=${MDE.toFixed(6)} power(2)=${power.toFixed(6)} -> pruned; power(20)=${power20.toFixed(6)} -> power_ok`);
console.log('P2 power replay: PASS');
