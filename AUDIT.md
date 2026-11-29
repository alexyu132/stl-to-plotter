# Code cleanup audit

Audited 2026-11-29 while splitting the original single-file build
(`index.html`, one commit `62a4fd4`) into ES modules. The audit covers the
app code only — `vendor/three.r128.min.js` is vendored third-party code and
was not touched. Every fix below is covered by `npm test` (64 tests) and/or
the browser smoke test (`npm run smoke`).

Severity: **high** = would bite the next edit or already caused a bug;
**medium** = real duplication or confusion, low risk today; **low** = polish.

## Fixed

| # | Finding | Location | Severity | Fix |
|---|---------|----------|----------|-----|
| 1 | The fit step was written out three times: `renderFast2D`, `paperFit` (GL), and `computePaper` (stage 2) each had the same `if (fitRequested) { … } else if (autoFitScale) { … }` block. Any change to fit semantics had to land in three places — and the perspective-zoom bug (finding 8) lived in exactly this shared logic. | `js/render.js`, `js/stage2.js` | high | Extracted `applyFit(state, fit, autoFitScale)` in `js/paper.js`; all three call sites use it. |
| 2 | The fit-distance formula `radius / tan(fov/2) * 1.15` was duplicated in the FOV handler and in model loading, with `1.15` as an unexplained magic number. | `js/ui.js` (was two sites) | medium | Extracted `fitDistFor(model, fovDeg)` in `js/camera.js` and `FIT_DIST_FACTOR = 1.15` in `js/constants.js`; both call sites use it. The test helper used to carry a third copy — it now re-exports the real function. |
| 3 | The HLR + cleanup math existed twice: once in the main-thread app code and once in the `<script type="text/worker">` block, differing only in formatting and async chunking. A fix to one copy would silently not apply to the other. | original `index.html` scripts 2 + 3 | high | Shared modules `js/hlr.js` and `js/cleanup.js`, used by both the main-thread fallback and the real module worker `js/stage2-worker.js`. The worker is no longer a Blob URL — it is a real file. |
| 4 | `BED_W` / `BED_H` were mutable variables swapped by the landscape/portrait toggle, so a landscape export had X up to 140 mm on a physical bed 118 mm wide — plotting it stalled the plotter. Toggling also recomputed stage 2 and scrambled lines. | original toggle code | high | The bed is now constants `BED_W = 118`, `BED_H = 140` (`js/constants.js`). The toggle is display-only: a projection in `js/paper.js` turns the preview 90°, no refit, no recompute, and the SVG export is byte-identical in both views (locked by `tests/paper.test.mjs`). |
| 5 | SVG layers were ordered by `Object.keys(layers).sort()` — lexicographic on tool ids. That happened to match T0–T7, but any custom tool id (e.g. T10) would have sorted before T2. | original export code | medium | Layers are now emitted in tool-list order (`js/export.js`), which is also the order the Tools panel shows. |
| 6 | The stage-1 GL wireframe material was created with a hardcoded `0x2c2d30` (BIC black) while the header comment said "silhouette pen colour" and `renderFastGL` already overwrote the colour from the silhouette tool every frame. The hardcoded value was dead on arrival and would have misled the next edit into thinking the preview colour was fixed. | `js/render.js` `buildGLLines` | low | The material is now created with the silhouette tool's colour (`toolFor(state.tools, S.penFor, "silhouette")`); the per-frame set in `renderFastGL` is retained. |
| 7 | The margin-guide colour `rgba(120,110,80,0.35)` was written out twice (2D fallback preview and stage-2 path canvas). | `js/render.js` | low | Extracted module-level `MARGIN_GUIDE` const; both sites use it. |
| 8 | **Perspective zoom bug (fixed in this same work).** The fit was evaluated at the camera's *current* distance on every camera change. In perspective the projected bounds shrink as 1/dist, so the fit scale grew as dist and exactly cancelled the zoom — zooming only changed the perspective (a dolly-zoom), the model never changed size. Root cause, not a guess: `curScale` went 68.692 → 144.879 when the distance doubled. | `js/paper.js` `computeFit` (was: fit at current distance) | high | The fit is evaluated at a fixed reference distance (`fitDist`, the distance at which the model was fitted). On-paper size is now bed-filling size × `fitDist/dist` in perspective; ortho zoom is unchanged. Locked by `tests/paper.test.mjs` and the smoke test (perspective width ratio at 2× distance: 1.000 → 0.500). |
| 9 | A legacy `recomputeTimer` handle survived in the original UI code (1 occurrence) with no live use — the recompute path had moved to `scheduleRecompute`. | original `index.html` | low | Removed in the split; `js/ui.js` has no such handle. |

## Deliberately left alone

| # | Finding | Location | Severity | Why left |
|---|---------|----------|----------|----------|
| 10 | `S.autoFitScale` has no UI toggle and is always `true`. | `js/state.js` | low | The fit-on-every-change behaviour is what keeps orbiting framed; removing the flag would be a behaviour change and adding a toggle would be a new feature. The flag documents the intent; a toggle can be added later if wanted. |
| 11 | Magic numbers in the camera clipping planes: `near = max(0.05, dist * 0.02)`, `far = dist + radius * 6 + 10`, `minD = max(dist * 0.05, 1e-6)`. | `js/render.js` | low | Behaviour-sensitive: changing them alters near/far clipping and the depth buffer. No test pins them, and naming them would not make the values less arbitrary. |
| 12 | The "large model" warning threshold (`model.count > 8000` triangles) is arbitrary. | `js/render.js` `updateReadout` | low | It is a UI copy threshold, arbitrary by nature; the message itself explains what to do. |
| 13 | Longest files are `js/ui.js` (~400 lines) and `js/render.js` (~330 lines). | `js/ui.js`, `js/render.js` | low | Each function inside them is focused; splitting further would churn the code without making any one edit easier. |
| 14 | The endpoint weld is a grid snap, not a distance check: two endpoints closer than `WELD_TOL` (0.05 mm) can stay unwelded if they straddle a weld-cell boundary (e.g. 10.00 vs 10.04). | `js/cleanup.js` `weldPt` | low | Pre-existing behaviour; a distance-based weld would change cleanup output on real models. Documented in `tests/cleanup.test.mjs` so the boundary case is pinned, not a surprise. |
| 15 | `clearStoredTools` is exported from `js/tools.js` but never called by the app (reset-to-defaults writes the defaults instead of clearing, so a stored value always exists). | `js/tools.js` | low | Kept as the storage-reset API — it is the correct way to drop a stored tool list, and a future "forget my tools" path would use it. |
| 16 | `js/ui.js` mixes DOM wiring, pointer handling, and model loading in one file. | `js/ui.js` | low | That is the file's job — it is the wiring layer. The pure logic it calls lives in the testable modules. |

## Verified, not a finding

- The stage-1 GL signature already includes the silhouette tool's colour, and `renderFastGL` sets `glLines.material.color` from it every frame — so recolouring a tool repaints the preview without rebuilding the GL buffers. The hardcoded colour in finding 6 was the only stale piece.
- The worker protocol (model/job/cancel messages, `MessageChannel` tick) is unchanged from the original; only the transport changed (Blob URL → real module worker).
- No `TODO` / `FIXME` / `XXX` markers remain in the app code.
