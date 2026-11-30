// Shading modes, ported from the Plotter Geometry Generator's 3D Surface
// and Shaded Hatch patterns (see plotter-geometry-generator/index.html).
//
// The generator colours 3D wireframes two ways: "By position colours by
// depth, front darkest" (each stroke carries a normalised depth, mapped
// through the light-to-dark tone pens) and the hatch pattern places lines
// by integrating a darkness field, so lines pack tight in the shadows and
// spread out in the lights, each line coloured by its tone band.
//
// This module is the same idea applied to real STL geometry:
//   - depth: every visible edge is coloured by its camera depth, front
//     darkest, through the same tone pens.
//   - hatch: each visible face is hatched at the generator's angle and
//     spacing, with the line density driven by a Lambert tone (the face
//     normal dotted with a light from the upper left, same formula as the
//     generator's sphere), lines clipped to the face's visible region via
//     the depth buffer's face-id map.
//   - part: edges are coloured by the colour of the part they belong to
//     (Mini Skyline exports one STL per part with the colour in the file
//     name), matched to the nearest tool by OKLab distance — the same
//     metric color-plotter uses for SVG import.
// Pure functions only — no DOM here, so node:test can import this file.

import { clamp } from "./vec.js";

// Light -> dark, exactly the geometry generator's TONE_PENS (sky, lime,
// turquoise, blue, pink, violet, red, black), as tool ids.
export const TONE_TOOL_IDS = ["T3", "T4", "T5", "T6", "T2", "T7", "T1", "T0"];

export const SHADING_MODES = ["off", "depth", "hatch", "part"];

// Hatch constants, the geometry generator's Shaded Hatch defaults.
export const HATCH_ANGLE_DEG = -38;
export const HATCH_SPACING_MM = 0.75; // line spacing at full dark
export const HATCH_MIN_TONE = 0.15; // faces darker than this get no hatch
export const HATCH_MIN_AREA_MM2 = 3; // faces smaller than this get no hatch
export const HATCH_MAX_SEGS = 30000; // total hatch segments per job

// Light direction, the generator's hatch light ("from upper left") plus
// the 0.55 toward-viewer term from its sphere darkness field.
const LIGHT_X = -0.55, LIGHT_Y = -0.75, LIGHT_Z = 0.55;
const LIGHT_LEN = Math.hypot(LIGHT_X, LIGHT_Y);
const LX = LIGHT_X / LIGHT_LEN, LY = LIGHT_Y / LIGHT_LEN;

export function bandIdx(t) {
  return clamp(Math.floor(clamp(t, 0, 1) * 8), 0, 7);
}

// The tool for a tone 0..1 (1 = darkest). Prefers the band's own tool;
// when that tool is missing or disabled, takes the nearest band (darker
// first, then lighter) with an enabled tool; falls back to the first tool.
export function toneToolFor(tools, t) {
  if (!tools || !tools.length) return null;
  var band = bandIdx(t);
  for (var d = 0; d < 8; d++) {
    for (var k = 0; k < 2; k++) {
      var b = d === 0 ? band : (k === 0 ? band + d : band - d);
      if (b < 0 || b > 7) continue;
      var tool = tools.find(function (x) { return x.id === TONE_TOOL_IDS[b]; });
      if (tool && tool.enabled !== false) return tool.id;
    }
  }
  var any = tools.find(function (x) { return x.enabled !== false; });
  return (any || tools[0]).id;
}

// Normalised depth tone: camera distance d in [dMin, dMax] -> tone 0..1,
// front (closest) darkest, matching the generator's "front darkest".
export function depthTone(d, dMin, dMax) {
  var span = Math.max(dMax - dMin, 1e-9);
  return 1 - clamp((d - dMin) / span, 0, 1);
}

/* ---------------- OKLab nearest tool (from color-plotter) ----------------
   sRGB -> linear -> OKLab; squared distance in OKLab compares colours
   perceptually, including saturated blues (sRGB Euclidean mis-maps them). */
export function oklab(hex) {
  var rgb = [1, 3, 5].map(function (offset) {
    var v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  var r = rgb[0], g = rgb[1], b = rgb[2];
  var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  var m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  var s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function nearestToolForColor(tools, hex) {
  if (!tools || !tools.length || !hex) return null;
  var enabled = tools.filter(function (t) { return t.enabled !== false; });
  var pool = enabled.length ? enabled : tools;
  var src;
  try { src = oklab(hex); } catch (e) { return pool[0].id; }
  var best = pool[0], bestD = Infinity;
  pool.forEach(function (t) {
    var tgt = oklab(t.color);
    var d = 0;
    for (var i = 0; i < 3; i++) d += (src[i] - tgt[i]) * (src[i] - tgt[i]);
    if (d < bestD) { bestD = d; best = t; }
  });
  return best.id;
}

// Mini Skyline names each exported part "... - XXXXXX.stl" where XXXXXX is
// the part's colour. Returns "#xxxxxx" (lowercase) or null when the name
// carries no colour.
export function partColorFromName(name) {
  if (!name) return null;
  var m = /-\s*([0-9a-fA-F]{6})(?:\.stl)?\s*$/i.exec(name.trim());
  return m ? ("#" + m[1].toLowerCase()) : null;
}

// Resolve one outline segment's tool under a shading mode. `tone` is the
// pre-normalised depth tone (1 = front/darkest); `partColor` the colour of
// the segment's part, or null. `categoryTool` is the mode-off assignment.
export function resolveSegmentTool(mode, tools, categoryTool, tone, partColor) {
  if (mode === "depth") {
    var tt = toneToolFor(tools, tone);
    return tt || categoryTool;
  }
  if (mode === "part" && partColor) {
    var pt = nearestToolForColor(tools, partColor);
    return pt || categoryTool;
  }
  return categoryTool;
}

/* ---------------- Lambert hatch (shadeFaces) ----------------
   One hatch pass over the model's visible faces. Returns projected-space
   segments [x0, y0, x1, y1, toolId] (convert with toPaperSeg like the
   outline segments). `opts` is { tools, paperScale, tick, isCancelled }:
   paperScale is mm per projected unit, used to turn the mm spacing and
   area threshold into projected units. Runs async and yields so a
   superseded job can cancel it. */
export async function shadeFaces(model, V, DB, opts) {
  var tools = opts.tools;
  var s = opts.paperScale || 1;
  var segs = [];
  var n = model.count;
  if (!n || !tools || !tools.length) return segs;
  var fn = model.faceNormals, vid = model.vid;
  var B = V.B;
  var ang = HATCH_ANGLE_DEG * Math.PI / 180;
  var tx = Math.cos(ang), ty = Math.sin(ang);
  var nx = -ty, ny = tx;
  var spacing0 = HATCH_SPACING_MM / s; // projected units at full dark
  var sampleStep = 0.3 / s; // projected units between occlusion samples
  // Visible faces: any face id present in the depth buffer's id map.
  var idb = DB.idb, W = DB.W, H = DB.H;
  var visible = new Uint8Array(n);
  for (var p = 0; p < W * H; p++) { var id = idb[p]; if (id >= 0 && id < n) visible[id] = 1; }
  var minX = DB.minX, maxY = DB.maxY, bsx = DB.bsx, bsy = DB.bsy;
  function faceVisibleAt(x, y, faceId) {
    var xx = Math.floor((x - minX) * bsx), yy = Math.floor((maxY - y) * bsy);
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) return false;
    return idb[yy * W + xx] === faceId;
  }
  for (var fi = 0; fi < n; fi++) {
    if ((fi & 511) === 511) { await opts.tick(); if (opts.isCancelled()) return null; }
    if (segs.length >= HATCH_MAX_SEGS) break;
    if (!visible[fi] || V.facing[fi] <= 0) continue;
    // View-space normal -> paper frame (x right, y down on paper, z toward
    // the viewer), then the generator's sphere darkness field.
    var nrmx = fn[fi * 3], nrmy = fn[fi * 3 + 1], nrmz = fn[fi * 3 + 2];
    var vx = nrmx * B.r[0] + nrmy * B.r[1] + nrmz * B.r[2];
    var vy = nrmx * B.u[0] + nrmy * B.u[1] + nrmz * B.u[2];
    var vz = nrmx * B.b[0] + nrmy * B.b[1] + nrmz * B.b[2];
    var ndl = -vx * LX - (-vy) * LY + vz * LIGHT_Z;
    var tone = clamp(0.12 + 0.95 * Math.max(0, ndl), 0, 1);
    if (tone < HATCH_MIN_TONE) continue;
    // Projected triangle (V.sx/sy are per welded vertex).
    var a = vid[fi * 3], b = vid[fi * 3 + 1], c = vid[fi * 3 + 2];
    var p0 = [V.sx[a], V.sy[a]], p1 = [V.sx[b], V.sy[b]], p2 = [V.sx[c], V.sy[c]];
    var area2 = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]));
    if (area2 * s * s * 0.5 < HATCH_MIN_AREA_MM2) continue;
    var tool = toneToolFor(tools, tone);
    if (!tool) continue;
    // Scanline offsets across the triangle, spaced by spacing/tone — the
    // generator's integral rule for a constant-tone face.
    var d0 = p0[0] * nx + p0[1] * ny, d1 = p1[0] * nx + p1[1] * ny, d2 = p2[0] * nx + p2[1] * ny;
    var nMin = Math.min(d0, d1, d2), nMax = Math.max(d0, d1, d2);
    var spacing = spacing0 / tone;
    var pts = [p0, p1, p2];
    for (var off = nMin + spacing * 0.5; off <= nMax; off += spacing) {
      // Intersect the line {p : p.n = off} with the triangle edges.
      var hits = [];
      for (var e = 0; e < 3; e++) {
        var A = pts[e], C = pts[(e + 1) % 3];
        var da = A[0] * nx + A[1] * ny - off, db = C[0] * nx + C[1] * ny - off;
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
          var t = da / (da - db);
          hits.push([A[0] + (C[0] - A[0]) * t, A[1] + (C[1] - A[1]) * t]);
        }
      }
      if (hits.length < 2) continue;
      var h0 = hits[0], h1 = hits[1];
      var len = Math.hypot(h1[0] - h0[0], h1[1] - h0[1]);
      if (len < 1e-9) continue;
      // Keep only the runs where this face is the front face.
      var ns = Math.max(2, Math.ceil(len / sampleStep));
      var run = null;
      function flushRun() {
        if (run && (run[2] !== run[0] || run[3] !== run[1])) segs.push([run[0], run[1], run[2], run[3], tool]);
        run = null;
      }
      for (var si = 0; si <= ns; si++) {
        var f = si / ns;
        var x = h0[0] + (h1[0] - h0[0]) * f, y = h0[1] + (h1[1] - h0[1]) * f;
        if (faceVisibleAt(x, y, fi)) {
          if (!run) run = [x, y, x, y];
          else { run[2] = x; run[3] = y; }
        } else flushRun();
      }
      flushRun();
      if (segs.length >= HATCH_MAX_SEGS) break;
    }
  }
  return segs;
}
