# Rapier vs cannon-es benchmark (round 13)

Investigation requested in review round 13: Rapier natively supports cylinder–trimesh
(parry), the combination that forced a custom narrowphase in cannon-es. Benchmark:
`tools/rapier-benchmark.cjs` (run with `npm install @dimforge/rapier3d-compat` in a
scratch dir, then `NODE_PATH=<scratch>/node_modules node tools/rapier-benchmark.cjs`),
using the real extracted geometry (`js/config.js` LEVELS, `js/meshlib.js` MESH_LIB).
Rapier 0.21.0 (`@dimforge/rapier3d-compat`), Node 22, same machine.

## Prototype A — Level 1 dense pile
All extracted L1 wall colliders + tier floors as cuboids, kinematic pusher plate +
DozerWall (`kinematicPositionBased`), 96 cylinder coin drops over 40 s, coin colliders
`cylinder(H/2=0.0795, R=0.4338)`, gravity 98.1, timestep 1/240 ×4 per 1/60 frame.

| metric | Rapier prototype | current cannon-es engine (same scenario, test suite) |
|---|---|---|
| wall time (40 s sim, ≤150 coins) | **3.07 s** | **~12.7–13.3 s** (≈4.2× slower) |
| max transient pair overlap (metric `min(2R-dh, H-|dy)`) | 0.1589 | 0.154–0.158 |
| wall breaches / fall-through | n/a (no classifier in prototype) | 0 / 0 (enclosure test) |
| collected in 40 s | 2 (see caveat) | 27–38 |

Caveat: the prototype sets only `setNextKinematicTranslation` (no kinematic velocity),
so the pusher does not sweep coins off the edge — its collected count is a prototype
artifact, not a collision verdict. Pair-overlap and perf are comparable/valid.

## Prototype B — Level 12 curved chute as a native trimesh collider
The real `SingleCurve.002` middle-chute mesh (20 world triangles) as a Rapier
`trimesh` collider, 20 coins dropped on the high end, 10 s, timestep 1/240 ×4.

- **15–16 of 20 coins end resting on the mesh at exactly surface + H/2** (y = −7.22 vs
  chute surface −7.30): cylinder-vs-trimesh contact holds with no custom code.
- **9–10 of 20 slid into the low-z half** of the curved chute within 10 s: delivery along
  the curved slide works natively.
- wall time: 0.11–0.27 s for the 10 s sim.
- (measured "pen" in the prototype is center-distance-based and overcounts for flat
  discs; the resting height above is the meaningful number)

## Verdict

Rapier is **~4.2× faster** on the dense L1 pile with comparable pair overlap, and it
handles **cylinder–trimesh natively and correctly** (the case that forced the custom
`cylinderTrimesh`/position-phase machinery in cannon-es), plus exact convex
cylinder–cylinder contacts (our `cylinderCylinder` disc rule is an orientation-blind
approximation — coins that tumble get inexact contacts). Migrating the physics core to
Rapier is the recommended next step; it is a major engine-core rewrite (bodies, kinematic
assemblies need `setNextKinematicVelocity`, machines/portals/save/load/trajectory all
keyed to the current body API), so it was benchmarked, not done blind, in this round.
Known migration costs: full-3D tumbling coins (the flat-disc stacking harness assumptions
change), and re-bridging every machine interaction.
