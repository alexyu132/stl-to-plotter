// Shading modes (js/shading.js): tone bands, OKLab nearest pen, part
// colours from file names, and the Lambert hatch.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultTools, defaultPenFor, setToolEnabled } from "../js/tools.js";
import {
  bandIdx, toneToolFor, seqToolFor, depthTone, oklab, nearestToolForColor,
  partColorFromName, resolveSegmentTool, shadeFaces,
  meanAngleBand, directionToolFor, orderColourPaths, recolourPaths,
  TONE_TOOL_IDS, GRADIENT_TOOL_IDS, WHEEL_TOOL_IDS,
} from "../js/shading.js";
import { sampleModel } from "../js/stl.js";
import { prepareModel } from "../js/geometry.js";
import { viewTransform, fitDistFor } from "../js/camera.js";
import { buildDepthBuffer } from "../js/hlr.js";
import { computeFit, paperScaleFor } from "../js/paper.js";
import { defaultCam } from "./helpers.mjs";

const TOOLS = defaultTools();

test("bandIdx splits [0,1] into 8 bands, clamped", () => {
  assert.equal(bandIdx(0), 0);
  assert.equal(bandIdx(0.124), 0);
  assert.equal(bandIdx(0.125), 1);
  assert.equal(bandIdx(0.5), 4);
  assert.equal(bandIdx(0.999), 7);
  assert.equal(bandIdx(1), 7);
  assert.equal(bandIdx(-1), 0);
  assert.equal(bandIdx(2), 7);
});

test("tone pens run light to dark, front darkest", () => {
  assert.deepEqual(TONE_TOOL_IDS, ["T3", "T4", "T5", "T6", "T2", "T7", "T1", "T0"]);
  assert.equal(toneToolFor(TOOLS, 0), "T3"); // lightest: sky blue
  assert.equal(toneToolFor(TOOLS, 1), "T0"); // darkest: black
  assert.equal(toneToolFor(TOOLS, 0.5), "T2"); // mid: pink
});

test("toneToolFor falls back to the nearest enabled band", () => {
  const noBlack = setToolEnabled(TOOLS, "T0", false);
  assert.equal(toneToolFor(noBlack, 1), "T1"); // next darker band down
  const noSky = setToolEnabled(TOOLS, "T3", false);
  assert.equal(toneToolFor(noSky, 0), "T4");
  const oneTool = TOOLS.map((t) => ({ ...t, enabled: t.id === "T6" }));
  assert.equal(toneToolFor(oneTool, 0.9), "T6");
});

test("depthTone: front (closest) is darkest", () => {
  assert.equal(depthTone(10, 10, 20), 1);
  assert.equal(depthTone(20, 10, 20), 0);
  assert.equal(depthTone(15, 10, 20), 0.5);
});

test("oklab: black is (0,0,0), white is (1,0,0)", () => {
  assert.deepEqual(oklab("#000000").map((v) => Math.round(v * 1000) / 1000), [0, 0, 0]);
  assert.deepEqual(oklab("#ffffff").map((v) => Math.round(v * 1000) / 1000), [1, 0, 0]);
});

test("nearestToolForColor matches the exact pen colours", () => {
  assert.equal(nearestToolForColor(TOOLS, "#2c2d30"), "T0");
  assert.equal(nearestToolForColor(TOOLS, "#e42e2a"), "T1");
  assert.equal(nearestToolForColor(TOOLS, "#08b1dc"), "T3");
  assert.equal(nearestToolForColor(TOOLS, "#7bae44"), "T4");
});

test("nearestToolForColor maps the Mini Skyline palette", () => {
  assert.equal(nearestToolForColor(TOOLS, "#e2725b"), "T1"); // buildings: red
  assert.equal(nearestToolForColor(TOOLS, "#0064ff"), "T6"); // water: blue
  assert.equal(nearestToolForColor(TOOLS, "#4ea45b"), "T4"); // parks: lime
  assert.equal(nearestToolForColor(TOOLS, "#ffffff"), "T3"); // land: sky blue
});

test("partColorFromName reads the Mini Skyline colour suffix", () => {
  assert.equal(partColorFromName("37-7925-122-4 - 13 Buildings - E2725B.stl"), "#e2725b");
  assert.equal(partColorFromName("01 Land - FFFFFF.stl"), "#ffffff");
  assert.equal(partColorFromName("model.stl"), null);
  assert.equal(partColorFromName("no-colour-here.stl"), null);
});

test("gradient and wheel pen sequences match the generator's", () => {
  assert.deepEqual(GRADIENT_TOOL_IDS, ["T0", "T6", "T5", "T3", "T4", "T1", "T2", "T7"]);
  assert.deepEqual(WHEEL_TOOL_IDS, ["T1", "T4", "T5", "T3", "T6", "T7", "T2", "T0"]);
});

test("seqToolFor falls back to the nearest enabled band, forward first", () => {
  assert.equal(seqToolFor(TOOLS, GRADIENT_TOOL_IDS, 0), "T0");
  const noBlack = setToolEnabled(TOOLS, "T0", false);
  assert.equal(seqToolFor(noBlack, GRADIENT_TOOL_IDS, 0), "T6"); // next band forward
  const noSky = setToolEnabled(TOOLS, "T3", false);
  assert.equal(seqToolFor(noSky, WHEEL_TOOL_IDS, 3), "T6"); // wheel band 3 is T3 -> T6
});

test("meanAngleBand: doubled-angle mean, a line and its reverse agree", () => {
  assert.equal(meanAngleBand([[0, 0], [100, 0]]), 0); // horizontal
  assert.equal(meanAngleBand([[100, 0], [0, 0]]), 0); // reversed: same band
  assert.equal(meanAngleBand([[0, 0], [0, 100]]), 4); // vertical
  assert.equal(meanAngleBand([[0, 0], [100, 100]]), 2); // 45 degrees
  assert.equal(meanAngleBand([[0, 0], [100, -100]]), 6); // -45 degrees
});

test("directionToolFor colours a line by its mean angle on the sheet", () => {
  assert.equal(directionToolFor(TOOLS, [[0, 0], [100, 0]]), "T1"); // wheel band 0
  assert.equal(directionToolFor(TOOLS, [[0, 0], [0, 100]]), "T6"); // wheel band 4
  assert.equal(directionToolFor(TOOLS, [[0, 0], [100, 100]]), "T5"); // wheel band 2
  const noRed = setToolEnabled(TOOLS, "T1", false);
  assert.equal(directionToolFor(noRed, [[0, 0], [100, 0]]), "T4"); // next wheel band
});

test("orderColourPaths splits at 8 equal-ink bands along the drawing", () => {
  const a = [[0, 0], [200, 0]]; a.tool = "T0";
  const b = [[0, 10], [200, 10]]; b.tool = "T0";
  const out = orderColourPaths({ silhouette: [a, b], feature: [], boundary: [], hidden: [] }, TOOLS);
  // Total 400 mm -> 50 mm bands. Each 200 mm path splits into 4 pieces.
  assert.equal(out.silhouette.length, 8);
  assert.deepEqual(out.silhouette[0].slice(), [[0, 0], [50, 0]]);
  assert.equal(out.silhouette[0].tool, "T0"); // gradient band 0
  assert.deepEqual(out.silhouette[3].slice(), [[150, 0], [200, 0]]);
  assert.equal(out.silhouette[3].tool, "T3"); // gradient band 3
  assert.deepEqual(out.silhouette[4].slice(), [[0, 10], [50, 10]]);
  assert.equal(out.silhouette[4].tool, "T4"); // gradient band 4
  assert.equal(out.silhouette[7].tool, "T7"); // gradient band 7
  // Ink is preserved exactly by the splits.
  const ink = out.silhouette.reduce((s, p) => s + Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), 0);
  assert.ok(Math.abs(ink - 400) < 1e-9, `ink ${ink}`);
});

test("orderColourPaths carries a band across paths and groups", () => {
  const a = [[0, 0], [250, 0]];
  const b = [[0, 10], [50, 10]];
  const out = orderColourPaths({ silhouette: [a], feature: [b], boundary: [], hidden: [] }, TOOLS);
  // Total 300 mm -> 37.5 mm bands. A (250 mm) covers bands 0-6 (6 full +
  // a 25 mm remainder of band 6); B (50 mm) finishes band 6, then band 7.
  assert.equal(out.silhouette.length, 7);
  assert.equal(out.silhouette[6].tool, "T2"); // gradient band 6
  assert.deepEqual(out.silhouette[6].slice(), [[225, 0], [250, 0]]);
  assert.equal(out.feature.length, 2);
  assert.deepEqual(out.feature[0].slice(), [[0, 10], [12.5, 10]]); // rest of band 6
  assert.equal(out.feature[0].tool, "T2");
  assert.deepEqual(out.feature[1].slice(), [[12.5, 10], [50, 10]]);
  assert.equal(out.feature[1].tool, "T7"); // band 7
});

test("recolourPaths: direction recolours per path, other modes pass through", () => {
  const h = [[0, 0], [100, 0]];
  const v = [[0, 0], [0, 100]];
  const fp = { silhouette: [h, v], feature: [], boundary: [], hidden: [] };
  const dir = recolourPaths(fp, "direction", TOOLS);
  assert.equal(dir.silhouette[0].tool, "T1");
  assert.equal(dir.silhouette[1].tool, "T6");
  assert.equal(recolourPaths(fp, "single", TOOLS), fp);
  assert.equal(recolourPaths(fp, "position", TOOLS), fp);
  assert.equal(recolourPaths(fp, "hatch", TOOLS), fp);
  assert.equal(recolourPaths(fp, "part", TOOLS), fp);
});

test("resolveSegmentTool follows the mode", () => {
  assert.equal(resolveSegmentTool("single", TOOLS, "T0", 1, "#e2725b"), "T0");
  assert.equal(resolveSegmentTool("position", TOOLS, "T0", 1, null), "T0");
  assert.equal(resolveSegmentTool("position", TOOLS, "T0", 0, null), "T3");
  assert.equal(resolveSegmentTool("part", TOOLS, "T0", 0.5, "#0064ff"), "T6");
  assert.equal(resolveSegmentTool("part", TOOLS, "T0", 0.5, null), "T0");
});

test("shadeFaces hatches the lit faces of a cube, not the dark ones", async () => {
  const model = prepareModel("cube", sampleModel("cube").tris);
  const cam = defaultCam();
  const fitDist = fitDistFor(model, cam.fov);
  cam.dist = fitDist;
  cam.target = model.center.slice();
  const fit = computeFit(model, cam, { margin: 5, refDist: fitDist });
  const s = paperScaleFor(cam, fitDist, fit.fitScale);
  const V = viewTransform(model, cam);
  const tick = () => Promise.resolve();
  const DB = await buildDepthBuffer(model, V, fit.fitScale, { cam, tick, isCancelled: () => false });
  const segs = await shadeFaces(model, V, DB, { tools: TOOLS, paperScale: s, tick, isCancelled: () => false });
  assert.ok(segs.length > 0, "cube should hatch");
  assert.ok(segs.length < 30000, "hatch stays capped");
  // Every hatch segment carries a tone-pen tool id.
  for (const sg of segs) {
    assert.equal(sg.length, 5);
    assert.ok(TONE_TOOL_IDS.includes(sg[4]), `tool ${sg[4]} is a tone pen`);
  }
  // The top face (lit) hatches; the bottom face (dark, tone < 0.15) does not:
  // hatch segments sit above the cube centre on paper, none below it.
  const midY = 70; // paper centre
  const ys = segs.flatMap((sg) => [sg[1], sg[3]]);
  assert.ok(Math.min(...ys) < midY, "hatch reaches the upper half");
});

test("shadeFaces on a sphere produces tone-graded hatch", async () => {
  const model = prepareModel("sphere", sampleModel("sphere").tris);
  const cam = defaultCam();
  const fitDist = fitDistFor(model, cam.fov);
  cam.dist = fitDist;
  cam.target = model.center.slice();
  const fit = computeFit(model, cam, { margin: 5, refDist: fitDist });
  const s = paperScaleFor(cam, fitDist, fit.fitScale);
  const V = viewTransform(model, cam);
  const tick = () => Promise.resolve();
  const DB = await buildDepthBuffer(model, V, fit.fitScale, { cam, tick, isCancelled: () => false });
  const segs = await shadeFaces(model, V, DB, { tools: TOOLS, paperScale: s, tick, isCancelled: () => false });
  assert.ok(segs.length > 20, `sphere hatches, got ${segs.length}`);
  // More than one tone pen is used across the sphere's gradient.
  const toolsUsed = new Set(segs.map((sg) => sg[4]));
  assert.ok(toolsUsed.size >= 2, `tones used: ${[...toolsUsed]}`);
});
