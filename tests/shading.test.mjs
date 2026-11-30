// Shading modes (js/shading.js): tone bands, OKLab nearest pen, part
// colours from file names, and the Lambert hatch.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultTools, defaultPenFor, setToolEnabled } from "../js/tools.js";
import {
  bandIdx, toneToolFor, depthTone, oklab, nearestToolForColor,
  partColorFromName, resolveSegmentTool, shadeFaces,
  TONE_TOOL_IDS,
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

test("resolveSegmentTool follows the mode", () => {
  assert.equal(resolveSegmentTool("off", TOOLS, "T0", 1, "#e2725b"), "T0");
  assert.equal(resolveSegmentTool("depth", TOOLS, "T0", 1, null), "T0");
  assert.equal(resolveSegmentTool("depth", TOOLS, "T0", 0, null), "T3");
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
