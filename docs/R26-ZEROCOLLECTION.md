# Round 26 — zero-collection stages (11, 15, 16, 18), Stage 14 bottleneck, progression harness

All numbers are from committed, reproducible tools (run them yourself):

- `node tools/r26-zerocollection.cjs 11,15,16,18 90 20` — per-coin route tracing (zone visits,
  end state, loss positions), 90 s sim, drop every 20 frames, seeded RNG.
- `NODE_PATH=/tmp/rapier-bench/node_modules node tools/r17-validate.cjs --levels 1,7,10,12,14,19 --seconds 120 --dropEvery 20`
  — physics invariant on the known-good stages.
- `node tools/r26-progression.cjs ...` — full progression harness (see below).
- `node tools/r26-heightmap.cjs <level> [step] [zmin,zmax,xmin,xmax] [probes] [originY]` — analytic
  heightmap from the exact colliders.

## Results (90 s, 270 drops each, seeded)

| stage | before R26 | after R26 | dominant route after |
|-------|-----------|-----------|----------------------|
| 11    | 44/169 (partial) | **75/123** | Gate → Mover(plate, tips at drop point) → Fan → Magnet → Portal → belt → collector |
| 15    | 0/0 stall | **121/25** | Gate ⇄ Magnet (pulls across Pusher(1) maxX edge) → pusher → collector |
| 16    | 0-2 collected, 217 stuck | **111/44** | Gate → MovingMagnet (carries coins along Points path, releases at drop point) → slide plat → $gate → belt → Portal → tesla → fan → collector |
| 18    | 0/179 | **235/10** | dispenser x-mirrored to the gate side; chute walls mirrored with it |

Physics invariant preserved (120 s): L1 339/2, L7 339/1, L10 263/83, L12 188/87 (breaches=0 everywhere).

## Root causes found and fixed (all extracted-data-driven, no zone inflation, no physics rewrite)

1. **Mover path/head export (L11, L16, L19)** — `re/gen_layouts.py` now matches the `Points`
   node to the mover by *descendant* rule (`/Level 19/MovingMagnet/Points` owns
   `.../JunkyardMagnet/JunkyardMagnet`, two levels deeper — the old father-name match missed it),
   and exports the moving magnet's trigger box **with its `m_Center` offset** (the APK's
   `triggerCollider` PPtr resolves to the Cylinder's trigger BoxCollider, whose center sits
   1.45 world units *below* the attractionPoint — the old export used the node origin).
   `head = {off, half}` = trigger-box center − path point, half extents ×S.

2. **Mover drop-point tip** — the APK's `MovingPlatformInteraction`/`MovingMagnetInteraction`
   field docs (global-metadata.dat): *"Z rotation (degrees) the platform tips to at the drop
   point ... It tips to this, holds, then returns to the drop point's own Z before travelling
   back"* and *"grip ... Switched off while the platform tips so coins slide off"*.
   `dropPointIndex = -1` is the C# "from the end" convention → last point. The engine now tips
   at the drop point (tilt → hold → untilt, mover pinned there), releases the grip while tipped,
   and slides platform coins downhill with a friction-limited, speed-capped slide
   (L11: they fall straight off the plate end into the fan zone z[-8.3,-2.7], which fully covers
   the plate end z[-7.4,-4.0]). The moving magnet releases (no attraction/grip while tipping) so
   carried coins drop at the drop point onto the slide plat (L16) instead of being flung.

3. **Grip double-application bug** — the mover grip did `position += vel*dt` AND
   `velocity = vel`; Rapier's integrator adds `velocity*dt` again, so carried coins moved ~2×
   and slid off the plate edge mid-travel (all 8 test coins lost on L11). Now velocity-only.

4. **L15 magnet delivery edge** — the round-18 delivery-edge wall rule now also treats
   `Magnet` zone boxes as delivery zones (round 26), so the tall inactive variant walls on
   Pusher (1)'s maxX edge (`SideWallCurve (1)`, `SingleCurve.002 (2)`) drop: the magnet pulls
   coins off the upper block across that edge onto the pusher. `test/render3d.test.mjs` mirrors
   the same rule for its perimeter assertion.

5. **L16 belt-output walls** — top-level own-INACTIVE walls (`ownActive=False`, reaching the
   layout only via the machine swap-set rule) sitting at a **conveyor belt's output face**
   (within 0.6 of the box face on the carry axis, rising into the belt's band) are dropped with
   their mesh instances (`droppedWallGoPids` → gen_js2). On L16 the Tesla Base (1) chamber's
   north wall `SingleCurve.002 (1)` (y to 26.76) and the `SideWallCurve` lip blocked belt M10's
   -z output, so belt-carried coins jammed at z=-7.85 forever. Only L16 and L19 had such walls;
   L19's two walls are at its belt output face by the same rule. Own-active walls are never
   dropped; tier-wall rules unchanged (L14/L12/L7/L10/L1 wall sets identical to round 25).

6. **L18 dispenser mirror** — the spawn assembly sits x-mirrored in the scene (dump x -0.475);
   the engine spawns at +4.75 and the chute `Collider` walls mirror to x[3.89,5.61] with it.

## APK field docs used (global-metadata.dat tooltips, quoted)

- MovingPlatform: stayDuration is the `Machine_MovingPlatform` upgrade track; dropTiltZ/tilt/
  hold = the drop-point tip; grip "switched off while the platform tips".
- Portal: `duration` (visible+active seconds) is the `Machine_Portal` upgrade value;
  out-portal ejects along the exit node's local up preserving incoming speed.
- TeslaCoil: shockwave strength = the `Machine_TeslaCoil` upgrade value (→ `shockwaveMultiplier`).
- Fan/ConveyorBelt: `speed` ("Change at runtime via the Speed property (e.g. from an upgrade)").
- Magnet: attractMultiplier is "**no longer driven by upgrades**" → the magnet track instead
  shortens `hiddenDuration`; pusher upgrade = `BackHoldDuration` (speed scaling was measured
  harmful in round 25 A/B and is kept out).
- Cost: "ComputeBaseUpgradeCost ... **doubled once per tier** already bought" → `machineCostMult = 2.0`.
- Coin Rigidbody: `m_LinearDamping = 5.0`, `m_AngularDamping = 0.5` (extracted; NOT applied —
  see "Rejected experiments").

`js/config.js` `machineUpgradeParams` now follows those docs:
`ConveyorBelt/Fan: [speed]`, `TeslaCoil: [shockwaveMultiplier]`, `Portal: [duration]`,
`MovingPlatform: [~stayDuration]`, `Magnet: [~hiddenDuration]`, `MovingMagnet: [~stayDuration]`,
`machineCostMult: 2.0`. Gates/DollarGate/Spike/Laser are not in the APK's
`InteractorUpgradeControllerRegistry` (115 controllers: Portal 10, Pusher 39, TeslaCoil 9,
ConveyorBelt 27, Fan 20, Magnet 6, MovingMagnet 2, MovingPlatform 2) and are rejected by
`upgradeMachine` (`upgradableTypes`).

## Stage 14 (goal 3600, store-evidenced)

Trajectories (`tools/r18-trajectories.cjs 14 90 20`): the delivery route
Gate→ConveyorBelt→TeslaCoil→Fan⇄Magnet→Portal works — coins reach the Portal — but then pile
on Pusher (2) (x[-2.51,4.61] z[1.91,6.91], pushes -x onto the belt x[-7.07,-2.60] y≈13.4 that
leads to the collector x[-12.8,-7.2] z[-3.3,2.4]). 120 s validation: 18 collected / 36 lost /
220 on board (coin cap). This is the round-24-documented Pusher (2) pile + dead support strip;
collections continue (so it is progressing, not a permanent stall), but the cap saturates.
The portal itself was verified functional by a direct drop test (teleports to the exit
[0.1,21.12,6.66] → falls onto Pusher (2)). Remaining losses exit at minX (off the -x side).
Not resolved this round — see "Open issues".

## Rejected experiments (with numbers)

- **Coin linear damping 5.0 (extracted from the APK Rigidbody)**: applied globally, it
  regressed the working stages — L15 121→0, L16 111→0, L18 235→78, L12 188→139 with the coin cap
  saturated (onBoard 220) everywhere, because our coin-coin/pusher tuning was built around
  undamped falls. Reverted. L16's magnet-catch therefore works only for coins that are still
  slow enough when the head box sweeps over them (the rest land on the block; the block's -x
  edge is open for z>2.01 so the magnet drags pile-top coins off onto the slide plat).
- Global reverts of the activation rules were tried in round 20 and broke L1 enclosure
  (37/39); the current rules are kept.

## Progression harness — `tools/r26-progression.cjs`

- Classification: `completed` / `timeout-progressing` (still collecting at the sim cap —
  e.g. Stage 9 at 90.5% with 0 losses is NOT "broken" just because the test expired) /
  `no-collection-stall` / `cap-softlock` (cap reached + no collection for 120 s).
- Isolated mode (default): every stage with documented starting resources
  (charges = spawn.maxCharges = 15, cash = 0, gems = 0, upgrades = {}, progress = 0),
  `freezeLevel` set so completion is observable.
- `--campaign`: one sequential run, no freezeLevel — `tick()` auto-advances only on
  completion, records segmented by `levelIndex`, so the campaign **cannot advance past an
  incomplete stage** (it halts there and reports it).
- `--seeds N` deterministic LCG seeds; `--noupgrades` A/B; `--tapHz 2` realistic tap-throttled
  drop attempts with refused attempts counted (noCharge / coin-cap), not per-frame.
- Per-stage L14-style saturation metrics: `maxOnBoard`, `timeAtCap`, `capRefusals`.
- Reports: `docs/r26-progression-report.json` (isolated, 2 seeds),
  `docs/r26-progression-noupgrades.json` (A/B), `docs/r26-campaign-report.json` (sequential).

## Test status

`node test/run-tests.js` → 45/45; `node --test test/render3d.test.mjs` → pass (perimeter +
wall/mesh goPid correspondence, now with Magnet delivery edges);
`node test/smoke.js` → ok (60 s, reaches stage 3, 0 breaches).

## Open issues / honest discrepancies

- L14 still saturates the 220-coin cap (18 collected / 36 lost at 120 s); the Pusher (2) pile
  and the fan⇄magnet loop remain the bottleneck. Not fixed this round; no zone inflation or
  teleport hacks were used.
- L11/L15/L16/L18 still lose coins off open edges (L11 123, L15 25, L16 44, L18 10 per 90 s);
  collection is sustained and nonzero, but the loss rates are reported, not hidden.
- L19: 2 collected / 304 lost at 120 s (its two belt-output walls dropped by the shared rule;
  L19 was already ~1/22 at round-25 layout, so this is not a regression, but it is also not
  fixed — it is not one of the four zero-collection stages).
- Stage 12 has no store reference image; its goal (and others without one) are flagged
  `interpolated-estimate` vs `store-evidenced` in the harness reports.
- GIF recorder crashed under parallel harness load this round; evidence this round is
  screenshots (`/workspace/vibe-inspect/r26fix-l{11,15,16,18}.png`), trajectory logs and the
  JSON reports.
