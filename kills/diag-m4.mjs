#!/usr/bin/env node
/**
 * kills/diag-m4.mjs 鈥?isolate WHY my m4 agreement differs from the reported 0.955:
 * worlds vs transform-RNG vs deletion implementation.
 */
import { R, N_ROWS, BETA1, THRESHOLD, RULES, evaluateWorld, makeRng, generateWorld, deleteRows, mean } from './skeptic-lib.mjs';

/* --- Experimenter's documented generator (for their worlds) --- */
function mb(a) { let s = a >>> 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function sm(x) { x = (x + 0x9e3779b9) | 0; let z = x; z = Math.imul(z ^ (z >>> 16), 0x85ebca6b); z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35); return (z ^ (z >>> 16)) >>> 0; }
const docRng = (s) => mb(sm(s >>> 0));
function genDocWorld(seed, beta1) {
  const rng = docRng(seed);
  const xs = [new Float64Array(N_ROWS), new Float64Array(N_ROWS), new Float64Array(N_ROWS)];
  const y = new Float64Array(N_ROWS);
  let row = 0;
  const normal = () => { const u1 = 1 - rng(); const u2 = rng(); return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); };
  for (let u = 0; u < 200; u++) for (let t = 0; t < 12; t++) {
    const x1 = normal(), x2 = normal(), x3 = normal(), e = normal();
    xs[0][row] = x1; xs[1][row] = x2; xs[2][row] = x3; y[row] = beta1 === 0 ? e : beta1 * x1 + e; row++;
  }
  return { xs, y };
}
function genMyWorld(seed, beta1) { return generateWorld(seed, beta1); }

function m4Stats(worlds, rngFactory, seedFn, nDraws) {
  const base = worlds.map((w) => RULES.bonf3(evaluateWorld(w.xs, w.y)));
  const noiseDisc = base.slice(0, R).filter(Boolean).length;
  const powerDisc = base.slice(R).filter(Boolean).length;
  const agreements = [];
  const flipByKind = [];
  for (let d = 0; d < nDraws; d++) {
    let agree = 0, nf = 0, pf = 0;
    for (let w = 0; w < 2 * R; w++) {
      const g = worlds[w];
      const kindTag = w < R ? 0 : 1;
      const idx = w < R ? w : w - R;
      const keep = deleteRows(rngFactory(seedFn(d, kindTag, idx)), 480);
      const dec = RULES.bonf3(evaluateWorld(g.xs, g.y, keep));
      if (dec === base[w]) agree++; else if (w < R) nf++; else pf++;
    }
    agreements.push(agree / (2 * R));
    flipByKind.push({ draw: d, noiseFlips: nf, powerFlips: pf });
  }
  return { noiseDisc, powerDisc, agreements, flipByKind };
}

const expSeed = 20261121;
const theirWorlds = [];
{
  const nw = [], pw = [];
  for (let i = 0; i < R; i++) {
    nw.push(genDocWorld((expSeed + 100003 * (i + 1)) >>> 0, 0));
    pw.push(genDocWorld((expSeed + 100003 * (i + 1) + 1) >>> 0, BETA1));
  }
  theirWorlds.push(...nw, ...pw);
}
const theirSeeds = (d, kindTag, idx) => (expSeed + 900007 * (idx + 1) + 2 * kindTag + 3 + d * 7919) >>> 0;
const mySeedsSameValues = (d, kindTag, idx) => (expSeed + 900007 * (idx + 1) + 2 * kindTag + 3 + d * 7919) >>> 0;

const theirDocRng2 = m4Stats(theirWorlds, docRng, theirSeeds, 1);
console.log('THEIR worlds + docRng (d=0, their exact seeds):', theirDocRng2.agreements, theirDocRng2.flipByKind, 'baseline noiseDisc/powerDisc', theirDocRng2.noiseDisc, theirDocRng2.powerDisc);

const theirSfc = m4Stats(theirWorlds, makeRng, (d, k, i) => mySeedsSameValues(d, k, i), 30);
const theirDoc30 = m4Stats(theirWorlds, docRng, theirSeeds, 30);
console.log('THEIR worlds + docRng, 30 draws: mean', mean(theirDoc30.agreements), 'min', Math.min(...theirDoc30.agreements), 'max', Math.max(...theirDoc30.agreements), 'd0', theirDoc30.agreements[0]);
console.log('  d=0 breakdown:', theirDoc30.flipByKind[0]);
console.log('THEIR worlds + sfc32, 30 draws: mean', mean(theirSfc.agreements), 'min', Math.min(...theirSfc.agreements), 'max', Math.max(...theirSfc.agreements));
console.log('  d=0 breakdown:', theirSfc.flipByKind[0]);

const myWorlds = [];
{
  const nw = [], pw = [];
  for (let i = 0; i < R; i++) {
    nw.push(genMyWorld((3141592653 + 1000003 * 999 + i * 7919) >>> 0, 0));
    pw.push(genMyWorld((3141592653 + 1000003 * 999 + i * 7919 + 104729) >>> 0, BETA1));
  }
  myWorlds.push(...nw, ...pw);
}
const mySfc = m4Stats(myWorlds, makeRng, (d, k, i) => ((3141592653 + 2000003 * 999 + i * 9001 + k * 300007 + 3 + d * 7919) >>> 0), 30);
console.log('MY worlds + sfc32, 30 draws: mean', mean(mySfc.agreements), 'min', Math.min(...mySfc.agreements), 'max', Math.max(...mySfc.agreements), 'baseline noiseDisc/powerDisc', mySfc.noiseDisc, mySfc.powerDisc);
console.log('  d=0 breakdown:', mySfc.flipByKind[0]);

// sanity: are my generated worlds standard normal? check moments of y and x1
{
  const g = myWorlds[0];
  const n = N_ROWS;
  const my = g.y.reduce((a, b) => a + b, 0) / n;
  const vy = g.y.reduce((a, b) => a + (b - my) ** 2, 0) / n;
  const mx = g.xs[0].reduce((a, b) => a + b, 0) / n;
  const vx = g.xs[0].reduce((a, b) => a + (b - mx) ** 2, 0) / n;
  console.log('my world0 moments: y mean', my.toFixed(4), 'var', vy.toFixed(4), 'x1 mean', mx.toFixed(4), 'var', vx.toFixed(4));
}
// sanity: agreement under a *pure random* deletion vs a *fixed* deletion pattern
{
  const g = theirWorlds[0];
  const base = RULES.bonf3(evaluateWorld(g.xs, g.y));
  const keepFirst = new Int32Array(1920); for (let i = 0; i < 1920; i++) keepFirst[i] = i;
  const keepLast = new Int32Array(1920); for (let i = 0; i < 1920; i++) keepLast[i] = 2400 - 1920 + i;
  console.log('their noise world0 p:', evaluateWorld(g.xs, g.y), 'base', base, 'keepFirst p:', evaluateWorld(g.xs, g.y, keepFirst), 'keepLast p:', evaluateWorld(g.xs, g.y, keepLast));
}

/* ---- where do the flips come from? compare realized |t| band occupancy ---- */
import { slopeT } from './skeptic-lib.mjs';
function tBand(worlds, label) {
  const ts = worlds.map((g) => slopeT(g.xs, g.y));
  const noiseT = ts.slice(0, R).map((t) => Math.max(...t.map(Math.abs)));
  const powerT = ts.slice(R).map((t) => Math.abs(t[0]));
  const band = (arr, lo, hi) => arr.filter((v) => v > lo && v <= hi).length;
  const crit = 2.395661; // two-sided p=0.016667, df=2398
  console.log(`${label}: noise |t|max bands 2.0-2.4:${band(noiseT, 2.0, 2.4)} 2.4-2.7:${band(noiseT, 2.4, 2.7)} >2.7:${band(noiseT, 2.7, 99)}`);
  console.log(`${label}: power |t1| bands 2.0-2.4:${band(powerT, 2.0, 2.394)} 2.394-2.7:${band(powerT, 2.394, 2.7)} 2.7-3.0:${band(powerT, 2.7, 3.0)} =>0.8*sqrt(Sxx) mean`, (powerT.reduce((a, b) => a + b, 0) / R).toFixed(3));
  return { noiseT, powerT };
}
tBand(theirWorlds, 'THEIR');
tBand(myWorlds, 'MINE ');

/* ---- per-world flip probability over 60 deletion draws (my rng) ---- */
function flipFreq(worlds, rngFactory, seedFn, draws) {
  const base = worlds.map((g) => RULES.bonf3(evaluateWorld(g.xs, g.y)));
  const counts = new Array(2 * R).fill(0);
  for (let d = 0; d < draws; d++) {
    for (let w = 0; w < 2 * R; w++) {
      const kindTag = w < R ? 0 : 1;
      const idx = w < R ? w : w - R;
      const keep = deleteRows(rngFactory(seedFn(d, kindTag, idx)), 480);
      if (RULES.bonf3(evaluateWorld(worlds[w].xs, worlds[w].y, keep)) !== base[w]) counts[w]++;
    }
  }
  const freq = counts.map((c) => c / draws);
  const any = freq.filter((f) => f > 0.02).length;
  const high = freq.filter((f) => f > 0.5).length;
  const noiseHigh = freq.slice(0, R).filter((f) => f > 0.5).length;
  const powerHigh = freq.slice(R).filter((f) => f > 0.5).length;
  console.log(`flip frequencies over ${draws} draws: worlds with freq>0.02: ${any}, >0.5: ${high} (noise ${noiseHigh}, power ${powerHigh}), mean freq ${(freq.reduce((a, b) => a + b, 0) / (2 * R)).toFixed(4)} => expected agreement`, (1 - freq.reduce((a, b) => a + b, 0) / (2 * R)).toFixed(4));
  return freq;
}
const fTheir = flipFreq(theirWorlds, docRng, theirSeeds, 60);
const mySeeds = (d, kindTag, idx) => ((3141592653 + 2000003 * 999 + idx * 9001 + kindTag * 300007 + 3 + d * 7919) >>> 0);
const fMine = flipFreq(myWorlds, makeRng, mySeeds, 60);
console.log('their top flip worlds:', fTheir.map((f, i) => [i, f]).filter(([, f]) => f > 0.5).slice(0, 25));
console.log('mine  top flip worlds:', fMine.map((f, i) => [i, f]).filter(([, f]) => f > 0.5).slice(0, 40));
