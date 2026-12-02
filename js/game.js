// Game state: currencies, charges, combo, level progression, upgrades, save/load.
// Economy rules verified against the APK's extracted values (re/dump/).
function makeGame(CONFIG, LEVELS, engine) {
  const SAVE_KEY = 'coindozer-clean-save-v3';

  const state = {
    levelIndex: 0,
    bank: 0, gems: 0, cash: 0,
    charges: CONFIG.spawn.maxCharges,
    refillTimer: 0,
    totalDrops: 0,
    combo: 0, comboTimer: 0,
    progress: 0,
    completed: false,
    freezeLevel: false, // transient: scripted capture must never auto-advance the level
    upgrades: {},       // machineId -> level
    globalUpgrades: { value: 0, refill: 0, capacity: 0, combo: 0 },
    lastSave: Date.now(),
    incomeRate: 0,      // coins/s, measured from recent collections
    recent: [],         // [timestamp, amount]
  };

  let world = null;
  let fxSink = null; // round 21: visual FX hook (collect popups/particles) set by main.js

  function level() { return LEVELS[state.levelIndex]; }

  function upgradeKey(machineId) {
    // machine ids are per-stage indices; scope them by stage so upgrades persist
    // per stage across transitions and save/load without collisions
    return state.levelIndex + ':' + machineId;
  }

  // Round 25: per-type primary effect params (CONFIG.machineUpgradeParams) - see config.js
  function applyMachineLevel(m, lvl) {
    // Clones+scales the machine's effect params so the shared level layout is never
    // mutated; engine.normalizeMachine leaves params === layout params at level 1.
    m.level = lvl;
    if (!m.baseParams) m.baseParams = m.params;
    if (lvl > 1) {
      const f = 1 + (lvl - 1) * (CONFIG.machineEffectPerLevel || 0.2);
      const keys = (CONFIG.machineUpgradeParams && CONFIG.machineUpgradeParams[m.type]) || ['speed'];
      const params = { ...m.baseParams };
      for (const k of keys) {
        if (typeof params[k] !== 'number') continue;
        if (k[0] === '~') params[k] /= f; // '~' = inverse (durations that must shrink)
        else params[k] *= f;
      }
      m.params = params;
    } else {
      m.params = m.baseParams;
    }
  }

  // Round 25: pushers are upgradable in the original (39 PusherInteraction
  // upgradableTargets; Stage 1 reference shows indicators beside both pushers).
  // Effect: SHORTER back-hold (more push cycles per minute). Speed scaling was
  // measured harmful (Stage 10 A/B: 148 losses with, 9 without - the fast plate
  // flings coins off open edges), so speed is deliberately NOT scaled.
  // engine.updatePusher reads p.hold live.
  function applyPusherLevel(tierIdx, lvl) {
    const t = world && world.tiers[tierIdx];
    if (!t || !t.pusher) return;
    const p = t.pusher;
    p.level = lvl;
    if (p.baseHold == null) p.baseHold = p.hold;
    p.hold = p.baseHold / (1 + (lvl - 1) * (CONFIG.pusherEffectPerLevel || 0.25));
  }

  function loadLevel(idx, keepProgress) {
    state.levelIndex = ((idx % LEVELS.length) + LEVELS.length) % LEVELS.length;
    world = engine.createWorld(level());
    // round 24/25: apply this stage's persisted upgrade levels to the fresh world, so
    // displayed levels match actual machine behaviour
    for (const m of world.machines) applyMachineLevel(m, 1 + (state.upgrades[upgradeKey(m.id)] || 0));
    world.tiers.forEach((t, i) => { if (t.pusher) applyPusherLevel(i, 1 + (state.upgrades[upgradeKey('p' + i)] || 0)); });
    if (!keepProgress) { // Round 25: keepProgress=true when restoring a save mid-stage
      state.progress = 0;
      state.completed = false;
    }
    state.freezeLevel = false;
    return world;
  }

  function pickCoinType() {
    // first `guaranteedBronzeCount` drops are bronze (checked before incrementing)
    if (state.totalDrops < level().spawn.guaranteedBronzeCount) return CONFIG.coins[0];
    const total = CONFIG.coins.reduce((s, c) => s + c.weight, 0);
    let r = Math.random() * total;
    for (const c of CONFIG.coins) { r -= c.weight; if (r <= 0) return c; }
    return CONFIG.coins[0];
  }

  function drop() {
    const lv = level();
    const cap = lv.spawn.maxCharges + state.globalUpgrades.capacity * 5;
    if (state.charges <= 0 || !world || world.coins.length >= CONFIG.world.maxCoins) return null;
    if (state.charges >= cap) state.refillTimer = 0;
    state.charges--;
    const def = pickCoinType();
    state.totalDrops++;
    return engine.dropCoin(world, def);
  }

  function comboMult() {
    return 1 + CONFIG.comboStep * Math.max(0, state.combo - 1);
  }

  function collect(coin) {
    const def = CONFIG.coins.find((c) => c.id === coin.type) || CONFIG.coins[0];
    // combo updated before payout; expires during tick
    if (state.comboTimer > 0) { state.combo = Math.min(CONFIG.comboMax, state.combo + 1); }
    else state.combo = 1;
    state.comboTimer = CONFIG.comboWindow;
    let value = def.value * (1 + state.globalUpgrades.value * 0.5) * coin.mult * comboMult();
    if (def.gem) { state.gems += value; return value; }
    // Round 24 currency audit: the extracted CoinCollectorInteraction's collect
    // effect (CurrencyCollectEffect) shows the DOLLAR icon, and Stage 1 (no dollar
    // gate) still shows $ earnings in the original - so ordinary collections pay
    // the $-currency (cash), which is what machine upgrades cost. `bank` is the
    // coin count shown in the bottom-left pill.
    state.cash += value;
    state.bank += 1;
    state.progress += value;
    const now = Date.now();
    state.recent.push([now, value]);
    while (state.recent.length && now - state.recent[0][0] > 10000) state.recent.shift();
    const sum = state.recent.reduce((s, r) => s + r[1], 0);
    state.incomeRate = sum / 10;
    // level completes only on crossing the goal (any progression source, exactly once)
    checkCompletion();
    if (fxSink) { try { fxSink(coin, value); } catch (e) { /* visual only */ } }
    return value;
  }

  // Round 26: centralized stage completion - called after ANY progress source
  // (collect AND DollarGate events), completes exactly once and pays the reward once.
  function checkCompletion() {
    const goal = level().goal;
    if (!state.completed && state.progress >= goal) {
      state.completed = true;
      state.gems += CONFIG.levelRewardGems;
      state.cash += CONFIG.levelRewardCoinBase * (state.levelIndex + 1);
    }
  }

  function tick(dt) {
    // charges refill
    const cap = level().spawn.maxCharges + state.globalUpgrades.capacity * 5;
    if (state.charges < cap) {
      state.refillTimer += dt;
      const interval = Math.max(0.2, level().spawn.refillInterval * Math.pow(0.9, state.globalUpgrades.refill));
      while (state.refillTimer >= interval && state.charges < cap) {
        state.refillTimer -= interval;
        state.charges = Math.min(cap, state.charges + level().spawn.chargesPerRefill);
      }
    }
    // combo expiry
    if (state.comboTimer > 0) {
      state.comboTimer -= dt;
      if (state.comboTimer <= 0) { state.comboTimer = 0; state.combo = 0; }
    }
    if (world) engine.step(world, dt);
    if (world) {
      for (const ev of world.events) {
        if (ev.type === 'collect') collect(ev.coin);
        else if (ev.type === 'dollar') {
          state.cash += ev.amount;
          if (ev.addToProgression) { state.progress += ev.amount; checkCompletion(); } // Round 26: dollar gates can complete a stage too
        }
      }
      world.events.length = 0;
    }
    // level progression: complete on crossing; last level rolls progress over
    const goal = level().goal;
    if (state.completed && !state.freezeLevel) {
      if (state.levelIndex === LEVELS.length - 1) {
        state.progress -= goal; // endless carry-over, no repeated reward
        state.completed = false;
      } else {
        loadLevel(state.levelIndex + 1);
      }
    }
  }

  function upgradeMachine(id) {
    // Round 23/24: machine (interactor) upgrades cost DOLLARS (cash) — the extracted
    // InteractorUpgradeButtonView carries a "Dollar Currency Icon" and every
    // InteractorUpgradeController._currentUpgradeCost in the prefabs is 2.0 (the
    // base; per-level growth is applied by the cost formula). Keyed per stage.
    const key = upgradeKey(id);
    const lvl = (state.upgrades[key] || 0);
    if (lvl >= CONFIG.machineMaxLevel) return false;
    // Round 26: only types present in the APK's upgrade registry are upgradable
    // (gates, dollar gates, spikes, lasers have no InteractorUpgradeController)
    const target = world && world.machines.find((x) => x.id === id);
    if (!target || (CONFIG.upgradableTypes && !CONFIG.upgradableTypes[target.type])) return false;
    const cost = Math.ceil(CONFIG.machineCostBase * Math.pow(CONFIG.machineCostMult, lvl));
    if (state.cash < cost) return false;
    state.cash -= cost;
    state.upgrades[key] = lvl + 1;
    if (world) {
      const m = world.machines.find((x) => x.id === id);
      if (m) applyMachineLevel(m, lvl + 2); // displayed level = stored count + 1
    }
    return true;
  }

  function upgradePusher(tierIdx) {
    // Round 25: pusher (tier dozer) upgrades - same cash cost curve, per-stage key
    // 'p<tierIdx>'. Effect: faster push (applyPusherLevel scales p.speed live).
    const key = upgradeKey('p' + tierIdx);
    const lvl = state.upgrades[key] || 0;
    if (lvl >= CONFIG.machineMaxLevel) return false;
    const cost = Math.ceil(CONFIG.machineCostBase * Math.pow(CONFIG.machineCostMult, lvl));
    if (state.cash < cost) return false;
    state.cash -= cost;
    state.upgrades[key] = lvl + 1;
    if (world) applyPusherLevel(tierIdx, lvl + 2); // displayed level = stored count + 1
    return true;
  }

  function upgradeGlobal(key) {
    const lvl = state.globalUpgrades[key] || 0;
    const cost = 3 + lvl * 2;
    if (state.gems < cost) return false;
    state.gems -= cost;
    state.globalUpgrades[key] = lvl + 1;
    return true;
  }

  function serialize() {
    return {
      v: 3,
      state: {
        levelIndex: state.levelIndex, bank: state.bank, gems: state.gems, cash: state.cash,
        charges: state.charges, refillTimer: state.refillTimer, totalDrops: state.totalDrops,
        combo: state.combo, comboTimer: state.comboTimer, progress: state.progress,
        completed: state.completed, upgrades: state.upgrades, globalUpgrades: state.globalUpgrades,
        lastSave: Date.now(), incomeRate: state.incomeRate,
      },
      world: world ? engine.serialize(world) : null,
    };
  }

  function save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(serialize())); } catch (e) { /* private mode */ }
  }

  function load() {
    let raw = null;
    try { raw = localStorage.getItem(SAVE_KEY); } catch (e) { return false; }
    if (!raw) return false;
    try {
      const data = JSON.parse(raw);
      if (!data || data.v !== 3 || !data.state) return false;
      Object.assign(state, data.state);
      // Round 25 save/load fix: keepProgress preserves mid-stage progress/completed -
      // previously loadLevel() reset them to 0/false, destroying accumulated progress
      loadLevel(state.levelIndex, true);
      if (data.world) engine.restore(world, data.world); // coins restored raw: no respawn clamping
      // offline earnings: incomeRate * elapsed * efficiency, capped; 0 when incomeRate is 0
      const elapsed = Math.min(CONFIG.offlineCapSeconds, Math.max(0, (Date.now() - (state.lastSave || Date.now())) / 1000));
      const gain = (state.incomeRate > 0 ? state.incomeRate : 0) * elapsed * CONFIG.offlineEfficiency;
      state.cash += gain;
      state.offlineGain = gain;
      return true;
    } catch (e) { return false; }
  }

  return {
    state, loadLevel, drop, tick, collect, upgradeMachine, upgradePusher, upgradeGlobal, save, load, serialize,
    setFxSink(fn) { fxSink = fn; },
    get world() { return world; }, comboMult, upgradeKey,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { makeGame };
