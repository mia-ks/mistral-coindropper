// Round 18: per-coin trajectory tracking on the Rapier runtime engine - proves the
// intended delivery route per stage (not just aggregate counters). For each stage,
// drops coins at the dispenser spawn and records, per coin, the ordered list of
// machine zones visited, tier transitions, and the final outcome (collected/lost/
// on-board). Usage: node tools/r18-trajectories.cjs [levelsCSV] [seconds] [dropEvery]
'use strict';
const path = require('node:path');
const REPO = path.join(__dirname, '..');
const { CONFIG, LEVELS } = require(path.join(REPO, 'js/config.js'));

const LEVELS_ARG = (process.argv[2] || '1,7,10,12,14').split(',').map(Number);
const SECONDS = parseInt(process.argv[3] || '90', 10);
const DROP_EVERY = parseInt(process.argv[4] || '20', 10);
const SEED = 0x2f6e2b1 >>> 0;
let s = SEED;
Math.random = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x80000000; };

(async () => {
  const { makeEngine } = require(path.join(REPO, 'js/engine.js'));
  const engine = await makeEngine(CONFIG);
  for (const lvNum of LEVELS_ARG) {
    const li = lvNum - 1;
    s = SEED;
    const world = engine.createWorld(LEVELS[li]);
    const sp = LEVELS[li].spawn.point || LEVELS[li].spawn.pos;
    const routes = new Map(); // coin -> {zones:[], tiers:Set, end}
    let drops = 0;
    for (let t = 0; t < SECONDS * 60; t++) {
      if (t % DROP_EVERY === 0 && world.coins.length < 300) { engine.dropCoin(world, sp[0], sp[1], sp[2]); drops++; }
      engine.step(world, 1 / 60);
      for (const c of world.coins) {
        if (!routes.has(c)) routes.set(c, { zones: [], tierSeen: new Set(), end: null });
        const r = routes.get(c);
        for (const m of world.machines) {
          const inY = m.box ? (c.y >= m.box.min[1] - 1.5 && c.y <= m.box.max[1] + 0.8) : (c.y > m.y - 5 && c.y < m.y + 8);
          if (inY && c.x >= m.zone.minX && c.x <= m.zone.maxX && c.z >= m.zone.minZ && c.z <= m.zone.maxZ) {
            if (r.zones[r.zones.length - 1] !== m.type) r.zones.push(m.type);
          }
        }
        if (c.tier >= 0) r.tierSeen.add(c.tier);
        if ((c.collected || c.lost) && !r.end) r.end = (c.collected ? 'collected' : 'lost') + '@' + c.x.toFixed(1) + ',' + c.z.toFixed(1);
      }
    }
    // aggregate route patterns
    const pat = new Map();
    for (const [, r] of routes) {
      const key = r.zones.join('>') + '|tiers=' + [...r.tierSeen].sort().join(',') + '|' + (r.end || 'onBoard');
      pat.set(key, (pat.get(key) || 0) + 1);
    }
    console.log(`\n=== L${lvNum} (${SECONDS}s, ${drops} drops) stats=${JSON.stringify(world.stats)}`);
    const top = [...pat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    for (const [k, n] of top) console.log(`  ${String(n).padStart(4)}x  ${k}`);
  }
})();
