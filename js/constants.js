// Shared numeric constants. The physical bed is 118 x 140 mm, portrait;
// it never changes — the landscape/portrait toggle is display-only
// (see paper.js), so these are constants, not variables.
export const BED_W = 118; // mm, physical bed width (portrait)
export const BED_H = 140; // mm, physical bed height (portrait)
export const BED_LONG = 140; // mm, physical bed long edge
export const BED_SHORT = 118; // mm, physical bed short edge
export const STROKE_MM = 0.32; // pen stroke width, mm
export const DRAW_SPEED = 35; // mm/s, for the time estimate
export const LIFT_TIME = 0.5; // s per pen lift + travel, for the time estimate
export const DEG = Math.PI / 180;

// 2D cleanup constants (pen-width scale, fixed).
export const WELD_TOL = 0.05; // mm
export const RDP_TOL = 0.08; // mm
export const MIN_SEG = 0.02; // mm
export const MERGE_DIST = STROKE_MM; // collapse strokes closer than one pen width

// Depth-buffer (HLR) constants.
export const PXMM = 12; // depth-buffer resolution, px per mm of paper size
export const TOL_FRAC = 0.002; // HLR tolerance, fraction of the depth range
// (held at 0.2%: 0.3% measurably re-leaked lines on the frame sample)
export const FIT_DIST_FACTOR = 1.15; // fit distance = radius / tan(fov/2) * this (headroom so the model never touches the bed edge)
