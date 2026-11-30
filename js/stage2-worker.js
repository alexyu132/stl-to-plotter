// Stage-2 worker: z-buffer HLR + pen-width cleanup.
// A module worker (loaded with { type: "module" }) so it shares the
// HLR / cleanup / camera code with the main thread (hlr.js, cleanup.js,
// camera.js) instead of carrying a second copy, as the original
// single-file build did. No DOM, no shared globals with the page.
// Protocol:
//   in  {type:"model", id, tris, edgesA, edgesB, edgesFOff, edgesF, vpos,
//        faceNormals, faceCenters, count, vcount, radius}
//   in  {type:"job", gen, modelId, cam:{az,el,roll,dist,target,ortho,fov},
//        hlr, fitC:[x,y], scale, paperScale}
//   in  {type:"cancel"}
//   out {type:"result", gen, rawPaper, rawStats, finalPaths, finalStats, ms, dbW, dbH}
//   out {type:"error", gen, message}
import { viewTransform } from "./camera.js";
import { buildDepthBuffer, classifyEdges } from "./hlr.js";
import { shadeFaces, recolourPaths } from "./shading.js";
import { cleanupGroup, pathStats } from "./cleanup.js";
import { toPaperSeg } from "./paper.js";

var M = null, M_ID = -1, latestGen = -1;

/* Fast task yield: lets cancel/job messages land between chunks without the
   ~1 ms floor of setTimeout(0). Falls back to setTimeout where MessageChannel
   is unavailable. */
var tickChan = null, tickResolve = null;
try {
  tickChan = new MessageChannel();
  tickChan.port1.onmessage = function () { if (tickResolve) { var r = tickResolve; tickResolve = null; r(); } };
} catch (e) { tickChan = null; }
function tick() {
  return new Promise(function (r) {
    if (tickChan) { tickResolve = r; tickChan.port2.postMessage(0); }
    else setTimeout(r, 0);
  });
}

async function runJob(msg) {
  var gen = msg.gen, cam = msg.cam;
  var t0 = performance.now();
  var V = viewTransform(M, cam);
  var DB = await buildDepthBuffer(M, V, msg.paperScale, { cam: cam, tick: tick, isCancelled: function () { return gen !== latestGen; } });
  if (!DB || gen !== latestGen) return;
  var res = await classifyEdges(M, V, DB, msg.scale, { cam: cam, hlr: !!msg.hlr, tick: tick, isCancelled: function () { return gen !== latestGen; },
    shading: msg.shading || "single", tools: msg.tools || null, penFor: msg.penFor || null });
  if (!res || gen !== latestGen) return;
  var fitC = msg.fitC, s = msg.scale;
  var rawPaper = { silhouette: [], feature: [], boundary: [], hidden: [], shade: [] };
  var ink = 0, visSegs = 0;
  ["silhouette", "feature", "boundary", "hidden"].forEach(function (g) {
    res.groups[g].forEach(function (seg) {
      // bedW/bedH in the job are always the physical 118 x 140 bed
      // (orientation is display-only), so toPaperSeg's centring applies.
      var ps = toPaperSeg(seg, fitC, s);
      rawPaper[g].push(ps);
      if (g !== "hidden") { ink += Math.hypot(ps[2] - ps[0], ps[3] - ps[1]); visSegs++; }
    });
  });
  if (msg.shading === "hatch") {
    var hatch = await shadeFaces(M, V, DB, { tools: msg.tools || [], paperScale: s, tick: tick, isCancelled: function () { return gen !== latestGen; } });
    if (!hatch || gen !== latestGen) return;
    hatch.forEach(function (seg) {
      var ps = toPaperSeg(seg, fitC, s);
      rawPaper.shade.push(ps);
      ink += Math.hypot(ps[2] - ps[0], ps[3] - ps[1]); visSegs++;
    });
  }
  var rawStats = { visSegs: visSegs, hidSegs: res.counts.hidden, inkBefore: ink, counts: res.counts };
  var finalPaths = {}, tot = { paths: 0, ink: 0, lifts: 0, minutes: 0 };
  var groups = ["silhouette", "feature", "boundary", "hidden", "shade"];
  for (var gi = 0; gi < groups.length; gi++) {
    var g = groups[gi];
    finalPaths[g] = cleanupGroup(rawPaper[g]);
    if (g !== "hidden") { var st = pathStats(finalPaths[g]); tot.paths += st.paths; tot.ink += st.ink; tot.lifts += st.lifts; tot.minutes += st.minutes; }
    await tick(); if (gen !== latestGen) return;
  }
  // Post-cleanup colour modes (direction / order) — see stage2.js.
  if (msg.shading === "direction" || msg.shading === "order") {
    finalPaths = recolourPaths(finalPaths, msg.shading, msg.tools || []);
    tot = { paths: 0, ink: 0, lifts: 0, minutes: 0 };
    for (var g2 of groups) {
      if (g2 === "hidden") continue;
      var st2 = pathStats(finalPaths[g2]);
      tot.paths += st2.paths; tot.ink += st2.ink; tot.lifts += st2.lifts; tot.minutes += st2.minutes;
    }
  }
  self.postMessage({ type: "result", gen: gen, rawPaper: rawPaper, rawStats: rawStats,
                     finalPaths: finalPaths, finalStats: tot, ms: performance.now() - t0,
                     dbW: DB.W, dbH: DB.H });
}

self.onmessage = function (e) {
  var msg = e.data;
  if (!msg) return;
  if (msg.type === "cancel") { latestGen = -1; return; }
  if (msg.type === "model") {
    M_ID = msg.id;
    M = { tris: msg.tris, count: msg.count, vcount: msg.vcount, radius: msg.radius,
          edgesA: msg.edgesA, edgesB: msg.edgesB, edgesFOff: msg.edgesFOff, edgesF: msg.edgesF,
          vpos: msg.vpos, faceNormals: msg.faceNormals, faceCenters: msg.faceCenters,
          facePart: msg.facePart || null, parts: msg.parts || null };
    return;
  }
  if (msg.type === "job") {
    latestGen = msg.gen;
    if (!M || msg.modelId !== M_ID) {
      self.postMessage({ type: "error", gen: msg.gen, message: "model not loaded in worker" });
      return;
    }
    runJob(msg).catch(function (err) {
      self.postMessage({ type: "error", gen: msg.gen, message: String(err && err.message || err) });
    });
  }
};
