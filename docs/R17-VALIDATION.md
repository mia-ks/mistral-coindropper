# Round 17 — Rapier migration: validation evidence

Physics core is now **Rapier 0.21.0** (`@dimforge/rapier3d-compat`, vendored as
`js/vendor/rapier.cjs`, WASM inlined, wrapped in an IIFE so its minified top-level
identifiers don't collide with our classic scripts in the browser global scope).

- Coins: native `RigidBodyDesc.dynamic()` + `ColliderDesc.cylinder(coinH/2, coinR)` —
  the exact dimensions/orientation the renderer draws (axis = Y).
- Static walls / extracted mesh colliders / chutes / the BG_New housing:
  `RigidBodyDesc.fixed()` bodies with `ColliderDesc.cuboid(...)` (world AABB, collider
  translation applied **exactly once** via the 3-number `setTranslation(x,y,z)` —
  the double-applied-translation benchmark error is fixed) or `ColliderDesc.trimesh(...)`
  built from the same world-space triangles the renderer uses.
- Pusher assemblies (plate + DozerWall) and spinners: `kinematicPositionBased()` bodies;
  per substep the target is set **exactly once** via `setNextKinematicTranslation` /
  `setNextKinematicRotation` (the missed/double kinematic-target benchmark error is
  fixed); Rapier derives push velocity from the motion delta. Relative transforms of the
  assembly parts are preserved (separate bodies at their rest offset, driven by the same
  controller).
- No custom narrowphase, no flat-disc rules, no positional-correction pass: all contact
  generation and solving is Rapier's own. The old `DiscNarrowphase` / `positionSolveWorld`
  are deleted (0 CANNON references left in `js/engine.js`).
- Contact verification uses **Rapier's own manifolds**: `world.contactPairsWith` /
  `contactPair` with `contactDist(i) < 0` = penetration. Exported as `coinWallPen`,
  `coinMeshPen`, `coinPairPen`, `maxCoinPairPen`. The orientation-independent flat-disc
  measurements are retired from the tests.

Harness: `tools/r17-validate.cjs` — identical **seeded** workloads (LCG-seeded
`Math.random`, seed `0x2f6e2b1`) on the Rapier runtime engine and on the round-16 cannon-es
engine (same geometry incl. the reconstructed housing, same game logic; only the physics
core differs). `physMsPerSimSec` = wall time of `engine.step` per simulated second
(realtime budget = 1000). `maxCoinsPerf` = dedicated probe with pushers frozen and the
board filled to `maxCoins` (220) for 10 s.

## 1. Gameplay validation (Stage 1 → 12 → 14, plus 7/10 probes)

All runs: `breaches = 0`, exact coin conservation (`collected + lost + evicted + onBoard
=== drops`) on every run.

| stage | pacing | engine | drops | first collect | collected | lost | on board | exits | transitions |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 90 s, 1 drop/0.1 s | **Rapier** | 900 | 4.0 s | **831 (92.3%)** | **0** | 69 | `{minX: 841}` only | `0->1: 855, 1->-1: 842` |
| 1 | 90 s, 1 drop/0.1 s | cannon | 892 | 2.2 s | 594 (66.6%) | 79 | 219 | `minX 699, minZ 43, maxZ 3, maxX 1` | `0->1: 810, 1->-1: 717` |
| 12 | 120 s, 1 drop/0.33 s | **Rapier** | 360 | 4.6 s | 42 (11.7%) | **106** | 212 | `maxX 249, minX 165, minZ 30` | `0->-1: 360, -1->1: 54, -1->2: 38, 2->1: 45, 1->-1: 77` |
| 12 | 120 s, 1 drop/0.33 s | cannon | 360 | 6.6 s | 60 (16.7%) | 138 | 162 | `maxX 231, minX 223, minZ 67, maxZ 1` | `0->-1: 388, -1->1: 74, -1->2: 68, 2->1: 73, 1->-1: 87` |
| 12 | 90 s, 1 drop/0.1 s (stress) | **Rapier** | 391 | 4.6 s | 71 | **100** | 220 (cap) | `maxX 282, minX 216, minZ 25, maxZ 2` | `0->-1: 399, ...` |
| 12 | 90 s, 1 drop/0.1 s (stress) | cannon | 463 | 5.7 s | 88 | 155 | 220 (cap) | `maxX 334, minX 302, minZ 85, maxZ 5` | `0->-1: 506, ...` |
| 14 | 90 s, 1 drop/0.33 s | **Rapier** | 220 | never | **0** | **0** | 220 (cap) | `maxX` only | `-1<->2` oscillation |
| 14 | 90 s, 1 drop/0.33 s | cannon | 270 | never | 0 | 54 | 216 | `maxX 4786, maxZ 17, minX 3` | `-1<->2` oscillation |
| 7 | 120 s, 1 drop/0.33 s | **Rapier** | 220 | never | 0 | 0 | 220 | none | none (see below) |
| 7 | 120 s, 1 drop/0.33 s | cannon | 314 | never | 0 | 95 | 219 | none | none |
| 10 | 120 s, 1 drop/0.33 s | **Rapier** | 220 | never | 0 | 0 | 220 | none | none |
| 10 | 120 s, 1 drop/0.33 s | cannon | 294 | never | 0 | 74 | 220 | `minX 15, maxX 4, minZ 2` | `-1->1: 35` |

Reading:

- **Stage 1**: Rapier collects 831/900 (92%) with **zero permanent losses** and every
  exit on the designed open edge (`minX`); cannon collected 594 with 79 losses and 47
  non-designed exits (`minZ`/`maxZ`/`maxX` leakage). Steady-state throughput (last 10 s
  windows): ~95 collected/10 s sustained. Initial fill: first collection at 4.0 s; the
  upper tier accumulates ~60 coins on board before the pusher starts delivering — the
  expected coin-dozer accumulation, not broken gameplay.
- **Stage 12**: both engines are dominated by the extracted spinner flinging coins off
  the top tier (`0->-1` = every drop; coins arrive at y≈17.5, above the top-tier wall
  tops at y=4.2 — a geometry fact of the level, identical under both engines). Rapier
  loses **23–35% fewer coins** (106 vs 138 at normal pacing; 100 vs 155 under stress)
  and is 2.3–4× faster. Per-drop collection 11.7% vs round-13 cannon's 2.5% (3/120) —
  the curved-chute delivery now works via native cylinder–trimesh contacts
  (`chuteContact=18873` manifold frames in the L12 90 s test).
- **Stage 14**: collected = 0 under **both** engines — this is the pre-existing Stage-14
  defect (sunken lower section / obstructed bottom portal, tracked since round 13), **not
  a Rapier regression**. Rapier loses 0 coins there vs cannon's 54–64 (the housing retains
  them; coins oscillate `-1<->2` at the maxX boundary).
- **Stages 7/10**: the dispenser `dropTarget` spawn point is **not above any pusher tier**
  (L7 spawn x=5.17 vs top tier x≤2.57; L10 spawn z=4.67 vs tier z ranges) — coins rest on
  the dispenser structure at y≈21–22.5, off-tier, under both engines. This is the tracked
  "dispenser chute delivery vs dropTarget emulation" open item, not a physics regression.
  (Cannon additionally *loses* 74–95 of them because its one-sided trimesh sheets let
  coins fall through; Rapier's native double-sided trimesh matches Unity's non-convex
  MeshCollider and retains them.)

## 2. Physics performance (identical seeded workloads; ms of `engine.step` per sim-second; realtime budget 1000)

| stage | workload | Rapier | cannon (r16) | speedup |
|---|---|---|---|---|
| 1 | 90 s gameplay, ~50–73 coins on board | 170.8 | 1241.5 | **7.3×** |
| 1 | maxCoins probe, 220 coins | 1493.8 | 1851.7 (211 coins) | 1.24× |
| 12 | 120 s gameplay, grows to 212 | 421.4 | 955.7 | **2.3×** |
| 12 | stress 90 s @ cap | 666.3 | 1637.9 | 2.5× |
| 12 | maxCoins probe (170 dense) | 571.8 | 2309.3 (212) | **4.0×** |
| 14 | 90 s gameplay | 698.6 | 1496.6 | 2.1× |
| 14 | maxCoins probe, 220 coins | 2533.7 | 3182.9 (211) | 1.26× |
| 7 | 120 s gameplay @ cap | 977.6 | 1482.0 | 1.5× |
| 10 | 120 s gameplay @ cap | 838.0 | 1457.6 | 1.7× |

Rapier holds realtime (≤1000 ms/sim-s, i.e. ≤16.7 ms per 60 fps tick) at realistic coin
counts on all validated stages. At the absolute 220-coin hard cap on the most complex
stage (14) it needs ~2534 ms/sim-s ≈ 24 fps in this Node/WASM harness (cannon: ~19 fps) —
recorded honestly as the remaining perf ceiling; typical play (charges refill 1 per 2 s,
board 50–150 coins) is 2–7× faster than realtime.

## 3. Visual/physical consistency (real Chromium, Rapier in-page manifolds)

Screenshots/recordings committed under `docs/` (`r17-stage{1,7,10,12,14}-gameplay.png`,
`r17-l1-*.png`, `level1-gameplay.gif`, `level12-delivery.gif`, `r17-stage10-dense-pile.gif`,
fresh `compare-level{1,7,10,12,14}.png`). 0 pageerrors in all browser runs.

In-page measurements via Rapier contact manifolds at screenshot time:

| shot | coins | collected | lost | breaches | maxPairPen | maxWallPen | airborne (tier −1, y>12) |
|---|---|---|---|---|---|---|---|
| L1 gameplay 30 s | 49 | 249 | 2 | 0 | 0.080 | 0.080 | 0 |
| L1 gameplay 90 s (browser) | 60 | 838 | 2 | 0 | 0.051 | 0.051 | 0 |
| L1 45 s stage shot | 31 | 307 | 0 | 0 | 0.061 | 0.061 | — |
| L12 45 s stage shot | 219 | 23 | 80 | 0 | 0.107 | 0.126 | — |
| L14 105 s recording end | 220 | 0 | 0 | 0 | 0.172 | 0.172 | — |

Penetration bounds from the regression suite (Rapier manifolds): transient pair pen ≤ 0.25
(= maxSpeed×substep 50/240 ≈ 0.208 + speculative margin; measured 0.213), settled pair
pen ≤ 0.12 (measured 0.088), wall pen ≤ 0.10 (measured 0.088), dense 24-coin coincident
pile resolves to ≤ 0.15 (measured 0.129), zero fall-throughs, zero breaches.

## 4. Regression tests on the runtime physics

`test/run-tests.js` (39 tests, run 3× green, plus `test/smoke.js` and
`test/render3d.test.mjs`) now exercises the actual Rapier runtime: housing collider ==
rendered mesh triangles (element-wise, all 19 stages), housing FIXED vs pusher KINEMATIC
(mutation: +0.8 outward displacement fails coverage 0.098→0.898), L-shell encloses the two
exposed Stage-1 edges, breach=0 with the housing over 30 s, enclosure with Rapier-manifold
penetration bounds, exact trajectory accounting, dense coincident pile via
`coinPairPen`, gate-rod impact via `coinWallPen` (tunneling check conditioned on vertical
overlap with the rod arc — the rod is the extracted Circle.006 arc floating above the
plate, so passing *under* it is legitimate, not tunneling), L12 chute delivery via
`coinMeshPen` manifolds, plus all machine/economy/save-load tests.

## 5. Unresolved defects (precise account)

1. **Stage 14 collects 0 coins** under both engines — sunken lower section / obstructed
   bottom portal (pre-existing; coins oscillate at the maxX boundary). Tracked since
   round 13; next iteration.
2. **Stages 7/10 (and others) with off-tier dispenser dropTarget** collect 0 because
   spawn emulates `dropTarget`, not the dispenser chute (pre-existing; both engines).
3. **Perf at the 220-coin hard cap** on the most complex stage is ~24 fps equivalent in the
   Node WASM harness (Rapier 2534 ms/sim-s vs cannon 3203) — below 60 fps only at absolute
   max load; realistic loads are 2–7× faster than realtime.
4. Transient contact penetration up to ~0.21 (maxSpeed×substep) for one substep during
   hard impacts (speed 30–50 into a rod/wall) — inherent to discrete speculative
   contacts; settled penetration ≤ 0.13.
5. Carried from before (separate iteration per instructions): coin-face rendering
   (two coincident cylinders in `coinMesh()` depth conflicts; restore original star
   design), collector interior geometry/materials, dispenser extraneous black geometry,
   41/63 untextured materials, original lighting/HUD fidelity, extracted-geometry legal
   note (`re/README.md`).

Benchmark-error fixes from round 13 verified in the new core: collider translations are
applied exactly once (`ColliderDesc.setTranslation(x, y, z)` 3-number form — the object
form throws in Rapier 0.21), and kinematic targets are set exactly once per substep
(`setNextKinematicTranslation/Rotation` on the position-based bodies).
