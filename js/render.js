// Three.js renderer for the extracted machine. All static geometry is the REAL Unity
// mesh data exported from the APK (js/meshlib.js + per-level meshData in
// js/level_layouts.js, mirrored x -> -x into right-handed three.js with matching
// quaternion camera from LevelCameraBounds). Only coins are procedural (they are
// spawned at runtime in the original too), plus the background gradient plane.
const _ML = (typeof MESH_LIB !== 'undefined') ? { LIB: MESH_LIB, MATS: (typeof MESH_MATS !== 'undefined' ? MESH_MATS : {}) }
  : ((typeof module !== 'undefined' && module.exports)
      ? (() => { const m = require('./meshlib.js'); return { LIB: m.MESH_LIB, MATS: m.MESH_MATS }; })()
      : { LIB: null, MATS: {} });

function makeRenderer(CONFIG, LEVELS, THREE) {
  const W = CONFIG.world;
  const LIB = _ML.LIB;
  const MATS = _ML.MATS;

  // Round 21: instance chains that must NOT render (diagnosed against the original's
  // store screenshots with hide-diff shots; see docs/R21-VISUAL.md):
  //  - 'Collector_Base': the huge ground slab (CoinCollector/SideWalls/Collector_Base)
  //    has NO collider and its top sits ABOVE the collector bin rim / L14's bottom
  //    portal, burying them (L1 slab top 1.159 > bin top 0.88; L14 slab covers the
  //    portal base). The REAL floor is the BG_New housing mesh, which also carries
  //    the physics trimesh collider (engine.js) - preserved. Hiding the slab exposes
  //    the collector bin (solid container, dark open interior) and L14's portal ring,
  //    matching the original.
  //  - 'LauncherHolder': the dark rail pair behind the dispenser (Material.001, no
  //    colliders) that the original does not show; the blue dispenser box is the
  //    'Pivot/Launcher' mesh with the extracted blue Launcher_Mat texture (kept), and
  //    the CoinSpawnController>Collider physics boxes are untouched.
  const HIDE_CHAINS = ['Collector_Base', 'LauncherHolder'];
  function chainHidden(inst) {
    const ch = (inst.chain || []).join('/');
    return HIDE_CHAINS.some((h) => ch.includes(h));
  }

  function yawDirLocal(yawDeg) {
    const r = (yawDeg * Math.PI) / 180;
    return [Math.sin(r), Math.cos(r)];
  }

  // ---- caches: one BufferGeometry per submesh, one material per exported material ----
  const geoCache = new Map();
  function geomsFor(name) {
    if (geoCache.has(name)) return geoCache.get(name);
    const entry = LIB && LIB[name];
    const list = [];
    if (entry && entry.subs) {
      for (const sub of entry.subs) {
        const n = sub.pos.length;
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          arr[i * 3] = sub.pos[i][0] / 1000;
          arr[i * 3 + 1] = sub.pos[i][1] / 1000;
          arr[i * 3 + 2] = sub.pos[i][2] / 1000;
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        if (sub.nrm && sub.nrm.length === n) {
          const na = new Float32Array(n * 3);
          for (let i = 0; i < n; i++) { na[i * 3] = sub.nrm[i][0] / 1000; na[i * 3 + 1] = sub.nrm[i][1] / 1000; na[i * 3 + 2] = sub.nrm[i][2] / 1000; }
          g.setAttribute('normal', new THREE.BufferAttribute(na, 3));
        } else g.computeVertexNormals();
        if (sub.uv && sub.uv.length === n) {
          const ua = new Float32Array(n * 2);
          for (let i = 0; i < n; i++) { ua[i * 2] = sub.uv[i][0] / 10000; ua[i * 2 + 1] = sub.uv[i][1] / 10000; }
          g.setAttribute('uv', new THREE.BufferAttribute(ua, 2));
        }
        // vertex colors when present (white fill otherwise, so one material can serve all)
        const ca = new Float32Array(n * 3);
        if (sub.col && sub.col.length === n) {
          for (let i = 0; i < n; i++) { ca[i * 3] = sub.col[i][0] / 255; ca[i * 3 + 1] = sub.col[i][1] / 255; ca[i * 3 + 2] = sub.col[i][2] / 255; }
          // Round 24: a uniform neutral-grey vertex tint (0.70-0.85, e.g. the baked
          // 197/255 grey on the machine meshes) multiplies every material down to
          // flat grey; the original renders these meshes bright ivory/white
          // (store St1 brightest column pixels = 240,240,240). Neutralize only that
          // uniform grey tint (not real per-vertex color variation).
          const v0 = sub.col[0];
          let uniformGrey = v0 && Math.abs(v0[0] - v0[1]) < 4 && Math.abs(v0[1] - v0[2]) < 4 && v0[0] >= 178 && v0[0] <= 218;
          if (uniformGrey) for (let i = 1; i < n && uniformGrey; i++) { const v = sub.col[i]; if (!v || Math.abs(v[0] - v0[0]) > 4 || Math.abs(v[1] - v0[1]) > 4 || Math.abs(v[2] - v0[2]) > 4) uniformGrey = false; }
          if (uniformGrey) ca.fill(1);
        } else {
          ca.fill(1);
        }
        g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
        g.setIndex(sub.idx);
        list.push(g);
      }
    }
    geoCache.set(name, list);
    return list;
  }

  // textures from the exported data URLs (browser only); node tests fall back to flat colors
  const texCache = new Map();
  const pendingTex = [];
  function texFor(def) {
    if (!def.tex || typeof document === 'undefined') return null;
    if (texCache.has(def.tex)) return texCache.get(def.tex);
    const img = new Image();
    const tex = new THREE.Texture(img);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    if (def.uvScale) tex.repeat.set(def.uvScale[0], def.uvScale[1]);
    if (def.uvOffset) tex.offset.set(def.uvOffset[0], def.uvOffset[1]);
    const p = new Promise((res) => { img.onload = () => { tex.needsUpdate = true; res(); }; img.onerror = () => res(); });
    pendingTex.push(p);
    img.src = def.tex;
    texCache.set(def.tex, tex);
    return tex;
  }

  const matCache = new Map();
  let CURRENT_BG = null; // per-level background top color (BG_TOP), set in buildScene
  function matByPid(pid) {
    const key = 'p' + pid;
    if (matCache.has(key)) return matCache.get(key);
    const def = MATS[String(pid)] || MATS[pid];
    let mat;
    if (def) {
      let [r, g, b, a] = def.color;
      // Round 18/20 visual: the huge Collector_Base ground plane and the
      // Background_Mat housing shell ship with per-prefab placeholder materials
      // (Base_Mat 1 / DarkGreen_Base / DarkBlue_base / DarkPinkPurple_Base /
      // turquise_Base cycle across levels), but the original tints the whole
      // environment per stage at runtime (store screenshots: purple on stage 1,
      // dark reddish-purple on stage 10, blue/teal on stage 14, reddish on
      // stage 5, greenish on stage 15). Recolor every environment-base material
      // to the CURRENT level's background color (BG_TOP per stage in
      // js/config.js), preserving the per-stage environment colors. Plain 'Base'
      // (grey machine bases) and 'BasePortal' are NOT environment materials and
      // keep their extracted colors. BG housing colliders are unaffected
      // (physics).
      let envRecolored = false;
      if (/(_Base$|_base$|_Base |^Base_Mat)|^Background_Mat$/.test(def.name)) {
        // BG_TOP values are sRGB samples from the original's store screenshots:
        // convert sRGB -> linear working space (three r152+ ColorManagement),
        // NOT raw into the linear constructor (that washed them out).
        const t = (typeof CURRENT_BG !== 'undefined' && CURRENT_BG) || [138, 99, 240];
        const c = new THREE.Color();
        c.setRGB(t[0] / 255, t[1] / 255, t[2] / 255, THREE.SRGBColorSpace);
        [r, g, b] = [c.r, c.g, c.b];
        envRecolored = true;
      }
      const map = texFor(def);
      // Round 23: a mid-grey base color multiplied over a near-white (ivory, mean
      // 241,238,231) texture double-darkens the mesh to flat grey. Where the
      // extracted texture is light and the base color is neutral grey, drop the base
      // to white and let the texture carry the tint (URP-style: color x BaseMap, with
      // the map doing the coloring).
      if (!envRecolored && map) {
        const [r0, g0, b0] = def.color;
        if (Math.abs(r0 - g0) < 0.03 && Math.abs(g0 - b0) < 0.06 && r0 > 0.4 && r0 < 0.95) [r, g, b] = [1, 1, 1];
      }
      const blending = (def.mode != null && def.mode >= 2) || a < 0.995;
      mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(r, g, b), map,
        roughness: def.smoothness != null ? 1 - def.smoothness : 0.5,
        metalness: def.metallic || 0,
        vertexColors: true,
        transparent: blending, opacity: a,
        side: def.cull === 0 ? THREE.DoubleSide : def.cull === 1 ? THREE.BackSide : THREE.FrontSide,
      });
      if (blending) mat.depthWrite = false;
      if (envRecolored) {
        // Round 24: the per-stage BG sample (store screenshot) is the FINAL rendered
        // color; under plain lighting the housing renders darker than the original.
        // Give the environment shell a partial emissive of its own color so it reads
        // at the sampled brightness (original's bg is luminous, not light-absorbing).
        mat.emissive = new THREE.Color(r, g, b);
        mat.emissiveIntensity = 0.45;
      }
    } else {
      mat = new THREE.MeshStandardMaterial({ color: 0xd8dce6, roughness: 0.75, metalness: 0.15, vertexColors: true });
    }
    matCache.set(key, mat);
    return mat;
  }
  function matFor(colors, i) {
    const c = (colors && colors.length ? colors[i % colors.length] : null) || [0.8, 0.8, 0.8];
    const key = c[0].toFixed(4) + ',' + c[1].toFixed(4) + ',' + c[2].toFixed(4);
    if (!matCache.has(key)) {
      matCache.set(key, new THREE.MeshStandardMaterial({
        color: new THREE.Color(c[0], c[1], c[2]), roughness: 0.75, metalness: 0.15, vertexColors: true,
      }));
    }
    return matCache.get(key);
  }
  function instMat(inst, s) {
    if (inst.mats && inst.mats.length) {
      const pid = inst.mats[s % inst.mats.length];
      // Round 21: if the material pid is absent from the extracted table, do NOT
      // assume grey - use the renderer's own vertex colors for this instance.
      if (MATS[String(pid)] || MATS[pid]) return matByPid(pid);
      return matFor(inst.colors, s);
    }
    return matFor(inst.colors, s);
  }

  // one THREE.Group per exported instance, one Mesh per submesh (per-submesh material).
  // Transform = the exact exported hierarchical matrix (column-major), so nonuniform
  // parent scales compose correctly.
  function addInstance(scene, inst) {
    const geos = geomsFor(inst.mesh);
    const grp = new THREE.Group();
    grp.name = inst.name || '';
    grp.userData.chain = inst.chain || [];
    if (inst.mat) {
      grp.matrixAutoUpdate = false;
      grp.matrix.fromArray(inst.mat);
    } else {
      grp.position.set(inst.pos[0], inst.pos[1], inst.pos[2]);
      grp.quaternion.set(inst.quat[0], inst.quat[1], inst.quat[2], inst.quat[3]);
      grp.scale.set(inst.scale[0], inst.scale[1], inst.scale[2]);
    }
    grp.matrix.decompose(grp.position, grp.quaternion, grp.scale);
    grp.userData.baseMat = grp.matrix.clone();
    grp.userData.inst = inst;
    grp.userData.baseQuat = inst.quat ? inst.quat.slice() : [0, 0, 0, 1];
    grp.userData.basePos = inst.pos ? inst.pos.slice() : [0, 0, 0];
    grp.userData.baseScale = inst.scale ? inst.scale.slice() : [1, 1, 1];
    for (let s = 0; s < geos.length; s++) {
      const mesh = new THREE.Mesh(geos[s], instMat(inst, s));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (inst.skipRaster) mesh.userData.skipRaster = true; // e.g. BG_New housing: the software rasterizer paints its own gradient backdrop
      grp.add(mesh);
    }
    scene.add(grp);
    if (chainHidden(inst)) grp.visible = false; // round 21: see HIDE_CHAINS (no colliders involved)
    return grp;
  }

  function std(color, opts = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.2, ...opts });
  }
  function cyl(rt, rb, h, mat, seg = 20) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.castShadow = true; m.receiveShadow = true;
    return m;
  }

  function gradientTexture(top, bottom) {
    if (typeof document === 'undefined') return null;
    const cv = document.createElement('canvas');
    cv.width = 4; cv.height = 256;
    const g = cv.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, top); gr.addColorStop(1, bottom);
    g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function coinTexture(symbol, base) {
    if (typeof document === 'undefined') return null;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const g = cv.getContext('2d');
    // Round 22: bright, clearly defined yellow face + rim like the original:
    // hot near-white center -> saturated yellow -> deep amber edge, a bright rim
    // ring, and a large high-contrast yellow star (dark amber outline).
    const hex = '#' + base.toString(16).padStart(6, '0');
    const gr = g.createRadialGradient(112, 108, 10, 128, 128, 126);
    gr.addColorStop(0, '#fffbe0');
    gr.addColorStop(0.38, '#ffe066');
    gr.addColorStop(0.75, hex);
    gr.addColorStop(1, '#c87f00');
    g.fillStyle = gr;
    g.beginPath(); g.arc(128, 128, 126, 0, Math.PI * 2); g.fill();
    // bright raised rim ring
    g.strokeStyle = '#fff3b0'; g.lineWidth = 10;
    g.beginPath(); g.arc(128, 128, 118, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(140,80,0,0.85)'; g.lineWidth = 5;
    g.beginPath(); g.arc(128, 128, 111, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.65)'; g.lineWidth = 3;
    g.beginPath(); g.arc(128, 128, 123, 0, Math.PI * 2); g.stroke();
    // the original's distinctive star (drawn as a real 5-point star, not a font glyph)
    const star = (cx, cy, r) => {
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const rr = i % 2 === 0 ? r : r * 0.45;
        const a = (i * Math.PI) / 5;
        const x = cx + rr * Math.sin(a), y = cy - rr * Math.cos(a);
        i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      }
      g.closePath();
    };
    // dark amber outline for contrast, then bright yellow fill + top highlight
    g.lineJoin = 'round';
    star(128, 132, 74); g.fillStyle = 'rgba(146,84,0,0.95)'; g.fill();
    g.lineWidth = 6; g.strokeStyle = 'rgba(146,84,0,0.95)'; g.stroke();
    star(128, 128, 66); g.fillStyle = '#fffbe0'; g.fill();
    g.lineWidth = 3; g.strokeStyle = '#ffffff'; g.stroke();
    star(124, 122, 26); g.fillStyle = 'rgba(255,255,255,0.55)'; g.fill();
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  // Round 23: coin assets (geometry, materials, canvas texture) are IMMUTABLE per
  // coin type and shared by every coin mesh - coinMesh() no longer allocates per
  // coin. disposeCoinAssets() releases them on level change.
  const coinAssets = new Map(); // coinId -> { geo, mats, tex }
  function coinAssetsFor(def) {
    let a = coinAssets.get(def.id);
    if (a) return a;
    // round 20: ONE cylinder (same R and H as the physical Rapier ColliderDesc.cylinder,
    // axis Y) with a 3-material array on CylinderGeometry's groups [side, top, bottom] -
    // no two coincident cylinders, so no depth-buffer conflicts. Rim gets the rim material,
    // both faces get the golden face material with the star texture.
    // Round 22: brighter, glossier metal so faces/rims read as bright gold, not dark
    // Round 24: brighter faces/rims vs the original's luminous gold (emissive up)
    const rimMat = std(def.rim, { metalness: 0.55, roughness: 0.22, emissive: def.rim, emissiveIntensity: 0.65 });
    const faceMat = std(def.color, { metalness: 0.45, roughness: 0.22, emissive: def.color, emissiveIntensity: 0.75 });
    const tex = coinTexture(def.symbol, def.color);
    if (tex) faceMat.map = tex;
    const geo = new THREE.CylinderGeometry(W.coinR, W.coinR, W.coinH, 20);
    a = { geo, mats: [rimMat, faceMat, faceMat], tex };
    coinAssets.set(def.id, a);
    return a;
  }
  function disposeCoinAssets() {
    for (const a of coinAssets.values()) {
      a.geo.dispose();
      for (const m of a.mats) { if (m.map) m.map.dispose(); m.dispose(); }
    }
    coinAssets.clear();
  }
  function coinMesh(def) {
    const a = coinAssetsFor(def);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(a.geo, a.mats); // groups: 0 side, 1 top, 2 bottom
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return g;
  }

  function buildScene(world) {
    CURRENT_BG = world.level.bgTop || [138, 99, 240];
    matCache.clear(); // materials are tinted per level
    const scene = new THREE.Scene();
    const bgTop = world.level.bgTop || [138, 99, 240];
    const bgBottom = world.level.bgBottom || [58, 42, 101];
    const bgCss = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
    scene.background = new THREE.Color(bgCss(bgTop));
    scene.fog = new THREE.Fog(bgCss(bgBottom), 120, 400);

    // Round 21 lighting: the original has a warm-white key from the camera side,
    // cool-purple bounce from below, and soft contact shadows (PCFSoft). The
    // extracted machine materials are near-white (CubenWall 0.77 + white textures),
    // so warm light + lower roughness reads as "warm white columns" instead of flat
    // grey.
    const hemi = new THREE.HemisphereLight(0xfff8ff, 0x7a68c0, 1.5); // round 24: brighter fill so columns/tiers read ivory, not flat grey
    scene.add(hemi);
    scene.add(new THREE.AmbientLight(0xfff4ea, 0.28));
    const dir = new THREE.DirectionalLight(0xfff1dc, 2.4); // warm white key
    dir.position.set(-40, 70, -50); // from the camera side (mirrored world), like the original's key light
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.camera.left = -80; dir.shadow.camera.right = 80;
    dir.shadow.camera.top = 100; dir.shadow.camera.bottom = -80;
    dir.shadow.camera.far = 400;
    dir.shadow.bias = -0.0005;
    dir.shadow.radius = 4; // softens the PCF shadow edges (contact shadows)
    scene.add(dir);
    scene.add(dir.target);
    // gentle warm fill from the front-bottom so shadowed faces keep saturation
    const fill = new THREE.DirectionalLight(0xffe8d0, 0.5);
    fill.position.set(20, 10, 60);
    scene.add(fill);
    scene.add(fill.target);

    // background housing from extracted BG_New: when the real Background.001 mesh is
    // present (bg.meshRef) it is drawn as a normal instance below (meshData.instances);
    // only fall back to a procedural gradient plane when it is absent
    const bg = world.level.bg;
    if (bg && !bg.meshRef) {
      const tex = gradientTexture(bgCss(bgTop), bgCss(bgBottom));
      const mat = tex
        ? new THREE.MeshBasicMaterial({ map: tex })
        : new THREE.MeshBasicMaterial({ color: 0x6a4fd8 });
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(bg.meshSize[0], bg.meshSize[1]), mat);
      plane.position.set(bg.pos[0], bg.pos[1] + bg.meshSize[1] / 2 - 10, bg.pos[2] + bg.meshSize[2] / 2);
      plane.rotation.y = Math.PI;
      plane.userData.skipRaster = true; // software rasterizer paints its own gradient backdrop
      scene.add(plane);
    }

    // real exported geometry: static instances + animated dozer plates
    const md = world.level.meshData;
    const instanceGroups = [];
    const dozerAnims = [];
    if (md) {
      for (const inst of md.instances) instanceGroups.push(addInstance(scene, inst));
      for (const d of md.dozers) {
        const grp = addInstance(scene, d);
        dozerAnims.push({ grp, tierName: d.tier, origin: d.origin || null });
      }
      // attach visual groups to their machine by actual hierarchy (ancestor chain contains the machine GO)
      for (const m of world.machines) {
        m.vizGroups = instanceGroups.filter((g) => (g.userData.chain || []).includes(m.go));
        for (const g of m.vizGroups) {
          // per-group clones so animations never mutate shared materials/textures
          for (const ch of g.children) {
            ch.material = ch.material.clone();
            if (ch.material.map) ch.material.map = ch.material.map.clone();
            ch.userData.baseEmissive = ch.material.emissive ? ch.material.emissive.clone() : null;
            ch.userData.baseEmissiveIntensity = ch.material.emissiveIntensity != null ? ch.material.emissiveIntensity : 1;
          }
        }
      }
    }

    // spinning kinematic platforms (kinematic RB + RotateObject + collider, e.g. the
    // Level 12 dispenser turntable): rotate the instance about its own local spin axis,
    // right-multiplied onto the exported (mirrored) world matrix - exactly the physics
    const spinnerAnims = [];
    for (const sp of world.level.spinners || []) {
      const grp = instanceGroups.find((g) => g.userData.inst && g.userData.inst.name === sp.go);
      if (grp) spinnerAnims.push({ grp, name: sp.go, axis: new THREE.Vector3(sp.axisSpin[0], sp.axisSpin[1], sp.axisSpin[2]), omega: (sp.degPerSec * Math.PI) / 180 });
    }

    const coinGroup = new THREE.Group();
    scene.add(coinGroup);

    // ---- machine effects (purely visual; no collision geometry touched) ----
    // Portal luminous interior. ROUND 22 FIX: the ring instances carry a scaled
    // world matrix (Unity units x10), so a child disc inherited that scale and
    // rendered as an enormous white plane. The glow now lives in SCENE space
    // (identity scale), positioned/oriented/sized from each ring mesh's own WORLD
    // AABB - i.e. the actual portal opening, never the interaction volume box.
    const portalFx = [];
    const seenPortal = new Set();
    for (const inst of (md ? md.instances : [])) {
      if (!/Portal/.test(inst.name || '')) continue;
      const ch = inst.chain || [];
      if (!ch.some((c) => /Portal/.test(c))) continue;
      const key = ch.join('/') + '|' + inst.name;
      if (seenPortal.has(key)) continue;
      seenPortal.add(key);
      const a = inst.aabb;
      if (!a) continue;
      const size = [a.max[0] - a.min[0], a.max[1] - a.min[1], a.max[2] - a.min[2]];
      const center = [(a.min[0] + a.max[0]) / 2, (a.min[1] + a.max[1]) / 2, (a.min[2] + a.max[2]) / 2];
      const thin = size.indexOf(Math.min(...size)); // ring plane normal axis
      const face = size.filter((_, i) => i !== thin); // the two in-plane axes
      const r = Math.max(0.25, Math.min(face[0], face[1]) * 0.5 * 0.8); // opening, excl. ring thickness
      const mk = (rr, col, op) => {
        const m = new THREE.Mesh(
          new THREE.CircleGeometry(rr, 28),
          new THREE.MeshBasicMaterial({
            color: col, transparent: true, opacity: op,
            blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
          })
        );
        m.position.set(center[0], center[1], center[2]);
        if (thin === 2) m.rotation.y = Math.PI;        // ring faces local -Z (exit axis)
        else if (thin === 0) m.rotation.y = Math.PI / 2; // yaw 90 portals
        else m.rotation.x = Math.PI / 2;
        m.userData.isPortalGlow = true;
        scene.add(m);
        return m;
      };
      // round 23: distinguish entrance vs exit like the original (Stage 14: fiery
      // orange entrance "In Portal", blue exit "Out Portal")
      const isEntrance = ch.some((c) => c === 'In Portal');
      const glowCol = isEntrance ? 0xff8c2e : 0x5fc8ff;
      const coreCol = isEntrance ? 0xffd9a0 : 0xffffff;
      const glow = mk(r, glowCol, 0.8);
      const core = mk(r * 0.55, coreCol, 0.9);
      portalFx.push({ glow, core, baseR: r, center, thin, entrance: isEntrance, phase: center[0] * 1.7 + center[2] * 2.3 });
    }
    // Round 22: the dispenser's spawn gate rods render as white vertical "rails"
    // beside the blue launcher box; the original conceals them inside the dispenser
    // housing (store shots show only the blue box + the tray below it). Hide ONLY
    // the rod meshes of the gate sitting at the spawn point - their colliders live
    // in the physics walls list and are untouched. Mid-machine gates stay visible.
    const sp = world.level.spawn && world.level.spawn.point;
    if (sp) {
      const nearGateGos = new Set(
        (world.level.machines || [])
          .filter((m) => /Gate/.test(m.type) && m.pos && Math.hypot(m.pos[0] - sp[0], m.pos[1] - sp[1], m.pos[2] - sp[2]) < 4.5)
          .map((m) => m.go)
      );
      if (nearGateGos.size) {
        for (const g of instanceGroups) {
          const ch = g.userData.chain || [];
          // round 23: hide ALL spawn-gate part meshes (rods = the two long rails,
          // Option bars, Screen = the large tray beneath the dispenser). Only the
          // rods carry colliders (MeshCollider walls, untouched); Option/Screen are
          // visual-only. The original shows just the compact blue launcher box.
          if (ch.some((c) => nearGateGos.has(c)) && /(Rod|Screen|Option)/.test(g.name || '')) g.visible = false;
        }
      }
    }
    // Fan airflow: a few translucent streak planes blown along the fan's wind axis.
    const fanFx = [];
    for (const m of world.machines) {
      if (m.type !== 'Fan') continue;
      const grp = instanceGroups.find((g) => (g.userData.chain || []).includes(m.go) && /Fan|Base/.test(g.name || ''));
      const streaks = [];
      for (let k = 0; k < 4; k++) {
        const s = new THREE.Mesh(
          new THREE.PlaneGeometry(0.55, 0.1),
          new THREE.MeshBasicMaterial({
            color: 0xcfe8ff, transparent: true, opacity: 0.0,
            blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
          })
        );
        s.userData.isFanStreak = true;
        s.userData.k = k;
        scene.add(s);
        streaks.push(s);
      }
      fanFx.push({ m, grp, streaks, span: Math.max(2.5, m.box ? (m.box.max[2] - m.box.min[2]) : 3) });
    }
    // Collection FX pool: THREE.Points bursts (3D) + DOM labels handled in create()
    const fxBursts = [];
    const trails = []; // Round 25: pooled falling-coin motion trails (visual only)

    return { scene, instanceGroups, dozerAnims, spinnerAnims, coinGroup, portalFx, fanFx, fxBursts, trails };
  }

  function applyCamera(camera, level, aspect, world) {
    camera.near = 1;
    camera.far = 8000;
    camera.aspect = aspect;
    const gl = level.cameraGL;
    if (gl) {
      // handedness-converted extracted camera: mirrored LevelCameraBounds zoom marker
      // position + quaternion (euler mirrored, then 180 deg about Y for three's -z forward)
      camera.fov = gl.fov;
      camera.position.set(gl.pos[0], gl.pos[1], gl.pos[2]);
      camera.quaternion.set(gl.quat[0], gl.quat[1], gl.quat[2], gl.quat[3]);
    } else {
      const cam = level.camera;
      camera.fov = cam.fov;
      camera.position.set(cam.pos[0], cam.pos[1], cam.pos[2]);
      camera.rotation.order = 'YXZ';
      camera.rotation.set(
        (-cam.euler[0] * Math.PI) / 180,
        ((cam.euler[1] + 180) * Math.PI) / 180,
        (-cam.euler[2] * Math.PI) / 180
      );
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    if (world) fitCameraToWorld(camera, world);
  }

  // Gameplay framing = the extracted zoomIn pose (LevelCameraBounds.zoomInMarker):
  // in the original the machine fills almost the entire viewport (the collector shaft
  // at the very bottom sits behind the HUD). Keep the extracted view direction/fov and
  // the zoomIn position; slide back along the view ray ONLY as far as needed to keep the
  // machine's TOP and SIDES inside the frame (bottom may crop behind the HUD, as in the
  // original). Falls back to fitting the whole tower when no cameraGL/bounds exist.
  function fitCameraToWorld(camera, world) {
    const gl = world.level.cameraGL;
    const lv = world.level;
    let pts = null;
    if (gl && gl.bounds && gl.pos) {
      pts = [];
      const addB = (b) => { pts.push(b.min, b.max); };
      for (const t of lv.tiers || []) { if (t.visual) addB(t.visual); if (t.floor) addB(t.floor); }
      for (const m of lv.machines || []) if (m.box) addB(m.box);
      if (lv.collector && lv.collector.box) addB(lv.collector.box);
      if (lv.spawn && lv.spawn.point) pts.push(lv.spawn.point);
    } else {
      pts = [];
      for (const t of world.tiers) {
        const v = t.visual;
        if (v) { pts.push(v.min, v.max); }
        pts.push([t.minX, t.top, t.minZ], [t.maxX, t.top, t.maxZ], [t.cx, t.top + 3, t.cz]);
      }
      if (world.collector) pts.push([world.collector.minX, world.collector.minY, world.collector.minZ], [world.collector.maxX, world.collector.maxY, world.collector.maxZ]);
      if (world.spawn && world.spawn.pos) pts.push(world.spawn.pos);
      for (const m of world.machines) pts.push([m.x, m.y + 2, m.z]);
    }
    const zoomInPose = (gl && gl.bounds && gl.pos) ? new THREE.Vector3(...gl.pos) : null;
    const margin = zoomInPose ? 0.98 : 0.88;
    const target = new THREE.Vector3();
    for (const p of pts) target.add(new THREE.Vector3(...p));
    target.multiplyScalar(1 / pts.length);
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    const fits = (d, topAndSidesOnly) => {
      camera.position.copy(target).addScaledVector(fwd, -d);
      camera.updateMatrixWorld(true);
      for (const p of pts) {
        const v = new THREE.Vector3(...p).project(camera);
        if (v.z < -1 || v.z > 1) return false;
        if (Math.abs(v.x) > margin) return false;
        if (topAndSidesOnly ? v.y > margin : Math.abs(v.y) > margin) return false;
      }
      return true;
    };
    if (zoomInPose) {
      const dIn = zoomInPose.distanceTo(target);
      if (fits(dIn, true)) {
        camera.position.copy(zoomInPose); // exact extracted zoomIn pose, machine fills the viewport
        camera.updateMatrixWorld(true);
        return;
      }
      let lo = dIn, hi = Math.min(dIn * 200, 7000);
      if (!fits(hi, true)) { lo = hi; }
      else { for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (fits(mid, true)) hi = mid; else lo = mid; } lo = hi; }
      camera.position.copy(target).addScaledVector(fwd, -lo);
      camera.updateMatrixWorld(true);
      return;
    }
    let lo = camera.position.distanceTo(target) * 0.4, hi = Math.min(camera.position.distanceTo(target) * 200, 7000);
    if (fits(lo, false)) { /* close enough */ }
    else if (!fits(hi, false)) { lo = hi; }
    else { for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (fits(mid, false)) hi = mid; else lo = mid; } lo = hi; }
    camera.position.copy(target).addScaledVector(fwd, -lo);
    camera.updateMatrixWorld(true);
  }

  // shared animation update used by BOTH the runtime render loop and the tests
  function updateAnimations(world, built, dt) {
    // dozer assemblies: ONE shared world-space translation (p.pos - p.back along the sweep
    // axis) added to each part's ORIGINAL matrix, so relative Dozer/DozerWall offsets and
    // the controller origin are preserved exactly
    for (const da of built.dozerAnims) {
      const tier = world.tiers.find((t) => t.name === da.tierName);
      const p = tier && tier.pusher;
      if (!p) continue;
      // rest pose = controller origin (exported inner 'Pusher' node world pos): the
      // shared translation is measured from that origin, exactly like the physics
      const ai = p.axis === 'x' ? 0 : 2;
      const back = da.origin ? da.origin[ai] : p.back;
      const delta = p.pos - back;
      da.grp.matrix.copy(da.grp.userData.baseMat);
      const e = da.grp.matrix.elements;
      if (p.axis === 'x') e[12] += delta; else e[14] += delta;
    }
    // spinning platforms: local-axis rotation right-multiplied onto the base matrix,
    // driven by the same spinner clock the physics engine steps (world.spinners[].t)
    for (const sa of built.spinnerAnims || []) {
      const sp = (world.spinners || []).find((s) => s.go === sa.name);
      if (!sp) continue;
      const th = sa.omega * sp.t;
      sa.grp.matrix.copy(sa.grp.userData.baseMat).multiply(new THREE.Matrix4().makeRotationAxis(sa.axis, th));
    }
    // machine part animations on the real meshes (fans spin, portals pulse, ...)
    const t = world.time;
    for (const m of world.machines) {
      const gs = m.vizGroups || [];
      if (!gs.length) continue;
      const p = m.params;
      const dir = yawDirLocal(m.yaw);
      for (const g of gs) {
        const nm = g.name || '';
        if ((m.type === 'Fan') && nm.startsWith('Fan')) {
          const a = (p.speed || 10) * dt * 0.5 + (g.userData.spin || 0);
          g.userData.spin = a;
          g.matrix.copy(g.userData.baseMat).multiply(new THREE.Matrix4().makeRotationZ(a)); // local blade axis
        } else if (m.type === 'Portal' && /Portal/.test(nm)) {
          const s = 1 + 0.07 * Math.sin(t * 3 + g.userData.basePos[0]);
          g.matrix.copy(g.userData.baseMat).multiply(new THREE.Matrix4().makeScale(s, s, s));
        } else if ((m.type === 'Magnet' || m.type === 'MovingMagnet') && /Magnet/.test(nm)) {
          if (g.userData.magOff == null) g.userData.magOff = [g.userData.basePos[0] - m.x, g.userData.basePos[2] - m.z];
          const mx = m.type === 'MovingMagnet' ? (m.magX != null ? m.magX : m.x) : m.x;
          const mz = m.type === 'MovingMagnet' ? (m.magZ != null ? m.magZ : m.z) : m.z;
          const dx = mx + g.userData.magOff[0] - g.userData.basePos[0];
          const dz = mz + g.userData.magOff[1] - g.userData.basePos[2];
          g.matrix.copy(new THREE.Matrix4().makeTranslation(dx, 0, dz)).multiply(g.userData.baseMat);
        } else if (m.type === 'TeslaCoil' && /Tesla/.test(nm)) {
          for (const ch of g.children) {
            if (!ch.userData.baseEmissive) continue;
            if (m.firing) {
              ch.material.emissive.setRGB(0.7, 0.4, 1.0);
              ch.material.emissiveIntensity = 2.5;
            } else {
              ch.material.emissive.copy(ch.userData.baseEmissive);
              ch.material.emissiveIntensity = ch.userData.baseEmissiveIntensity;
            }
          }
        } else if ((m.type === 'MovingPlatform' || m.type === 'MovingMagnet') && m.moverOff != null && /MovingPlate|Slider|Magnet|Platform|Junkyard/.test(nm)) {
          // Round 26: path movers render at their current path point (world offset)
          g.matrix.copy(new THREE.Matrix4().makeTranslation(m.moverOff[0], 0, m.moverOff[1])).multiply(g.userData.baseMat);
        } else if (m.type === 'MovingPlatform' && /MovingPlate|Slider/.test(nm) && m.platOff != null) {
          g.matrix.copy(new THREE.Matrix4().makeTranslation(dir[0] * m.platOff, 0, dir[1] * m.platOff)).multiply(g.userData.baseMat);
        } else if (m.type === 'ConveyorBelt' && /Coveyor/.test(nm)) {
          for (const ch of g.children) {
            const map = ch.material && ch.material.map; // this group's own cloned texture
            if (map) map.offset.y -= (p.speed || 2) * dt * 0.06;
          }
        }
      }
    }

    // round 21 effects: portal glow pulse + fan airflow streaks (visual only)
    for (const pf of built.portalFx || []) {
      const s = 1 + 0.06 * Math.sin(t * 3 + pf.phase);
      pf.glow.scale.set(s, s, s);
      pf.glow.material.opacity = 0.6 + 0.3 * (0.5 + 0.5 * Math.sin(t * 4 + pf.phase));
      pf.core.material.opacity = 0.7 + 0.3 * (0.5 + 0.5 * Math.sin(t * 6 + pf.phase * 2));
    }
    for (const ff of built.fanFx || []) {
      const m = ff.m;
      const fd = yawDirLocal(m.yaw);
      const sp = (m.params && m.params.speed) || 10;
      for (const s of ff.streaks) {
        const d = ((t * sp * 0.35 + s.userData.k * 0.9) % ff.span);
        const fade = 1 - d / ff.span;
        s.position.set(m.x + fd[0] * d, m.y + 0.15 + (s.userData.k % 2) * 0.25, m.z + fd[1] * d);
        s.material.opacity = 0.34 * fade;
        s.rotation.y = Math.atan2(fd[0], fd[1]); // long axis along the wind
      }
    }
    // collection particle bursts
    for (let i = (built.fxBursts || []).length - 1; i >= 0; i--) {
      const b = built.fxBursts[i];
      b.life -= dt;
      if (b.life <= 0) {
        built.scene.remove(b.points);
        b.points.geometry.dispose();
        built.fxBursts.splice(i, 1);
        continue;
      }
      const pos = b.points.geometry.attributes.position;
      for (let k = 0; k < b.vel.length; k++) {
        b.vel[k][1] -= 9.8 * 1.5 * dt;
        pos.array[k * 3] += b.vel[k][0] * dt;
        pos.array[k * 3 + 1] += b.vel[k][1] * dt;
        pos.array[k * 3 + 2] += b.vel[k][2] * dt;
      }
      pos.needsUpdate = true;
      b.points.material.opacity = Math.min(1, b.life / 0.35);
    }
  }

  function create(canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x241a4d, 1); // scene.background covers the frame
    const camera = new THREE.PerspectiveCamera(20, 1, 3, 2000);
    let built = null, world = null, level = null;
    let coinMeshes = new Map();

    function resize() {
      const w = canvas.clientWidth || canvas.width;
      const h = canvas.clientHeight || canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setSize(w, h, false);
      renderer.setPixelRatio(dpr);
      if (level) applyCamera(camera, level, w / h, world);
    }

    function setLevel(lv, wrld) {
      level = lv; world = wrld;
      disposeCoinAssets(); // round 23: release the previous level's shared coin assets
      built = buildScene(world);
      coinMeshes = new Map();
      applyCamera(camera, level, (canvas.clientWidth || 1) / (canvas.clientHeight || 1), world);
    }

    // Round 21: collection FX - a gold "+N" DOM label at the projected collector
    // position plus a small 3D particle burst. Purely visual (no physics).
    const fxLayer = (typeof document !== 'undefined') ? document.getElementById('fx') : null;
    function spawnCollectFx(coin, value) {
      if (!built || !world) return;
      const v = new THREE.Vector3(coin.x, coin.y + 0.4, coin.z).project(camera);
      if (fxLayer && v.z < 1) {
        const el = document.createElement('div');
        el.className = 'fx-label';
        el.textContent = '+' + Math.round(value);
        const w = canvas.clientWidth || 1080, h = canvas.clientHeight || 1920;
        el.style.left = ((v.x * 0.5 + 0.5) * w) + 'px';
        el.style.top = ((-v.y * 0.5 + 0.5) * h) + 'px';
        fxLayer.appendChild(el);
        setTimeout(() => el.remove(), 1100);
      }
      // Round 22: restrained glowing particles (fewer, larger, shorter-lived)
      const n = 8;
      const pos = new Float32Array(n * 3);
      const vel = [];
      for (let k = 0; k < n; k++) {
        pos[k * 3] = coin.x; pos[k * 3 + 1] = coin.y + 0.3; pos[k * 3 + 2] = coin.z;
        const a = Math.random() * Math.PI * 2, r = 1.2 + Math.random() * 1.6;
        vel.push([Math.cos(a) * r, 2.5 + Math.random() * 2.5, Math.sin(a) * r]);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const pts = new THREE.Points(g, new THREE.PointsMaterial({
        color: 0xc8ff70, size: 0.3, transparent: true, opacity: 1, depthWrite: false,
        blending: THREE.AdditiveBlending,
      }));
      built.scene.add(pts);
      built.fxBursts.push({ points: pts, vel, life: 0.5 });
    }

    function render(dt) {
      if (!built || !world) return;
      updateAnimations(world, built, dt);
      const seen = new Set();
      for (const c of world.coins) {
        seen.add(c.id);
        let mesh = coinMeshes.get(c.id);
        if (!mesh) {
          const def = CONFIG.coins.find((k) => k.id === c.type) || CONFIG.coins[0];
          mesh = coinMesh(def);
          coinMeshes.set(c.id, mesh);
          built.coinGroup.add(mesh);
        }
        mesh.position.set(c.x, c.y, c.z);
        // physical orientation from the physics body quaternion; the rendered cylinder
        // is exactly the physical collider (same R/H), no multiplier-dependent scaling
        if (c.q) mesh.quaternion.set(c.q[0], c.q[1], c.q[2], c.q[3]);
        else { mesh.rotation.x = c.rx; mesh.rotation.z = c.rz; }
        mesh.scale.set(1, 1, 1);
      }
      for (const [id, mesh] of coinMeshes) {
        if (!seen.has(id)) { built.coinGroup.remove(mesh); coinMeshes.delete(id); }
      }
      updateTrails(dt);
      renderer.render(built.scene, camera);
    }

    // Round 25: falling-coin trails - a short fading streak behind fast-falling
    // coins (the original shows motion streaks on dropped coins). Pooled lines,
    // capped, purely visual; no physics effect.
    const TRAIL_MAX = 28, TRAIL_LEN = 0.16;
    function updateTrails(dt) {
      if (!built || !world) return;
      const pool = built.trails;
      const active = new Set();
      for (const c of world.coins) {
        const vy = c.body.velocity.y;
        if (c.falling && vy < -7) {
          let tr = pool.find((t) => t.coinId === c.id);
          if (!tr) {
            if (pool.length >= TRAIL_MAX) continue;
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
            const line = new THREE.Line(g, new THREE.LineBasicMaterial({
              color: 0xffe9a0, transparent: true, opacity: 0.55,
              blending: THREE.AdditiveBlending, depthWrite: false,
            }));
            built.scene.add(line);
            tr = { line, coinId: c.id, life: 0.35 };
            pool.push(tr);
          }
          active.add(tr);
          const p = tr.line.geometry.attributes.position;
          p.setXYZ(0, c.x, c.y, c.z);
          p.setXYZ(1, c.x - c.body.velocity.x * TRAIL_LEN, c.y - vy * TRAIL_LEN, c.z - c.body.velocity.z * TRAIL_LEN);
          p.needsUpdate = true;
          tr.life = 0.35;
        }
      }
      for (let i = pool.length - 1; i >= 0; i--) {
        const tr = pool[i];
        if (!active.has(tr)) {
          tr.life -= dt;
          if (tr.life <= 0) {
            built.scene.remove(tr.line);
            tr.line.geometry.dispose(); tr.line.material.dispose();
            pool.splice(i, 1);
          } else tr.line.material.opacity = 0.55 * (tr.life / 0.35);
        }
      }
    }

    return { render, resize, setLevel, coinMesh, applyCamera, spawnCollectFx, whenTexturesReady: () => Promise.all(pendingTex), info: () => renderer.info.memory, get camera() { return camera; }, get built() { return built; }, get world() { return world; } };
  }

  return { buildScene, create, coinMesh, applyCamera, fitCameraToWorld, updateAnimations, disposeCoinAssets, coinAssets, HIDE_CHAINS };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { makeRenderer };
