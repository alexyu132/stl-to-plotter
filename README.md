# STL to Plotter

Turn an STL mesh into pen-plotter paths: hidden-line removal, cleanup, and a
layered SVG export sized for a 118 × 140 mm bed. Fully offline — no
server, no uploads.

**Live:** https://alexyu132.github.io/stl-to-plotter/

**Source of truth:** this GitHub repo. The Muse space copy (`stl-to-plotter`)
is a stale snapshot — edit the repo, not the space.

## How it works

Drop an STL file (binary or ASCII) onto the page, or pick one of the
built-in samples (cube, sphere, torus, icosahedron, printer frame). The
model is fitted to the bed, then rendered in two stages:

1. **Stage 1 — fast preview.** A GPU wireframe (Three.js) that follows every
   camera move immediately.
2. **Stage 2 — settled paths.** About 200 ms after interaction settles, a
   Web Worker runs hidden-line removal (z-buffer occlusion) and cleanup
   (weld, chain, collinear merge, RDP, near-duplicate merge), then draws the
   final pen paths and the stats bar.

Download the result as a layered SVG (one Inkscape layer per pen, 0.32 mm
stroke) with **Download SVG**.

### Views and tools

- **Perspective / Orthographic** camera, azimuth/elevation/roll/distance
  sliders, presets, saved view slots, turntable.
- **Perspective zoom is a dolly:** zooming moves the camera at fixed FOV, so
  the model visibly grows/shrinks. Orthographic zoom is unchanged.
- **Landscape / Portrait is display-only.** The physical bed stays 118 × 140
  mm for all computation and export, always. The toggle just turns the
  preview 90° — no refit, no recompute, and the exported SVG is identical
  in both views.
- **Tools (pens)** are configurable in the Tools panel: each tool has a name,
  a colour (picker + hex), and an enable toggle. Add a tool, remove one (at
  least one stays; categories assigned to a removed tool move to another
  tool), and change colours/names. The per-category pen assignment draws
  from the current tool list, and the SVG export + path grouping use the
  tool list's colours. Defaults are the 8 BIC Cristal Xtra Bold pens
  (T0–T7). The tool list persists in `localStorage` (`Reset tools`
  restores the defaults).
- **Shading** (in the Hidden-line removal panel) colours the drawing beyond
  the per-category pens — the four colour modes from the Plotter Geometry
  Generator's 3D model mode, plus Shaded Hatch and Part colours. No extra
  sliders; the hatch angle and spacing are the generator's defaults:
  - **Single** — one pen per line type, the category pens.
  - **By direction** — each line takes the hue-wheel pen for its mean
    stroke angle on the sheet. The generator separates surface3d's u/v
    families instead; an STL has no u/v families, so this is the
    generator's generic stroke-angle rule (doubled-angle mean, so a line
    and its reverse agree; the π/0 boundary is snapped so the same line
    can't flip bands with the chaining direction).
  - **By position** — every visible edge takes a tone pen by camera depth,
    front darkest (sky → lime → turquoise → blue → pink → violet → red →
    black). Direction and order are applied to finished paths after
    cleanup; position and part colours tag segments during HLR.
  - **By order** — the drawing is walked in order and split at 8
    equal-ink band boundaries, each band taking the next gradient pen
    (black → blue → turquoise → sky → lime → red → pink → violet).
  - **Light hatch** — each visible face is hatched at −38° with the line
    spacing set by a Lambert tone (light from the upper left), lines
    clipped to the face's visible region; each line takes its tone pen.
  - **Part colours** — each part of a multi-part model takes the pen
    nearest its colour (OKLab distance, the same metric color-plotter
    uses for SVG import). Load several .stl files at once (Open or drag
    & drop) to make a multi-part model; Mini Skyline exports one .stl
    per part with the colour in the file name (`... - E2725B.stl`), which
    is read automatically. A single-part model falls back to the category
    pens in this mode.

## Run locally

```sh
python3 -m http.server
```

then open http://localhost:8000/. Any static server works. Opening the
files directly via `file://` is **not** supported — ES modules and the
module worker need HTTP(S).

## Tests

```sh
npm test        # unit tests: node --test, zero dependencies, Node >= 20
npm run smoke   # browser smoke test (needs puppeteer, see below)
```

`npm test` covers the pure logic: STL parsing (binary + ASCII, malformed
input), model preparation / edge dedup, camera projection math, paper
transform + fit (including the perspective-zoom fix and the display-only
orientation), the 2D cleanup pipeline, SVG export structure, configurable
tools, shading modes (tone bands, OKLab nearest pen, Lambert hatch, part
colours), and the HLR pipeline end-to-end against the browser baseline
numbers (cube 9 → 3 paths / 536 mm ink, sphere 113 → 12 / 1,033 mm).

The smoke test (`tests/smoke.mjs`) serves the repo over local HTTP and
drives it in headless Chrome: load with no console errors, cube/sphere
stage-2 stats, SVG download, perspective zoom shrinking the drawing
(ratio ~0.5 at 2× distance), ortho zoom, the tools UI flow (add / recolour /
remove / reset), the orientation checks (no recompute on toggle,
identical stats, bed label still 118 × 140, landscape pixels matching the
portrait pixels rotated 90°), and the shading modes (depth draws in several
tone pens on the canvas, hatch and part settle and download). It needs
puppeteer, which lives outside the repo at `~/workspace/tools/pptr` —
`npm run smoke` uses that copy.

## File layout

| Path | What it is |
|---|---|
| `index.html` | Markup only; links the CSS and the module entry point. |
| `css/main.css` | All styles, including the Tools panel rows. |
| `vendor/three.r128.min.js` | Vendored Three.js r128 (UMD, global `THREE`), unchanged. |
| `js/main.js` | Entry point — calls `initApp()`. |
| `js/constants.js` | Physical bed (118 × 140, constants), stroke, speeds, cleanup/HLR numbers. |
| `js/vec.js` | Small vector helpers. |
| `js/state.js` | App settings (`S`) and mutable run state (`state`). |
| `js/dom.js` | Lazy DOM accessors for the canvases. |
| `js/stl.js` | STL parsing (binary + ASCII) and the built-in sample models. |
| `js/geometry.js` | Model preparation: bbox/centre/radius, welded vertices, unique edges. |
| `js/camera.js` | Camera basis, orbit, projection, `fitDistFor`. |
| `js/hlr.js` | Depth buffer + edge classification (hidden-line removal). Shared by the main thread and the worker. |
| `js/shading.js` | Shading modes: the generator's four 3D colour modes (single / direction / position / order), Lambert hatch, part colours (OKLab nearest pen). Pure functions; shared by the main thread and the worker. |
| `js/cleanup.js` | 2D cleanup: weld, chain, collinear merge, RDP, near-duplicate merge, stats. |
| `js/paper.js` | Paper transform + fit (reference-distance fit — the perspective-zoom fix), display-only orientation projection. |
| `js/export.js` | Layered SVG export from the tool list. |
| `js/tools.js` | Configurable tool list: defaults (8 BIC pens), add/remove/rename/recolour/enable, `localStorage` persistence. |
| `js/render.js` | Stage-1 preview (WebGL + 2D fallback) and stage-2 path drawing. |
| `js/stage2.js` | Stage-2 orchestration: worker management, main-thread fallback, `computePaper`. |
| `js/stage2-worker.js` | The stage-2 worker as a real module file (imports the shared HLR/cleanup modules). |
| `js/ui.js` | All wiring: controls, Tools panel, drag/drop, pointer/wheel/keys, init. |
| `tests/` | Unit tests (`*.test.mjs`), `helpers.mjs` (Node pipeline runner), `smoke.mjs` (browser smoke test). |
| `AUDIT.md` | Code cleanup audit: findings, what was fixed, what was deliberately left alone. |
| `package.json` | `test` / `smoke` scripts. No dependencies. |

## Architecture notes

- **ES modules, no build step.** `js/main.js` is loaded as
  `<script type="module">`; pure logic modules are importable from Node,
  which is how the tests load them. Three.js r128 is UMD, not ESM, so it
  stays a classic `<script src="vendor/three.r128.min.js">` before the
  module — modules use the global `THREE`.
- **The worker shares code with the main thread.** `js/stage2-worker.js`
  is a module worker (`new Worker(new URL("./stage2-worker.js",
  import.meta.url), {type: "module"})`) importing the same `hlr.js` /
  `cleanup.js` / `paper.js` the main-thread fallback uses. The HLR math
  exists in exactly one place.
- **The bed never changes.** `BED_W` / `BED_H` are constants; the
  landscape/portrait toggle only changes the display projection
  (`paperToDisplayMm`, `displayDeltaToPaper`, and the rotated 2D context
  transform / 90° NDC rotation for WebGL).
- **The fit is distance-independent.** `computeFit` evaluates the fit at
  the reference distance `fitDist`, not the camera's current distance —
  that is what makes perspective zoom a dolly instead of a dolly-zoom.
  See `js/paper.js` and `AUDIT.md` finding 8.

## Deploy

Push to `main` → GitHub Pages serves the repo root. No build, no action
to wait for beyond the Pages build itself (a minute or two on first
publish). Verify at https://alexyu132.github.io/stl-to-plotter/.

## Follow-ups (not built)

- Per-tool stroke width (the Tools panel covers name/colour/add/remove/
  enable only). If another plotter needs different widths per pen, that is
  a separate change — it touches the cleanup merge distance and the SVG
  stroke width, which are currently global.
