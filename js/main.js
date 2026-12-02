import * as THREE from 'three';

// CONFIG / LEVELS are global lexical bindings from the classic scripts above
/* global CONFIG, LEVELS, makeEngine, makeGame, makeRenderer, makeAudio */
const engine = await makeEngine(CONFIG); // Rapier WASM init happens inside
const game = makeGame(CONFIG, LEVELS, engine);
const renderer = makeRenderer(CONFIG, LEVELS, THREE);

const canvas = document.getElementById('gl');
const view = renderer.create(canvas);
const audio = makeAudio(); // round 22: wire sound (settings toggle controls it)
window.playCoin = () => audio.drop();

const hadSave = game.load();
const q = new URLSearchParams(location.search);
const FREEZE = !!q.get('freeze'); // frozen static scene: no sim, no coins, no animation (geometry verification)
if (q.get('level')) { game.loadLevel(Math.max(1, Math.min(LEVELS.length, parseInt(q.get('level')) || 1)) - 1); }
// Round 24 fresh-load fix: with no save, game.load() leaves world null - create it
// (previously a bare index.html load crashed in view.setLevel on world.level)
if (!game.world) game.loadLevel(game.state.levelIndex);
view.setLevel(LEVELS[game.state.levelIndex], game.world);
// debug/screenshot hook: ?level=N&t=SECONDS&dropEvery=TICKS fast-forwards the sim
window.__game = game;
window.__view = view;
window.__engine = engine; // debug/screenshot hook: lets tests read Rapier contact manifolds in-page
window.__demo = {
  setLevel(n) { game.loadLevel(n - 1); view.setLevel(LEVELS[game.state.levelIndex], game.world); captureCamBase(); refreshHud(); refreshUpgrades(); },
  simulate(seconds, dropEvery) {
    game.state.freezeLevel = true; // capture the requested level: never auto-advance mid-sim
    game.state.progress = 0;
    game.state.completed = false;
    game.state.charges = 999;
    const n = Math.round(seconds * 60);
    for (let i = 0; i < n; i++) { if (i % (dropEvery || 20) === 0) game.drop(); game.tick(1 / 60); }
    view.render(0);
    refreshHud(); refreshUpgrades();
  },
};
view.resize();
window.addEventListener('resize', () => { view.resize(); if (camBase) captureCamBase(); });

// round 21/22: collection FX (green monetary label + restrained particle burst) - visual only
game.setFxSink((coin, value) => { if (view.spawnCollectFx) view.spawnCollectFx(coin, value); audio.collect(); });

// ---- settings (gear button): sound toggle + reset progress. No ads, no purchases. ----
(function wireSettings() {
  const gear = document.getElementById('gear-btn');
  const panel = document.getElementById('settings');
  const snd = document.getElementById('snd-btn');
  const reset = document.getElementById('reset-btn');
  const syncSnd = () => { snd.textContent = 'Sound: ' + (audio.isMuted() ? 'off' : 'on'); };
  gear.addEventListener('click', () => { panel.classList.toggle('hidden'); syncSnd(); });
  snd.addEventListener('click', () => { audio.setMuted(!audio.isMuted()); syncSnd(); });
  reset.addEventListener('click', () => {
    try { localStorage.removeItem('coindozer-clean-save-v3'); } catch (e) { /* ignore */ }
    location.reload();
  });
  syncSnd();
})();

// ---- Round 23: camera interaction (original supports pan + zoom gestures).
// The DEFAULT camera stays the extracted zoomIn pose (camBase); gestures apply a
// transient offset (panOffset / zoomK) on top, applied every frame before render.
// Single-finger drag = vertical pan; two-finger pinch / wheel = zoom; a tap
// (no movement) dispenses a coin. Double-click resets the view. ----
let camBase = null; // { pos, quat, dist, pivot }
let panOffset = new THREE.Vector3();
let zoomK = 1;
const pointers = new Map();
let pinchDist = 0;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function captureCamBase() {
  if (!view.camera) return;
  const lv = LEVELS[game.state.levelIndex];
  const c = new THREE.Vector3();
  let n = 0;
  for (const t of lv.tiers || []) {
    if (t.visual) { c.add(new THREE.Vector3((t.visual.min[0] + t.visual.max[0]) / 2, (t.visual.min[1] + t.visual.max[1]) / 2, (t.visual.min[2] + t.visual.max[2]) / 2)); n++; }
  }
  if (lv.spawn && lv.spawn.point) { c.add(new THREE.Vector3(...lv.spawn.point)); n++; }
  if (!n) c.set(0, 10, 0); else c.multiplyScalar(1 / n);
  camBase = {
    pos: view.camera.position.clone(),
    quat: view.camera.quaternion.clone(),
    pivot: c,
    dist: view.camera.position.distanceTo(c),
  };
}

function applyCameraGestures() {
  if (!camBase || !view.camera) return;
  const cam = view.camera;
  cam.quaternion.copy(camBase.quat);
  const rel = camBase.pos.clone().sub(camBase.pivot).multiplyScalar(zoomK);
  cam.position.copy(camBase.pivot).add(rel).add(panOffset);
}

canvas.addEventListener('pointerdown', (ev) => {
  try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* synthetic pointers in tests */ }
  pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, moved: 0, gesture: false });
  if (pointers.size === 2) {
    // Round 24 gesture classification: once a pointer participates in a pinch it must
    // never generate a coin drop later, even if that finger stayed stationary.
    for (const p of pointers.values()) p.gesture = true;
    const p = [...pointers.values()];
    pinchDist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  }
});
canvas.addEventListener('pointermove', (ev) => {
  const p = pointers.get(ev.pointerId);
  if (!p) return;
  const dx = ev.clientX - p.x, dy = ev.clientY - p.y;
  p.moved += Math.abs(dx) + Math.abs(dy);
  if (pointers.size === 1) {
    // vertical panning (screen-vertical ~= world +Y for this camera)
    panOffset.y = clamp(panOffset.y - dy * 0.045, -25, 25);
  } else if (pointers.size === 2) {
    p.x = ev.clientX; p.y = ev.clientY;
    const q2 = [...pointers.values()];
    const d = Math.hypot(q2[0].x - q2[1].x, q2[0].y - q2[1].y);
    if (pinchDist > 0 && d > 0) zoomK = clamp(zoomK * (pinchDist / d), 0.35, 2.2);
    pinchDist = d;
    return;
  }
  p.x = ev.clientX; p.y = ev.clientY;
});
canvas.addEventListener('pointerup', (ev) => {
  const p = pointers.get(ev.pointerId);
  pointers.delete(ev.pointerId);
  if (pointers.size < 2) pinchDist = 0;
  // drop only for a pure tap: never participated in a gesture, barely moved, and it
  // was the last active pointer
  if (p && !p.gesture && p.moved < 8 && pointers.size === 0) {
    const c = game.drop(); // tap (not a gesture) dispenses a coin
    if (c && window.playCoin) window.playCoin();
  }
});
canvas.addEventListener('pointercancel', (ev) => { pointers.delete(ev.pointerId); if (pointers.size < 2) pinchDist = 0; });
canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); zoomK = clamp(zoomK * (ev.deltaY > 0 ? 1.12 : 0.89), 0.35, 2.2); }, { passive: false });
canvas.addEventListener('dblclick', () => { panOffset.set(0, 0, 0); zoomK = 1; });

// ---- Round 23: persistent contextual upgrade indicators, one per machine, anchored
// next to the machine (world anchor projected to screen every frame). Costs are
// dollars (cash) like the extracted InteractorUpgradeButtonView. ----
function fmt(n) { return Math.floor(n).toLocaleString('en-US'); }

function refreshHud() {
  const s = game.state;
  document.getElementById('hud-cash').textContent = fmt(s.cash);
  document.getElementById('hud-gems').textContent = fmt(s.gems);
  document.getElementById('hud-bank').textContent = fmt(s.bank);
  const lv = LEVELS[s.levelIndex];
  document.getElementById('level-label').textContent = 'Stage ' + (s.levelIndex + 1);
  const pct = Math.min(100, (100 * s.progress) / lv.goal);
  document.getElementById('progress-fill').style.width = pct + '%';
  document.getElementById('progress-text').textContent = fmt(Math.min(s.progress, lv.goal)) + ' / ' + fmt(lv.goal);
  const cap = lv.spawn.maxCharges + s.globalUpgrades.capacity * 5;
  const box = document.getElementById('charges');
  box.innerHTML = '';
  for (let i = 0; i < cap; i++) {
    const d = document.createElement('div');
    d.className = 'pip' + (i < s.charges ? '' : ' empty');
    box.appendChild(d);
  }
  document.getElementById('bb-rate').textContent = '$' + fmt(s.incomeRate);
  document.getElementById('rate-badge').textContent = s.globalUpgrades.value || 0;
  const combo = document.getElementById('combo');
  if (s.combo >= 2) { combo.textContent = 'x' + s.combo + ' COMBO'; combo.classList.add('show'); }
  else combo.classList.remove('show');
}

// Round 24/25: upgrade buttons are created ONCE per upgradable target (machines AND
// pushers - the original's registry includes PusherInteraction) and updated in place —
// the 150 ms HUD tick must never destroy/recreate them (mobile tap reliability).
// Keyed per stage via game.upgradeKey so labels match behaviour.
const upgButtons = new Map(); // entryKey (String) -> button element
let upgEntries = []; // [{ key, label, id, kind, x, y, z, box }]
function collectUpgEntries() {
  const out = [];
  if (!game.world) return out;
  for (const m of game.world.machines) {
    // Round 26: only registry-upgradable machine types get a button (APK: no
    // controllers on gates / dollar gates / spikes / lasers)
    if (CONFIG.upgradableTypes && !CONFIG.upgradableTypes[m.type]) continue;
    out.push({
      key: String(m.id), id: m.id, kind: 'm', label: (CONFIG.machineTypes[m.type] || {}).label || m.type,
      x: m.x, y: m.y, z: m.z, box: m.box,
    });
  }
  // Round 25: pusher (tier dozer) upgrade entries - anchored at the pusher plate
  game.world.tiers.forEach((t, i) => {
    if (!t.pusher) return;
    const p = t.pusher;
    out.push({
      key: 'p' + i, id: 'p' + i, kind: 'p', tierIdx: i, label: 'Pusher',
      x: p.pcx, y: p.y, z: p.pcz,
      box: { min: [p.boxRest.minX, p.boxRest.minY, p.boxRest.minZ], max: [p.boxRest.maxX, p.boxRest.maxY, p.boxRest.maxZ] },
    });
  });
  return out;
}
function refreshUpgrades() {
  const s = game.state;
  // global Coins/s button is wired FIRST, independent of machines (round-22 fix)
  const rb = document.getElementById('rate-btn');
  const vcost = 3 + (s.globalUpgrades.value || 0) * 2;
  rb.disabled = s.gems < vcost;
  rb.onclick = () => { if (game.upgradeGlobal('value')) { audio.buy(); refreshUpgrades(); refreshHud(); } };
  // persistent per-target upgrade buttons (dollar cost, deducts cash)
  const box = document.getElementById('machine-upgs');
  if (!game.world) {
    if (upgButtons.size) { box.innerHTML = ''; upgButtons.clear(); box.dataset.keys = ''; upgEntries = []; }
    return;
  }
  upgEntries = collectUpgEntries();
  const keySet = upgEntries.map((e) => e.key + ':' + e.label).join(',');
  if (box.dataset.keys !== keySet) {
    // target set changed (stage switch): rebuild once, then reuse
    box.dataset.keys = keySet;
    box.innerHTML = '';
    upgButtons.clear();
    for (const e of upgEntries) {
      const b = document.createElement('button');
      b.className = 'upg-ind';
      b.dataset.mid = e.key;
      const name = document.createElement('span');
      name.className = 'upg-name';
      name.textContent = e.label;
      const cost = document.createElement('span');
      cost.className = 'cost';
      const badge = document.createElement('span');
      badge.className = 'upg-badge';
      b.appendChild(name); b.appendChild(cost); b.appendChild(badge);
      b._costEl = cost; b._badgeEl = badge;
      b.onclick = () => {
        const ok = e.kind === 'p' ? game.upgradePusher(e.tierIdx) : game.upgradeMachine(e.id);
        if (ok) { audio.buy(); refreshUpgrades(); refreshHud(); }
      };
      box.appendChild(b);
      upgButtons.set(e.key, b);
    }
  }
  for (const e of upgEntries) {
    const b = upgButtons.get(e.key);
    if (!b) continue;
    const lvl = s.upgrades[game.upgradeKey(e.id)] || 0;
    const cost = Math.ceil(CONFIG.machineCostBase * Math.pow(CONFIG.machineCostMult, lvl));
    b._costEl.textContent = '$' + fmt(cost); // in-place update, no innerHTML churn
    b._badgeEl.textContent = lvl;
    b.disabled = lvl >= CONFIG.machineMaxLevel || s.cash < cost;
  }
  updateMachineIndicators();
}

function updateMachineIndicators() {
  if (!game.world || !view.built || !view.camera) return;
  const w = canvas.clientWidth || 1080, h = canvas.clientHeight || 1920;
  for (const e of upgEntries) {
    const el = upgButtons.get(e.key);
    if (!el) continue;
    const b = e.box || { min: [e.x - 1, e.y - 1, e.z - 1], max: [e.x + 1, e.y + 2, e.z + 1] };
    const p = new THREE.Vector3((b.min[0] + b.max[0]) / 2, b.max[1] + 1.0, (b.min[2] + b.max[2]) / 2).project(view.camera);
    if (p.z > 1 || Math.abs(p.x) > 1.15 || p.y > 1.05 || p.y < -1.15) { el.style.display = 'none'; continue; }
    el.style.display = 'flex';
    el.style.left = Math.min(w - 130, Math.max(130, (p.x * 0.5 + 0.5) * w)) + 'px';
    el.style.top = Math.max(100, (-p.y * 0.5 + 0.5) * h - 30) + 'px';
  }
}

let last = performance.now();
let hudTimer = 0, saveTimer = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!FREEZE) game.tick(dt);
  if (view.world !== game.world) { view.setLevel(LEVELS[game.state.levelIndex], game.world); captureCamBase(); }
  applyCameraGestures(); // round 23: pan/zoom gestures, default pose preserved as base
  view.render(dt);
  updateMachineIndicators(); // track camera movement
  hudTimer += dt;
  if (hudTimer > 0.15) { hudTimer = 0; refreshHud(); refreshUpgrades(); }
  saveTimer += dt;
  if (saveTimer > 5) { saveTimer = 0; game.save(); }
  requestAnimationFrame(frame);
}
captureCamBase();
window.addEventListener('beforeunload', () => game.save());
refreshHud();
refreshUpgrades();
requestAnimationFrame(frame);
