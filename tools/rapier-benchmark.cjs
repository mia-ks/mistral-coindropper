// Rapier (rapier3d-compat) benchmark against the vendored cannon-es engine, on the REAL
// extracted geometry from this repo (js/config.js LEVELS + js/meshlib.js MESH_LIB).
// Run from the repo root after:  npm install @dimforge/rapier3d-compat   (in a scratch dir)
//   node tools/rapier-benchmark.cjs
// Prototype A: Level 1 dense pile - all extracted wall colliders + tier floors as cuboids,
//   kinematic pusher plate + DozerWall, 96 cylinder coin drops over 40 s.
// Prototype B: Level 12 middle chute as a NATIVE trimesh collider (real mesh triangles),
//   20 coins dropped on the high end, 10 s - does cylinder-vs-trimesh hold and slide?
// Rapier benchmark vs current cannon-es engine, on real extracted geometry.
// Prototype A: Level 1 dense pile (walls + kinematic pusher, 96 coin drops, 40s)
// Prototype B: Level 12 middle chute trimesh slide (20 coins, 10s)
const path = require('path');
const R = path.join(__dirname, '..'); // repo root
const { CONFIG, LEVELS } = require(path.join(R, 'js/config.js'));
const { MESH_LIB } = require(path.join(R, 'js/meshlib.js'));
const RAPIER = require('@dimforge/rapier3d-compat');

const W = CONFIG.world; // coinR, coinH, gravity, maxSpeed
const R_COIN = W.coinR, H_COIN = W.coinH;

function applyMat(m, v) { // column-major 4x4
  return [
    m[0]*v[0] + m[4]*v[1] + m[8]*v[2] + m[12],
    m[1]*v[0] + m[5]*v[1] + m[9]*v[2] + m[13],
    m[2]*v[0] + m[6]*v[1] + m[10]*v[2] + m[14],
  ];
}

// ---- geometry helpers (mirror engine's semantics) ----
function instWorldTris(inst) {
  const mesh = MESH_LIB[inst.mesh];
  const tris = [];
  for (const sub of mesh.subs) {
    const base = sub.pos; // array of [x,y,z]
    const w = sub.pos.map((p) => applyMat(inst.mat, [p[0]/1000, p[1]/1000, p[2]/1000])); // mesh lib quantized x1000
    for (let k = 0; k + 2 < sub.idx.length; k += 3) {
      tris.push(...w[sub.idx[k]], ...w[sub.idx[k+1]], ...w[sub.idx[k+2]]);
    }
  }
  return tris; // flat array of triangles (9 floats each)
}

function ptTriDist2(px, py, pz, a, b, c) {
  const abx=b[0]-a[0], aby=b[1]-a[1], abz=b[2]-a[2];
  const acx=c[0]-a[0], acy=c[1]-a[1], acz=c[2]-a[2];
  const apx=px-a[0], apy=py-a[1], apz=pz-a[2];
  const dot=(u,v)=>u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
  const d1=dot([abx,aby,abz],[apx,apy,apz]), d2=dot([acx,acy,acz],[apx,apy,apz]);
  if (d1<=0&&d2<=0) return dot([apx,apy,apz],[apx,apy,apz]);
  const bpx=px-b[0], bpy=py-b[1], bpz=pz-b[2];
  const d3=dot([abx,aby,abz],[bpx,bpy,bpz]), d4=dot([acx,acy,acz],[bpx,bpy,bpz]);
  if (d3>=0&&d4<=d3) return dot([bpx,bpy,bpz],[bpx,bpy,bpz]);
  const vc=d1*d4-d3*d2;
  if (vc<=0&&d1>=0&&d3<=0) { const t=d1/(d1-d3); const q=[apx-t*abx,apy-t*aby,apz-t*abz]; return dot(q,q); }
  const cpx=px-c[0], cpy=py-c[1], cpz=pz-c[2];
  const d5=dot([abx,aby,abz],[cpx,cpy,cpz]), d6=dot([acx,acy,acz],[cpx,cpy,cpz]);
  if (d6>=0&&d5<=d6) return dot([cpx,cpy,cpz],[cpx,cpy,cpz]);
  const vb=d5*d2-d1*d6;
  if (vb<=0&&d2>=0&&d6<=0) { const t=d2/(d2-d6); const q=[apx-t*acx,apy-t*acy,apz-t*acz]; return dot(q,q); }
  const va=d3*d6-d5*d4;
  if (va<=0&&(d4-d3)>=0&&(d5-d6)>=0) { const t=(d4-d3)/((d4-d3)+(d5-d6)); const q=[bpx-t*(c[0]-b[0]),bpy-t*(c[1]-b[1]),bpz-t*(c[2]-b[2])]; return dot(q,q); }
  const n=[aby*acz-abz*acy, abz*acx-abx*acz, abx*acy-aby*acx];
  const nl=Math.hypot(n[0],n[1],n[2])||1e-9;
  const dist=dot([apx,apy,apz],n)/nl;
  return dist*dist;
}

// signed distance to axis-aligned box + outward normal
function sdBox(minX,minY,minZ,maxX,maxY,maxZ, x,y,z, nrm) {
  const qx=Math.abs(x-(minX+maxX)/2)-((maxX-minX)/2), qy=Math.abs(y-(minY+maxY)/2)-((maxY-minY)/2), qz=Math.abs(z-(minZ+maxZ)/2)-((maxZ-minZ)/2);
  const sd=Math.hypot(Math.max(qx,0),Math.max(qy,0),Math.max(qz,0))+Math.min(Math.max(qx,qy,qz),0);
  let nx,ny,nz;
  if (Math.max(qx,qy,qz)<0) {
    if (qx>=qy&&qx>=qz){nx=Math.sign(x-(minX+maxX)/2)||1;ny=0;nz=0;}
    else if (qy>=qz){nx=0;ny=Math.sign(y-(minY+maxY)/2)||1;nz=0;}
    else {nx=0;ny=0;nz=Math.sign(z-(minZ+maxZ)/2)||1;}
  } else {
    const cx=Math.max(minX,Math.min(maxX,x))-(minX+maxX)/2, cy=Math.max(minY,Math.min(maxY,y))-(minY+maxY)/2, cz=Math.max(minZ,Math.min(maxZ,z))-(minZ+maxZ)/2;
    const lx=x-(minX+maxX)/2-cx, ly=y-(minY+maxY)/2-cy, lz=z-(minZ+maxZ)/2-cz;
    const nl=Math.hypot(lx,ly,lz);
    if (nl>1e-9){nx=lx/nl;ny=ly/nl;nz=lz/nl;} else {nx=0;ny=1;nz=0;}
    if (sd<0){nx=-nx;ny=-ny;nz=-nz;}
  }
  if (nrm){nrm[0]=nx;nrm[1]=ny;nrm[2]=nz;}
  return sd;
}

async function prototypeA() {
  await RAPIER.init();
  const lv = LEVELS[0];
  const world = new RAPIER.World({ x: 0, y: -W.gravity, z: 0 });
  world.timestep = 1 / 240;
  // static walls: all level walls + tier floors (as boxes)
  const statics = [];
  const addBox = (min, max, kinematic) => {
    const hx=(max[0]-min[0])/2, hy=(max[1]-min[1])/2, hz=(max[2]-min[2])/2;
    const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation((min[0]+max[0])/2, (min[1]+max[1])/2, (min[2]+max[2])/2)
      .setFriction(0.55).setRestitution(0.08);
    const bodyDesc = kinematic ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.fixed();
    const body = world.createRigidBody(bodyDesc);
    world.createCollider(desc, body);
    statics.push({min, max, body});
    return body;
  };
  for (const t of lv.tiers) {
    for (const w of t.walls) addBox(w.min, w.max, false);
    if (t.floor) addBox([t.floor.min[0], t.floor.min[1]-1, t.floor.min[2]], [t.floor.max[0], t.floor.max[1], t.floor.max[2]], false);
  }
  for (const w of lv.walls || []) addBox(w.min, w.max, false);
  // kinematic pusher assemblies
  const pushers = lv.tiers.map((t) => {
    const p = t.pusher;
    if (!p) return null;
    const plate = addBox(p.box.min, p.box.max, true);
    const wall = p.wall ? addBox(p.wall.min, p.wall.max, true) : null;
    return { p, plate, wall, t: 0 };
  });
  const period = (p) => 2 * (p.travel / p.speed) + (p.hold || 0);
  // coins
  const coinDesc = () => RAPIER.ColliderDesc.cylinder(H_COIN / 2, R_COIN).setFriction(0.45).setRestitution(0.05).setDensity(1);
  const spawn = lv.spawn.point || lv.spawn.pos;
  const coins = [];
  const drop = () => {
    const sx = spawn[0] + (Math.random() - 0.5) * 0.6, sz = spawn[2] + (Math.random() - 0.5) * 0.6;
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(sx, spawn[1], sz).setLinvel(0, -1, 0));
    world.createCollider(coinDesc(), body);
    coins.push(body);
  };
  const t0 = Date.now();
  let maxPair = 0, maxWallPen = 0, breaches = 0, exits = {}, collected = 0, lost = 0;
  const nrm = [0,0,0];
  const col = lv.collector.box;
  const killY = col.min[1] - 6;
  const ptier = new Map();
  const frames = 40 * 60;
  for (let i = 0; i < frames; i++) {
    if (i % 25 === 0 && coins.length < 150) drop();
    // pushers
    for (const pu of pushers) {
      if (!pu) continue;
      const p = pu.p;
      pu.t += 1 / 60;
      const per = period(p), fwdT = p.travel / p.speed;
      const ph = pu.t % per;
      let pos;
      if (ph < fwdT) pos = p.back + p.sign * p.speed * ph;
      else if (ph < 2 * fwdT) pos = p.back + p.sign * (p.travel - p.speed * (ph - fwdT));
      else pos = p.back;
      const d = pos - p.back;
      const axis = p.axis;
      const pb = p.box, wb = p.wall;
      pu.plate.setNextKinematicTranslation({
        x: (pb.min[0]+pb.max[0])/2 + (axis==='x'?d:0),
        y: (pb.min[1]+pb.max[1])/2,
        z: (pb.min[2]+pb.max[2])/2 + (axis==='z'?d:0),
      });
      if (pu.wall) pu.wall.setNextKinematicTranslation({
        x: (wb.min[0]+wb.max[0])/2 + (axis==='x'?d:0),
        y: (wb.min[1]+wb.max[1])/2,
        z: (wb.min[2]+wb.max[2])/2 + (axis==='z'?d:0),
      });
    }
    for (let s = 0; s < 4; s++) world.step();
    // measurements
    const cs = coins.map((b) => b.translation());
    for (let a = 0; a < cs.length; a++) for (let b = a + 1; b < cs.length; b++) {
      const dh = Math.hypot(cs[a].x-cs[b].x, cs[a].z-cs[b].z), dy = Math.abs(cs[a].y-cs[b].y);
      if (dh < 2 * R_COIN && dy < H_COIN) maxPair = Math.max(maxPair, Math.min(2*R_COIN-dh, H_COIN-dy));
    }
    const toRemove = [];
    for (let a = 0; a < cs.length; a++) {
      const c = cs[a];
      for (const st of statics) {
        if (st.body.isKinematic?.() === false && false) {}
        const sd = sdBox(st.min[0], st.min[1], st.min[2], st.max[0], st.max[1], st.max[2], c.x, c.y, c.z, nrm);
        // wall penetration of the cylinder: if center outside, pen = max(0, RENCL - sd) only when rim inside; approximate with samples
        // cheap: use 3 spine points
        for (const dy of [-H_COIN/2, 0, H_COIN/2]) {
          const s2 = sdBox(st.min[0], st.min[1], st.min[2], st.max[0], st.max[1], st.max[2], c.x, c.y+dy, c.z, null);
          if (s2 < 0) maxWallPen = Math.max(maxWallPen, -s2);
          else if (s2 < R_COIN) maxWallPen = Math.max(maxWallPen, Math.min(-s2, 0) + (R_COIN - s2) * 0); // skip rim approx
        }
      }
      // exits / collect / lost
      if (c.y < killY) { lost++; toRemove.push(coins[a]); continue; }
      if (c.x > col.min[0] && c.x < col.max[0] && c.z > col.min[2] && c.z < col.max[2] && c.y > col.min[1]-2 && c.y < col.max[1]+4) { collected++; toRemove.push(coins[a]); continue; }
    }
    for (const bd of toRemove) { const k = coins.indexOf(bd); if (k >= 0) coins.splice(k, 1); world.removeRigidBody(bd); }
  }
  const ms = Date.now() - t0;
  console.log(`RAPIER A (L1 pile, 40s, ${coins.length + collected + lost} drops): wall=${ms}ms maxPair=${maxPair.toFixed(4)} maxWallPen=${maxWallPen.toFixed(4)} collected=${collected} lost=${lost} onBoard=${coins.length}`);
}

async function prototypeB() {
  await RAPIER.init();
  const lv = LEVELS[11];
  // find the middle chute instance: SingleCurve.002 with aabb ~ x[-2.49,2.51] y[-7.30,-2.30] z[-2.39,2.61]
  const chute = lv.meshData.instances.find((i) => {
    const a = i.aabb;
    return i.name.startsWith('SingleCurve.002') && Math.abs(a.min[0]+2.49) < 0.1 && Math.abs(a.max[1]+2.30) < 0.1 && Math.abs(a.min[2]+2.39) < 0.1;
  });
  if (!chute) { console.log('chute instance not found'); return; }
  console.log('chute instance:', chute.name, 'aabb', JSON.stringify(chute.aabb));
  const tris = instWorldTris(chute); // flat: 9 floats per tri
  const ntris = tris.length / 9;
  const verts = new Float32Array(tris);
  const idx = new Uint32Array(ntris * 3);
  for (let i = 0; i < ntris * 3; i++) idx[i] = i;
  const world = new RAPIER.World({ x: 0, y: -W.gravity, z: 0 });
  world.timestep = 1 / 240;
  const floor = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.trimesh(verts, idx).setFriction(0.3).setRestitution(0.05), floor);
  // side walls so coins stay on the chute: chute aabb x[-2.49,2.51] z[-2.39,2.61] top -2.30
  const a = chute.aabb;
  const mkWall = (min, max) => { const b = world.createRigidBody(RAPIER.RigidBodyDesc.fixed()); world.createCollider(RAPIER.ColliderDesc.cuboid((max[0]-min[0])/2,(max[1]-min[1])/2,(max[2]-min[2])/2).setTranslation((min[0]+max[0])/2,(min[1]+max[1])/2,(min[2]+max[2])/2), b); };
  mkWall([a.min[0]-0.2, a.min[1]-1, a.min[2]-0.2], [a.min[0], a.max[1]+2, a.max[2]+0.2]); // minX
  mkWall([a.max[0], a.min[1]-1, a.min[2]-0.2], [a.max[0]+0.2, a.max[1]+2, a.max[2]+0.2]);   // maxX
  mkWall([a.min[0]-0.2, a.min[1]-1, a.min[2]-0.2], [a.max[0]+0.2, a.max[1]+2, a.min[2]]);   // minZ (lip end - open? keep wall at high-z end)
  // coins dropped at the high end (z max side)
  const coins = [];
  const t0 = Date.now();
  let maxPen = 0;
  for (let i = 0; i < 10 * 60; i++) {
    if (i % 30 === 0 && coins.length < 20) {
      const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation((a.min[0]+a.max[0])/2 + (Math.random()-0.5), a.max[1] + 2 + i*0.3, (a.min[2]+a.max[2])/2));
      world.createCollider(RAPIER.ColliderDesc.cylinder(H_COIN/2, R_COIN).setFriction(0.3).setDensity(1), b);
      coins.push(b);
    }
    for (let s = 0; s < 4; s++) world.step();
    if (i % 10 === 0) {
      for (const b of coins) {
        const c = b.translation();
        // distance to trimesh (brute force, small mesh)
        let dmin = 1e9;
        for (let t = 0; t < ntris; t++) {
          const A = [tris[t*9], tris[t*9+1], tris[t*9+2]], B = [tris[t*9+3], tris[t*9+4], tris[t*9+5]], C = [tris[t*9+6], tris[t*9+7], tris[t*9+8]];
          const d2 = ptTriDist2(c.x, c.y, c.z, A, B, C);
          if (d2 < dmin) dmin = d2;
        }
        const d = Math.sqrt(dmin);
        if (d < R_COIN) maxPen = Math.max(maxPen, R_COIN - d);
      }
    }
  }
  const ms = Date.now() - t0;
  const states = coins.map((b) => { const c = b.translation(); return { x: +c.x.toFixed(2), y: +c.y.toFixed(2), z: +c.z.toFixed(2) }; });
  const onChute = states.filter((s) => s.x > a.min[0] && s.x < a.max[0] && s.z > a.min[2] && s.z < a.max[2] && s.y > a.min[1] - 1 && s.y < a.max[1] + 2).length;
  const reachedLowZ = states.filter((s) => s.z < (a.min[2] + a.max[2]) / 2).length;
  console.log(`RAPIER B (L12 chute trimesh, 10s, ${coins.length} coins): wall=${ms}ms maxPenVsMesh=${maxPen.toFixed(4)} onChute=${onChute}/${coins.length} reachedLowHalf=${reachedLowZ}`);
  console.log('  coin states:', JSON.stringify(states.slice(0, 10)));
}

(async () => {
  await prototypeA();
  await prototypeB();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
