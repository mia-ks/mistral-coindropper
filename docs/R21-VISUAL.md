# Round 21 — visual geometry, materials/lighting, machine effects, HUD

Builds on `76fa29c` (round 20b). **No physics or camera changes**: validation after
every change is byte-identical to round 20b (L1 339/2, L7 337/1, L10 330/10,
L12 188/87, L14 30/11; breaches 0; tests 39/39, render3d pass, smoke ok).

## 1. Collector_Base / submerged geometry — experiment + fix

**Diagnostic experiment (as requested, no running APK needed):** hide-diff shots
with `Collector_Base` entirely hidden on Stages 1, 7, 14
(`docs/r21-diag-nobase-stage{1,7,14}.png`, taken before the change by toggling
`group.visible=false` on instances whose chain contains `Collector_Base`).

Data behind it (from the generated layout, per level):

| level | BG_New housing aabb min.y (real floor) | collector bin mesh y | Collector_Base slab y | slab top vs bin top |
|---|---|---|---|---|
| 1 | −9.169 | −9.10 … 0.88 | 0.299 … 1.159 | slab top 1.159 **above** bin top 0.88 → bin buried |
| 7 | −7.239 | −3.01 … 6.97 | 6.12 … 6.98 | slab top ≈ bin top (rim) |
| 14 | −49.23 | −10.78 … 0.515 (bin (2): −20.17…−8.87) | −2.72 … −1.86 | slab covers portal base (portal box y −6.98…0.28) |

The slab has **no collider** (it is absent from the exported wall list); the real
floor collider is the **BG_New housing trimesh** (`Background.001`, engine.js —
preserved untouched). Result of hiding the slab: the collector bin becomes visible
as a solid container with a dark open interior sitting on the housing floor (L1),
and L14's bottom portal ring is exposed instead of being covered by the slab.
Pixel evidence: L1 bottom band r22 (158,110,195) → r23 (130,111,136); L14 bottom
band (121,138,151) → (184,180,175) (lit housing floor showing through).

**Fix applied:** `js/render.js` `HIDE_CHAINS = ['Collector_Base', 'LauncherHolder']`
— instances whose chain matches are added but `visible=false` (kept in the scene so
the render3d scene-graph assertions still hold; `test/raster.js` skips invisible
subtrees too). No collider exists for these, so physics is bit-identical (validation
numbers unchanged). The environmental floor is therefore the BG_New housing itself
at its extracted elevation — no fake floor plane was added (a plane at slab-top
would visibly lie: coins have no collider there and fall through).

**Honest residual:** on L7 the slab top sat exactly at the bin rim (6.98 vs 6.97), so
on that stage the slab doubled as the ground ring around the collector; with it
hidden, the ground there is the housing floor 10+ units lower (out of frame behind
the HUD in the extracted camera pose). The L14 "lowest receiving platform" is
Pusher (3) at y=4.54 — visible in frame; the portal ring is now exposed at the
bottom-left. The portal's remaining "submersion" is only relative to the old slab,
which the original does not show in that position.

## 2. Dispenser geometry

The dispenser assembly on every level is three mesh groups + 3 physics boxes:

- `CoinSpawnController/Pivot/Launcher` — the blue box: extracted `Launcher_Mat`
  **texture** (mean RGB (81,113,197) = blue; the material color is white but the
  texture is blue) — this is the original's compact blue dispenser. Kept.
- `CoinSpawnController/LauncherHolder/LauncherHolder 1` + `Launcher.001` — dark
  navy rails (Material.001 [0.094,0.068,0.256]), **no colliders**, sit behind the
  launcher — the "exposed rail/tray assembly" the original does not show. Hidden
  via HIDE_CHAINS. Diagnostic: `docs/r21-diag-norails-stage{1,7}.png`.
- `CoinSpawnController>Collider` ×3 — solid BoxColliders around the spawn point,
  **participate in physics** (spawn enclosure; L1 validation unchanged with rails
  hidden). Kept as colliders; their meshes remain as the dispenser's physical
  housing.

Physical delivery behaviour is unchanged (same validation numbers; delivery edges
untouched).

## 3. Materials and lighting

- **sRGB→linear fix**: store-shot-derived `BG_TOP` values are sRGB; they were fed
  raw into `new THREE.Color(r,g,b)` (linear working space) which washed them out.
  Now converted with `setRGB(r,g,b, THREE.SRGBColorSpace)` (three r170,
  ColorManagement on). Hex-string paths (`scene.background`, gradient texture) were
  already correct.
- **Untextured ≠ grey**: when an instance's material pid is missing from the
  extracted table, the material now falls back to the mesh's **own vertex colors**
  (`instMat` → `matFor(inst.colors)`) instead of the old flat `0xd8dce6` grey.
- **Lighting rig** (warm like the original): warm-white key `DirectionalLight
  0xfff1dc ×2.4` from the camera side with PCFSoft 2048 shadows (`radius 4`),
  hemisphere `0xfff8ff/0x7a68c0 ×1.35`, warm ambient `0xfff4ea ×0.28`, plus a soft
  warm fill from front-bottom. The extracted near-white column materials
  (CubenWall 0.77 + white textures) now read as warm white columns with soft
  contact shadows instead of flat grey/pastel. Coin faces keep emissive boost so
  they stay bright golden.

## 4. Machine effects (visual only — no collision geometry touched)

- **Portal luminous interior**: additive cyan-white disc + white core inside each
  portal ring (children of the portal viz group, facing the portal's −Z exit axis),
  pulsing scale/opacity in `updateAnimations`.
- **Fan airflow**: 4 translucent additive streak planes per fan, blown along the
  fan's wind axis (`yawDir(yaw)`), wrapping over the fan zone span, fading with
  distance.
- **Collection FX**: on each `collect` event the game calls a visual sink
  (`game.setFxSink` → `view.spawnCollectFx`): a gold bold `+N` DOM label at the
  projected collection point (rise+fade CSS animation) plus a 14-particle gold
  `THREE.Points` burst with gravity, 0.7 s life. Verified live in Chromium:
  `{collected:3, fxLabels:3, bursts:3}` captured at the first collections;
  `docs/r21-fx-collect-stage1.png`.

## 5. HUD reconstruction (from the hi-res store screenshots, re-downloaded from the
Play listing at original 1080×1920 — `re/refshots-hi/`, gitignored; mapping read
from each shot's "Stage N": 01=St1, 03=St7, 02=St10, 00=St14, 05=St5, 06=St9,
04=St15)

Original layout (store-hi-01/00 crops): top-left purple gear button; top-center
**"Stage N"** bold white over a dark-purple rounded **progress bar with gold fill
and centered white "progress / goal"**; top-right two stacked dark-purple pills
— gold **$** cash count and blue **gem** count (the original's green "+" buttons
next to them are purchase entry points → **excluded**, clean edition); bottom-left
dark pill with **gold coin icon + coin count** plus charge pips; bottom-right
**green "Coins/s $N" button** with a yellow level badge (upgrades coin value with
gems); tapping a **machine** shows a **contextual green upgrade button with $ cost
+ yellow level badge** at bottom-center (raycast on machine viz groups / dozer
plates). Implemented in `index.html` / `css/style.css` / `js/main.js`
(`refreshHud`, `refreshUpgrades`, `pickMachine`). Verified: tap on the L1 gate
shows `x2 Gate` contextual button (`docs/r21-contextual-upgrade-stage1.png`);
HUD pills/buttons confirmed present by pixel checks (top-right pill mean
(76,36,106), bottom-right green button 3741 px, bottom-left pill present).
Camera movement and gameplay are untouched (no camera/physics rewrite).

## 6. Evidence committed

- `docs/r23-stage{1,7,10,12,14}-gameplay.png` — fresh real-Chromium shots (r23 build)
- `docs/r21-diag-nobase-stage{1,7,14}.png` — Collector_Base-hidden diagnostics
- `docs/r21-diag-norails-stage{1,7}.png` — LauncherHolder-hidden diagnostics
- `docs/r21-fx-collect-stage1.png` — collection FX captured live at first collects
- `docs/r21-contextual-upgrade-stage1.png` — contextual machine upgrade UI
- `docs/compare-level{1,7,10,14}.png` — rebuilt vs the **hi-res original store
  shots** (same 1080×1920); `compare-level12.png` keeps the "no original Stage-12
  image" note
- `docs/r23-stage1-gameplay.gif` — 12 s recording (48 frames)

## 7. Known remaining gaps (honest)

- Collector bin's own materials (CubenWall_Mat 3 + inner) render whitish because
  their textures decode pale in extraction; shape/submersion fixed, exact tint not.
- Portal glow/fan streaks are procedural approximations (the original's particle
  systems aren't extracted as meshes).
- HUD icons are unicode glyphs (⚙ ◆ $ ●), not the original's image sprites; the
  original's "+" purchase buttons and any ads are deliberately absent.
- 41/109 APK materials remain untextured in extraction (now vertex-color fallback,
  not grey).
- Stage 12 still has no original reference image (emulator blocker).
