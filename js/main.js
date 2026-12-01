import * as THREE from 'three';

// CONFIG / LEVELS are global lexical bindings from the classic scripts above
/* global CONFIG, LEVELS, makeEngine, makeGame, makeRenderer */
const engine = await makeEngine(CONFIG); // Rapier WASM init happens inside
const game = makeGame(CONFIG, LEVELS, engine);
const renderer = makeRenderer(CONFIG, LEVELS, THREE);

const canvas = document.getElementById('gl');
const view = renderer.create(canvas);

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

// round 21: collection FX (monetary label + particle burst) - visual only
game.setFxSink((coin, value) => { if (view.spawnCollectFx) view.spawnCollectFx(coin, value); });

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
  const rect = canvas.getBoundingClientRect();
  const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
  raycaster.setFromCamera(new THREE.Vector2(nx, ny), view.camera);
  const groups = [];
  for (const m of world.machines) for (const g of (m.vizGroups || [])) groups.push(g);
  for (const g of view.built.dozerAnims.map((d) => d.grp)) groups.push(g);
  const hits = raycaster.intersectObjects(groups, true);
  if (!hits.length) return null;
  let o = hits[0].object;
  while (o && !o.userData.inst) o = o.parent;
  if (!o) return null;
  const chain = o.userData.chain || [];
  const m = world.machines.find((mm) => chain.includes(mm.go));
  if (m) return m;
  // dozer plate hit -> its tier is not a machine; treat as empty tap
  return null;
}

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
  // contextual machine upgrade control (bottom-center), original style
  const wrap = document.getElementById('machine-upg');
  const btn = document.getElementById('machine-upg-btn');
  const badge = document.getElementById('machine-upg-badge');
  const s = game.state;
  if (!selectedMachine || !game.world) { wrap.classList.add('hidden'); return; }
  const m = selectedMachine;
  const label = (CONFIG.machineTypes[m.type] || {}).label || m.type;
  const lvl = s.upgrades[m.id] || 0;
  const cost = Math.ceil(CONFIG.machineCostBase * Math.pow(CONFIG.machineCostMult, lvl));
  document.getElementById('machine-upg-label').textContent = label;
  document.getElementById('machine-upg-cost').textContent = '$' + fmt(cost);
  badge.textContent = lvl;
  btn.disabled = lvl >= CONFIG.machineMaxLevel || s.gems < cost;
  btn.onclick = () => { if (game.upgradeMachine(m.id)) { refreshUpgrades(); refreshHud(); } };
  wrap.classList.remove('hidden');
  // bottom-right green Coins/s pill upgrades coin value (gems)
  const rb = document.getElementById('rate-btn');
  const vcost = 3 + (s.globalUpgrades.value || 0) * 2;
  rb.disabled = s.gems < vcost;
  rb.onclick = () => { if (game.upgradeGlobal('value')) { refreshUpgrades(); refreshHud(); } };
}

let last = performance.now();
let hudTimer = 0, saveTimer = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!FREEZE) game.tick(dt);
  if (view.world !== game.world) view.setLevel(LEVELS[game.state.levelIndex], game.world);
  view.render(dt);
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
