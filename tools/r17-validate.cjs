// Round-17 validation harness: identical seeded workloads on the Rapier runtime engine
// (js/engine.js) and the pre-migration cannon-es engine (round-16 backup, passed via
// --cannon <path>). Measures, per stage (1, 12, 14 by default):
//   - initial fill: ticks/drops until the first collection and until steady throughput
//   - steady-state collection throughput (collected per 10s window, last windows)
//   - permanent losses (lost) and exit-edge breakdown
//   - retained coins (on board at end)
//   - inter-tier transitions
//   - physics performance: engine.step wall-time per simulated second, bucketed by
//     on-board coin count, plus a dedicated maxCoins (220) probe
// Usage:
//   node tools/r17-validate.cjs --engine rapier [--cannon /tmp/cannon-eng/engine.js]
//                               [--levels 1,12,14] [--seconds 90] [--dropEvery 6] [--seed 12345]
// Prints one JSON object per (engine, level) plus a summary table. Deterministic: the
// harness seeds Math.random with an LCG before every run, so both engines see the exact
// same spawn jitters.
'use strict';
const path = require('node:path');

const args = process.argv.slice(2);
function arg(name, dflt) {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : dflt;
}
const ENGINE_KIND = arg('engine', 'rapier');
const CANNON_PATH = arg('cannon', null);
const LEVELS_ARG = (arg('levels', '1,12,14')).split(',').map(Number);
const SECONDS = parseInt(arg('seconds', '90'), 10);
const DROP_EVERY = parseInt(arg('dropEvery', '6'), 10);
const SEED = parseInt(arg('seed', '0x2f6e2b1', 16) >>> 0, 10) >>> 0 || 0x2f6e2b1;
const PERF_SECONDS = parseInt(arg('perfSeconds', '10'), 10);

const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS } = require(path.join(REPO, 'js/config.js'));

function seedRng(seed) {
  let s = seed >>> 0;
  Math.random = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x80000000; };
}

async function loadEngine(kind) {
  if (kind === 'rapier') {
    const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
    return makeEngine(CONFIG); // async: Rapier WASM init
  }
  if (kind === 'cannon') {
    if (!CANNON_PATH) throw new Error('--cannon <path-to-round16-engine.js> required for cannon runs');
    const { makeEngine } = require(CANNON_PATH);
    return makeEngine(CONFIG); // sync in the round-16 engine
  }
  throw new Error('unknown engine ' + kind);
}

function runGameplay(engine, levelIdx, seconds, dropEvery, seed) {
  seedRng(seed);
  const W = CONFIG.world;
  const world = engine.createWorld(LEVELS[levelIdx]);
  const trans = {};
  const prev = new Map();
  let drops = 0, firstCollectTick = -1;
  const windows = []; // per 10s: {collected, lost, onBoard, stepMs, ticks}
  let cur = { collected: 0, lost: 0, onBoard: 0, stepMs: 0, ticks: 0 };
  const stepMsByCoins = []; // [onBoard, stepMs, ticks]
  let totalStepMs = 0, totalTicks = 0;
  const ticks = seconds * 60;
  for (let i = 0; i < ticks; i++) {
    if (i % dropEvery === 0 && world.coins.length < W.maxCoins) { engine.dropCoin(world, CONFIG.coins[0]); drops++; }
    const t0 = process.hrtime.bigint();
    engine.step(world, 1 / 60);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    totalStepMs += ms; cur.stepMs += ms;
    stepMsByCoins.push([world.coins.length, ms]);
    totalTicks++; cur.ticks++;
    if (firstCollectTick < 0 && world.stats.collected > 0) firstCollectTick = i;
    for (const c of world.coins) {
      const pt = prev.get(c.id);
      if (pt != null && pt !== c.tier) trans[pt + '->' + c.tier] = (trans[pt + '->' + c.tier] || 0) + 1;
      prev.set(c.id, c.tier);
    }
    if ((i + 1) % 600 === 0) { // close a 10s window
      cur.collected = world.stats.collected; cur.lost = world.stats.lost; cur.onBoard = world.coins.length;
      windows.push(cur); cur = { collected: 0, lost: 0, onBoard: 0, stepMs: 0, ticks: 0 };
    }
  }
  const s = world.stats;
  const evicted = world.events.filter((e) => e.type === 'evict').length;
  // step-time buckets by on-board coin count
  const buckets = {};
  for (const [n, ms] of stepMsByCoins) {
    const b = n < 50 ? '0-49' : n < 100 ? '50-99' : n < 150 ? '100-149' : n < 220 ? '150-219' : '220(max)';
    (buckets[b] = buckets[b] || { ms: 0, ticks: 0 });
    buckets[b].ms += ms; buckets[b].ticks++;
  }
  for (const k of Object.keys(buckets)) buckets[k].msPerSec = +(buckets[k].ms / (buckets[k].ticks / 60)).toFixed(2);
  return {
    level: levelIdx + 1, seconds, dropEvery, drops,
    firstCollectTick, firstCollectSec: firstCollectTick < 0 ? null : +(firstCollectTick / 60).toFixed(2),
    collected: s.collected, lost: s.lost, evicted, onBoard: world.coins.length, breaches: s.breaches,
    exits: s.exits, trans,
    windows: windows.map((w) => ({ collected: w.collected, lost: w.lost, onBoard: w.onBoard, stepMsPerSec: +(w.stepMs / 10).toFixed(2) })),
    steadyCollectedPer10s: windows.slice(-6).map((w) => w.collected),
    accountingExact: s.collected + s.lost + evicted + world.coins.length === drops,
    physMsPerSimSec: +(totalStepMs / seconds).toFixed(2),
    stepBuckets: buckets,
  };
}

function runMaxCoinsPerf(engine, levelIdx, seed) {
  seedRng(seed ^ 0x9e3779b9);
  const W = CONFIG.world;
  const world = engine.createWorld(LEVELS[levelIdx]);
  // freeze the pushers so the board actually accumulates to maxCoins (a sustained
  // dense pile is the worst case for the narrowphase/solver)
  for (let qi = 0; qi < world.tiers.length; qi++) if (engine.setPusher) engine.setPusher(world, qi, false);
  // fill to the max coin count
  let drops = 0;
  for (let i = 0; i < W.maxCoins * 6 && world.coins.length < W.maxCoins; i++) {
    engine.dropCoin(world, CONFIG.coins[0]); drops++;
    engine.step(world, 1 / 60);
  }
  for (let i = 0; i < 120; i++) engine.step(world, 1 / 60); // settle
  const n0 = world.coins.length;
  let totalMs = 0; const ticks = PERF_SECONDS * 60;
  let minCoins = n0, maxCoinsSeen = n0;
  for (let i = 0; i < ticks; i++) {
    const t0 = process.hrtime.bigint();
    engine.step(world, 1 / 60);
    totalMs += Number(process.hrtime.bigint() - t0) / 1e6;
    minCoins = Math.min(minCoins, world.coins.length); maxCoinsSeen = Math.max(maxCoinsSeen, world.coins.length);
  }
  return {
    level: levelIdx + 1, probe: 'maxCoins', coinsAtStart: n0, coinsRange: [minCoins, maxCoinsSeen],
    physMsPerSimSec: +(totalMs / PERF_SECONDS).toFixed(2),
    collectedDuringProbe: world.stats.collected, breaches: world.stats.breaches,
  };
}

(async () => {
  const engine = await loadEngine(ENGINE_KIND);
  const out = { engine: ENGINE_KIND, seed: SEED, world: { maxCoins: CONFIG.world.maxCoins, coinR: CONFIG.world.coinR, coinH: CONFIG.world.coinH, substeps: CONFIG.world.substeps }, runs: [] };
  for (const lv of LEVELS_ARG) {
    const g = runGameplay(engine, lv - 1, SECONDS, DROP_EVERY, SEED);
    const p = runMaxCoinsPerf(engine, lv - 1, SEED);
    out.runs.push({ gameplay: g, maxCoinsPerf: p });
    console.error(`[${ENGINE_KIND}] L${lv} done: collected=${g.collected} lost=${g.lost} onBoard=${g.onBoard} breaches=${g.breaches} physMs/simSec=${g.physMsPerSimSec} maxCoinsPhysMs/simSec=${p.physMsPerSimSec} (coins ${p.coinsAtStart})`);
  }
  console.log(JSON.stringify(out, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
