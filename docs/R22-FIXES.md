# Round 22 — fix the round-21 visual regressions (37e1c798)

Collector_Base removal **retained**. Physics, camera framing and the BG_New housing
are untouched: validation is byte-identical to rounds 20b/21 (L1 339/2, L7 337/1,
L10 330/10, L12 188/87, L14 30/11, breaches 0; tests 39/39, render3d pass, smoke ok).

## 1. Portal glow white-plane regression — root cause + fix

**Root cause:** the glow disc was attached as a *child of the portal ring's instance
group*, whose exported world matrix carries the Unity→world scale (×10,
`e00/e11/e22 = ±10`). A world-space radius (~1) became ~10+ world units on screen —
the "enormous white geometry" in compare-level14/10. (Interaction-volume box was
also the wrong source for size.)

**Fix:** glow discs now live in **scene space** (identity scale). For every portal
ring instance (In *and* Out, all levels), position/orientation/size come from the
ring mesh's own **world AABB** — the actual opening (face 2.34×2.34 world units →
glow radius 0.94), oriented by the AABB's thin axis (z for yaw 0, x for yaw 90).
Per-portal verification table (all 20 rings, levels 8–19):

```
level | ring | world center | face | thin | r
8  Out [7.37,5.49,-5.25] 2.34x2.34 x 0.94 | 8  In [0.28,8.95,1.72] 2.34x2.34 z 0.94
10 In [-0.36,18.36,7.02] 2.34x2.34 z 0.94 | 10 Out [7.55,19.9,-0.39] 2.34x2.34 x 0.94
11 In [-0.04,10.94,1.73] z | 11 Out [2.31,21.77,4.67] x | 13 In [7,14.14,-0.58] x | 13 Out [-0.22,12.08,6.33] z
14 In [-4.88,-2.89,-3.44] z | 14 Out [0.1,21.12,6.51] z | 15 In [1.98,7.73,-2.94] x | 15 Out [-2.95,12.89,4.41] x
16 In [-5.6,0.39,-5.57] z | 16 Out [6.83,24.61,-0.75] x | 17 In [-4.73,13.57,7.17] z | 17 Out [0.25,13.45,1.81] z
18 In [7.44,14.28,-5.17] x | 18 Out [0.04,17.2,1.72] z | 19 In [-4.97,6.34,1.82] z | 19 Out [2.31,22.1,4.67] x
(all face dims 2.34x2.34, all r = 0.94 world units)
```

In-page verification (L14): both glow meshes are `parent === scene`, r = 0.94,
positions [-4.88,-2.89,-3.44] and [0.1,21.12,6.51]. Pixel evidence: near-white
pixels L10 315,418 → 10,272 (−97 %), L14 700,243 → 6,106 (−99 %) between r23 and
r24. Visual: small glowing disc inside the bottom-left portal ring on L14, portal
glow visible top-left on L10; no oversized white geometry anywhere
(`docs/compare-level{10,14}.png` rebuilt at r24).

## 2. Dispenser rails still visible after LauncherHolder hide — identified + fixed

The remaining silhouette was the **spawn gate's rods**: `MultiplyingGate x2` sits at
the spawn point (L1: gate pos [5.11,12.2,6.43] vs spawn [5.12,13.24,7.23]) and its
`LeftRod`/`RightRod` instances (grey Material.001 → render white under the warm key)
flank the blue launcher box. Fix in `render.js` buildScene: rod meshes of any Gate
machine within 4.5 world units of `spawn.point` are hidden (`visible=false`); their
**colliders live in the physics walls and are untouched**, and mid-machine gates
stay visible. In-page hidden list on L1: `RightRod, LeftRod ×2 (both gate variants),
Collector_Base, LauncherHolder 1, Launcher.001`. r24 crop
(`docs/r22-dispenser-stage1.png`): only the blue box + light tray below remain.

## 3. Settings button now functional

Gear button opens a settings dropdown: **Sound on/off** (wires the previously dead
`makeAudio()` — `window.playCoin`/collect sounds now play) and **Reset progress**
(clears the save, reloads). Verified in-page: panel opens, sound toggles
"Sound: on"→"off". No ads, no purchases.

## 4. Coins/s button dead until machine selected — fixed

`refreshUpgrades()` early-returned before wiring `#rate-btn`. Global controls are
now wired first, independent of selection. Verified in-page with no machine
selected: click → `globalUpgrades.value` 0→1, badge "0"→"1", gems 10→7.

## 5. Machine upgrade indicator alongside the machine

The indicator is now positioned per-frame by projecting the selected machine's
world-space anchor (top-center of its interaction box + 1.2) to screen
(`updateMachineIndicator`, called every frame → tracks camera movement). Tap raycast
now tests all visible instance groups and maps hits to machines via chain **or**
point-in-interaction-box fallback (machine base walls' chains don't contain the
machine GO name). Verified in-page on L14: tap at the tesla → indicator visible at
screen (206.8, 734.7) px vs projected anchor (207, 775) px, label "Tesla Coil"
(`docs/r22-machine-indicator-stage14.png`).

## 6. Coins brighter

`coinTexture` redrawn at 256px: near-white hot center → saturated yellow → deep
amber edge, bright raised rim ring, large high-contrast star (dark amber outline +
`#ffef7a` fill + white highlight). Materials: metalness 0.45–0.55, roughness 0.25,
emissiveIntensity 0.4–0.45. r24 close-up (`docs/r22-coin-closeup-stage1.png`):
bright golden-orange coins with a clearly defined yellow star and bright rim.

## 7. Collection FX restyled

Green monetary indicator (`+N`, `#6bff8a` with dark-green outline, rise+fade) +
restrained burst: 8 particles (was 14), size 0.3, green-gold additive glow, 0.5 s
life (was 0.7). Verified in-page and in-shot (`docs/r22-fx-collect-green-stage1.png`):
label "+4" present at capture, 4207 green px in the screenshot, DOM count
`{labels:1, bursts:1}`.

## Evidence committed

`docs/r24-stage{1,7,10,14,18}-gameplay.png`, `docs/r22-machine-indicator-stage14.png`,
`docs/r22-fx-collect-green-stage1.png`, `docs/r22-coin-closeup-stage1.png`,
`docs/r22-dispenser-stage1.png`, `docs/compare-level{1,7,10,12,14}.png` (r24 vs
hi-res originals).

## Still open (honest)

- L14's top exit-portal glow is scene-level but out of frame in the extracted camera
  pose (bottom crops behind the HUD by design); verified present in the scene graph.
- L7's single loss via the open −X top edge of `SimpleCube.006 (9)`; L14 route
  proven (30/11); Stage 12 has no original reference image (emulator blocker);
  collector bin tint still pale (texture decode), 41/109 untextured materials.
