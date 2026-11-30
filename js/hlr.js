// Hidden-line removal: z-buffer depth buffer + edge classification.
// Pure-ish async functions over a prepared model (see geometry.js — the
// model carries packed edge arrays) and a view transform (camera.js).
// Shared by the main thread (fallback path) and the stage-2 worker, so
// there is exactly one copy of this math. `opts` is
// { cam, hlr, tick, isCancelled }: tick yields to let cancel messages
// land, isCancelled aborts a superseded job. (Moved from the original
// single-file build, where the same code existed twice — once on the main
// thread, once inside the worker script block — differing only in
// formatting and in the chunked tick/cancel checks.)
import { PXMM, TOL_FRAC, DEG } from "./constants.js";
import { clamp } from "./vec.js";
import { toolFor } from "./tools.js";
import { resolveSegmentTool, depthTone } from "./shading.js";

/* ---------------- depth buffer (optimised rasteriser) ----------------
   Same coverage rule as the reference build (barycentric weights >= -1e-4 at
   pixel centres, nearest depth wins, per-pixel face id), evaluated with
   incremental edge functions: weights and interpolated depth are affine in
   screen space, so the inner loop is a handful of adds and compares with no
   per-pixel allocation or division. */
export async function buildDepthBuffer(model, V, paperScale, opts) {
  var n = model.count, px = V.px, py = V.py, dep = V.dep;
  var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minD = Infinity, maxD = -Infinity;
  var i;
  for (i = 0; i < n * 3; i++) {
    if (px[i] < minX) minX = px[i]; if (px[i] > maxX) maxX = px[i];
    if (py[i] < minY) minY = py[i]; if (py[i] > maxY) maxY = py[i];
    if (dep[i] < minD) minD = dep[i]; if (dep[i] > maxD) maxD = dep[i];
  }
  var spanX = Math.max(maxX - minX, 1e-6), spanY = Math.max(maxY - minY, 1e-6);
  var padX = spanX * 0.02 + 1e-4, padY = spanY * 0.02 + 1e-4;
  minX -= padX; maxX += padX; minY -= padY; maxY += padY; spanX += 2 * padX; spanY += 2 * padY;
  var W = clamp(Math.round(spanX * paperScale * PXMM), 32, 2048);
  var H = clamp(Math.round(spanY * paperScale * PXMM), 32, 2048);
  var buf = new Float32Array(W * H); buf.fill(Infinity);
  var idb = new Int32Array(W * H); idb.fill(-1);
  var bsx = W / spanX, bsy = H / spanY;
  var persp = !opts.cam.ortho;
  for (i = 0; i < n; i++) {
    if ((i & 2047) === 2047) { await opts.tick(); if (opts.isCancelled()) return null; }
    var o = i * 3;
    var x0 = (px[o] - minX) * bsx, y0 = (maxY - py[o]) * bsy, q0 = persp ? 1 / Math.max(dep[o], 1e-6) : dep[o];
    var x1 = (px[o + 1] - minX) * bsx, y1 = (maxY - py[o + 1]) * bsy, q1 = persp ? 1 / Math.max(dep[o + 1], 1e-6) : dep[o + 1];
    var x2 = (px[o + 2] - minX) * bsx, y2 = (maxY - py[o + 2]) * bsy, q2 = persp ? 1 / Math.max(dep[o + 2], 1e-6) : dep[o + 2];
    var area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-9) continue;
    var bx0 = Math.max(0, Math.floor(Math.min(x0, x1, x2))), bx1 = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    var by0 = Math.max(0, Math.floor(Math.min(y0, y1, y2))), by1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (bx1 < bx0 || by1 < by0) continue;
    var inv = 1 / area;
    var cx0 = bx0 + 0.5, cy0 = by0 + 0.5;
    var w0 = ((x1 - cx0) * (y2 - cy0) - (x2 - cx0) * (y1 - cy0)) * inv;
    var w1 = ((x2 - cx0) * (y0 - cy0) - (x0 - cx0) * (y2 - cy0)) * inv;
    var dw0dx = (y1 - y2) * inv, dw0dy = (x2 - x1) * inv;
    var dw1dx = (y2 - y0) * inv, dw1dy = (x0 - x2) * inv;
    var dq0 = q0 - q2, dq1 = q1 - q2;
    var q = q2 + w0 * dq0 + w1 * dq1;
    var dqdx = dw0dx * dq0 + dw1dx * dq1, dqdy = dw0dy * dq0 + dw1dy * dq1;
    for (var yy = by0; yy <= by1; yy++) {
      var rw0 = w0, rw1 = w1, rq = q, idx = yy * W + bx0;
      for (var xx = bx0; xx <= bx1; xx++, idx++) {
        if (rw0 >= -1e-4 && rw1 >= -1e-4 && rw0 + rw1 <= 1.0001) {
          var d = persp ? 1 / rq : rq;
          if (d < buf[idx]) { buf[idx] = d; idb[idx] = i; }
        }
        rw0 += dw0dx; rw1 += dw1dx; rq += dqdx;
      }
      w0 += dw0dy; w1 += dw1dy; q += dqdy;
    }
  }
  var depthRange = Math.max(maxD - minD, 1e-6);
  var tol = TOL_FRAC * depthRange;
  return { buf: buf, idb: idb, W: W, H: H, minX: minX, maxX: maxX, minY: minY, maxY: maxY, bsx: bsx, bsy: bsy,
           depthRange: depthRange, tol: tol };
}


/* ---------------- edge classification + HLR ---------------- */
export async function classifyEdges(model, V, DB, paperScale, opts) {
  var fn = model.faceNormals, fc = model.faceCenters;
  var groups = { silhouette: [], feature: [], boundary: [], hidden: [] };
  var counts = { visible: 0, hidden: 0, coplanar: 0 };
  var eA = model.edgesA, eB = model.edgesB, eOff = model.edgesFOff, eF = model.edgesF;
  var ne = eA.length;
  var offTol = model.radius * 1e-5, cosTol = Math.cos(0.1 * DEG);
  var buf = DB.buf, idb = DB.idb, DW = DB.W, DH = DB.H, tol = DB.tol;
  var dMinX = DB.minX, dMaxY = DB.maxY, dbsx = DB.bsx, dbsy = DB.bsy;
  var dist = opts.cam.dist, minD = dist * 0.05, ortho = opts.cam.ortho, focal = V.focal;
  var WX = V.wx, WY = V.wy, WZ = V.wz, SXA = V.sx, SYA = V.sy;
  // Shading: when the caller passes tools + penFor, every visible segment
  // carries its resolved tool id as a 5th element (see shading.js). The
  // depth range comes from the per-vertex camera distances (V.sd).
  // Only position (depth) and part colour tag segments; direction and
  // order work on finished paths after cleanup, and single tags nothing.
  var shading = opts.shading || "single";
  var tools = opts.tools || null, penFor = opts.penFor || null;
  var tagSegs = !!(tools && penFor && (shading === "position" || shading === "part"));
  var dMin = Infinity, dMax = -Infinity;
  if (tagSegs) {
    for (var di = 0; di < V.sd.length; di++) {
      if (V.sd[di] < dMin) dMin = V.sd[di];
      if (V.sd[di] > dMax) dMax = V.sd[di];
    }
  }
  for (var ei = 0; ei < ne; ei++) {
    if ((ei & 2047) === 2047) { await opts.tick(); if (opts.isCancelled()) return null; }
    var fo = eOff[ei], nf = eOff[ei + 1] - fo;
    var type = null;
    var f1 = eF[fo], f2 = nf > 1 ? eF[fo + 1] : -1;
    if (nf === 1) type = "boundary";
    else {
      var s1 = V.facing[f1], s2 = V.facing[f2];
      if (s1 !== s2 && s1 !== 0 && s2 !== 0) type = "silhouette";
      else {
        var n1x = fn[f1 * 3], n1y = fn[f1 * 3 + 1], n1z = fn[f1 * 3 + 2];
        var samePlane = false;
        if (n1x * fn[f2 * 3] + n1y * fn[f2 * 3 + 1] + n1z * fn[f2 * 3 + 2] > cosTol) {
          var dx = fc[f2 * 3] - fc[f1 * 3], dy = fc[f2 * 3 + 1] - fc[f1 * 3 + 1], dz = fc[f2 * 3 + 2] - fc[f1 * 3 + 2];
          if (Math.abs(n1x * dx + n1y * dy + n1z * dz) < offTol) samePlane = true;
        }
        if (samePlane && nf === 2) { counts.coplanar++; continue; }
        type = "feature";
      }
    }
    var a = eA[ei], b = eB[ei];
    var paX = SXA[a], paY = SYA[a], pbX = SXA[b], pbY = SYA[b];
    // This edge's tool under the active shading mode: depth from the
    // endpoints' camera distances, part colour from the front-facing
    // adjacent face. Hidden runs keep the category tool (dashed violet).
    var segTool = null;
    if (tagSegs) {
      var catTool = toolFor(tools, penFor, type);
      var catId = catTool ? catTool.id : (tools[0] && tools[0].id);
      var tone = 0.5, partColor = null;
      if (shading === "position") tone = depthTone((V.sd[a] + V.sd[b]) / 2, dMin, dMax);
      if (shading === "part" && model.facePart && model.parts) {
        var ff = (V.facing[f1] > 0) ? f1 : ((f2 >= 0 && V.facing[f2] > 0) ? f2 : f1);
        var pi = model.facePart[ff];
        if (pi >= 0 && model.parts[pi]) partColor = model.parts[pi].color;
      }
      segTool = resolveSegmentTool(shading, tools, catId, tone, partColor);
    }
    if (!opts.hlr) {
      if (segTool) groups[type].push([paX, paY, pbX, pbY, segTool]);
      else groups[type].push([paX, paY, pbX, pbY]);
      counts.visible++;
      continue;
    }
    var sxA = (paX - dMinX) * dbsx, syA = (dMaxY - paY) * dbsy;
    var sxB = (pbX - dMinX) * dbsx, syB = (dMaxY - pbY) * dbsy;
    var lenPx = Math.sqrt((sxB - sxA) * (sxB - sxA) + (syB - syA) * (syB - syA));
    var plen = Math.hypot(pbX - paX, pbY - paY) * (paperScale || 1);
    var ns = clamp(Math.max(Math.ceil(plen / 0.5), Math.ceil(lenPx / 2)), 3, 800);
    var vis = new Uint8Array(ns + 1), i;
    // Projected position of every sample, kept for run emission below: in
    // perspective a projected point is a rational (not linear) function of
    // the edge parameter, so run endpoints must come from these per-sample
    // projections — lerping the projected endpoints misplaces every
    // visibility boundary along the edge (by millimetres on long edges).
    var psx = new Float32Array(ns + 1), psy = new Float32Array(ns + 1);
    var ax = WX[a], ay = WY[a], az2 = WZ[a];
    var stx = (WX[b] - ax) / ns, sty = (WY[b] - ay) / ns, stz = (WZ[b] - az2) / ns;
    for (i = 0; i <= ns; i++) {
      var xv = ax + stx * i, yv = ay + sty * i, zv = az2 + stz * i;
      var d = dist - zv, sx, sy;
      if (ortho) { sx = xv; sy = yv; }
      else { var dm = Math.max(d, minD); sx = xv * focal / dm; sy = yv * focal / dm; }
      psx[i] = sx; psy[i] = sy;
      var xx = Math.floor((sx - dMinX) * dbsx), yy2 = Math.floor((dMaxY - sy) * dbsy);
      var hid = false;
      if (xx >= 0 && yy2 >= 0 && xx < DW && yy2 < DH) {
        var idx = yy2 * DW + xx, idc = idb[idx];
        var own = false;
        for (var fi = 0; fi < nf; fi++) if (eF[fo + fi] === idc) { own = true; break; }
        if (!own && buf[idx] < d - tol) hid = true;
      }
      vis[i] = hid ? 0 : 1;
    }
    for (var pass = 0; pass < 2; pass++) {
      if (ns >= 2 && vis[0] !== vis[1] && vis[1] === vis[2]) vis[0] = vis[1];
      if (ns >= 2 && vis[ns] !== vis[ns - 1] && vis[ns - 1] === vis[ns - 2]) vis[ns] = vis[ns - 1];
      for (i = 1; i < ns; i++) if (vis[i] !== vis[i - 1] && vis[i] !== vis[i + 1]) vis[i] = vis[i - 1];
    }
    var start = 0;
    for (i = 1; i <= ns + 1; i++) {
      if (i === ns + 1 || vis[i] !== vis[start]) {
        var seg = [psx[start], psy[start], psx[i - 1], psy[i - 1]];
        if (vis[start]) {
          if (segTool) seg.push(segTool);
          groups[type].push(seg); counts.visible++;
        }
        else { groups.hidden.push(seg); counts.hidden++; }
        start = i;
      }
    }
  }
  return { groups: groups, counts: counts };
}

