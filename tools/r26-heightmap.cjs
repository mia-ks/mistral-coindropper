// Round 26: numeric heightmap of the first solid surface under each (x,z) grid point,
// computed analytically from the exact physics colliders of a level (cuboid AABBs +
// trimesh triangle raycasts, downward rays). Overlay: machine zone letters, spawn (S),
// collector (C). ASCII art, engine coords. No rendering involved.
// Usage: node tools/r26-heightmap.cjs <level> [step=1.0] [zmin,zmax,xmin,xmax] [probes="x,z;x,z"]
'use strict';
const path = require('node:path');
const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS } = require(path.join(REPO, 'js/config.js'));
const RAPIER = require(path.join(REPO, 'js/vendor/rapier.cjs'));

let ORIG_Y = 1000;
function rayDownTri(px, pz, verts, idx) {
  // downward ray (dir=(0,-1,0)) from ORIG; returns lowest? no: returns the hit height of the
  // FIRST surface from above = max hit height among triangles covering (px,pz)
  let best = null;
  const ORIG = ORIG_Y;
  for (let i = 0; i + 2 < idx.length + 1 && i < idx.length; i += 3) {
    let a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    let ax = verts[a], ay = verts[a + 1], az = verts[a + 2];
    let bx = verts[b], by = verts[b + 1], bz = verts[b + 2];
    let cx = verts[c], cy = verts[c + 1], cz = verts[c + 2];
    // winding: det = e1 . (dir x e2) = -(e1 x e2).y ; swap b/c if det would be < 0
    if ((bx - ax) * (cz - az) - (bz - az) * (cx - ax) > 0) {
      const tb = b; b = c; c = tb;
      const t = bx; bx = cx; cx = t; const t2 = by; by = cy; cy = t2; const t3 = bz; bz = cz; cz = t3;
    }
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const px_ = -e2z, py_ = 0, pz_ = e2x; // dir x e2
    const det = e1x * px_ + e1y * py_ + e1z * pz_;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = px - ax, ty = ORIG - ay, tz = pz - az;
    const u = (tx * px_ + ty * py_ + tz * pz_) * inv;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    const qx = ty * pz_ - tz * py_, qy = tz * px_ - tx * pz_, qz = tx * py_ - ty * px_;
    const v = (-qy) * inv; // dir . qvec, dir=(0,-1,0)
    if (v < -1e-9 || u + v > 1 + 1e-9) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t <= 0 || t > ORIG + 100) continue;
    const hy = ORIG - t;
    // verify the solution: hit = a + u*e1 + v*e2 must match (px, hy, pz)
    const hx = ax + u * e1x + v * e2x, hz = az + u * e1z + v * e2z, hy2 = ay + u * e1y + v * e2y;
    if (Math.abs(hx - px) > 1e-4 || Math.abs(hz - pz) > 1e-4 || Math.abs(hy2 - hy) > 1e-3) continue;
    if (best === null || hy > best) best = hy;
  }
  return best;
}

(async () => {
  await RAPIER.init();
  const lvNum = parseInt(process.argv[2] || '16', 10);
  const step = parseFloat(process.argv[3] || '1.0');
  const box = (process.argv[4] || '-5,9,-14,14').split(',').map(Number); // zmin,zmax,xmin,xmax
  const probesArg = process.argv[5] || '';
  if (process.argv[6]) ORIG_Y = parseFloat(process.argv[6]);
  const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
  const engine = await makeEngine(CONFIG);
  const lv = LEVELS[lvNum - 1];
  const world = engine.createWorld(lv);

  // collect surfaces: {minX,maxX,minZ,maxZ,top} cuboids, {verts,idx,aabb} meshes
  const cuboids = [], meshes = [];
  for (const b of world.phys.bodies) {
    if (!b.collider || !b.aabb) continue;
    if (b.isMesh) {
      const sh = b.collider.shape;
      let verts = null, idx = null;
      try { verts = sh.vertices || (b.collider.vertices && b.collider.vertices()); idx = sh.indices || (b.collider.indices && b.collider.indices()); } catch (e) { /* noop */ }
      if (verts && idx) meshes.push({ verts, idx });
    } else {
      cuboids.push({ minX: b.aabb.lowerBound.x, maxX: b.aabb.upperBound.x, minZ: b.aabb.lowerBound.z, maxZ: b.aabb.upperBound.z, top: b.aabb.upperBound.y });
    }
  }
  // kinematic pusher plates are bodies too but moving; include their rest AABB as floor reference
  const topAt = (x, z) => {
    let best = null;
    for (const cb of cuboids) {
      if (x >= cb.minX - 1e-6 && x <= cb.maxX + 1e-6 && z >= cb.minZ - 1e-6 && z <= cb.maxZ + 1e-6) {
        if (best === null || cb.top < best) best = cb.top; // first surface from above = lowest top among covering? no: ray hits HIGHEST top
      }
    }
    // correct: downward ray hits the HIGHEST covering surface
    let top = null;
    for (const cb of cuboids) {
      if (x >= cb.minX - 1e-6 && x <= cb.maxX + 1e-6 && z >= cb.minZ - 1e-6 && z <= cb.maxZ + 1e-6 && cb.top < ORIG_Y + 0.001) {
        if (top === null || cb.top > top) top = cb.top;
      }
    }
    for (const m of meshes) {
      const a = m.verts;
      // quick aabb reject
      let mnx = Infinity, mxx = -Infinity, mnz = Infinity, mxz = -Infinity;
      // (meshes are small enough to just scan)
      const h = rayDownTri(x, z, m.verts, m.idx);
      if (h !== null && (top === null || h > top)) top = h;
    }
    return top;
  };

  const [zmin, zmax, xmin, xmax] = box;
  const cols = Math.floor((xmax - xmin) / step) + 1;
  const rows = Math.floor((zmax - zmin) / step) + 1;
  const chars = ' .:-=+*#%@';
  const h2c = (h) => {
    if (h == null || h < -45) return ' ';
    const b = Math.max(0, Math.min(chars.length - 1, Math.floor((h + 45) / 8)));
    return chars[b];
  };
  const letters = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const zoneAt = (x, z) => {
    for (let i = 0; i < world.machines.length; i++) {
      const m = world.machines[i];
      if (m.zone && x >= m.zone.minX && x <= m.zone.maxX && z >= m.zone.minZ && z <= m.zone.maxZ) return letters[i % letters.length];
    }
    return null;
  };
  const sp = lv.spawn.point || lv.spawn.pos;
  const col = lv.collector;
  console.log(`L${lvNum} heightmap step=${step} x[${xmin},${xmax}] z[${zmin},${zmax}] (top row z=${zmax}); surfaces: ${cuboids.length} cuboids, ${meshes.length} trimeshes`);
  console.log(`machines: ` + world.machines.map((m, i) => `${letters[i % letters.length]}=${m.type}@(${m.x.toFixed(1)},${m.y.toFixed(1)},${m.z.toFixed(1)})`).join(' '));
  console.log(`tiers: ` + world.tiers.map((t) => `${t.name} floorTop=${t.floorTop != null ? t.floorTop.toFixed(1) : '?'} x[${t.minX.toFixed(1)},${t.maxX.toFixed(1)}] z[${t.minZ.toFixed(1)},${t.maxZ.toFixed(1)}]`).join(' | '));
  console.log(`spawn=(${sp[0].toFixed(1)},${sp[1].toFixed(1)},${sp[2].toFixed(1)}) collector x[${col.box.min[0].toFixed(1)},${col.box.max[0].toFixed(1)}] z[${col.box.min[2].toFixed(1)},${col.box.max[2].toFixed(1)}] y[${col.box.min[1].toFixed(1)},${col.box.max[1].toFixed(1)}]`);
  const xhdr = [];
  for (let c = 0; c < cols; c += 10) xhdr.push(String(xmin + c * step).padStart(6));
  console.log('     ' + xhdr.join(''));
  for (let r = 0; r < rows; r++) {
    const z = zmax - r * step;
    let line = '';
    for (let c = 0; c < cols; c++) {
      const x = xmin + c * step;
      let ch;
      if (Math.hypot(x - sp[0], z - sp[2]) < step * 0.9) ch = 'S';
      else if (col.box && x >= col.box.min[0] - 0.5 && x <= col.box.max[0] + 0.5 && z >= col.box.min[2] - 0.5 && z <= col.box.max[2] + 0.5) ch = 'C';
      else {
        const zn = zoneAt(x, z);
        ch = zn || h2c(topAt(x, z));
      }
      line += ch;
    }
    const hMid = topAt(xmin + Math.floor(cols / 2) * step, z);
    console.log(`${z.toFixed(0).padStart(4)} ${line}   h@xMid=${hMid != null ? hMid.toFixed(1) : 'void'}`);
  }
  console.log('--- pure height map (chars: h in [-45..35], bucket 8/char; S=spawn col, C=collector):');
  for (let r = 0; r < rows; r++) {
    const z = zmax - r * step;
    let line = '';
    for (let c = 0; c < cols; c++) {
      const x = xmin + c * step;
      let ch;
      if (Math.hypot(x - sp[0], z - sp[2]) < step * 0.9) ch = 'S';
      else if (col.box && x >= col.box.min[0] - 0.5 && x <= col.box.max[0] + 0.5 && z >= col.box.min[2] - 0.5 && z <= col.box.max[2] + 0.5) ch = 'C';
      else ch = h2c(topAt(x, z));
      line += ch;
    }
    console.log(`${z.toFixed(0).padStart(4)} ${line}`);
  }
  for (const p of probesArg.split(';').filter(Boolean)) {
    const [px, pz] = p.split(',').map(Number);
    const h = topAt(px, pz);
    console.log(`probe (${px},${pz}) -> ${h != null ? h.toFixed(2) : 'void'}`);
  }
})();
