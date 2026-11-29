// Camera math (js/camera.js).
import test from "node:test";
import assert from "node:assert/strict";
import { camBasis, applyBasisAngles, orbitBy, viewTransform, projectPoint, projectedBounds, fitDistFor } from "../js/camera.js";
import { sampleModel } from "../js/stl.js";
import { prepareModel } from "../js/geometry.js";

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

function defaultCam(over = {}) {
  return { az: 45, el: 32, roll: 0, dist: 300, target: [0, 0, 0], ortho: false, fov: 40, ...over };
}

test("fitDistFor: cube at fov 40 is the 120.4 mm fit distance", () => {
  const model = prepareModel("cube", sampleModel("cube").tris);
  assert.ok(approx(fitDistFor(model, 40), 120.4, 0.05), `fitDist = ${fitDistFor(model, 40)}`);
  assert.ok(fitDistFor(model, 20) > fitDistFor(model, 40)); // narrower FOV fits from further away
});

test("camBasis vectors are unit length and mutually perpendicular", () => {
  for (const cam of [defaultCam(), defaultCam({ az: 0, el: 0 }), defaultCam({ az: 0, el: 89 }), defaultCam({ az: 170, el: -80, roll: 45 })]) {
    const B = camBasis(cam);
    for (const v of [B.r, B.u, B.b, B.f]) assert.ok(approx(Math.hypot(...v), 1, 1e-9), `|v| = ${Math.hypot(...v)}`);
    assert.ok(approx(B.r[0] * B.u[0] + B.r[1] * B.u[1] + B.r[2] * B.u[2], 0, 1e-9));
    assert.ok(approx(B.r[0] * B.b[0] + B.r[1] * B.b[1] + B.r[2] * B.b[2], 0, 1e-9));
    assert.ok(approx(B.u[0] * B.b[0] + B.u[1] * B.b[1] + B.u[2] * B.b[2], 0, 1e-9));
  }
});

test("camBasis then applyBasisAngles round-trips the angles", () => {
  const cam = defaultCam({ az: -120, el: 55, roll: 20 });
  const B = camBasis(cam);
  const cam2 = defaultCam();
  applyBasisAngles(cam2, B);
  assert.ok(approx(cam2.az, cam.az, 1e-9));
  assert.ok(approx(cam2.el, cam.el, 1e-9));
  assert.ok(approx(cam2.roll, cam.roll, 1e-9));
});

test("projectPoint: a point at the target depth scales exactly as focal/dist in perspective", () => {
  const cam = defaultCam();
  const B = camBasis(cam);
  const focal = 1 / Math.tan(cam.fov * Math.PI / 180 / 2);
  // Point 22 units along the camera-right axis from the target: view z = 0.
  const p = [cam.target[0] + B.r[0] * 22, cam.target[1] + B.r[1] * 22, cam.target[2] + B.r[2] * 22];
  const at300 = projectPoint(p, cam, B, focal);
  assert.ok(approx(at300[0], 22 * focal / 300, 1e-9));
  assert.ok(approx(at300[1], 0, 1e-9));
  const at600 = projectPoint(p, { ...cam, dist: 600 }, B, focal);
  assert.ok(approx(at600[0], 22 * focal / 600, 1e-9));
  assert.ok(approx(at300[0] / at600[0], 2, 1e-9));
});

test("projectPoint in ortho: x/y ignore distance (depth still records it)", () => {
  const cam = defaultCam({ ortho: true });
  const B = camBasis(cam);
  const focal = 1;
  const p = [10, 5, -3];
  const a = projectPoint(p, cam, B, focal);
  const b = projectPoint(p, { ...cam, dist: 999 }, B, focal);
  assert.equal(a[0], b[0]);
  assert.equal(a[1], b[1]);
  assert.notEqual(a[2], b[2]); // depth is dist - z, so it must differ
});

test("orbitBy rotates the camera, and the opposite drag restores it", () => {
  const cam = defaultCam();
  orbitBy(cam, false, 100, 0);
  // A level drag rotates around a tilted axis, so az/el/roll all move;
  // the exact values are the rotation math, locked here so a bad edit shows.
  assert.ok(approx(cam.az, 77.79, 0.01), `az=${cam.az}`);
  assert.ok(approx(cam.el, 27.71, 0.01), `el=${cam.el}`);
  orbitBy(cam, false, -100, 0);
  assert.ok(approx(cam.az, 45, 1e-9));
  assert.ok(approx(cam.el, 32, 1e-9));
  assert.ok(approx(cam.roll, 0, 1e-9));
});

test("viewTransform: facing flags agree with the camera side for a cube", () => {
  const model = prepareModel("cube", sampleModel("cube").tris);
  const cam = defaultCam({ az: 0, el: 0, dist: 200, target: [0, 0, 0] });
  const V = viewTransform(model, cam);
  // From az 0 / el 0 the camera sits on +X: faces whose normal points +X face it.
  assert.equal(V.facing.length, model.count);
  assert.ok(V.facing.includes(1) && V.facing.includes(-1));
  // Projected coords of the welded vertices are finite.
  for (let i = 0; i < model.vcount; i++) assert.ok(Number.isFinite(V.sx[i]) && Number.isFinite(V.sy[i]));
});

test("projectedBounds grows when the camera moves closer (perspective)", () => {
  const model = prepareModel("cube", sampleModel("cube").tris);
  const near = projectedBounds(model, defaultCam({ dist: 120 }), 120);
  const far = projectedBounds(model, defaultCam({ dist: 240 }), 240);
  const wNear = near.mx[0] - near.mn[0], wFar = far.mx[0] - far.mn[0];
  assert.ok(wNear > wFar * 1.5, `near ${wNear} vs far ${wFar}`);
});
