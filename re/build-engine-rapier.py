#!/usr/bin/env python3
"""Assemble the Rapier-backed js/engine.js from the cannon-es engine: game logic and
metadata/classification sections are spliced verbatim from the current file; the physics
core (narrowphase/position phase/world construction/step) is replaced by native Rapier."""
import re

SRC = '/workspace/github__mia-ks__mistral-coindropper/js/engine.js'
old = open(SRC).read().split('\n')

def seg(a, b):  # 1-based inclusive line range
    return '\n'.join(old[a - 1:b])

HEAD = '''// Multi-tier coin-machine physics on Rapier (vendored js/vendor/rapier.cjs, WASM).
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
  constructor(rb) {
    this.rb = rb;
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
'''

# verbatim: yawDir .. edgeWallBreach (old 666-773)
MID1 = seg(666, 773)
# verbatim: normalizeTier + normalizeMachine (old 774-853)
MID2 = seg(774, 853)

PHYS = '''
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
      desc.setTranslation({ x: (w.minX + w.maxX) / 2, y: (w.minY + w.maxY) / 2, z: (w.minZ + w.maxZ) / 2 });
      aabb = { lowerBound: { x: w.minX, y: w.minY, z: w.minZ }, upperBound: { x: w.maxX, y: w.maxY, z: w.maxZ } };
    }
    desc.setFriction(0.55).setRestitution(0.08);
    const rb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const col = phys.world.createCollider(desc, rb);
    const b = new FBody(rb);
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
        .setTranslation({ x: (s.minX + s.maxX) / 2, y: s.top - 0.5, z: (s.minZ + s.maxZ) / 2 })
        .setFriction(0.55).setRestitution(0.08);
      const rb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const col = phys.world.createCollider(desc, rb);
      const b = new FBody(rb);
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
        .setTranslation({ x: s.colCenter[0] * gs[0], y: s.colCenter[1] * gs[1], z: s.colCenter[2] * gs[2] })
        .setFriction(0.55).setRestitution(0.08);
      const rb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(s.origin[0], s.origin[1], s.origin[2])
        .setRotation({ x: s.quat[0], y: s.quat[1], z: s.quat[2], w: s.quat[3] }));
      const col = phys.world.createCollider(desc, rb);
      const b = new FBody(rb);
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
      p.plateBody = new FBody(plateRb);
      phys.addBody(p.plateBody);
      if (p.wall) {
        const w = p.wall;
        const wallDesc = RAPIER.ColliderDesc.cuboid(
          (w.maxX - w.minX) / 2, (w.maxY - w.minY) / 2, (w.maxZ - w.minZ) / 2)
          .setFriction(0.55).setRestitution(0.08);
        const wallRb = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation((w.minX + w.maxX) / 2, (w.minY + w.maxY) / 2, (w.minZ + w.maxZ) / 2));
        phys.world.createCollider(wallDesc, wallRb);
        p.wallBody = new FBody(wallRb);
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
    const rb = world.phys.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic());
    rb.setLinearDamping(0.01);
    rb.setAngularDamping(0.15);
    rb.setCanSleep(false);
    const col = RAPIER.ColliderDesc.cylinder(W.coinH / 2, W.coinR)
      .setMass(1).setFriction(0.5).setRestitution(0.06);
    world.phys.world.createCollider(col, rb);
    const b = new FBody(rb);
    b.isCoin = true;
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
'''

# verbatim: metadata helpers + updatePusher (old 1146-1223)
MID3 = seg(1146, 1223)

SYNCPUSH = '''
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
'''

# verbatim: machines (old 1246-1401)
MID4 = seg(1246, 1401)

PEN = '''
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
'''

# verbatim: syncCoin (old 1442-1452)
MID5 = seg(1442, 1452)

# step (old 1453-1573) with targeted replacements
step = seg(1453, 1573)
step = step.replace('''      for (const sp of world.spinners) {
        // kinematic spin about the extracted local axis (game-world conjugated):
        // q(t) = q0 * Rot(axisSpin, omega*t); angular velocity is constant in world space
        sp.t += h;
        const q = new CANNON.Quaternion();
        q.setFromAxisAngle(sp.axis, sp.omega * sp.t);
        sp.body.quaternion.copy(sp.q0);
        sp.body.quaternion.mult(q, sp.body.quaternion); // mult without target returns a new quat - pass target explicitly
        sp.body.angularVelocity.copy(sp.wWorld);
      }''', '''      for (const sp of world.spinners) {
        sp.t += h;
        syncSpinner(sp); // kinematic rotation target q0 * Rot(axis, omega*t) for this substep
      }''')
step = step.replace('''      world.phys.step(h, h, 1);
      positionSolveWorld(world, W); // position phase: project residual penetration out along the exact geometry''',
'''      world.phys.step(h); // Rapier: integrate + solve all contacts (no custom position phase)''')
assert 'syncSpinner(sp)' in step and 'world.phys.step(h);' in step and 'CANNON' not in step, 'step patch failed'

# verbatim: serialize (old 1574-1588)
MID6 = seg(1574, 1587)

# restore: old 1589-1620 with spinner block replaced
restore = seg(1589, 1614)
restore = restore.replace('''      if (sp && sd) {
        sp.t = sd.t || 0;
        const q = new CANNON.Quaternion();
        q.setFromAxisAngle(sp.axis, sp.omega * sp.t);
        sp.body.quaternion.copy(sp.q0);
        sp.body.quaternion.mult(q, sp.body.quaternion);
        sp.body.angularVelocity.copy(sp.wWorld);
      }''', '''      if (sp && sd) {
        sp.t = sd.t || 0;
        const q = qmul(sp.q0, axisAngleQuat(sp.axis, sp.omega * sp.t));
        sp.body.rb.setRotation(q, true);
        sp.body.rb.setNextKinematicRotation(q);
      }''')
assert 'setNextKinematicRotation' in restore and 'CANNON' not in restore, 'restore patch failed'

TAIL = '''  return {
    createWorld, dropCoin, addCoinRaw, step, serialize, restore, setCoin, setPusher,
    pusherPlateRect, supportTierAt, supportTopAt, supportSurfaceAt, wallTopAt, yawDir, coinWallPen, coinMeshPen,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { makeEngine };
'''

new = '\n'.join([HEAD, MID1, '\n', MID2, '\n', PHYS, '\n', MID3, '\n', SYNCPUSH, '\n', MID4, '\n', PEN, '\n', MID5, '\n', step, '\n', MID6, '\n', restore, '\n', TAIL])
open(SRC, 'w').write(new)
print('engine.js rebuilt:', len(new.split(chr(10))), 'lines')
print('CANNON refs left:', new.count('CANNON'))
