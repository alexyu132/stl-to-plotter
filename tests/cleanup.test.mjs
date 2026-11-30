// 2D cleanup pipeline (js/cleanup.js).
import test from "node:test";
import assert from "node:assert/strict";
import { chainSegments, mergeCollinear, rdp, cleanupGroup, pathStats } from "../js/cleanup.js";

test("chainSegments joins touching segments into one path, keeps disjoint ones apart", () => {
  const paths = chainSegments([[0, 0, 10, 0], [10, 0, 10, 10], [50, 50, 60, 50]]);
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0], [[0, 0], [10, 0], [10, 10]]);
  assert.deepEqual(paths[1], [[50, 50], [60, 50]]);
});

test("chainSegments joins a segment given in reverse", () => {
  const paths = chainSegments([[10, 0, 0, 0], [10, 0, 20, 0]]);
  assert.equal(paths.length, 1);
  assert.equal(paths[0].length, 3);
});

test("mergeCollinear drops a middle point on a straight line but keeps a corner", () => {
  assert.deepEqual(mergeCollinear([[0, 0], [5, 0], [10, 0]]), [[0, 0], [10, 0]]);
  assert.deepEqual(mergeCollinear([[0, 0], [5, 0], [5, 5]]), [[0, 0], [5, 0], [5, 5]]);
});

test("rdp drops near-collinear points within tolerance, keeps far ones", () => {
  assert.deepEqual(rdp([[0, 0], [5, 0.01], [10, 0]], 0.08), [[0, 0], [10, 0]]);
  assert.deepEqual(rdp([[0, 0], [5, 1], [10, 0]], 0.08), [[0, 0], [5, 1], [10, 0]]);
});

test("cleanupGroup dedups a segment and its reverse", () => {
  const paths = cleanupGroup([[0, 0, 10, 0], [10, 0, 0, 0]]);
  assert.equal(paths.length, 1);
  assert.equal(paths[0].length, 2);
});

test("cleanupGroup welds endpoints in the same weld cell", () => {
  // 0.02 mm apart, inside one 0.05 mm weld cell: the two segments join
  // into one path (mergeCollinear then drops the redundant middle point).
  const paths = cleanupGroup([[0, 0, 10, 0], [10.02, 0, 20, 0]]);
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0], [[0, 0], [20, 0]]);
  // But endpoints 0.04 mm apart that straddle a weld-cell boundary do NOT
  // weld (grid snap, pre-existing behaviour): they stay separate paths.
  assert.equal(cleanupGroup([[0, 0, 10, 0], [10.04, 0, 20, 0]]).length, 2);
});

test("cleanupGroup drops zero-length segments", () => {
  const paths = cleanupGroup([[5, 5, 5, 5], [0, 0, 10, 0]]);
  assert.equal(paths.length, 1);
});

test("cleanupGroup merges near-duplicate parallel strokes within one pen width", () => {
  // Two parallel 10 mm strokes 0.1 mm apart (< MERGE_DIST 0.32): one survives.
  const paths = cleanupGroup([[0, 0, 10, 0], [0, 0.1, 10, 0.1]]);
  assert.equal(paths.length, 1);
  // 1 mm apart: both survive.
  assert.equal(cleanupGroup([[0, 0, 10, 0], [0, 1, 10, 1]]).length, 2);
});

test("cleanupGroup of nothing is nothing", () => {
  assert.deepEqual(cleanupGroup([]), []);
});

test("cleanupGroup keeps a segment's tool on the built path", () => {
  const paths = cleanupGroup([[0, 0, 10, 0, "T1"], [10, 0, 20, 0, "T1"]]);
  assert.equal(paths.length, 1);
  assert.equal(paths[0].tool, "T1");
});

test("cleanupGroup keeps different tools on separate paths", () => {
  const paths = cleanupGroup([[0, 0, 10, 0, "T1"], [0, 1, 10, 1, "T3"]]);
  assert.equal(paths.length, 2);
  assert.deepEqual(paths.map((p) => p.tool).sort(), ["T1", "T3"]);
});

test("same geometry in two tools is two strokes, not a duplicate", () => {
  const paths = cleanupGroup([[0, 0, 10, 0, "T1"], [10, 0, 0, 0, "T3"]]);
  assert.equal(paths.length, 2);
  assert.deepEqual(paths.map((p) => p.tool).sort(), ["T1", "T3"]);
});

test("mergeCollinear and rdp keep the path tool", () => {
  const p = [[0, 0], [5, 0], [10, 0]];
  p.tool = "T6";
  assert.equal(mergeCollinear(p).tool, "T6");
  assert.equal(rdp(p, 0.08).tool, "T6");
});

test("pathStats: ink is the polyline length, lifts equal path count", () => {
  const st = pathStats([[[0, 0], [3, 4]], [[0, 0], [0, 10]]]);
  assert.equal(st.paths, 2);
  assert.equal(st.ink, 15);
  assert.equal(st.lifts, 2);
  assert.ok(st.minutes > 0);
});
