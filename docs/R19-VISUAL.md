# Round 19 — visual corrections (bc997c0a)

All screenshots are real Chromium (SwiftShader) renders of the actual app, 1080x1920.

## 1. Original reference images: stage mapping + emulator blocker

The Play Store screenshots were OCR-mapped to stages:

| file | stage | file | stage |
|---|---|---|---|
| store-2.jpg | Stage 1 | store-6.jpg | Stage 10 |
| store-3.jpg | Stage 5 | store-7.jpg | Stage 14 |
| store-4.jpg | Stage 7 | store-8.jpg | Stage 15 |
| store-5.jpg | Stage 9 | | |

**There is no store screenshot of Stage 12** — `compare-level12.png` previously (wrongly)
used the Stage 7 image as reference. It has been rebuilt as recreation-only with an
explicit note.

**Emulator blocker (explicit)**: this sandbox cannot run the original APK in an Android
emulator — no KVM (`/dev/kvm` absent), no emulator/system images installable (network is
restricted to apt mirrors only; package downloads for emulator images fail). Therefore no
real per-stage gameplay screenshots of the *original* exist beyond the Play Store images
above. Store images are used as the visual reference instead; comparisons are in
`docs/compare-level{1,7,10,12,14}.png`.

## 2. Stage 7 unintended geometry (guardrail + detached U-wall)

Investigated runtime object activation in the APK (`m_IsActive` per GameObject, ancestor
aware):

- `Level 7>SupportCubes>sidebarrier` (the raised guardrail beside the blue pusher) is
  **inactive in the prefab** — already dropped in round 18 (0 instances / 0 walls now).
- `Level 7>AirBlower>Base>SingleCurve.002 (4)` — the third side of the fan-base U at the
  bottom of the machine — is **inactive in the prefab** (`m_IsActive=0`), yet round 18's
  machine-variant rule force-activated it (mesh + 2 colliders). In Unity an inactive GO
  neither renders nor collides, and it is *not* part of a variant swap set (its siblings
  `SingleCurve.002` / `(3)` are active), so the runtime never activates it.

Fix in `re/unityload.py` (`active_machine_ancestor`): a prefab-inactive descendant of a
machine counts as runtime-active only if
(a) the nearest interaction-carrying ancestor is itself effectively inactive (a
runtime-toggled machine, e.g. L10's spike-trap platform carrying `SpikeInteraction` — its
whole subtree toggles on), or
(b) the interaction GO is active and has >= 2 own-inactive direct children (a variant swap
set — the multiplying gate's `Gate v2` / `MultiplyGate v1` / Option screens).

Result across all 19 levels: only gate variants, spike traps (L8/10/16), the L11 moving
platform and the L17/L18 toggle belts remain force-active; `AirBlower ... (4)` is gone
from L7/L10/L14 (mesh **and** colliders). L1 gate rods are preserved. Validation after the
change (120 s, 360 drops): **L1 339 collected / 2 lost, L7 343/0, L10 330/10, L12 15/97,
L14 0/34** — no regression (L10 losses improved 18→10). Per-coin trajectories (90 s):
L7 250/0 lost via `MultiplyingGate>ConveyorBelt>Magnet⇄Fan`, L10 246/5 via
`MultiplyingGate>ConveyorBelt>Portal>[Spike]>Fan>ConveyorBelt`.

## 3. Green ground plane removed

The green plane was `CoinCollector>SideWalls>Collector_Base` (huge ground slab) using
material `DarkGreen_Base` on L2/L7/L12/L17. It is recolored to the environment purple
(`[0.25, 0.047, 0.3725]`, same as the other levels' `Collector_Base`) in `js/render.js`,
while the functional BG_New housing colliders are untouched. Pixel check: green fraction of
`r20-stage1-gameplay.png` is 0.1 % (was a full green plane before). The remaining green in
L7/L10/L14 shots is the **collector bin** (`DarkGreen_Inner` on `CoinCollector (1)`) — the
original store shots show the same green element (green fraction 2–5 %), so it is kept as
extracted.

## 4. Camera framing

The extracted `LevelCameraBounds` carries `zoomInMarker`/`zoomOutMarker` camera poses plus
a marker quad. Measured at the extracted poses (1080x1920, fov 20):

- at **zoomOut** the marker quad ≈ screen edges and the machine fills only ~54 % width —
  this was the old framing (fit markers at 0.985, which lands at zoomOut);
- at **zoomIn** the machine fills the viewport: L7 machine = **79 % width** (Play Store
  Stage 7 shot `store-4.jpg` measures ~75 % width) with the collector shaft cropped behind
  the bottom HUD — exactly the original look ("machine fills almost the entire viewport").

`fitCameraToWorld` (`js/render.js`) now keeps the extracted view direction/fov and the
**zoomIn pose**, sliding back along the view ray only as far as needed to keep the
machine's top and sides in frame (bottom may crop behind the HUD, as in the original).
Measured machine fill after the fix: L1 51 %w × 85 %h (L1 has zoomIn == zoomOut, so it is
unchanged — faithful), **L7 73 %w × 100 %h**, L10 82 %w, L12 53 %w × 93 %h (tall tower,
pulled back to fit the top), **L14 92 %w × 100 %h**. The render3d camera test now asserts
the new contract (quat/fov match, never closer than zoomIn, machine top/sides in frame) on
all 19 levels.

## 5. Collector container geometry

Every level renders the real extracted `CoinCollector (1)` "Cube" mesh (verified: the mesh
has all six face orientations — a closed container box, not a frame) plus `Collector_Base`,
e.g. L1 box x[-0.55, 2.90] y[-9.10, 0.88] z[-2.30, 2.54]. Levels 14/15/16 additionally have
`CoinCollector (2)` (the stacked shaft). With the corrected framing the container reads as a
solid bin instead of a distant hollow frame.

## 6. Evidence committed

- `docs/r20-stage{1,7,10,12,14}-gameplay.png` — fresh real-Chromium gameplay screenshots.
- `docs/compare-level{1,7,10,12,14}.png` — side-by-side with the *correct* original store
  image per stage (12 = recreation-only, no original ref exists).
- `docs/r20-stage7-delivery.gif`, `docs/r20-stage1-gameplay.gif` — 56-frame gameplay
  recordings (real renderer, auto-advance).

## Still open (honest status)

- Stage 14 still does not reach the collector: coins stall on the Tesla-Base lid in the
  tesla zone and the bottom In Portal is buried (sunken lower section). Deferred until the
  original environmental floor placement is determined (needs the running original —
  blocked by the emulator limitation above).
- Stage 12: 15 collected / 97 lost at 120 s (unchanged by this round; the losses come from
  the round-16/18 layout wall-visibility rules, proven by bisect in R18-DISPENSER.md — old
  engine + new layouts gives 18/91).
- No original Stage 12 reference image exists (see §1).
