# Round 20b — remaining geometry, coin and environment-material corrections

Builds on `1f9b465` (round 20a: L14 progression + L12 regression fix). No physics or
camera changes in this round.

## 1. Stage 7 raised guardrail — removed (targeted, no global rule change)

The remaining Stage 7 defect ("raised guardrail beside the blue pusher", present in
the r20 comparison, absent in store-4) was identified by hide-diff + screen-space
bbox projection as `SupportCubes>DoubleCurveCube.028`
(goPid `-9169500211614837364`): mesh AABB y up to ≈16.64 vs blue-pusher plate top
14.3; collider box (Unity) x[-2.5723,11.6438,2.0108]..[2.4277,21.3366,7.0108],
i.e. stacked directly on top of the lower wall `SimpleCube.006 (9)`
(x/z footprint identical, y up to 11.64). The object is own-active in the prefab,
so the round-19 scoped activation rule kept it; the reference shows no barrier in
that position, so it is removed for Level 7 only, by goPid, in `re/gen_js2.py`
(both the wall collider and the mesh instance):

- `js/level_layouts.js`: L7 `walls` 32→31, `meshData.instances` 48→47; no other
  level touched (L1 walls unchanged).
- Regression (120 s / 360 drops, seeded, deterministic across 2 runs):
  L7 **337 collected / 1 lost** (was 343/0). The single loss was traced per-coin:
  coin 4 rolls off the **-X edge of `SimpleCube.006 (9)`'s top (y=11.64) at
  z≈5.7** and falls to killY. That edge is open below y=11.64 in both
  configurations; the removed upper half only blocked escapes *above* 11.64
  (its collider reached y=21.34). With the guardrail gone, one coin resting on
  the lower wall's top escapes there. Reported honestly: this is a real (small)
  consequence of the removal — 1/360 = 0.28% of drops, 0 breaches. All other
  levels unchanged: L1 339/2, L10 330/10, L12 188/87, L14 30/11. Tests 39/39,
  render3d pass, smoke ok. `compare-level7.png` (r21) now shows no raised
  guardrail beside the pusher in either image.

## 2. Coins — single cylinder, golden-orange, drawn star

`coinMesh()` in `js/render.js` no longer creates two coincident cylinders
(z-fighting). It now creates ONE `CylinderGeometry(R, R, H, 20)` with a 3-entry
material array `[rimMat, faceMat, faceMat]` mapped to the geometry groups
(side/top/bottom). Rendered dims are exactly the Rapier collider dims
(R=0.4338, H=0.1589, S=10 scale). `coinTexture()` now paints a golden-orange
radial gradient + rim ring + a real drawn 5-point star (was a font glyph).
`test/raster.js` learned material arrays via `geometry.groups`.
Verified in a 2× zoomed crop of the Stage 1 pile (`r21` shot): golden-orange
discs, star visible on faces, no coincident-surface flicker. render3d raster
path passes.

## 3. Per-stage environment colors — real per-level material assignments

Investigation of the APK: each level's `Collector_Base` prefab ships with a
*placeholder* base material cycling Base_Mat 1 / DarkGreen_Base / DarkBlue_base /
DarkPinkPurple_Base / turquise_Base (L10→turquise, L14→DarkPinkPurple), which
does NOT match the store screenshots (Stage 10 is dark reddish-purple,
Stage 14 blue/teal) — the original tints the whole environment per stage at
runtime. Store-shot top-of-frame background samples (re/refshots):

| store | stage | top RGB |
|---|---|---|
| store-2 | 1 | (99,43,160) purple |
| store-3 | 5 | (111,43,78) reddish |
| store-4 | 7 | (74,43,119) purple |
| store-5 | 9 | (64,47,89) dark purple |
| store-6 | 10 | (86,44,86) dark reddish-purple |
| store-7 | 14 | (50,81,101) blue/teal |
| store-8 | 15 | (64,89,69) greenish |

`js/config.js` `BG_TOP` now carries exactly these per-stage colors (default
purple where no reference exists). `js/render.js` `matByPid` recolors every
environment-base material (`*_Base`, `*_base`, `Base_Mat *`, `Background_Mat`)
— but NOT plain `Base` (grey machine bases) or `BasePortal` — to the current
level's `bgTop`, with `matCache.clear()` per `buildScene`. Housing colliders are
unaffected (physics untouched). Measured on the r21 shots (top 10% / bottom
12% of frame): L1 (111,78,145)/(158,110,195) purple; L7 darker purple; L10
(100,79,112) reddish; L12 default purple; **L14 (78,97,121)/(121,138,150)
blue-teal including the base** (store-7: (50,81,101)/(84,110,119)) — the
purple base mismatch on Stage 14 is gone.

## 4. Validation after all round-20 changes (seeded, deterministic)

`tools/r17-validate.cjs --levels 1,7,10,12,14 --seconds 120 --dropEvery 20`:

| stage | collected | lost | breaches | note |
|---|---|---|---|---|
| 1 | 339 | 2 | 0 | unchanged |
| 7 | 337 | 1 | 0 | guardrail removed; 1 loss traced (see §1) |
| 10 | 330 | 10 | 0 | unchanged |
| 12 | 188 | 87 | 0 | regression fixed in 20a (was 15/97, baseline 42/106) |
| 14 | 30 | 11 | 0 | functional since 20a (was 0/37); route Gate→Conveyor→Tesla→Fan⇄Magnet→Portal |

L12's remaining 87 losses are coins flung off the top tier by the spinner /
tesla hop overshoot that fall to killY outside the collector (pre-existing,
accounted as permanent losses, not breaches). L14 route confirmed by
per-coin trajectories (`tools/r18-trajectories.cjs`); portal verified
functional by direct drop test (teleports to exit, then Pusher (2)).

Tests: `node test/run-tests.js` 39/39; `node --test test/render3d.test.mjs`
pass; `node test/smoke.js` ok.

## 5. Evidence committed in this round

- `docs/r21-stage{1,7,10,12,14}-gameplay.png` — fresh real-Chromium shots
  (1080×1920, 25 s simulated each).
- `docs/compare-level{1,7,10,12,14}.png` — replaced: ours (r21) vs the correct
  per-stage store reference (store-2/4/6/7). Stage 12 panel states explicitly
  that no original Stage-12 image exists (no store shot; emulator blocked).
- `docs/r21-stage{1,7,14}-gameplay.gif` — 14 s gameplay recordings (56 frames).

## 6. Known unresolved (reported, not hidden)

- **Collector**: mesh is a genuine open-top container (outer+inner shells), but
  its two material pids (`-8792019494369623307` CubenWall_Mat, inner
  `DarkPinkPurple_Inner`/`Turquoise_Inner`) have `m_Color` white and the white
  outer frame renders from missing-texture fallback (41 of 109 APK materials
  are untextured in extraction). The box top (y=0.88 on L1) sits 0.28 world
  below the Collector_Base slab top (1.159) — submersion is real in the
  extracted poses; the slab has no collider (BG_New housing has the floor
  collider). No concealment hack applied (same class as the L14 portal fix).
- **Black rails under dispensers**: `LauncherHolder>LauncherHolder 1` /
  `Launcher.001` use Material.001 (dark navy) and have NO colliders — they are
  the extracted rails, not an activation bug. The `CoinSpawnController>Collider`
  child boxes DO participate (spawn enclosure, L1 works). Visual difference vs
  original = missing `Launcher_Mat` texture (renders white chute). Known
  untextured-material issue, not geometry.
- **Stage 12** has no original reference image (no store shot; Android emulator
  cannot run in this environment — reported blocker). Comparison panel says so.
- L7: 1/360 loss via the open -X top edge of `SimpleCube.006 (9)` after guardrail
  removal (§1).
- L14 bottom portal remains partially beneath the environmental floor in the
  extracted geometry (acknowledged emulator limitation; evidence = extracted
  geometry + store screenshots). Coins still reach the collector via the traced
  route.
