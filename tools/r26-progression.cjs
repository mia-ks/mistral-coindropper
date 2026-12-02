// Round 26: progression harness v2 (committed, reproducible).
// Plays stages with the REAL game economy and progression rules and CLASSIFIES each
// stage as one of:
//   completed               - state.completed became true (goal crossed exactly once)
//   timeout-progressing     - sim cap hit but collections were still happening and
//                             progress > 0 (e.g. Stage 9 at 90.5% with 0 losses is NOT
//                             broken merely because the test expired)
//   no-collection-stall     - no collection for --stallNoCollect sim-seconds
//   cap-softlock            - coin cap reached, drops refused, no collection for
//                             --stallCap sim-seconds (sustained saturation)
//
// Modes:
//   isolated (default): each stage run independently with DOCUMENTED starting
//     resources: charges = spawn.maxCharges (15), cash = 0, gems = 0, upgrades = {}
//     (per-stage upgrade keys cleared), progress = 0.
//   --campaign: one genuinely sequential run - loadLevel(idx) WITHOUT freezeLevel so
//     tick() auto-advances only when a stage completes; records are segmented by
//     state.levelIndex, so the campaign CANNOT advance past an incomplete stage.
//
// Determinism: --seeds N runs the whole suite with N different seeds (LCG), reported
// per seed. --noupgrades runs the A/B without any purchases. Drop attempts are
// throttled to --tapHz per sim-second (realistic player input), and REFUSED attempts
// (no charges, or coin cap reached) are counted, not every frame.
//
// L14 saturation metrics per stage: maxOnBoard, timeAtCap (sim-seconds at coin cap),
// capRefusals.
//
// Usage: node tools/r26-progression.cjs [--cap 900] [--stages 1,2,..] [--seeds 1]
//        [--noupgrades] [--tapHz 2] [--campaign] [--out docs/r26-progression-report.json]
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS, STAGE_GOALS_EVIDENCED, STAGE_GOALS_ESTIMATED } = require(path.join(REPO, 'js/config.js'));
const { makeGame } = require(path.join(REPO, 'js/game.js'));

const args = process.argv.slice(2);
function argVal(name, dflt) { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; }
const CAP = parseInt(argVal('cap', '900'), 10);            // sim seconds per stage
const OUT = argVal('out', path.join(REPO, 'docs/r26-progression-report.json'));
const STAGES = argVal('stages', LEVELS.map((_, i) => i + 1).join(',')).split(',').map(Number);
const SEEDS = parseInt(argVal('seeds', '1'), 10);
const NO_UPGRADES = args.includes('--noupgrades');
const CAMPAIGN = args.includes('--campaign');
const TAP_HZ = parseFloat(argVal('tapHz', '2'));           // player drop-attempt frequency
const STALL_NO_COLLECT = parseInt(argVal('stallNoCollect', '240'), 10);
const STALL_CAP = parseInt(argVal('stallCap', '120'), 10);

function seeded(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x80000000; }; }

function goalSource(stageNum) {
  if (STAGE_GOALS_EVIDENCED[stageNum] != null) return 'store-evidenced';
  if (STAGE_GOALS_ESTIMATED.has(stageNum)) return 'interpolated-estimate';
  return 'extracted-placeholder';
}

// one isolated stage run; returns the record
function runStage(game, engine, stageNum, rand) {
  const g = game;
  g.loadLevel(stageNum - 1, false); // fresh world; resets progress/completed
  g.state.freezeLevel = true; // observe completion without auto-advancing (isolated run)
  // documented starting resources for isolated runs
  g.state.charges = LEVELS[stageNum - 1].spawn.maxCharges;
  g.state.refillTimer = 0;
  g.state.cash = 0; g.state.gems = 0; g.state.bank = 0; g.state.totalDrops = 0;
  for (const k of Object.keys(g.state.upgrades)) if (k.startsWith((stageNum - 1) + ':')) delete g.state.upgrades[k];
  Math.random = rand;
  const L = LEVELS[stageNum - 1];
  const rec = {
    stage: stageNum, goal: L.goal, goalSource: goalSource(stageNum),
    starting: { charges: L.spawn.maxCharges, cash: 0, gems: 0, upgrades: {} },
    classification: null, completed: false, simSeconds: 0, dropAttempts: 0, drops: 0,
    noChargeRefusals: 0, capRefusals: 0, collected: 0, lost: 0, onBoard: 0,
    maxOnBoard: 0, timeAtCap: 0, progress: 0, progressPct: 0, cash: 0, gems: 0,
    upgrades: {}, stall: null,
  };
  let lastCollect = 0, lastCollected = 0, t = 0, tapAcc = 0;
  const t0 = Date.now();
  while (!g.state.completed && t < CAP * 60) {
    // tap-throttled drop attempts at the player's input frequency
    tapAcc += TAP_HZ / 60;
    while (tapAcc >= 1) {
      tapAcc -= 1;
      rec.dropAttempts++;
      if (g.state.charges <= 0) { rec.noChargeRefusals++; continue; }
      if (g.world.coins.length >= CONFIG.world.maxCoins) { rec.capRefusals++; continue; }
      if (g.drop()) rec.drops++;
    }
    g.tick(1 / 60);
    t++;
    if (t % 300 === 0 && !NO_UPGRADES) {
      // greedy cheapest-first upgrade purchases with earned currency
      const targets = [];
      for (const m of g.world.machines) targets.push({ kind: 'm', id: m.id, lvl: g.state.upgrades[g.upgradeKey(m.id)] || 0 });
      g.world.tiers.forEach((tt, i) => { if (tt.pusher) targets.push({ kind: 'p', tierIdx: i, id: 'p' + i, lvl: g.state.upgrades[g.upgradeKey('p' + i)] || 0 }); });
      targets.sort((a, b) => (a.lvl - b.lvl) || (a.kind < b.kind ? -1 : 1));
      for (const tg of targets) {
        if (tg.lvl >= CONFIG.machineMaxLevel) continue;
        const ok = tg.kind === 'p' ? g.upgradePusher(tg.tierIdx) : g.upgradeMachine(tg.id);
        if (ok) break;
      }
      if (g.state.gems >= 3 + (g.state.globalUpgrades.value || 0) * 2) g.upgradeGlobal('value');
    }
    if (g.world.stats.collected !== lastCollected) { lastCollected = g.world.stats.collected; lastCollect = t; }
    if (g.world.coins.length >= CONFIG.world.maxCoins) rec.timeAtCap += 1 / 60;
    rec.maxOnBoard = Math.max(rec.maxOnBoard, g.world.coins.length);
    if (t - lastCollect > STALL_NO_COLLECT * 60 && g.world.coins.length < CONFIG.world.maxCoins - 1) {
      rec.stall = 'no-collection-stall: no collection for ' + STALL_NO_COLLECT + 's sim (onBoard ' + g.world.coins.length + ')';
      break;
    }
    if (g.world.coins.length >= CONFIG.world.maxCoins - 1 && t - lastCollect > STALL_CAP * 60) {
      rec.stall = 'cap-softlock: coin cap ' + CONFIG.world.maxCoins + ' saturated, no collection for ' + STALL_CAP + 's';
      break;
    }
  }
  rec.completed = g.state.completed;
  rec.simSeconds = +(t / 60).toFixed(1);
  rec.collected = g.world.stats.collected;
  rec.lost = g.world.stats.lost;
  rec.onBoard = g.world.coins.length;
  rec.progress = +g.state.progress.toFixed(1);
  rec.progressPct = +(100 * g.state.progress / rec.goal).toFixed(1);
  rec.cash = +g.state.cash.toFixed(1);
  rec.gems = g.state.gems;
  rec.upgrades = Object.assign({}, g.state.upgrades);
  rec.wallMs = Date.now() - t0;
  // classification
  if (rec.completed) rec.classification = 'completed';
  else if (rec.stall && rec.stall.startsWith('cap-softlock')) rec.classification = 'cap-softlock';
  else if (rec.stall) rec.classification = 'no-collection-stall';
  else if (rec.collected > 0 && t - lastCollect <= STALL_NO_COLLECT * 60) rec.classification = 'timeout-progressing';
  else if (rec.collected > 0) rec.classification = 'no-collection-stall';
  else rec.classification = 'no-collection-stall';
  return rec;
}

(async () => {
  const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
  const engine = await makeEngine(CONFIG);
  const report = {
    tool: 'tools/r26-progression.cjs', capSimSeconds: CAP, maxCoins: CONFIG.world.maxCoins,
    tapHz: TAP_HZ, noUpgrades: NO_UPGRADES, campaign: CAMPAIGN, seeds: SEEDS,
    stallRules: { noCollectSec: STALL_NO_COLLECT, capSec: STALL_CAP },
    runs: [],
  };
  for (let seedIdx = 0; seedIdx < SEEDS; seedIdx++) {
    const seed = 0x9e3779b9 + seedIdx * 7919;
    const game = makeGame(CONFIG, LEVELS, engine);
    const run = { seed, stages: [] };
    if (!CAMPAIGN) {
      for (const stageNum of STAGES) {
        const rec = runStage(game, engine, stageNum, seeded(seed + stageNum * 7919));
        run.stages.push(rec);
        console.log(`[r26 s${seedIdx}] Stage ${rec.stage} goal=${rec.goal}(${rec.goalSource}) ${rec.classification} sim=${rec.simSeconds}s attempts=${rec.dropAttempts} drops=${rec.drops} refused(noCharge=${rec.noChargeRefusals},cap=${rec.capRefusals}) collected=${rec.collected} lost=${rec.lost} onBoard=${rec.onBoard} maxOnBoard=${rec.maxOnBoard} timeAtCap=${rec.timeAtCap.toFixed(0)}s progress=${rec.progress}(${rec.progressPct}%) cash=${rec.cash} gems=${rec.gems} upg=${Object.keys(rec.upgrades).length} ${rec.stall ? 'STALL' : ''} (${rec.wallMs}ms)`);
      }
    } else {
      // sequential campaign: no freezeLevel - tick() auto-advances only on completion,
      // so an incomplete stage blocks the campaign. Segment records by levelIndex.
      game.loadLevel(0, false);
      let seg = null;
      let t = 0, tapAcc = 0, lastCollect = 0, lastCollected = 0;
      const openSeg = (idx) => {
        seg = { stage: idx + 1, goal: LEVELS[idx].goal, goalSource: goalSource(idx + 1), classification: null, completed: false, simSeconds: 0, dropAttempts: 0, drops: 0, noChargeRefusals: 0, capRefusals: 0, collected: 0, lost: 0, maxOnBoard: 0, timeAtCap: 0, stall: null };
        prevStatsC = 0; prevStatsL = 0;
      };
      let prevStatsC = 0, prevStatsL = 0;
      openSeg(0);
      Math.random = seeded(seed);
      let halted = false;
      while (t < CAP * 60 * LEVELS.length && !halted) {
        tapAcc += TAP_HZ / 60;
        while (tapAcc >= 1) {
          tapAcc -= 1;
          seg.dropAttempts++;
          if (game.state.charges <= 0) { seg.noChargeRefusals++; continue; }
          if (game.world.coins.length >= CONFIG.world.maxCoins) { seg.capRefusals++; continue; }
          if (game.drop()) seg.drops++;
        }
        const prevIdx = game.state.levelIndex;
        game.tick(1 / 60);
        t++; seg.simSeconds += 1 / 60;
        // per-world stats reset on createWorld; accumulate deltas across stage switches
        const sc = game.world.stats.collected, sl = game.world.stats.lost;
        if (sc >= prevStatsC) seg.collected += sc - prevStatsC; else seg.collected += sc;
        if (sl >= prevStatsL) seg.lost += sl - prevStatsL; else seg.lost += sl;
        prevStatsC = sc; prevStatsL = sl;
        if (t % 300 === 0 && !NO_UPGRADES) {
          const targets = [];
          for (const m of game.world.machines) targets.push({ kind: 'm', id: m.id, lvl: game.state.upgrades[game.upgradeKey(m.id)] || 0 });
          game.world.tiers.forEach((tt, i) => { if (tt.pusher) targets.push({ kind: 'p', tierIdx: i, id: 'p' + i, lvl: game.state.upgrades[game.upgradeKey('p' + i)] || 0 }); });
          targets.sort((a, b) => (a.lvl - b.lvl) || (a.kind < b.kind ? -1 : 1));
          for (const tg of targets) {
            if (tg.lvl >= CONFIG.machineMaxLevel) continue;
            if (tg.kind === 'p' ? game.upgradePusher(tg.tierIdx) : game.upgradeMachine(tg.id)) break;
          }
        }
        if (game.state.levelIndex !== prevIdx) {
          // auto-advanced: previous stage completed exactly once
          seg.completed = true; seg.classification = 'completed';
          seg.progress = LEVELS[prevIdx].goal; seg.progressPct = 100;
          prevStatsC = 0; prevStatsL = 0;
          seg.simSeconds = +seg.simSeconds.toFixed(1);
          run.stages.push(seg);
          console.log(`[r26 s${seedIdx} campaign] Stage ${seg.stage} COMPLETED in ${seg.simSeconds}s drops=${seg.drops} collected=${seg.collected} lost=${seg.lost} capRefusals=${seg.capRefusals}`);
          openSeg(game.state.levelIndex);
          lastCollect = t; lastCollected = game.world.stats.collected;
          continue;
        }
        if (game.world.stats.collected !== lastCollected) { lastCollected = game.world.stats.collected; lastCollect = t; }
        if (game.world.coins.length >= CONFIG.world.maxCoins) seg.timeAtCap += 1 / 60;
        seg.maxOnBoard = Math.max(seg.maxOnBoard, game.world.coins.length);
        if (t - lastCollect > STALL_NO_COLLECT * 60 && game.world.coins.length < CONFIG.world.maxCoins - 1) { seg.stall = 'no-collection-stall'; halted = true; }
        if (game.world.coins.length >= CONFIG.world.maxCoins - 1 && t - lastCollect > STALL_CAP * 60) { seg.stall = 'cap-softlock'; halted = true; }
        if (seg.simSeconds >= CAP) { seg.stall = seg.stall || 'stage-cap'; halted = true; }
      }
      if (seg && run.stages[run.stages.length - 1] !== seg) {
        seg.completed = game.state.completed && game.state.levelIndex === seg.stage - 1;
        seg.progress = +game.state.progress.toFixed(1);
        seg.progressPct = +(100 * game.state.progress / seg.goal).toFixed(1);
        seg.simSeconds = +seg.simSeconds.toFixed(1);
        seg.cash = +game.state.cash.toFixed(1); seg.gems = game.state.gems;
        seg.upgrades = Object.assign({}, game.state.upgrades);
        if (seg.completed) seg.classification = 'completed';
        else if (seg.stall === 'cap-softlock') seg.classification = 'cap-softlock';
        else if (seg.stall === 'no-collection-stall') seg.classification = 'no-collection-stall';
        else if (seg.collected > 0) seg.classification = 'timeout-progressing';
        else seg.classification = 'no-collection-stall';
        run.stages.push(seg);
        console.log(`[r26 s${seedIdx} campaign] HALTED at Stage ${seg.stage}: ${seg.classification} sim=${seg.simSeconds}s progress=${seg.progress}(${seg.progressPct}%) collected=${seg.collected} lost=${seg.lost} capRefusals=${seg.capRefusals} ${seg.stall || ''}`);
      }
      run.haltedAt = run.stages[run.stages.length - 1] && !run.stages[run.stages.length - 1].completed ? run.stages[run.stages.length - 1].stage : null;
    }
    const cls = {};
    for (const s of run.stages) { cls[s.classification] = (cls[s.classification] || []).concat(s.stage); }
    run.summary = {
      byClass: Object.fromEntries(Object.entries(cls).map(([k, v]) => [k, v])),
      completed: run.stages.filter((s) => s.classification === 'completed').map((s) => s.stage),
    };
    report.runs.push(run);
    console.log(`[r26 s${seedIdx}] summary:`, JSON.stringify(run.summary));
  }
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log('[r26] report written to', OUT);
})();
