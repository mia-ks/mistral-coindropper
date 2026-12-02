// browser: LEVEL_LAYOUTS is the global lexical binding from the level_layouts.js classic script
// node: require it
const _LAYOUTS = (typeof module !== 'undefined' && module.exports)
  ? require('./level_layouts.js').LEVEL_LAYOUTS
  : LEVEL_LAYOUTS;

// World constants extracted from the APK (re/dump/levels_final.json):
// coin mesh Cylinder.002 AABB x coin prefab scale, Unity gravity -9.81, maxSpeed 5,
// all positions scaled x10 (LEVEL_LAYOUTS.scale) from Unity level units.
const S = _LAYOUTS.scale;
const BRONZE = _LAYOUTS.coins.BronzeCoin;
const SILVER = _LAYOUTS.coins.SilverCoin;
const GOLD = _LAYOUTS.coins.GoldCoin;
const GEM = _LAYOUTS.coins.GemCoin;

const CONFIG = {
  world: {
    scale: S,
    coinR: BRONZE.diameter / 2,          // 0.4338
    coinH: BRONZE.height,                // 0.1589
    gravity: 98.1,                       // -9.81 * S
    maxSpeed: 50,                        // maxSpeed 5 * S
    maxCoins: 220,
    substeps: 4, // h=1/240 at 60fps: maxSpeed 50 -> 0.21/step < thinnest collider 0.35 (no tunneling)
    pairPasses: 4,
    wallRestitution: 0.25,
    floorDamping: 0.995,
    killMargin: 6,                       // below collector bottom
    snap: 0.05,
  },
  coins: [
    { id: 0, name: 'Bronze', value: BRONZE.fields.value, weight: BRONZE.fields.spawnWeight, color: 0xff9f1a, rim: 0xb25e00, symbol: '\u2605' },
    { id: 1, name: 'Silver', value: SILVER.fields.value, weight: SILVER.fields.spawnWeight, color: 0xd8dde6, rim: 0x8f97a6, symbol: 'S' },
    { id: 2, name: 'Gold', value: GOLD.fields.value, weight: GOLD.fields.spawnWeight, color: 0xffd24a, rim: 0xb8860b, symbol: 'G' },
    { id: 3, name: 'Gem', value: GEM.fields.value, weight: 0, color: 0x4ad6ff, rim: 0x1a7fa8, symbol: '\u25c6', gem: true },
  ],
  // CoinSpawnController fields (per level, defaults from Level 1)
  spawn: { maxCharges: 15, refillInterval: 2.0, chargesPerRefill: 1, guaranteedBronzeCount: 10 },
  goal: 100, // Level.targetCoins
  gemInterval: 40,
  levelRewardGems: 5,
  levelRewardCoinBase: 50,
  comboWindow: 3.0,
  comboMax: 20,
  comboStep: 0.1,
  offlineCapSeconds: 8 * 3600,
  offlineEfficiency: 0.5,
  machineCostBase: 2,
  machineCostMult: 1.6,
  machineMaxLevel: 10,
  machineEffectPerLevel: 0.2,
  pusherEffectPerLevel: 0.25, // pusher upgrade shortens backHoldDuration by this fraction per level
  // Round 25: per-type upgrade effects. The original's InteractorUpgradeController
  // targets include PusherInteraction (39 upgradable pushers - the Stage 1 reference
  // shows upgrade indicators beside BOTH pushers), so pushers are upgradable too.
  // Exact per-level magnitudes live in the UpgradeStats SO (not extractable from the
  // bundle), so each type scales its PRIMARY effect parameter - the one the original
  // tunes for that machine - rather than a generic list. Pusher upgrades scale push
  // speed (faster coin transfer off the tier).
  machineUpgradeParams: {
    // Round 25 A/B (tools/r25-progression.cjs): scaling pusher SPEED is harmful -
    // Stage 10 with speed-upgrades lost 148 coins vs 9 without (fast plate flings
    // coins off the open edges). The beneficial pusher upgrade is a SHORTER back
    // hold (more push cycles per minute, same plate velocity) -> see pusherHoldPerLevel.
    Pusher: ['__hold__'],
    ConveyorBelt: ['speed'],
    Fan: ['speed'],
    TeslaCoil: ['maxHopDistance', 'shockwaveMultiplier'],
    Magnet: ['attractMultiplier'], // note: 'r' only sizes the zone at creation; not scaled
    MovingMagnet: ['attractMultiplier'],
    Portal: ['pullDuration'],
    MultiplyingGate: ['multiplier'],
    DollarGate: ['cashAmount'],
    MovingPlatform: ['travelDuration'],
    Laser: ['maxLength'],
    Spike: [],
  },
  // Per-machine-type defaults; every per-instance value extracted from the prefab
  // overrides these (see buildLevels). Lengths are in Unity units and get xS below.
  machineTypes: {
    ConveyorBelt:     { label: 'Conveyor',        direction: 2, speed: 2 },
    Fan:              { label: 'Air Blower',      speed: 10, pushMultiplier: 3, r: 4.5 },
    Magnet:           { label: 'Magnet',          speed: 0.55, attractionDuration: 2, slideDuration: 1, hiddenDuration: 3, attractMultiplier: 30, r: 4.5 },
    MovingMagnet:     { label: 'Moving Magnet',   speed: 0.55, attractionDuration: 2, travelDuration: 4, stayDuration: 1.5, attractMultiplier: 25, r: 4.5 },
    TeslaCoil:        { label: 'Tesla Coil',      speed: 2, interval: 1.2, firstPulseDelay: 1, maxHopDistance: 1, liftRatio: 0.15, r: 3 },
    Portal:           { label: 'Portal',          pullDuration: 0.4, duration: 1.15, hiddenDuration: 3, r: 2.5 },
    MultiplyingGate:  { label: 'x2 Gate',         multiplier: 2 },
    DollarGate:       { label: '$ Gate',          cashAmount: 1, addToProgression: 1 },
    Spike:            { label: 'Spikes',          r: 2.5 },
    MovingPlatform:   { label: 'Mover',           travelDuration: 4, stayDuration: 5, dropHoldDuration: 1 },
    Laser:            { label: 'Laser',           maxLength: 0.45, emitterCount: 5, emitterSpacing: 0.115, onDuration: 6, offDuration: 3 },
  },
};

// Length-valued params (Unity units -> game units xS). Times/durations stay in seconds.
const LENGTH_PARAMS = ['speed', 'maxHopDistance', 'maxLength', 'emitterSpacing', 'r', 'w', 'outOffset'];

function buildLevels() {
  const levels = [];
  const keys = Object.keys(_LAYOUTS.levels).sort((a, b) => parseInt(a.split(' ')[1]) - parseInt(b.split(' ')[1]));
  for (const key of keys) {
    const raw = _LAYOUTS.levels[key];
    const idx = parseInt(key.split(' ')[1]);
    const spawn = { ...CONFIG.spawn, ...(raw.spawn || {}) };
    const tiers = (raw.tiers || []).map((t) => ({
      name: t.name,
      floor: t.floor, // {min:[x,top,z], max:[x,top,z]} world AABB of the platform collider
      walls: t.walls || [], // retaining wall colliders of this tier {go,col,min,max}
      visual: t.visual, // world AABB of the whole tier assembly (solid block extents)
      pusher: t.pusher, // {pos, box:{min,max}, wall, origin, axis, sign, travel, speed, ...}
    }));
    const machines = (raw.machines || []).map((m, i) => {
      const def = CONFIG.machineTypes[m.type] || { label: m.type };
      const params = { ...def, ...(m.params || {}) };
      for (const k of LENGTH_PARAMS) if (typeof params[k] === 'number') params[k] *= S;
      return { id: i, type: m.type, go: m.go, pos: m.pos, yaw: m.yaw || 0, tierName: m.tier, params, box: m.box, exit: m.exit || null, visual: m.visual || null };
    });
    levels.push({
      index: idx,
      // Round 23: the prefab field Level.targetCoins is 100 on EVERY level (placeholder);
      // the real per-stage goals live in the LevelDatabase ScriptableObject (not part of
      // the level prefabs our pipeline dumps). The original's store screenshots show the
      // real targets: St1 300, St5 720, St7 960, St9 1500, St10 2000, St14 3600,
      // St15 3850 (read from each shot's progress bar). Use those where we have
      // evidence; fall back to the extracted field elsewhere.
      goal: STAGE_GOALS[idx] != null ? STAGE_GOALS[idx] : (raw.goal || CONFIG.goal),
      camera: raw.camera, // raw Unity {pos, euler, fov} from LevelCameraBounds
      cameraGL: raw.cameraGL || null, // handedness-converted {pos, quat, fov} for three.js
      meshData: raw.meshData || null, // real exported Unity mesh instances + dozers
      spawn: { pos: spawn.pos, point: spawn.point, maxCharges: spawn.maxCharges, refillInterval: spawn.refillInterval, chargesPerRefill: spawn.chargesPerRefill, guaranteedBronzeCount: spawn.guaranteedBronzeCount },
      collector: raw.collector, // {pos, box:{min,max}}
      bg: raw.bg || null, // {pos, meshSize:[w,h,d]}
      tiers,
      walls: raw.walls || [], // level-level solid colliders (chute walls, base columns)
      spinners: raw.spinners || [], // spinning kinematic platforms (kinematic RB + RotateObject + collider)
      machines,
    });
  }
  return levels;
}

// per-level background gradient top colors, sampled from the original's store
// screenshots (re/refshots) where a stage is shown; default purple otherwise
// store-shot mapping: store-2=St1, store-3=St5, store-4=St7, store-5=St9,
// store-6=St10, store-7=St14, store-8=St15 (top-of-frame background samples)
const BG_TOP = {
  1: [99, 43, 160], 5: [111, 43, 78], 7: [74, 43, 119], 9: [64, 47, 89],
  10: [86, 44, 86], 14: [50, 81, 101], 15: [64, 89, 69],
};
// Per-stage progression goals. The LevelDatabase SO holding the full table is not
// among the dumped level-prefab data (prefab Level.targetCoins is a 100 placeholder
// on every level). The original's store screenshots evidence these real targets
// (progress-bar text read per stage): St1 300, St5 720, St7 960, St9 1500, St10 2000,
// St14 3600, St15 3850. Stages without a reference are log-linearly interpolated
// between the evidenced anchors (rounded to 10) and marked estimated - far better
// than the known-wrong 100, but flagged as estimates in docs/PR.
const STAGE_GOALS_EVIDENCED = { 1: 300, 5: 720, 7: 960, 9: 1500, 10: 2000, 14: 3600, 15: 3850 };
const STAGE_GOALS = {};
const STAGE_GOALS_ESTIMATED = new Set();
{
  const anchors = Object.entries(STAGE_GOALS_EVIDENCED).map(([n, g]) => [Number(n), g]).sort((a, b) => a[0] - b[0]);
  const N_LEVELS = 19;
  for (let n = 1; n <= N_LEVELS; n++) {
    if (STAGE_GOALS_EVIDENCED[n] != null) { STAGE_GOALS[n] = STAGE_GOALS_EVIDENCED[n]; continue; }
    let a = anchors[0], b = anchors[anchors.length - 1];
    for (let i = 0; i < anchors.length - 1; i++) {
      if (n >= anchors[i][0] && n <= anchors[i + 1][0]) { a = anchors[i]; b = anchors[i + 1]; break; }
    }
    if (n < anchors[0][0]) { a = anchors[0]; b = anchors[1]; }
    if (n > anchors[anchors.length - 1][0]) { a = anchors[anchors.length - 2]; b = anchors[anchors.length - 1]; }
    const t = (n - a[0]) / Math.max(1e-9, b[0] - a[0]);
    const g = Math.exp(Math.log(a[1]) * (1 - t) + Math.log(b[1]) * t);
    STAGE_GOALS[n] = Math.round(g / 10) * 10;
    STAGE_GOALS_ESTIMATED.add(n);
  }
}

const LEVELS = buildLevels();
for (const lv of LEVELS) {
  const t = BG_TOP[lv.index] || [138, 99, 240];
  lv.bgTop = t;
  lv.bgBottom = t.map((v) => Math.round(v * 0.42));
}

if (typeof module !== 'undefined' && module.exports) module.exports = { CONFIG, LEVELS, STAGE_GOALS, STAGE_GOALS_EVIDENCED, STAGE_GOALS_ESTIMATED };
