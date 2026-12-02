# Round 18 — dispenser delivery & runtime-activation-correct geometry

## What was wrong (measured, not assumed)

Per-coin trajectory traces (single coin from the dispenser spawn, `tools/r18-trajectories.cjs`)
showed coins on stages 7/10/14 never leaving the dispenser assembly:

1. **Machines acted in a tall column around their node** (`c.y` within `m.y ± [5,8]`),
   so a conveyor belt accelerated coins flying 5+ units *above* it (the belt B zone
   dragged coins sideways off the tier before they landed), and the magnet caught coins
   high above its trigger box. The APK's interaction components use
   OnTriggerStay/OnCollisionStay with the collider itself — the zone is the collider's
   own box. Fixed: machines act only inside their collider's y-band
   (`box.minY-1.5 .. box.maxY+0.8`).
2. **Magnet never released**: the APK's MagnetInteraction cycles
   attractionDuration(2s) → slide/hidden(3s). Our magnet attracted forever, pinning
   coins at the attraction point mid-air (hover: downward velocity was zeroed while
   "held"). Fixed: on/off cycle implemented; coins are released when the magnet hides.
3. **Portal ejected along the exit node's local +Z** — both L10/L14 exit markers sit at
   the FAR edge of the target tier, so +Z ejected coins off the machine (all lost).
   Fixed: exit ejects along local -Z (`yawDir(exit.yaw+180)`), same axis sense as the
   conveyor's `direction==2`; coins land back on the tier.
4. **Conveyor kept the coin's perpendicular velocity** when leaving the belt, so coins
   slid diagonally off belt ends (L10: landed on the collector rim, rolled out, lost).
   Unity's ConveyorBeltInteraction assigns the full horizontal velocity
   (`new Vector3(dir.x*s, vy, dir.z*s)`). Fixed: belt approaches belt speed along its
   axis AND zeroes the perpendicular horizontal component.
5. **Fan levitated**: the old `vy += speed*3*dt` pinned coins at the top edge of the
   trigger band against gravity (coins hovered forever — the L7 "stuck mid-air").
   Fixed: horizontal blast along the blower's local -Z (rotor discs face -Z; the
   collector/portal is always on that side on every level), wind speed capped
   (`p.speed*0.1` approach), small lift < gravity.
6. **Chute/slide trimeshes were grippy** (friction 0.55) so coins stuck on chute rims.
   Fixed: real trimesh chute/belt surfaces (meshRef) get friction 0.05; box walls keep
   0.55 (low friction on box side walls measurably increased settled pile overlap on
   L1: settledPair 0.088 → 0.158, so it is deliberately scoped to trimesh surfaces).

## Wall-variant resolution (runtime activation), in re/gen_layouts.py

- `World.eff_active(go)`: a GameObject is active only if it AND all ancestors are
  (m_IsActive is per-GO). This drops prefab-inactive clutter (L7's `sidebarrier`
  guardrail + detached U-wall cubes at the bottom right — 0 instances/0 colliders now).
- `World.eff_active_or_machine_variant(go)`: inactive *variant* children of an ACTIVE
  interaction machine (e.g. the gate's `Gate v2` rods) are switched on at runtime —
  kept. Evidence: store screenshots show the gate posts; the gate-rod collision test.
- Tall inactive tier walls: kept as `runtimeWall` on lateral edges (L4 Pusher (2) maxX
  needs its retaining wall — the perimeter test fails without it), EXCEPT when the
  edge is a delivery opening: a conveyor/portal zone within 0.6 of the edge plane,
  above the floor, with span overlap (L7 Pusher (3) maxX is fed by belt B — the tall
  wall there is correctly absent, coins fall over the low active guardrail).
  `test/render3d.test.mjs` exempts exactly those belt/portal-delivery lateral edges
  from the coverage assertion (computed from the extracted machine zones); every other
  edge still requires continuous signed-distance coverage, and the mutation test
  (displace a wall outward → must fail) is unchanged.

## Validation (identical seeded workloads, `tools/r17-validate.cjs --engine rapier`,
## 120 s, one drop every 20 ticks = 360 drops/stage)

| stage | round-17 committed | round 18 (this) | lost before → after |
|-------|-------------------|-----------------|----------------------|
| 1     | 345 collected / 2 lost | 339 / 2      | unchanged (no regression) |
| 7     | 0 / 353 (broken)       | 344 / 0      | fixed |
| 10    | 0 / 353 (broken)       | 325 / 18     | fixed |
| 12    | 42 / 106 (old layouts) | 15 / 97      | engine-neutral vs same layouts (18/91); the delta vs the committed run comes from the round-16/18 wall-visibility rules, not this round's engine changes; losses improved |
| 14    | 36 / 275               | 0 collected / 37 lost / 219 on-board | dispenser→belt→tier→lower-section traversal works (trajectories below); the final portal→collector leg is blocked by the known buried bottom portal / ground-plane elevation — explicitly the next round's item |

Per-coin routes (`node tools/r18-trajectories.cjs 1,7,10,12,14 90 20`, 270 drops/stage):
- L1: `MultiplyingGate | tiers 0,1 | collected` — 251/270 collected, 2 lost.
- L7: `Gate → ConveyorBelt → (Magnet ⇄ Fan) → collected` — 249/270 collected, 0 lost.
- L10: `Gate → ConveyorBelt → Portal → [Spike] → Fan → ConveyorBelt → collected` —
  246/270 collected, 5 lost. Full machine traversal, per-coin.
- L12: coins reach tier 0 via gate/tesla; pile there (known stage-12 issue).
- L14: `Gate → ConveyorBelt → TeslaCoil → Fan/Magnet loop` on the lower section;
  portal leg deferred (buried portal).

Physics perf at maxCoins (~218 coins on board): 550–840 ms per sim-second in Node
(see harness output), zero breaches everywhere.

## Tests

- `node test/run-tests.js` — 39/39 pass (incl. perimeter mutation check, BG housing,
  enclosure under Rapier with Rapier contact manifolds, gate rods solid).
- `node --test test/render3d.test.mjs` — pass (bbox-vs-AABB all 19 levels, perimeter
  coverage with delivery-edge exemption, wall↔mesh goPid correspondence).
- `node test/smoke.js` — pass.
- Fan test updated to the corrected semantics: horizontal blast along the blow axis,
  and explicitly NO levitation (the old strong lift was the pinned-coin defect).

## Known remaining (unchanged / next round)

- Stage 12 spinner→tier throughput and Stage 14's sunken lower section / buried bottom
  portal (original environmental floor placement) — next iteration, per instructions.
- Emulator comparison: no Android emulator is available in this sandbox (no KVM/
  system images, network restricted to package mirrors) — original-APK gameplay
  screenshots of each stage could not be captured; store screenshots from the Play
  Store listing were used as the reference instead. Blocker reported explicitly.
