# Round 25 — save/load correctness, full-progression validation, pusher upgrades, L14 softlock analysis

Committed harnesses: `tools/r25-progression.cjs` (all-stage real-economy campaign),
`tools/r25-l14-diagnose.cjs` (L14 component diagnostics). Evidence:
`docs/r25-progression-report.json`, `docs/r25-stage14-long.json`, `docs/r26-trails-stage1.png`.

## 1. SAVE/LOAD — fixed and proven through real localStorage

**Bug**: `game.load()` restored `state` then called `loadLevel()`, which reset
`progress=0, completed=false` — reloading mid-stage destroyed accumulated progress.
The old e2e concealed this by reloading right after an advance; the old sim test
bypassed `game.load()` entirely.

**Fix** (`js/game.js`): `loadLevel(idx, keepProgress)` — `load()` passes `true` and
progress/completed survive. **Engine round-trip widened** (`js/engine.js`):
coins now serialize **angular velocity** (`avx/avy/avz`, restored via
`angularVelocity.set`) alongside pos/vel/quat/portalT/holdT; machines serialize
`pulse` (tesla), `platT/platK/lastK/platPos`, `magPos/magX/magZ` (moving magnet);
pushers serialize `t/pos/vel`.

**Tests** (`test/run-tests.js`, 43/43): new `localStorage save->load` test with a
fake localStorage — mid-stage progress 123.4, charges 7, refillTimer, machine +
pusher upgrades, live coins with nonzero angvel — all deep-equal after load, and
`progress` asserted preserved. **Browser proof** (Chromium, real localStorage):
pre-save {progress 137.5, charges 4, cash 248, `0:p0`} → reload → progress **137.5**,
charges 4, cash 248.9 (offline gain), pusher hold 0.8 (upgrade reapplied), HUD
"137 / 300". A bare fresh `index.html` crash (null world) was also fixed.

## 2. FULL PROGRESSION — 19 stages, real economy (charge cap 15, refill 1/2s, coin cap 220)

`tools/r25-progression.cjs` plays every stage with `game.drop()` only (charges
respected; cap refusals counted), buys upgrades only with earned cash/gems.
Per-stage cap 420 sim-s; stall rules recorded.

**Result: completed = Stages 1, 2, 5, 6, 7, 8, 10, 12, 13. Stalled = 3, 4, 9, 11, 14,
15, 16, 17, 18, 19.** Full table in `docs/r25-progression-report.json`.
Goal sources are explicit per stage: `store-evidenced` (St1 300, 5 720, 7 960,
9 1500, 10 2000, 14 3600, 15 3850) vs `interpolated-estimate` (all others —
LevelDatabase SO not extractable from the bundle).

Notable: Stage 9 reached 1357/1500 (92 on board) — close, cap 420 s. Stage 10
**flipped from stall to complete** after the pusher-upgrade fix below (148 losses →
14, completed in 181 s). Stages 11/15/16/18 collect **zero** — delivery paths on
those layouts don't reach the collector at all under current machine semantics
(needs per-stage investigation, next rounds). Stage 17 loses 174 (spinner/hop
flings, pre-existing). `capBlocked: []` in the 420 s runs — but see L14 below.

## 3. UPGRADE SYSTEM — pusher upgrades implemented from the APK evidence

The dump shows **39 PusherInteraction upgradableTargets** (the Stage 1 reference
indeed shows indicators beside both pushers). Implemented: pusher upgrade buttons
anchored at each tier's plate (same DOM-preserving in-place update path), per-stage
keys `levelIndex:p<tier>`, cash cost curve, persisted + reapplied on load.
Verified in browser: Stage 1 shows `x2 Gate`, `Pusher` (badge 1 after purchase),
`Pusher`; purchase → hold 1.0→0.8, restored after reload.

**Effect chosen by measurement, not guesswork**: the first attempt scaled pusher
*speed* ×1.2/level — A/B via the harness showed it is **harmful** (Stage 10:
148 lost with speed-upgrades vs 9 without; the fast plate flings coins off open
edges). Pusher upgrades therefore **shorten the back-hold** (`hold /= 1+0.25*(lvl-1)`,
more push cycles/min, same plate velocity — `engine.updatePusher` reads it live).
After the change Stage 10 completes. Machine upgrades now scale only the per-type
**primary** param (`CONFIG.machineUpgradeParams`: conveyor/fan speed, tesla
hop+shockwave, magnet pull, portal pullDuration, gate multiplier, …) — test
asserts e.g. tesla `speed` is NOT scaled and the shared layout is never mutated.
Exact per-level magnitudes live in the UpgradeStats SO (not in the dump) — flagged
as an approximation.

## 4. STAGE 14 SOFTLOCK — measured, root-caused, not papered over

`tools/r25-l14-diagnose.cjs 120 20` + long run `--stages 14 --cap 2400`:
**SOFTLOCK confirmed**: coin cap 220 reached at ~598 s, **8,690 drop refusals**,
11 collected, progress 59.6/3600, then "no collection for 120 s". Under normal
charge-limited play the board fills and progress freezes.

Component findings:
- **Portal exit trajectory is fine**: exits land on Pusher (2) tier
  (sample: exit [0.1,21.1,6.7] → land [0.07,16.45,3.53]).
- **Fan⇄Magnet oscillation is real and heavy**: of 220 on-board coins, most make
  8–14 zone transitions (max 26) between Fan(2) and Magnet(7) before escaping —
  the throughput bottleneck.
- **The pile is mostly ON Pusher (2) (168 of 220), not the block**: 14 coins rest on
  the under-tier support block `SimpleCube.006 (2)` top (y=13.19) outside all
  trigger boxes. The pusher plate (extracted h=0.6) cannot push pile layers above
  its top, so a deep pile never drains.
- **Belt path loops back**: conveyor C5 carries coins −z at 20 u/s off its z≈2 edge;
  Fan(6)'s −x wind (10 u/s) acts only ~0.28 s before the coin crosses the portal
  zone (x[-7.3,-2.3] z[-8.7,-3.2]) — many fall back into the portal and re-loop to
  the exit instead of reaching the collector mouth (x[-12.8,-7.2]).

Rejected experiments (with numbers, not applied): coin-radius zone growth
(L14 30→13 collected at validation rate), magnet without the mid-air hold
(L14 30→22). Physics invariant unchanged throughout:
**L1 339/2, L7 337/1, L10 330/10, L12 188/87, L14 30/11, breaches 0**; tests 43/43,
render3d pass, smoke ok.

**Conclusion (honest)**: Stage 14 cannot be completed under the current validated
physics — the softlock is real (cap 220 + 8,690 refused drops + zero drain).
Completing it needs a delivery-path fix on L14 (e.g. collector-side delivery edge
like the round-20 rule, or exit placement that bypasses the Pusher(2) pile) —
queued for the next round; no forces/zones/geometry were changed to force it.

## 5. Visual polish (kept minimal; physics/camera untouched)

Pooled falling-coin motion trails (capped 28 additive streaks, `updateTrails`,
purely visual — `docs/r26-trails-stage1.png`), collection FX unchanged (green +N
labels + restrained bursts). Column/coin-face/lighting from Round 24 retained.
