// Paper transform + fit, and the display-only orientation projection.
//
// Two ideas live here:
//
// 1. THE FIT IS DISTANCE-INDEPENDENT (perspective zoom fix).
//    The paper fit used to be evaluated at the camera's *current*
//    distance on every camera change: in perspective the projected bounds
//    shrink as 1/dist, so the fit scale grew as dist and exactly
//    cancelled the zoom — the model always filled the bed and only the
//    perspective changed (a dolly-zoom). The fit is now evaluated at a
//    fixed *reference distance* (fitDist, the distance at which the model
//    was fitted), so orbiting still re-fits (bounds at the reference
//    distance change with orientation) and changing FOV still keeps the
//    framing, but changing the distance leaves the fit scale alone and
//    the projected size on the paper visibly changes: closer = bigger,
//    farther = smaller. Orthographic zoom is unchanged — ortho projected
//    units don't depend on distance at all, so it keeps its explicit
//    fitDist/dist factor.
//
// 2. ORIENTATION IS DISPLAY-ONLY.
//    The physical bed stays 118 x 140 mm for all computation and export,
//    always. The landscape/portrait toggle only turns the paper on
//    screen: paper point (x, y) mm lands at (140 - y, x) mm in the
//    landscape display frame — a 90° clockwise turn, the same projection
//    color-plotter uses (its projectPoint/unprojectPoint). No refit, no
//    stage-2 recompute on toggle, and the SVG export is byte-identical
//    in both views.
import { BED_W, BED_H } from "./constants.js";
import { projectedBounds } from "./camera.js";

// Fit the model to the bed, evaluated at the reference distance.
// Returns { fitC: [x, y] (projected-space bed centre), fitScale }.
// `opts` is { margin, refDist }; bed dims are the physical 118 x 140.
export function computeFit(model, cam, opts) {
  var bnd = projectedBounds(model, cam, opts.refDist);
  var bw = Math.max(bnd.mx[0] - bnd.mn[0], 1e-6), bh = Math.max(bnd.mx[1] - bnd.mn[1], 1e-6);
  var availW = BED_W - 2 * opts.margin, availH = BED_H - 2 * opts.margin;
  var fitScale = Math.min(availW / bw, availH / bh);
  return { fitC: [(bnd.mn[0] + bnd.mx[0]) / 2, (bnd.mn[1] + bnd.mx[1]) / 2], fitScale: fitScale };
}

// Paper scale: mm of paper per projected unit. In orthographic the
// projected units are distance-independent, so the distance factor
// (fitDist/dist) is what makes ortho zoom change the size. In
// perspective the projection itself carries the 1/dist — the factor is 1
// and the distance-independent fit above does the rest.
export function paperScaleFor(cam, fitDist, curScale) {
  var zoom = cam.ortho ? (fitDist / Math.max(cam.dist, 1e-6)) : 1;
  return curScale * zoom;
}

// One projected-space segment -> paper-mm segment. A 5th element (the
// shading tool id, see hlr.js) rides along unchanged.
export function toPaperSeg(seg, fitC, s) {
  var out = [(seg[0] - fitC[0]) * s + BED_W / 2, BED_H / 2 - (seg[1] - fitC[1]) * s,
             (seg[2] - fitC[0]) * s + BED_W / 2, BED_H / 2 - (seg[3] - fitC[1]) * s];
  if (seg.length > 4) out.push(seg[4]);
  return out;
}

// Display frame size (mm) for an orientation: landscape swaps the axes.
export function displayDims(orient) {
  return orient === "landscape" ? { w: BED_H, h: BED_W } : { w: BED_W, h: BED_H };
}

// Paper-mm point -> display-mm point (same physical point, turned paper).
// Landscape turns the paper 90° clockwise: (x, y) -> (140 - y, x).
// Apply a fresh fit to the shared state: a requested re-fit recentres and
// rescales, otherwise the fit scale still tracks orientation (the projected
// bounds at the reference distance change when the camera orbits). One
// helper because renderFast2D, paperFit (GL) and computePaper (stage 2)
// all did this same three-line dance.
export function applyFit(state, fit, autoFitScale) {
  if (state.fitRequested) {
    state.fitC = fit.fitC; state.curScale = fit.fitScale; state.fitRequested = false;
  } else if (autoFitScale) {
    state.curScale = fit.fitScale;
  }
}

export function paperToDisplayMm(x, y, orient) {
  if (orient === "landscape") return { x: BED_H - y, y: x };
  return { x: x, y: y };
}

// A screen drag (ddx, ddy) in display pixels -> the equivalent drag in
// paper pixels, so orbiting/panning in landscape feels the same as in
// portrait (the whole image is turned, so screen-right is paper-down).
// Inverse of the rotation above: (ddx, ddy) -> (ddy, -ddx).
export function displayDeltaToPaper(ddx, ddy, orient) {
  if (orient === "landscape") return { dx: ddy, dy: -ddx + 0 }; // +0: avoid -0
  return { dx: ddx, dy: ddy };
}
