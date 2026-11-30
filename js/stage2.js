// Stage 2 (deferred): z-buffer HLR + pen-width cleanup. The heavy work
// runs in a Web Worker (js/stage2-worker.js, a module worker sharing the
// HLR code) so the UI never freezes; if workers are unavailable it falls
// back to the same code on the main thread, chunked between groups.
// Generation checks discard results if the camera moved meanwhile.
// computePaper returns { rawPaper, rawStats, finalPaths, finalStats, ms }
// or null when the job was cancelled/superseded; the caller (ui.js)
// applies the result and redraws.
import { BED_W, BED_H } from "./constants.js";
import { S, state } from "./state.js";
import { viewTransform } from "./camera.js";
import { buildDepthBuffer, classifyEdges } from "./hlr.js";
import { shadeFaces, recolourPaths } from "./shading.js";
import { cleanupGroup, pathStats } from "./cleanup.js";
import { computeFit, paperScaleFor, toPaperSeg, applyFit } from "./paper.js";

function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }

var stage2Worker = null, workerFailed = false, sentModelRef = null, sentModelId = 0, pendingStage2 = null;

function packModelForWorker(id) {
  // The model already carries packed edge arrays (geometry.js); the
  // worker needs exactly those plus the triangle/vertex data, and the
  // part identity for the "Part colours" shading mode.
  return { type: "model", id: id, tris: state.model.tris, count: state.model.count,
           vcount: state.model.vcount, radius: state.model.radius,
           edgesA: state.model.edgesA, edgesB: state.model.edgesB,
           edgesFOff: state.model.edgesFOff, edgesF: state.model.edgesF,
           vpos: state.model.vpos, faceNormals: state.model.faceNormals,
           faceCenters: state.model.faceCenters, facePart: state.model.facePart,
           parts: state.model.parts };
}

// The shading tools the worker needs: id + colour + enabled flag only
// (the full tool objects carry nothing else the worker uses).
function packTools() {
  return state.tools.map(function (t) { return { id: t.id, color: t.color, enabled: t.enabled }; });
}

export function ensureStage2Worker() {
  if (stage2Worker || workerFailed) return stage2Worker;
  try {
    if (typeof Worker === "undefined") throw new Error("workers unavailable");
    stage2Worker = new Worker(new URL("./stage2-worker.js", import.meta.url), { type: "module" });
    stage2Worker.onmessage = function (e) {
      var m = e.data, p = pendingStage2;
      if (!m || !p || m.gen !== p.gen) return;
      pendingStage2 = null;
      if (m.type === "result") p.resolve(m);
      else if (m.type === "error") p.reject(new Error(m.message || "worker error"));
    };
    stage2Worker.onerror = function () {
      workerFailed = true;
      var p = pendingStage2; pendingStage2 = null;
      try { stage2Worker.terminate(); } catch (e) { /* ignore */ }
      stage2Worker = null;
      if (p) p.reject(new Error("worker failed"));
    };
  } catch (e) { workerFailed = true; stage2Worker = null; }
  return stage2Worker;
}

export function cancelStage2Worker() {
  if (stage2Worker) { try { stage2Worker.postMessage({ type: "cancel" }); } catch (e) { /* ignore */ } }
  if (pendingStage2) { var p = pendingStage2; pendingStage2 = null; p.reject(new Error("cancelled")); }
}

function runStage2InWorker(gen, job) {
  return new Promise(function (resolve, reject) {
    var w = ensureStage2Worker();
    if (!w) { reject(new Error("workers unavailable")); return; }
    if (sentModelRef !== state.model) {
      sentModelId++;
      try { w.postMessage(packModelForWorker(sentModelId)); } catch (e) { reject(e); return; }
      sentModelRef = state.model;
    }
    job.type = "job"; job.gen = gen; job.modelId = sentModelId;
    pendingStage2 = { gen: gen, resolve: resolve, reject: reject };
    try { w.postMessage(job); }
    catch (e) { pendingStage2 = null; reject(e); }
  });
}

async function runCleanupAsync(gen) {
  var finalPaths = {};
  var tot = { paths: 0, ink: 0, lifts: 0, minutes: 0 };
  var groups = ["silhouette", "feature", "boundary", "hidden", "shade"];
  for (var gi = 0; gi < groups.length; gi++) {
    var g = groups[gi];
    finalPaths[g] = cleanupGroup(state.rawPaper[g] || []);
    if (g !== "hidden") { var st = pathStats(finalPaths[g]); tot.paths += st.paths; tot.ink += st.ink; tot.lifts += st.lifts; tot.minutes += st.minutes; }
    if (gen !== undefined && gen !== state.jobGen) return null;
    await tick(); // yield between groups so the UI never freezes mid-cleanup
  }
  // Colour modes that work on finished paths (direction: mean stroke
  // angle; order: 8 equal-ink bands along the drawing) recolour after
  // cleanup — see js/shading.js. Order splits paths, so the totals are
  // recomputed from the recoloured paths.
  if (S.shading === "direction" || S.shading === "order") {
    finalPaths = recolourPaths(finalPaths, S.shading, packTools());
    tot = { paths: 0, ink: 0, lifts: 0, minutes: 0 };
    for (var g2 of groups) {
      if (g2 === "hidden") continue;
      var st2 = pathStats(finalPaths[g2]);
      tot.paths += st2.paths; tot.ink += st2.ink; tot.lifts += st2.lifts; tot.minutes += st2.minutes;
    }
  }
  return { finalPaths: finalPaths, finalStats: tot };
}

export async function computePaper(gen) {
  if (!state.model) return null;
  var t0 = performance.now();
  var model = state.model, cam = state.cam;
  // The fit is evaluated at the reference distance (fitDist), not the
  // camera's current distance — see paper.js. That is what makes
  // perspective zoom change the size instead of being re-normalised away.
  var fit = computeFit(model, cam, { margin: S.margin, refDist: state.fitDist });
  applyFit(state, fit, S.autoFitScale);
  var s = paperScaleFor(cam, state.fitDist, state.curScale);
  var done = false, result = null;
  if (!workerFailed) {
    try {
      var res = await runStage2InWorker(gen, {
        hlr: S.hlr, bedW: BED_W, bedH: BED_H, fitC: [state.fitC[0], state.fitC[1]], scale: s, paperScale: fit.fitScale,
        cam: { az: cam.az, el: cam.el, roll: cam.roll, dist: cam.dist,
               target: [cam.target[0], cam.target[1], cam.target[2]], ortho: cam.ortho, fov: cam.fov },
        shading: S.shading, tools: packTools(), penFor: S.penFor,
      });
      if (gen !== state.jobGen) return null;
      result = { rawPaper: res.rawPaper, rawStats: res.rawStats, finalPaths: res.finalPaths,
                 finalStats: res.finalStats, ms: Math.round(res.ms) };
      done = true;
    } catch (e) { /* worker unavailable or job failed: fall back to local compute */ }
  }
  if (!done) {
    if (gen !== state.jobGen) return null;
    var V = viewTransform(model, cam);
    var opts = { cam: cam, tick: tick, isCancelled: function () { return gen !== state.jobGen; } };
    var DB = await buildDepthBuffer(model, V, fit.fitScale, opts);
    if (gen !== state.jobGen) return null;
    var cres = await classifyEdges(model, V, DB, s, { cam: cam, hlr: S.hlr, tick: tick, isCancelled: opts.isCancelled,
      shading: S.shading, tools: packTools(), penFor: S.penFor });
    if (gen !== state.jobGen) return null;
    var rawPaper = { silhouette: [], feature: [], boundary: [], hidden: [], shade: [] };
    var ink = 0, visSegs = 0;
    ["silhouette", "feature", "boundary", "hidden"].forEach(function (g) {
      cres.groups[g].forEach(function (seg) {
        var ps = toPaperSeg(seg, state.fitC, s);
        rawPaper[g].push(ps);
        if (g !== "hidden") { ink += Math.hypot(ps[2] - ps[0], ps[3] - ps[1]); visSegs++; }
      });
    });
    // Light hatch: Lambert-shaded faces, in the same job as the outlines.
    if (S.shading === "hatch") {
      var hatch = await shadeFaces(model, V, DB, { tools: packTools(), paperScale: s, tick: tick, isCancelled: opts.isCancelled });
      if (gen !== state.jobGen) return null;
      if (hatch) hatch.forEach(function (seg) {
        var ps = toPaperSeg(seg, state.fitC, s);
        rawPaper.shade.push(ps);
        ink += Math.hypot(ps[2] - ps[0], ps[3] - ps[1]); visSegs++;
      });
    }
    state.rawPaper = rawPaper;
    state.rawStats = { visSegs: visSegs, hidSegs: cres.counts.hidden, inkBefore: ink, counts: cres.counts };
    var cleaned = await runCleanupAsync(gen);
    if (!cleaned || gen !== state.jobGen) return null;
    result = { rawPaper: rawPaper, rawStats: state.rawStats, finalPaths: cleaned.finalPaths,
               finalStats: cleaned.finalStats, ms: Math.round(performance.now() - t0) };
  }
  return result;
}
