// Shared test helper: run the whole stage-2 pipeline in Node using the
// same modules the worker uses (camera -> depth buffer -> classify ->
// paper transform -> cleanup). This is the computation the browser runs
// in the worker; the smoke test covers the worker transport itself.
import { sampleModel } from "../js/stl.js";
import { prepareModel } from "../js/geometry.js";
import { viewTransform, fitDistFor } from "../js/camera.js";
import { buildDepthBuffer, classifyEdges } from "../js/hlr.js";
import { cleanupGroup, pathStats } from "../js/cleanup.js";
import { computeFit, paperScaleFor, toPaperSeg } from "../js/paper.js";

const tick = () => Promise.resolve();
const notCancelled = () => false;

export function defaultCam(over = {}) {
  return { az: 45, el: 32, roll: 0, dist: 300, target: [0, 0, 0], ortho: false, fov: 40, ...over };
}

export { fitDistFor } from "../js/camera.js";

export async function runPipeline(kind, camOver = {}, { hlr = true, margin = 5, shading = "single", tools = null, penFor = null, partInfo = null } = {}) {
  const model = prepareModel(kind, sampleModel(kind).tris, partInfo);
  const cam = defaultCam(camOver);
  const fitDist = fitDistFor(model, cam.fov);
  if (camOver.dist === undefined) cam.dist = fitDist;
  cam.target = model.center.slice();
  const fit = computeFit(model, cam, { margin, refDist: fitDist });
  const s = paperScaleFor(cam, fitDist, fit.fitScale);
  const V = viewTransform(model, cam);
  const DB = await buildDepthBuffer(model, V, fit.fitScale, { cam, tick, isCancelled: notCancelled });
  const res = await classifyEdges(model, V, DB, s, { cam, hlr, tick, isCancelled: notCancelled, shading, tools, penFor });
  const rawPaper = { silhouette: [], feature: [], boundary: [], hidden: [] };
  let visSegs = 0, inkBefore = 0;
  for (const g of ["silhouette", "feature", "boundary", "hidden"]) {
    for (const seg of res.groups[g]) {
      const ps = toPaperSeg(seg, fit.fitC, s);
      rawPaper[g].push(ps);
      if (g !== "hidden") { inkBefore += Math.hypot(ps[2] - ps[0], ps[3] - ps[1]); visSegs++; }
    }
  }
  const finalPaths = {};
  let totPaths = 0, totInk = 0;
  for (const g of ["silhouette", "feature", "boundary", "hidden"]) {
    finalPaths[g] = cleanupGroup(rawPaper[g]);
    const st = pathStats(finalPaths[g]);
    if (g !== "hidden") { totPaths += st.paths; totInk += st.ink; }
  }
  return { model, cam, fitDist, fit, scale: s, counts: res.counts, visSegs, hidSegs: res.counts.hidden,
           inkBefore, rawPaper, finalPaths, totPaths, totInk, groups: res.groups };
}
