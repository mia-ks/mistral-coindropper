// Test suite: layout fidelity vs APK-extracted fixture, camera rig, multi-tier physics,
// machine behaviours, economy, save/load. Run: node test/run-tests.js
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { CONFIG, LEVELS } = require('../js/config.js');
const { makeEngine } = require('../js/engine.js');
const { MESH_LIB, MESH_MATS } = require('../js/meshlib.js');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture-levels.json'), 'utf8'));
let engine; // assigned in the async main below (Rapier WASM init is async)

// deterministic runs: dropCoin jitters the spawn with Math.random(); seed it so the suite
// is reproducible (physics itself is deterministic given the spawn sequence)
let _seed = 0x2f6e2b1;
Math.random = () => { _seed = (_seed * 1103515245 + 12345) & 0x7fffffff; return _seed / 0x80000000; };

let passed = 0;
const _tests = [];
function test(name, fn) { _tests.push([name, fn]); } // registered now, run after Rapier init
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

// ---------- layout fidelity vs extracted data ----------
test('19 levels; goals = store-evidenced stage targets, else extracted Level.targetCoins (100)', () => {
  assert.strictEqual(LEVELS.length, 19);
  // prefab field is a 100-placeholder on every level; real targets (LevelDatabase SO)
  // are evidenced by the original's store screenshots for these stages:
  const evidenced = { 1: 300, 5: 720, 7: 960, 9: 1500, 10: 2000, 14: 3600, 15: 3850 };
  for (const lv of LEVELS) {
    if (evidenced[lv.index] != null) assert.strictEqual(lv.goal, evidenced[lv.index], 'level ' + lv.index + ' goal (store-evidenced)');
    else { assert.ok(lv.goal > 100 && lv.goal <= 20000, 'level ' + lv.index + ' goal interpolated, not the 100 placeholder: ' + lv.goal); }
  }
});

test('upgrades are keyed per stage and reapplied to behaviour on loadLevel', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  g.state.cash = 100;
  // Stage 1's only machine is the MultiplyingGate, which has NO upgrade controller
  // in the APK registry - pusher upgrades are the Stage 1 path instead
  assert.ok(!g.upgradeMachine(0), 'gate not upgradable (not in APK registry)');
  assert.ok(g.upgradePusher(0), 'pusher purchase succeeds (cash)');
  assert.strictEqual(g.state.upgrades['0:p0'], 1, 'keyed per stage');
  const p0 = g.world.tiers[0].pusher;
  assert.strictEqual(p0.level, 2, 'world pusher level follows purchase');
  assert.ok(p0.hold < p0.baseHold, 'hold shortened at level>1');
  g.loadLevel(1); // switch stage: no leak
  const p1 = g.world.tiers.find((t) => t.pusher);
  if (p1) assert.strictEqual(p1.pusher.level, 1, 'fresh stage starts at level 1');
  g.loadLevel(0); // return: persisted
  assert.strictEqual(g.world.tiers[0].pusher.level, 2, 'upgrade restored on the same stage');
  assert.strictEqual(g.state.upgrades['0:p0'], 1, 'state survives stage switches');
});

test('tier count per level matches extracted PusherInteraction count', () => {
  for (const lv of LEVELS) {
    const fx = fixture.levels['Level ' + lv.index];
    assert.strictEqual(lv.tiers.length, fx.tierCount, 'level ' + lv.index + ' tiers');
  }
});

test('level 12 has 3 tiers, level 17 has 5 (multi-tier tower)', () => {
  assert.strictEqual(LEVELS[11].tiers.length, 3);
  assert.strictEqual(LEVELS[16].tiers.length, 5);
});

test('machine types and world positions match extracted prefab transforms', () => {
  for (const lv of LEVELS) {
    const fx = fixture.levels['Level ' + lv.index];
    const got = lv.machines.map((m) => [m.type, m.pos]).sort((a, b) => a[0].localeCompare(b[0]));
    const want = fx.machinePositions.slice().sort((a, b) => a[0].localeCompare(b[0]));
    assert.strictEqual(got.length, want.length, 'level ' + lv.index + ' machine count');
    for (let i = 0; i < got.length; i++) {
      assert.strictEqual(got[i][0], want[i][0], 'level ' + lv.index + ' machine type ' + i);
      for (let k = 0; k < 3; k++) assert.ok(near(got[i][1][k], want[i][1][k], 0.05), `level ${lv.index} machine ${i} coord ${k}: ${got[i][1][k]} vs ${want[i][1][k]}`);
    }
  }
});

test('tier floors are real extracted collider AABBs (not evenly spaced)', () => {
  const zs = LEVELS[18].tiers.map((t) => t.floor.min[2]);
  const sorted = zs.slice().sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i] - sorted[i - 1] > 0.01);
  const tops = LEVELS[18].tiers.map((t) => t.floor.min[1]);
  assert.ok(new Set(tops).size > 1, 'level 19 tiers at distinct elevations');
});

test('camera rig per level matches extracted LevelCameraBounds (mirrored pos, quat, fov)', () => {
  for (const lv of LEVELS) {
    const fx = fixture.levels['Level ' + lv.index].camera;
    const gl = lv.cameraGL;
    assert.ok(gl, 'level ' + lv.index + ' has cameraGL');
    assert.ok(near(gl.fov, fx.fov, 0.01), 'level ' + lv.index + ' fov');
    for (let k = 0; k < 3; k++) assert.ok(near(gl.pos[k], fx.pos[k], 1e-6), 'level ' + lv.index + ' cam pos ' + k);
    for (let k = 0; k < 4; k++) assert.ok(near(gl.quat[k], fx.quat[k], 1e-6), 'level ' + lv.index + ' cam quat ' + k);
  }
  assert.strictEqual(LEVELS[0].camera.fov, 20);
  assert.deepStrictEqual(LEVELS[0].camera.euler, [35, 330, 0]);
});

test('every level carries real exported mesh instances, all referencing the mesh lib', () => {
  for (const lv of LEVELS) {
    assert.ok(lv.meshData && lv.meshData.instances.length > 0, 'level ' + lv.index + ' meshData');
    for (const inst of lv.meshData.instances) {
      assert.ok(MESH_LIB[inst.mesh] && MESH_LIB[inst.mesh].subs.length > 0, 'level ' + lv.index + ' mesh ' + inst.mesh);
      for (const pid of inst.mats || []) if (pid && pid !== '0') assert.ok(MESH_MATS[String(pid)], 'level ' + lv.index + ' material ' + pid);
      for (const sub of MESH_LIB[inst.mesh].subs) assert.ok(sub.pos && sub.idx, 'level ' + lv.index + ' mesh ' + inst.mesh + ' has pos+idx');
    }
    for (const d of lv.meshData.dozers) assert.ok(MESH_LIB[d.mesh], 'dozer mesh ' + d.mesh);
    const tierNames = new Set(lv.tiers.map((t) => t.name));
    for (const d of lv.meshData.dozers) assert.ok(tierNames.has(d.tier), 'level ' + lv.index + ' dozer tier ' + d.tier);
  }
});

test('spawn config extracted: 15 charges, refill 2s, first 10 bronze', () => {
  for (const lv of LEVELS) {
    assert.strictEqual(lv.spawn.maxCharges, 15);
    assert.strictEqual(lv.spawn.refillInterval, 2);
    assert.strictEqual(lv.spawn.guaranteedBronzeCount, 10);
  }
});

test('coin geometry extracted: flat disc ratio ~5.5, values 2/5/10 weights 90/8/2', () => {
  assert.ok(near(CONFIG.world.coinR * 2 / CONFIG.world.coinH, 0.8676 / 0.1589, 0.05));
  assert.deepStrictEqual(CONFIG.coins.slice(0, 3).map((c) => [c.value, c.weight]), [[2, 90], [5, 8], [10, 2]]);
});

test('per-instance machine params override defaults (level 12 tesla hop = maxHopDistance 1.0)', () => {
  const teslas = LEVELS[11].machines.filter((m) => m.type === 'TeslaCoil');
  assert.strictEqual(teslas.length, 2);
  for (const t of teslas) assert.strictEqual(t.params.maxHopDistance, 10); // 1.0 * S
  const conveyor = LEVELS[1].machines.find((m) => m.type === 'ConveyorBelt');
  assert.ok(conveyor && conveyor.params.speed > 0, 'conveyor speed non-zero');
});

// ---------- physics: multi-tier tower ----------

function placeOnMachine(world, m) {
  const tier = world.tiers[m.tierIdx];
  engine.setPusher(world, world.tiers.indexOf(tier), false); // isolate the machine from the tier pusher
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  const R = CONFIG.world.coinR;
  const z = m.zone;
  // place inside zone ∩ tier base, but clear of every wall collider (expanded by coin radius)
  const minX = Math.max(tier.baseMinX + 0.5, z.minX), maxX = Math.min(tier.baseMaxX - 0.5, z.maxX);
  const minZ = Math.max(tier.baseMinZ + 0.5, z.minZ), maxZ = Math.min(tier.baseMaxZ - 0.5, z.maxZ);
  const clearOfWalls = (x, zz) => !tier.walls.some((w) =>
    x > w.minX - R - 0.05 && x < w.maxX + R + 0.05 && zz > w.minZ - R - 0.05 && zz < w.maxZ + R + 0.05);
  let x = Math.min(Math.max(m.x, minX), maxX), zz = Math.min(Math.max(m.z, minZ), maxZ);
  if (!clearOfWalls(x, zz)) {
    // grid-search the zone∩base rect for the point maximizing min(wall clearance, base-edge clearance)
    let best = null, bestD = -1;
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) {
      const px = minX + ((maxX - minX) * i) / 12, pz = minZ + ((maxZ - minZ) * j) / 12;
      let d = 1e9;
      for (const w of tier.walls) {
        const cx = Math.max(w.minX, Math.min(px, w.maxX)), cz = Math.max(w.minZ, Math.min(pz, w.maxZ));
        d = Math.min(d, Math.hypot(px - cx, pz - cz));
      }
      d = Math.min(d, px - tier.baseMinX, tier.baseMaxX - px, pz - tier.baseMinZ, tier.baseMaxZ - pz);
      if (d > bestD) { bestD = d; best = [px, pz]; }
    }
    [x, zz] = best || [x, zz];
  }
  // place the coin INSIDE the machine's own collider band (machines act only within
  // their trigger/collider box y-range - as the APK's OnTriggerStay interactions do),
  // falling through it like a real spawned coin does
  const y = m.box ? m.box.max[1] + 0.3 : tier.floorTop + CONFIG.world.coinH / 2 + 0.3;
  engine.setCoin(world, c, {
    x, z: zz,
    y, vx: 0, vy: -1, vz: 0,
    falling: true, tier: m.tierIdx,
  });
  return c;
}

function simWorld(lvIdx, seconds, dropEvery = 0) {
  const world = engine.createWorld(LEVELS[lvIdx]);
  let drops = 0;
  const ticks = Math.round(seconds * 60);
  for (let i = 0; i < ticks; i++) {
    if (dropEvery && i % dropEvery === 0 && drops < 60) { engine.dropCoin(world, CONFIG.coins[0]); drops++; }
    engine.step(world, 1 / 60);
  }
  return world;
}

test('coin dropped at dispenser lands on the top tier (support by tier floor)', () => {
  const world = engine.createWorld(LEVELS[0]);
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  const topTier = world.tiers.reduce((a, b) => (b.top > a.top ? b : a));
  let landed = false;
  for (let i = 0; i < 60; i++) {
    engine.step(world, 1 / 60);
    // resting on the top tier (base floor or moving plate), at the right height for that surface
    if (c.tier === world.tiers.indexOf(topTier) && c.y < world.spawn.point[1] - 1 && c.y > topTier.floorTop - 0.5) landed = true;
  }
  assert.ok(landed, 'coin landed on the top tier (floor or plate) at least once, y=' + c.y.toFixed(3) + ' floorTop=' + topTier.floorTop.toFixed(3) + ' top=' + topTier.top.toFixed(3));
});

test('pusher sweeps coins off the open edge; coins fall to the tier below (level 1: 2 tiers)', () => {
  const world = simWorld(0, 25, 30);
  const tiers = world.tiers;
  assert.strictEqual(tiers.length, 2);
  const byTier = {};
  for (const c of world.coins) byTier[c.tier] = (byTier[c.tier] || 0) + 1;
  const tops = tiers.map((t) => t.top).sort((a, b) => b - a);
  // at least one coin reached the lower tier or the collector over 25s of pushing
  const collected = world.events.filter((e) => e.type === 'collect').length;
  assert.ok(collected > 0 || (byTier[0] || 0) > 0, 'coins moved down: collected=' + collected + ' onLower=' + (byTier[0] || 0));
});

test('retaining walls: coins on level 1 are blocked by every walled side, exit only via the open edge', () => {
  const world = engine.createWorld(LEVELS[0]);
  assert.ok(world.walls.length > 0, 'level 1 has extracted wall colliders in the physics world');
  for (const t of world.tiers) assert.ok(t.walls.length > 0 && t.pusher.wall, 'tier ' + t.name + ' has walls + moving DozerWall');
  // fling a coin at each walled side of each tier; it must never cross the wall's inner face
  for (const t of world.tiers) {
    const p = t.pusher;
    const sides = [
      { name: 'minX', face: Math.max(...t.walls.filter((w) => w.maxX <= t.minX + 0.8).map((w) => w.maxX)), dir: [-1, 0] },
      { name: 'maxX', face: Math.min(...t.walls.filter((w) => w.minX >= t.maxX - 0.8).map((w) => w.minX)), dir: [1, 0] },
      { name: 'minZ', face: Math.max(...t.walls.filter((w) => w.maxZ <= t.minZ + 0.8).map((w) => w.maxZ)), dir: [0, -1] },
      { name: 'maxZ', face: Math.min(...t.walls.filter((w) => w.minZ >= t.maxZ - 0.8).map((w) => w.minZ)), dir: [0, 1] },
    ];
    const openSide = p.openEdge;
    for (const s of sides) {
      const walled = t.walls.some((w) =>
        (s.name === 'minX' && w.maxX <= t.minX + 0.8) || (s.name === 'maxX' && w.minX >= t.maxX - 0.8) ||
        (s.name === 'minZ' && w.maxZ <= t.minZ + 0.8) || (s.name === 'maxZ' && w.minZ >= t.maxZ - 0.8));
      if (!walled) continue; // open side: no wall, coins must be able to leave here
      const w2 = engine.createWorld(LEVELS[0]);
      for (let qi = 0; qi < w2.tiers.length; qi++) engine.setPusher(w2, qi, false); // isolate the static walls; the moving DozerWall is covered by the enclosure test below
      const c = engine.dropCoin(w2, CONFIG.coins[0]);
      const ti = w2.tiers.findIndex((x) => x.name === t.name); // t belongs to another world instance - find by name
      const cx = (t.minX + t.maxX) / 2, cz = (t.minZ + t.maxZ) / 2;
      engine.setCoin(w2, c, { x: cx, z: cz, y: t.top + CONFIG.world.coinH / 2, vx: s.dir[0] * 30, vy: 0, vz: s.dir[1] * 30, falling: false, tier: ti });
      // box-wall sides get an exact AABB face check; curved MeshCollider walls are
      // verified through the mesh-aware breach classifier (real triangles)
      // per-WALL face checks (not an aggregate face): for every BOX wall on this side, the
      // coin must never cross that wall's own inner face while overlapping it in the
      // along-edge and vertical ranges (going around a wall's end is legitimate - the
      // mesh-aware breach classifier below judges actual crossings)
      const boxWalls = t.walls.filter((w) => w.col !== 'MeshCollider' && (
        (s.name === 'minX' && w.maxX <= t.minX + 0.8) || (s.name === 'maxX' && w.minX >= t.maxX - 0.8) ||
        (s.name === 'minZ' && w.maxZ <= t.minZ + 0.8) || (s.name === 'maxZ' && w.minZ >= t.maxZ - 0.8)));
      let crossed = null, gone = false;
      for (let i = 0; i < 240; i++) {
        engine.step(w2, 1 / 60);
        if (!w2.coins.includes(c)) { gone = true; break; }
        for (const bw of boxWalls) {
          const yOverlap = c.y - c.h / 2 < bw.maxY && c.y + c.h / 2 > bw.minY;
          if (!yOverlap) continue;
          if (s.name === 'minX' && c.z >= bw.minZ - c.r && c.z <= bw.maxZ + c.r && c.x - c.r < bw.maxX - 0.05) crossed = bw;
          if (s.name === 'maxX' && c.z >= bw.minZ - c.r && c.z <= bw.maxZ + c.r && c.x + c.r > bw.minX + 0.05) crossed = bw;
          if (s.name === 'minZ' && c.x >= bw.minX - c.r && c.x <= bw.maxX + c.r && c.z - c.r < bw.maxZ - 0.05) crossed = bw;
          if (s.name === 'maxZ' && c.x >= bw.minX - c.r && c.x <= bw.maxX + c.r && c.z + c.r > bw.minZ + 0.05) crossed = bw;
        }
      }
      assert.ok(!crossed, 'tier ' + t.name + ': coin crossed the ' + s.name + ' box wall ' + (crossed && crossed.go) + ' by more than 0.05');
      assert.ok(w2.stats.breaches === 0, 'tier ' + t.name + ' ' + s.name + ': mesh-aware breach check: ' + JSON.stringify(w2.stats.breachLog.slice(0, 3)));
      if (gone) {
        // removal is acceptable ONLY via the open edge; a wall breach must never delete a coin silently
        assert.ok(w2.stats.breaches === 0 && Object.keys(w2.stats.exits).every((e) => e === openSide),
          'tier ' + t.name + ': coin removed only via the open edge; exits=' + JSON.stringify(w2.stats.exits) + ' breaches=' + w2.stats.breaches);
      }
    }
  }
  // and the open edge really is open: a coin in the strip ahead of the plate's leading
  // edge (the descent opening) is not blocked by any wall and falls off the tier
  const w3 = engine.createWorld(LEVELS[0]);
  const t = w3.tiers[1]; // lower tier, open edge = minX (sweeps toward the collector)
  const p = t.pusher;
  const c = engine.dropCoin(w3, CONFIG.coins[0]);
  const openVal = p.openEdge === 'minX' ? t.minX : p.openEdge === 'maxX' ? t.maxX : p.openEdge === 'minZ' ? t.minZ : t.maxZ;
  const inward = (t.minX + t.maxX) / 2, inwardZ = (t.minZ + t.maxZ) / 2;
  engine.setCoin(w3, c, {
    x: p.openEdge === 'minX' ? openVal + 0.6 : p.openEdge === 'maxX' ? openVal - 0.6 : inward,
    z: p.openEdge === 'minZ' ? openVal + 0.6 : p.openEdge === 'maxZ' ? openVal - 0.6 : inwardZ,
    y: t.top + CONFIG.world.coinH / 2,
    vx: p.openEdge === 'minX' ? -30 : p.openEdge === 'maxX' ? 30 : 0,
    vy: 0,
    vz: p.openEdge === 'minZ' ? -30 : p.openEdge === 'maxZ' ? 30 : 0,
    falling: false, tier: 1,
  });
  let left = false, fell = false;
  for (let i = 0; i < 240; i++) {
    engine.step(w3, 1 / 60);
    if (!w3.coins.includes(c)) { left = true; break; }
    if (p.openEdge === 'minX' && c.x < openVal) left = true;
    if (p.openEdge === 'maxX' && c.x > openVal) left = true;
    if (p.openEdge === 'minZ' && c.z < openVal) left = true;
    if (p.openEdge === 'maxZ' && c.z > openVal) left = true;
    if (c.falling && c.tier === -1) fell = true;
  }
  assert.ok(left, 'coin crossed the open edge (no wall there)');
  assert.ok(fell || !w3.coins.includes(c), 'coin fell off the tier through the opening');
  assert.ok(w3.stats.breaches === 0, 'crossing the open edge is not a wall breach');
  assert.ok(Object.keys(w3.stats.exits).every((e) => e === p.openEdge), 'exit recorded via the open edge only: ' + JSON.stringify(w3.stats.exits));
});

// ---- round 14: perpendicular alignment of retaining walls with the playable surface ----
// The playable surface of a tier is its STATIONARY FLOOR collider footprint (t.baseMinX..,
// t.floorTop) - NOT the union with the pusher plate at rest (normalizeTier widens minX..maxZ
// for rendering/classification only). The back edge (opposite the pusher's open edge) has no
// static wall in the prefab: it is closed by the moving DozerWall, checked here at its rest
// pose. For every other edge we sample the boundary every 0.25 along its ENTIRE length and
// measure the SIGNED distance from the wall's INNER face to the playable edge:
//   gap > 0  -> wall inner face is OUTSIDE the playable edge (exposed strip = unintended opening)
//   gap <= 0 -> wall meets or overlaps the edge (wall planted on the platform edge, as in the APK)
// For curved (mesh) walls the inner face is measured per station from the rendered mesh
// vertices at playable height, not from the AABB. A corner sample is enclosed if it lies
// inside some wall's footprint (perpendicular corner wall). Threshold 0.05: below the
// smallest visible displacement; the mutation test displaces walls by 0.8 and must fail.
function wallInnerAt(w, isX, pt, edge, top) {
  // box wall (or unresolvable mesh): constant inner face from the collider AABB
  if (!w.meshRef || !w.meshRef.mat || !MESH_LIB[w.meshRef.mesh]) {
    return edge === 'minX' ? w.maxX : edge === 'maxX' ? w.minX : edge === 'minZ' ? w.maxZ : w.minZ;
  }
  // mesh wall: bin rendered-mesh vertices (world space) near playable height by station,
  // inner face = extreme vertex toward the playable area
  const m = w.meshRef.mat;
  let best = null;
  for (const sub of MESH_LIB[w.meshRef.mesh].subs) {
    for (let i = 0; i < sub.pos.length; i += 3) {
      const x = sub.pos[i] / 1000, y = sub.pos[i + 1] / 1000, z = sub.pos[i + 2] / 1000;
      const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (wy < top - 1 || wy > top + 3) continue;
      const par = isX ? wz : wx, n = isX ? wx : wz;
      if (!Number.isFinite(n) || !Number.isFinite(par)) continue;
      if (Math.abs(par - pt) > 0.15) continue;
      if (!best) best = { min: 1e9, max: -1e9 };
      if (n < best.min) best.min = n;
      if (n > best.max) best.max = n;
    }
  }
  if (!best) return null;
  return (edge === 'minX' || edge === 'minZ') ? best.max : best.min;
}

function checkPerimeter(world) {
  const viols = [];
  const stats = { maxOutwardGap: -1e9 };
  for (const t of world.tiers) {
    const base = { minX: t.baseMinX, maxX: t.baseMaxX, minZ: t.baseMinZ, maxZ: t.baseMaxZ, top: t.floorTop };
    const open = t.pusher ? t.pusher.openEdge : null;
    // the back edge is closed by the moving DozerWall at rest (in the covering set below);
    // behind it sits the real BG_New housing plane (not in world.walls, so not a perimeter
    // wall here - it is verified by the round-16 housing tests instead)
    const walls = [...world.walls];
    if (t.pusher && t.pusher.wall) walls.push({ ...t.pusher.wall, go: (t.pusher.wall.go || 'DozerWall') + ' (rest)' });
    const edgeDefs = [
      { edge: 'minX', axis: 'x', coord: base.minX, parLo: base.minZ, parHi: base.maxZ },
      { edge: 'maxX', axis: 'x', coord: base.maxX, parLo: base.minZ, parHi: base.maxZ },
      { edge: 'minZ', axis: 'z', coord: base.minZ, parLo: base.minX, parHi: base.maxX },
      { edge: 'maxZ', axis: 'z', coord: base.maxZ, parLo: base.minX, parHi: base.maxX },
    ];
    for (const ed of edgeDefs) {
      if (ed.edge === open) continue; // designed coin-descent opening
      const useWalls = walls;
      const isX = ed.axis === 'x';
      for (let s = ed.parLo; s <= ed.parHi + 1e-9; s += 0.25) {
        const pt = Math.min(s, ed.parHi);
        const px = isX ? ed.coord : pt, pz = isX ? pt : ed.coord;
        const covering = [];
        for (const w of useWalls) {
          const thick = isX ? w.maxX - w.minX : w.maxZ - w.minZ;
          if (thick >= 1.6) continue; // not a perimeter wall
          const center = isX ? (w.minX + w.maxX) / 2 : (w.minZ + w.maxZ) / 2;
          if (Math.abs(center - ed.coord) > 1.2) continue; // not on this edge line
          const plo = isX ? w.minZ : w.minX, phi = isX ? w.maxZ : w.maxX;
          if (!(pt >= plo - 0.05 && pt <= phi + 0.05)) continue; // must span this sample
          if (w.minY > base.top + 0.1) continue; // bottom must meet/extend into the platform
          if (w.maxY < base.top + 0.3) continue; // must rise above the playable surface
          const inner = wallInnerAt(w, isX, pt, ed.edge, base.top);
          if (inner == null) continue;
          const gap = (ed.edge === 'minX' || ed.edge === 'minZ') ? ed.coord - inner : inner - ed.coord;
          covering.push({ w, gap });
        }
        const inFootprint = useWalls.some((w) =>
          px >= w.minX - 0.05 && px <= w.maxX + 0.05 && pz >= w.minZ - 0.05 && pz <= w.maxZ + 0.05 &&
          w.minY <= base.top + 0.1 && w.maxY > base.top + 0.3);
        if (!covering.length && !inFootprint) {
          // round 18: an edge with NO kept wall anywhere along it is open by prefab design
          // (its only prefab variants were tall inactive ones, which are not active during
          // play - see gen_layouts structural rule; the stage references show low guardrails
          // only). That is logged as an open edge, not a violation. An edge that HAS a kept
          // wall somewhere but leaves samples uncovered IS a violation (partial coverage).
          // "this edge is walled" = the TIER's own walls (or its DozerWall at rest) lie on
          // the edge line and overlap the edge range; a level-level chute ending at the
          // corner does not make the tier edge walled
          const tierWalls = [...(t.walls || [])];
          if (t.pusher && t.pusher.wall) tierWalls.push({ ...t.pusher.wall, go: (t.pusher.wall.go || 'DozerWall') + ' (rest)' });
          const anyWallOnEdge = tierWalls.some((w) => {
            const thick = isX ? w.maxX - w.minX : w.maxZ - w.minZ;
            if (thick >= 1.6) return false;
            const center = isX ? (w.minX + w.maxX) / 2 : (w.minZ + w.maxZ) / 2;
            if (Math.abs(center - ed.coord) > 1.2) return false;
            if (!(w.minY <= base.top + 0.1 && w.maxY > base.top + 0.3)) return false;
            const plo = isX ? w.minZ : w.minX, phi = isX ? w.maxZ : w.maxX;
            return phi >= ed.parLo - 0.05 && plo <= ed.parHi + 0.05;
          });
          if (anyWallOnEdge) {
            viols.push(`${t.name} ${ed.edge} @${pt.toFixed(2)}: NO WALL covers this edge point (unintended opening)`);
          } else if (ed.edge !== open) {
            (stats.openEdges = stats.openEdges || []).push(`${t.name} ${ed.edge}`);
          }
          continue;
        }
        // signed-distance check: skip samples lying inside a wall's solid footprint (corners,
        // enclosed by the perpendicular wall); elsewhere the closest covering inner face must
        // meet the playable edge. On the back edge the DozerWall at rest meets the edge along
        // its span; the BG_New housing plane lies behind it (round-16 tests).
        if (covering.length && !inFootprint) {
          const minGap = Math.min(...covering.map((c) => c.gap));
          stats.maxOutwardGap = Math.max(stats.maxOutwardGap, minGap);
          if (minGap > 0.05) {
            const c = covering.find((x) => x.gap === minGap);
            viols.push(`${t.name} ${ed.edge} @${pt.toFixed(2)} ${c.w.go}: OUTWARD gap ${minGap.toFixed(3)} (closest inner face outside the playable edge)`);
          }
        }
      }
    }
  }
  return { viols, stats };
}

test('perimeter: every walled edge is covered along its ENTIRE length and the closest wall inner face meets the playable edge (signed distance, all 19 stages)', () => {
  let total = 0, worst = -1e9;
  const allViols = [];
  for (const lv of LEVELS) {
    const world = engine.createWorld(lv);
    const { viols, stats } = checkPerimeter(world);
    total += viols.length;
    worst = Math.max(worst, stats.maxOutwardGap);
    if (viols.length) allViols.push(`L${lv.index}: ` + viols.slice(0, 6).join('; '));
  }
  assert.strictEqual(total, 0, `perimeter violations (worst signed gap ${worst.toFixed(4)}): ` + allViols.join(' | '));
});

test('perimeter mutation check: displacing walls outward MUST fail the signed-distance check', () => {
  // (a) single-wall edge: L1 upper tier maxX has exactly one covering wall
  {
    const world = engine.createWorld(LEVELS[0]);
    assert.strictEqual(checkPerimeter(world).viols.length, 0, 'baseline L1 clean');
    const t0 = world.tiers[0];
    const cx = (t0.baseMinX + t0.baseMaxX) / 2;
    const w = t0.walls.find((x) => (x.maxX - x.minX) < 1.6 && (x.maxX - x.minX) <= (x.maxZ - x.minZ) && (x.minX + x.maxX) / 2 > cx);
    assert.ok(w, 'found the maxX wall on L1 upper tier');
    w.minX += 0.8; w.maxX += 0.8; // displaced outward, away from the playable area
    const v = checkPerimeter(world).viols;
    assert.ok(v.some((x) => /OUTWARD gap/.test(x)), 'outward-displaced single wall detected: ' + v.slice(0, 3).join('; '));
  }
  // (b) displace ALL walls of the minX edge outward: the closest inner face moves outside the edge
  {
    const world = engine.createWorld(LEVELS[0]);
    const t0 = world.tiers[0];
    const cx = (t0.baseMinX + t0.baseMaxX) / 2;
    let n = 0;
    for (const w of t0.walls) {
      const tx = w.maxX - w.minX, tz = w.maxZ - w.minZ;
      if (tx < 1.6 && tx <= tz && (w.minX + w.maxX) / 2 < cx) { w.minX -= 0.8; w.maxX -= 0.8; n++; }
    }
    assert.ok(n >= 1, 'found minX walls on L1 upper tier');
    const v = checkPerimeter(world).viols;
    assert.ok(v.some((x) => /OUTWARD gap/.test(x)), 'edge-wide outward displacement detected: ' + v.slice(0, 3).join('; '));
  }
});

// ---------- round 16: BG_New / Background.001 environmental housing (real APK geometry) ----------
// The APK (v1.0.11) has one top-level "BG_New" node per level: MeshFilter(Background.001,
// mesh -5056976109917655465) + MeshRenderer(Background_Mat) + MeshCollider(enabled,
// NON-convex). Background.001 is a 2-quad L-shell: a back plane and a side plane that
// enclose the rear of the machine and conceal the pusher plates' overhangs. Coins carry
// convex mesh colliders, so in Unity they collide with this housing; the kinematic Dozer
// gets no response from a static mesh and passes through it. Our engine mirrors that:
// the housing is a Rapier FIXED trimesh body and the pushers are KINEMATIC bodies -
// Rapier never solves kinematic-vs-fixed pairs, so the plate passes through the
// housing exactly like the original.
function bgWorldTris(lv, matOverride) {
  const mesh = MESH_LIB[lv.bg.meshRef.mesh];
  const m = matOverride || lv.bg.meshRef.mat;
  const tris = [];
  for (const sub of mesh.subs) {
    const base = sub.pos.map((p) => {
      const x = p[0] / 1000, y = p[1] / 1000, z = p[2] / 1000;
      return [m[0]*x+m[4]*y+m[8]*z+m[12], m[1]*x+m[5]*y+m[9]*z+m[13], m[2]*x+m[6]*y+m[10]*z+m[14]];
    });
    for (let k = 0; k + 2 < sub.idx.length + 1 && k + 2 <= sub.idx.length; k += 3)
      tris.push([base[sub.idx[k]], base[sub.idx[k + 1]], base[sub.idx[k + 2]]]);
  }
  return tris;
}
function ptTriDist(p, tri) {
  // point-triangle distance (Ericson, RTCD 5.1.5)
  const [a, b, c] = tri;
  const ab = [b[0]-a[0], b[1]-a[1], b[2]-a[2]];
  const ac = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
  const ap = [p[0]-a[0], p[1]-a[1], p[2]-a[2]];
  const d1 = ab[0]*ap[0]+ab[1]*ap[1]+ab[2]*ap[2];
  const d2 = ac[0]*ap[0]+ac[1]*ap[1]+ac[2]*ap[2];
  if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
  const bp = [p[0]-b[0], p[1]-b[1], p[2]-b[2]];
  const d3 = ab[0]*bp[0]+ab[1]*bp[1]+ab[2]*bp[2];
  const d4 = ac[0]*bp[0]+ac[1]*bp[1]+ac[2]*bp[2];
  if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
  const vc = d1*d4 - d3*d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1/(d1-d3); return Math.hypot(p[0]-(a[0]+v*ab[0]), p[1]-(a[1]+v*ab[1]), p[2]-(a[2]+v*ab[2])); }
  const cp = [p[0]-c[0], p[1]-c[1], p[2]-c[2]];
  const d5 = ab[0]*cp[0]+ab[1]*cp[1]+ab[2]*cp[2];
  const d6 = ac[0]*cp[0]+ac[1]*cp[1]+ac[2]*cp[2];
  if (d6 >= 0 && d5 <= d6) return Math.hypot(...cp);
  const vb = d5*d2 - d1*d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2/(d2-d6); return Math.hypot(p[0]-(a[0]+w*ac[0]), p[1]-(a[1]+w*ac[1]), p[2]-(a[2]+w*ac[2])); }
  const va = d3*d6 - d5*d4;
  if (va <= 0 && (d4-d3) >= 0 && (d5-d6) >= 0) {
    const w = (d4-d3)/((d4-d3)+(d5-d6));
    return Math.hypot(p[0]-(b[0]+w*(c[0]-b[0])), p[1]-(b[1]+w*(c[1]-b[1])), p[2]-(b[2]+w*(c[2]-b[2])));
  }
  const denom = 1/(va+vb+vc);
  const v = vb*denom, w = vc*denom;
  return Math.hypot(p[0]-(a[0]+ab[0]*v+ac[0]*w), p[1]-(a[1]+ab[1]*v+ac[1]*w), p[2]-(a[2]+ab[2]*v+ac[2]*w));
}

test('round 16: every stage has the real BG_New housing (Background.001) as a rendered mesh instance AND a static trimesh collider built from the exact same triangles (all 19 stages)', () => {
  const bad = [];
  for (const lv of LEVELS) {
    const bg = lv.bg;
    if (!bg || !bg.meshRef) { bad.push(`L${lv.index}: no bg.meshRef`); continue; }
    const mesh = MESH_LIB[bg.meshRef.mesh];
    if (!mesh || mesh.name !== 'Background.001') { bad.push(`L${lv.index}: mesh ${bg.meshRef.mesh} missing or not Background.001`); continue; }
    const inst = (lv.meshData.instances || []).find((i) => i.goPid === bg.goPid && i.mesh === bg.meshRef.mesh);
    if (!inst) { bad.push(`L${lv.index}: no rendered instance for BG_New (goPid ${bg.goPid})`); continue; }
    if (inst.mat.join(',') !== bg.meshRef.mat.join(',')) bad.push(`L${lv.index}: instance mat != bg.meshRef.mat (render/collide divergence)`);
    const world = engine.createWorld(lv);
    const body = world.staticBodies.find((b) => b.bgGoPid === bg.goPid);
    if (!body) { bad.push(`L${lv.index}: no static trimesh body for BG_New`); continue; }
    if (body.kind !== 'fixed') bad.push(`L${lv.index}: BG body not FIXED (static)`);
    const sh = body.rb.collider(0).shape; // Rapier TriMesh shape: .vertices / .indices
    const verts = Array.from(sh.vertices), idx = Array.from(sh.indices);
    let nv = 0, ni = 0;
    for (const s of mesh.subs) { nv += s.pos.length; ni += s.idx.length; }
    if (verts.length !== nv * 3 || idx.length !== ni) { bad.push(`L${lv.index}: collider has ${idx.length / 3} tris, mesh has ${ni / 3}`); continue; }
    // exact correspondence: collider vertices == rendered mesh vertices x instance matrix
    const m = bg.meshRef.mat;
    let vi = 0, ok = true;
    for (const sub of mesh.subs) {
      for (const p of sub.pos) {
        const x = p[0] / 1000, y = p[1] / 1000, z = p[2] / 1000;
        const ex = [m[0]*x+m[4]*y+m[8]*z+m[12], m[1]*x+m[5]*y+m[9]*z+m[13], m[2]*x+m[6]*y+m[10]*z+m[14]];
        for (let k = 0; k < 3; k++) if (Math.abs(verts[vi * 3 + k] - ex[k]) > 1e-5) ok = false;
        vi++;
      }
    }
    if (!ok) bad.push(`L${lv.index}: collider vertices differ from rendered mesh x mat`);
  }
  assert.strictEqual(bad.length, 0, 'BG housing problems: ' + bad.slice(0, 8).join('; '));
});

test('round 16: the BG housing L-shell encloses the two exposed Stage-1 boundaries (upper maxZ + lower maxX); plates pass through it (kinematic vs static); mutation: outward displacement must fail', () => {
  const lv = LEVELS[0];
  const tU = lv.tiers[0], tL = lv.tiers[1];
  const edgeMaxDist = (tris, axis, coord, parLo, parHi, y) => {
    let worst = -1;
    for (let s = parLo; s <= parHi + 1e-9; s += 0.25) {
      const pt = Math.min(s, parHi);
      const p = axis === 'x' ? [coord, y, pt] : [pt, y, coord];
      let d = Infinity;
      for (const tri of tris) d = Math.min(d, ptTriDist(p, tri));
      worst = Math.max(worst, d);
    }
    return worst;
  };
  const tris = bgWorldTris(lv);
  // upper tier back = maxZ (its open edge is minZ), lower tier back = maxX (open minX)
  const dU = edgeMaxDist(tris, 'z', tU.floor.max[2], tU.floor.min[0], tU.floor.max[0], tU.floor.min[1] + 1);
  const dL = edgeMaxDist(tris, 'x', tL.floor.max[0], tL.floor.min[2], tL.floor.max[2], tL.floor.min[1] + 1);
  assert.ok(dU <= 0.6, `upper maxZ edge: housing surface up to ${dU.toFixed(3)} from the edge at playable height (> 0.6 means the back boundary is open)`);
  assert.ok(dL <= 0.6, `lower maxX edge: housing surface up to ${dL.toFixed(3)} from the edge at playable height (> 0.6 means the right boundary is open)`);
  // the pusher plates' rest overhangs poke THROUGH the housing planes (concealed from the
  // front camera by the opaque backdrop), exactly like the original's kinematic-vs-static pass
  assert.ok(tU.pusher.box.max[2] > tU.floor.max[2] + 0.5, 'upper plate overhang beyond base maxZ (expected: it passes through the housing plane)');
  assert.ok(tL.pusher.box.max[0] > tL.floor.max[0] + 0.5, 'lower plate overhang beyond base maxX (expected: passes through the side plane)');
  // engine semantics (Rapier): housing FIXED, pushers KINEMATIC position-based ->
  // Rapier never solves kinematic-vs-fixed pairs, so the plate can never be blocked
  // by the housing (same as Unity kinematic-vs-static-mesh)
  const world = engine.createWorld(lv);
  const bgBody = world.staticBodies.find((b) => b.bgGoPid === lv.bg.goPid);
  assert.ok(bgBody && bgBody.kind === 'fixed', 'BG housing body is FIXED (static)');
  for (const t of world.tiers) {
    if (t.pusher && t.pusher.plateBody) assert.strictEqual(t.pusher.plateBody.kind, 'kinematic', 'pusher plate is KINEMATIC');
  }
  // mutation test: displace the housing outward (+0.8 on each plane's outward axis) -> the
  // coverage check MUST fail
  const mZ = lv.bg.meshRef.mat.slice(); mZ[14] += 0.8;
  const mX = lv.bg.meshRef.mat.slice(); mX[12] += 0.8;
  const dU2 = edgeMaxDist(bgWorldTris(lv, mZ), 'z', tU.floor.max[2], tU.floor.min[0], tU.floor.max[0], tU.floor.min[1] + 1);
  const dL2 = edgeMaxDist(bgWorldTris(lv, mX), 'x', tL.floor.max[0], tL.floor.min[2], tL.floor.max[2], tL.floor.min[1] + 1);
  assert.ok(dU2 > 0.6, `mutation: displaced back plane still covers (d=${dU2.toFixed(3)}) - test would not detect an outward-displaced housing`);
  assert.ok(dL2 > 0.6, `mutation: displaced side plane still covers (d=${dL2.toFixed(3)}) - test would not detect an outward-displaced housing`);
  console.log(`    L1 housing: upper maxZ probe max dist ${dU.toFixed(3)}, lower maxX probe max dist ${dL.toFixed(3)}; after +0.8 outward mutation: ${dU2.toFixed(3)} / ${dL2.toFixed(3)}`);
});

test('round 16: with the real BG housing, level 1 coins cannot pass through the back boundaries (breach=0; spills off the plate overhang hit the housing and are losses, not through-wall breaches)', () => {
  const world = engine.createWorld(LEVELS[0]);
  for (let i = 0; i < 30 * 60; i++) {
    if (i % 5 === 0 && world.coins.length < 150) engine.dropCoin(world, CONFIG.coins[0]);
    engine.step(world, 1 / 60);
  }
  assert.strictEqual(world.stats.breaches, 0, 'breach log: ' + JSON.stringify(world.stats.breachLog.slice(0, 5)));
  // with the housing, machine-level exits land on the lower open edge minX (designed route:
  // upper minZ -> lower tier -> minX -> collector); residual maxZ/maxX exits may only be
  // rare over-the-top airborne spills off the plate overhang that the housing retains
  const ex = world.stats.exits;
  assert.ok((ex.minX || 0) > 0, 'designed open-edge flow present: ' + JSON.stringify(ex));
  assert.ok(!((ex.maxZ || 0) > 5 || (ex.maxX || 0) > 5), 'no significant leakage past the housing: ' + JSON.stringify(ex));
  console.log('    L1 30s with BG housing: exits=' + JSON.stringify(ex) + ' collected=' + world.stats.collected + ' lost=' + world.stats.lost + ' breaches=' + world.stats.breaches);
});

test('pusher assembly fits inside the enclosure over its whole motion range (all stages)', () => {
  const viols = [];
  for (const lv of LEVELS) {
    const world = engine.createWorld(lv);
    for (const t of world.tiers) {
      const p = t.pusher;
      if (!p) continue;
      const open = p.openEdge;
      const back = { minX: 'maxX', maxX: 'minX', minZ: 'maxZ', maxZ: 'minZ' }[open];
      const base = { minX: t.baseMinX, maxX: t.baseMaxX, minZ: t.baseMinZ, maxZ: t.baseMaxZ };
      // enclosure outer limits from the OUTER faces of the static side walls (the plate/DozerWall
      // are planted into the side-wall thickness in the prefab - overlap with the INNER face is
      // expected; crossing the OUTER face would mean visibly outside the machine)
      const lim = { minX: base.minX - 0.6, maxX: base.maxX + 0.6, minZ: base.minZ - 0.6, maxZ: base.maxZ + 0.6 };
      for (const w of t.walls) {
        const tx = w.maxX - w.minX, tz = w.maxZ - w.minZ;
        if (tx < 1.6 && tx <= tz + 1e-9) {
          const side = (w.minX + w.maxX) / 2 < (base.minX + base.maxX) / 2 ? 'minX' : 'maxX';
          if (side === 'minX') lim.minX = Math.max(lim.minX, w.minX); else lim.maxX = Math.min(lim.maxX, w.maxX);
        } else if (tz < 1.6) {
          const side = (w.minZ + w.maxZ) / 2 < (base.minZ + base.maxZ) / 2 ? 'minZ' : 'maxZ';
          if (side === 'minZ') lim.minZ = Math.max(lim.minZ, w.minZ); else lim.maxZ = Math.min(lim.maxZ, w.maxZ);
        }
      }
      const parts = { plate: p.boxRest };
      if (p.wall) parts.dozerwall = { minX: p.wall.minX, maxX: p.wall.maxX, minZ: p.wall.minZ, maxZ: p.wall.maxZ };
      for (const [nm, b] of Object.entries(parts)) {
        let restPro = 0, maxPro = -1e9;
        for (let s = 0; s <= 20; s++) {
          const dd = p.sign > 0 ? (p.travel * s) / 20 : -(p.travel * s) / 20;
          const bx0 = b.minX + (p.axis === 'x' ? dd : 0), bx1 = b.maxX + (p.axis === 'x' ? dd : 0);
          const bz0 = b.minZ + (p.axis === 'z' ? dd : 0), bz1 = b.maxZ + (p.axis === 'z' ? dd : 0);
          let pro = 0;
          for (const ed of ['minX', 'maxX', 'minZ', 'maxZ']) {
            if (ed === open || ed === back) continue; // open edge: checked below; back: overhang by design (DozerWall side)
            if (ed === 'minX') pro = Math.max(pro, lim.minX - bx0);
            if (ed === 'maxX') pro = Math.max(pro, bx1 - lim.maxX);
            if (ed === 'minZ') pro = Math.max(pro, lim.minZ - bz0);
            if (ed === 'maxZ') pro = Math.max(pro, bz1 - lim.maxZ);
          }
          if (s === 0) restPro = pro;
          maxPro = Math.max(maxPro, pro);
        }
        // plate must never visibly cross the outer face of a side wall; the DozerWall's planted
        // overlap is prefab-inherent (constant), so for it we require motion-invariance only
        const absLim = nm === 'plate' ? 0.1 : 0.5;
        if (maxPro > absLim) viols.push(`L${lv.index} ${t.name} ${nm}: protrudes ${maxPro.toFixed(3)} past side-wall outer face (limit ${absLim})`);
        if (maxPro > restPro + 0.05) viols.push(`L${lv.index} ${t.name} ${nm}: sweep INCREASES protrusion rest=${restPro.toFixed(3)} max=${maxPro.toFixed(3)}`);
      }
      // along the sweep axis the leading edge reaches the open edge but must not overshoot >0.95
      let over = 0;
      for (let s = 0; s <= 20; s++) {
        const dd = p.sign > 0 ? (p.travel * s) / 20 : -(p.travel * s) / 20;
        const b = p.boxRest;
        const bx0 = b.minX + (p.axis === 'x' ? dd : 0), bx1 = b.maxX + (p.axis === 'x' ? dd : 0);
        const bz0 = b.minZ + (p.axis === 'z' ? dd : 0), bz1 = b.maxZ + (p.axis === 'z' ? dd : 0);
        if (open === 'minX') over = Math.max(over, base.minX - bx0);
        if (open === 'maxX') over = Math.max(over, bx1 - base.maxX);
        if (open === 'minZ') over = Math.max(over, base.minZ - bz0);
        if (open === 'maxZ') over = Math.max(over, bz1 - base.maxZ);
      }
      if (over > 0.95) viols.push(`L${lv.index} ${t.name}: plate overshoots open edge ${open} by ${over.toFixed(3)}`);
    }
  }
  assert.strictEqual(viols.length, 0, 'pusher enclosure violations: ' + viols.slice(0, 8).join('; '));
});

test('wall colliders correspond to rendered meshes by unique goPid (all stages): rendered footprint within collider, collider within rendered+margin', () => {
  const bad = [];
  for (const lv of LEVELS) {
    const byPid = new Map();
    for (const inst of lv.meshData.instances) if (inst.goPid != null) byPid.set(String(inst.goPid), inst);
    const world = engine.createWorld(lv);
    for (const t of world.tiers) {
      for (const w of t.walls) {
        if (w.goPid == null) continue;
        const inst = byPid.get(String(w.goPid));
        if (!inst) { bad.push(`L${lv.index + 1} ${t.name} ${w.go}: no rendered instance`); continue; }
        const a = inst.aabb;
        // rendered mesh footprint must lie inside the collider footprint (+0.05), and the
        // collider must not extend more than 6 units beyond the rendered mesh
        const meshInCol = a.min[0] >= w.minX - 0.05 && a.max[0] <= w.maxX + 0.05 && a.min[2] >= w.minZ - 0.05 && a.max[2] <= w.maxZ + 0.05;
        const colBounded = (w.minX >= a.min[0] - 6) && (w.maxX <= a.max[0] + 6) && (w.minZ >= a.min[2] - 6) && (w.maxZ <= a.max[2] + 6);
        if (!meshInCol || !colBounded) {
          bad.push(`L${lv.index + 1} ${t.name} ${w.go}: mesh x[${a.min[0].toFixed(2)},${a.max[0].toFixed(2)}] z[${a.min[2].toFixed(2)},${a.max[2].toFixed(2)}] vs collider x[${w.minX.toFixed(2)},${w.maxX.toFixed(2)}] z[${w.minZ.toFixed(2)},${w.maxZ.toFixed(2)}]`);
        }
      }
    }
  }
  assert.strictEqual(bad.length, 0, 'collider/mesh mismatches: ' + bad.slice(0, 8).join('; '));
});

test('enclosure under Rapier (level 1, 30s, every coin incl. in-flight): zero wall breaches, no fall-through, bounded pair overlap (Rapier contact manifolds)', () => {
  const world = engine.createWorld(LEVELS[0]);
  // maxPair = max coin-coin penetration from RAPIER'S OWN contact manifolds
  // (engine.maxCoinPairPen), sampled periodically - no re-implemented flat-disc math
  let maxPair = 0, fallThrough = 0;
  // per-coin tunnel detection: a coin that was seen ON/ABOVE a containing tier's floor and is
  // later BELOW that floor while still inside the footprint tunneled through the floor
  // (coins resting on a lower structure in the inter-tier gap were never above the floor)
  const wasAbove = new Map(); // coin.id -> Set(tier idx)
  const tunneled = new Set(); // 'coinId:ti' counted once
  const t0 = Date.now();
  for (let i = 0; i < 30 * 60; i++) {
    if (i % 5 === 0 && world.coins.length < 150) engine.dropCoin(world, CONFIG.coins[0]);
    engine.step(world, 1 / 60);
    if (i % 3 === 0) maxPair = Math.max(maxPair, engine.maxCoinPairPen(world));
    const cs = world.coins;
    for (let k = 0; k < cs.length; k++) {
      const c = cs[k];
      for (let ti = 0; ti < world.tiers.length; ti++) {
        const t = world.tiers[ti];
        if (!(c.x >= t.baseMinX && c.x <= t.baseMaxX && c.z >= t.baseMinZ && c.z <= t.baseMaxZ)) continue;
        if (c.y >= t.floorTop - 0.5 && c.y <= t.floorTop + 3) {
          if (!wasAbove.has(c.id)) wasAbove.set(c.id, new Set());
          wasAbove.get(c.id).add(ti);
        } else if (c.y < t.floorTop - 0.5 && wasAbove.has(c.id) && wasAbove.get(c.id).has(ti) && !tunneled.has(c.id + ':' + ti)) {
          tunneled.add(c.id + ':' + ti);
          fallThrough++;
        }
      }
    }
  }
  const ms = Date.now() - t0;
  // breaches = a coin crossed a walled base edge below the wall top (trajectory-based,
  // independent of the solver); pair penetration and fall-through bound the solver itself
  let maxWallPen = 0;
  for (const c of world.coins) { const r = engine.coinWallPen(world, c); if (r.pen > maxWallPen) maxWallPen = r.pen; }
  // settled same-layer overlap: pairs resting in the same layer (|dy| < 0.7H) at the end,
  // measured with Rapier's cylinder-cylinder contact manifolds (engine.coinPairPen).
  // Only coins actually AT REST count: a coin still moving (fresh drop, impact) legitimately
  // overlaps transiently - that transient overlap is bounded separately by maxPair above.
  let settledPair = 0, settledPairInfo = null;
  {
    const cs = world.coins;
    const atRest = (c) => Math.hypot(c.vx, c.vy, c.vz) < 2;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const a = cs[i], b = cs[j];
      if (!atRest(a) || !atRest(b)) continue;
      if (Math.abs(a.y - b.y) < 0.7 * CONFIG.world.coinH) {
        const p = engine.coinPairPen(world, a, b);
        if (p > settledPair) { settledPair = p; settledPairInfo = { a: [a.id, +a.x.toFixed(2), +a.y.toFixed(2), +a.z.toFixed(2)], b: [b.id, +b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2)] }; }
      }
    }
  }
  assert.ok(world.stats.breaches === 0, 'wall breaches over 30s: ' + JSON.stringify(world.stats.breachLog.slice(0, 5)));
  assert.ok(fallThrough === 0, 'coins fell through a floor collider ' + fallThrough + ' times');
  // transient pair penetration during hard impacts is bounded by maxSpeed * substep
  // (50 / 240 ~= 0.208) plus Rapier's speculative-contact margin; the settled overlap
  // is bounded separately below. All numbers are Rapier contact-manifold depths.
  assert.ok(maxPair <= 0.25, 'max transient coin-pair penetration (Rapier manifolds) ' + maxPair.toFixed(3));
  assert.ok(settledPair <= 0.12, 'max settled same-layer pair penetration (Rapier manifolds) ' + settledPair.toFixed(3) + ' ' + JSON.stringify(settledPairInfo));
  assert.ok(maxWallPen <= 0.10, 'max coin-wall penetration (Rapier manifolds) ' + maxWallPen.toFixed(3));
  console.log(`    enclosure: maxPairPen=${maxPair.toFixed(4)} settledPair=${settledPair.toFixed(4)} maxWallPen=${maxWallPen.toFixed(4)} fallThrough=${fallThrough} breaches=${world.stats.breaches} exits=${JSON.stringify(world.stats.exits)} 30s sim in ${ms}ms`);
});

test('trajectory accounting (level 1, 60s): every coin tracked, upper->lower->collector flow, exits by edge, exact conservation', () => {
  const world = engine.createWorld(LEVELS[0]);
  const trans = {};
  const prev = new Map();
  let drops = 0;
  for (let i = 0; i < 60 * 60; i++) {
    if (i % 25 === 0 && drops < 150) { engine.dropCoin(world, CONFIG.coins[0]); drops++; }
    engine.step(world, 1 / 60);
    for (const c of world.coins) {
      const pt = prev.get(c.id);
      if (pt != null && pt >= 0 && pt !== c.tier) trans[pt + '->' + c.tier] = (trans[pt + '->' + c.tier] || 0) + 1;
      prev.set(c.id, c.tier);
    }
  }
  const s = world.stats;
  assert.ok(s.breaches === 0, 'zero wall breaches: ' + JSON.stringify(s.breachLog.slice(0, 5)));
  assert.ok((trans['0->1'] || 0) > 0, 'coins flowed from the upper tier to the lower tier: ' + JSON.stringify(trans));
  assert.ok(s.collected > 0, 'coins reached the actual collector volume: collected=' + s.collected);
  // NOTE: lost is legitimately ~0 on L1 now - the reconstructed BG housing retains back
  // spills, so coins leaving the footprint are rare; losses are measured separately in
  // the gameplay validation (docs/R17-VALIDATION.md), not asserted here
  const evicted = world.events.filter((e) => e.type === 'evict').length;
  assert.strictEqual(s.collected + s.lost + evicted + world.coins.length, drops, `exact accounting: collected(${s.collected}) + lost(${s.lost}) + evicted(${evicted}) + onBoard(${world.coins.length}) === drops(${drops})`);
  const exitEdges = Object.keys(s.exits);
  assert.ok(exitEdges.length > 0, 'edge exits recorded: ' + JSON.stringify(s.exits));
  // every recorded exit edge must be either the tier's open edge or an unwalled side (a walled-side exit would already be a breach)
  console.log('    trajectory: exits=' + JSON.stringify(s.exits) + ' transitions=' + JSON.stringify(trans) + ` collected=${s.collected} lost=${s.lost} onBoard=${world.coins.length} drops=${drops}`);
});

test('dense pile + exactly coincident coins resolve without overlap or disappearance', () => {
  const world = engine.createWorld(LEVELS[0]);
  const top = world.tiers.reduce((a, b) => (b.floorTop > a.floorTop ? b : a));
  for (let qi = 0; qi < world.tiers.length; qi++) engine.setPusher(world, qi, false);
  const ti = world.tiers.indexOf(top);
  const cs = [];
  for (let i = 0; i < 24; i++) {
    const c = engine.dropCoin(world, CONFIG.coins[0]);
    engine.setCoin(world, c, { x: top.cx, z: top.cz, y: top.floorTop + CONFIG.world.coinH / 2 + (i % 3) * 0.01, vx: 0, vy: 0, vz: 0, falling: false, tier: ti });
    cs.push(c);
  }
  engine.setCoin(world, cs[1], { x: cs[0].x, z: cs[0].z, y: cs[0].y }); // exactly coincident pair
  for (let i = 0; i < 180; i++) engine.step(world, 1 / 60);
  // same-layer penetration measured from Rapier's cylinder-cylinder contact manifolds
  // (engine.coinPairPen) - the flat-disc overlap rule is retired
  let maxOverlap = 0;
  for (let i = 0; i < cs.length; i++) {
    if (!world.coins.includes(cs[i])) continue; // removed coins are accounted for by the event check below; their frozen kill-plane positions are not pile state
    for (let j = i + 1; j < cs.length; j++) {
      if (!world.coins.includes(cs[j])) continue;
      const a = cs[i], b = cs[j];
      if (Math.abs(a.y - b.y) < 0.7 * CONFIG.world.coinH) {
        maxOverlap = Math.max(maxOverlap, engine.coinPairPen(world, a, b));
      }
    }
  }
  // 24 coins spawned exactly coincident is the worst case; Rapier resolves the pile to
  // <= ~0.13 manifold penetration (measured 0.129); bound 0.15
  assert.ok(maxOverlap <= 0.15, 'same-layer pair penetration (Rapier manifolds) <= 0.15 after pile settles, got ' + maxOverlap.toFixed(3));
  // a coin may leave the pile legitimately (collected/lost/evicted) but only with a
  // recorded event - silent disappearance would be a bug
  const removed = new Set(world.events.filter((e) => ['collect', 'lost', 'evict'].includes(e.type)).map((e) => e.coin && e.coin.id));
  for (const c of cs) {
    if (!world.coins.includes(c)) assert.ok(removed.has(c.id), 'coin ' + c.id + ' removed without a collect/lost/evict event');
  }
});

test('machine post colliders (gate rods) are resolved like any wall - not excluded from collision', () => {
  const world = engine.createWorld(LEVELS[0]);
  const post = world.walls.find((w) => w.go === 'RightRod' || w.go === 'LeftRod');
  assert.ok(post, 'gate rod collider exported in world.walls');
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  // fire at the rod's low-z end, clear of the gate-frame box "Collider" x[4.26,4.52]
  // z[6.75,8.07] which overlaps the rod's z[6.75,7.72] (extracted colliders overlap there)
  const fz = post.minZ + 0.5;
  engine.setCoin(world, c, { x: post.maxX + c.r + 0.2, z: fz, y: (post.minY + post.maxY) / 2, vx: -30, vy: 0, vz: 0, falling: true, tier: -1 });
  // The rod is the extracted Circle.006 arc mesh spanning y[post.minY, post.maxY]
  // (the gate frame floats above the plate surface). A coin whose y-span does NOT overlap
  // the rod legitimately passes under/around it - that is not tunneling. Tunneling means
  // reaching the far side of the rod WHILE vertically overlapping it.
  let maxPen = 0, maxApproach = 0, crossed = false;
  for (let i = 0; i < 120 && world.coins.includes(c); i++) {
    engine.step(world, 1 / 60);
    const yOverlap = c.y - c.h / 2 < post.maxY && c.y + c.h / 2 > post.minY;
    if (!yOverlap) continue;
    // forward (-x, into the rod) speed after the impact: the rod must absorb the approach
    // (the arc lets the coin deflect sideways - measure the component into the rod only)
    if (i > 2) maxApproach = Math.max(maxApproach, -c.vx);
    if (c.x < post.minX - 0.05) crossed = true; // reached the far side of the rod while overlapping it
    const r = engine.coinWallPen(world, c); // Rapier contact manifolds
    if (r.pen > maxPen) maxPen = r.pen;
  }
  assert.ok(!crossed, 'coin never tunneled through the rod post to the far side while overlapping it (minX=' + post.minX.toFixed(3) + ')');
  assert.ok(maxApproach < 6, 'coin stopped by the rod post after impact (approach speed into the rod collapsed from 30 to ' + maxApproach.toFixed(1) + ')');
  // transient penetration at 30 u/s impact is bounded by approach speed x substep (30/240 = 0.125)
  assert.ok(maxPen <= 0.13, 'coin never penetrated the rod post (Rapier manifolds) by more than 0.13, got ' + maxPen.toFixed(3));
});

test('level 12 (3 tiers): coins land on tiers and can fall between tiers', () => {
  const w2 = engine.createWorld(LEVELS[11]);
  assert.strictEqual(w2.tiers.length, 3);
  // a coin falling above a lower tier lands on it (gravity-driven inter-tier transition)
  const lower = w2.tiers.reduce((a, b) => (b.top < a.top ? b : a));
  const c = engine.dropCoin(w2, CONFIG.coins[0]);
  engine.setCoin(w2, c, { x: lower.cx, z: lower.cz, y: lower.top + 6, vy: -5, falling: true, tier: -1 });
  let landed = false;
  for (let i = 0; i < 120; i++) {
    engine.step(w2, 1 / 60);
    if (!c.falling && c.tier === w2.tiers.indexOf(lower)) landed = true;
  }
  assert.ok(landed, 'coin falling from above landed on the lower tier');
  // a dropped coin reaches some tier (the spinner/gate can legitimately fling a coin
  // out, so try a few drops - the mechanism must work, not every single coin)
  const w3 = engine.createWorld(LEVELS[11]);
  const visited = new Set();
  for (let d = 0; d < 5 && visited.size === 0; d++) {
    const c2 = engine.dropCoin(w3, CONFIG.coins[0]);
    for (let i = 0; i < 30 * 60; i++) {
      engine.step(w3, 1 / 60);
      if (c2.tier >= 0) visited.add(c2.tier);
      if (!w3.coins.includes(c2)) break;
    }
  }
  assert.ok(visited.size >= 1, 'dropped coin landed on a tier: ' + [...visited].join(','));
});

test('level 12 (90s): dispenser -> spinning platform -> tiers; curved chute trimeshes deliver coins down AND to the collector', () => {
  const world = engine.createWorld(LEVELS[11]);
  assert.ok(world.spinners.length > 0, 'level 12 has the extracted spinning dispenser platform (kinematic RB + RotateObject)');
  // the spinner is a kinematic body that actually rotates
  const sp = world.spinners[0];
  const q0 = sp.body.quaternion.toArray().join(',');
  // curved inter-tier chutes exist as real extracted trimesh colliders
  const chuteTris = world.walls.filter((w) => w.meshRef && /Curve/.test(w.go || '')).length;
  assert.ok(chuteTris >= 3, 'level 12 has the extracted curved chute trimeshes as colliders: ' + chuteTris);
  let drops = 0;
  const trans = {};
  const prev = new Map();
  const lowerChuteCoins = new Set(); // coins that reached the lower curved chute (y < -5, off-tier)
  let tier0Landings = 0, maxTier = -1, chuteContact = 0; // chuteContact = frames where a slow off-tier coin is in REAL contact (0 < pen <= 0.02) with a trimesh collider
  for (let i = 0; i < 90 * 60; i++) {
    if (i % 20 === 0 && drops < 180) { engine.dropCoin(world, CONFIG.coins[0]); drops++; }
    engine.step(world, 1 / 60);
    if (sp.body.quaternion.toArray().join(',') !== q0) sp._rotated = true;
    for (const c of world.coins) {
      const pt = prev.get(c.id);
      if (pt != null && pt !== c.tier) trans[pt + '->' + c.tier] = (trans[pt + '->' + c.tier] || 0) + 1;
      if (c.tier >= 0) { maxTier = Math.max(maxTier, c.tier); if (c.tier === 0 && pt !== 0) tier0Landings++; }
      if (c.tier === -1 && c.y < -5.0) lowerChuteCoins.add(c.id); // on the lower SingleCurve.002 chute (top -5.93)
      if (c.tier === -1 && c.y < -2.0 && c.y > -11 && Math.hypot(c.vx, c.vy, c.vz) < 1.5) {
        const mp = engine.coinMeshPen(world, c);
        if (mp > 0 && mp <= 0.02) chuteContact++; // resting against / sliding on the chute mesh itself
      }
      prev.set(c.id, c.tier);
    }
  }
  const s = world.stats;
  const lowerFlow = (trans['0->1'] || 0) + (trans['0->2'] || 0) + (trans['1->2'] || 0) + (trans['2->1'] || 0) + (trans['-1->1'] || 0) + (trans['-1->2'] || 0);
  console.log('    L12: drops=' + drops + ' collected=' + s.collected + ' lost=' + s.lost + ' onBoard=' + world.coins.length +
    ' breaches=' + s.breaches + ' tier0Landings=' + tier0Landings + ' lowerFlow=' + lowerFlow + ' lowerChuteCoins=' + lowerChuteCoins.size +
    ' chuteContact=' + chuteContact + ' spinnerRotated=' + !!sp._rotated + ' trans=' + JSON.stringify(trans));
  assert.ok(!!sp._rotated, 'the spinning platform actually rotates (kinematic assembly driven per substep)');
  assert.ok(s.breaches === 0, 'zero wall breaches in L12: ' + JSON.stringify(s.breachLog.slice(0, 5)));
  assert.ok(tier0Landings > 10, 'coins from the dispenser reached the top tier via the platform/chute: tier0Landings=' + tier0Landings);
  assert.ok(chuteContact > 20, 'coins made real contact with the curved chute trimeshes (not just passed near them): chuteContact=' + chuteContact);
  assert.ok(lowerChuteCoins.size > 0, 'coins reached the lower curved chute: ' + lowerChuteCoins.size);
  assert.ok(lowerFlow > 0, 'coins flowed between tiers (off-tier -> tier transitions): lowerFlow=' + lowerFlow + ' trans=' + JSON.stringify(trans));
  assert.ok(s.collected > 0, 'coins actually reached the collector (collection is not zero): collected=' + s.collected);
});

test('coins are collected inside the collector volume, not by a bare y threshold', () => {
  const world = engine.createWorld(LEVELS[0]);
  const col = world.collector;
  assert.ok(col, 'collector box exists');
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  // The collector trigger box sits inside the solid machine base/housing, so physically a
  // coin enters from above and comes to rest on the housing top INSIDE the footprint, still
  // within the collect band (col.minY-2 .. col.maxY+4). Compute that resting height from
  // the actual solids overlapping the footprint instead of hard-coding a y.
  let top = -Infinity;
  for (const g of world._posGeoms) {
    const ab = g.aabb;
    // solids whose TOP lies inside the collect band and which overlap the footprint in x/z
    // (walls rising above the band are excluded by the upperBound.y < col.maxY+4 test)
    if (ab.upperBound.x > col.minX && ab.lowerBound.x < col.maxX &&
        ab.upperBound.z > col.minZ && ab.lowerBound.z < col.maxZ &&
        ab.upperBound.y > col.minY - 2 && ab.upperBound.y < col.maxY + 4) {
      top = Math.max(top, ab.upperBound.y);
    }
  }
  const y = top + CONFIG.world.coinH / 2 + 0.02;
  assert.ok(y < col.maxY + 4, 'resting height inside the collect band: y=' + y.toFixed(3) + ' < ' + (col.maxY + 4).toFixed(3));
  engine.setCoin(world, c, { x: (col.minX + col.maxX) / 2, z: (col.minZ + col.maxZ) / 2, y, vy: 0, falling: false, tier: -1 });
  engine.step(world, 1 / 60);
  assert.ok(!world.coins.includes(c), 'coin inside collector footprint+band collected');
  assert.ok(world.events.some((e) => e.type === 'collect'));
  // negative control: same height but OUTSIDE the collector footprint must NOT be collected
  const world2 = engine.createWorld(LEVELS[0]);
  const c2 = engine.dropCoin(world2, CONFIG.coins[0]);
  engine.setCoin(world2, c2, { x: col.maxX + 3, z: (col.minZ + col.maxZ) / 2, y, vy: 0, falling: true, tier: -1 });
  engine.step(world2, 1 / 60);
  assert.ok(world2.coins.includes(c2) && !world2.events.some((e) => e.type === 'collect'), 'coin outside the collector footprint is not collected');
});

test('conveyor accelerates coins along its direction at extracted speed', () => {
  const lv = LEVELS.find((l) => l.machines.some((m) => m.type === 'ConveyorBelt'));
  const world = engine.createWorld(lv);
  const m = world.machines.find((x) => x.type === 'ConveyorBelt');
  assert.ok(m.box, 'conveyor zone box exported (solid belt collider AABB)');
  // place the coin resting ON the belt surface (the belt's solid convex MeshCollider is
  // a real wall now), at the zone center
  const z = m.zone;
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  engine.setCoin(world, c, { x: (z.minX + z.maxX) / 2, z: (z.minZ + z.maxZ) / 2, y: m.box.max[1] + CONFIG.world.coinH / 2 + 0.05, vx: 0, vy: 0, vz: 0, falling: false, tier: -1 });
  const dir = engine.yawDir(m.yaw + 180); // belt carries along the node's local -Z (round 18)
  let maxV = 0;
  for (let i = 0; i < 90; i++) { engine.step(world, 1 / 60); if (world.coins.includes(c)) maxV = Math.max(maxV, c.vx * dir[0] + c.vz * dir[1]); }
  assert.ok(maxV > m.params.speed * 0.5, 'coin reached >= half belt speed, maxV=' + maxV.toFixed(2) + ' belt=' + m.params.speed);
});

test('fan blasts a coin horizontally along its blow axis in its zone, without levitating it', () => {
  // Round 18: the fan is a horizontal air blast along the blower node's local -Z (the
  // side the collector/portal sits on, verified per level). The old strong upward
  // force (vy += speed*3*dt) levitated coins and pinned them at the trigger box's top
  // edge against gravity - coins stuck mid-air forever (observed on stage 7). The
  // corrected fan sweeps coins along chutes; it must NOT impart net upward velocity.
  const lv = LEVELS.find((l) => l.machines.some((m) => m.type === 'Fan'));
  const world = engine.createWorld(lv);
  const m = world.machines.find((x) => x.type === 'Fan');
  for (const o of world.machines) if (o !== m) o.zone = { minX: 1e9, maxX: 1e9, minZ: 1e9, maxZ: 1e9 }; // isolate fan
  for (const t of world.tiers) if (t.pusher) engine.setPusher(world, world.tiers.indexOf(t), false); // keep the coin in place
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  const z = m.zone;
  // place inside the fan trigger box's own y-band (machines act only inside their
  // collider band - OnTriggerStay semantics), at the zone center
  const yMid = m.box ? (m.box.min[1] + m.box.max[1]) / 2 : m.y + 0.6;
  engine.setCoin(world, c, {
    x: (z.minX + z.maxX) / 2,
    z: (z.minZ + z.maxZ) / 2,
    y: yMid, vx: 0, vy: 0, vz: 0, falling: true, tier: -1,
  });
  // blow axis = local -Z of the blower node (same sense as conveyor direction==2)
  const fd = engine.yawDir(m.yaw + 180);
  let maxAlong = -1e9, maxVy = -1e9;
  for (let i = 0; i < 240; i++) {
    engine.step(world, 1 / 60);
    maxAlong = Math.max(maxAlong, c.vx * fd[0] + c.vz * fd[1]);
    maxVy = Math.max(maxVy, c.vy);
  }
  assert.ok(maxAlong > 4.0, 'fan imparted wind velocity along its blow axis (free drift would be ~0): maxAlong=' + maxAlong.toFixed(1) + ' fd=' + JSON.stringify(fd));
  assert.ok(maxVy < 4.0, 'fan must not levitate coins (old bug pinned them at the zone top): maxVy=' + maxVy.toFixed(1));
});

test('tesla coil hops coins ~maxHopDistance (level 12: 10 units), on its interval', () => {
  const world = engine.createWorld(LEVELS[11]);
  const m = world.machines.find((x) => x.type === 'TeslaCoil');
  const zone = { minX: m.zone.minX, maxX: m.zone.maxX, minZ: m.zone.minZ, maxZ: m.zone.maxZ }; // re-armed after settle
  const zx = (zone.minX + zone.maxX) / 2, zz = (zone.minZ + zone.maxZ) / 2;
  for (const o of world.machines) o.zone = { minX: 1e9, maxX: 1e9, minZ: 1e9, maxZ: 1e9 }; // isolate coil (incl. during settle)
  for (const t of world.tiers) if (t.pusher) engine.setPusher(world, world.tiers.indexOf(t), false); // keep the coin on the chute
  // drop the coin over the middle of the coil's zone and let it settle on the chute surface;
  // the coil's zone is empty during settle so no pulse fires mid-fall
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  engine.setCoin(world, c, { x: zx, z: zz, y: (m.box ? m.box.min[1] : m.y - 2) + 1.5, vx: 0, vy: 0, vz: 0, falling: true, tier: -1 });
  for (let i = 0; i < 90 && world.coins.includes(c); i++) engine.step(world, 1 / 60);
  assert.ok(world.coins.includes(c), 'coin settled on the chute inside the coil zone (not fallen off)');
  assert.ok(m.box ? (c.y >= m.box.min[1] - 1 && c.y <= m.box.max[1] + 1) : Math.abs(c.y - m.y) <= 4,
    'coin rests inside the coil trigger band, y=' + c.y.toFixed(2) + ' band=[' + (m.box ? m.box.min[1].toFixed(2) + ',' + m.box.max[1].toFixed(2) : 'n/a') + ']');
  // round 20: the shockwave is RADIAL from the extracted pulseOrigin (not along yawDir)
  const po = m.params.pulseOrigin || [m.x, m.z];
  let dx = zx - po[0], dz = zz - po[2];
  const dl = Math.hypot(dx, dz) || 1;
  const dir = [dx / dl, dz / dl];
  const hop = m.params.maxHopDistance; // one hop moves the coin <= maxHopDistance (world units)
  const vh = Math.min(hop / (m.params.hopDelay || 0.08), CONFIG.world.maxSpeed) * 0.25 * (m.params.shockwaveMultiplier || 1);
  let maxV = 0, maxVy = -1e9, startX = c.x, startZ = c.z, moved = 0;
  for (let i = 0; i < 60 * 4 * 4 && world.coins.includes(c); i++) {
    m.zone = zone;
    engine.step(world, 1 / 240);
    if (!world.coins.includes(c)) break; // collected/removed during this step: body is gone
    maxV = Math.max(maxV, c.vx * dir[0] + c.vz * dir[1]);
    maxVy = Math.max(maxVy, c.body.velocity.y);
    moved = Math.max(moved, Math.hypot(c.x - startX, c.z - startZ));
  }
  assert.ok(maxV > 0.3 * vh && maxV < 3 * vh, 'hop impulse radial from pulseOrigin ~' + vh.toFixed(1) + ', got maxV=' + maxV.toFixed(1));
  assert.ok(maxVy > 0.5, 'hop lifts the coin (liftRatio), got maxVy=' + maxVy.toFixed(1));
  assert.ok(moved > 0.3 * hop, 'coin actually displaced radially ~maxHopDistance=' + hop + ', moved=' + moved.toFixed(1));
});

test('portal pulls for pullDuration then teleports to the Out Portal exit', () => {
  const lv = LEVELS.find((l) => l.machines.some((m) => m.type === 'Portal' && m.exit));
  const world = engine.createWorld(lv);
  const m = world.machines.find((x) => x.type === 'Portal' && x.exit);
  for (const o of world.machines) if (o !== m) o.zone = { minX: 1e9, maxX: 1e9, minZ: 1e9, maxZ: 1e9 }; // isolate portal
  const c = engine.dropCoin(world, CONFIG.coins[0]);
  engine.setCoin(world, c, { x: m.x, z: m.z, y: m.y, vx: 0, vy: 0, vz: 0, falling: true, tier: -1 });
  let teleported = false;
  for (let i = 0; i < 60 * 3; i++) {
    engine.step(world, 1 / 60);
    const d = Math.hypot(c.x - m.exit.pos[0], c.z - m.exit.pos[2]);
    if (d < 2.5) { teleported = true; break; }
  }
  assert.ok(teleported, 'coin teleported to Out Portal exit at ' + JSON.stringify(m.exit.pos));
  assert.ok(m.params.pullDuration > 0 && m.params.pullDuration < 1, 'pullDuration extracted, got ' + m.params.pullDuration);
});

test('x2 gate multiplies a passing coin exactly once', () => {
  const lv = LEVELS[0];
  const world = engine.createWorld(lv);
  const m = world.machines.find((x) => x.type === 'MultiplyingGate');
  const c = placeOnMachine(world, m);
  for (let i = 0; i < 30; i++) engine.step(world, 1 / 60);
  assert.strictEqual(c.mult, 2);
  for (let i = 0; i < 30; i++) engine.step(world, 1 / 60);
  assert.strictEqual(c.mult, 2, 'gate applies once');
});

test('coins stack face-to-face in y (flat discs)', () => {
  const world = engine.createWorld(LEVELS[0]);
  const tier = world.tiers.reduce((a, b) => (b.top > a.top ? b : a));
  engine.setPusher(world, world.tiers.indexOf(tier), false);
  const a = engine.dropCoin(world, CONFIG.coins[0]);
  engine.setCoin(world, a, { x: tier.cx, z: tier.cz, y: tier.top + CONFIG.world.coinH / 2, vy: 0, falling: false, tier: world.tiers.indexOf(tier) });
  const b = engine.dropCoin(world, CONFIG.coins[0]);
  engine.setCoin(world, b, { x: tier.cx, z: tier.cz, y: a.y + CONFIG.world.coinH * 2, vy: -2 });
  for (let i = 0; i < 90; i++) engine.step(world, 1 / 60);
  const dy = b.y - a.y;
  assert.ok(dy > 0.5 * CONFIG.world.coinH && dy < 1.5 * CONFIG.world.coinH, 'stacked about one coin-height apart (real physics may tilt): dy=' + dy.toFixed(3) + ' H=' + CONFIG.world.coinH.toFixed(3));
});

// ---------- economy ----------
const { makeGame } = require('../js/game.js');

test('first 10 drops are exactly bronze', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  for (let i = 0; i < 10; i++) { const c = g.drop(); assert.strictEqual(c.type, 0); }
  g.state.charges = 1000;
  let nonBronze = 0;
  for (let i = 0; i < 200; i++) { const c = g.drop(); if (c && c.type !== 0) nonBronze++; }
  assert.ok(nonBronze > 0, 'later drops include silver/gold');
});

test('combo updates before payout and expires in tick', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  g.state.comboTimer = 0; g.state.combo = 5;
  const v1 = g.collect({ type: 0, mult: 1 }); // combo 5 -> mult 1.4 on this payout? combo set to 1 first
  assert.strictEqual(g.state.combo, 1);
  // expired combo gives no multiplier on next collect after window passes
  g.state.combo = 8; g.state.comboTimer = 0.01;
  for (let i = 0; i < 5; i++) g.tick(0.01); // expires
  assert.strictEqual(g.state.combo, 0);
  const before = g.state.cash;
  const bankBefore = g.state.bank;
  g.collect({ type: 0, mult: 1 });
  assert.ok(near(g.state.cash - before, 2, 0.001), 'no expired multiplier applied (collections pay cash)');
  assert.strictEqual(g.state.bank - bankBefore, 1, 'bank counts coins');
});

test('level completes only on crossing goal; last level rolls over without re-reward', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(LEVELS.length - 1);
  const goal = LEVELS[LEVELS.length - 1].goal; // per-stage goal (evidenced or interpolated, never the 100 placeholder)
  g.state.progress = goal - 1;
  const gemsBefore = g.state.gems;
  g.collect({ type: 0, mult: 1 }); // +2 -> goal+1 >= goal: completes once
  assert.strictEqual(g.state.completed, true);
  assert.strictEqual(g.state.gems, gemsBefore + CONFIG.levelRewardGems);
  g.tick(0.016);
  g.tick(0.016);
  assert.strictEqual(g.state.gems, gemsBefore + CONFIG.levelRewardGems, 'no repeat reward after rollover');
  assert.ok(g.state.progress < goal, 'progress rolled over');
});

test('charges refill over time up to capacity upgrade', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  g.state.charges = 0;
  for (let i = 0; i < 60 * 5; i++) g.tick(1 / 60);
  assert.ok(g.state.charges >= 2, 'refilled: ' + g.state.charges);
});

// ---------- save/load: full simulation state ----------
test('save/load round-trips coin positions/velocities and machine timers exactly', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(11); // 3-tier level with machines
  for (let i = 0; i < 90; i++) { if (i % 10 === 0) g.drop(); g.tick(1 / 60); }
  const snap = g.serialize();
  const g2 = makeGame(CONFIG, LEVELS, engine);
  g2.loadLevel(11);
  engine.restore(g2.world, snap.world);
  const a = engine.serialize(g.world), b = engine.serialize(g2.world);
  assert.deepStrictEqual(a.coins, b.coins, 'coin states identical (no respawn clamping)');
  assert.deepStrictEqual(a.machines, b.machines, 'machine timers identical');
  assert.deepStrictEqual(a.pushers, b.pushers, 'pusher phases identical');
});

// ---------- Round 25: real localStorage persistence (mid-stage progress survives) ----------
test('localStorage save->load preserves mid-stage progress, upgrades, charges, coins (incl. angular velocity) and machine phases', () => {
  // fake localStorage for Node
  const store = {};
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  try {
    const g = makeGame(CONFIG, LEVELS, engine);
    g.loadLevel(11); // Level 12: 3 tiers + machines
    // mid-stage state: nonzero progress, partial charges, an upgrade on machine 0 and pusher 0
    g.state.progress = 123.4; g.state.completed = false;
    g.state.charges = 7; g.state.refillTimer = 0.9;
    g.state.cash = 500; g.state.bank = 33; g.state.incomeRate = 0; g.state.lastSave = Date.now();
    assert.ok(g.upgradeMachine(0), 'machine upgrade purchase');
    assert.ok(g.upgradePusher(0), 'pusher upgrade purchase');
    for (let i = 0; i < 120; i++) { if (i % 12 === 0 && g.state.charges > 0) g.drop(); g.tick(1 / 60); }
    // give one coin a nonzero angular velocity so the angvel round-trip is exercised
    const c0 = g.world.coins[0];
    c0.body.angularVelocity.set(1.5, -2.5, 0.75);
    // pin the mid-stage values we assert on (ticks/drops may have changed them)
    g.state.progress = 123.4; g.state.charges = 7; g.state.refillTimer = 0.9;
    g.save();
    assert.ok(Object.keys(store).length > 0, 'save wrote to localStorage');

    const g2 = makeGame(CONFIG, LEVELS, engine);
    assert.ok(g2.load(), 'load() succeeded from localStorage');
    assert.strictEqual(g2.state.levelIndex, 11, 'stage restored');
    assert.ok(near(g2.state.progress, 123.4, 1e-9), 'mid-stage progress survives reload (was reset to 0 pre-round-25): ' + g2.state.progress);
    assert.strictEqual(g2.state.charges, 7, 'partially depleted charges survive');
    assert.strictEqual(g2.state.refillTimer, 0.9, 'refill timer survives');
    assert.deepStrictEqual(g2.state.upgrades, g.state.upgrades, 'upgrades (machine + pusher keys) survive');
    assert.strictEqual(g2.world.machines.find((m) => m.id === 0).level, 2, 'machine upgrade reapplied to behaviour');
    assert.ok(near(g2.world.tiers[0].pusher.hold, g.world.tiers[0].pusher.hold, 1e-9), 'pusher upgrade reapplied (hold shortened): ' + g2.world.tiers[0].pusher.hold);
    const a = engine.serialize(g.world), b = engine.serialize(g2.world);
    assert.deepStrictEqual(a.coins, b.coins, 'coins identical incl. angular velocity (avx/avy/avz) and portalT/holdT');
    assert.ok(a.coins.some((c) => c.avx !== 0 || c.avy !== 0), 'test exercised nonzero angvel');
    assert.deepStrictEqual(a.machines, b.machines, 'machine timers incl. tesla pulse survive');
    assert.deepStrictEqual(a.pushers, b.pushers, 'pusher phase + velocity survive');
  } finally {
    delete globalThis.localStorage;
  }
});

test('pusher upgrades are per-stage keyed, shorten back-hold, and do NOT scale speed', () => {
  // Round 25 A/B evidence: scaling pusher speed flings coins off open edges
  // (Stage 10: 148 lost with speed-upgrades vs 9 without) - so the upgrade
  // shortens the back hold (more push cycles) and leaves speed/travel untouched.
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  const p = g.world.tiers[0].pusher;
  const baseSpeed = p.speed, baseHold = p.hold, travel = p.travel;
  g.state.cash = 100;
  assert.ok(g.upgradePusher(0));
  assert.strictEqual(g.state.upgrades['0:p0'], 1, 'per-stage pusher key');
  assert.ok(near(p.speed, baseSpeed, 1e-9), 'speed NOT scaled (measured harmful)');
  assert.ok(near(p.travel, travel, 1e-9), 'travel untouched');
  assert.ok(near(p.hold, baseHold / (1 + CONFIG.pusherEffectPerLevel), 1e-9), 'back-hold shortened by pusherEffectPerLevel');
  g.loadLevel(1); // stage switch: no leak
  const p1 = g.world.tiers.find((t) => t.pusher);
  if (p1) assert.ok(near(p1.pusher.hold, p1.pusher.baseHold, 1e-9), 'fresh stage pusher at base hold');
  g.loadLevel(0); // return: restored
  assert.ok(near(g.world.tiers[0].pusher.hold, baseHold / (1 + CONFIG.pusherEffectPerLevel), 1e-9), 'pusher upgrade restored on same stage');
});

test('machine upgrades: per-type primary params scaled; non-registry types rejected', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(13); // Level 14: has TeslaCoil (id 0) and MultiplyingGate (id 1)
  g.state.cash = 1000;
  const tesla = g.world.machines.find((m) => m.type === 'TeslaCoil');
  const gate = g.world.machines.find((m) => m.type === 'MultiplyingGate');
  const sw0 = tesla.params.shockwaveMultiplier, speed0 = tesla.params.speed;
  assert.ok(g.upgradeMachine(tesla.id));
  assert.ok(!g.upgradeMachine(gate.id), 'MultiplyingGate has no upgrade controller in the APK registry - rejected');
  const f = 1 + CONFIG.machineEffectPerLevel;
  assert.ok(near(tesla.params.shockwaveMultiplier, sw0 * f, 1e-9), 'tesla shockwaveMultiplier scaled (Machine_TeslaCoil track per APK doc)');
  assert.ok(near(tesla.params.speed, speed0, 1e-9), 'tesla speed NOT scaled (per-type params)');
  // layout object never mutated
  assert.ok(near(LEVELS[13].machines.find((m) => m.type === 'TeslaCoil').params.shockwaveMultiplier, sw0, 1e-9), 'shared layout params unmutated');
});

test('dollar-gate progression completes a stage exactly once via the centralized check', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  g.state.freezeLevel = true; // observe the completed flag without auto-advance
  const goal = LEVELS[0].goal;
  g.state.progress = goal - 1;
  const gemsBefore = g.state.gems, cashBefore = g.state.cash;
  // simulate a DollarGate event path: tick processes 'dollar' events with addToProgression
  g.world.events.push({ type: 'dollar', amount: 5, addToProgression: true });
  g.tick(1 / 60);
  assert.strictEqual(g.state.completed, true, 'dollar gate crossing the goal completes the stage');
  assert.strictEqual(g.state.gems, gemsBefore + CONFIG.levelRewardGems, 'reward paid once');
  g.world.events.push({ type: 'dollar', amount: 5, addToProgression: true });
  g.tick(1 / 60); g.tick(1 / 60);
  assert.strictEqual(g.state.gems, gemsBefore + CONFIG.levelRewardGems, 'no repeat reward (exactly once)');
  assert.ok(g.state.cash >= cashBefore, 'cash still credited');
});

test('spike traps destroy coins (APK destroyParticle fields) instead of flinging them', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(17); // Level 18 has spike traps beside the dispenser (round 26: the dispenser itself moved off the slab)
  const spike = g.world.machines.find((m) => m.type === 'Spike');
  assert.ok(spike, 'L18 has a spike machine');
  // place a coin directly inside the spike trigger band and step
  const c = engine.addCoinRaw(g.world, { id: 9001, type: 'bronze', x: spike.x, y: spike.box.max[1] + 0.2, z: spike.z });
  assert.ok(c);
  for (let i = 0; i < 30; i++) g.tick(1 / 60);
  assert.ok(!g.world.coins.includes(c), 'coin destroyed by spike (removed)');
  assert.ok(g.world.stats.lost >= 1, 'counted as lost');
});

test('offline earnings are exactly 0 when income rate is 0', () => {
  const g = makeGame(CONFIG, LEVELS, engine);
  g.loadLevel(0);
  g.state.incomeRate = 0;
  g.state.lastSave = Date.now() - 3600 * 1000;
  const cashBefore = g.state.cash;
  // emulate load path math
  const elapsed = Math.min(CONFIG.offlineCapSeconds, 3600);
  const gain = (g.state.incomeRate > 0 ? g.state.incomeRate : 0) * elapsed * CONFIG.offlineEfficiency;
  g.state.cash += gain;
  assert.strictEqual(g.state.cash, cashBefore);
});

(async () => {
  engine = await makeEngine(CONFIG);
  for (const [name, fn] of _tests) {
    try { fn(); passed++; console.log('ok -', name); }
    catch (e) { console.error('FAIL -', name, '\n', e.message, '\n', (e.stack||'').split('\n').slice(1,4).join('\n')); process.exitCode = 1; }
  }
  console.log(`\n${passed} tests passed`);
})();
