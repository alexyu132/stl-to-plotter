// Rendering: stage-1 fast wireframe preview (WebGL via Three.js, with a
// 2D canvas fallback) and stage-2 settled paths. All drawing is in paper
// millimetres; the landscape/portrait toggle is display-only (paper.js):
// the 2D canvases get a rotated context transform, and the WebGL path
// composes a 90° NDC rotation after the paper mapping. The GL camera
// keeps the *paper* aspect — the Tp paper mapping is only correct for
// it — so only the rotation is new in landscape.
import { BED_W, BED_H, STROKE_MM, DEG, DRAW_SPEED, LIFT_TIME } from "./constants.js";
import { S, state } from "./state.js";
import { camBasis } from "./camera.js";
import { computeFit, paperScaleFor, applyFit, displayDims } from "./paper.js";
import { toolFor, toolById } from "./tools.js";

// Margin-guide rectangle colour (paper margin, both 2D canvases).
var MARGIN_GUIDE = "rgba(120,110,80,0.35)";
import { $, canvas, ctx2d, paperBox, glCanvas } from "./dom.js";

var view3d = { w: 0, h: 0 };

// Set the context transform so drawing code can keep using paper-mm
// coordinates (x*ppm, y*ppm). Portrait is the identity; landscape turns
// the paper 90° clockwise: paper (x, y) lands at (140 - y, x) on screen.
function paperTransform(ctx, dpr, dispWpx) {
  if (S.orient === "landscape") ctx.setTransform(0, dpr, -dpr, 0, dpr * dispWpx, 0);
  else ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function sizeCanvas() {
  var wrap = $("stagewrap");
  // Measure the wrap's content box (client size minus its padding). The stage
  // has a definite, viewport-derived height, so this can never feed back into
  // the size it sets: the paper is clamped to the space that already exists.
  var cs = getComputedStyle(wrap);
  var padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  var padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  var availW = Math.max(wrap.clientWidth - padX, 50), availH = Math.max(wrap.clientHeight - padY, 50);
  // Display size: landscape shows the same paper turned, 140 wide x 118 tall.
  var dd = displayDims(S.orient);
  var ppm = Math.min(availW / dd.w, availH / dd.h);
  var w = Math.min(Math.round(dd.w * ppm), Math.floor(availW)), h = Math.min(Math.round(dd.h * ppm), Math.floor(availH));
  ppm = w / dd.w;
  var dpr = window.devicePixelRatio || 1;
  paperBox().style.width = w + "px"; paperBox().style.height = h + "px";
  var mg = $("marginGuide");
  mg.style.left = (S.margin * ppm) + "px"; mg.style.top = (S.margin * ppm) + "px";
  mg.style.width = ((dd.w - 2 * S.margin) * ppm) + "px"; mg.style.height = ((dd.h - 2 * S.margin) * ppm) + "px";
  var cv = canvas();
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  var sizeChanged = view3d.gw !== w || view3d.gh !== h || view3d.gd !== dpr;
  view3d = { w: w, h: h, ppm: ppm, dpr: dpr, gw: w, gh: h, gd: dpr };
  if (glRenderer && sizeChanged) {
    glRenderer.setPixelRatio(dpr);
    glRenderer.setSize(w, h, false);
  }
}

export function stagePpm() { return view3d.ppm || 3; }

export function render() {
  if (state.pathsStale || !state.finalPaths) renderFast();
  else renderPaths();
}

/* Stage 1 fallback (canvas 2D): used only when WebGL / Three.js is
   unavailable. The normal stage-1 path is the GPU renderer (renderFastGL). */
export function renderFast2D() {
  sizeCanvas();
  show2DCanvas();
  var w = view3d.w, h = view3d.h, ppm = view3d.ppm, dpr = view3d.dpr;
  var model = state.model, cam = state.cam;
  if (!model) { state.lastFastSig = null; state.lastFastModel = null; updateReadout(); return; }
  // Skip re-rendering when the camera / view hasn't actually changed.
  var silTool = toolFor(state.tools, S.penFor, "silhouette");
  var sig = cam.az + "|" + cam.el + "|" + cam.roll + "|" + cam.dist + "|" + cam.target[0] + "," + cam.target[1] + "," + cam.target[2]
    + "|" + (cam.ortho ? 1 : 0) + "|" + cam.fov + "|" + S.margin + "|" + S.penFor.silhouette + "|" + (silTool && silTool.color) + "|" + S.orient + "|" + w + "x" + h + "|" + state.fitC[0] + "," + state.fitC[1] + "|" + state.curScale;
  if (!state.fitRequested && sig === state.lastFastSig && state.lastFastModel === model) return;
  var ctx = ctx2d();
  paperTransform(ctx, dpr, w);
  var pw = BED_W * ppm, ph = BED_H * ppm;
  ctx.clearRect(0, 0, pw, ph);
  // desk + paper: identical to renderPaths so stage 1 reads as the same drawing
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg") || "#eceae6";
  ctx.fillRect(0, 0, pw, ph);
  ctx.fillStyle = "#fdfbf5";
  ctx.strokeStyle = "#b9b3a0";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.rect(0.5, 0.5, pw - 1, ph - 1); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = MARGIN_GUIDE;
  ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.rect(S.margin * ppm, S.margin * ppm, (BED_W - 2 * S.margin) * ppm, (BED_H - 2 * S.margin) * ppm); ctx.stroke();
  ctx.setLineDash([]);
  // Fit (reference distance — see paper.js) and paper scale.
  var fit = computeFit(model, cam, { margin: S.margin, refDist: state.fitDist });
  applyFit(state, fit, S.autoFitScale);
  var s = paperScaleFor(cam, state.fitDist, state.curScale);
  var fcX = state.fitC[0], fcY = state.fitC[1];
  // Lean projection: basis + bbox corners only (no viewTransform — that
  // allocates per-triangle arrays and computes facing for stage 2).
  var B = camBasis(cam), T = cam.target;
  var focal = 1 / Math.tan(cam.fov * DEG / 2);
  var rX = B.r[0], rY = B.r[1], rZ = B.r[2], uX = B.u[0], uY = B.u[1], uZ = B.u[2], bX = B.b[0], bY = B.b[1], bZ = B.b[2];
  var dist = cam.dist, ortho = cam.ortho, minD = Math.max(dist * 0.05, 1e-6);
  // Project only the points the chosen edge list needs, into reused buffers.
  // projX/projY are PAPER px — the context transform turns them for display.
  var vp = model.vpos, projX = model.projX, projY = model.projY;
  var useLOD = model.previewUseLOD;
  var edgesToDraw, k, vi, pxp, pyp, pzp, vx, vy, vz, dd;
  function projectVertex(vi) {
    pxp = vp[vi * 3] - T[0]; pyp = vp[vi * 3 + 1] - T[1]; pzp = vp[vi * 3 + 2] - T[2];
    vx = pxp * rX + pyp * rY + pzp * rZ; vy = pxp * uX + pyp * uY + pzp * uZ; vz = pxp * bX + pyp * bY + pzp * bZ;
    if (!ortho) { dd = Math.max(dist - vz, minD); vx = vx * focal / dd; vy = vy * focal / dd; }
    projX[vi] = ((vx - fcX) * s + BED_W / 2) * ppm; projY[vi] = (BED_H / 2 - (vy - fcY) * s) * ppm;
  }
  if (useLOD) {
    var lv = model.previewLodVerts;
    for (k = 0; k < lv.length; k++) projectVertex(lv[k]);
    edgesToDraw = model.previewEdgesLOD;
  } else {
    for (vi = 0; vi < model.vcount; vi++) projectVertex(vi);
    edgesToDraw = model.previewEdgesFull;
  }
  // One batched path, one stroke, in the same style as the stage-2 paths.
  var pen = silTool || state.tools[0];
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, pw, ph); ctx.clip();
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.strokeStyle = pen.color;
  ctx.globalAlpha = 1;
  ctx.lineWidth = Math.max(STROKE_MM * ppm, 0.8);
  ctx.beginPath();
  for (k = 0; k < edgesToDraw.length; k += 2) {
    var ea = edgesToDraw[k], eb = edgesToDraw[k + 1];
    ctx.moveTo(projX[ea], projY[ea]); ctx.lineTo(projX[eb], projY[eb]);
  }
  ctx.stroke();
  ctx.restore();
  state.lastFastSig = sig; state.lastFastModel = model;
  updateReadout();
}

/* ==================== stage 1: GPU wireframe (Three.js) ====================
   Three.js r128 is vendored in vendor/three.r128.min.js (no CDN, works offline).
   The FULL unique edge list — every triangle edge, no cap, no sampling, no
   feature-only subset — is uploaded once per model as a THREE.LineSegments
   buffer; per frame only the camera moves, so the GPU does all projection.
   The camera reproduces this tool's own framing exactly: same basis
   (camBasis), same paper fit (fitC / curScale from the bbox corners), then a
   clip-space scale/offset maps Three's NDC onto the same paper transform
   stage 2 uses, so the preview overlays the settled paths 1:1. Thin lines
   in the silhouette pen colour on the paper bed, no shaded faces. */
var glRenderer = null, glScene = null, glLines = null, glFailed = false, glModel = null;
function show2DCanvas() { glCanvas().style.display = "none"; canvas().style.display = "block"; }
function showGLCanvas() { canvas().style.display = "none"; glCanvas().style.display = "block"; }
function ensureGL() {
  if (glRenderer || glFailed) return !!glRenderer;
  try {
    if (typeof THREE === "undefined") throw new Error("Three.js unavailable");
    glRenderer = new THREE.WebGLRenderer({ canvas: glCanvas(), antialias: true, alpha: true, powerPreference: "high-performance" });
    glRenderer.setClearColor(0x000000, 0);
    glScene = new THREE.Scene();
  } catch (e) { glFailed = true; glRenderer = null; }
  return !!glRenderer;
}
function buildGLLines() {
  if (glLines) {
    glScene.remove(glLines);
    glLines.geometry.dispose(); glLines.material.dispose(); glLines = null;
  }
  glModel = state.model;
  if (!state.model) return;
  var vp = state.model.vpos, fe = state.model.previewEdgesFull;
  var pos = new Float32Array(fe.length * 3);
  for (var k = 0; k < fe.length; k++) {
    var vi = fe[k];
    pos[k * 3] = vp[vi * 3]; pos[k * 3 + 1] = vp[vi * 3 + 1]; pos[k * 3 + 2] = vp[vi * 3 + 2];
  }
  var geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  // Initial colour only: renderFastGL sets the material to the silhouette
  // tool's colour on every frame (line below), so this must match it.
  var silTool = toolFor(state.tools, S.penFor, "silhouette");
  var mat = new THREE.LineBasicMaterial({ color: silTool ? silTool.color : "#2c2d30", depthTest: false, depthWrite: false, transparent: true });
  glLines = new THREE.LineSegments(geo, mat);
  glLines.frustumCulled = false;
  glScene.add(glLines);
}
function paperFit() {
  // Bbox-corner fit, identical math to the stage-2 projectedBounds flow —
  // now shared via computeFit (reference distance, see paper.js).
  var fit = computeFit(state.model, state.cam, { margin: S.margin, refDist: state.fitDist });
  applyFit(state, fit, S.autoFitScale);
  var s = paperScaleFor(state.cam, state.fitDist, state.curScale);
  return { B: camBasis(state.cam), s: s };
}
export function renderFastGL() {
  sizeCanvas();
  var w = view3d.w, h = view3d.h;
  var model = state.model, cam = state.cam;
  if (!model) { state.lastFastSig = null; state.lastFastModel = null; updateReadout(); return; }
  var silTool = toolFor(state.tools, S.penFor, "silhouette");
  var sig = "gl|" + cam.az + "|" + cam.el + "|" + cam.roll + "|" + cam.dist + "|" + cam.target[0] + "," + cam.target[1] + "," + cam.target[2]
    + "|" + (cam.ortho ? 1 : 0) + "|" + cam.fov + "|" + S.margin + "|" + S.penFor.silhouette + "|" + (silTool && silTool.color) + "|" + S.orient + "|" + w + "x" + h + "|" + state.fitC[0] + "," + state.fitC[1] + "|" + state.curScale;
  if (!state.fitRequested && sig === state.lastFastSig && state.lastFastModel === model) return;
  showGLCanvas();
  if (glModel !== model || !glLines) buildGLLines();
  var fit = paperFit(), B = fit.B, s = fit.s, T = cam.target;
  var A = BED_W / BED_H, dist = cam.dist;
  var near = Math.max(0.05, dist * 0.02), far = dist + model.radius * 6 + 10;
  var camera, Mx;
  if (cam.ortho) {
    var Hh = Math.max(model.radius * 3, 1);
    camera = new THREE.OrthographicCamera(-A * Hh, A * Hh, Hh, -Hh, near, far);
    Mx = A * Hh;
  } else {
    camera = new THREE.PerspectiveCamera(cam.fov, A, near, far);
    Mx = A;
  }
  camera.position.set(T[0] + B.b[0] * dist, T[1] + B.b[1] * dist, T[2] + B.b[2] * dist);
  camera.up.set(B.u[0], B.u[1], B.u[2]);
  camera.lookAt(T[0], T[1], T[2]);
  camera.updateProjectionMatrix();
  // Map Three NDC onto the paper transform: NDC' = k*NDC + o (clip space).
  // In landscape view the paper NDC is then turned 90° clockwise
  // ((x, y) -> (y, -x)) so the preview turns with the paper.
  var k = 2 * Mx * s / BED_W, ox = -2 * state.fitC[0] * s / BED_W, oy = -2 * state.fitC[1] * s / BED_H;
  var Tp = new THREE.Matrix4().set(
    k, 0, 0, ox,
    0, k, 0, oy,
    0, 0, 1, 0,
    0, 0, 0, 1);
  var P0 = camera.projectionMatrix.clone();
  var P = new THREE.Matrix4().multiplyMatrices(Tp, P0);
  if (S.orient === "landscape") {
    var Rot = new THREE.Matrix4().set(
      0, 1, 0, 0,
      -1, 0, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1);
    P = new THREE.Matrix4().multiplyMatrices(Rot, P);
  }
  camera.projectionMatrix.copy(P);
  if (camera.projectionMatrixInverse) camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  var pen = silTool || state.tools[0];
  glLines.material.color.set(pen.color);
  glRenderer.render(glScene, camera);
  state.lastFastSig = sig; state.lastFastModel = model;
  updateReadout();
}
export function renderFast() {
  if (ensureGL()) renderFastGL();
  else renderFast2D();
}
export function renderPaths() {
  state.lastFastSig = null; state.lastFastModel = null; // stage 2 overwrote the canvas: next stage-1 frame must redraw
  sizeCanvas();
  show2DCanvas();
  var w = view3d.w, h = view3d.h, ppm = view3d.ppm, dpr = view3d.dpr;
  var ctx = ctx2d();
  paperTransform(ctx, dpr, w);
  var pw = BED_W * ppm, ph = BED_H * ppm;
  ctx.clearRect(0, 0, pw, ph);
  // desk
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg") || "#eceae6";
  ctx.fillRect(0, 0, pw, ph);
  // paper
  ctx.fillStyle = "#fdfbf5";
  ctx.strokeStyle = "#b9b3a0";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.rect(0.5, 0.5, pw - 1, ph - 1); ctx.fill(); ctx.stroke();
  // margin guide
  ctx.strokeStyle = MARGIN_GUIDE;
  ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.rect(S.margin * ppm, S.margin * ppm, (BED_W - 2 * S.margin) * ppm, (BED_H - 2 * S.margin) * ppm); ctx.stroke();
  ctx.setLineDash([]);
  if (!state.finalPaths) { updateReadout(); return; }
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  function drawGroup(g, dashed) {
    if (!state.finalPaths[g] || !state.finalPaths[g].length) return;
    // Paths may carry a `.tool` from a shading mode; bucket by resolved
    // tool so one category can draw in several pens.
    var buckets = new Map();
    state.finalPaths[g].forEach(function (p) {
      var toolId = p.tool || S.penFor[g];
      var tool = toolById(state.tools, toolId) || toolFor(state.tools, S.penFor, g);
      if (!tool || !tool.enabled) return;
      if (!buckets.has(tool.id)) buckets.set(tool.id, { tool: tool, paths: [] });
      buckets.get(tool.id).paths.push(p);
    });
    buckets.forEach(function (bk) {
      ctx.strokeStyle = bk.tool.color;
      ctx.globalAlpha = dashed ? 0.75 : 1;
      ctx.lineWidth = Math.max(STROKE_MM * ppm, 0.8);
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      bk.paths.forEach(function (p) {
        ctx.moveTo(p[0][0] * ppm, p[0][1] * ppm);
        for (var i = 1; i < p.length; i++) ctx.lineTo(p[i][0] * ppm, p[i][1] * ppm);
      });
      ctx.stroke();
    });
    ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  if (S.showHidden) drawGroup("hidden", true);
  drawGroup("boundary", false);
  drawGroup("feature", false);
  drawGroup("silhouette", false);
  drawGroup("shade", false);
  updateReadout();
}
export function fmt(n, d) { return n.toLocaleString("en-US", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
export function updateReadout() {
  var el = $("readout");
  var cam = state.cam;
  el.textContent = "az " + fmt(cam.az, 1) + "° · el " + fmt(cam.el, 1) + "° · roll " + fmt(cam.roll, 1) + "° · dist " + fmt(cam.dist, 1) + " · " + (cam.ortho ? "Orthographic" : "Perspective " + fmt(cam.fov, 0) + "°");
}
export function updateStats() {
  var sb = $("statsbar");
  var rawStats = state.rawStats, finalStats = state.finalStats, model = state.model;
  if (!rawStats || !finalStats) { sb.innerHTML = '<span class="dim">No model</span>'; return; }
  var beforeMin = rawStats.inkBefore / DRAW_SPEED / 60 + rawStats.visSegs * LIFT_TIME / 60;
  sb.innerHTML =
    "<span>Paths <b>" + fmt(rawStats.visSegs) + "</b> → <b>" + fmt(finalStats.paths) + "</b></span>" +
    "<span>Ink <b>" + fmt(rawStats.inkBefore) + " mm</b> → <b>" + fmt(finalStats.ink) + " mm</b></span>" +
    "<span>Pen lifts <b>" + fmt(rawStats.visSegs) + "</b> → <b>" + fmt(finalStats.lifts) + "</b></span>" +
    "<span>Est. plot time <b>" + fmt(beforeMin, 1) + " min</b> → <b>" + fmt(finalStats.minutes, 1) + " min</b></span>" +
    "<span class='dim'>(at " + DRAW_SPEED + " mm/s, " + LIFT_TIME + " s/lift)</span>";
  if (state.lastComputeMs != null) sb.innerHTML += "<span>Path compute <b>" + fmt(state.lastComputeMs) + " ms</b></span>";
  $("hlrCounts").textContent =
    "Visible segments " + fmt(rawStats.visSegs) + " · hidden " + fmt(rawStats.hidSegs) +
    " · flat-panel diagonals dropped " + fmt(rawStats.counts.coplanar);
  $("modelInfo").textContent = model.count.toLocaleString("en-US") + " triangles · radius " + fmt(model.radius, 1) + " units";
  var warn = $("triWarn");
  if (model.count > 8000) { warn.hidden = false; warn.textContent = "Large model: " + model.count.toLocaleString("en-US") + " triangles. Hidden-line removal will take a moment and may produce a very dense drawing — the merge-distance cleanup helps, or decimate the mesh first."; }
  else warn.hidden = true;
}
