// Round 25: FULL PROGRESSION VALIDATION harness (committed, reproducible).
// Plays all 19 stages with the REAL game economy and progression rules:
//  - drops only through game.drop() -> charge cap (15) + refill (1 per 2s) respected
//  - the active-coin cap (CONFIG.world.maxCoins) is allowed to refuse drops and is counted
//  - upgrades are bought only with earned cash/gems through game.upgradeMachine /
//    game.upgradePusher / game.upgradeGlobal (greedy, cheapest-first)
//  - a stage ends when state.completed (auto-advance) or the sim cap / stall rule hits
// Records per stage: completed, simSeconds, drops, capRefusals, collected, lost, onBoard,
// progress vs goal, goal source (store-evidenced vs interpolated), cash/gems, upgrades.
//
// Usage: node tools/r25-progression.cjs [--cap 900] [--out docs/r25-progression-report.json]
//        [--stages 1,2,...]   (default all 19)
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS, STAGE_GOALS_EVIDENCED, STAGE_GOALS_ESTIMATED } = require(path.join(REPO, 'js/config.js'));
const { makeGame } = require(path.join(REPO, 'js/game.js'));

const args = process.argv.slice(2);
function argVal(name, dflt) { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; }
const CAP = parseInt(argVal('cap', '900'), 10);          // sim seconds per stage
const OUT = argVal('out', path.join(REPO, 'docs/r25-progression-report.json'));
const STAGES = argVal('stages', LEVELS.map((_, i) => i + 1).join(',')).split(',').map(Number);
const NO_UPGRADES = args.includes('--noupgrades'); // A/B: measure the base machine without purchases
const STALL_NO_COLLECT = 240; // sim seconds without a collection -> suspicious
const STALL_CAP = 120;        // sim seconds at coin cap without a collection -> softlock

function seeded(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x80000000; }; }

(async () => {
  const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
  const engine = await makeEngine(CONFIG);
  const game = makeGame(CONFIG, LEVELS, engine);
  game.loadLevel(0);

  const report = { capSimSeconds: CAP, maxCoins: CONFIG.world.maxCoins, noUpgrades: NO_UPGRADES, stages: [] };
  let lv = 0;
  for (const stageNum of STAGES) {
    game.loadLevel(stageNum - 1, false); // fresh stage (harness isolation per stage)
    game.state.freezeLevel = true; // capture: we advance manually so the completed flag is observable
    Math.random = seeded(0x9e3779b9 + stageNum * 7919);
    const g = game;
    const L = LEVELS[stageNum - 1];
    const rec = {
      stage: stageNum, goal: L.goal,
      goalSource: STAGE_GOALS_EVIDENCED[stageNum] != null ? 'store-evidenced' : (STAGE_GOALS_ESTIMATED.has(stageNum) ? 'interpolated-estimate' : 'extracted-placeholder'),
      machines: L.machines.length, tiers: L.tiers.length,
      completed: false, simSeconds: 0, drops: 0, capRefusals: 0,
      collected: 0, lost: 0, onBoard: 0, progress: 0, cash: 0, gems: 0, upgrades: {},
      stall: null,
    };
    let lastCollect = 0, lastCollected = 0, t = 0;
    const t0 = Date.now();
    while (!g.state.completed && t < CAP * 60) {
      // real charge-limited drop
      if (g.state.charges > 0) {
        if (g.world.coins.length >= CONFIG.world.maxCoins) rec.capRefusals++;
        else if (g.drop()) rec.drops++;
      }
      g.tick(1 / 60);
      t++;
      // greedy upgrade purchases with earned currency every 5 sim-seconds
      if (!NO_UPGRADES && t % 300 === 0) {
        const targets = [];
        for (const m of g.world.machines) targets.push({ kind: 'm', id: m.id, lvl: g.state.upgrades[g.upgradeKey(m.id)] || 0 });
        g.world.tiers.forEach((tt, i) => { if (tt.pusher) targets.push({ kind: 'p', tierIdx: i, id: 'p' + i, lvl: g.state.upgrades[g.upgradeKey('p' + i)] || 0 }); });
        targets.sort((a, b) => (a.lvl - b.lvl) || (a.kind < b.kind ? -1 : 1));
        for (const tg of targets) {
          if (tg.lvl >= CONFIG.machineMaxLevel) continue;
          const ok = tg.kind === 'p' ? g.upgradePusher(tg.tierIdx) : g.upgradeMachine(tg.id);
          if (ok) break; // one purchase per 5s window is enough to observe the economy
        }
        if (g.state.gems >= 3 + (g.state.globalUpgrades.value || 0) * 2) g.upgradeGlobal('value');
      }
      if (g.world.stats.collected !== lastCollected) { lastCollected = g.world.stats.collected; lastCollect = t; }
      // stall / softlock detection
      if (t - lastCollect > STALL_NO_COLLECT * 60) {
        rec.stall = 'no collection for ' + STALL_NO_COLLECT + 's sim (onBoard ' + g.world.coins.length + ')';
        break;
      }
      if (g.world.coins.length >= CONFIG.world.maxCoins - 1 && t - lastCollect > STALL_CAP * 60) {
        rec.stall = 'SOFTLOCK: coin cap ' + CONFIG.world.maxCoins + ' reached, drops refused, no collection for ' + STALL_CAP + 's';
        break;
      }
    }
    rec.completed = g.state.completed;
    rec.simSeconds = +(t / 60).toFixed(1);
    rec.drops = rec.drops;
    rec.collected = g.world.stats.collected;
    rec.lost = g.world.stats.lost;
    rec.onBoard = g.world.coins.length;
    rec.progress = +g.state.progress.toFixed(1);
    rec.cash = +g.state.cash.toFixed(1);
    rec.gems = g.state.gems;
    rec.upgrades = Object.assign({}, g.state.upgrades);
    rec.wallMs = Date.now() - t0;
    report.stages.push(rec);
    console.log(`[r25] Stage ${stageNum} goal=${rec.goal}(${rec.goalSource}) completed=${rec.completed} sim=${rec.simSeconds}s drops=${rec.drops} capRefusals=${rec.capRefusals} collected=${rec.collected} lost=${rec.lost} onBoard=${rec.onBoard} progress=${rec.progress}/${rec.goal} cash=${rec.cash} gems=${rec.gems} upg=${Object.keys(rec.upgrades).length} ${rec.stall ? 'STALL: ' + rec.stall : ''} (${rec.wallMs}ms)`);
    // advance manually (freezeLevel was set): next iteration loadLevel(stageNum) anyway
    lv++;
  }
  report.summary = {
    completed: report.stages.filter((s) => s.completed).map((s) => s.stage),
    stalled: report.stages.filter((s) => !s.completed).map((s) => s.stage),
    capBlocked: report.stages.filter((s) => s.capRefusals > 0).map((s) => s.stage),
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log('[r25] summary:', JSON.stringify(report.summary));
  console.log('[r25] report written to', OUT);
})();
