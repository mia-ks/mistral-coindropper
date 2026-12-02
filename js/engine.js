// Multi-tier coin-machine physics on Rapier (vendored js/vendor/rapier.cjs, WASM).
// Stationary collision surfaces are REAL extracted geometry: MeshColliders become Rapier
// trimesh colliders built from the original Unity mesh (transformed by the exported world
// matrix, x-mirrored like the renderer), BoxColliders become Rapier cuboids from their
// world AABB. Coins are true Rapier CYLINDER colliders (R=coinR, halfHeight=coinH/2,
// axis=Y - exactly the dimensions the renderer draws). The pusher assembly (plate +
// DozerWall) is a pair of KINEMATIC POSITION-BASED bodies driven by the extracted
// controller; their per-substep target translation is set exactly once
// (setNextKinematicTranslation), so Rapier derives the push velocity from the motion
// delta - no double-applied translations, no missed kinematic target updates.
// All contact generation/solving is Rapier's own broad/narrow phase + PGS solver - the
// custom cannon-es narrowphase, flat-disc rules and position-phase projection from the
// previous engine are gone. The analytic tier/wall metadata (base bounds, edge walls,
// open edge, exit/breach classifier) is kept for game logic and tests only.
const RAPIER = (typeof module !== 'undefined' && module.exports)
  ? require('./vendor/rapier.cjs')
  : window.RAPIER;
const _MESH_LIB = (typeof module !== 'undefined' && module.exports)
  ? require('./meshlib.js').MESH_LIB
  : MESH_LIB;

let _rapierInit = null;
async function ensureRapier() {
  if (!_rapierInit) _rapierInit = RAPIER.init();
  await _rapierInit;
}

// ---- minimal facade over Rapier rigid bodies ----
// The game logic reads/writes body.position / body.velocity / body.quaternion /
// body.angularVelocity with plain {x,y,z,w} fields and .set/.copy/.scale/.mult/.toArray -
// exactly the cannon-es field API, here backed by Rapier's translation/linvel/rotation.
function qmul(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}
function axisAngleQuat(axis, angle) {
  const h = angle / 2, s = Math.sin(h);
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(h) };
}
class FVec {
  constructor(body, kind) { this._b = body; this._k = kind; } // kind: 'pos' | 'vel' | 'ang'
  _get() {
    const rb = this._b.rb;
    return this._k === 'pos' ? rb.translation() : this._k === 'vel' ? rb.linvel() : rb.angvel();
  }
  _set(v) {
    const rb = this._b.rb;
    if (this._k === 'pos') rb.setTranslation(v, true);
    else if (this._k === 'vel') rb.setLinvel(v, true);
    else rb.setAngvel(v, true);
  }
  get x() { return this._get().x; } set x(v) { const p = this._get(); p.x = v; this._set(p); }
  get y() { return this._get().y; } set y(v) { const p = this._get(); p.y = v; this._set(p); }
  get z() { return this._get().z; } set z(v) { const p = this._get(); p.z = v; this._set(p); }
  set(x, y, z) { this._set({ x, y, z }); }
  copy(o) { this._set({ x: o.x, y: o.y, z: o.z }); }
  scale(k, out) {
    const p = this._get();
    const r = { x: p.x * k, y: p.y * k, z: p.z * k };
    this._set(r);
    if (out && out !== this) out.set(r.x, r.y, r.z);
    return out || this;
  }
}
class FQuat {
  constructor(body) { this._b = body; }
  _get() { return this._b.rb.rotation(); }
  _set(q) { this._b.rb.setRotation(q, true); }
  get x() { return this._get().x; } set x(v) { const q = this._get(); q.x = v; this._set(q); }
  get y() { return this._get().y; } set y(v) { const q = this._get(); q.y = v; this._set(q); }
  get z() { return this._get().z; } set z(v) { const q = this._get(); q.z = v; this._set(q); }
  get w() { return this._get().w; } set w(v) { const q = this._get(); q.w = v; this._set(q); }
  set(x, y, z, w) { this._set({ x, y, z, w }); }
  copy(o) { this._set({ x: o.x, y: o.y, z: o.z, w: o.w }); }
  mult(q, out) { // cannon semantics: out = this * q
    const r = qmul(this._get(), (q && q._b) ? q._get() : q);
    this._set(r);
    if (out && out !== this) out.set(r.x, r.y, r.z, r.w);
    return out || this;
  }
  toArray() { const q = this._get(); return [q.x, q.y, q.z, q.w]; }
}
class FBody {
  constructor(rb, kind) {
    this.rb = rb;
    this.kind = kind; // 'fixed' | 'kinematic' | 'dynamic'
    this.position = new FVec(this, 'pos');
    this.velocity = new FVec(this, 'vel');
    this.angularVelocity = new FVec(this, 'ang');
    this.quaternion = new FQuat(this);
  }
}
class PhysWorld {
  constructor(world) { this.world = world; this.bodies = new Set(); }
  addBody(b) { this.bodies.add(b); }
  removeBody(b) { this.world.removeRigidBody(b.rb); this.bodies.delete(b); }
  step(h) { this.world.timestep = h; this.world.step(); }
}

async function makeEngine(CONFIG) {
  await ensureRapier();
  const W = CONFIG.world;

  function yawDir(yawDeg) {
    const r = (yawDeg * Math.PI) / 180;
    return [Math.sin(r), Math.cos(r)]; // Unity local +z in world x-z
  }

  function inRect(x, z, minX, maxX, minZ, maxZ, m = 0) {
    return x >= minX - m && x <= maxX + m && z >= minZ - m && z <= maxZ + m;
  }

  function wallRect(w) {
    return {
      minX: w.min[0], maxX: w.max[0], minY: w.min[1], maxY: w.max[1], minZ: w.min[2], maxZ: w.max[2],
      go: w.go || null, col: w.col || null, meshRef: w.meshRef || null,
      inward: w.inward || null,
      active: w.active !== false, runtimeWall: !!w.runtimeWall, // round 26: prefab-active flag kept for collider filtering
    };
  }

  // Per-edge top elevation of the static retaining walls lying ALONG each base edge
  // (thin on the edge axis, within 0.8 of the edge line, spanning the other axis).
  function edgeWallTops(walls, bminX, bmaxX, bminZ, bmaxZ) {
    const tops = { minX: -Infinity, maxX: -Infinity, minZ: -Infinity, maxZ: -Infinity };
    const edgeDist = (v0, v1, e) => Math.max(0, e - v1, v0 - e);
    for (const w of walls) {
      const spansZ = w.minX <= bmaxX + 0.01 && w.maxX >= bminX - 0.01;
      const spansX = w.minZ <= bmaxZ + 0.01 && w.maxZ >= bminZ - 0.01;
      if (edgeDist(w.minX, w.maxX, bminX) < 0.8 && w.maxX - w.minX < 1.6 && spansZ) tops.minX = Math.max(tops.minX, w.maxY);
      if (edgeDist(w.minX, w.maxX, bmaxX) < 0.8 && w.maxX - w.minX < 1.6 && spansZ) tops.maxX = Math.max(tops.maxX, w.maxY);
      if (edgeDist(w.minZ, w.maxZ, bminZ) < 0.8 && w.maxZ - w.minZ < 1.6 && spansX) tops.minZ = Math.max(tops.minZ, w.maxY);
      if (edgeDist(w.minZ, w.maxZ, bmaxZ) < 0.8 && w.maxZ - w.minZ < 1.6 && spansX) tops.maxZ = Math.max(tops.maxZ, w.maxY);
    }
    return tops;
  }

  // world-space triangles of a mesh wall (cached), for mesh-accurate breach tests
  function wallTris(w) {
    if (w._tris) return w._tris;
    const tris = [];
    if (w.meshRef && _MESH_LIB[w.meshRef.mesh]) {
      const mesh = _MESH_LIB[w.meshRef.mesh];
      const m = w.meshRef.mat;
      for (const sub of mesh.subs) {
        const base = [];
        for (const p of sub.pos) {
          const x = p[0] / 1000, y = p[1] / 1000, z = p[2] / 1000; // mesh lib quantized x1000
          base.push([
            m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            m[2] * x + m[6] * y + m[10] * z + m[14]]);
        }
        for (let k = 0; k + 2 < sub.idx.length + 1 && k + 2 <= sub.idx.length; k += 3) {
          tris.push([base[sub.idx[k]], base[sub.idx[k + 1]], base[sub.idx[k + 2]]]);
        }
      }
    }
    w._tris = tris;
    return tris;
  }


  // Was the coin, at the moment it crossed a base edge, blocked by a wall that should
  // have stopped it? A wall on the edge "covers" the crossing if it is thin on the edge
  // axis, near the edge line, and spans the coin's position on the other axis. Breach =
  // the coin's CENTER is beyond the wall's OUTER face (a genuine through-wall pass: it
  // crossed the wall's whole thickness) while below the wall top (went over -> not a
  // breach). This geometric test is robust to overlapping extracted colliders: a coin
  // wedged between two overlapping walls never gets its center past either outer face.
  function edgeWallBreach(t, edge, c, crossY) {
    // crossY = height at which the coin actually crossed the base edge (tracked while the
    // coin was still supported, possibly on the plate overhang). A coin that went OVER a
    // wall's top while airborne and fell behind it is a loss (exit), not a through-breach:
    // classify with the crossing height, not the height when support was finally lost.
    const cy = crossY != null ? crossY : c.y;
    const bot = cy - c.h / 2, top = cy + c.h / 2;
    const bminX = t.baseMinX, bmaxX = t.baseMaxX, bminZ = t.baseMinZ, bmaxZ = t.baseMaxZ;
    const edgeDist = (v0, v1, e) => Math.max(0, e - v1, v0 - e);
    let best = null;
    for (const w of t.walls) {
      let on = false, outer = null; // outer face coordinate on the edge axis
      if (edge === 'minX' && edgeDist(w.minX, w.maxX, bminX) < 0.8 && w.maxX - w.minX < 1.6 && c.z >= w.minZ - c.r && c.z <= w.maxZ + c.r) { on = true; outer = w.minX; }
      if (edge === 'maxX' && edgeDist(w.minX, w.maxX, bmaxX) < 0.8 && w.maxX - w.minX < 1.6 && c.z >= w.minZ - c.r && c.z <= w.maxZ + c.r) { on = true; outer = w.maxX; }
      if (edge === 'minZ' && edgeDist(w.minZ, w.maxZ, bminZ) < 0.8 && w.maxZ - w.minZ < 1.6 && c.x >= w.minX - c.r && c.x <= w.maxX + c.r) { on = true; outer = w.minZ; }
      if (edge === 'maxZ' && edgeDist(w.minZ, w.maxZ, bmaxZ) < 0.8 && w.maxZ - w.minZ < 1.6 && c.x >= w.minX - c.r && c.x <= w.maxX + c.r) { on = true; outer = w.maxZ; }
      if (!on) continue;
      // for mesh (curved) walls the top height varies along the span - use the actual
      // triangle top near the crossing point, not the AABB max
      let topY = w.maxY;
      if (w.meshRef) {
        const tris = wallTris(w);
        topY = -Infinity;
        for (const tri of tris) {
          const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
          if (Math.hypot(cx - c.x, cz - c.z) > c.r + 0.6) continue;
          topY = Math.max(topY, tri[0][1], tri[1][1], tri[2][1]);
        }
        if (topY === -Infinity) topY = w.maxY;
      }
      if (cy >= topY - 0.05) continue; // coin center at/above the local wall top at crossing: went over, not through
      if (top <= w.minY + 0.01) continue; // coin is below the wall bottom: the wall never covered it
      let past = false;
      if (edge === 'minX') past = c.x < outer - 0.02;
      if (edge === 'maxX') past = c.x > outer + 0.02;
      if (edge === 'minZ') past = c.z < outer - 0.02;
      if (edge === 'maxZ') past = c.z > outer + 0.02;
      if (past) { best = w.maxY; break; }
    }
    return best;
  }



  function normalizeTier(t) {
    const f = t.floor;
    const tier = {
      name: t.name,
      minX: f.min[0], maxX: f.max[0], minZ: f.min[2], maxZ: f.max[2],
      floorTop: f.min[1], top: f.min[1],
      cx: (f.min[0] + f.max[0]) / 2, cz: (f.min[2] + f.max[2]) / 2,
      visual: t.visual,
      walls: (t.walls || []).map(wallRect),
      pusher: null,
    };
    tier.edgeWall = edgeWallTops(tier.walls, tier.minX, tier.maxX, tier.minZ, tier.maxZ);
    const p = t.pusher;
    if (p && p.box) {
      const b = p.box;
      const axis = p.axis || 'x';
      const sign = (p.sign != null ? p.sign : 1);
      const ax = axis === 'x' ? sign : 0, az = axis === 'z' ? sign : 0;
      // controller origin (inner 'Pusher' node world pos, exported): rest pose
      const origin = p.origin || [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      const back = axis === 'x' ? origin[0] : origin[2];
      const travel = Math.max(0.3, p.travel != null ? p.travel : 2);
      tier.pusher = {
        ax, az, axis, sign, back, travel, origin,
        wall: p.wall ? wallRect(p.wall) : null,
        // the plate collider's own footprint at rest, preserving its offset from the
        // controller origin
        boxRest: { minX: b.min[0], maxX: b.max[0], minY: b.min[1], maxY: b.max[1], minZ: b.min[2], maxZ: b.max[2], top: b.max[1] },
        pcx: (b.min[0] + b.max[0]) / 2, pcz: (b.min[2] + b.max[2]) / 2,
        speed: (p.speed != null ? p.speed : 2) * W.scale,
        hold: p.backHoldDuration != null ? p.backHoldDuration : 1,
        w: axis === 'x' ? b.max[2] - b.min[2] : b.max[0] - b.min[0],
        d: axis === 'x' ? b.max[0] - b.min[0] : b.max[2] - b.min[2],
        h: Math.max(0.6, b.max[1] - b.min[1]),
        y: (b.min[1] + b.max[1]) / 2,
        t: 0, pos: back, vel: 0,
        openEdge: sign > 0 ? (axis === 'x' ? 'maxX' : 'maxZ') : (axis === 'x' ? 'minX' : 'minZ'),
        plateBody: null, wallBody: null,
      };
      tier.pusher.pos = back;
      // base bounds = the stationary floor collider's footprint (the true platform).
      // minX..maxZ become the union of base + plate-at-rest, used only for rendering,
      // machine attachment and classification - never for physics (cannon-es owns that)
      tier.baseMinX = tier.minX; tier.baseMaxX = tier.maxX; tier.baseMinZ = tier.minZ; tier.baseMaxZ = tier.maxZ;
      tier.minX = Math.min(tier.minX, b.min[0]); tier.maxX = Math.max(tier.maxX, b.max[0]);
      tier.minZ = Math.min(tier.minZ, b.min[2]); tier.maxZ = Math.max(tier.maxZ, b.max[2]);
      tier.cx = (tier.minX + tier.maxX) / 2; tier.cz = (tier.minZ + tier.maxZ) / 2;
      tier.plateTop = b.max[1];
      tier.top = Math.max(tier.top, tier.plateTop);
    }
    return tier;
  }

  function normalizeMachine(m, tiers) {
    let best = -1, bd = Infinity, bo = -1, boArea = 0;
    for (let i = 0; i < tiers.length; i++) {
      const t = tiers[i];
      const d = Math.hypot(m.pos[0] - t.cx, m.pos[2] - t.cz);
      if (d < bd) { bd = d; best = i; }
      if (m.box) {
        const ox = Math.min(m.box.max[0], t.maxX) - Math.max(m.box.min[0], t.minX);
        const oz = Math.min(m.box.max[2], t.maxZ) - Math.max(m.box.min[2], t.minZ);
        const area = Math.max(0, ox) * Math.max(0, oz);
        if (area > boArea) { boArea = area; bo = i; }
      }
    }
    if (bo >= 0) best = bo;
    const p = m.params;
    const pad = 0.3;
    const zone = m.box
      ? { minX: m.box.min[0] - pad, maxX: m.box.max[0] + pad, minZ: m.box.min[2] - pad, maxZ: m.box.max[2] + pad }
      : { minX: m.pos[0] - (p.r || 25), maxX: m.pos[0] + (p.r || 25), minZ: m.pos[2] - (p.r || 25), maxZ: m.pos[2] + (p.r || 25) };
    // Round 24/25: upgrade level must change actual behaviour - scale the machine's
    // PRIMARY per-type effect params (CONFIG.machineUpgradeParams) by
    // (1 + machineEffectPerLevel*(level-1)). Clone params so the shared level layout
    // is never mutated.
    const level = p.level || 1;
    let params = p;
    if (level > 1) {
      params = { ...p };
      const f = 1 + (level - 1) * (CONFIG.machineEffectPerLevel || 0.2);
      const keys = (CONFIG.machineUpgradeParams && CONFIG.machineUpgradeParams[m.type]) || ['speed'];
      for (const k of keys) if (typeof params[k] === 'number') params[k] *= f;
    }
    return {
      id: m.id, type: m.type, go: m.go, x: m.pos[0], y: m.pos[1], z: m.pos[2],
      yaw: m.yaw, tierIdx: m.tierName != null ? tiers.findIndex((t) => t.name === m.tierName) : best,
      tierIdxFallback: best, params, zone, box: m.box || null, exit: m.exit || null, visual: m.visual || null,
      path: m.path || null, // round 26: extracted 'Points' path for MovingPlatform/MovingMagnet
      // round 26: attractionPoint child transform (MagnetInteraction.attractionPoint) and,
      // for path movers, the interacting head (plate/trigger box) offset+half extents from
      // the path point - the APK moves the NODE along Points, the hardware is a child offset.
      attr: m.attrPoint ? { x: m.attrPoint[0], y: m.attrPoint[1], z: m.attrPoint[2] } : null,
      head: m.head || null,
      t: 0, pulse: 0, on: true, platT: 0, platPos: 0, magPos: 0, level,
      moverPos: null, moverVel: [0, 0, 0], moverOff: null,
    };
  }




  // ---- Rapier world construction ----
  // World-space triangles of a MeshCollider instance (meshlib quantized x1000, x-mirrored
  // verts, conjugated column-major instance matrix) - exactly what the renderer draws.
  function trimeshFromRef(meshRef) {
    const mesh = _MESH_LIB[meshRef.mesh];
    if (!mesh) return null;
    const m = meshRef.mat; // column-major 4x4, already x-mirrored (conjugated)
    const pos = [], idx = [];
    for (const sub of mesh.subs) {
      const base = pos.length / 3;
      for (const p of sub.pos) {
        const x = p[0] / 1000, y = p[1] / 1000, z = p[2] / 1000;
        pos.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      for (const i of sub.idx) idx.push(base + i);
    }
    if (!pos.length) return null;
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }

  // One fixed Rapier body per exported collider. Cuboids: the body stays at the origin and
  // the collider carries the single world-space translation (center) - the translation is
  // applied exactly once. Trimeshes: vertices are already world-space, body at origin,
  // no collider translation.
  function staticBodyFor(w, phys) {
    let desc = null, isMesh = false, aabb = null;
    if (w.meshRef) {
      const t = trimeshFromRef(w.meshRef);
      if (t) {
        desc = RAPIER.ColliderDesc.trimesh(t.pos, t.idx);
        isMesh = true;
        let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < t.pos.length; i += 3) {
          for (let k = 0; k < 3; k++) {
            mn[k] = Math.min(mn[k], t.pos[i + k]);
            mx[k] = Math.max(mx[k], t.pos[i + k]);
          }
        }
        aabb = { lowerBound: { x: mn[0], y: mn[1], z: mn[2] }, upperBound: { x: mx[0], y: mx[1], z: mx[2] } };
      }
    }
    if (!desc) {
      desc = RAPIER.ColliderDesc.cuboid(
        (w.maxX - w.minX) / 2, (w.maxY - w.minY) / 2, (w.maxZ - w.minZ) / 2);
      desc.setTranslation((w.minX + w.maxX) / 2, (w.minY + w.maxY) / 2, (w.minZ + w.maxZ) / 2); // ColliderDesc.setTranslation takes 3 numbers in rapier 0.21
      aabb = { lowerBound: { x: w.minX, y: w.minY, z: w.minZ }, upperBound: { x: w.maxX, y: w.maxY, z: w.maxZ } };
    }
    // conveyor belt / chute / slide surfaces: near-frictionless so the imposed belt
    // velocity is not cancelled by contact friction and coins slide freely down chutes
    // (Unity's belt runs the same way - the interaction drives the coin velocity each
    // fixed step; the APK's slide chutes visibly slide coins in gameplay)
    // low friction only on REAL trimesh chute/slide/belt surfaces (meshRef) - coins
    // slide down chutes freely; box walls (incl. tier side walls named *Curve*) keep
    // normal grip so piles against retaining walls don't slump into deeper overlap
    if (w.go === 'Coveyor_Belt' || (w.meshRef && /Curve|Slide|Coveyor/.test(w.go || ''))) desc.setFriction(0.05).setRestitution(0.02);
    else desc.setFriction(0.55).setRestitution(0.08);
    const rb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const col = phys.world.createCollider(desc, rb);
    const b = new FBody(rb, 'fixed');
    b.collider = col; b.isMesh = isMesh; b.aabb = aabb;
    phys.addBody(b);
    return b;
  }

  function createWorld(level) {
    const tiers = level.tiers.map(normalizeTier);
    const levelWalls = (level.walls || []).map(wallRect);
    const allWalls = [...levelWalls];
    for (const t of tiers) allWalls.push(...t.walls);
    const machines = level.machines.map((m) => normalizeMachine(m, tiers));
    for (const m of machines) if (m.tierIdx < 0) m.tierIdx = m.tierIdxFallback;
    const collector = level.collector && level.collector.box
      ? { minX: level.collector.box.min[0], maxX: level.collector.box.max[0], minY: level.collector.box.min[1], maxY: level.collector.box.max[1], minZ: level.collector.box.min[2], maxZ: level.collector.box.max[2] }
      : null;
    const portals = machines.filter((m) => m.type === 'Portal');
    const surfaces = machines
      .filter((m) => m.type === 'ConveyorBelt' && m.visual)
      .map((m) => ({
        machine: m.id,
        minX: m.visual.min[0], maxX: m.visual.max[0],
        minZ: m.visual.min[2], maxZ: m.visual.max[2],
        top: m.visual.max[1],
      }));

    // --- Rapier physics world ---
    const rw = new RAPIER.World({ x: 0, y: -W.gravity, z: 0 });
    rw.numSolverIterations = 8;
    const phys = new PhysWorld(rw);

    // stationary collision surfaces: every exported wall collider (level + tier), every
    // tier floor source, the BG_New housing - as Rapier trimesh (MeshCollider, real curved
    // geometry) or cuboid (BoxCollider, world AABB)
    const staticBodies = [];
    for (const w of allWalls) staticBodies.push(staticBodyFor(w, phys));
    for (let ti = 0; ti < tiers.length; ti++) {
      const srcs = (level.tiers[ti].floor && level.tiers[ti].floor.sources) || [];
      for (const src of srcs) staticBodies.push(staticBodyFor(wallRect(src), phys));
    }
    // BG_New environmental housing: the REAL Background.001 mesh as a static trimesh
    // (its enabled, non-convex MeshCollider in the APK). In Unity, coins (convex mesh
    // colliders) collide with this non-convex mesh collider, while the kinematic pusher
    // (box + kinematic Rigidbody vs static mesh) gets no response and passes through the
    // housing plane - the plate's rear overhang pokes through and is concealed by the
    // backdrop. Rapier reproduces exactly that: fixed trimesh collides with the dynamic
    // cylinder coins; kinematic position-based pushers are not blocked by fixed bodies
    // unless driven into them (they are, by design, driven through the plane).
    if (level.bg && level.bg.meshRef) {
      const bgw = wallRect({
        go: 'BG_New', col: 'MeshCollider', meshRef: level.bg.meshRef,
        min: level.bg.aabb.min, max: level.bg.aabb.max,
      });
      const bgBody = staticBodyFor(bgw, phys);
      bgBody.bgGoPid = level.bg.goPid || null;
      staticBodies.push(bgBody);
    }
    // conveyor-belt walkable tops as fixed cuboids
    for (const s of surfaces) {
      const desc = RAPIER.ColliderDesc.cuboid((s.maxX - s.minX) / 2, 0.5, (s.maxZ - s.minZ) / 2)
        .setTranslation((s.minX + s.maxX) / 2, s.top - 0.5, (s.minZ + s.maxZ) / 2)
        .setFriction(0.55).setRestitution(0.08);
      const rb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const col = phys.world.createCollider(desc, rb);
      const b = new FBody(rb, 'fixed');
      b.collider = col; b.isMesh = false;
      b.aabb = { lowerBound: { x: s.minX, y: s.top - 1, z: s.minZ }, upperBound: { x: s.maxX, y: s.top, z: s.maxZ } };
      phys.addBody(b);
      staticBodies.push(b);
    }

    // spinning kinematic platforms (extracted kinematic Rigidbody + RotateObject +
    // solid BoxCollider, e.g. the Level 12 dispenser turntable): KINEMATIC POSITION-BASED
    // bodies whose rotation target is set once per substep (q0 * Rot(axis, omega*t))
    const spinners = (level.spinners || []).map((s) => {
      const gs = s.goScale || [1, 1, 1];
      const desc = RAPIER.ColliderDesc.cuboid(
        (s.colSize[0] * gs[0]) / 2, (s.colSize[1] * gs[1]) / 2, (s.colSize[2] * gs[2]) / 2)
        .setTranslation(s.colCenter[0] * gs[0], s.colCenter[1] * gs[1], s.colCenter[2] * gs[2])
        .setFriction(0.55).setRestitution(0.08);
      const rb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(s.origin[0], s.origin[1], s.origin[2])
        .setRotation({ x: s.quat[0], y: s.quat[1], z: s.quat[2], w: s.quat[3] }));
      const col = phys.world.createCollider(desc, rb);
      const b = new FBody(rb, 'fixed');
      b.collider = col; b.isMesh = false;
      phys.addBody(b);
      const axis = { x: s.axisSpin[0], y: s.axisSpin[1], z: s.axisSpin[2] };
      const omega = (s.degPerSec * Math.PI) / 180;
      const q0 = { x: s.quat[0], y: s.quat[1], z: s.quat[2], w: s.quat[3] };
      // constant world-space angular velocity (spin about a body-local axis is invariant)
      const wWorld = qmul({ x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: 0, w: 1 }); // placeholder, set below
      const av = axisAngleQuat(axis, omega); // per-second rotation; velocity = axis*omega
      const wV = { x: axis.x * omega, y: axis.y * omega, z: axis.z * omega };
      return { go: s.go, goPid: s.goPid, box: s.box || null, body: b, q0, axis, omega, wWorld: wV, t: 0 };
    });

    // kinematic pusher assemblies (plate + DozerWall cuboids, driven by the controller)
    for (const t of tiers) {
      const p = t.pusher;
      if (!p) continue;
      const b = p.boxRest;
      const plateDesc = RAPIER.ColliderDesc.cuboid(
        (b.maxX - b.minX) / 2, (b.maxY - b.minY) / 2, (b.maxZ - b.minZ) / 2)
        .setFriction(0.55).setRestitution(0.08);
      const plateRb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2));
      phys.world.createCollider(plateDesc, plateRb);
      p.plateBody = new FBody(plateRb, 'kinematic');
      phys.addBody(p.plateBody);
      if (p.wall) {
        const w = p.wall;
        const wallDesc = RAPIER.ColliderDesc.cuboid(
          (w.maxX - w.minX) / 2, (w.maxY - w.minY) / 2, (w.maxZ - w.minZ) / 2)
          .setFriction(0.55).setRestitution(0.08);
        const wallRb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation((w.minX + w.maxX) / 2, (w.minY + w.maxY) / 2, (w.minZ + w.maxZ) / 2));
        phys.world.createCollider(wallDesc, wallRb);
        p.wallBody = new FBody(wallRb, 'kinematic');
        phys.addBody(p.wallBody);
      }
    }

    // static-geometry metadata for tests/classification (aabb + collider handles; NOT used
    // by the solver - Rapier's broad/narrow phase owns collision)
    const _posGeoms = staticBodies.map((b) => ({ body: b, aabb: b.aabb, collider: b.collider, isMesh: b.isMesh }));

    return {
      level, tiers, machines, portals, collector, surfaces, walls: allWalls, spinners,
      spawn: level.spawn,
      coins: [], events: [], time: 0, nextCoinId: 1,
      stats: { exits: {}, breaches: 0, breachLog: [], collected: 0, lost: 0 },
      killY: collector ? collector.minY - W.killMargin : -60,
      phys, staticBodies, _posGeoms,
    };
  }

  function makeCoinBody(world) {
    // true cylinder collider: axis = local Y, radius coinR, halfHeight coinH/2 - exactly
    // the geometry the renderer draws. Body position = coin center. Rapier's native
    // cylinder-cylinder / cylinder-cuboid / cylinder-trimesh contacts do the solving.
    const rb = world.phys.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setLinearDamping(0.01).setAngularDamping(0.15).setCanSleep(false));
    const col = RAPIER.ColliderDesc.cylinder(W.coinH / 2, W.coinR)
      .setMass(1).setFriction(0.5).setRestitution(0.06);
    world.phys.world.createCollider(col, rb);
    const b = new FBody(rb, 'dynamic');
    b.isCoin = true;
    rb.isCoin = true; // expando on the raw Rapier body, readable from collider.parent()
    world.phys.addBody(b);
    return b;
  }

  function dropCoin(world, typeDef) {
    if (world.coins.length >= W.maxCoins) {
      const old = world.coins.shift();
      world.phys.removeBody(old.body);
      world.events.push({ type: 'evict', coin: old });
    }
    const sp = world.spawn.point || world.spawn.pos;
    const body = makeCoinBody(world);
    // spawn at the extracted dispenser point; the real chute colliders guide the coin.
    // If the spawn point lies inside a solid gate-frame collider (the extracted point is
    // the gate mouth reference), spawn just below the lowest such collider so the coin
    // drops through the gate opening instead of resting on the frame.
    const sx = sp[0] + (Math.random() - 0.5) * 0.6, sz = sp[2] + (Math.random() - 0.5) * 0.6;
    let sy = sp[1];
    for (const w of world.walls) {
      if (sy > w.minY && sy < w.maxY && inRect(sx, sz, w.minX, w.maxX, w.minZ, w.maxZ, 0.1)) {
        // lower so the whole CYLINDER (center = body.y, half-height H/2) clears the collider bottom
        sy = Math.min(sy, w.minY - W.coinH / 2 - 0.05);
      }
    }
    body.position.set(sx, sy, sz);
    body.velocity.set(0, -1, 0);
    const c = {
      id: world.nextCoinId++, type: typeDef.id,
      x: body.position.x, y: body.position.y, z: body.position.z,
      vx: 0, vy: -1, vz: 0,
      r: W.coinR, h: W.coinH, mult: 1,
      falling: true, tier: -1, surface: null,
      gates: new Set(), portalT: {}, holdT: {},
      rx: 0, rz: 0, q: [0, 0, 0, 1],
      body,
    };
    body.coinId = c.id;
    world.coins.push(c);
    return c;
  }

  function addCoinRaw(world, data) {
    const body = makeCoinBody(world);
    body.position.set(data.x, data.y, data.z);
    body.velocity.set(data.vx || 0, data.vy || 0, data.vz || 0);
    if (data.q) body.quaternion.set(data.q[0], data.q[1], data.q[2], data.q[3]);
    if (data.avx != null || data.avy != null || data.avz != null) body.angularVelocity.set(data.avx || 0, data.avy || 0, data.avz || 0); // Round 25: restore spin
    const c = {
      id: data.id, type: data.type, x: data.x, y: data.y, z: data.z,
      vx: data.vx || 0, vy: data.vy || 0, vz: data.vz || 0, r: W.coinR, h: W.coinH,
      mult: data.mult || 1, falling: !!data.falling, tier: data.tier != null ? data.tier : -1, surface: data.surface != null ? data.surface : null,
      gates: new Set(data.gates || []), portalT: data.portalT || {}, holdT: data.holdT || {},
      rx: data.rx || 0, rz: data.rz || 0, q: data.q || [0, 0, 0, 1],
      body,
    };
    body.coinId = c.id;
    if (world.nextCoinId <= c.id) world.nextCoinId = c.id + 1;
    world.coins.push(c);
    return c;
  }

  // test/helper: write fields straight into the physics body
  function setCoin(world, c, props) {
    if (props.x !== undefined || props.y !== undefined || props.z !== undefined) {
      c.body.position.set(
        props.x !== undefined ? props.x : c.body.position.x,
        props.y !== undefined ? props.y : c.body.position.y,
        props.z !== undefined ? props.z : c.body.position.z);
    }
    if (props.vx !== undefined || props.vy !== undefined || props.vz !== undefined) {
      c.body.velocity.set(
        props.vx !== undefined ? props.vx : c.body.velocity.x,
        props.vy !== undefined ? props.vy : c.body.velocity.y,
        props.vz !== undefined ? props.vz : c.body.velocity.z);
    }
    if (props.q) c.body.quaternion.set(props.q[0], props.q[1], props.q[2], props.q[3]);
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'falling', 'tier', 'mult', 'surface']) {
      if (props[k] !== undefined) c[k] = props[k];
    }
  }

  function setPusher(world, ti, on) {
    const t = world.tiers[ti];
    if (!t || !t.pusher) return;
    if (!on) {
      if (t.pusher.plateBody) world.phys.removeBody(t.pusher.plateBody);
      if (t.pusher.wallBody) world.phys.removeBody(t.pusher.wallBody);
      t.pusher.plateBody = null; t.pusher.wallBody = null;
      t.pusher = null;
    }
  }



  // ---- analytic metadata helpers (game logic / classification / tests) ----

  function pusherPlateRect(tier) {
    const p = tier.pusher;
    if (!p) return null;
    const delta = p.pos - p.back;
    const b = p.boxRest;
    if (p.axis === 'x') return { minX: b.minX + delta, maxX: b.maxX + delta, minZ: b.minZ, maxZ: b.maxZ, y: p.y, h: p.h, top: b.top };
    return { minX: b.minX, maxX: b.maxX, minZ: b.minZ + delta, maxZ: b.maxZ + delta, y: p.y, h: p.h, top: b.top };
  }

  function supportTopAt(tier, x, z) {
    const p = tier.pusher;
    if (p && p.boxRest) {
      const pr = pusherPlateRect(tier);
      if (pr && x >= pr.minX && x <= pr.maxX && z >= pr.minZ && z <= pr.maxZ) return pr.top;
    }
    return tier.floorTop;
  }

  function supportTierAt(world, x, z, bottomY) {
    let best = -1, bestTop = -Infinity;
    for (let i = 0; i < world.tiers.length; i++) {
      const t = world.tiers[i];
      let top = null;
      if (inRect(x, z, t.baseMinX, t.baseMaxX, t.baseMinZ, t.baseMaxZ)) top = t.floorTop;
      const p = t.pusher;
      if (p && p.boxRest) {
        const pr = pusherPlateRect(t);
        if (pr && inRect(x, z, pr.minX, pr.maxX, pr.minZ, pr.maxZ)) top = Math.max(top != null ? top : -Infinity, pr.top);
      }
      if (top != null && top <= bottomY + W.snap && top > bestTop) { bestTop = top; best = i; }
    }
    return best;
  }

  function supportSurfaceAt(world, x, z, bottomY) {
    let best = null, bestTop = -Infinity;
    for (const s of world.surfaces) {
      if (inRect(x, z, s.minX, s.maxX, s.minZ, s.maxZ) && s.top <= bottomY + W.snap && s.top > bestTop) {
        bestTop = s.top; best = s;
      }
    }
    return best;
  }

  function wallTopAt(world, x, z, bottomY) {
    let best = -Infinity;
    for (const w of world.walls) {
      if (inRect(x, z, w.minX, w.maxX, w.minZ, w.maxZ) && w.maxY <= bottomY + W.snap && w.maxY > best) best = w.maxY;
    }
    for (const t of world.tiers) {
      const p = t.pusher;
      if (!p || !p.wall) continue;
      const d = p.pos - p.back, w = p.wall;
      const minX = w.minX + (p.axis === 'x' ? d : 0), maxX = w.maxX + (p.axis === 'x' ? d : 0);
      const minZ = w.minZ + (p.axis === 'z' ? d : 0), maxZ = w.maxZ + (p.axis === 'z' ? d : 0);
      if (inRect(x, z, minX, maxX, minZ, maxZ) && w.maxY <= bottomY + W.snap && w.maxY > best) best = w.maxY;
    }
    return best;
  }

  // ---- pusher motion (extracted controller) ----

  function updatePusher(tier, dt) {
    const p = tier.pusher;
    if (!p) return;
    const fwdTime = p.travel / p.speed;
    const period = 2 * fwdTime + p.hold;
    p.t += dt;
    const ph = p.t % period;
    let pos, vel;
    if (ph < fwdTime) { pos = p.back + p.sign * p.speed * ph; vel = p.sign * p.speed; }
    else if (ph < 2 * fwdTime) { const q = ph - fwdTime; pos = p.back + p.sign * (p.travel - p.speed * q); vel = -p.sign * p.speed; }
    else { pos = p.back; vel = 0; }
    p.pos = pos; p.vel = vel;
  }




  // Kinematic targets: computed ONCE per substep from the controller state and set as the
  // NEXT kinematic translation/rotation - Rapier moves the body there during world.step()
  // and derives the push velocity from the delta (correct kinematic velocity transfer).
  function syncPusherBodies(tier) {
    const p = tier.pusher;
    if (!p || !p.plateBody) return;
    const d = p.pos - p.back;
    const b = p.boxRest;
    p.plateBody.rb.setNextKinematicTranslation({
      x: (b.minX + b.maxX) / 2 + (p.axis === 'x' ? d : 0),
      y: (b.minY + b.maxY) / 2,
      z: (b.minZ + b.maxZ) / 2 + (p.axis === 'z' ? d : 0),
    });
    if (p.wallBody) {
      const w = p.wall;
      p.wallBody.rb.setNextKinematicTranslation({
        x: (w.minX + w.maxX) / 2 + (p.axis === 'x' ? d : 0),
        y: (w.minY + w.maxY) / 2,
        z: (w.minZ + w.maxZ) / 2 + (p.axis === 'z' ? d : 0),
      });
    }
  }

  function syncSpinner(sp) {
    // q(t) = q0 * Rot(axis, omega*t) - the extracted local spin axis, game-world conjugated
    const q = qmul(sp.q0, axisAngleQuat(sp.axis, sp.omega * sp.t));
    sp.body.rb.setNextKinematicRotation(q);
  }



  function updateMachineTimers(world, dt) {
    for (const m of world.machines) {
      m.t += dt;
      const p = m.params;
      if (m.type === 'TeslaCoil') {
        const first = p.firstPulseDelay || 1, interval = p.interval || 1.2;
        const k = m.t >= first ? Math.floor((m.t - first) / interval) : -1;
        m.firing = k > (m.lastK != null ? m.lastK : -1);
        if (m.firing) m.lastK = k;
      }
      if (m.type === 'Laser') {
        const on = p.onDuration || 6, off = p.offDuration || 3;
        m.on = (m.t % (on + off)) < on;
      }
      if ((m.type === 'MovingPlatform' || m.type === 'MovingMagnet') && m.path && m.path.length >= 2) {
        // Round 26: movers follow the extracted 'Points' path (pointsParent) in 3D -
        // stay at the start point, travel to the end, stay, travel back (ping-pong).
        // Round 26b: at the drop point (dropPointIndex, negative = from the end, so -1
        // is the LAST point) the assembly tips to dropTiltZ over tiltDuration, holds
        // dropHoldDuration, then returns before travelling back (APK field docs:
        // "It tips to this, holds, then returns to the drop point's own Z before
        // travelling back"); the mover stays pinned at the drop point while tipping.
        const pts = m.path, n = pts.length - 1;
        const stay = p.stayDuration || 5, trav = p.travelDuration || 4;
        let dpi = (typeof p.dropPointIndex === 'number' && !isNaN(p.dropPointIndex)) ? p.dropPointIndex : -1;
        if (dpi < 0) dpi = pts.length + dpi; // C# "from the end": -1 = last point
        dpi = Math.min(n, Math.max(0, dpi));
        const kDrop = n > 0 ? dpi / n : 0;
        const tilt = p.tiltDuration || 0.4, hold = p.dropHoldDuration || 1.0, tiltZ = p.dropTiltZ || 0;
        if (m.tipping) {
          m.tipT = (m.tipT || 0) + dt;
          const T = 2 * tilt + hold;
          if (m.tipT < tilt) m.tipAngle = tiltZ * (m.tipT / tilt);
          else if (m.tipT < tilt + hold) m.tipAngle = tiltZ;
          else m.tipAngle = tiltZ * Math.max(0, 1 - (m.tipT - tilt - hold) / tilt);
          if (m.tipT >= T) { m.tipping = false; m.tipAngle = 0; }
        } else {
          m.platT += dt;
        }
        const cyc = 2 * (stay + trav);
        const ph = m.platT % cyc;
        let k;
        if (ph < stay) k = 0;
        else if (ph < stay + trav) k = (ph - stay) / trav;
        else if (ph < 2 * stay + trav) k = 1;
        else k = 1 - (ph - 2 * stay - trav) / trav;
        if (k <= 1e-6) m.dropDone = false;
        if (!m.tipping && !m.dropDone && m.platK != null && k > m.platK && k >= kDrop - 1e-9) {
          m.tipping = true; m.tipT = 0; m.tipAngle = 0; m.dropDone = true;
          m.platT = stay + trav * kDrop; // pin the phase at the drop point
        }
        const seg = Math.min(n - 1e-9, k * n);
        const i = Math.floor(seg), f = seg - i;
        const a = pts[i], b = pts[Math.min(i + 1, n)];
        const prevK = m.platK != null ? m.platK : 0;
        const dk = (k - prevK) / Math.max(dt, 1e-6); // d(k)/dt, +-1/trav while travelling
        m.platK = k;
        const pos = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const sp = segLen * n / trav; // path speed while travelling
        const vdir = segLen > 1e-6 ? [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen, (b[2] - a[2]) / segLen] : [0, 0, 0];
        m.moverPos = pos;
        m.moverVel = [vdir[0] * sp * Math.sign(dk || 0) * (Math.abs(dk) > 1e-9 ? 1 : 0), vdir[1] * sp * Math.sign(dk || 0) * (Math.abs(dk) > 1e-9 ? 1 : 0), vdir[2] * sp * Math.sign(dk || 0) * (Math.abs(dk) > 1e-9 ? 1 : 0)];
        m.platVel = sp * Math.abs(dk);
        m.moverOff = [pos[0] - m.x, pos[2] - m.z]; // for the renderer
      } else if (m.type === 'MovingPlatform') {
        m.platT += dt;
        const stay = p.stayDuration || 5, trav = p.travelDuration || 4;
        const cyc = 2 * (stay + trav);
        const ph = m.platT % cyc;
        let k;
        if (ph < stay) k = 0;
        else if (ph < stay + trav) k = (ph - stay) / trav;
        else if (ph < 2 * stay + trav) k = 1;
        else k = 1 - (ph - 2 * stay - trav) / trav;
        const span = Math.max(3, Math.abs(m.zone.maxX - m.zone.minX) * 0.5, Math.abs(m.zone.maxZ - m.zone.minZ) * 0.5);
        const prev = m.platK != null ? m.platK : 0;
        m.platVel = ((k - prev) * 2 * span) / Math.max(dt, 1e-6);
        m.platK = k;
      }
    }
  }

  function applyMachine(world, m, dt) {
    const p = m.params;
    const tier = world.tiers[m.tierIdx];
    // ConveyorBeltInteraction moves coins along the belt node's local -Z (direction==2
    // is the backward axis for this class - verified against the extracted geometry:
    // every level's belt local -Z points from the dispenser toward the processing tier,
    // e.g. L7 belt yaw 0 carries -z onto the second belt, whose yaw 90 carries -x onto
    // the tier's maxX edge). Other machines use local +Z via yawDir.
    const dir = m.type === 'ConveyorBelt' ? yawDir(m.yaw + 180) : yawDir(m.yaw);
    const zone = m.zone;
    for (const c of world.coins) {
      // Machines act only inside their own collider's band (the APK's interaction
      // components use OnTriggerStay/OnCollisionStay with that collider), not in a
      // tall column around the node: a belt must not accelerate a coin flying 5+
      // units above it, and a magnet must not catch a coin high above its trigger box.
      // Round 26: path movers interact around their CURRENT path point (3D radius /
      // platform footprint), not the static trigger box - skip the static pre-checks.
      const isPathMover = (m.type === 'MovingPlatform' || m.type === 'MovingMagnet') && m.path && m.moverPos;
      if (!isPathMover) {
        if (m.box) {
          // Round 26: the spike trigger is the THIN top slab of the trap (the solid
          // base below is a normal collider that deflects coins around it). Only coins
          // at the spike tips trigger destruction; coins falling past the side don't.
          // collider-overlap band: a coin touches the thin trigger slab only when its
          // center is within [min - coinH/2, max + coinH/2] (coins dragged ABOVE the
          // slab by a portal, e.g. L10, do not touch it)
          if (m.type === 'Spike') { if (c.y < m.box.min[1] - 0.05 || c.y > m.box.max[1] + 0.05) continue; } // exact collider overlap (coin half-height 0.08)
          else if (c.y < m.box.min[1] - 1.5 || c.y > m.box.max[1] + 0.8) continue;
        }
        else if (c.y < m.y - 5 || c.y > m.y + 8) continue;
        if (!inRect(c.x, c.z, zone.minX, zone.maxX, zone.minZ, zone.maxZ)) continue;
      }
      const b = c.body;
      switch (m.type) {
        case 'ConveyorBelt': {
          // Unity's ConveyorBeltInteraction assigns the coin's horizontal velocity
          // (new Vector3(dir.x*speed, vy, dir.z*speed)) while in contact: the along-belt
          // component approaches belt speed and the PERPENDICULAR component is zeroed,
          // so a coin leaving the belt end flies off straight along the belt axis.
          const belt = p.speed;
          const cur = b.velocity.x * dir[0] + b.velocity.z * dir[1];
          const nv = cur + (belt - cur) * Math.min(1, 8 * dt);
          b.velocity.x += dir[0] * (nv - cur); b.velocity.z += dir[1] * (nv - cur);
          const px = b.velocity.x - dir[0] * cur, pz = b.velocity.z - dir[1] * cur;
          b.velocity.x -= px * Math.min(1, 8 * dt); b.velocity.z -= pz * Math.min(1, 8 * dt);
          break;
        }
        case 'Fan': {
          // Air blower: horizontal blast along the blower node's local -Z (same axis
          // sense as the conveyor's direction==2; verified against every level's fan
          // placement - the collector/portal always sits on that side), plus a mild
          // lift so coins roll. No strong upward force: that would levitate coins and
          // pin them at the top of the trigger band against gravity.
          const fd = yawDir(m.yaw + 180);
          // blast along the blower's local -Z: the along-wind component of the coin's
          // velocity approaches a capped wind speed (like the belt's imposed velocity),
          // so the fan sweeps coins along chutes but cannot fling a falling coin past
          // the next surface; the trigger box's own y-band (see above) limits exposure
          const wind = p.speed * 0.1;
          const cur = b.velocity.x * fd[0] + b.velocity.z * fd[1];
          const nv = cur + (wind - cur) * Math.min(1, 8 * dt);
          b.velocity.x += fd[0] * (nv - cur); b.velocity.z += fd[1] * (nv - cur);
          b.velocity.y += p.speed * 0.15 * dt;
          break;
        }
        case 'Magnet':
        case 'MovingMagnet': {
          if (isPathMover && m.type === 'MovingMagnet') {
            if (m.tipping) break; // Round 26b: tipping at the drop point = release phase:
            // grip is switched off while the assembly tips (APK doc), so carried coins
            // drop straight down at the drop point (L16: onto the slide plat west of
            // the block) instead of being flung by the swinging head.
            // Round 26: the moving magnet's NODE travels the extracted Points path, but the
            // attracting hardware is the head child (Cylinder trigger box at the
            // attractionPoint) offset from the path point by m.head.off. Attract coins inside
            // the head's trigger box toward the head (3D, like the APK), and grip-carry coins
            // within grip range of the HEAD (not the path point). MovingMagnet has no
            // hidden phase (its fields carry no hiddenDuration) - it always attracts.
            const mp = m.moverPos;
            const hd = m.head;
            // Round 26b: while the assembly tips at the drop point, the head (child of
            // the path point) swings with it - rotate head.off about the node's local Z
            // by tipAngle. The x-mirror conjugation maps Unity's Z-rotation a to the
            // engine formula below on the already-mirrored off.
            let ox = 0, oy = 0, oz = 0;
            if (hd) { ox = hd.off[0]; oy = hd.off[1]; oz = hd.off[2]; }
            const ta = (m.tipAngle || 0) * Math.PI / 180;
            const sA = Math.sin(ta), cA = Math.cos(ta);
            const sox = ox * cA + oy * sA, soy = -ox * sA + oy * cA;
            const hx = hd ? mp[0] + sox : mp[0];
            const hy = hd ? mp[1] + soy : (m.attr ? m.attr.y : mp[1]);
            const hz = hd ? mp[2] + oz : (m.attr ? m.attr.z : mp[2]);
            const hlf = hd ? hd.half : [2.4, 1.4, 2.2];
            const dx = hx - c.x, dy = hy - c.y, dz = hz - c.z;
            const d = Math.hypot(dx, dy, dz) || 1e-6;
            // Unity trigger overlap: the coin's own collider (R=0.4338, halfH=0.0795)
            // expands the trigger box - a coin is "inside" when the AABBs overlap.
            const inBox = Math.abs(c.x - hx) <= hlf[0] + 0.44 && Math.abs(c.y - hy) <= hlf[1] + 0.08 && Math.abs(c.z - hz) <= hlf[2] + 0.44;
            if (inBox) {
              const acc = (p.attractMultiplier || 25) * 10;
              b.velocity.x += (dx / d) * acc * dt;
              b.velocity.y += (dy / d) * acc * dt;
              b.velocity.z += (dz / d) * acc * dt;
            }
            if (d < 1.6 && dy > -0.6) { // gripped: ride the magnet head. Set VELOCITY only -
              // manually translating too would double-apply (the integrator adds
              // velocity*dt on top) and fling the coin off the head.
              b.velocity.x = m.moverVel[0]; b.velocity.y = Math.max(b.velocity.y, m.moverVel[1]); b.velocity.z = m.moverVel[2];
            }
            break;
          }
          // The APK's MagnetInteraction cycles: shown+attracting for attractionDuration,
          // then slides away and is hidden (no force) for slideDuration+hiddenDuration.
          // Coins held at the attraction point are released when the magnet hides -
          // without the off-phase they would be pinned there forever.
          const onT = p.attractionDuration != null ? p.attractionDuration : 2;
          const offT = (p.slideDuration || 0) + (p.hiddenDuration || 3);
          const period = onT + offT;
          let ph = (m.t % period + period) % period;
          if (!p.startAtShownPosition) ph = (ph + offT) % period; // starts hidden
          if (ph >= onT) break; // magnet hidden: no force
          // Round 26: attract toward the exported attractionPoint child (3D), not just the
          // node origin in xz - the vertical component lets coins climb lip walls up to the
          // magnet (L15), matching the APK's 3D attraction force.
          let mx = m.x, my = m.y, mz = m.z;
          if (m.attr) { mx = m.attr.x; my = m.attr.y; mz = m.attr.z; }
          if (m.type === 'MovingMagnet') {
            const span = Math.max(2, Math.abs(zone.maxX - zone.minX), Math.abs(zone.maxZ - zone.minZ)) * 0.5;
            const cyc = (p.stayDuration || 1.5) + (p.travelDuration || 4);
            const ph = m.t % (2 * cyc);
            const k = ph < p.stayDuration ? 0 : ph < p.stayDuration + p.travelDuration ? (ph - p.stayDuration) / p.travelDuration : ph < 2 * p.stayDuration + p.travelDuration ? 1 : 1 - (ph - 2 * p.stayDuration - p.travelDuration) / p.travelDuration;
            mx = m.x - dir[0] * span + dir[0] * 2 * span * k;
            mz = m.z - dir[1] * span + dir[1] * 2 * span * k;
            m.magX = mx; m.magZ = mz;
          }
          const dx = mx - c.x, dy = my - c.y, dz = mz - c.z;
          const d3 = Math.hypot(dx, dy, dz) || 1e-6;
          const acc = (p.attractMultiplier || 30) * 10;
          if (d3 < 1.6) {
            const ht = (c.holdT[m.id] || 0) + dt;
            c.holdT[m.id] = ht;
            if (ht <= (p.attractionDuration || 2)) {
              b.velocity.x = b.velocity.x * 0.7 + (dx / d3) * 6 * dt * 10;
              b.velocity.z = b.velocity.z * 0.7 + (dz / d3) * 6 * dt * 10;
              b.velocity.y = Math.max(b.velocity.y, 0) * 0.7;
            }
          } else {
            b.velocity.x += (dx / d3) * acc * dt;
            b.velocity.y += (dy / d3) * acc * dt;
            b.velocity.z += (dz / d3) * acc * dt;
          }
          break;
        }
        case 'TeslaCoil': break; // handled on firing in step()
        case 'Portal': {
          const ex = m.exit;
          if (!ex) break;
          const pt = (c.portalT[m.id] || 0) + dt;
          c.portalT[m.id] = pt;
          const dx = m.x - c.x, dz = m.z - c.z, d = Math.hypot(dx, dz) || 1e-6;
          b.velocity.x += (dx / d) * 300 * dt; b.velocity.z += (dz / d) * 300 * dt;
          b.velocity.y *= Math.max(0, 1 - 6 * dt);
          if (pt >= (p.pullDuration || 0.4)) {
            // exit ejects along the exit node's local -Z (same axis sense as the
            // conveyor's direction==2): both L10/L14 exit markers sit at the FAR edge
            // of their target tier, so -Z ejects the coin back ONTO the tier
            // (yawDir(ex.yaw) would eject it off the machine).
            const pd = yawDir(ex.yaw + 180);
            b.position.set(ex.pos[0] + pd[0] * 1.2, ex.pos[1] + 1.2, ex.pos[2] + pd[1] * 1.2);
            b.velocity.set(pd[0] * 4, 2, pd[1] * 4);
            c.portalT[m.id] = 0; c.tier = -1;
            world.events.push({ type: 'portal', coin: c, from: m.id });
          }
          break;
        }
        case 'MultiplyingGate': {
          if (!c.gates.has(m.id)) {
            c.gates.add(m.id);
            c.mult *= p.multiplier || 2;
            world.events.push({ type: 'gate', coin: c, machine: m.id, mult: c.mult });
          }
          break;
        }
        case 'DollarGate': {
          if (!c.gates.has(m.id)) {
            c.gates.add(m.id);
            world.events.push({ type: 'dollar', coin: c, machine: m.id, amount: p.cashAmount || 1, addToProgression: !!p.addToProgression });
          }
          break;
        }
        case 'Spike': {
          // Round 26: the APK's SpikeInteraction carries destroyParticle*Prefab fields -
          // spikes DESTROY the coin on contact (they do not fling it; the old 25 u/s
          // fling sent coins off the machine and caused mass losses, e.g. Stage 18).
          c.destroy = true;
          world.events.push({ type: 'spike', coin: c });
          break;
        }
        case 'MovingPlatform': {
          if (isPathMover) {
            // Round 26: carry coins resting on the platform PLATE (the MovingPlate solid
            // box, a child offset from the path point by m.head.off - NOT the small
            // interaction trigger box) at the platform velocity.
            const mp = m.moverPos;
            const hd = m.head;
            const hx = hd ? mp[0] + hd.off[0] : mp[0];
            const hy = hd ? mp[1] + hd.off[1] : mp[1];
            const hz = hd ? mp[2] + hd.off[2] : mp[2];
            const hw = hd ? hd.half[0] : 2.2;
            const hdd = hd ? hd.half[2] : 2.2;
            const top = hd ? hy + hd.half[1] : mp[1] + 0.25;
            const dx = c.x - hx, dz = c.z - hz, dy = c.y - top;
            if (m.tipping && Math.abs(m.tipAngle || 0) > 20) {
              // Round 26b: tipped at the drop point - grip is switched off (APK doc:
              // "Switched off while the platform tips so coins slide off") and coins
              // on the plate slide downhill along the lowered local-X edge. Past ~100
              // degrees the plate face is vertical/past, so coins are simply released
              // and fall straight down off the plate end (L11: into the fan zone below
              // the travel end). Slide speed is capped so the fall is not a fling.
              const aDeg = ((m.tipAngle || 0) % 360 + 360) % 360;
              const a = aDeg * Math.PI / 180;
              const s = Math.sin(a) < 0 ? 1 : -1;
              const yr = (m.yaw || 0) * Math.PI / 180;
              const ddx = s * -Math.cos(yr), ddz = s * Math.sin(yr); // engine local +X
              if (Math.abs(dx) <= hw + 0.6 && Math.abs(dz) <= hdd + 0.6 && dy > -1.5 && dy < 3.0 && aDeg < 90) {
                // only while the plate face is still the top face do coins slide;
                // past vertical they detach from the plate's lower edge and fall
                // straight down (L11: onto the fan platform below the drop point -
                // the fan zone z[-8.3,-2.7] fully covers the plate end z[-7.4,-4.0]).
                const g = W.gravity * Math.abs(Math.sin(a)) * 0.15; // friction-limited slide
                b.velocity.x += ddx * g * dt;
                b.velocity.z += ddz * g * dt;
                const vAlong = b.velocity.x * ddx + b.velocity.z * ddz;
                if (vAlong > 2.5) { b.velocity.x -= ddx * (vAlong - 2.5); b.velocity.z -= ddz * (vAlong - 2.5); }
              }
              break;
            }
            if (Math.abs(dx) <= hw + 0.15 && Math.abs(dz) <= hdd + 0.15 && dy > -1.2 && dy < 2.5) {
              // grip: lock the coin to the platform velocity (it rides the surface).
              // Velocity only - a manual position += would double-apply with the
              // integrator and slide coins off the plate edge mid-travel.
              b.velocity.x = m.moverVel[0]; b.velocity.z = m.moverVel[2];
              b.velocity.y = m.moverVel[1];
            }
            break;
          }
          const off = (m.platK != null ? m.platK - 0.5 : 0) * 2 * Math.max(3, Math.abs(zone.maxX - zone.minX) * 0.5, Math.abs(zone.maxZ - zone.minZ) * 0.5);
          m.platOff = off;
          const pminX = zone.minX + dir[0] * off, pmaxX = zone.maxX + dir[0] * off;
          const pminZ = zone.minZ + dir[1] * off, pmaxZ = zone.maxZ + dir[1] * off;
          if (inRect(c.x, c.z, Math.min(pminX, pmaxX), Math.max(pminX, pmaxX), Math.min(pminZ, pmaxZ), Math.max(pminZ, pmaxZ))) {
            const pv = m.platVel || 0;
            b.position.x += dir[0] * pv * dt; b.position.z += dir[1] * pv * dt;
            b.velocity.x = dir[0] * pv; b.velocity.z = dir[1] * pv;
          }
          break;
        }
        case 'Laser': {
          if (m.on) {
            const len = p.maxLength || 4.5;
            const n = p.emitterCount || 5;
            const spacing = p.emitterSpacing || 1.15;
            for (let e = 0; e < n; e++) {
              const off = (e - (n - 1) / 2) * spacing;
              if (Math.abs((c.x - m.x) * dir[1] - (c.z - m.z) * dir[0] - off) < 0.5 &&
                  ((c.x - m.x) * dir[0] + (c.z - m.z) * dir[1]) > -0.5 &&
                  ((c.x - m.x) * dir[0] + (c.z - m.z) * dir[1]) < len) {
                b.velocity.x += dir[0] * 60 * dt; b.velocity.z += dir[1] * 60 * dt;
              }
            }
          }
          break;
        }
      }
    }
  }

  // max penetration of a coin's CYLINDER into any STATIC collider, measured by sampling
  // the cylinder surface (rims + face centers) against the exact shape geometry (oriented
  // box / real trimesh triangles via the same grids the position phase uses) - the same



  // Penetration of a coin into other colliders, measured from RAPIER'S OWN CONTACT
  // MANIFOLDS (contactDist < 0 = penetration) - not from any re-implemented geometric
  // sampling. coinWallPen: any collider; coinMeshPen: trimesh colliders only (curved
  // chutes, rods, housing). Exported for tests.
  function coinContactPen(world, c, meshOnly) {
    let maxPen = 0, info = null;
    const col = c.body.rb.collider(0);
    const rw = world.phys.world;
    rw.contactPairsWith(col, (other) => {
      if (other === col) return;
      if (meshOnly && other.shape.type !== RAPIER.ShapeType.TriMesh) return;
      rw.contactPair(col, other, (manifold, flipped) => {
        const n = manifold.numContacts();
        for (let i = 0; i < n; i++) {
          const pen = -manifold.contactDist(i);
          if (pen > maxPen) { maxPen = pen; info = { pen }; }
        }
      });
    });
    return { pen: maxPen, info };
  }
  function coinWallPen(world, c) { return coinContactPen(world, c, false); }
  function coinMeshPen(world, c) { const r = coinContactPen(world, c, true); return r.pen; }
  // coin-coin penetration from Rapier's own cylinder-cylinder contact manifolds
  function coinPairPen(world, a, b) {
    let maxPen = 0;
    const ca = a.body.rb.collider(0), cb = b.body.rb.collider(0);
    world.phys.world.contactPair(ca, cb, (manifold) => {
      for (let i = 0; i < manifold.numContacts(); i++) maxPen = Math.max(maxPen, -manifold.contactDist(i));
    });
    return maxPen;
  }
  // max coin-coin penetration across all coin pairs currently in contact (Rapier manifolds)
  function maxCoinPairPen(world) {
    let maxPen = 0;
    for (const c of world.coins) {
      const col = c.body.rb.collider(0);
      world.phys.world.contactPairsWith(col, (other) => {
        if (other === col) return;
        const ob = other.parent(); // raw RigidBody; coins carry the isCoin expando
        if (!ob || !ob.isCoin) return;
        world.phys.world.contactPair(col, other, (manifold) => {
          for (let i = 0; i < manifold.numContacts(); i++) maxPen = Math.max(maxPen, -manifold.contactDist(i));
        });
      });
    }
    return maxPen;
  }



  function syncCoin(c) {
    const b = c.body;
    c.x = b.position.x; c.y = b.position.y; c.z = b.position.z;
    c.vx = b.velocity.x; c.vy = b.velocity.y; c.vz = b.velocity.z;
    c.q = [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w];
    // euler approx for legacy render fields (three.js rotation.x/z)
    const [qx, qy, qz, qw] = c.q;
    c.rx = Math.atan2(2 * (qw * qx + qy * qz), 1 - 2 * (qx * qx + qy * qy)) + 0; // +0 normalizes -0
    c.rz = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qz - qx * qy)))) + 0; // +0 normalizes -0
  }



  function step(world, dt) {
    const sub = W.substeps;
    for (let s = 0; s < sub; s++) {
      const h = dt / sub;
      world.time += h;
      for (const t of world.tiers) updatePusher(t, h);
      for (const t of world.tiers) syncPusherBodies(t);
      for (const sp of world.spinners) {
        sp.t += h;
        syncSpinner(sp); // kinematic rotation target q0 * Rot(axis, omega*t) for this substep
      }
      updateMachineTimers(world, h);
      for (const m of world.machines) {
        if (m.type === 'TeslaCoil' && m.firing) {
          m.firing = false;
          const p = m.params;
          // round 20: the shockwave is RADIAL from the extracted pulseOrigin (a point next
          // to the coil), not along the node yaw - e.g. L14's coil sits at the +z edge of
          // its platform, so coins are hopped toward -z onto the fan platform
          const po = p.pulseOrigin || [m.x, m.z];
          const dir0 = yawDir(m.yaw);
          for (const c of world.coins) {
            if (!inRect(c.x, c.z, m.zone.minX, m.zone.maxX, m.zone.minZ, m.zone.maxZ)) continue;
            // height-limited to the coil's own collider band (its trigger box y-range +
            // margin), so e.g. the L12 dispenser-platform coins above the chute are not hopped
            if (m.box) { if (c.y < m.box.min[1] - 1 || c.y > m.box.max[1] + 4) continue; } // round 20: pile can grow above the coil box; still hop it
            else if (Math.abs(c.y - m.y) > 4) continue;
            let dx = c.x - po[0], dz = c.z - po[2];
            const dl = Math.hypot(dx, dz);
            let dir;
            if (dl > 1e-3) { dir = [dx / dl, dz / dl]; }
            else dir = dir0;
            const hop = p.maxHopDistance; // one hop moves the coin <= maxHopDistance (world units)
            // gentle hop: velocity that covers maxHopDistance in ~hopDelay, not a ballistic fling
            const vh = Math.min(hop / (p.hopDelay || 0.08), W.maxSpeed) * 0.25 * (p.shockwaveMultiplier || 1);
            const vy = Math.sqrt(2 * W.gravity * hop * (p.liftRatio || 0.15)) * 0.5;
            c.body.velocity.set(dir[0] * vh, Math.max(c.body.velocity.y, vy), dir[1] * vh);
          }
        } else applyMachine(world, m, h);
      }
      for (const c of world.coins) {
        const v = c.body.velocity;
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > W.maxSpeed) { const k = W.maxSpeed / sp; v.scale(k, v); }
      }
      world.phys.step(h); // Rapier: integrate + solve all contacts (no custom position phase)
      // sync wrappers + classify
      for (const c of world.coins) {
        syncCoin(c);
        const ti = supportTierAt(world, c.x, c.z, c.y - c.h / 2 + 0.02);
        const surf = ti < 0 ? supportSurfaceAt(world, c.x, c.z, c.y - c.h / 2 + 0.02) : null;
        if (ti >= 0) { c.tier = ti; c.surface = null; }
        else if (surf) { c.tier = -1; c.surface = surf.machine; }
        else { c.tier = -1; c.surface = null; }
        c.falling = c.body.velocity.y < -0.5;
      }
      // trajectory tracking: record which edge of each tier's BASE footprint every coin
      // exits through. Open edge = designed flow; crossing a side whose static wall
      // covers the crossing point below its top = breach; otherwise a fall -> lost.
      for (const c of world.coins) {
        if (c.tier >= 0) {
          c._ptier = c.tier; c._exitRecorded = false;
          // record the edge + height at which the coin crosses the tier's BASE footprint
          // boundary from INSIDE to outside while supported (plate overhang keeps tier>=0).
          // A coin that lands beyond the edge from above (never inside) has no crossing and
          // cannot be a through-wall breach; an airborne coin crossing above the wall top
          // is an over-the-top spill (loss), not a breach either - both use the crossing height
          const t = world.tiers[c.tier];
          const inBase = c.x >= t.baseMinX && c.x <= t.baseMaxX && c.z >= t.baseMinZ && c.z <= t.baseMaxZ;
          if (inBase) { c._inBase = true; c._cross = null; }
          else if (c._inBase && !c._cross) {
            const over = [];
            if (c.x < t.baseMinX) over.push(['minX', t.baseMinX - c.x]);
            if (c.x > t.baseMaxX) over.push(['maxX', c.x - t.baseMaxX]);
            if (c.z < t.baseMinZ) over.push(['minZ', t.baseMinZ - c.z]);
            if (c.z > t.baseMaxZ) over.push(['maxZ', c.z - t.baseMaxZ]);
            if (over.length) { over.sort((a, b) => b[1] - a[1]); c._cross = { edge: over[0][0], y: c.y }; }
          }
        }
        else if (c._ptier != null && !c._exitRecorded) {
          const t = world.tiers[c._ptier];
          // dominant-overshoot edge selection: at a corner (beyond two edges at once)
          // the coin left through the edge it crossed furthest - a grazing corner exit
          // past a wall's end is the back/open side, not a wall breach
          const over = [];
          if (c.x < t.baseMinX) over.push(['minX', t.baseMinX - c.x]);
          if (c.x > t.baseMaxX) over.push(['maxX', c.x - t.baseMaxX]);
          if (c.z < t.baseMinZ) over.push(['minZ', t.baseMinZ - c.z]);
          if (c.z > t.baseMaxZ) over.push(['maxZ', c.z - t.baseMaxZ]);
          over.sort((a, b) => b[1] - a[1]);
          const edge = c._cross ? c._cross.edge : (over.length ? over[0][0] : null);
          const crossY = c._cross ? c._cross.y : null;
          if (edge) {
            c._exitRecorded = true;
            world.stats.exits[edge] = (world.stats.exits[edge] || 0) + 1;
            const open = t.pusher ? t.pusher.openEdge : null;
            if (edge !== open && c._cross) {
              const wallTop = edgeWallBreach(t, edge, c, crossY);
              if (wallTop != null) {
                world.stats.breaches++;
                if (world.stats.breachLog.length < 20) world.stats.breachLog.push({ coin: c.id, tier: t.name, edge, x: +c.x.toFixed(2), y: +c.y.toFixed(2), z: +c.z.toFixed(2), wallTop: +wallTop.toFixed(2) });
              }
            }
          }
        }
      }
      // collector + kill: coins falling out of the machine are LOST, not collected
      for (let i = world.coins.length - 1; i >= 0; i--) {
        const c = world.coins[i];
        const col = world.collector;
        if (col && c.x > col.minX && c.x < col.maxX && c.z > col.minZ && c.z < col.maxZ && c.y > col.minY - 2 && c.y < col.maxY + 4) {
          world.phys.removeBody(c.body);
          world.coins.splice(i, 1);
          world.stats.collected++;
          world.events.push({ type: 'collect', coin: c });
        } else if (c.y < world.killY || c.destroy) {
          world.phys.removeBody(c.body);
          world.coins.splice(i, 1);
          world.stats.lost++;
          world.events.push({ type: 'lost', coin: c, reason: c.destroy ? 'spike' : 'fell' });
        }
      }
    }
  }



  function serialize(world) {
    return {
      time: world.time,
      nextCoinId: world.nextCoinId,
      coins: world.coins.map((c) => ({
        id: c.id, type: c.type, x: c.x, y: c.y, z: c.z, vx: c.vx, vy: c.vy, vz: c.vz, q: c.q,
        // Round 25: angular velocity survives save/load too (coins keep spinning)
        avx: c.body.angularVelocity.x, avy: c.body.angularVelocity.y, avz: c.body.angularVelocity.z,
        mult: c.mult, falling: c.falling, tier: c.tier, surface: c.surface != null ? c.surface : null, gates: [...c.gates], portalT: c.portalT, holdT: c.holdT,
        rx: c.rx, rz: c.rz,
      })),
      pushers: world.tiers.map((t) => (t.pusher ? { t: t.pusher.t, pos: t.pusher.pos, vel: t.pusher.vel } : null)),
      spinners: world.spinners.map((s) => ({ t: s.t })),
      // Round 25: pending interaction state - tesla pulse timer, moving-platform and
      // moving-magnet phase caches - survives reload
      machines: world.machines.map((m) => ({ id: m.id, t: m.t, pulse: m.pulse, on: m.on, platT: m.platT, platK: m.platK, lastK: m.lastK, platPos: m.platPos, magPos: m.magPos, magX: m.magX, magZ: m.magZ, moverPos: m.moverPos, moverVel: m.moverVel, moverOff: m.moverOff, tipping: m.tipping || false, tipT: m.tipT || 0, tipAngle: m.tipAngle || 0, dropDone: m.dropDone || false })),
    };
  }


  function restore(world, data) {
    for (const c of world.coins) world.phys.removeBody(c.body);
    world.time = data.time || 0;
    world.nextCoinId = data.nextCoinId || 1;
    world.coins = [];
    for (const cd of data.coins || []) addCoinRaw(world, cd);
    (data.pushers || []).forEach((pd, i) => {
      const t = world.tiers[i];
      if (t && t.pusher && pd) { t.pusher.t = pd.t; t.pusher.pos = pd.pos; if (pd.vel != null) t.pusher.vel = pd.vel; syncPusherBodies(t); }
    });
    (data.spinners || []).forEach((sd, i) => {
      const sp = world.spinners[i];
      if (sp && sd) {
        sp.t = sd.t || 0;
        const q = qmul(sp.q0, axisAngleQuat(sp.axis, sp.omega * sp.t));
        sp.body.rb.setRotation(q, true);
        sp.body.rb.setNextKinematicRotation(q);
      }
    });
    (data.machines || []).forEach((md) => {
      const m = world.machines.find((x) => x.id === md.id);
      if (m) {
        m.t = md.t || 0; m.pulse = md.pulse || 0; m.on = md.on !== false;
        m.platT = md.platT || 0; m.platK = md.platK; m.lastK = md.lastK;
        if (md.platPos != null) m.platPos = md.platPos;
        if (md.magPos != null) m.magPos = md.magPos;
        if (md.magX != null) { m.magX = md.magX; m.magZ = md.magZ; }
        if (md.moverPos) { m.moverPos = md.moverPos; m.moverVel = md.moverVel || [0, 0, 0]; m.moverOff = md.moverOff || null; }
        if (md.tipping !== undefined) { m.tipping = md.tipping; m.tipT = md.tipT || 0; m.tipAngle = md.tipAngle || 0; m.dropDone = md.dropDone || false; }
      }
    });
  }


  return {
    createWorld, dropCoin, addCoinRaw, step, serialize, restore, setCoin, setPusher,
    pusherPlateRect, supportTierAt, supportTopAt, supportSurfaceAt, wallTopAt, yawDir, coinWallPen, coinMeshPen, coinPairPen, maxCoinPairPen,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { makeEngine };
