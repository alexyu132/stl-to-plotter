// Model preparation (js/geometry.js).
import test from "node:test";
import assert from "node:assert/strict";
import { sampleModel } from "../js/stl.js";
import { prepareModel } from "../js/geometry.js";

function cubeModel() {
  return prepareModel("cube", sampleModel("cube").tris);
}

test("cube: 12 triangles, centre at origin, radius is the half space diagonal", () => {
  const m = cubeModel();
  assert.equal(m.count, 12);
  assert.deepEqual([...m.center], [0, 0, 0]);
  assert.ok(Math.abs(m.radius - 22 * Math.sqrt(3)) < 1e-6);
  assert.deepEqual([...m.bboxMin], [-22, -22, -22]);
  assert.deepEqual([...m.bboxMax], [22, 22, 22]);
});

test("cube: 8 welded vertices, 18 unique edges (12 + 6 face diagonals)", () => {
  const m = cubeModel();
  assert.equal(m.vcount, 8);
  assert.equal(m.edges.length, 18);
  assert.equal(m.edgesA.length, 18);
  assert.equal(m.edgesFOff.length, 19);
  // Packed edge arrays agree with the object edge list.
  for (let i = 0; i < m.edges.length; i++) {
    assert.equal(m.edgesA[i], m.edges[i].a);
    assert.equal(m.edgesB[i], m.edges[i].b);
    const faces = [...m.edgesF.slice(m.edgesFOff[i], m.edgesFOff[i + 1])].sort();
    assert.deepEqual(faces, [...m.edges[i].faces].sort());
  }
});

test("face normals are unit length and face centres are centroids", () => {
  const m = cubeModel();
  for (let i = 0; i < m.count; i++) {
    const nx = m.faceNormals[i * 3], ny = m.faceNormals[i * 3 + 1], nz = m.faceNormals[i * 3 + 2];
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-6);
  }
  // First triangle of the cube builder is on the z=-22 face.
  assert.ok(Math.abs(m.faceCenters[2] - -22) < 1e-6);
});

test("degenerate model (zero radius) gets radius 1 instead of dividing by zero", () => {
  const m = prepareModel("point", new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]));
  assert.equal(m.radius, 1);
});

test("sphere has more edges than the cube and a positive radius", () => {
  const m = prepareModel("sphere", sampleModel("sphere").tris);
  assert.ok(m.edges.length > 100);
  assert.ok(m.radius > 0 && m.radius < 30);
});
