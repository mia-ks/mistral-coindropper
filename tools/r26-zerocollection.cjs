// Round 26: diagnose the zero-collection stages (11, 15, 16, 18 by default).
// For every dropped coin, records the ordered machine-zone visits, tier visits, and
// the final outcome with position. Prints the dominant route patterns and, for lost
// coins, where they left the machine (first failed transfer).
// Usage: node tools/r26-zerocollection.cjs [levelsCSV] [seconds] [dropEvery]
'use strict';
const path = require('node:path');
const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS } = require(path.join(REPO, 'js/config.js'));

const LEVELS_ARG = (process.argv[2] || '11,15,16,18').split(',').map(Number);
const SECONDS = parseInt(process.argv[3] || '60', 10);
const DROP_EVERY = parseInt(process.argv[4] || '20', 10);
let s = 0x2f6e2b1 >>> 0;
Math.random = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x80000000; };

(async () => {
  const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
  const engine = await makeEngine(CONFIG);
  for (const lvNum of LEVELS_ARG) {
    s = 0x2f6e2b1 >>> 0;
    const lv = LEVELS[lvNum - 1];
    const world = engine.createWorld(lv);
    const sp = lv.spawn.point || lv.spawn.pos;
    const routes = new Map(); // coin -> {zones:[], tier:Set, end, endPos}
    const zoneOf = (m, c) => {
      if (!inRect(c.x, c.z, m.zone.minX, m.zone.maxX, m.zone.minZ, m.zone.maxZ)) return false;
      if (m.box) return !(c.y < m.box.min[1] - 1.5 || c.y > m.box.max[1] + 0.8);
      return true;
    };
    const inRect = (x, z, a, b, c, d) => x >= a && x <= b && z >= c && z <= d;
    const tierOf = (c) => {
      for (const t of world.tiers) {
        if (!t.floor) continue;
        if (inRect(c.x, c.z, t.minX - 0.4, t.maxX + 0.4, t.minZ - 0.4, t.maxZ + 0.4) && c.y < t.floorTop + 5) return t.name;
      }
      return null;
    };
    for (let t = 0; t < SECONDS * 60; t++) {
      if (t % DROP_EVERY === 0 && world.coins.length < 300) {
        const c = engine.dropCoin(world, sp[0], sp[1], sp[2]);
        if (c) routes.set(c, { zones: [], tiers: new Set(), end: null, endPos: null });
      }
      engine.step(world, 1 / 60);
      for (const c of world.coins) {
        const r = routes.get(c);
        if (!r) continue;
        for (const m of world.machines) {
          if (m.type === 'Pusher') continue;
          if (zoneOf(m, c) && r.zones[r.zones.length - 1] !== m.id) r.zones.push(m.id);
        }
        const tt = tierOf(c);
        if (tt) r.tiers.add(tt);
      }
      for (const ev of world.events) {
        const r = routes.get(ev.coin);
        if (!r) continue;
        if (ev.type === 'collect') { r.end = 'COLLECTED'; r.endPos = [ev.coin.x, ev.coin.y, ev.coin.z].map((v) => +v.toFixed(1)); routes.delete(ev.coin); }
        else if (ev.type === 'lost') { r.end = 'LOST'; r.endPos = [ev.coin.x, ev.coin.y, ev.coin.z].map((v) => +v.toFixed(1)); routes.delete(ev.coin); }
      }
    }
    for (const [c, r] of routes) { r.end = 'onBoard'; r.endPos = [+c.x.toFixed(1), +c.y.toFixed(1), +c.z.toFixed(1)]; }
    console.log(`\n=== L${lvNum} (${SECONDS}s) collected=${world.stats.collected} lost=${world.stats.lost} onBoard=${world.coins.length} exits=${JSON.stringify(world.stats.exits)}`);
    // dominant patterns
    const agg = new Map();
    for (const r of routes.values()) {
      const key = r.zones.map((z) => 'M' + z).join('>') + '|tiers=' + [...r.tiers].join(',') + '|' + r.end;
      if (!agg.has(key)) agg.set(key, { n: 0, sample: r });
      agg.get(key).n++;
    }
    const top = [...agg.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 6);
    for (const [k, v] of top) console.log(`  ${v.n}x ${k} sampleEnd=${JSON.stringify(v.sample.endPos)}`);
    // lost coin positions: which edge
    const lostPos = [...routes.values()].filter((r) => r.end === 'LOST');
    if (lostPos.length) {
      const xs = lostPos.map((r) => r.endPos[0]), zs = lostPos.map((r) => r.endPos[2]);
      console.log(`  LOST positions: x range [${Math.min(...xs)}, ${Math.max(...xs)}] z range [${Math.min(...zs)}, ${Math.max(...zs)}] (killY area)`);
    }
    // machine zones + tiers for reference
    for (const m of world.machines) console.log(`  M${m.id} ${m.type} zone x[${m.zone.minX.toFixed(1)},${m.zone.maxX.toFixed(1)}] z[${m.zone.minZ.toFixed(1)},${m.zone.maxZ.toFixed(1)}]` + (m.box ? ` yband[${(m.box.min[1] - 1.5).toFixed(1)},${(m.box.max[1] + 0.8).toFixed(1)}]` : ''));
    for (const t of world.tiers) console.log(`  tier ${t.name} x[${t.minX.toFixed(1)},${t.maxX.toFixed(1)}] z[${t.minZ.toFixed(1)},${t.maxZ.toFixed(1)}] floorTop=${t.floorTop != null ? t.floorTop.toFixed(1) : '?'}`);
    console.log(`  spawn ${sp.map((v) => +v.toFixed(2)).join(',')} collector x[${lv.collector.box.min[0].toFixed(1)},${lv.collector.box.max[0].toFixed(1)}] y[${lv.collector.box.min[1].toFixed(1)},${lv.collector.box.max[1].toFixed(1)}] z[${lv.collector.box.min[2].toFixed(1)},${lv.collector.box.max[2].toFixed(1)}]`);
  }
})();
