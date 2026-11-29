// HLR pipeline end-to-end in Node (js/hlr.js + js/cleanup.js + js/paper.js).
// The numbers below are the browser baseline (statsbar) for the same
// samples at the default camera — the pipeline must reproduce them, since
// the worker now runs this exact code.
import test from "node:test";
import assert from "node:assert/strict";
import { runPipeline, defaultCam, fitDistFor } from "./helpers.mjs";

const near = (a, b, eps) => Math.abs(a - b) < eps;

test("cube: stage-2 stats match the browser baseline", async () => {
  const r = await runPipeline("cube");
  assert.equal(r.visSegs, 9);
  assert.equal(r.hidSegs, 3);
  assert.equal(r.counts.coplanar, 6);
  assert.equal(r.totPaths, 3);
  assert.ok(near(r.totInk, 536.08, 0.5), `ink ${r.totInk}`);
  assert.ok(near(r.inkBefore, 536.08, 0.5));
});

test("sphere: stage-2 stats match the browser baseline", async () => {
  const r = await runPipeline("sphere");
  assert.equal(r.visSegs, 113);
  assert.equal(r.totPaths, 12);
  assert.ok(near(r.totInk, 1032.64, 1), `ink ${r.totInk}`);
});

test("frame sample runs (exercises the depth buffer at scale)", async () => {
  const r = await runPipeline("frame");
  assert.ok(r.visSegs > 100);
  assert.ok(r.totPaths > 10);
  assert.ok(r.totInk > 1000);
});

test("HLR off: nothing is hidden, all segments stay visible", async () => {
  const r = await runPipeline("cube", {}, { hlr: false });
  assert.equal(r.hidSegs, 0);
  assert.equal(r.visSegs, 12); // 9 visible + 3 that HLR would have hidden
  // The formerly hidden back edges now draw, so there are more paths and ink.
  assert.equal(r.totPaths, 5);
  assert.ok(near(r.totInk, 688.89, 0.5), `ink ${r.totInk}`);
});

test("perspective zoom-out halves the ink (zoom fix at the pipeline level)", async () => {
  const near1 = await runPipeline("cube");
  const cam = defaultCam();
  const fitDist = fitDistFor(near1.model, cam.fov);
  const far = await runPipeline("cube", { dist: fitDist * 2 });
  const ratio = far.totInk / near1.totInk;
  assert.ok(ratio > 0.4 && ratio < 0.6, `ink ratio ${ratio} (${far.totInk} / ${near1.totInk})`);
  assert.equal(far.totPaths, near1.totPaths);
});

test("ortho zoom-out halves the ink too (pre-existing behaviour, unchanged)", async () => {
  const near1 = await runPipeline("cube", { ortho: true });
  const cam = defaultCam();
  const fitDist = fitDistFor(near1.model, cam.fov);
  const far = await runPipeline("cube", { ortho: true, dist: fitDist * 2 });
  const ratio = far.totInk / near1.totInk;
  assert.ok(near(ratio, 0.5, 0.01), `ink ratio ${ratio}`);
});
