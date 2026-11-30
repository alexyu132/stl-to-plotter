// UI wiring: camera controls, presets, custom views, settings, the
// configurable tool list, model loading, canvas interaction, and init.
// Imports the pure modules and render/stage2; owns the scheduling
// (mark stale -> fast preview now -> stage 2 when settled).
import { BED_W, BED_H, DEG } from "./constants.js";
import { S, state } from "./state.js";
import { $, paperBox } from "./dom.js";
import { vsub, vdot, clamp } from "./vec.js";
import { camBasis, orbitBy, fitDistFor } from "./camera.js";
import { paperScaleFor, displayDeltaToPaper } from "./paper.js";
import { parseSTL, sampleModel } from "./stl.js";
import { prepareModel } from "./geometry.js";
import { buildSVG } from "./export.js";
import { partColorFromName } from "./shading.js";
import { render, renderFast, renderPaths, updateReadout, updateStats, fmt, sizeCanvas, stagePpm } from "./render.js";
import { computePaper, cancelStage2Worker } from "./stage2.js";
import {
  CATEGORIES, defaultTools, defaultPenFor, loadTools, saveTools,
  addTool, removeTool, setToolColor, setToolName, setToolEnabled, toolById,
} from "./tools.js";

/* Any camera/settings change: mark the paths stale (cancelling any in-flight
   stage-2 job), redraw the fast wireframe preview on the next frame, and debounce the
   heavy stage-2 run until the interaction settles (~200 ms). */
function markStale() {
  state.jobGen++; // cancel any in-flight stage-2 job; its result will be discarded
  cancelStage2Worker();
  state.computing = false;
  if (!state.pathsStale) {
    state.pathsStale = true;
    $("statsbar").innerHTML = '<span class="dim">Wireframe preview — plotter paths are out of date; they recompute when the view settles.</span>';
  }
  var db = $("downloadBtn"); if (db) db.disabled = true;
  updateComputeUI();
}
function updateComputeUI() {
  var el = $("computeStatus"); if (!el) return;
  if (state.computing) { el.hidden = false; $("computeStatusText").textContent = "Computing paths…"; }
  else if (state.pathsStale) { el.hidden = false; $("computeStatusText").textContent = "Paths pending…"; }
  else el.hidden = true;
}
function scheduleFastRender() {
  if (state.fastRafId !== null) return;
  state.fastRafId = requestAnimationFrame(function () { state.fastRafId = null; renderFast(); });
}
function scheduleHeavy(delay) {
  markStale();
  scheduleFastRender();
  if (state.heavyTimer) clearTimeout(state.heavyTimer);
  state.heavyTimer = setTimeout(function () { state.heavyTimer = null; startHeavyJob(); }, delay === undefined ? 200 : delay);
}
function startHeavyJob() {
  if (!state.model) return;
  var gen = ++state.jobGen;
  state.computing = true;
  updateComputeUI();
  computePaper(gen).then(
    function (result) {
      if (gen !== state.jobGen) return;
      state.computing = false;
      if (result) {
        state.rawPaper = result.rawPaper; state.rawStats = result.rawStats;
        state.finalPaths = result.finalPaths; state.finalStats = result.finalStats;
        state.lastComputeMs = result.ms;
        state.pathsStale = false;
        var db = $("downloadBtn"); if (db) db.disabled = false;
        renderPaths();
        updateStats();
      }
      updateComputeUI();
    },
    function () { if (gen === state.jobGen) { state.computing = false; updateComputeUI(); } });
}
function scheduleRecompute(ms) {
  // callers pass small delays from drags/sliders; stage 1 is immediate via rAF,
  // stage 2 still waits for the interaction to settle
  scheduleHeavy(Math.max(ms || 0, 160));
}
function bindPair(rId, nId, get, set, after) {
  var r = $(rId), n = $(nId);
  function sync() { var v = get(); r.value = v; n.value = (Math.round(v * 100) / 100); }
  r.addEventListener("input", function () { set(parseFloat(r.value)); n.value = r.value; if (after) after(); });
  n.addEventListener("change", function () { var v = parseFloat(n.value); if (isFinite(v)) { set(v); r.value = v; if (after) after(); } });
  return sync;
}
var syncs = [];
function afterCam(fit) { if (fit) state.fitRequested = true; syncCameraUI(); scheduleRecompute(30); }
syncs.push(bindPair("azR", "azN", function () { return state.cam.az; }, function (v) { state.cam.az = clamp(v, -180, 180); if (S.snap) state.cam.az = Math.round(state.cam.az / 15) * 15; }, function () { afterCam(false); }));
syncs.push(bindPair("elR", "elN", function () { return state.cam.el; }, function (v) { state.cam.el = clamp(v, -90, 90); if (S.snap) state.cam.el = Math.round(state.cam.el / 15) * 15; }, function () { afterCam(false); }));
syncs.push(bindPair("rollR", "rollN", function () { return state.cam.roll; }, function (v) { state.cam.roll = clamp(v, -180, 180); }, function () { afterCam(false); }));
syncs.push(bindPair("distR", "distN", function () { return state.cam.dist; }, function (v) { state.cam.dist = Math.max(v, 1); }, function () { afterCam(false); }));
syncs.push(bindPair("fovR", "fovN", function () { return state.cam.fov; }, function (v) { state.cam.fov = clamp(v, 10, 100); state.fitDist = fitDistFor(state.model, state.cam.fov); }, function () { afterCam(false); }));
function panValues() {
  var B = camBasis(state.cam), o = vsub(state.cam.target, state.model.center);
  return [vdot(o, B.r), vdot(o, B.u)];
}
function setPan(axis, val) {
  var B = camBasis(state.cam), o = vsub(state.cam.target, state.model.center);
  var px = vdot(o, B.r), py = vdot(o, B.u), pz = vdot(o, B.b);
  if (axis === 0) px = val; else py = val;
  state.cam.target = [state.model.center[0] + B.r[0] * px + B.u[0] * py + B.b[0] * pz,
                      state.model.center[1] + B.r[1] * px + B.u[1] * py + B.b[1] * pz,
                      state.model.center[2] + B.r[2] * px + B.u[2] * py + B.b[2] * pz];
}
var panSyncX = bindPair("panXR", "panXN", function () { return panValues()[0]; }, function (v) { setPan(0, v); }, function () { afterCam(false); });
var panSyncY = bindPair("panYR", "panYN", function () { return panValues()[1]; }, function (v) { setPan(1, v); }, function () { afterCam(false); });
["txN", "tyN", "tzN"].forEach(function (id, i) {
  $(id).addEventListener("change", function () {
    var v = parseFloat($(id).value); if (isFinite(v)) { state.cam.target[i] = v; afterCam(false); }
  });
});
function syncCameraUI() {
  syncs.forEach(function (f) { f(); });
  panSyncX(); panSyncY();
  $("txN").value = Math.round(state.cam.target[0] * 10) / 10;
  $("tyN").value = Math.round(state.cam.target[1] * 10) / 10;
  $("tzN").value = Math.round(state.cam.target[2] * 10) / 10;
  $("projPersp").classList.toggle("on", !state.cam.ortho);
  $("projOrtho").classList.toggle("on", state.cam.ortho);
  $("fovCtl").style.opacity = state.cam.ortho ? 0.45 : 1;
  $("distR").min = Math.max(1, Math.round(state.fitDist * 0.15)); $("distR").max = Math.round(state.fitDist * 4);
  $("panXR").min = -Math.round(state.model.radius * 1.5); $("panXR").max = Math.round(state.model.radius * 1.5);
  $("panYR").min = -Math.round(state.model.radius * 1.5); $("panYR").max = Math.round(state.model.radius * 1.5);
  updateReadout();
}
$("projPersp").addEventListener("click", function () { state.cam.ortho = false; afterCam(true); });
$("projOrtho").addEventListener("click", function () { state.cam.ortho = true; afterCam(true); });
$("snapChk").addEventListener("change", function () { S.snap = this.checked; if (S.snap) { state.cam.az = Math.round(state.cam.az / 15) * 15; state.cam.el = Math.round(state.cam.el / 15) * 15; afterCam(false); } });
$("fitBtn").addEventListener("click", function () { state.fitRequested = true; state.cam.dist = state.fitDist; afterCam(true); });
var PRESETS = { front: [-90, 0], back: [90, 0], left: [180, 0], right: [0, 0], top: [0, 89.9], bottom: [0, -89.9], iso: [45, 35.26] };
document.querySelectorAll("[data-preset]").forEach(function (btn) {
  btn.addEventListener("click", function () {
    var p = PRESETS[btn.getAttribute("data-preset")];
    state.cam.az = p[0]; state.cam.el = p[1]; state.cam.roll = 0; state.cam.target = state.model.center.slice(); state.cam.dist = state.fitDist;
    afterCam(true);
  });
});
/* custom view slots */
function camJSON() { return { az: +state.cam.az.toFixed(2), el: +state.cam.el.toFixed(2), roll: +state.cam.roll.toFixed(2), dist: +state.cam.dist.toFixed(1), target: state.cam.target.map(function (x) { return +x.toFixed(2); }), ortho: state.cam.ortho, fov: state.cam.fov }; }
function applyCam(o) {
  if (typeof o.az === "number") state.cam.az = clamp(o.az, -180, 180);
  if (typeof o.el === "number") state.cam.el = clamp(o.el, -90, 90);
  if (typeof o.roll === "number") state.cam.roll = clamp(o.roll, -180, 180);
  if (typeof o.dist === "number") state.cam.dist = Math.max(o.dist, 1);
  if (Array.isArray(o.target) && o.target.length === 3) state.cam.target = o.target.map(Number);
  if (typeof o.ortho === "boolean") state.cam.ortho = o.ortho;
  if (typeof o.fov === "number") state.cam.fov = clamp(o.fov, 10, 100);
  afterCam(true);
}
for (var si = 0; si < 3; si++) {
  (function (i) {
    $("slotSave" + i).addEventListener("click", function () {
      state.customViews[i] = camJSON();
      $("slotState" + i).textContent = "az " + state.customViews[i].az + "° el " + state.customViews[i].el + "° d " + state.customViews[i].dist;
    });
    $("slotLoad" + i).addEventListener("click", function () { if (state.customViews[i]) applyCam(JSON.parse(JSON.stringify(state.customViews[i]))); });
  })(si);
}
$("copyCam").addEventListener("click", function () {
  var txt = JSON.stringify(camJSON());
  function done() { $("pasteMsg").textContent = "Copied."; $("pasteBox").classList.add("open"); $("pasteText").value = txt; }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, done);
  else done();
});
$("pasteCam").addEventListener("click", function () { $("pasteBox").classList.toggle("open"); $("pasteMsg").textContent = ""; });
$("pasteCancel").addEventListener("click", function () { $("pasteBox").classList.remove("open"); });
$("pasteApply").addEventListener("click", function () {
  try { applyCam(JSON.parse($("pasteText").value)); $("pasteMsg").textContent = "Applied."; }
  catch (e) { $("pasteMsg").textContent = "Invalid JSON."; }
});
/* turntable */
var turnOn = false, lastTurn = 0;
$("turnChk").addEventListener("change", function () { turnOn = this.checked; lastTurn = performance.now(); if (turnOn) requestAnimationFrame(turnStep); else scheduleHeavy(150); });
function turnStep(now) {
  if (!turnOn) return;
  var dt = (now - lastTurn) / 1000; lastTurn = now;
  state.cam.az = ((state.cam.az + dt * 14 + 180) % 360 + 360) % 360 - 180;
  syncCameraUI(); renderFast(); scheduleHeavy(400); // fast preview per frame; heavy work keeps deferring while it spins
  requestAnimationFrame(turnStep);
}
/* HLR + output settings */
function bindSetting(rId, nId, key, after) {
  return bindPair(rId, nId, function () { return S[key]; }, function (v) { S[key] = v; }, after);
}
bindSetting("marginR", "marginN", "margin", function () { state.fitRequested = true; scheduleRecompute(30); });
/* canvas orientation: DISPLAY-ONLY. The physical bed stays 118 x 140 for
   all computation and export; the toggle only turns the paper on screen
   (see paper.js). No refit, no stage-2 recompute — the existing paths are
   just redrawn turned. */
function syncOrientationUI() {
  $("orientPortrait").classList.toggle("on", S.orient === "portrait");
  $("orientLandscape").classList.toggle("on", S.orient === "landscape");
  $("bedLabel").textContent = "Bed " + BED_W + " × " + BED_H + " mm";
}
function setOrientation(o) {
  if (S.orient === o) { syncOrientationUI(); return; }
  S.orient = o;
  syncOrientationUI();
  state.lastFastSig = null; state.lastFastModel = null; // paper turned: force a redraw at the new size
  sizeCanvas();
  render();
}
$("orientPortrait").addEventListener("click", function () { setOrientation("portrait"); });
$("orientLandscape").addEventListener("click", function () { setOrientation("landscape"); });
$("hlrChk").addEventListener("change", function () { S.hlr = this.checked; scheduleRecompute(30); });
$("showHiddenChk").addEventListener("change", function () { S.showHidden = this.checked; render(); });
$("shadingSel").addEventListener("change", function () { S.shading = this.value; scheduleRecompute(30); });

/* ---- configurable tools ---- */
function persistTools() { saveTools(localStorage, state.tools, S.penFor); }

function buildCategorySelects() {
  CATEGORIES.forEach(function (g) {
    var sel = $("pen" + g.charAt(0).toUpperCase() + g.slice(1));
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    state.tools.forEach(function (tool) {
      var op = document.createElement("option"); op.value = tool.id; op.textContent = tool.id + " " + tool.name; sel.appendChild(op);
    });
    sel.value = toolById(state.tools, S.penFor[g]) ? S.penFor[g] : state.tools[0].id;
    S.penFor[g] = sel.value;
  });
}

function renderTools() {
  var list = $("penList");
  while (list.firstChild) list.removeChild(list.firstChild);
  state.tools.forEach(function (tool) {
    var row = document.createElement("div"); row.className = "penrow toolrow";
    var lab = document.createElement("label"); lab.className = "chk";
    var cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = tool.enabled;
    cb.title = "Enable this tool";
    cb.addEventListener("change", function () { state.tools = setToolEnabled(state.tools, tool.id, cb.checked); persistTools(); render(); });
    lab.appendChild(cb);
    var sw = document.createElement("input"); sw.type = "color"; sw.className = "swatchpick"; sw.value = tool.color;
    sw.title = "Tool colour";
    var hex = document.createElement("input"); hex.type = "text"; hex.className = "hex"; hex.value = tool.color; hex.maxLength = 7;
    hex.title = "Hex colour, e.g. #e42e2a";
    function applyColor(value) {
      var next = setToolColor(state.tools, tool.id, value);
      if (next === state.tools) { hex.value = tool.color; return; } // invalid: revert
      state.tools = next;
      var t = toolById(state.tools, tool.id);
      sw.value = t.color; hex.value = t.color;
      persistTools(); render();
    }
    sw.addEventListener("input", function () { applyColor(sw.value); });
    hex.addEventListener("change", function () { applyColor(hex.value.trim()); });
    var nm = document.createElement("input"); nm.type = "text"; nm.className = "nm"; nm.value = tool.name;
    nm.title = "Tool name";
    nm.addEventListener("change", function () {
      state.tools = setToolName(state.tools, tool.id, nm.value);
      persistTools(); buildCategorySelects(); render();
    });
    var rm = document.createElement("button"); rm.className = "small toolremove"; rm.textContent = "×";
    rm.title = state.tools.length <= 1 ? "At least one tool is required" : "Remove this tool";
    rm.disabled = state.tools.length <= 1;
    rm.addEventListener("click", function () {
      var r = removeTool(state.tools, S.penFor, tool.id);
      if (!r.removed) return;
      state.tools = r.tools; S.penFor = r.penFor;
      persistTools(); renderTools(); buildCategorySelects(); render();
    });
    row.appendChild(lab); row.appendChild(sw); row.appendChild(hex); row.appendChild(nm); row.appendChild(rm);
    list.appendChild(row);
  });
  CATEGORIES.forEach(function (g) {
    var sel = $("pen" + g.charAt(0).toUpperCase() + g.slice(1));
    sel.onchange = function () { S.penFor[g] = sel.value; persistTools(); render(); };
  });
}
$("addToolBtn").addEventListener("click", function () {
  var r = addTool(state.tools);
  state.tools = r.tools;
  persistTools(); renderTools(); buildCategorySelects(); render();
});
$("resetToolsBtn").addEventListener("click", function () {
  state.tools = defaultTools(); S.penFor = defaultPenFor();
  persistTools(); renderTools(); buildCategorySelects(); render();
});

/* download */
$("downloadBtn").addEventListener("click", function () {
  if (state.pathsStale || !state.finalPaths) { $("dlMsg").textContent = "Paths are still computing."; return; }
  var svg = buildSVG(state.finalPaths, { tools: state.tools, penFor: S.penFor, showHidden: S.showHidden });
  var blob = new Blob([svg], { type: "image/svg+xml" });
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url; a.download = (state.model.name || "model").replace(/\.stl$/i, "").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() + "-plotter.svg";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  $("dlMsg").textContent = "Saved " + fmt(new Blob([svg]).size / 1024, 1) + " KB SVG.";
});
/* ============================ model loading =========================== */
function loadModel(name, tris, partInfo) {
  state.model = prepareModel(name, tris, partInfo);
  $("modelName").textContent = name;
  state.fitDist = fitDistFor(state.model, state.cam.fov);
  state.cam.target = state.model.center.slice();
  state.cam.dist = state.fitDist;
  state.fitRequested = true;
  syncCameraUI();
  state.finalPaths = null; // never show or export the previous model's paths
  renderFast();    // stage 1: wireframe preview immediately
  scheduleHeavy(60); // stage 2: accurate paths shortly after
}
document.querySelectorAll("[data-sample]").forEach(function (btn) {
  btn.addEventListener("click", function () {
    var kind = btn.getAttribute("data-sample");
    var s = sampleModel(kind);
    var names = { cube: "Cube (built-in)", sphere: "Low-poly sphere (built-in)", torus: "Torus (built-in)", icosa: "Icosahedron (built-in)", frame: "Printer frame (built-in)" };
    loadModel(names[kind], s.tris);
  });
});
$("pickBtn").addEventListener("click", function () { $("fileInput").click(); });
$("fileInput").addEventListener("change", function () {
  if (this.files && this.files.length) readFiles(Array.prototype.slice.call(this.files));
  this.value = "";
});
function readFile(file) {
  file.arrayBuffer().then(function (buf) {
    try { loadModel(file.name, parseSTL(buf)); }
    catch (e) { $("modelName").textContent = "Could not load " + file.name + ": " + e.message; }
  });
}
// Several .stl files at once load as one multi-part model: the triangles
// are concatenated and each triangle remembers its file, so the "Part
// colours" shading mode can colour each part by the colour in its file
// name (Mini Skyline names parts "... - XXXXXX.stl").
function readFiles(files) {
  var stlFiles = files.filter(function (f) { return /\.stl$/i.test(f.name); });
  if (!stlFiles.length) { $("modelName").textContent = "No .stl files in that selection."; return; }
  if (stlFiles.length === 1) { readFile(stlFiles[0]); return; }
  Promise.all(stlFiles.map(function (f) { return f.arrayBuffer().then(function (buf) { return { name: f.name, tris: parseSTL(buf) }; }); }))
    .then(function (parsed) {
      var total = 0;
      parsed.forEach(function (p) { total += p.tris.length / 9; });
      var tris = new Float32Array(total * 9);
      var facePart = new Int32Array(total);
      var parts = parsed.map(function (p) { return { name: p.name, color: partColorFromName(p.name) }; });
      var o = 0, ti = 0;
      parsed.forEach(function (p, pi) {
        tris.set(p.tris, o); o += p.tris.length;
        var n = p.tris.length / 9;
        for (var i = 0; i < n; i++) facePart[ti++] = pi;
      });
      var base = parsed[0].name.replace(/\.stl$/i, "");
      loadModel(base + " + " + (parsed.length - 1) + " more parts", tris, { facePart: facePart, parts: parts });
    })
    .catch(function (e) { $("modelName").textContent = "Could not load those files: " + e.message; });
}
["dragenter", "dragover"].forEach(function (ev) { document.addEventListener(ev, function (e) { e.preventDefault(); $("app").classList.add("dropping"); }); });
["dragleave", "drop"].forEach(function (ev) { document.addEventListener(ev, function (e) { e.preventDefault(); if (ev === "drop" || !e.relatedTarget) $("app").classList.remove("dropping"); }); });
document.addEventListener("drop", function (e) {
  var fs = e.dataTransfer && e.dataTransfer.files;
  if (fs && fs.length) readFiles(Array.prototype.slice.call(fs));
});
/* ========================= canvas interaction ========================= */
var drag = null;
paperBox().addEventListener("pointerdown", function (e) {
  if (e.button === 2) e.preventDefault(); // right-drag pans; menu suppressed below
  paperBox().setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 2 };
  paperBox().focus();
});
paperBox().addEventListener("pointermove", function (e) {
  if (!drag) return;
  var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  // Screen deltas -> paper deltas: in landscape the paper is turned, so
  // screen-right is paper-down (paper.js). Orbit and pan then use the
  // paper deltas exactly as before.
  var d = displayDeltaToPaper(dx, dy, S.orient);
  if (drag.pan) {
    var ppm = stagePpm(), s = paperScaleFor(state.cam, state.fitDist, state.curScale);
    // Model units per screen px for ~1:1 pointer tracking. Ortho projects view
    // units straight onto paper (s*ppm screen px per unit). Perspective first
    // scales view units by focal/dist at the target depth, so invert that too —
    // omitting it under-panned by dist/focal (≈30× at the fit distance).
    var wpp = state.cam.ortho ? 1 / (ppm * s)
                        : Math.max(state.cam.dist, 1e-6) * Math.tan(state.cam.fov * DEG / 2) / (ppm * s);
    var B = camBasis(state.cam);
    state.cam.target = [state.cam.target[0] - B.r[0] * d.dx * wpp + B.u[0] * d.dy * wpp,
                 state.cam.target[1] - B.r[1] * d.dx * wpp + B.u[1] * d.dy * wpp,
                 state.cam.target[2] - B.r[2] * d.dx * wpp + B.u[2] * d.dy * wpp];
  } else {
    orbitBy(state.cam, S.snap, -d.dx, d.dy);
  }
  syncCameraUI(); scheduleRecompute(0);
});
["pointerup", "pointercancel"].forEach(function (ev) { paperBox().addEventListener(ev, function () { var was = drag; drag = null; if (ev === "pointerup" && was) scheduleHeavy(40); }); });
paperBox().addEventListener("contextmenu", function (e) { e.preventDefault(); });
paperBox().addEventListener("wheel", function (e) {
  e.preventDefault();
  var f = Math.exp(e.deltaY * 0.0012);
  state.cam.dist = clamp(state.cam.dist * f, Math.max(1, state.fitDist * 0.1), state.fitDist * 6);
  syncCameraUI(); scheduleRecompute(0);
}, { passive: false });
document.addEventListener("keydown", function (e) {
  var t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
  var step = e.shiftKey ? 7.5 : 1.5, used = true;
  if (e.key === "ArrowLeft") state.cam.az -= step;
  else if (e.key === "ArrowRight") state.cam.az += step;
  else if (e.key === "ArrowUp") state.cam.el = clamp(state.cam.el + step, -90, 90);
  else if (e.key === "ArrowDown") state.cam.el = clamp(state.cam.el - step, -90, 90);
  else used = false;
  if (used) { e.preventDefault(); if (S.snap) { state.cam.az = Math.round(state.cam.az / 15) * 15; state.cam.el = Math.round(state.cam.el / 15) * 15; } syncCameraUI(); scheduleRecompute(0); }
});
window.addEventListener("resize", function () { render(); });
/* ================================ init ================================ */
export function initApp() {
  // seed control values from S
  $("marginR").value = S.margin; $("marginN").value = S.margin;
  $("hlrChk").checked = S.hlr;
  $("showHiddenChk").checked = S.showHidden;
  $("shadingSel").value = S.shading;
  // Restore the persisted tool list (defaults when nothing valid stored).
  var stored = null;
  try { stored = loadTools(localStorage); } catch (e) { stored = null; }
  if (stored) { state.tools = stored.tools; S.penFor = stored.penFor; }
  renderTools();
  buildCategorySelects();
  syncOrientationUI();
  var s = sampleModel("sphere");
  loadModel("Low-poly sphere (built-in)", s.tris);
}
