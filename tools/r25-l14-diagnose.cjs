// Round 25: Stage 14 component diagnostics (committed, reproducible).
// Investigates the three suspected softlock contributors individually, with numbers:
//   A) portal exit trajectory - teleported coins: where do they land, do they stay on Pusher (2)?
//   B) Fan<->Magnet oscillation - per-coin zone-transition counts in the fan/magnet region
//   C) dead support strip - coins resting on SimpleCube.006 (2) top (y~13.19) vs the tier floor
// Usage: node tools/r25-l14-diagnose.cjs [seconds=120] [dropEvery=20]
'use strict';
const path = require('node:path');
const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS } = require(path.join(REPO, 'js/config.js'));

const SECONDS = parseInt(process.argv[2] || '120', 10);
const DROP_EVERY = parseInt(process.argv[3] || '20', 10);
let s = 0x2f6e2b1 >>> 0;
Math.random = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x80000000; };

(async () => {
  const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
  const engine = await makeEngine(CONFIG);
  const lv = LEVELS[13];
  const world = engine.createWorld(lv);
  const sp = lv.spawn.point || lv.spawn.pos;

  const fan = world.machines.find((m) => m.type === 'Fan' && m.z < -8);
  const mag = world.machines.find((m) => m.type === 'Magnet');
  const portal = world.machines.find((m) => m.type === 'Portal');
  console.log('fan2 zone', JSON.stringify(fan.zone), 'box y', fan.box.min[1], fan.box.max[1]);
  console.log('magnet zone', JSON.stringify(mag.zone), 'pos', mag.x, mag.z, 'attractionDuration', mag.params.attractionDuration, 'hidden', mag.params.hiddenDuration, 'slide', mag.params.slideDuration);
  console.log('portal box x[' + portal.box.min[0] + ',' + portal.box.max[0] + '] y[' + portal.box.min[1] + ',' + portal.box.max[1] + '] z[' + portal.box.min[2] + ',' + portal.box.max[2] + '] exit', JSON.stringify(portal.exit));

  const zoneVisits = new Map(); // coin -> [ids]
  const portalExits = [];       // {from, to, vel, land} filled when coin exits portal then lands
  const inFan = (c) => c.x >= fan.zone.minX && c.x <= fan.zone.maxX && c.z >= fan.zone.minZ && c.z <= fan.zone.maxZ && (!fan.box || (c.y >= fan.box.min[1] - 1.5 && c.y <= fan.box.max[1] + 0.8));
  const inMag = (c) => c.x >= mag.zone.minX && c.x <= mag.zone.maxX && c.z >= mag.zone.minZ && c.z <= mag.zone.maxZ && (!mag.box || (c.y >= mag.box.min[1] - 1.5 && c.y <= mag.box.max[1] + 0.8));
  const pendingExit = new Map(); // coin -> exit record awaiting landing

  for (let t = 0; t < SECONDS * 60; t++) {
    if (t % DROP_EVERY === 0 && world.coins.length < 300) {
      const c = engine.dropCoin(world, sp[0], sp[1], sp[2]);
      if (c) zoneVisits.set(c, []);
    }
    engine.step(world, 1 / 60);
    for (const c of world.coins) {
      const v = zoneVisits.get(c);
      if (v) {
        if (inFan(c) && v[v.length - 1] !== 'F' + fan.id) v.push('F' + fan.id);
        else if (inMag(c) && v[v.length - 1] !== 'M' + mag.id) v.push('M' + mag.id);
      }
    }
    for (const ev of world.events) {
      if (ev.type === 'portal' && ev.from === portal.id) {
        const c = ev.coin;
        let vel = [0, 0, 0];
        try { if (world.coins.includes(c)) vel = [c.body.velocity.x, c.body.velocity.y, c.body.velocity.z]; } catch (e) { /* body freed same step */ }
        pendingExit.set(c, { to: [c.x, c.y, c.z], vel });
      } else if (ev.type === 'collect') {
        zoneVisits.delete(ev.coin); pendingExit.delete(ev.coin);
      } else if (ev.type === 'lost') {
        zoneVisits.delete(ev.coin); pendingExit.delete(ev.coin);
      }
    }
    // detect landing after portal exit: vy was positive (2), now ~0 on a surface
    for (const [c, rec] of pendingExit) {
      // guard: coin body may have been freed by Rapier after removal (WASM use-after-free)
      let vy = null;
      try { if (world.coins.includes(c)) vy = c.body.velocity.y; } catch (e) { pendingExit.delete(c); continue; }
      if (vy != null && Math.abs(vy) < 0.5 && rec.vel[1] > 0) {
        rec.land = [ +c.x.toFixed(2), +c.y.toFixed(2), +c.z.toFixed(2) ];
        portalExits.push(rec);
        pendingExit.delete(c);
      }
    }
  }

  // B) oscillation metrics
  let osc = 0, maxTrans = 0, hist = {};
  for (const v of zoneVisits.values()) {
    const f = v.filter((x) => x[0] === 'F').length, m = v.filter((x) => x[0] === 'M').length;
    const transitions = v.length;
    maxTrans = Math.max(maxTrans, transitions);
    if (f >= 2 && m >= 2) osc++;
    hist[transitions] = (hist[transitions] || 0) + 1;
  }
  console.log('\n[B] fan/magnet oscillation: coins still on board=' + world.coins.length,
    'coins with >=2 fan AND >=2 magnet visits=' + osc, 'max zone transitions per coin=' + maxTrans);
  console.log('[B] transition-count histogram (still on board):', JSON.stringify(hist));

  // A) portal exit landings
  const onP2 = portalExits.filter((r) => r.land && r.land[0] > -2.6 && r.land[0] < 2.6 && r.land[2] > 1.8 && r.land[2] < 7.0 && r.land[1] > 15 && r.land[1] < 16.5).length;
  console.log('\n[A] portal exits observed=' + portalExits.length + ', landed on Pusher(2) tier floor=' + onP2);
  if (portalExits[0]) console.log('[A] sample exit:', JSON.stringify(portalExits[0]));
  const landHist = {};
  for (const r of portalExits) { if (!r.land) continue; const k = 'x' + Math.round(r.land[0]) + ' y' + Math.round(r.land[1]) + ' z' + Math.round(r.land[2]); landHist[k] = (landHist[k] || 0) + 1; }
  console.log('[A] landing histogram:', JSON.stringify(landHist));

  // C) dead strip: coins resting on the under-tier block top vs tier floor
  let onBlock = 0, onTier2 = 0, elsewhere = 0;
  const blockTop = 13.19, tierTop = 15.75;
  for (const c of world.coins) {
    if (c.x > -2.6 && c.x < 2.6 && c.z > 1.8 && c.z < 7.0) {
      if (c.y > 12.9 && c.y < 13.7) onBlock++;
      else if (c.y > 15.2) onTier2++;
      else elsewhere++;
    }
  }
  console.log('\n[C] on-board=' + world.coins.length + ' onBlockTop(y~13.19)=' + onBlock + ' onPusher2Tier(y>15.2)=' + onTier2 + ' other-in-region=' + elsewhere);
  console.log('\nsummary: collected=' + world.stats.collected + ' lost=' + world.stats.lost + ' onBoard=' + world.coins.length + ' breaches=' + world.stats.breaches);
})();
