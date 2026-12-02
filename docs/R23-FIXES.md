# Round 23 — remaining visual/HUD/UX fixes (7da64b2e)

Physics, camera default pose and BG_New housing untouched: validation identical
(L1 339/2, L7 337/1, L10 330/10, L12 188/87, L14 30/11, breaches 0; tests 39/39,
render3d pass incl. new coin-asset test, smoke ok).

## 1. Dispenser — remaining rails/tray identified and removed

Opening our own `docs/r22-dispenser-stage1.png` showed the residual silhouette was
NOT LauncherHolder (already hidden) but the **spawn gate's remaining parts**:
`Option 1`/`Option 2` (the two long horizontal bars flanking the box) and `Screen`
(the large light-blue tray beneath). All belong to the `MultiplyingGate x2` gate
sitting at the spawn point. Fix: the spawn-adjacent-gate filter in `render.js`
now hides **all** gate part meshes (`Rod|Screen|Option`) for gates within 4.5 world
units of `spawn.point`. Only the rods carry colliders (MeshCollider walls —
untouched; Option/Screen are visual-only), so physics is unchanged. r25 crop
(`docs/r23-dispenser-stage1.png`): compact blue launcher box + coins only —
matches the original's "blue box releasing coins directly below itself".

## 2. Camera interaction (original-style pan + zoom, default pose preserved)

`js/main.js`: the extracted zoomIn pose stays the default (`camBase`, captured on
level load/resize). Gestures apply a transient offset applied per frame:
single-finger drag = **vertical pan** (panOffset.y, clamped ±25 world), two-finger
**pinch** or wheel = **zoom** (zoomK 0.35–2.2 around the machine pivot), double-click
resets. A tap (pointer moved < 8 px) dispenses a coin; a drag/pinch does not.
Verified in Chromium: camera [-22.52,45.54,-45.30] → pan → [-22.52,70.54,-45.30] →
pinch → [-5.63,48.03,-15.23] → dblclick → exactly back to base; tap added 1 drop,
drag added 0. Evidence: `docs/r23-camera-pan.png`, `docs/r23-camera-pinch-zoom.png`,
`docs/r23-camera-gestures.gif` (default → pan → pinch → reset).

## 3. Persistent contextual upgrade indicators + correct currency

The original shows one upgrade button **per machine simultaneously**, anchored at
each machine. Now: `refreshUpgrades()` builds a `.upg-ind` button for every machine
in the level, positioned every frame by projecting the machine's world anchor
(interaction-box top center + 1.0) to screen (`updateMachineIndicators` in the frame
loop → tracks camera gestures). **Economy audited**: the extracted
`InteractorUpgradeButtonView` carries a *Dollar Currency Icon* and
`InteractorUpgradeController._currentUpgradeCost` is a cash amount — so machine
upgrades now display **$** and deduct **cash** (was: $-labeled but gem-deducted).
Verified in-page: click → cash 100→98→94, level 0→1→2, badge "2"
(`docs/r23-upgrade-purchase.png` shows badge 2 next to the "x2 Gate" machine).

## 4. Progression targets

Root cause: `Level.targetCoins` is **100 on every level prefab** (placeholder); the
real per-stage targets live in the `LevelDatabase` ScriptableObject, which is not
part of the dumped level prefabs. The original's store screenshots reveal the real
progress-bar targets, now used via `STAGE_GOALS` in `js/config.js`:
**St1 300, St5 720, St7 960, St9 1500, St10 2000, St14 3600, St15 3850**
(read from each hi-res shot's bar; St14 "4/3600" and St1 "0/300" confirmed in r25
HUD). Stages without a reference fall back to the extracted field (100) — flagged in
the test. Test updated to assert the evidenced values.

## 5. Coin resource management

`coinMesh()` no longer allocates per coin: geometry, the 3-material array and the
canvas texture are built once per coin type in a shared `coinAssets` cache
(`coinAssetsFor`); each coin is a lightweight `Mesh` referencing the shared assets.
`disposeCoinAssets()` runs on `setLevel` and disposes geometry/materials/textures.
New render3d test asserts: 250 coin meshes → exactly `CONFIG.coins.length` asset
sets, same-type coins share geometry+materials, dispose clears, rebuild works.
Memory verified during 20 s sustained gameplay (drop every 120 ms, 146 coins on
board, 130 collected): renderer geometries 13→16, textures 9→10,
JS heap 41→38 MB — stable (delta = shared coin assets + one-off FX, no per-coin
growth).

## 6. Materials/lighting — ivory columns via texture handling, not light intensity

Investigation: the column material `CubenWall_Mat 2/3` has base color 0.7736 grey
**and** a texture whose mean color is (241,238,231) — ivory. Multiplying grey base
× texture double-darkened the columns to flat grey. Fix in `matByPid`: when a
material has a texture and a neutral mid-grey base (|r−g|<0.03, |g−b|<0.06,
0.4<r<0.95), the base drops to white and the texture carries the tint (URP-style
color×BaseMap). r25: columns render ivory-white (`compare-level1.png`); pusher plates
keep their saturated blue (Dozer_Mat texture), coins stay luminous gold. No light
intensity was raised for this.

## 7. Portal entrance vs exit colors

Glow discs are now colored by role: chain containing `In Portal` → **fiery orange**
(#ff8c2e / #ffd9a0 core), `Out Portal` → **blue** (#5fc8ff / white core). Verified
in-page on L14: entrance at [-4.88,-2.89,-3.44] orange, exit at [0.1,21.12,6.51]
blue; 9079 orange px in the bottom-left quadrant of the r25 shot.

## Evidence committed

`docs/r25-stage{1,7,10,14,18}-gameplay.png`, `docs/r23-dispenser-stage1.png`,
`docs/r23-camera-{pan,pinch-zoom}.png`, `docs/r23-camera-gestures.gif`,
`docs/r23-upgrade-purchase.png`, `docs/compare-level{1,7,10,12,14}.png` (r25 vs
hi-res originals).

## Still open (honest)

- LevelDatabase's full 19-stage goal table isn't in the dumped prefabs; only the 7
  store-evidenced stages use real targets, the rest fall back to the 100 placeholder.
- Global meta-upgrades (value/refill/capacity/combo) still price in gems — the
  interactor (machine) upgrades are the ones evidenced as dollars.
- L7's single traced loss; Stage 12 has no original reference image (emulator
  blocker); collector bin tint pale; 41/109 untextured APK materials.
