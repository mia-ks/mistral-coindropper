// Multi-tier coin-machine physics on cannon-es (vendored). Stationary collision
// surfaces are REAL extracted geometry: MeshColliders become CANNON.Trimesh built from
// the original Unity mesh (transformed by the exported world matrix, x-mirrored like the
// renderer), BoxColliders become CANNON.Box from their world AABB. Coins are true
// cylinders (R=coinR, H=coinH, axis=Y - same dimensions the renderer draws). The pusher
// assembly (plate + DozerWall) is a pair of KINEMATIC box bodies driven by the extracted
// controller (origin, sweep axis/sign, travel, speed, hold). Rendered and physical
// geometry are therefore the same geometry.
//
// The analytic tier/wall metadata (base bounds, edge walls, open edge, exit classifier)
// is kept for game logic and tests; support/collision itself is done by cannon-es.
const CANNON = (typeof module !== 'undefined' && module.exports)
  ? require('./vendor/cannon-es.cjs.js')
  : window.CANNON;
const _MESH_LIB = (typeof module !== 'undefined' && module.exports)
  ? require('./meshlib.js').MESH_LIB
  : MESH_LIB;

// Coin bodies are true CANNON.Cylinder shapes (R=coinR, H=coinH, axis=local Y) - the same
// dimensions the renderer draws. cannon-es 0.20 has no cylinder-vs-trimesh resolver
// (convex-vs-trimesh is commented out upstream) and convex-convex costs 22-50 ms/tick at
// 100-220 coins, so all three coin-contact resolvers are analytic here and all of them
// measure the SAME sampled cylinder surface the position phase re-projects with:
//   cylinderCylinder : flat-disc rule - overlap iff dh < 2R AND |dy| < H, contact normal
//                      along the shallower-penetration axis (faces vs rims); coincident
//                      pairs get a deterministic golden-angle direction
//   boxCylinder      : the coin's rim/face sample points vs the oriented box (signed
//                      distance); the deepest sample gives normal + penetration
//   cylinderTrimesh  : the same samples vs the real mesh triangles via a uniform grid
// Velocity contacts from these resolvers are still solved TOGETHER by cannon's GSSolver.
class DiscNarrowphase extends CANNON.Narrowphase {
  // dispatch-table overrides (the base maps CYLINDER pairs to convexConvex and has no
  // CYLINDER|TRIMESH entry at all)
  get [CANNON.Shape.types.CYLINDER]() { return this.cylinderCylinder; }
  get [CANNON.Shape.types.BOX | CANNON.Shape.types.CYLINDER]() { return this.boxCylinder; }
  get [CANNON.Shape.types.CYLINDER | CANNON.Shape.types.TRIMESH]() { return this.cylinderTrimesh; }

  sphereSphere(si, sj, xi, xj, qi, qj, bi, bj, rsi, rsj, justTest) {
    if (!(bi.isCoin && bj.isCoin)) return super.sphereSphere(si, sj, xi, xj, qi, qj, bi, bj, rsi, rsj, justTest);
    return this.cylinderCylinder(si, sj, xi, xj, qi, qj, bi, bj, rsi, rsj, justTest);
  }

  // coin-coin: flat-disc contact from BODY centers (positions are the cylinder centers)
  cylinderCylinder(si, sj, xi, xj, qi, qj, bi, bj, rsi, rsj, justTest) {
    if (!(bi.isCoin && bj.isCoin)) return;
    const dx = bj.position.x - bi.position.x, dy = bj.position.y - bi.position.y, dz = bj.position.z - bi.position.z;
    const dh = Math.hypot(dx, dz);
    const R = this.coinR != null ? this.coinR : si.radiusTop, H = this.coinH != null ? this.coinH : si.height;
    const penH = 2 * R - dh, penV = H - Math.abs(dy);
    const overlap = penH > -1e-4 && penV > -1e-4;
    if (justTest) return overlap;
    if (!overlap) return;
    const eq = this.createContactEquation(bi, bj, si, sj, rsi, rsj);
    let nx, nz;
    if (dh > 1e-3) { nx = dx / dh; nz = dz / dh; }
    else {
      // exactly coincident in x/z: deterministic separation direction (golden angle of id)
      const a = ((bi.coinId || 0) * 2.399963229728653) % (2 * Math.PI);
      nx = Math.cos(a); nz = Math.sin(a);
    }
    const s = dy >= 0 ? 1 : -1;
    if (penV <= penH) {
      // face contact (stacked): vertical normal through the faces
      eq.ni.set(0, s, 0);
      qi.vmult(new CANNON.Vec3(0, (s * H) / 2, 0), eq.ri);
      qj.vmult(new CANNON.Vec3(0, (-s * H) / 2, 0), eq.rj);
    } else {
      // rim contact: horizontal normal at the rims
      eq.ni.set(nx, 0, nz);
      eq.ri.set(nx * R, 0, nz * R);
      eq.rj.set(-nx * R, 0, -nz * R);
    }
    this.result.push(eq);
    this.createFrictionEquationsFromContact(eq, this.frictionResult);
  }

  // coin-vs-box. BOX(4) < CYLINDER(128), so si is always the box and bj the coin body.
  // Velocity-phase contact: 3 queries (closest cylinder-surface point to the box center,
  // plus both face centers) instead of full rim sampling - the position phase below re-
  // projects with the dense rim sampling, so visible penetration stays bounded.
  boxCylinder(si, sj, xi, xj, qi, qj, bi, bj, rsi, rsj, justTest) {
    if (!bj.isCoin) return;
    const R = this.coinR != null ? this.coinR : sj.radiusTop;
    const H = this.coinH != null ? this.coinH : sj.height;
    const RENCL = Math.hypot(R, H / 2);
    const b = bj;
    // cheap center reject: the cylinder lies within RENCL of its center
    const sdC = signedDistToBoxQ(qi, xi, si, _pv.set(b.position.x, b.position.y, b.position.z), _cn0);
    if (sdC > RENCL) return;
    // deepest contact over rim/face samples (cylinder surface point inside the box) AND over
    // spine points (coin axis segment within R of the box surface). The spine test matters:
    // rim samples alone can jump over a box thinner than 2R (wall slabs are 0.3 thick), which
    // is exactly how coins tunneled through walls between substeps.
    let bestPen = 0, bsx = 0, bsy = 0, bsz = 0;
    const consider = (x, y, z, nx, ny, nz, pen) => {
      if (pen > bestPen) { bestPen = pen; bsx = x; bsy = y; bsz = z; _bn.set(nx, ny, nz); }
    };
    forEachCylSample(b, R, H, (x, y, z) => {
      const sd = signedDistToBoxQ(qi, xi, si, _pv.set(x, y, z), _cn);
      if (sd < 0) consider(x, y, z, _cn.x, _cn.y, _cn.z, -sd);
    }, 4); // 4 per rim + 2 face centers = 10 samples
    _ax.set(0, 1, 0);
    b.quaternion.vmult(_ax, _ax);
    for (let s = -1; s <= 1; s++) {
      const t = s * H / 2;
      const spx = b.position.x + _ax.x * t, spy = b.position.y + _ax.y * t, spz = b.position.z + _ax.z * t;
      const sd = signedDistToBoxQ(qi, xi, si, _pv.set(spx, spy, spz), _cn);
      if (sd < 0) consider(spx, spy, spz, _cn.x, _cn.y, _cn.z, -sd);
      // slop on grazing contacts: a rim that only brushes a slab's edge corner (pen < slop)
      // must not create a friction contact that eats legitimate tangential speed (tesla hop)
      else if (sd < R - 0.004) consider(spx, spy, spz, _cn.x, _cn.y, _cn.z, R - sd);
    }
    if (sdC < 0 && -sdC > bestPen) { bestPen = -sdC; bsx = b.position.x; bsy = b.position.y; bsz = b.position.z; _bn.set(_cn0.x, _cn0.y, _cn0.z); }
    if (justTest) return bestPen > 0;
    if (bestPen <= 0) return;
    const eq = this.createContactEquation(bi, bj, si, sj, rsi, rsj);
    // ni must point box -> coin. Center outside the box: the outward normal at the center's
    // closest box point (the center's side of the box - not the deepest sample's face, which
    // can point sideways when only the rim is inside). Center INSIDE the box (thin wall):
    // that normal can point through the exit face, so orient it against the coin's velocity
    // instead - the side the coin entered from.
    let nix = _cn0.x, niy = _cn0.y, niz = _cn0.z;
    if (sdC < 0) {
      // center inside the box: ni must push the coin out the face it entered / the side the
      // (possibly kinematic) box's trailing face is sweeping toward = along sign(v_box . n).
      // Static box (v_box=0): oppose the coin's own velocity instead. Boxes flagged
      // ejectInward (reconstructed back walls) always eject toward the playable side.
      if (bi.ejectInward) { nix = bi.ejectInward.x; niy = bi.ejectInward.y; niz = bi.ejectInward.z; }
      else {
      const bv = bi.velocity;
      const vdotB = nix * bv.x + niy * bv.y + niz * bv.z;
      if (Math.abs(vdotB) > 1e-6) { if (vdotB < 0) { nix = -nix; niy = -niy; niz = -niz; } }
      else {
        const v = b.velocity;
        if (nix * v.x + niy * v.y + niz * v.z > 0) { nix = -nix; niy = -niy; niz = -niz; }
      }
      }
    }
    eq.ni.set(nix, niy, niz); // box -> coin
    eq.ri.set(bsx - bi.position.x, bsy - bi.position.y, bsz - bi.position.z);
    eq.rj.set(bsx - bj.position.x, bsy - bj.position.y, bsz - bj.position.z);
    this.result.push(eq);
    this.createFrictionEquationsFromContact(eq, this.frictionResult);
  }

  // coin-vs-trimesh (chutes, curved walls). The mesh is treated as a surface sheet: one
  // closest-point query from the coin CENTER gives the side direction u (surface -> coin);
  // a cylinder sample on the far side of that surface by `pen` is a contact. No winding
  // assumption - works for open chute sheets and closed meshes alike (the center can never
  // tunnel past the sheet within one substep: maxSpeed/substeps < R_envelope).
  cylinderTrimesh(si, sj, xi, xj, qi, qj, bi, bj, rsi, rsj, justTest) {
    if (!bi.isCoin) return;
    const grid = sj._coinGrid || (sj._coinGrid = buildTrimeshGrid(sj));
    const R = this.coinR != null ? this.coinR : si.radiusTop;
    const H = this.coinH != null ? this.coinH : si.height;
    const RENCL = Math.hypot(R, H / 2);
    const b = bi;
    const d = closestPointOnTrimesh(grid, _pv.set(b.position.x, b.position.y, b.position.z), _triOut2);
    if (d > RENCL) return;
    let ux, uy, uz;
    if (d > 1e-9) { ux = (b.position.x - _triOut2[0]) / d; uy = (b.position.y - _triOut2[1]) / d; uz = (b.position.z - _triOut2[2]) / d; }
    else { ux = 0; uy = 1; uz = 0; }
    // retaining housing sheet (BG_New): only collide while the coin center is on the machine
    // side of the plane; a coin already beyond it (pusher overhang) is left alone there
    if (grid.retainN) {
      const n = grid.retainN[grid.lastTri] || grid.retainN[0];
      if (ux * n[0] + uy * n[1] + uz * n[2] < 0) return;
    }
    const cx = _triOut2[0], cy = _triOut2[1], cz = _triOut2[2];
    let pen = 0, bsx = 0, bsy = 0, bsz = 0;
    forEachCylSample(b, R, H, (x, y, z) => {
      const s = (x - cx) * ux + (y - cy) * uy + (z - cz) * uz; // sample height above the surface along u
      if (-s > pen) { pen = -s; bsx = x; bsy = y; bsz = z; }
    }, 6); // velocity phase only - the position phase re-projects with CYL_RIM samples
    if (justTest) return pen > 0;
    if (pen <= 0) return;
    const eq = this.createContactEquation(bi, bj, si, sj, rsi, rsj);
    // ni points coin -> trimesh, i.e. -u (toward the surface) whenever the coin center is
    // OUTSIDE the sheet: the constraint ni.(vj-vi)>=0 then forbids motion across the sheet
    // to the far side, while motion AWAY from the sheet (v.u > 0, e.g. a tesla lift-off)
    // stays unconstrained. The velocity-based orientation is used ONLY when the center is
    // INSIDE a closed mesh (u points into the solid there): eject against the approach
    // velocity, through the face the coin entered.
    const mn = grid.min, mx = grid.max;
    const insideClosed = grid.closed &&
      b.position.x > mn[0] && b.position.x < mx[0] && b.position.y > mn[1] && b.position.y < mx[1] && b.position.z > mn[2] && b.position.z < mx[2];
    let s = -1;
    if (insideClosed) {
      const vdot = b.velocity.x * ux + b.velocity.y * uy + b.velocity.z * uz;
      s = vdot > 0.01 ? 1 : -1;
    }
    eq.ni.set(s * ux, s * uy, s * uz);
    eq.ri.set(bsx - b.position.x, bsy - b.position.y, bsz - b.position.z);
    eq.rj.set(cx - bj.position.x, cy - bj.position.y, cz - bj.position.z);
    this.result.push(eq);
    this.createFrictionEquationsFromContact(eq, this.frictionResult);
  }
}

// --- exact closest-point helpers (shared by the position phase and coinWallPen) ---
const _pq = new CANNON.Quaternion(), _pv = new CANNON.Vec3(), _pc = new CANNON.Vec3(), _bc = new CANNON.Vec3(), _bl = new CANNON.Vec3();
const _qid = new CANNON.Quaternion(0, 0, 0, 1);

// closest point on triangle (Ericson 5.1.5), out = closest point
function closestPointOnTri(px, py, pz, a, b, c, out) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const apx = px - a[0], apy = py - a[1], apz = pz - a[2];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d1 = dot([abx, aby, abz], [apx, apy, apz]), d2 = dot([acx, acy, acz], [apx, apy, apz]);
  if (d1 <= 0 && d2 <= 0) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; return out; }
  const bpx = px - b[0], bpy = py - b[1], bpz = pz - b[2];
  const d3 = dot([abx, aby, abz], [bpx, bpy, bpz]), d4 = dot([acx, acy, acz], [bpx, bpy, bpz]);
  if (d3 >= 0 && d4 <= d3) { out[0] = b[0]; out[1] = b[1]; out[2] = b[2]; return out; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const t = d1 / (d1 - d3);
    out[0] = a[0] + t * abx; out[1] = a[1] + t * aby; out[2] = a[2] + t * abz; return out;
  }
  const cpx = px - c[0], cpy = py - c[1], cpz = pz - c[2];
  const d5 = dot([abx, aby, abz], [cpx, cpy, cpz]), d6 = dot([acx, acy, acz], [cpx, cpy, cpz]);
  if (d6 >= 0 && d5 <= d6) { out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return out; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const t = d2 / (d2 - d6);
    out[0] = a[0] + t * acx; out[1] = a[1] + t * acy; out[2] = a[2] + t * acz; return out;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out[0] = b[0] + t * (c[0] - b[0]); out[1] = b[1] + t * (c[1] - b[1]); out[2] = b[2] + t * (c[2] - b[2]); return out;
  }
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
  const nl = Math.hypot(nx, ny, nz) || 1e-9;
  const dist = (apx * nx + apy * ny + apz * nz) / nl;
  out[0] = px - dist * nx / nl; out[1] = py - dist * ny / nl; out[2] = pz - dist * nz / nl;
  return out;
}

// uniform grid over a list of triangles [[a,b,c],...] for fast closest-point queries
function gridFromTris(tris, retainPoint) {
  let minx = 1e18, miny = 1e18, minz = 1e18, maxx = -1e18, maxy = -1e18, maxz = -1e18;
  for (const [a, b, c] of tris) {
    for (const p of [a, b, c]) {
      minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]);
      miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]);
      minz = Math.min(minz, p[2]); maxz = Math.max(maxz, p[2]);
    }
  }
  const extent = Math.max(maxx - minx, maxy - miny, maxz - minz, 0.001);
  const cell = Math.max(0.9, extent / 48);
  const eps = Math.max(extent * 1e-3, 1e-3);
  const faceCovered = [false, false, false, false, false, false]; // -x,+x,-y,+y,-z,+z
  for (const [a, b, c] of tris) {
    for (const p of [a, b, c]) {
      if (Math.abs(p[0] - minx) < eps) faceCovered[0] = true;
      if (Math.abs(p[0] - maxx) < eps) faceCovered[1] = true;
      if (Math.abs(p[1] - miny) < eps) faceCovered[2] = true;
      if (Math.abs(p[1] - maxy) < eps) faceCovered[3] = true;
      if (Math.abs(p[2] - minz) < eps) faceCovered[4] = true;
      if (Math.abs(p[2] - maxz) < eps) faceCovered[5] = true;
    }
  }
  // closed = every AABB face has a triangle lying on it (i.e. the mesh is a closed box
  // like the tier floor slabs) - only then is the AABB a valid solid for inside-ejection.
  // A retaining sheet (retainPoint set, e.g. the BG_New housing L-shell) is NEVER closed:
  // its AABB spans the whole machine, so treating it as a solid box would eject every coin.
  const closed = retainPoint ? false : faceCovered.every(Boolean);
  const map = new Map();
  for (let ti = 0; ti < tris.length; ti++) {
    const [a, b, c] = tris[ti];
    const tminx = Math.min(a[0], b[0], c[0]), tmaxx = Math.max(a[0], b[0], c[0]);
    const tminy = Math.min(a[1], b[1], c[1]), tmaxy = Math.max(a[1], b[1], c[1]);
    const tminz = Math.min(a[2], b[2], c[2]), tmaxz = Math.max(a[2], b[2], c[2]);
    const i0 = Math.floor((tminx - minx) / cell), i1 = Math.floor((tmaxx - minx) / cell);
    const j0 = Math.floor((tminy - miny) / cell), j1 = Math.floor((tmaxy - miny) / cell);
    const k0 = Math.floor((tminz - minz) / cell), k1 = Math.floor((tmaxz - minz) / cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
      const kk = i + ',' + j + ',' + k;
      let arr = map.get(kk);
      if (!arr) { arr = []; map.set(kk, arr); }
      arr.push(ti);
    }
  }
  // retainN: per-triangle normal oriented toward `retainPoint` (the machine side). When set,
  // the sheet acts as a one-sided retaining wall: contacts are only generated while the coin
  // center is on the machine side; a coin already beyond the sheet (e.g. on the pusher
  // plate's rear overhang, which passes through the housing like the original's kinematic
  // plate) is NOT pushed back out through it - it simply falls behind and is lost there,
  // exactly as behind the original's backdrop.
  let retainN = null;
  if (retainPoint) {
    retainN = [];
    for (const [a, b, c] of tris) {
      const abx = b[0]-a[0], aby = b[1]-a[1], abz = b[2]-a[2];
      const acx = c[0]-a[0], acy = c[1]-a[1], acz = c[2]-a[2];
      let nx = aby*acz - abz*acy, ny = abz*acx - abx*acz, nz = abx*acy - aby*acx;
      const L = Math.hypot(nx, ny, nz) || 1;
      nx /= L; ny /= L; nz /= L;
      const cx = (a[0]+b[0]+c[0])/3, cy = (a[1]+b[1]+c[1])/3, cz = (a[2]+b[2]+c[2])/3;
      if (nx*(retainPoint[0]-cx) + ny*(retainPoint[1]-cy) + nz*(retainPoint[2]-cz) < 0) { nx = -nx; ny = -ny; nz = -nz; }
      retainN.push([nx, ny, nz]);
    }
  }
  return { min: [minx, miny, minz], max: [maxx, maxy, maxz], cell, map, tris, closed, retainN, lastTri: 0 };
}

// uniform grid over a trimesh SHAPE's triangles for fast closest-point queries
function buildTrimeshGrid(shape) {
  const v = shape.vertices, idx = shape.indices;
  const tris = [];
  // (retainPoint handled below via gridFromTris)
  for (let t = 0; t + 2 < idx.length + 1 && t + 2 <= idx.length; t += 3) {
    tris.push([
      [v[idx[t] * 3], v[idx[t] * 3 + 1], v[idx[t] * 3 + 2]],
      [v[idx[t + 1] * 3], v[idx[t + 1] * 3 + 1], v[idx[t + 1] * 3 + 2]],
      [v[idx[t + 2] * 3], v[idx[t + 2] * 3 + 1], v[idx[t + 2] * 3 + 2]],
    ]);
  }
  return gridFromTris(tris, shape._retainPoint || null);
}

const _triOut = [0, 0, 0];
function closestPointOnTrimesh(grid, p, out) {
  // query all cells overlapped by AABB(p, cell) - any triangle with a closest point within
  // `cell` of p is registered in one of those cells
  const { min, cell, map, tris } = grid;
  const r = cell;
  const i0 = Math.floor((p.x - r - min[0]) / cell), i1 = Math.floor((p.x + r - min[0]) / cell);
  const j0 = Math.floor((p.y - r - min[1]) / cell), j1 = Math.floor((p.y + r - min[1]) / cell);
  const k0 = Math.floor((p.z - r - min[2]) / cell), k1 = Math.floor((p.z + r - min[2]) / cell);
  let best = Infinity, bx = 0, by = 0, bz = 0, bti = 0;
  const seen = new Set();
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
    const arr = map.get(i + ',' + j + ',' + k);
    if (!arr) continue;
    for (const ti of arr) {
      if (seen.has(ti)) continue;
      seen.add(ti);
      const [a, b, c] = tris[ti];
      closestPointOnTri(p.x, p.y, p.z, a, b, c, _triOut);
      const d2 = (p.x - _triOut[0]) ** 2 + (p.y - _triOut[1]) ** 2 + (p.z - _triOut[2]) ** 2;
      if (d2 < best) { best = d2; bx = _triOut[0]; by = _triOut[1]; bz = _triOut[2]; bti = ti; }
    }
  }
  grid.lastTri = bti;
  out[0] = bx; out[1] = by; out[2] = bz;
  return Math.sqrt(best);
}

// Position phase of the constraint solve (the velocity phase is cannon's unified GSSolver,
// which solves coin-coin, coin-wall and coin-kinematic contacts TOGETHER). This pass then
// projects any residual interpenetration out along the exact geometry (Box2D-style position
// correction), measuring against the SAME shapes the narrowphase used: oriented boxes for
// BoxColliders/pusher/spinner bodies, real triangles (uniform grid) for MeshColliders.
// This bounds visible sink-in at any impact speed instead of relying on the soft velocity
// constraints alone. Runs per substep.
// --- cylinder surface sampling + signed distances (shared by the narrowphase resolvers,
// the position phase, coinWallPen and the breach classifier - one geometry definition) ---
const CYL_RIM = 12; // rim samples per circle for the position phase; chord error R*(1-cos(pi/12)) ~= 0.015
const _sL = new CANNON.Vec3(), _sW = new CANNON.Vec3(), _cn = new CANNON.Vec3(), _pn = new CANNON.Vec3(), _ax = new CANNON.Vec3(), _d = new CANNON.Vec3();
const _cn0 = new CANNON.Vec3(), _bn = new CANNON.Vec3(), _sp = new CANNON.Vec3();

// call cb(x, y, z) for each world-space surface sample of the coin cylinder:
// `rim` points on the top rim, `rim` on the bottom rim, plus both face centers
function forEachCylSample(body, R, H, cb, rim = CYL_RIM) {
  for (let k = 0; k < rim; k++) {
    const a = (k / rim) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    for (let s = 0; s < 2; s++) {
      const y = s === 0 ? -H / 2 : H / 2;
      _sL.set(R * ca, y, R * sa);
      body.quaternion.vmult(_sL, _sW);
      _sW.vadd(body.position, _sW);
      cb(_sW.x, _sW.y, _sW.z);
    }
  }
  for (let s = 0; s < 2; s++) {
    _sL.set(0, s === 0 ? -H / 2 : H / 2, 0);
    body.quaternion.vmult(_sL, _sW);
    _sW.vadd(body.position, _sW);
    cb(_sW.x, _sW.y, _sW.z);
  }
}

// signed distance from point p to an oriented box given by world quat qw and world center
// cw (negative = inside). nrmOut receives the world-space ESCAPE normal (out of the box).
function signedDistToBoxQ(qw, cw, shape, p, nrmOut) {
  _bl.copy(p);
  _bl.vsub(cw, _bl); // p - center (world); vsub WITH target (no-target returns a new vec)
  _pq.copy(qw).inverse(_pq);
  _pq.vmult(_bl, _bl); // shape-local
  const h = shape.halfExtents;
  const lx = _bl.x, ly = _bl.y, lz = _bl.z;
  const qx = Math.abs(lx) - h.x, qy = Math.abs(ly) - h.y, qz = Math.abs(lz) - h.z;
  const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
  let nx, ny, nz;
  if (Math.max(qx, qy, qz) < 0) { // deep inside: escape along the least-penetration axis
    if (qx >= qy && qx >= qz) { nx = Math.sign(lx) || 1; ny = 0; nz = 0; }
    else if (qy >= qz) { nx = 0; ny = Math.sign(ly) || 1; nz = 0; }
    else { nx = 0; ny = 0; nz = Math.sign(lz) || 1; }
  } else {
    const cx = Math.max(-h.x, Math.min(h.x, lx));
    const cy = Math.max(-h.y, Math.min(h.y, ly));
    const cz = Math.max(-h.z, Math.min(h.z, lz));
    nx = lx - cx; ny = ly - cy; nz = lz - cz;
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-9) { nx /= nl; ny /= nl; nz /= nl; } else { nx = 0; ny = 1; nz = 0; }
    if (sd < 0) { nx = -nx; ny = -ny; nz = -nz; } // inside: p-clamp points inward, escape is opposite
  }
  if (nrmOut) { nrmOut.set(nx, ny, nz); qw.vmult(nrmOut, nrmOut); }
  return sd;
}

// max penetration (>= 0) of the coin cylinder vs ONE oriented box; _pn = world escape
// normal. Thin-box robust: besides rim/face samples (cylinder surface inside the box) the
// coin's spine (axis segment, 3 points) is distance-tested against the box - rim samples
// alone can jump over a box thinner than 2R (extracted wall slabs are ~0.3 thick), which is
// how coins tunneled through walls between substeps. When the center/spine is INSIDE the box
// the escape normal is oriented AGAINST the velocity (the entry side), not toward the
// nearest face - otherwise a squeezed coin is ejected through the exit face and tunnels.
function cylPenVsBoxQ(b, R, H, qw, cw, shape, rim, bvel, eject) {
  const RENCL = Math.hypot(R, H / 2);
  const sdC = signedDistToBoxQ(qw, cw, shape, _pv.set(b.position.x, b.position.y, b.position.z), _cn0);
  if (sdC > RENCL) return 0;
  if (sdC < 0) {
    // center inside the solid: eject through the face the coin entered / the side the
    // (possibly kinematic) box is pushing toward. For a moving box (DozerWall) that is the
    // side its trailing face sweeps: eject along sign(v_box . n_esc). For a static box fall
    // back to opposing the coin's own velocity. A box flagged ejectInward (reconstructed
    // back walls) always ejects toward the playable side so a coin squeezed by the moving
    // DozerWall can never be ejected through the wall to the outside.
    if (eject) { _pn.set(eject.x, eject.y, eject.z); return -sdC; }
    let nx = _cn0.x, ny = _cn0.y, nz = _cn0.z;
    const vbx = bvel ? bvel.x : 0, vby = bvel ? bvel.y : 0, vbz = bvel ? bvel.z : 0;
    const vdotB = nx * vbx + ny * vby + nz * vbz;
    if (Math.abs(vdotB) > 1e-6) { if (vdotB < 0) { nx = -nx; ny = -ny; nz = -nz; } }
    else {
      const v = b.velocity;
      if (nx * v.x + ny * v.y + nz * v.z > 0) { nx = -nx; ny = -ny; nz = -nz; }
    }
    _pn.set(nx, ny, nz);
    return -sdC;
  }
  let pen = 0;
  forEachCylSample(b, R, H, (x, y, z) => {
    const sd = signedDistToBoxQ(qw, cw, shape, _pv.set(x, y, z), _cn);
    if (sd < 0 && -sd > pen) { pen = -sd; _pn.set(_cn.x, _cn.y, _cn.z); }
  }, rim);
  _ax.set(0, 1, 0);
  b.quaternion.vmult(_ax, _ax);
  for (let s = -1; s <= 1; s++) {
    const t = s * H / 2;
    _sp.set(b.position.x + _ax.x * t, b.position.y + _ax.y * t, b.position.z + _ax.z * t);
    const sd = signedDistToBoxQ(qw, cw, shape, _sp, _cn);
    if (sd < 0) {
      let nx = _cn.x, ny = _cn.y, nz = _cn.z;
      const vbx = bvel ? bvel.x : 0, vby = bvel ? bvel.y : 0, vbz = bvel ? bvel.z : 0;
      const vdotB = nx * vbx + ny * vby + nz * vbz;
      if (Math.abs(vdotB) > 1e-6) { if (vdotB < 0) { nx = -nx; ny = -ny; nz = -nz; } }
      else {
        const v = b.velocity;
        if (nx * v.x + ny * v.y + nz * v.z > 0) { nx = -nx; ny = -ny; nz = -nz; }
      }
      if (-sd > pen) { pen = -sd; _pn.set(nx, ny, nz); }
    } else if (sd < R - 0.004 && R - sd > pen) { pen = R - sd; _pn.set(_cn.x, _cn.y, _cn.z); }
  }
  return pen;
}

function cylPenVsBox(b, R, H, body, shape, offset, rim) {
  _bc.copy(offset);
  body.quaternion.vmult(_bc, _bc);
  _bc.vadd(body.position, _bc); // shape world center
  return cylPenVsBoxQ(b, R, H, body.quaternion, _bc, shape, rim, body.velocity, body.ejectInward);
}

// Trimesh surface penetration of the coin cylinder, sheet semantics (no winding assumption):
// one closest-point query from the coin center gives the side direction u (surface -> coin);
// a rim/face sample lying on the far side of the surface by `s` contributes penetration -s,
// and the escape normal is u. (The center cannot tunnel past a sheet within one substep:
// maxSpeed / substeps < R_envelope, so the center stays on the coin's side.)
function cylPenVsTrimesh(b, R, H, grid, rim = CYL_RIM) {
  const RENCL = Math.hypot(R, H / 2);
  const d = closestPointOnTrimesh(grid, _pv.set(b.position.x, b.position.y, b.position.z), _triOut2);
  if (d > RENCL) return 0;
  let ux, uy, uz;
  if (d > 1e-9) { ux = (b.position.x - _triOut2[0]) / d; uy = (b.position.y - _triOut2[1]) / d; uz = (b.position.z - _triOut2[2]) / d; }
  else { ux = 0; uy = 1; uz = 0; }
  // retaining housing sheet (BG_New): only collide while the coin center is on the machine side
  if (grid.retainN) {
    const n = grid.retainN[grid.lastTri] || grid.retainN[0];
    if (ux * n[0] + uy * n[1] + uz * n[2] < 0) return 0;
  }
  const cx = _triOut2[0], cy = _triOut2[1], cz = _triOut2[2];
  let pen = 0;
  forEachCylSample(b, R, H, (x, y, z) => {
    const s = (x - cx) * ux + (y - cy) * uy + (z - cz) * uz;
    if (-s > pen) { pen = -s; _pn.set(ux, uy, uz); }
  }, rim);
  return pen;
}
// max penetration (>= 0) of the coin cylinder vs one geom's shapes; _pn = escape normal of
// the deepest sample. Used by the position phase and coinWallPen.
function cylPenVsGeom(b, R, H, g, rim = CYL_RIM) {
  const RENCL = Math.hypot(R, H / 2);
  let pen = 0;
  for (const gg of g.grids) {
    if (gg.grid) {
      let p = cylPenVsTrimesh(b, R, H, gg.grid, rim);
      // closed-mesh case: for meshes that are closed boxes (tier floor slabs), if the coin
      // CENTER is inside the mesh AABB the sheet test sees the wrong side - fall back to
      // treating the AABB as a solid box (exact for those slabs). Open meshes (chutes,
      // collector funnels, curved walls) never take this branch.
      const mn = gg.grid.min, mx = gg.grid.max;
      if (gg.grid.closed && b.position.x > mn[0] && b.position.x < mx[0] && b.position.y > mn[1] && b.position.y < mx[1] && b.position.z > mn[2] && b.position.z < mx[2]) {
        // center inside a closed mesh's AABB: treat the AABB as a solid box (exact for the
        // closed floor slabs) - thin-box robust + entry-side escape via cylPenVsBoxQ
        _bc.set((mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2);
        const shape = { halfExtents: new CANNON.Vec3((mx[0] - mn[0]) / 2, (mx[1] - mn[1]) / 2, (mx[2] - mn[2]) / 2) };
        p = cylPenVsBoxQ(b, R, H, _qid, _bc, shape, rim); // authoritative when inside
      }
      if (p > pen) pen = p;
    } else {
      // exact oriented box (thin-box robust, entry-side escape when inside - see cylPenVsBox)
      const p = cylPenVsBox(b, R, H, g.body, gg.shape, gg.offset, rim);
      if (p > pen) pen = p;
    }
  }
  return pen;
}

const _triOut2 = [0, 0, 0];
function positionSolveWorld(world, W, iterations = 2, beta = 0.8, slop = 0.004) {
  const R = W.coinR, H = W.coinH;
  const RENCL = Math.hypot(R, H / 2);
  const geoms = world._posGeoms; // [{body, aabb, grids:[{shape, offset, grid}]}]
  // kinematic bodies (pusher plates/walls, spinners) - aabb recomputed per pass
  const kin = [];
  for (const t of world.tiers) {
    if (t.pusher) {
      if (t.pusher.plateBody) kin.push(t.pusher.plateBody);
      if (t.pusher.wallBody) kin.push(t.pusher.wallBody);
    }
  }
  for (const sp of world.spinners) kin.push(sp.body);
  for (let iter = 0; iter < iterations; iter++) {
    let maxCorr = 0; // largest correction applied this iteration (convergence check)
    for (const kbody of kin) kbody.updateAABB(); // hoisted out of the coin loop
    for (const c of world.coins) {
      const b = c.body;
      const px = b.position.x, py = b.position.y, pz = b.position.z;
      c._supported = false; // set below if a geom pushes this coin UP (resting on something)
      // static geoms + kinematic bodies: exact cylinder-vs-shape penetration (oriented
      // boxes / trimesh grids). Corrections are applied DEEPEST-FIRST: extracted colliders
      // can overlap each other (rod post inside a gate frame, adjacent wall segments), and
      // applying corrections in arbitrary order lets a coin oscillate through the overlap.
      const hits = [];
      for (const g of geoms) {
        const ab = g.aabb;
        if (px + RENCL < ab.lowerBound.x || px - RENCL > ab.upperBound.x ||
            py + RENCL < ab.lowerBound.y || py - RENCL > ab.upperBound.y ||
            pz + RENCL < ab.lowerBound.z || pz - RENCL > ab.upperBound.z) continue;
        const pen = cylPenVsGeom(b, R, H, g);
        if (pen > slop) hits.push({ pen, nx: _pn.x, ny: _pn.y, nz: _pn.z });
      }
      for (const kbody of kin) {
        const ab = kbody.aabb;
        if (px + RENCL < ab.lowerBound.x || px - RENCL > ab.upperBound.x ||
            py + RENCL < ab.lowerBound.y || py - RENCL > ab.upperBound.y ||
            pz + RENCL < ab.lowerBound.z || pz - RENCL > ab.upperBound.z) continue;
        if (!kbody._posGrids) {
          kbody._posGrids = [];
          for (let k = 0; k < kbody.shapes.length; k++) {
            const shape = kbody.shapes[k];
            if (shape.type !== CANNON.Shape.types.BOX) continue;
            kbody._posGrids.push({ shape, offset: kbody.shapeOffsets[k], grid: null });
          }
        }
        const pen = cylPenVsGeom(b, R, H, { body: kbody, grids: kbody._posGrids });
        if (pen > slop) hits.push({ pen, nx: _pn.x, ny: _pn.y, nz: _pn.z });
      }
      hits.sort((a, b2) => b2.pen - a.pen);
      for (const h of hits) {
        const corr = beta * (h.pen - slop);
        if (corr > maxCorr) maxCorr = corr;
        if (h.ny > 0.5) c._supported = true;
        b.position.x += h.nx * corr; b.position.y += h.ny * corr; b.position.z += h.nz * corr;
        // PBD-style velocity projection: the velocity phase can miss this contact entirely
        // (broadphase AABB gap - the position pass erases the overlap before the next
        // broadphase), which would leave the coin at max inward speed forever; also remove
        // the inward velocity component so resting contacts settle (falling flag clears)
        if (corr > 0) {
          const v = b.velocity;
          const vn = v.x * h.nx + v.y * h.ny + v.z * h.nz;
          if (vn < 0) { v.x -= h.nx * vn; v.y -= h.ny * vn; v.z -= h.nz * vn; }
        }
      }
    }
    // coin-coin: spatial hash, shallower-penetration axis (same rule as DiscNarrowphase)
    const cell = 2 * R + 0.05;
    const hash = new Map();
    const cs = world.coins;
    for (let i = 0; i < cs.length; i++) {
      const b = cs[i].body;
      const k = Math.floor(b.position.x / cell) + ',' + Math.floor(b.position.y / cell) + ',' + Math.floor(b.position.z / cell);
      let arr = hash.get(k); if (!arr) { arr = []; hash.set(k, arr); }
      arr.push(i);
    }
    for (let i = 0; i < cs.length; i++) {
      const bi = cs[i].body;
      const ci = Math.floor(bi.position.x / cell), cj = Math.floor(bi.position.y / cell), ck = Math.floor(bi.position.z / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const arr = hash.get((ci + dx) + ',' + (cj + dy) + ',' + (ck + dz));
        if (!arr) continue;
        for (const j of arr) {
          if (j <= i) continue;
          const bj = cs[j].body;
          const ddx = bj.position.x - bi.position.x, ddy = bj.position.y - bi.position.y, ddz = bj.position.z - bi.position.z;
          const dh = Math.hypot(ddx, ddz);
          const penH = 2 * R - dh, penV = H - Math.abs(ddy);
          if (penH <= 0 || penV <= 0) continue;
          // Shallower-penetration axis (minimum translation): vertical face separation for
          // stacked pairs, horizontal rim separation for side-by-side pairs - EXCEPT when
          // the pair is same-layer (|ddy| < H/2) and the lower coin rests on a support:
          // then vertical separation is blocked by the floor, so horizontal wins.
          const lower = ddy >= 0 ? cs[i] : cs[j];
          const sameLayer = Math.abs(ddy) < 0.5 * H;
          const vertical = penV <= penH && !(sameLayer && lower._supported);
          if (vertical) {
            const corr = (beta * Math.max(0, penV - slop)) * 0.5;
            if (corr > maxCorr) maxCorr = corr;
            if (corr > 0) {
              const s = ddy >= 0 ? 1 : -1;
              bi.position.y -= s * corr; bj.position.y += s * corr;
              // remove approaching relative velocity along the separation normal (split 50/50)
              const vn = (bj.velocity.y - bi.velocity.y) * s;
              if (vn < 0) { bi.velocity.y -= s * vn * 0.5; bj.velocity.y += s * vn * 0.5; }
            }
          } else {
            const corr = (beta * Math.max(0, penH - slop)) * 0.5;
            if (corr > maxCorr) maxCorr = corr;
            if (corr > 0) {
              let nx, nz;
              if (dh > 1e-3) { nx = ddx / dh; nz = ddz / dh; }
              else { const a = ((cs[i].id || 0) * 2.399963229728653) % (2 * Math.PI); nx = Math.cos(a); nz = Math.sin(a); }
              bi.position.x -= nx * corr; bi.position.z -= nz * corr;
              bj.position.x += nx * corr; bj.position.z += nz * corr;
              const vn = (bj.velocity.x - bi.velocity.x) * nx + (bj.velocity.z - bi.velocity.z) * nz;
              if (vn < 0) {
                bi.velocity.x -= nx * vn * 0.5; bi.velocity.z -= nz * vn * 0.5;
                bj.velocity.x += nx * vn * 0.5; bj.velocity.z += nz * vn * 0.5;
              }
            }
          }
        }
      }
    }
    // convergence: skip remaining iterations once nothing moved significantly (perf)
    if (iter + 1 < iterations && maxCorr <= 0.01) break;
  }
}

function makeEngine(CONFIG) {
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
    return {
      id: m.id, type: m.type, go: m.go, x: m.pos[0], y: m.pos[1], z: m.pos[2],
      yaw: m.yaw, tierIdx: m.tierName != null ? tiers.findIndex((t) => t.name === m.tierName) : best,
      tierIdxFallback: best, params: p, zone, box: m.box || null, exit: m.exit || null, visual: m.visual || null,
      t: 0, pulse: 0, on: true, platT: 0, platPos: 0, magPos: 0, level: p.level || 1,
    };
  }

  // ---- cannon-es world construction ----

  function trimeshFromRef(meshRef) {
    const mesh = _MESH_LIB[meshRef.mesh];
    if (!mesh) return null;
    const m = meshRef.mat; // column-major 4x4, already x-mirrored (conjugated)
    const pos = [], idx = [];
    for (const sub of mesh.subs) {
      const base = pos.length / 3;
      for (const p of sub.pos) {
        const x = p[0] / 1000, y = p[1] / 1000, z = p[2] / 1000; // mesh lib is quantized x1000 (as in render.js)
        pos.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      for (const i of sub.idx) idx.push(base + i);
    }
    if (!pos.length) return null;
    return new CANNON.Trimesh(pos, idx);
  }

  function staticBodyFor(w, phys, staticMat) {
    let shape = null;
    if (w.meshRef) shape = trimeshFromRef(w.meshRef);
    if (!shape) {
      // BoxCollider (or unresolvable mesh): box from the world AABB
      shape = new CANNON.Box(new CANNON.Vec3(
        (w.maxX - w.minX) / 2, (w.maxY - w.minY) / 2, (w.maxZ - w.minZ) / 2));
    }
    const b = new CANNON.Body({ type: CANNON.Body.STATIC, material: staticMat, shape });
    if (!w.meshRef) {
      b.position.set((w.minX + w.maxX) / 2, (w.minY + w.maxY) / 2, (w.minZ + w.maxZ) / 2);
    }
    if (w.inward) b.ejectInward = new CANNON.Vec3(w.inward[0], w.inward[1], w.inward[2]);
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

    // --- physics world ---
    const phys = new CANNON.World({ gravity: new CANNON.Vec3(0, -W.gravity, 0) });
    phys.broadphase = new CANNON.SAPBroadphase(phys);
    phys.narrowphase = new DiscNarrowphase(phys);
    phys.narrowphase.coinR = W.coinR;
    phys.narrowphase.coinH = W.coinH;
    phys.solver.iterations = 8;
    phys.allowSleep = false;
    const coinMat = new CANNON.Material('coin');
    const staticMat = new CANNON.Material('static');
    phys.addContactMaterial(new CANNON.ContactMaterial(coinMat, coinMat, { friction: 0.45, restitution: 0.05 }));
    phys.addContactMaterial(new CANNON.ContactMaterial(coinMat, staticMat, { friction: 0.55, restitution: 0.08 }));
    phys.defaultContactMaterial.friction = 0.4;
    phys.defaultContactMaterial.restitution = 0.05;

    // stationary collision surfaces: every exported wall collider (level + tier) and
    // every tier floor source, as trimesh (MeshCollider, real curved geometry) or box
    const staticBodies = [];
    for (const w of allWalls) staticBodies.push(staticBodyFor(w, phys, staticMat));
    for (let ti = 0; ti < tiers.length; ti++) {
      const srcs = (level.tiers[ti].floor && level.tiers[ti].floor.sources) || [];
      for (const src of srcs) staticBodies.push(staticBodyFor(wallRect(src), phys, staticMat));
    }
    // BG_New environmental housing: the REAL Background.001 mesh as a static trimesh
    // (its enabled, non-convex MeshCollider in the APK). In Unity, coins (convex mesh
    // colliders) collide with this non-convex mesh collider, while the kinematic pusher
    // (box + kinematic Rigidbody vs static mesh) gets no response and passes through the
    // housing plane - the plate's rear overhang pokes through and is concealed by the
    // backdrop. Our engine reproduces exactly that: DiscNarrowphase only solves pairs
    // with a coin (`if (!bj.isCoin) return`), so kinematic-vs-housing is never solved,
    // and coin-vs-housing trimesh contacts are solved below.
    if (level.bg && level.bg.meshRef) {
      const bgw = wallRect({
        go: 'BG_New', col: 'MeshCollider', meshRef: level.bg.meshRef,
        min: level.bg.aabb.min, max: level.bg.aabb.max,
      });
      const bgBody = staticBodyFor(bgw, phys, staticMat);
      bgBody.bgGoPid = level.bg.goPid || null;
      // retaining side = toward the machine centroid (avg of tier base centers): the housing
      // shell only pushes coins back toward the machine, never out through the backdrop
      let rcx = 0, rcy = 0, rcz = 0;
      for (const t of tiers) {
        rcx += (t.baseMinX + t.baseMaxX) / 2; rcy += t.floorTop; rcz += (t.baseMinZ + t.baseMaxZ) / 2;
      }
      const rn = Math.max(1, tiers.length);
      bgBody.shapes[0]._retainPoint = [rcx / rn, rcy / rn, rcz / rn];
      staticBodies.push(bgBody);
    }
    // conveyor-belt walkable tops as static boxes
    for (const s of surfaces) {
      const b = new CANNON.Body({
        type: CANNON.Body.STATIC, material: staticMat,
        shape: new CANNON.Box(new CANNON.Vec3((s.maxX - s.minX) / 2, 0.5, (s.maxZ - s.minZ) / 2)),
        position: new CANNON.Vec3((s.minX + s.maxX) / 2, s.top - 0.5, (s.minZ + s.maxZ) / 2),
      });
      phys.addBody(b);
      staticBodies.push(b);
    }

    // spinning kinematic platforms (extracted kinematic Rigidbody + RotateObject +
    // solid BoxCollider, e.g. the Level 12 dispenser turntable): KINEMATIC box bodies
    // whose quaternion is driven per substep about the extracted local spin axis
    const spinners = (level.spinners || []).map((s) => {
      const gs = s.goScale || [1, 1, 1];
      const half = new CANNON.Vec3(
        (s.colSize[0] * gs[0]) / 2, (s.colSize[1] * gs[1]) / 2, (s.colSize[2] * gs[2]) / 2);
      const b = new CANNON.Body({ type: CANNON.Body.KINEMATIC, material: staticMat });
      b.addShape(new CANNON.Box(half), new CANNON.Vec3(
        s.colCenter[0] * gs[0], s.colCenter[1] * gs[1], s.colCenter[2] * gs[2]));
      b.position.set(s.origin[0], s.origin[1], s.origin[2]);
      const q0 = new CANNON.Quaternion(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
      b.quaternion.copy(q0);
      const axis = new CANNON.Vec3(s.axisSpin[0], s.axisSpin[1], s.axisSpin[2]);
      const omega = (s.degPerSec * Math.PI) / 180;
      // constant world-space angular velocity (spin about a body-local axis is invariant)
      const wWorld = q0.vmult(axis).scale(omega);
      phys.addBody(b);
      return { go: s.go, goPid: s.goPid, box: s.box || null, body: b, q0, axis, omega, wWorld, t: 0 };
    });

    // kinematic pusher assemblies (plate + DozerWall boxes, driven by the controller)
    for (const t of tiers) {
      const p = t.pusher;
      if (!p) continue;
      const b = p.boxRest;
      p.plateBody = new CANNON.Body({
        type: CANNON.Body.KINEMATIC, material: staticMat,
        shape: new CANNON.Box(new CANNON.Vec3((b.maxX - b.minX) / 2, (b.maxY - b.minY) / 2, (b.maxZ - b.minZ) / 2)),
        position: new CANNON.Vec3((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2),
      });
      phys.addBody(p.plateBody);
      if (p.wall) {
        const w = p.wall;
        p.wallBody = new CANNON.Body({
          type: CANNON.Body.KINEMATIC, material: staticMat,
          shape: new CANNON.Box(new CANNON.Vec3((w.maxX - w.minX) / 2, (w.maxY - w.minY) / 2, (w.maxZ - w.minZ) / 2)),
          position: new CANNON.Vec3((w.minX + w.maxX) / 2, (w.minY + w.maxY) / 2, (w.minZ + w.maxZ) / 2),
        });
        phys.addBody(p.wallBody);
      }
    }

    // static-geometry index for the position phase + coinWallPen: AABB + per-shape data
    // (oriented box or trimesh uniform grid), built once - these bodies never move
    const _posGeoms = [];
    for (const b of staticBodies) {
      b.updateAABB();
      const grids = [];
      for (let k = 0; k < b.shapes.length; k++) {
        const sh = b.shapes[k];
        grids.push(sh.type === CANNON.Shape.types.TRIMESH
          ? { shape: sh, offset: b.shapeOffsets[k], grid: buildTrimeshGrid(sh) }
          : { shape: sh, offset: b.shapeOffsets[k], grid: null });
      }
      _posGeoms.push({ body: b, aabb: b.aabb, grids });
    }

    return {
      level, tiers, machines, portals, collector, surfaces, walls: allWalls, spinners,
      spawn: level.spawn,
      coins: [], events: [], time: 0, nextCoinId: 1,
      stats: { exits: {}, breaches: 0, breachLog: [], collected: 0, lost: 0 },
      killY: collector ? collector.minY - W.killMargin : -60,
      phys, staticBodies, coinMat, _posGeoms,
    };
  }

  function makeCoinBody(world) {
    // true cylinder collider: axis = local Y, radius coinR, height coinH - exactly the
    // geometry the renderer draws. Body position = coin center (resting on a surface the
    // center sits at surface + H/2). Contacts are generated analytically in
    // DiscNarrowphase (boxCylinder / cylinderTrimesh / cylinderCylinder).
    const b = new CANNON.Body({
      mass: 1,
      material: world.coinMat,
      linearDamping: 0.01,
      angularDamping: 0.15,
    });
    b.addShape(new CANNON.Cylinder(W.coinR, W.coinR, W.coinH, 12));
    b.allowSleep = false;
    b.isCoin = true; // selects the analytic contacts in DiscNarrowphase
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
    positionSolveWorld(world, W); // resolve any spawn overlap immediately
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

  function syncPusherBodies(tier) {
    const p = tier.pusher;
    if (!p || !p.plateBody) return;
    const d = p.pos - p.back;
    const b = p.boxRest;
    p.plateBody.position.set(
      (b.minX + b.maxX) / 2 + (p.axis === 'x' ? d : 0),
      (b.minY + b.maxY) / 2,
      (b.minZ + b.maxZ) / 2 + (p.axis === 'z' ? d : 0));
    p.plateBody.velocity.set(p.axis === 'x' ? p.vel : 0, 0, p.axis === 'z' ? p.vel : 0);
    if (p.wallBody) {
      const w = p.wall;
      p.wallBody.position.set(
        (w.minX + w.maxX) / 2 + (p.axis === 'x' ? d : 0),
        (w.minY + w.maxY) / 2,
        (w.minZ + w.maxZ) / 2 + (p.axis === 'z' ? d : 0));
      p.wallBody.velocity.set(p.axis === 'x' ? p.vel : 0, 0, p.axis === 'z' ? p.vel : 0);
    }
  }

  // ---- machines (forces/teleports applied to the physics bodies) ----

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
      if (m.type === 'MovingPlatform') {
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
    const dir = yawDir(m.yaw);
    const zone = m.zone;
    for (const c of world.coins) {
      if (c.y < m.y - 5 || c.y > m.y + 8) continue;
      if (!inRect(c.x, c.z, zone.minX, zone.maxX, zone.minZ, zone.maxZ)) continue;
      const b = c.body;
      switch (m.type) {
        case 'ConveyorBelt': {
          const belt = p.speed;
          const cur = b.velocity.x * dir[0] + b.velocity.z * dir[1];
          const nv = cur + (belt - cur) * Math.min(1, 8 * dt);
          b.velocity.x += dir[0] * (nv - cur); b.velocity.z += dir[1] * (nv - cur);
          break;
        }
        case 'Fan': {
          b.velocity.y += p.speed * 3 * dt;
          b.velocity.x += dir[0] * p.speed * (p.pushMultiplier || 3) * 0.3 * dt;
          b.velocity.z += dir[1] * p.speed * (p.pushMultiplier || 3) * 0.3 * dt;
          break;
        }
        case 'Magnet':
        case 'MovingMagnet': {
          let mx = m.x, mz = m.z;
          if (m.type === 'MovingMagnet') {
            const span = Math.max(2, Math.abs(zone.maxX - zone.minX), Math.abs(zone.maxZ - zone.minZ)) * 0.5;
            const cyc = (p.stayDuration || 1.5) + (p.travelDuration || 4);
            const ph = m.t % (2 * cyc);
            const k = ph < p.stayDuration ? 0 : ph < p.stayDuration + p.travelDuration ? (ph - p.stayDuration) / p.travelDuration : ph < 2 * p.stayDuration + p.travelDuration ? 1 : 1 - (ph - 2 * p.stayDuration - p.travelDuration) / p.travelDuration;
            mx = m.x - dir[0] * span + dir[0] * 2 * span * k;
            mz = m.z - dir[1] * span + dir[1] * 2 * span * k;
            m.magX = mx; m.magZ = mz;
          }
          const dx = mx - c.x, dz = mz - c.z;
          const d = Math.hypot(dx, dz) || 1e-6;
          const acc = (p.attractMultiplier || 30) * 10;
          if (d < 1.6) {
            const ht = (c.holdT[m.id] || 0) + dt;
            c.holdT[m.id] = ht;
            if (ht <= (p.attractionDuration || 2)) {
              b.velocity.x = b.velocity.x * 0.7 + (dx / d) * 6 * dt * 10;
              b.velocity.z = b.velocity.z * 0.7 + (dz / d) * 6 * dt * 10;
              b.velocity.y = Math.max(b.velocity.y, 0) * 0.7;
            }
          } else {
            b.velocity.x += (dx / d) * acc * dt;
            b.velocity.z += (dz / d) * acc * dt;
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
            const pd = yawDir(ex.yaw);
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
          b.velocity.set(-dir[0] * 25, 8, -dir[1] * 25);
          break;
        }
        case 'MovingPlatform': {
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
  // measurement the position phase enforces. Exported for tests.
  function coinWallPen(world, c) {
    let maxPen = 0, info = null;
    const b = c.body;
    const R = W.coinR, H = W.coinH;
    const RENCL = Math.hypot(R, H / 2);
    const px = b.position.x, py = b.position.y, pz = b.position.z;
    for (const g of world._posGeoms) {
      const ab = g.aabb;
      if (px + RENCL < ab.lowerBound.x || px - RENCL > ab.upperBound.x ||
          py + RENCL < ab.lowerBound.y || py - RENCL > ab.upperBound.y ||
          pz + RENCL < ab.lowerBound.z || pz - RENCL > ab.upperBound.z) continue;
      const pen = cylPenVsGeom(b, R, H, g, 16); // test measurement: fine sampling
      if (pen > maxPen) { maxPen = pen; info = { pen }; }
    }
    return { pen: maxPen, info };
  }

  // penetration against TRIMESH colliders only (curved chutes, rods, housings) - lets tests
  // require genuine mesh contact, not just proximity to a bounding box
  function coinMeshPen(world, c) {
    let maxPen = 0;
    const b = c.body;
    const R = W.coinR, H = W.coinH;
    const RENCL = Math.hypot(R, H / 2);
    const px = b.position.x, py = b.position.y, pz = b.position.z;
    for (const g of world._posGeoms) {
      if (!g.grids.some((gg) => gg.grid)) continue; // only mesh geoms
      const ab = g.aabb;
      if (px + RENCL < ab.lowerBound.x || px - RENCL > ab.upperBound.x ||
          py + RENCL < ab.lowerBound.y || py - RENCL > ab.upperBound.y ||
          pz + RENCL < ab.lowerBound.z || pz - RENCL > ab.upperBound.z) continue;
      const pen = cylPenVsGeom(b, R, H, g, 16);
      if (pen > maxPen) maxPen = pen;
    }
    return maxPen;
  }

  // ---- main step ----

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
        // kinematic spin about the extracted local axis (game-world conjugated):
        // q(t) = q0 * Rot(axisSpin, omega*t); angular velocity is constant in world space
        sp.t += h;
        const q = new CANNON.Quaternion();
        q.setFromAxisAngle(sp.axis, sp.omega * sp.t);
        sp.body.quaternion.copy(sp.q0);
        sp.body.quaternion.mult(q, sp.body.quaternion); // mult without target returns a new quat - pass target explicitly
        sp.body.angularVelocity.copy(sp.wWorld);
      }
      updateMachineTimers(world, h);
      for (const m of world.machines) {
        if (m.type === 'TeslaCoil' && m.firing) {
          m.firing = false;
          const p = m.params, dir = yawDir(m.yaw);
          for (const c of world.coins) {
            if (!inRect(c.x, c.z, m.zone.minX, m.zone.maxX, m.zone.minZ, m.zone.maxZ)) continue;
            // height-limited to the coil's own collider band (its trigger box y-range +
            // margin), so e.g. the L12 dispenser-platform coins above the chute are not hopped
            if (m.box) { if (c.y < m.box.min[1] - 1 || c.y > m.box.max[1] + 1) continue; }
            else if (Math.abs(c.y - m.y) > 4) continue;
            const hop = p.maxHopDistance;
            const vh = Math.sqrt(hop * W.gravity);
            const vy = Math.sqrt(2 * W.gravity * hop * (p.liftRatio || 0.15));
            c.body.velocity.set(dir[0] * vh, Math.max(c.body.velocity.y, vy), dir[1] * vh);
          }
        } else applyMachine(world, m, h);
      }
      for (const c of world.coins) {
        const v = c.body.velocity;
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > W.maxSpeed) { const k = W.maxSpeed / sp; v.scale(k, v); }
      }
      world.phys.step(h, h, 1);
      positionSolveWorld(world, W); // position phase: project residual penetration out along the exact geometry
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
        } else if (c.y < world.killY) {
          world.phys.removeBody(c.body);
          world.coins.splice(i, 1);
          world.stats.lost++;
          world.events.push({ type: 'lost', coin: c });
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
        mult: c.mult, falling: c.falling, tier: c.tier, surface: c.surface != null ? c.surface : null, gates: [...c.gates], portalT: c.portalT, holdT: c.holdT,
        rx: c.rx, rz: c.rz,
      })),
      pushers: world.tiers.map((t) => (t.pusher ? { t: t.pusher.t, pos: t.pusher.pos } : null)),
      spinners: world.spinners.map((s) => ({ t: s.t })),
      machines: world.machines.map((m) => ({ id: m.id, t: m.t, platT: m.platT, platK: m.platK, lastK: m.lastK, on: m.on })),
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
      if (t && t.pusher && pd) { t.pusher.t = pd.t; t.pusher.pos = pd.pos; syncPusherBodies(t); }
    });
    (data.spinners || []).forEach((sd, i) => {
      const sp = world.spinners[i];
      if (sp && sd) {
        sp.t = sd.t || 0;
        const q = new CANNON.Quaternion();
        q.setFromAxisAngle(sp.axis, sp.omega * sp.t);
        sp.body.quaternion.copy(sp.q0);
        sp.body.quaternion.mult(q, sp.body.quaternion);
        sp.body.angularVelocity.copy(sp.wWorld);
      }
    });
    (data.machines || []).forEach((md) => {
      const m = world.machines.find((x) => x.id === md.id);
      if (m) { m.t = md.t || 0; m.platT = md.platT || 0; m.platK = md.platK; m.lastK = md.lastK; m.on = md.on !== false; }
    });
  }

  return {
    createWorld, dropCoin, addCoinRaw, step, serialize, restore, setCoin, setPusher,
    pusherPlateRect, supportTierAt, supportTopAt, supportSurfaceAt, wallTopAt, yawDir, coinWallPen, coinMeshPen,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { makeEngine };
