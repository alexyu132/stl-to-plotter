// Mutable app state. The pure modules (camera, hlr, cleanup, paper,
// export, tools, stl, geometry) never import this — they take what they
// need as arguments, which is what makes them testable from Node. The
// UI modules (render, stage2, ui) share this one object.
import { defaultTools, defaultPenFor } from "./tools.js";

// Settings mirrored from the DOM. `penFor` maps each edge category to a
// tool *id* (tools.js); each tool carries its own `enabled` flag.
export const S = {
  hlr: true, showHidden: true, margin: 5, orient: "portrait",
  snap: false, autoFitScale: true,
  shading: "single", // single | direction | position | order | hatch | part (see js/shading.js)
  penFor: defaultPenFor(),
};

export const state = {
  model: null, // {name, tris, count, center, radius, edges, ...} (geometry.js)
  cam: { az: 45, el: 32, roll: 0, dist: 300, target: [0, 0, 0], ortho: false, fov: 40 },
  fitDist: 300, // reference distance for the paper fit (paper.js)
  fitC: [0, 0], // projected-space point that maps to bed centre
  fitRequested: true,
  curScale: 1, // mm of paper per projected unit, at the reference distance
  tools: defaultTools(),
  rawPaper: null, // {silhouette, feature, boundary, hidden} segs in paper mm
  rawStats: null, // {visSegs, hidSegs, inkBefore, counts}
  finalPaths: null, // {group: [[[x, y], ...], ...]}
  finalStats: null,
  customViews: [null, null, null],
  // Two-stage rendering state (like plotter.vision):
  // stage 1 = fast wireframe preview, drawn immediately on every camera
  // change; stage 2 = deferred z-buffer HLR + cleanup, debounced until
  // interaction settles. pathsStale is true whenever the on-paper paths
  // do not match the current camera; the SVG export is gated on a
  // completed stage 2.
  jobGen: 0, // generation counter: bumping it cancels any in-flight stage-2 job
  pathsStale: true,
  computing: false,
  fastRafId: null,
  lastFastSig: null, // signature of the last stage-1 frame
  lastFastModel: null,
  heavyTimer: null,
  lastComputeMs: null, // stage-2 compute time of the last completed run, ms
};
