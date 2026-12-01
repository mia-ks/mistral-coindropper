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
view.setLevel(LEVELS[game.state.levelIndex], game.world);
// debug/screenshot hook: ?level=N&t=SECONDS&dropEvery=TICKS fast-forwards the sim
window.__game = game;
window.__view = view;
window.__engine = engine; // debug/screenshot hook: lets tests read Rapier contact manifolds in-page
window.__demo = {
  setLevel(n) { game.loadLevel(n - 1); selectedMachine = null; view.setLevel(LEVELS[game.state.levelIndex], game.world); refreshHud(); refreshUpgrades(); },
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
window.addEventListener('resize', () => view.resize());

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

// ---- machine selection: tapping a machine shows its contextual upgrade control ----
let selectedMachine = null;
const raycaster = new THREE.Raycaster();
canvas.addEventListener('pointerdown', (ev) => {
  const m = pickMachine(ev);
  if (m) { selectedMachine = m; refreshUpgrades(); refreshHud(); return; }
  selectedMachine = null; refreshUpgrades();
  const c = game.drop();
  if (c && window.playCoin) window.playCoin();
});
function pickMachine(ev) {
  const world = game.world;
  if (!world || !view.built) return null;
  window.__lastPick = null;
  const rect = canvas.getBoundingClientRect();
  const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
  raycaster.setFromCamera(new THREE.Vector2(nx, ny), view.camera);
  // test all visible static instances + dozer plates, then map the hit back to a
  // machine through the instance's ancestor chain (round 22: machine viz groups
  // alone can be missed when the ray passes through a part's hole)
  const groups = view.built.instanceGroups.filter((g) => g.visible !== false);
  for (const g of view.built.dozerAnims.map((d) => d.grp)) if (g.visible !== false) groups.push(g);
  const hits = raycaster.intersectObjects(groups, true);
  for (const h of hits) {
    let o = h.object;
    while (o && !o.userData.inst) o = o.parent;
    if (o) {
      const chain = o.userData.chain || [];
      const m = world.machines.find((mm) => chain.includes(mm.go));
      if (m) return m;
    }
    // fallback: machine whose interaction box contains the hit point (covers
    // machine base walls whose chain doesn't include the machine GO name)
    const p = h.point;
    const m = world.machines.find((mm) => mm.box &&
      p.x >= mm.box.min[0] - 0.5 && p.x <= mm.box.max[0] + 0.5 &&
      p.y >= mm.box.min[1] - 0.5 && p.y <= mm.box.max[1] + 0.5 &&
      p.z >= mm.box.min[2] - 0.5 && p.z <= mm.box.max[2] + 0.5);
    if (m) return m;
  }
  return null;
}
window.__pickMachine = pickMachine; // debug hook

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

function refreshUpgrades() {
  const s = game.state;
  // Round 22: global controls are wired FIRST, independent of machine selection
  // (previously the early return left the Coins/s button dead until a machine was
  // tapped).
  const rb = document.getElementById('rate-btn');
  const vcost = 3 + (s.globalUpgrades.value || 0) * 2;
  rb.disabled = s.gems < vcost;
  rb.onclick = () => { if (game.upgradeGlobal('value')) { audio.buy(); refreshUpgrades(); refreshHud(); } };
  // contextual machine upgrade indicator (positioned next to the machine, see
  // updateMachineIndicator)
  const wrap = document.getElementById('machine-upg');
  const btn = document.getElementById('machine-upg-btn');
  const badge = document.getElementById('machine-upg-badge');
  if (!selectedMachine || !game.world) { wrap.classList.add('hidden'); return; }
  const m = selectedMachine;
  const label = (CONFIG.machineTypes[m.type] || {}).label || m.type;
  const lvl = s.upgrades[m.id] || 0;
  const cost = Math.ceil(CONFIG.machineCostBase * Math.pow(CONFIG.machineCostMult, lvl));
  document.getElementById('machine-upg-label').textContent = label;
  document.getElementById('machine-upg-cost').textContent = '$' + fmt(cost);
  badge.textContent = lvl;
  btn.disabled = lvl >= CONFIG.machineMaxLevel || s.gems < cost;
  btn.onclick = () => { if (game.upgradeMachine(m.id)) { audio.buy(); refreshUpgrades(); refreshHud(); updateMachineIndicator(); } };
  wrap.classList.remove('hidden');
  updateMachineIndicator();
}

// Round 22: project the selected machine's world-space anchor (top center of its
// interaction box + 1.2) into screen coordinates and place the upgrade indicator
// alongside the machine, as in the original. Re-run every frame so it tracks the
// camera.
function updateMachineIndicator() {
  const wrap = document.getElementById('machine-upg');
  if (!selectedMachine || !game.world || !view.built || !view.camera) return;
  const m = selectedMachine;
  const b = m.box || { min: [m.x - 1, m.y - 1, m.z - 1], max: [m.x + 1, m.y + 2, m.z + 1] };
  const p = new THREE.Vector3((b.min[0] + b.max[0]) / 2, b.max[1] + 1.2, (b.min[2] + b.max[2]) / 2).project(view.camera);
  if (p.z > 1 || Math.abs(p.x) > 1.2 || p.y > 1.1) { wrap.classList.add('hidden'); return; }
  const w = canvas.clientWidth || 1080, h = canvas.clientHeight || 1920;
  wrap.classList.remove('hidden');
  wrap.style.left = Math.min(w - 150, Math.max(150, (p.x * 0.5 + 0.5) * w)) + 'px';
  wrap.style.top = Math.max(120, (-p.y * 0.5 + 0.5) * h - 40) + 'px';
}

let last = performance.now();
let hudTimer = 0, saveTimer = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!FREEZE) game.tick(dt);
  if (view.world !== game.world) view.setLevel(LEVELS[game.state.levelIndex], game.world);
  view.render(dt);
  updateMachineIndicator(); // track camera movement
  hudTimer += dt;
  if (hudTimer > 0.15) { hudTimer = 0; refreshHud(); refreshUpgrades(); }
  saveTimer += dt;
  if (saveTimer > 5) { saveTimer = 0; game.save(); }
  requestAnimationFrame(frame);
}
window.addEventListener('beforeunload', () => game.save());
refreshHud();
refreshUpgrades();
requestAnimationFrame(frame);
