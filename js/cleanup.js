// 2D cleanup pipeline: weld + dedup, chain segments into paths,
// merge near-collinear points, RDP simplify, split on tiny jumps, then
// merge near-duplicate strokes. Pure functions over paper-mm segments;
// shared by the main thread (fallback path) and the stage-2 worker.
// (Moved verbatim from the original single-file build, except the
// constants now come from constants.js instead of file-local vars.)
import { WELD_TOL, RDP_TOL, MIN_SEG, MERGE_DIST, DRAW_SPEED, LIFT_TIME, DEG } from "./constants.js";
import { clamp, lerp } from "./vec.js";

/* ---------------- 2D cleanup pipeline ---------------- */
export function ptKey(x, y) { return Math.round(x * 1e4) + "_" + Math.round(y * 1e4); }
// Segments may carry a 5th element, the shading tool id (see hlr.js).
// chainSegments folds it into a `.tool` property on the built path: the
// majority tool by segment length. Paths from untagged segments carry no
// `.tool` and keep the category tool downstream.
export function chainSegments(segs) {
  var adj = new Map();
  function reg(k, si, end) { if (!adj.has(k)) adj.set(k, []); adj.get(k).push([si, end]); }
  segs.forEach(function (sg, si) { reg(ptKey(sg[0], sg[1]), si, 0); reg(ptKey(sg[2], sg[3]), si, 1); });
  var used = new Uint8Array(segs.length), paths = [];
  function toolOf(sg) { return sg.length > 4 ? sg[4] : null; }
  for (var si2 = 0; si2 < segs.length; si2++) {
    if (used[si2]) continue;
    used[si2] = 1;
    var sg = segs[si2];
    var path = [[sg[0], sg[1]], [sg[2], sg[3]]];
    var pathTool = toolOf(sg);
    var toolLen = new Map();
    function addTool(t, len) { if (t != null) toolLen.set(t, (toolLen.get(t) || 0) + len); }
    addTool(pathTool, Math.hypot(sg[2] - sg[0], sg[3] - sg[1]));
    // A path draws in one pen: only segments of the path's own tool may
    // join it. A different tool's segment stays for its own path, even
    // when it shares an endpoint (e.g. the same edge in two pens).
    function sameTool(cs) {
      var t = toolOf(cs);
      return t == null || pathTool == null || t === pathTool;
    }
    var grown = true;
    while (grown) {
      grown = false;
      var tail = path[path.length - 1], lst = adj.get(ptKey(tail[0], tail[1])) || [];
      for (var j = 0; j < lst.length; j++) {
        var cand = lst[j]; if (used[cand[0]]) continue;
        var cs = segs[cand[0]]; if (!sameTool(cs)) continue;
        used[cand[0]] = 1;
        addTool(toolOf(cs), Math.hypot(cs[2] - cs[0], cs[3] - cs[1]));
        if (cand[1] === 0) path.push([cs[2], cs[3]]); else path.push([cs[0], cs[1]]);
        grown = true; break;
      }
      if (!grown) {
        var head = path[0], hst = adj.get(ptKey(head[0], head[1])) || [];
        for (var k2 = 0; k2 < hst.length; k2++) {
          var c2 = hst[k2]; if (used[c2[0]]) continue;
          var cs2 = segs[c2[0]]; if (!sameTool(cs2)) continue;
          used[c2[0]] = 1;
          addTool(toolOf(cs2), Math.hypot(cs2[2] - cs2[0], cs2[3] - cs2[1]));
          if (c2[1] === 0) path.unshift([cs2[2], cs2[3]]); else path.unshift([cs2[0], cs2[1]]);
          grown = true; break;
        }
      }
    }
    if (toolLen.size) {
      var bestTool = null, bestLen = -1;
      toolLen.forEach(function (len, t) { if (len > bestLen) { bestLen = len; bestTool = t; } });
      path.tool = bestTool;
    }
    paths.push(path);
  }
  return paths;
}
export function mergeCollinear(path) {
  if (path.length < 3) return path;
  var out = [path[0]];
  for (var i = 1; i < path.length - 1; i++) {
    var a = out[out.length - 1], b = path[i], c = path[i + 1];
    var abx = b[0] - a[0], aby = b[1] - a[1], bcx = c[0] - b[0], bcy = c[1] - b[1];
    var l1 = Math.hypot(abx, aby), l2 = Math.hypot(bcx, bcy);
    if (l1 > 1e-9 && l2 > 1e-9) {
      var cosA = (abx * bcx + aby * bcy) / (l1 * l2);
      if (cosA > Math.cos(2.5 * DEG)) continue;
    }
    out.push(b);
  }
  out.push(path[path.length - 1]);
  if (path.tool != null) out.tool = path.tool;
  return out;
}
export function rdp(points, tol) {
  if (points.length < 3 || tol <= 0) return points;
  var keep = new Uint8Array(points.length); keep[0] = keep[points.length - 1] = 1;
  var stack = [[0, points.length - 1]];
  while (stack.length) {
    var ab = stack.pop(), a = points[ab[0]], b = points[ab[1]];
    var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    var maxD = 0, maxI = -1;
    for (var i = ab[0] + 1; i < ab[1]; i++) {
      var p = points[i], d;
      if (L < 1e-12) d = Math.hypot(p[0] - a[0], p[1] - a[1]);
      else d = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tol && maxI > 0) { keep[maxI] = 1; stack.push([ab[0], maxI]); stack.push([maxI, ab[1]]); }
  }
  var out = []; for (i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  if (points.tool != null) out.tool = points.tool;
  return out;
}
export function distPtSeg(px, py, s) {
  var dx = s[2] - s[0], dy = s[3] - s[1], L2 = dx * dx + dy * dy;
  var t = L2 < 1e-12 ? 0 : clamp(((px - s[0]) * dx + (py - s[1]) * dy) / L2, 0, 1);
  var cx = s[0] + t * dx, cy = s[1] + t * dy;
  return Math.hypot(px - cx, py - cy);
}
export function cleanupGroup(segsIn) {
  if (!segsIn.length) return [];
  var tol = WELD_TOL, map = new Map();
  function weldPt(x, y) {
    var k = Math.round(x / tol) + "_" + Math.round(y / tol);
    var p = map.get(k); if (!p) { p = [x, y]; map.set(k, p); } return p;
  }
  var segs = [];
  segsIn.forEach(function (sg) {
    var a = weldPt(sg[0], sg[1]), b = weldPt(sg[2], sg[3]);
    if (a !== b) {
      var out = [a[0], a[1], b[0], b[1]];
      if (sg.length > 4) out.push(sg[4]);
      segs.push(out);
    }
  });
  var seen = new Set(), ded = [];
  segs.forEach(function (sg) {
    var k1 = ptKey(sg[0], sg[1]), k2 = ptKey(sg[2], sg[3]);
    // Same geometry in two different tools is two strokes, not a dup.
    var k = (sg.length > 4 ? sg[4] : "") + "|" + (k1 < k2 ? k1 + "|" + k2 : k2 + "|" + k1);
    if (!seen.has(k)) { seen.add(k); ded.push(sg); }
  });
  segs = ded;
  var paths = chainSegments(segs).map(mergeCollinear).map(function (p) { return rdp(p, RDP_TOL); });
  var split = [];
  paths.forEach(function (p) {
    var cur = [p[0]];
    if (p.tool != null) cur.tool = p.tool;
    for (var i = 1; i < p.length; i++) {
      if (Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) >= MIN_SEG) { cur.push(p[i]); }
      else { if (cur.length > 1) split.push(cur); cur = [p[i]]; if (p.tool != null) cur.tool = p.tool; }
    }
    if (cur.length > 1) split.push(cur);
  });
  paths = split;
  /* Merge near-duplicate strokes: keep one representative. Candidate set and
     coverage test are exactly the reference build's (kept segments sharing a
     grid cell with the query segment's bounding box, 5 samples, near-parallel
     and within MERGE_DIST). Two kept/query segments share a cell iff their
     bounding-box cell rectangles overlap, so candidates are gathered through
     a coarse grid (16x cells, exactly aligned with the fine grid) and then
     filtered by the exact rectangle-overlap test — the same candidate set,
     without enumerating every fine cell of a long segment's bounding box
     (a 100 mm diagonal spans ~66k fine cells). Also: each kept segment's
     direction/length is cached instead of recomputed per sample, candidates
     are deduped with a mark array instead of a Set, and sampling stops as
     soon as the coverage verdict (covered/NS >= 0.7) is decided. */
  var flat = [], i;
  paths.forEach(function (p) { for (var j = 1; j < p.length; j++) { var fs = [p[j - 1][0], p[j - 1][1], p[j][0], p[j][1]]; if (p.tool != null) fs.push(p.tool); flat.push(fs); } });
  var lens = new Float64Array(flat.length);
  for (i = 0; i < flat.length; i++) lens[i] = Math.hypot(flat[i][2] - flat[i][0], flat[i][3] - flat[i][1]);
  var order = new Int32Array(flat.length);
  for (i = 0; i < flat.length; i++) order[i] = i;
  order = Array.prototype.slice.call(order).sort(function (a, b) { return lens[b] - lens[a]; });
  var md = MERGE_DIST, cell = Math.max(md, 0.05);
  var grid = new Map(), kept = [];
  var keptDX = [], keptDY = [], keptL = [], keptTool = [];
  var keptX0 = [], keptX1 = [], keptY0 = [], keptY1 = []; // fine cell rect per kept segment
  var mark = new Int32Array(1024), markGen = 0;
  var NS = 5, NEED = Math.ceil(0.7 * NS); // covered >= NEED  <=>  covered/NS >= 0.7
  function coarseKey(cx, cy) { return (cx + 4096) * 8192 + (cy + 4096); }
  for (var oi = 0; oi < order.length; oi++) {
    var sg = flat[order[oi]];
    var dirx = sg[2] - sg[0], diry = sg[3] - sg[1], L = lens[order[oi]];
    var fx0 = Math.floor(Math.min(sg[0], sg[2]) / cell), fx1 = Math.floor(Math.max(sg[0], sg[2]) / cell);
    var fy0 = Math.floor(Math.min(sg[1], sg[3]) / cell), fy1 = Math.floor(Math.max(sg[1], sg[3]) / cell);
    var covered = 0;
    if (L > 1e-9) {
      markGen++;
      var cand = [];
      var gx0 = Math.floor(fx0 / 16), gx1 = Math.floor(fx1 / 16);
      var gy0 = Math.floor(fy0 / 16), gy1 = Math.floor(fy1 / 16);
      for (var gx = gx0; gx <= gx1; gx++) for (var gy = gy0; gy <= gy1; gy++) {
        var lst = grid.get(coarseKey(gx, gy)); if (!lst) continue;
        for (var li = 0; li < lst.length; li++) {
          var ki = lst[li];
          if (mark[ki] === markGen) continue;
          mark[ki] = markGen;
          if (keptX0[ki] <= fx1 && keptX1[ki] >= fx0 && keptY0[ki] <= fy1 && keptY1[ki] >= fy0) cand.push(ki);
        }
      }
      for (var si = 0; si < NS; si++) {
        if (covered >= NEED) break;
        if (covered + (NS - si) < NEED) break;
        var t = (si + 0.5) / NS, px = lerp(sg[0], sg[2], t), py = lerp(sg[1], sg[3], t);
        var hit = false;
        for (var ci = 0; ci < cand.length; ci++) {
          var kj = cand[ci], kL = keptL[kj];
          if (kL < 1e-9) continue;
          // A stroke only covers another stroke in the same tool: same
          // geometry in a different pen is a second stroke, not a dup.
          if ((sg.length > 4 ? sg[4] : null) !== keptTool[kj]) continue;
          if (Math.abs((dirx * keptDX[kj] + diry * keptDY[kj]) / (L * kL)) < 0.85) continue;
          if (distPtSeg(px, py, kept[kj]) < md) { hit = true; break; }
        }
        if (hit) covered++;
      }
    }
    if (covered / NS >= 0.7) continue;
    var idx = kept.length; kept.push(sg);
    keptDX.push(dirx); keptDY.push(diry); keptL.push(L);
    keptTool.push(sg.length > 4 ? sg[4] : null);
    keptX0.push(fx0); keptX1.push(fx1); keptY0.push(fy0); keptY1.push(fy1);
    if (mark.length < kept.length) { var nm = new Int32Array(Math.max(1024, kept.length * 2)); nm.set(mark); mark = nm; }
    var hx0 = Math.floor(fx0 / 16), hx1 = Math.floor(fx1 / 16);
    var hy0 = Math.floor(fy0 / 16), hy1 = Math.floor(fy1 / 16);
    for (var hx = hx0; hx <= hx1; hx++) for (var hy = hy0; hy <= hy1; hy++) {
      var rk = coarseKey(hx, hy);
      if (!grid.has(rk)) grid.set(rk, []);
      grid.get(rk).push(idx);
    }
  }
  return chainSegments(kept).map(mergeCollinear);
}
export function pathStats(paths) {
  var ink = 0;
  paths.forEach(function (p) { for (var i = 1; i < p.length; i++) ink += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); });
  return { paths: paths.length, ink: ink, lifts: paths.length,
           minutes: ink / DRAW_SPEED / 60 + paths.length * LIFT_TIME / 60 };
}

