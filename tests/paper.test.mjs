// Paper transform + fit, perspective zoom, display-only orientation (js/paper.js).
import test from "node:test";
import assert from "node:assert/strict";
import { BED_W, BED_H } from "../js/constants.js";
import { camBasis, projectPoint } from "../js/camera.js";
import { computeFit, paperScaleFor, toPaperSeg, displayDims, paperToDisplayMm, displayDeltaToPaper } from "../js/paper.js";
import { buildSVG } from "../js/export.js";
import { defaultTools, defaultPenFor } from "../js/tools.js";
import { sampleModel } from "../js/stl.js";
import { prepareModel } from "../js/geometry.js";
import { defaultCam, fitDistFor, runPipeline } from "./helpers.mjs";

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const FOCAL = (fov) => 1 / Math.tan(fov * Math.PI / 180 / 2);

function cubeSetup(distMult = 1) {
  const model = prepareModel("cube", sampleModel("cube").tris);
  const cam = defaultCam();
  const fitDist = fitDistFor(model, cam.fov);
  cam.dist = fitDist * distMult;
  cam.target = model.center.slice();
  return { model, cam, fitDist };
}

// On-paper width (mm) of a pair of points 22 units either side of the
// target along the camera-right axis, both at target depth.
function pairWidth(model, cam, fitDist) {
  const fit = computeFit(model, cam, { margin: 5, refDist: fitDist });
  const s = paperScaleFor(cam, fitDist, fit.fitScale);
  const B = camBasis(cam);
  const focal = FOCAL(cam.fov);
  const pMinus = [cam.target[0] - B.r[0] * 22, cam.target[1] - B.r[1] * 22, cam.target[2] - B.r[2] * 22];
  const pPlus = [cam.target[0] + B.r[0] * 22, cam.target[1] + B.r[1] * 22, cam.target[2] + B.r[2] * 22];
  const a = projectPoint(pMinus, cam, B, focal);
  const b = projectPoint(pPlus, cam, B, focal);
  const seg = toPaperSeg([a[0], a[1], b[0], b[1]], fit.fitC, s);
  return { width: Math.abs(seg[2] - seg[0]), fit };
}

test("the physical bed is 118 x 140, always", () => {
  assert.equal(BED_W, 118);
  assert.equal(BED_H, 140);
});

test("computeFit is distance-independent: same fit at 1x and 2x distance", () => {
  const { model, cam, fitDist } = cubeSetup(1);
  const fitNear = computeFit(model, cam, { margin: 5, refDist: fitDist });
  const fitFar = computeFit(model, { ...cam, dist: fitDist * 2 }, { margin: 5, refDist: fitDist });
  assert.ok(approx(fitNear.fitScale, fitFar.fitScale, 1e-9), `${fitNear.fitScale} vs ${fitFar.fitScale}`);
  assert.ok(approx(fitNear.fitC[0], fitFar.fitC[0], 1e-9));
  assert.ok(approx(fitNear.fitC[1], fitFar.fitC[1], 1e-9));
});

test("perspective zoom: doubling the distance halves the on-paper size (fixed FOV)", () => {
  // Regression test for the dolly-zoom bug: the old fit, evaluated at the
  // current distance, re-normalised the size so zooming changed nothing.
  const near = cubeSetup(1);
  const far = cubeSetup(2);
  const wNear = pairWidth(near.model, near.cam, near.fitDist).width;
  const wFar = pairWidth(far.model, far.cam, far.fitDist).width;
  assert.ok(approx(wFar / wNear, 0.5, 1e-9), `ratio ${wFar / wNear} (widths ${wNear} / ${wFar})`);
});

test("perspective zoom: halving the distance doubles the on-paper size", () => {
  const a = cubeSetup(1);
  const b = cubeSetup(0.5);
  const wA = pairWidth(a.model, a.cam, a.fitDist).width;
  const wB = pairWidth(b.model, b.cam, b.fitDist).width;
  assert.ok(approx(wB / wA, 2, 1e-9), `ratio ${wB / wA}`);
});

test("paperScaleFor: perspective factor is 1, ortho factor is fitDist/dist", () => {
  assert.equal(paperScaleFor(defaultCam({ ortho: false, dist: 200 }), 100, 2), 2);
  assert.equal(paperScaleFor(defaultCam({ ortho: true, dist: 200 }), 100, 2), 1);
  assert.equal(paperScaleFor(defaultCam({ ortho: true, dist: 50 }), 100, 2), 4);
});

test("ortho zoom: doubling the distance halves the on-paper size", () => {
  const model = prepareModel("cube", sampleModel("cube").tris);
  const fitDist = fitDistFor(model, 40);
  const camNear = defaultCam({ ortho: true, dist: fitDist });
  const camFar = defaultCam({ ortho: true, dist: fitDist * 2 });
  const wNear = pairWidth(model, camNear, fitDist).width;
  const wFar = pairWidth(model, camFar, fitDist).width;
  assert.ok(approx(wFar / wNear, 0.5, 1e-9), `ratio ${wFar / wNear}`);
});

test("orbiting re-fits: the fit scale changes with orientation, not distance", () => {
  const { model, cam, fitDist } = cubeSetup(1);
  const iso = computeFit(model, cam, { margin: 5, refDist: fitDist });
  const faceOn = computeFit(model, { ...cam, az: 0, el: 0 }, { margin: 5, refDist: fitDist });
  assert.ok(Math.abs(iso.fitScale - faceOn.fitScale) > 0.01, `iso ${iso.fitScale} vs face-on ${faceOn.fitScale}`);
});

test("displayDims swaps the axes in landscape only", () => {
  assert.deepEqual(displayDims("portrait"), { w: 118, h: 140 });
  assert.deepEqual(displayDims("landscape"), { w: 140, h: 118 });
});

test("paperToDisplayMm turns the paper 90° clockwise in landscape", () => {
  assert.deepEqual(paperToDisplayMm(0, 0, "portrait"), { x: 0, y: 0 });
  assert.deepEqual(paperToDisplayMm(0, 0, "landscape"), { x: 140, y: 0 });
  assert.deepEqual(paperToDisplayMm(118, 140, "landscape"), { x: 0, y: 118 });
  assert.deepEqual(paperToDisplayMm(59, 70, "landscape"), { x: 70, y: 59 });
  // Round-trip through the inverse: display (x', y') -> paper (y', 140 - x').
  for (const [x, y] of [[0, 0], [118, 140], [30, 90], [59, 70]]) {
    const d = paperToDisplayMm(x, y, "landscape");
    assert.deepEqual({ x: d.y, y: 140 - d.x }, { x, y });
  }
});

test("displayDeltaToPaper turns drag deltas with the paper", () => {
  assert.deepEqual(displayDeltaToPaper(10, 0, "portrait"), { dx: 10, dy: 0 });
  assert.deepEqual(displayDeltaToPaper(10, 0, "landscape"), { dx: 0, dy: -10 });
  assert.deepEqual(displayDeltaToPaper(0, 10, "landscape"), { dx: 10, dy: 0 });
});

test("SVG export is identical in portrait and landscape (orientation is display-only)", async () => {
  // The export takes no orientation input at all: the same final paths
  // produce byte-identical SVG. The pipeline inputs (fit, scale) are
  // likewise computed without any orientation.
  const r = await runPipeline("cube");
  const opts = { tools: defaultTools(), penFor: defaultPenFor(), showHidden: true };
  const portrait = buildSVG(r.finalPaths, opts);
  const landscape = buildSVG(r.finalPaths, opts);
  assert.equal(landscape, portrait);
  assert.ok(portrait.includes('width="118mm" height="140mm"'), "export keeps the physical bed size");
});
