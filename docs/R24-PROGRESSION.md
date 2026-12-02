# Round 24 (5fdd056a) — progression & player-interaction audit

Physics, camera architecture, housing and delivery edges untouched. Validation invariant
identical after every change: **L1 339/2, L7 337/1, L10 330/10, L12 188/87, L14 30/11,
breaches 0** (`tools/r17-validate.cjs --levels 1,7,10,12,14 --seconds 120 --dropEvery 20`).
Tests: `test/run-tests.js` **40/40** (new per-stage upgrade-persistence test), `node --test
test/render3d.test.mjs` pass, `test/smoke.js` ok.

## 1. Currency flow — audited against the APK, then fixed

- Extracted `CoinCollectorInteraction`'s collect effect (`CurrencyCollectEffect`) uses
  the **Dollar** icon, and the original's Stage 1 (no dollar gate anywhere) shows `$`
  earnings in the store shot — so **ordinary collections pay cash ($)**; the bottom-left
  pill is the coin **count** (`bank`). Implemented in `game.collect()`:
  `state.cash += value; state.bank += 1; state.progress += value` (gem branch unchanged).
  Level reward and offline earnings now also pay cash.
- Machine upgrades: all 115 `InteractorUpgradeController._currentUpgradeCost` fields in
  the dumped prefabs are **2.0** (uniform base; growth is the cost formula
  `ceil(2 * 1.6^level)`). `upgradeMachine` now costs **cash**, keyed per stage
  (`levelIndex:machineId`) so machine ids (local to each stage) never collide.
- Verified in Chromium (real DOM button click): cash 500 → 498, `upgrades['13:0']=1`,
  machine level 1→2, `params` cloned+scaled (`params !== baseParams`).

## 2. Progression targets

- The full table lives in the `LevelDatabase` ScriptableObject, which is **not
  typetree-extractable from the addressables bundle** (scanned
  `defaultlocalgroup_assets_all_*.bundle`: no nested `targetCoins`, no `3600.0` float;
  only the 19 scene `Level` components with the 100 placeholder). So the 7
  **store-evidenced** goals are exact (`STAGE_GOALS_EVIDENCED`: St1 300, St5 720, St7 960,
  St9 1500, St10 2000, St14 3600, St15 3850, read from the hi-res store screenshots'
  progress bars) and the other 12 stages get **log-linear interpolations** (rounded to
  10) explicitly flagged in `STAGE_GOALS_ESTIMATED`. Tests assert evidenced goals are
  exact and all others are >100 (never the placeholder).
- HUD verified: Stage 1 "0 / 300", Stage 14 "4 / 3,600".

## 3. DOM churn + gesture classification (main.js)

- Upgrade buttons are created **once per machine** and updated **in place** every 150 ms
  tick (cost/badge/disabled only) — verified in Chromium: identical element references
  across ticks (`sameRefs`), all disabled at $0, all enabled at $500, purchase works.
  Rebuild happens only when the stage's machine set changes.
- Pinch classification: when a 2nd pointer goes down, **all** active pointers are marked
  `gesture=true`; a drop fires only for `!gesture && moved<8 && last pointer`.
  Verified: pinch → 0 drops, clean tap → +1, drag → +0.
- Fresh-load crash fixed: a bare `index.html` (no save, no `?level=`) previously crashed
  in `view.setLevel` on `world.level` (world was null); now `loadLevel` runs when no save.

## 4. Upgrade persistence across stages / save-load

- `applyMachineLevel(m, lvl)` clones `baseParams` and scales the effect params
  (`speed, maxHopDistance, maxLength, emitterSpacing, cashAmount, attractionDuration,
  range` × `1+(lvl-1)*machineEffectPerLevel`) — the shared layout is never mutated, and
  `engine.normalizeMachine`'s own scaling is inert at level 1 (layouts carry no `level`).
- `loadLevel` reapplies the persisted per-stage level to every machine, so displayed
  levels match behaviour. Verified in Chromium: buy on Stage 14 → switch to Stage 7
  (machines lv1) → back to Stage 14 (lv2 restored, key persists); node test
  "upgrades are keyed per stage and reapplied to behaviour on loadLevel" (40/40).

## 5. Stage 14 accumulation — investigated, not papered over

Trajectory trace (90 s, 270 drops, `tools/r18-trajectories.cjs 14 90 20` + a position
histogram): of 220 on-board coins, **186 sit in the Pusher (2) region** — 141 on the tier
floor (y>14.5, where the portal exit [0.1,21.12,6.66] drops them) and **45 on top of the
under-tier support block `SimpleCube.006 (2)` (top y=13.19, x[-2.5,2.5] z[1.9,6.9])**, a
dead strip outside every machine trigger box. Collected routes confirm the full loop
`Gate→Conveyor(4)→Fan(2)⇄Magnet(7)→Portal→Conveyor(5)→Fan(6)→COLLECTED` — but coins
oscillate Fan⇄Magnet up to 23 times before escaping, which is the throughput bottleneck.
Losses traced: falls in the Fan/Magnet boundary gap, portal misses after Pusher(3), and
Fan(6) overshoot past the collector.

**Adversarial experiment (rejected):** growing every machine trigger zone by the coin
radius (Unity `OnTriggerStay` collider-overlap semantics instead of center-in-rect) was
tested on a patched engine copy: L14 30→13 collected, L10 330→324, L7 337→341/0,
L12 188→203/87 — mixed-to-worse (bigger magnet zone deepens the Fan⇄Magnet trap).
**Not applied**; pad stays 0.3 and the validation invariant is unchanged. The accumulation
is intrinsic to the extracted layout+params under the current (validated) delivery model;
no physics/geometry was changed to force it.

## 6. Lighting / materials polish (measured, not just eyeballed)

- hemi 1.35→1.5; coin face emissive 0.45→0.75, rim 0.4→0.65, star fill `#fffbe0`;
  environment shell materials get emissive 0.45×their per-stage color (the store sample is
  the *final rendered* color); uniform neutral-grey vertex tints (178–218/255, e.g. the
  baked 197/255 on machine meshes) are neutralized to white — the original renders those
  meshes bright (store St1 brightest column pixels 240,240,240).
- Measured on Stage 1 vs the hi-res store shot (same regions): background
  [74,28,119]→**[99,42,158]** (store [121,31,177]); near-white pixels 0.17%→**0.41%**
  (store 4.5%). Remaining gap (bg brightness, column whiteness, star contrast at distance)
  is reported honestly, not claimed as fixed. Evidence: `docs/r26-stage1-polish.png`,
  `docs/r26-compare-stage1.png`, `docs/r26-stage{1,7,10,14}.png`.

## 7. End-to-end progression test — real economy, real controls

No injected cash, no unlimited charges (only real pointer taps + fast-forwarded
`game.tick` time). Script: headless Chromium, 1080×1920.

- **Earn**: fresh save, 49 real taps on Stage 1 → cash 0→**352**, bank 0→**49**,
  progress 278→300/300 → completed → **auto-advanced to Stage 2**, gems 5 (reward).
- **Purchase**: on Stage 2, clicked the real `Conveyor $2` button → cash 352→**350**,
  `upgrades {'1:0':1}`, machine lv2, params scaled.
- **Complete + advance again**: 67 more taps → Stage 2 completed → **Stage 3**,
  cash 824.8, bank 113.
- **Reload restore**: after `save()` + page reload → Stage 3, cash **844** (incl. offline
  gain), bank 113, gems 10, `upgrades {'1:0':1}` persisted; Stage 3's own machines are
  lv1 (per-stage scoping correct — the Stage 2 upgrade does not leak). HUD pills verified:
  "Stage 3", "$844", "113", "10".
- Screenshots: `docs/r26-e2e-stage2-advanced.png`, `docs/r26-e2e-upgrade-bought.png`,
  `docs/r26-e2e-stage3-advanced.png`, `docs/r26-e2e-restored.png`. Zero page errors.

## Known honest residuals

- 12 stages' goals are interpolated estimates (LevelDatabase SO not in the dumped
  prefabs/bundle); meta-upgrades still gem-priced; L7 1-loss; Stage 12 has no original
  reference image (emulator blocker); collector tint pale; 41/109 untextured APK
  materials; L14's mid-machine pile (above) remains under the validated physics.
